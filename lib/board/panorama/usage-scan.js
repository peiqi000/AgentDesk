/**
 * P321：冷会话用量快速扫描、安全预算与插件自有磁盘缓存。
 *
 * 边界：
 * - 只读 `DSH_HOME/sessions` 下的会话日志（明文 .jsonl 或 zstd 帧），不读投影缓存/其它插件目录；
 * - 只写插件自己的 `DSH_HOME/storages/dsh-command-deck/usage-session-cache.json`（原子写、fail-soft）；
 * - 只提取 assistant/message 的 usage 等最小字段，不保留整份事件，不做全量 JSON 解析；
 * - 大解压/大解析放进一次性 worker；worker 不可用时标记未计入的会话；
 * - 单会话/整次扫描有超时与解压/行/文件数上限，异常只跳过并计数，不向宿主抛出。
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { EMBEDDED_PRICE_VERSION, estimateEmbeddedCost } from './embedded-pricing.js';

export const USAGE_SCAN_CACHE_VERSION = 1;
export const USAGE_SCAN_CACHE_DIR_NAME = 'dsh-command-deck';
export const USAGE_SCAN_CACHE_FILE_NAME = 'usage-session-cache.json';
export const USAGE_SCAN_TOTAL_TIMEOUT_MS = 30000;
export const USAGE_SCAN_SESSION_TIMEOUT_MS = 15000;
export const USAGE_SCAN_MAX_FILES = 4096;
export const USAGE_SCAN_MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024;
export const USAGE_SCAN_MAX_LINE_BYTES = 64 * 1024 * 1024;
export const USAGE_SCAN_MAX_FRAME_BYTES = 64 * 1024 * 1024;
export const USAGE_SCAN_READ_CHUNK_BYTES = 8 * 1024 * 1024;
export const USAGE_SCAN_STAT_BATCH = 16;
export const USAGE_SCAN_MAX_CACHE_ENTRIES = 4096;
export const USAGE_SCAN_MAX_CACHE_FILE_BYTES = 8 * 1024 * 1024;
export const USAGE_SCAN_MAX_FALLBACK_SESSIONS = 16;
export const USAGE_SCAN_MAX_SEED_DEPTH = 4;

const ZSTD_MAGIC = 4247762216;
const SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/u;
const VALID_ID_MAX = 512;
const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'];
const NEEDED_TYPES = new Set(['session', 'session/end-seed', 'assistant/message', 'request/header', 'model/selection']);
const ROUTE_WINDOW_BYTES = 64 * 1024;
const TYPE_PROBE_CHARS = 512;

const runtime = {
  workersStarted: 0,
  activeWorkers: 0,
  maxActiveWorkers: 0,
  activeTasks: 0,
};
let scanQueueTail = Promise.resolve();

/** 供测试/诊断查看扫描运行时计数；不暴露任何会话内容。 */
export function usageScanRuntimeStats() {
  return { ...runtime };
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : fallback;
}

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function round(value, digits) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const factor = 10 ** digits;
  return Math.round((number + Number.EPSILON) * factor) / factor;
}

function eventTimeMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isValidSessionId(id) {
  return typeof id === 'string'
    && id.length > 0
    && id.length <= VALID_ID_MAX
    && !id.includes('/')
    && !id.includes('\\')
    && !id.includes('\0');
}

function isValidSessionDirName(name) {
  return isValidSessionId(name) && name.startsWith('session-');
}

// ───────────────────────── 路径、索引与缓存位置 ─────────────────────────

function dshHomeOf(options = {}) {
  const explicit = textOf(options.dshHome);
  if (explicit !== '') return explicit;
  const configured = textOf(process.env.DSH_HOME);
  return configured === '' ? path.join(os.homedir(), '.dsh-new') : configured;
}

export function usageScanSessionsRootOf(options = {}) {
  const explicit = textOf(options.sessionsRoot);
  if (explicit !== '') return path.resolve(explicit);
  return path.join(dshHomeOf(options), 'sessions');
}

export function usageScanCacheFileOf(options = {}) {
  const explicit = textOf(options.cacheFile);
  if (explicit !== '') return path.resolve(explicit);
  return path.join(dshHomeOf(options), 'storages', USAGE_SCAN_CACHE_DIR_NAME, USAGE_SCAN_CACHE_FILE_NAME);
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function parseSessionFileName(name) {
  const match = SESSION_FILE_RE.exec(name);
  if (!match) return null;
  const version = match[1] === undefined ? 0 : Number(match[1]);
  return { version: Number.isFinite(version) ? version : 0, zstd: match[2] === '.zstd' };
}

/**
 * 在 sessions 根下建立 sessionId → 最新代际日志文件 的索引。
 * 只认名为 session-... 的目录和其中 session[.vN].jsonl[.zstd] 文件；不解析 cwd 目录名。
 */
export async function buildSessionLogIndex(sessionsRoot, options = {}) {
  const map = new Map();
  const root = path.resolve(sessionsRoot);
  const deadline = Number.isFinite(options.deadline) ? options.deadline : Infinity;
  const maxDepth = positiveInteger(options.maxDepth, USAGE_SCAN_MAX_SEED_DEPTH);
  let rootStat;
  try {
    rootStat = await fsp.stat(root);
  } catch (error) {
    return { ok: false, map, complete: false, reason: `sessions 目录不可用：${errorText(error)}` };
  }
  if (!rootStat.isDirectory()) return { ok: false, map, complete: false, reason: 'sessions 路径不是目录' };
  let complete = true;

  const walk = async (dir, depth) => {
    if (Date.now() > deadline) { complete = false; return; }
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (dir === root) complete = false;
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.resolve(dir, entry.name);
      if (!isInsideRoot(root, full)) continue;
      if (isValidSessionDirName(entry.name)) {
        if (depth > maxDepth) continue;
        let files;
        try {
          files = await fsp.readdir(full, { withFileTypes: true });
        } catch {
          continue;
        }
        let best = null;
        for (const file of files) {
          if (!file.isFile()) continue;
          const parsed = parseSessionFileName(file.name);
          if (parsed === null) continue;
          const filePath = path.resolve(full, file.name);
          if (!isInsideRoot(root, filePath)) continue;
          if (best === null
            || parsed.version > best.version
            || (parsed.version === best.version && parsed.zstd && !best.zstd)) {
            best = { version: parsed.version, zstd: parsed.zstd, path: filePath };
          }
        }
        if (best !== null) map.set(entry.name, best);
        continue;
      }
      if (depth < maxDepth) await walk(full, depth + 1);
    }
  };
  await walk(root, 0);
  return { ok: true, map, complete, reason: '' };
}

// ───────────────────────── 价表/行工具 ─────────────────────────

function zeroRow(id) {
  return {
    id: textOf(id),
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    found: false,
    lastAt: null,
    provider: '',
    model: '',
  };
}

function normalizeCachedRow(raw, id) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const numeric = ['tokens', 'input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'calls', 'cost', 'apiCost'];
  for (const key of numeric) {
    if (typeof raw[key] !== 'number' || !Number.isFinite(raw[key]) || raw[key] < 0) return null;
  }
  if (typeof raw.found !== 'boolean') return null;
  if (raw.lastAt !== null && raw.lastAt !== undefined && typeof raw.lastAt !== 'string') return null;
  if (raw.provider !== undefined && typeof raw.provider !== 'string') return null;
  if (raw.model !== undefined && typeof raw.model !== 'string') return null;
  const row = zeroRow(textOf(raw.id) || textOf(id));
  for (const key of numeric) row[key] = raw[key];
  row.found = raw.found;
  row.lastAt = raw.lastAt === null || raw.lastAt === undefined ? null : raw.lastAt;
  row.provider = textOf(raw.provider);
  row.model = textOf(raw.model);
  return row;
}

// ───────────────────────── 插件自有磁盘缓存 ─────────────────────────

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeCacheEntry(raw, id) {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.size !== 'number' || !Number.isFinite(raw.size) || raw.size < 0) return null;
  if (typeof raw.mtimeMs !== 'number' || !Number.isFinite(raw.mtimeMs)) return null;
  const row = normalizeCachedRow(raw.row, id);
  if (row === null) return null;
  return { size: raw.size, mtimeMs: raw.mtimeMs, row };
}

/** 读取插件自有缓存；任何损坏/版本不符/过大都按无缓存处理，不抛错。 */
export async function loadUsageSessionCache(cacheFile, options = {}) {
  const empty = { entries: new Map(), valid: false, exists: false, reason: '', needsRewrite: false };
  if (!textOf(cacheFile)) return empty;
  const maxFileBytes = positiveInteger(options.maxFileBytes, USAGE_SCAN_MAX_CACHE_FILE_BYTES);
  const maxEntries = positiveInteger(options.maxEntries, USAGE_SCAN_MAX_CACHE_ENTRIES);
  let stat;
  try {
    stat = await fsp.stat(cacheFile);
  } catch (error) {
    return error?.code === 'ENOENT' ? empty : { ...empty, reason: errorText(error) };
  }
  if (!stat.isFile()) return { ...empty, exists: true, reason: '不是普通文件' };
  if (stat.size > maxFileBytes) {
    return { ...empty, exists: true, reason: `缓存超过大小上限（${stat.size}）`, needsRewrite: true };
  }
  let text;
  try {
    text = await fsp.readFile(cacheFile, 'utf8');
  } catch (error) {
    return { ...empty, exists: true, reason: errorText(error) };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...empty, exists: true, reason: '缓存 JSON 损坏', needsRewrite: true };
  }
  if (!isPlainObject(parsed)
    || parsed.version !== USAGE_SCAN_CACHE_VERSION
    || parsed.priceVersion !== EMBEDDED_PRICE_VERSION
    || !isPlainObject(parsed.entries)) {
    return { ...empty, exists: true, reason: '缓存格式或价表版本不匹配', needsRewrite: true };
  }
  const entries = new Map();
  for (const [id, rawEntry] of Object.entries(parsed.entries)) {
    if (!isValidSessionId(id)) continue;
    if (entries.size >= maxEntries) break;
    const entry = normalizeCacheEntry(rawEntry, id);
    if (entry !== null) entries.set(id, entry);
  }
  return { entries, valid: true, exists: true, reason: '', needsRewrite: false };
}

/** 原子写入插件自有缓存（临时文件 + 同目录 rename）；失败只告警/忽略。 */
export async function saveUsageSessionCache(cacheFile, entries, options = {}) {
  if (!textOf(cacheFile)) return { ok: false, reason: '缓存已禁用' };
  const maxEntries = positiveInteger(options.maxEntries, USAGE_SCAN_MAX_CACHE_ENTRIES);
  const maxFileBytes = positiveInteger(options.maxFileBytes, USAGE_SCAN_MAX_CACHE_FILE_BYTES);
  const warn = options.quiet === true
    ? () => {}
    : message => { try { console.warn(message); } catch { /* 忽略告警失败 */ } };
  try {
    let list = [...entries.entries()]
      .filter(([id, entry]) => isValidSessionId(id) && isPlainObject(entry) && normalizeCacheEntry(entry, id) !== null)
      .map(([id, entry]) => [id, { size: entry.size, mtimeMs: entry.mtimeMs, row: entry.row }]);
    if (list.length > maxEntries) {
      list.sort((a, b) => (Number(b[1].mtimeMs) || 0) - (Number(a[1].mtimeMs) || 0));
      list = list.slice(0, maxEntries);
    }
    const serialize = () => JSON.stringify({
      version: USAGE_SCAN_CACHE_VERSION,
      priceVersion: EMBEDDED_PRICE_VERSION,
      entries: Object.fromEntries(list),
    });
    let text = serialize();
    while (Buffer.byteLength(text, 'utf8') > maxFileBytes && list.length > 1) {
      list = list.slice(0, -1);
      text = serialize();
    }
    if (Buffer.byteLength(text, 'utf8') > maxFileBytes) return { ok: false, reason: '缓存超过大小上限' };
    const dir = path.dirname(cacheFile);
    await fsp.mkdir(dir, { recursive: true });
    const temp = path.join(
      dir,
      `.${path.basename(cacheFile)}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`,
    );
    try {
      await fsp.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' });
      await fsp.rename(temp, cacheFile);
    } catch (error) {
      try { await fsp.unlink(temp); } catch { /* 临时文件清理失败不影响结果 */ }
      throw error;
    }
    return { ok: true, entries: list.length, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (error) {
    warn(`[dsh-command-deck] 用量扫描缓存写入失败（已忽略）：${errorText(error)}`);
    return { ok: false, reason: errorText(error) };
  }
}

// ───────────────────────── 行解析与 zstd 帧扫描 ─────────────────────────

class ScanError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'ScanError';
    this.code = code;
  }
}

function scanZstdFrame(buffer, start = 0) {
  let offset = start;
  const incomplete = { status: 'incomplete' };
  const invalid = { status: 'invalid' };
  if (buffer.length - offset < 4) return incomplete;
  if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return invalid;
  offset += 4;
  if (offset === buffer.length) return incomplete;
  const descriptor = buffer.readUInt8(offset);
  offset += 1;
  if ((descriptor & 24) !== 0) return invalid;
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 32) !== 0;
  const checksum = (descriptor & 4) !== 0;
  const dictionaryFlag = descriptor & 3;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
  const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  if (buffer.length - offset < remainingHeaderBytes) return incomplete;
  offset += remainingHeaderBytes;
  for (;;) {
    if (buffer.length - offset < 3) return incomplete;
    const blockHeader = buffer.readUIntLE(offset, 3);
    offset += 3;
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = (blockHeader >>> 1) & 3;
    const blockSize = blockHeader >>> 3;
    if (blockType === 3) return invalid;
    const payloadBytes = blockType === 1 ? 1 : blockSize;
    if (buffer.length - offset < payloadBytes) return incomplete;
    offset += payloadBytes;
    if (lastBlock) break;
  }
  if (checksum) {
    if (buffer.length - offset < 4) return incomplete;
    offset += 4;
  }
  return { status: 'complete', end: offset };
}

function detectType(line) {
  const head = line.length > TYPE_PROBE_CHARS ? line.slice(0, TYPE_PROBE_CHARS) : line;
  let match = /^\s*\{\s*"type"\s*:\s*"([^"]{1,80})"/u.exec(head);
  if (match) return match[1];
  match = /"type"\s*:\s*"([^"]{1,80})"/u.exec(head);
  return match ? match[1] : '';
}

function extractSeq(line) {
  const head = line.length > 512 ? line.slice(0, 512) : line;
  const match = /"seq"\s*:\s*(\d+)/u.exec(head);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function decodeJsonStringFragment(raw) {
  try {
    const value = JSON.parse(`"${raw}"`);
    return typeof value === 'string' ? value : '';
  } catch {
    return raw;
  }
}

function jsonStringProperty(source, key) {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'u');
  const match = pattern.exec(source);
  return match ? textOf(decodeJsonStringFragment(match[1])) : '';
}

/** request/header 只读开头小窗口，提取 config.provider/model，不整行 JSON.parse。 */
function extractRequestHeaderRoute(line) {
  const head = line.length > ROUTE_WINDOW_BYTES ? line.slice(0, ROUTE_WINDOW_BYTES) : line;
  const marker = /"config"\s*:\s*\{/u.exec(head);
  if (!marker) return null;
  const brace = marker.index + marker[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let index = brace; index < head.length; index += 1) {
    const ch = head[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) { end = index; break; }
    }
    if (index - brace > 32768) break;
  }
  if (end < 0) return null;
  const objectText = head.slice(brace, end + 1);
  const provider = jsonStringProperty(objectText, 'provider');
  const model = jsonStringProperty(objectText, 'model');
  if (provider === '' && model === '') return null;
  return { provider, model };
}

function extractModelSelectionRoute(line, forceBounded = false) {
  const head = line.length > ROUTE_WINDOW_BYTES ? line.slice(0, ROUTE_WINDOW_BYTES) : line;
  if (!forceBounded && line.length <= ROUTE_WINDOW_BYTES) {
    try {
      const event = JSON.parse(line);
      const data = event && typeof event === 'object' ? event.data : null;
      if (data === null || typeof data !== 'object') return null;
      const provider = textOf(data.provider ?? data.source?.provider);
      const model = textOf(data.model ?? data.source?.model);
      return provider === '' && model === '' ? null : { provider, model };
    } catch {
      return null;
    }
  }
  const provider = jsonStringProperty(head, 'provider');
  const model = jsonStringProperty(head, 'model');
  return provider === '' && model === '' ? null : { provider, model };
}

function hasUsageNumbers(usage) {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return false;
  return ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']
    .some(key => typeof usage[key] === 'number' && Number.isFinite(usage[key]));
}

function createLineState(id) {
  return {
    id: textOf(id),
    header: null,
    headerSeen: false,
    isSeeded: false,
    requireBoundary: false,
    explicitSeedLength: null,
    cut: null,
    order: 0,
    badLines: 0,
    picked: new Map(),
    routeUpdates: [],
    eventKeySeed: 0,
  };
}

function pruneInherited(state) {
  if (state.cut === null || state.cut <= 0) return;
  for (const [key, record] of state.picked) {
    if (record.seq !== null && record.seq < state.cut) state.picked.delete(key);
  }
}

function processLineBuffer(state, rawLine) {
  let buffer = rawLine;
  if (buffer.length > 0 && buffer[buffer.length - 1] === 13) buffer = buffer.subarray(0, buffer.length - 1);
  if (buffer.length === 0) return;
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    buffer = buffer.subarray(3);
    if (buffer.length === 0) return;
  }
  const probe = buffer.length > TYPE_PROBE_CHARS ? buffer.subarray(0, TYPE_PROBE_CHARS) : buffer;
  const probeText = probe.toString('utf8');
  if (buffer.length <= TYPE_PROBE_CHARS && probeText.trim() === '') return;
  const type = detectType(probeText);
  if (type === 'session' || type === 'session/end-seed' || type === 'assistant/message') {
    handleLine(state, buffer.toString('utf8'));
    return;
  }
  if (type === 'request/header') {
    state.order += 1;
    const head = buffer.length > ROUTE_WINDOW_BYTES
      ? buffer.subarray(0, ROUTE_WINDOW_BYTES).toString('utf8')
      : buffer.toString('utf8');
    const route = extractRequestHeaderRoute(head);
    if (route !== null) {
      state.routeUpdates.push({ order: state.order, seq: extractSeq(head), provider: route.provider, model: route.model });
    }
    return;
  }
  if (type === 'model/selection') {
    state.order += 1;
    const bounded = buffer.length > ROUTE_WINDOW_BYTES;
    const text = bounded
      ? buffer.subarray(0, ROUTE_WINDOW_BYTES).toString('utf8')
      : buffer.toString('utf8');
    const route = extractModelSelectionRoute(text, bounded);
    if (route !== null) {
      state.routeUpdates.push({
        order: state.order,
        seq: extractSeq(text),
        provider: route.provider,
        model: route.model,
      });
    }
  }
}

function handleLine(state, rawLine) {
  let line = rawLine;
  if (line.endsWith('\r')) line = line.slice(0, -1);
  if (line.length === 0) return;
  if (line.charCodeAt(0) === 0xFEFF) line = line.slice(1);
  if (line.trim() === '') return;
  state.order += 1;
  const type = detectType(line);
  if (!state.headerSeen) {
    if (type !== 'session') throw new ScanError('bad-header', '首行不是 session 事件');
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new ScanError('bad-header', 'session 首行 JSON 无法解析');
    }
    if (!event || typeof event !== 'object' || event.type !== 'session') {
      throw new ScanError('bad-header', 'session 首行形状不正确');
    }
    state.header = event;
    state.headerSeen = true;
    state.isSeeded = event.isSeeded === true;
    state.requireBoundary = event.isSeeded === true;
    state.explicitSeedLength = Number.isSafeInteger(event.seedLength) && event.seedLength >= 0
      ? event.seedLength
      : null;
    if (state.explicitSeedLength !== null) state.cut = state.explicitSeedLength;
    else if (event.isSeeded === false) state.cut = 0;
    return;
  }
  if (!type || !NEEDED_TYPES.has(type)) return;

  if (type === 'session/end-seed') {
    if (state.explicitSeedLength !== null || state.isSeeded === false) return;
    let event;
    try { event = JSON.parse(line); } catch { state.badLines += 1; return; }
    if (event && event.type === 'session/end-seed'
      && event.data?.inherited === true
      && Number.isSafeInteger(event.seq) && event.seq >= 0) {
      if (state.cut === null || event.seq > state.cut) {
        state.cut = event.seq;
        pruneInherited(state);
      }
    }
    return;
  }

  if (type === 'request/header') {
    const route = extractRequestHeaderRoute(line);
    if (route !== null) {
      state.routeUpdates.push({ order: state.order, seq: extractSeq(line), provider: route.provider, model: route.model });
    }
    return;
  }

  if (type === 'model/selection') {
    const route = extractModelSelectionRoute(line);
    if (route !== null) {
      state.routeUpdates.push({
        order: state.order,
        seq: extractSeq(line),
        provider: route.provider,
        model: route.model,
      });
    }
    return;
  }

  if (type === 'assistant/message') {
    let event;
    try { event = JSON.parse(line); } catch { state.badLines += 1; return; }
    if (!event || typeof event !== 'object' || event.type !== 'assistant/message') return;
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {};
    const usage = data.usage;
    if (!hasUsageNumbers(usage)) return;
    const source = data.message?.source !== null && typeof data.message?.source === 'object' ? data.message.source : {};
    const turn = data.turn !== undefined && data.turn !== null ? String(data.turn) : '';
    const step = data.step !== undefined && data.step !== null ? String(data.step) : '';
    const key = turn !== '' && step !== '' ? `${turn}/${step}` : `event:${state.eventKeySeed++}`;
    state.picked.set(key, {
      order: state.order,
      seq: Number.isSafeInteger(event.seq) && event.seq >= 0 ? event.seq : null,
      tokens: {
        input: finiteNonNegative(usage.inputTokens),
        output: finiteNonNegative(usage.outputTokens),
        cacheRead: finiteNonNegative(usage.cacheReadTokens),
        cacheWrite: finiteNonNegative(usage.cacheWriteTokens),
        reasoning: finiteNonNegative(usage.reasoningTokens),
      },
      sourceProvider: textOf(source.provider),
      sourceModel: textOf(source.model),
      timeMs: eventTimeMs(event.time),
      routeProvider: '',
      routeModel: '',
    });
  }
}

function finalizeScannedRow(state) {
  if (!state.headerSeen) throw new ScanError('bad-header', '会话日志没有 session 首行');
  if (state.requireBoundary && state.cut === null) {
    throw new ScanError('seeded-boundary', 'isSeeded 会话找不到 inherited 切点');
  }
  const cut = state.cut !== null && state.cut > 0 ? state.cut : 0;
  const routeUpdates = cut > 0
    ? state.routeUpdates.filter(update => update.seq === null || update.seq >= cut)
    : state.routeUpdates;
  const records = [];
  for (const [key, record] of state.picked) {
    if (cut > 0 && record.seq !== null && record.seq < cut) {
      state.picked.delete(key);
      continue;
    }
    records.push(record);
  }
  const byOrder = records.slice().sort((a, b) => a.order - b.order);
  let routeIndex = 0;
  let currentProvider = '';
  let currentModel = '';
  for (const record of byOrder) {
    while (routeIndex < routeUpdates.length && routeUpdates[routeIndex].order < record.order) {
      const update = routeUpdates[routeIndex];
      currentProvider = update.provider;
      currentModel = update.model;
      routeIndex += 1;
    }
    record.routeProvider = currentProvider;
    record.routeModel = currentModel;
  }
  const row = zeroRow(state.id || state.header?.id || '');
  let lastMs = null;
  for (const record of records) {
    const provider = record.sourceProvider || record.routeProvider;
    const model = record.sourceModel || record.routeModel;
    for (const field of TOKEN_FIELDS) row[field] += finiteNonNegative(record.tokens[field]);
    const estimate = estimateEmbeddedCost(record.tokens, provider, model, record.timeMs ?? NaN);
    row.cost += estimate.cost;
    row.apiCost += estimate.cost;
    row.calls += 1;
    row.found = true;
    if (provider !== '') row.provider = provider;
    if (model !== '') row.model = model;
    if (record.timeMs !== null && (lastMs === null || record.timeMs > lastMs)) lastMs = record.timeMs;
  }
  row.input = round(row.input, 6);
  row.output = round(row.output, 6);
  row.cacheRead = round(row.cacheRead, 6);
  row.cacheWrite = round(row.cacheWrite, 6);
  row.reasoning = round(row.reasoning, 6);
  row.tokens = round(row.input + row.output + row.cacheRead + row.cacheWrite, 6);
  row.calls = round(row.calls, 6);
  row.cost = round(row.cost, 8);
  row.apiCost = round(row.apiCost, 8);
  row.lastAt = lastMs === null ? null : new Date(lastMs).toISOString();
  return row;
}

function zstdAvailableIn(options) {
  if (options.zstdAvailable === false) return false;
  return typeof zlib.zstdDecompressSync === 'function' && typeof zlib.zstdDecompress === 'function';
}

async function decompressFrame(frame, maxOutputLength, asyncMode) {
  if (asyncMode) {
    return await new Promise((resolve, reject) => {
      zlib.zstdDecompress(frame, { maxOutputLength }, (error, output) => {
        if (error) reject(error);
        else resolve(output);
      });
    });
  }
  return zlib.zstdDecompressSync(frame, { maxOutputLength });
}

/**
 * 扫描一份会话日志文件，返回 { ok:true, row, meta } 或 { ok:false, code, message }。
 * 明文与 zstd 都按块/帧读取，不把整份事件留在内存；异常只返回失败码，不向外抛。
 */
export async function scanSessionFile(filePath, options = {}) {
  const id = textOf(options.id);
  const isZstd = filePath.toLowerCase().endsWith('.zstd');
  if (isZstd && !zstdAvailableIn(options)) {
    return { ok: false, code: 'no-zstd', message: '当前 Node 不支持 zstd 解压' };
  }
  const chunkBytes = positiveInteger(options.chunkBytes, USAGE_SCAN_READ_CHUNK_BYTES);
  const maxDecompressed = positiveInteger(options.maxDecompressedBytes, USAGE_SCAN_MAX_DECOMPRESSED_BYTES);
  const maxLineBytes = positiveInteger(options.maxLineBytes, USAGE_SCAN_MAX_LINE_BYTES);
  const maxFrameBytes = positiveInteger(options.maxFrameBytes, USAGE_SCAN_MAX_FRAME_BYTES);
  const deadline = Number.isFinite(options.deadline) ? options.deadline : Infinity;
  const asyncMode = options.asyncDecompress === true;
  const signal = options.signal;
  let handle;
  try {
    handle = await fsp.open(filePath, 'r');
  } catch (error) {
    return {
      ok: false,
      code: error?.code === 'ENOENT' ? 'no-file' : 'read-error',
      message: errorText(error),
    };
  }
  try {
    const state = createLineState(id);
    const readBuffer = Buffer.allocUnsafe(chunkBytes);
    const pendingParts = [];
    let pendingBytes = 0;
    let tail = Buffer.alloc(0);
    let decompressedTotal = 0;
    let bytesRead = 0;

    const checkLimits = () => {
      if (signal?.aborted) throw new ScanError('aborted', '扫描已取消');
      if (Date.now() > deadline) throw new ScanError('timeout', '扫描超时');
    };
    const consumeBytes = bytes => {
      decompressedTotal += bytes.length;
      if (decompressedTotal > maxDecompressed) {
        throw new ScanError('decompress-limit', '单文件解压总量超过上限');
      }
      let position = 0;
      for (;;) {
        const newline = bytes.indexOf(10, position);
        if (newline < 0) break;
        const segment = bytes.subarray(position, newline);
        if (pendingBytes === 0) {
          if (segment.length > maxLineBytes) throw new ScanError('line-limit', '单行超过大小上限');
          processLineBuffer(state, segment);
        } else {
          if (pendingBytes + segment.length > maxLineBytes) throw new ScanError('line-limit', '单行超过大小上限');
          pendingParts.push(segment);
          const lineBuffer = Buffer.concat(pendingParts, pendingBytes + segment.length);
          pendingParts.length = 0;
          pendingBytes = 0;
          processLineBuffer(state, lineBuffer);
        }
        position = newline + 1;
      }
      if (position < bytes.length) {
        const rest = bytes.subarray(position);
        if (pendingBytes + rest.length > maxLineBytes) throw new ScanError('line-limit', '单行超过大小上限');
        pendingParts.push(Buffer.from(rest));
        pendingBytes += rest.length;
      }
    };
    // 宿主日志每个追加批次一个 zstd 帧，帧通常只有几 KB；同块内合并小批帧一次解压，
    // 显著减少解压调用开销，同时仍按帧边界校验、单批输出不超过单帧上限。
    const frameBatch = [];
    let frameBatchBytes = 0;
    const FRAME_BATCH_BYTES = 4 * 1024 * 1024;
    const decodeFrameChecked = async frame => {
      checkLimits();
      const remaining = maxDecompressed - decompressedTotal;
      if (remaining <= 0) throw new ScanError('decompress-limit', '单文件解压总量超过上限');
      const frameLimit = Math.min(remaining, maxFrameBytes);
      let plain;
      try {
        plain = await decompressFrame(frame, frameLimit, asyncMode);
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
          if (remaining <= maxFrameBytes) throw new ScanError('decompress-limit', '单文件解压总量超过上限');
          throw new ScanError('frame-limit', '解压帧超过大小上限');
        }
        throw new ScanError('bad-zstd', `zstd 解压失败：${errorText(error)}`);
      }
      checkLimits();
      consumeBytes(plain);
    };
    const flushFrameBatch = async () => {
      if (frameBatch.length === 0) return;
      const frames = frameBatch.splice(0, frameBatch.length);
      frameBatchBytes = 0;
      if (frames.length === 1) {
        await decodeFrameChecked(frames[0]);
      } else {
        const remaining = maxDecompressed - decompressedTotal;
        if (remaining <= 0) throw new ScanError('decompress-limit', '单文件解压总量超过上限');
        const combined = Buffer.concat(frames);
        let plain = null;
        try {
          plain = await decompressFrame(combined, Math.min(remaining, maxFrameBytes), asyncMode);
        } catch (error) {
          if (error?.code !== 'ERR_BUFFER_TOO_LARGE') {
            throw new ScanError('bad-zstd', `zstd 解压失败：${errorText(error)}`);
          }
          for (const frame of frames) await decodeFrameChecked(frame);
        }
        if (plain !== null) {
          checkLimits();
          consumeBytes(plain);
        }
      }
      if (asyncMode) await new Promise(resolve => setImmediate(resolve));
    };

    for (;;) {
      checkLimits();
      const chunk = await handle.read(readBuffer, 0, chunkBytes, null);
      checkLimits();
      if (chunk.bytesRead === 0) break;
      bytesRead += chunk.bytesRead;
      const data = tail.length > 0
        ? Buffer.concat([tail, readBuffer.subarray(0, chunk.bytesRead)])
        : readBuffer.subarray(0, chunk.bytesRead);
      tail = Buffer.alloc(0);
      if (!isZstd) {
        consumeBytes(data);
        if (asyncMode) await new Promise(resolve => setImmediate(resolve));
        continue;
      }
      let offset = 0;
      while (offset < data.length) {
        checkLimits();
        const frame = scanZstdFrame(data, offset);
        if (frame.status === 'invalid') throw new ScanError('bad-zstd', 'zstd 帧结构损坏');
        if (frame.status === 'incomplete') {
          await flushFrameBatch();
          if (data.length - offset > maxFrameBytes) {
            throw new ScanError('frame-limit', '压缩帧超过大小上限');
          }
          tail = Buffer.from(data.subarray(offset));
          break;
        }
        if (frame.end - offset > maxFrameBytes) throw new ScanError('frame-limit', '压缩帧超过大小上限');
        const slice = data.subarray(offset, frame.end);
        frameBatch.push(slice);
        frameBatchBytes += slice.length;
        offset = frame.end;
        if (frameBatchBytes >= FRAME_BATCH_BYTES || frameBatch.length >= 1024) {
          await flushFrameBatch();
        }
      }
      await flushFrameBatch();
    }
    await flushFrameBatch();
    if (isZstd && tail.length > 0) {
      throw new ScanError('bad-zstd', '文件末尾存在不完整 zstd 帧');
    }
    if (pendingBytes > 0) {
      const lineBuffer = pendingParts.length === 1
        ? pendingParts[0]
        : Buffer.concat(pendingParts, pendingBytes);
      pendingParts.length = 0;
      pendingBytes = 0;
      processLineBuffer(state, lineBuffer);
    }
    const row = finalizeScannedRow(state);
    return {
      ok: true,
      row,
      meta: { bytesRead, decompressedTotal, badLines: state.badLines, lines: state.order },
    };
  } catch (error) {
    if (error instanceof ScanError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'read-error', message: errorText(error) };
  } finally {
    try { await handle.close(); } catch { /* 关闭失败不影响扫描结论 */ }
  }
}

// ───────────────────────── 扫描任务（worker 与回退共用） ─────────────────────────

function createStats() {
  return {
    requested: 0,
    indexed: 0,
    cacheHits: 0,
    cacheMisses: 0,
    scanned: 0,
    skipped: 0,
    fallbacks: 0,
    statCalls: 0,
    cacheWritten: false,
    durationMs: 0,
  };
}

function resultForSkip(id, reason, message) {
  return { id, kind: 'skip', reason: reason || 'skipped', message: textOf(message) };
}

/**
 * 执行一次扫描任务。worker 与显式诊断路径都调用本函数；
 * 结果逐条经 hooks.onBatch 回传（小行，不含日志原文）。
 */
export async function runUsageScanJob(job, hooks = {}) {
  const startedAt = Date.now();
  const deadline = Number.isFinite(job.deadlineEpoch)
    ? job.deadlineEpoch
    : startedAt + positiveNumber(job.totalBudgetMs, USAGE_SCAN_TOTAL_TIMEOUT_MS);
  const sessionTimeoutMs = positiveNumber(job.sessionTimeoutMs, USAGE_SCAN_SESSION_TIMEOUT_MS);
  const maxFiles = positiveInteger(job.maxFiles, USAGE_SCAN_MAX_FILES);
  const batchSize = positiveInteger(job.statBatch, USAGE_SCAN_STAT_BATCH);
  const maxLineBytes = positiveInteger(job.maxLineBytes, USAGE_SCAN_MAX_LINE_BYTES);
  const maxDecompressedBytes = positiveInteger(job.maxDecompressedBytes, USAGE_SCAN_MAX_DECOMPRESSED_BYTES);
  const maxFrameBytes = positiveInteger(job.maxFrameBytes, USAGE_SCAN_MAX_FRAME_BYTES);
  const cacheEnabled = job.cacheEnabled !== false && textOf(job.cacheFile) !== '';
  const sessionsRoot = textOf(job.sessionsRoot) || usageScanSessionsRootOf(job);
  const cacheFile = cacheEnabled ? (textOf(job.cacheFile) || usageScanCacheFileOf(job)) : '';
  const stats = createStats();
  const rawIds = Array.isArray(job.ids) ? job.ids : [];
  const ids = [];
  const seenIds = new Set();
  for (const rawId of rawIds) {
    const id = textOf(rawId);
    if (!isValidSessionId(id) || seenIds.has(id)) continue;
    seenIds.add(id);
    ids.push(id);
  }
  stats.requested = ids.length;
  const results = [];
  const emit = result => {
    results.push(result);
    if (typeof hooks.onBatch === 'function') {
      try { hooks.onBatch([result]); } catch { /* 通知主线程失败不影响扫描 */ }
    }
  };
  const emitSkip = (id, reason, message) => {
    stats.skipped += 1;
    emit(resultForSkip(id, reason, message));
  };
  const emitFallback = (id, reason) => {
    stats.fallbacks += 1;
    emit({ id, kind: 'fallback', reason: reason || 'no-file' });
  };

  if (Date.now() >= deadline) {
    for (const id of ids) emitSkip(id, 'budget', '总预算已用完');
    stats.durationMs = Date.now() - startedAt;
    return { results, stats, timedOut: true };
  }

  let index;
  try {
    index = await buildSessionLogIndex(sessionsRoot, { deadline });
  } catch (error) {
    index = { ok: false, map: new Map(), complete: false, reason: errorText(error) };
  }
  stats.indexed = index.map.size;

  let cacheState = { entries: new Map(), valid: false, exists: false, reason: '', needsRewrite: false };
  if (cacheEnabled) {
    try {
      cacheState = await loadUsageSessionCache(cacheFile, {
        maxEntries: positiveInteger(job.maxCacheEntries, USAGE_SCAN_MAX_CACHE_ENTRIES),
        maxFileBytes: positiveInteger(job.maxCacheFileBytes, USAGE_SCAN_MAX_CACHE_FILE_BYTES),
      });
    } catch {
      cacheState = { entries: new Map(), valid: false, exists: false, reason: '', needsRewrite: false };
    }
  }
  const cacheEntries = cacheState.entries;
  let cacheDirty = false;
  const anyRequestedIndexed = ids.some(id => index.map.has(id));
  if (cacheEnabled && index.ok && index.complete) {
    for (const cachedId of [...cacheEntries.keys()]) {
      if (!index.map.has(cachedId) && (seenIds.has(cachedId) || anyRequestedIndexed)) {
        cacheEntries.delete(cachedId);
        cacheDirty = true;
      }
    }
  }

  const toProcess = [];
  for (const id of ids) {
    if (toProcess.length >= maxFiles) emitSkip(id, 'max-files', `超过文件数上限 ${maxFiles}`);
    else toProcess.push(id);
  }

  const zstdAvailable = zstdAvailableIn({
    zstdAvailable: job.disableZstd === true ? false : undefined,
  });
  let stopAll = false;
  let timedOut = false;

  for (let startIndex = 0; startIndex < toProcess.length; startIndex += batchSize) {
    const chunk = toProcess.slice(startIndex, startIndex + batchSize);
    if (stopAll || Date.now() >= deadline) {
      timedOut = true;
      for (const id of chunk) emitSkip(id, 'budget', '总预算已用完');
      stopAll = true;
      continue;
    }
    const prepared = await Promise.all(chunk.map(async id => {
      const indexEntry = index.map.get(id);
      if (!indexEntry) return { id, kind: 'fallback', reason: 'no-file' };
      stats.statCalls += 1;
      let stat;
      try {
        stat = await fsp.stat(indexEntry.path);
      } catch (error) {
        if (error?.code === 'ENOENT') return { id, kind: 'fallback', reason: 'no-file' };
        return { id, kind: 'skip', reason: 'stat-error', message: errorText(error) };
      }
      if (!stat.isFile()) return { id, kind: 'skip', reason: 'stat-error', message: '日志路径不是普通文件' };
      const cached = cacheEntries.get(id);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        stats.cacheHits += 1;
        return { id, kind: 'row', source: 'cache', row: cached.row };
      }
      stats.cacheMisses += 1;
      return {
        id,
        kind: 'scan',
        path: indexEntry.path,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      };
    }));

    for (const item of prepared) {
      if (item.kind === 'fallback') {
        emitFallback(item.id, item.reason);
        continue;
      }
      if (item.kind === 'skip') {
        emitSkip(item.id, item.reason, item.message);
        continue;
      }
      if (item.kind === 'row') {
        emit({ id: item.id, kind: 'row', source: item.source, row: item.row });
        continue;
      }
      if (stopAll || Date.now() >= deadline) {
        timedOut = true;
        stopAll = true;
        emitSkip(item.id, 'budget', '总预算已用完');
        continue;
      }
      if (item.path.toLowerCase().endsWith('.zstd') && !zstdAvailable) {
        emitFallback(item.id, 'no-zstd');
        if (cacheEntries.delete(item.id)) cacheDirty = true;
        continue;
      }
      const sessionDeadline = Math.min(deadline, Date.now() + sessionTimeoutMs);
      const scanned = await scanSessionFile(item.path, {
        id: item.id,
        deadline: sessionDeadline,
        asyncDecompress: hooks.asyncDecompress === true,
        zstdAvailable,
        maxDecompressedBytes,
        maxLineBytes,
        maxFrameBytes,
        chunkBytes: positiveInteger(job.chunkBytes, USAGE_SCAN_READ_CHUNK_BYTES),
        signal: hooks.signal,
      });
      if (scanned.ok) {
        const row = { ...scanned.row, id: item.id };
        stats.scanned += 1;
        cacheEntries.set(item.id, { size: item.size, mtimeMs: item.mtimeMs, row });
        cacheDirty = true;
        emit({ id: item.id, kind: 'row', source: 'scan', row });
        continue;
      }
      if (scanned.code === 'no-zstd') {
        emitFallback(item.id, 'no-zstd');
      } else if (scanned.code === 'no-file') {
        emitFallback(item.id, 'no-file');
      } else {
        emitSkip(item.id, scanned.code, scanned.message);
      }
      if (cacheEntries.delete(item.id)) cacheDirty = true;
      if (Date.now() >= deadline) {
        timedOut = true;
        stopAll = true;
      }
    }
  }

  if (stopAll) {
    const emitted = new Set(results.map(result => result.id));
    for (const id of toProcess) {
      if (!emitted.has(id)) emitSkip(id, 'budget', '总预算已用完');
    }
  }

  if (cacheEnabled && cacheDirty) {
    const saved = await saveUsageSessionCache(cacheFile, cacheEntries, {
      maxEntries: positiveInteger(job.maxCacheEntries, USAGE_SCAN_MAX_CACHE_ENTRIES),
      maxFileBytes: positiveInteger(job.maxCacheFileBytes, USAGE_SCAN_MAX_CACHE_FILE_BYTES),
      quiet: job.quiet === true,
    });
    stats.cacheWritten = saved.ok === true;
  }
  stats.durationMs = Date.now() - startedAt;
  return { results, stats, timedOut };
}

// ───────────────────────── worker 驱动、回退与汇总 ─────────────────────────

function runWorkerJob(workerScript, job, deadlineEpoch) {
  return new Promise(resolve => {
    let worker;
    try {
      const script = typeof workerScript === 'function'
        ? workerScript()
        : (workerScript === undefined || workerScript === null
          ? new URL('./usage-scan-worker.js', import.meta.url)
          : (typeof workerScript === 'string' ? pathToFileURL(path.resolve(workerScript)) : workerScript));
      worker = new Worker(script, { workerData: job, execArgv: [] });
    } catch (error) {
      resolve({ unavailable: true, error: errorText(error), results: [] });
      return;
    }
    runtime.workersStarted += 1;
    runtime.activeWorkers += 1;
    runtime.maxActiveWorkers = Math.max(runtime.maxActiveWorkers, runtime.activeWorkers);
    const results = [];
    let settled = false;
    let released = false;
    let timer = null;
    const release = () => {
      if (released) return;
      released = true;
      runtime.activeWorkers -= 1;
    };
    const finish = outcome => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      const done = () => {
        release();
        resolve({ ...outcome, results });
      };
      try {
        worker.removeAllListeners();
        const terminated = worker.terminate();
        if (terminated && typeof terminated.then === 'function') terminated.then(done, done);
        else done();
      } catch {
        done();
      }
    };
    const waitMs = Math.max(1, deadlineEpoch - Date.now());
    timer = setTimeout(() => {
      finish({ timedOut: true, workerFailed: false, failure: 'timeout' });
    }, waitMs);
    worker.on('message', message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'batch' && Array.isArray(message.results)) {
        for (const item of message.results) {
          if (item && typeof item === 'object') results.push(item);
        }
        return;
      }
      if (message.type === 'done') {
        finish({
          timedOut: message.timedOut === true,
          workerFailed: false,
          stats: message.stats && typeof message.stats === 'object' ? message.stats : {},
        });
        return;
      }
      if (message.type === 'error') {
        finish({
          timedOut: false,
          workerFailed: true,
          failure: textOf(message.message) || '扫描线程报错',
        });
      }
    });
    worker.on('error', error => {
      finish({ timedOut: false, workerFailed: true, failure: errorText(error) });
    });
    worker.on('exit', code => {
      if (settled) return;
      finish({
        timedOut: false,
        workerFailed: true,
        failure: `扫描线程提前退出（code ${String(code)}）`,
      });
    });
  });
}

const REASON_LABELS = {
  'bad-zstd': '压缩日志损坏',
  'bad-header': '会话首行不可读',
  'line-limit': '单行超限',
  'decompress-limit': '解压总量超限',
  'frame-limit': '解压帧超限',
  timeout: '单会话超时',
  budget: '总预算用尽',
  'seeded-boundary': '继承切点缺失',
  aborted: '扫描取消',
  'read-error': '文件不可读',
  'stat-error': '文件元数据读取失败',
  'max-files': '超过文件数上限',
  'worker-failed': '扫描线程失败',
  skipped: '未处理',
};

function reasonLabel(reason) {
  return REASON_LABELS[reason] || reason || '其它原因';
}

function summarizeOutcome(ids, outcome, extraNotes = []) {
  const seen = new Set();
  const rows = new Map();
  const fallbacks = [];
  const skippedReasons = new Map();
  for (const item of outcome.results || []) {
    if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.kind === 'row' && item.row && typeof item.row === 'object') {
      rows.set(item.id, item.row);
    } else if (item.kind === 'fallback') {
      fallbacks.push(item.id);
    } else {
      const reason = textOf(item.reason) || 'skipped';
      skippedReasons.set(reason, (skippedReasons.get(reason) || 0) + 1);
    }
  }
  for (const id of ids) {
    if (seen.has(id)) continue;
    if (outcome.timedOut) {
      skippedReasons.set('budget', (skippedReasons.get('budget') || 0) + 1);
    } else if (outcome.workerFailed) {
      skippedReasons.set('worker-failed', (skippedReasons.get('worker-failed') || 0) + 1);
    } else {
      skippedReasons.set('skipped', (skippedReasons.get('skipped') || 0) + 1);
    }
  }
  let skipped = 0;
  for (const count of skippedReasons.values()) skipped += count;
  const notes = [...extraNotes];
  if (skipped > 0) {
    const parts = [...skippedReasons.entries()].map(([reason, count]) => `${reasonLabel(reason)} ${count}`);
    notes.push(`冷会话快速扫描跳过 ${skipped} 个会话（${parts.join('、')}）`);
  }
  if (outcome.workerFailed) {
    notes.push(`冷会话快速扫描线程失败（${outcome.failure || '未知错误'}），未完成会话已跳过`);
  } else if (outcome.timedOut) {
    notes.push('冷会话快速扫描达到总预算，未完成会话已跳过（可重试）');
  }
  const baseStats = outcome.stats && typeof outcome.stats === 'object' ? outcome.stats : {};
  const stats = {
    requested: ids.length,
    indexed: Number(baseStats.indexed) || 0,
    cacheHits: Number(baseStats.cacheHits) || 0,
    cacheMisses: Number(baseStats.cacheMisses) || 0,
    scanned: Number(baseStats.scanned) || 0,
    skipped,
    fallbacks: fallbacks.length,
    statCalls: Number(baseStats.statCalls) || 0,
    cacheWritten: baseStats.cacheWritten === true,
    durationMs: Number(baseStats.durationMs) || 0,
  };
  if (stats.cacheHits === 0 && stats.scanned === 0) {
    for (const item of outcome.results || []) {
      if (item?.kind === 'row') {
        if (item.source === 'cache') stats.cacheHits += 1;
        else stats.scanned += 1;
      }
    }
  }
  return {
    rows,
    fallbacks,
    skipped,
    notes,
    timedOut: outcome.timedOut === true,
    stats,
  };
}

function withScanLock(task) {
  const run = scanQueueTail.then(task, task);
  scanQueueTail = run.then(() => undefined, () => undefined);
  return run;
}

/**
 * 扫描一批冷会话：同一进程内串行只允许一个扫描任务；正常请求仅使用专用 worker，
 * 不可用时报告未计入的会话。返回 { rows:Map, fallbacks:string[], skipped, notes, timedOut, stats }。
 */
export async function scanColdSessionUsages(options = {}) {
  const rawIds = Array.isArray(options.ids) ? options.ids : [];
  const ids = [];
  const seen = new Set();
  for (const rawId of rawIds) {
    const id = textOf(rawId);
    if (!isValidSessionId(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  const totalBudgetMs = positiveNumber(options.totalTimeoutMs, USAGE_SCAN_TOTAL_TIMEOUT_MS);
  const deadlineEpoch = Number.isFinite(options.deadlineEpoch)
    ? options.deadlineEpoch
    : Date.now() + totalBudgetMs;
  const sessionsRoot = usageScanSessionsRootOf(options);
  const cacheEnabled = options.cacheEnabled !== false;
  const cacheFile = cacheEnabled ? usageScanCacheFileOf(options) : '';
  const job = {
    ids,
    sessionsRoot,
    cacheFile,
    cacheEnabled,
    deadlineEpoch,
    totalBudgetMs,
    sessionTimeoutMs: positiveNumber(options.sessionTimeoutMs, USAGE_SCAN_SESSION_TIMEOUT_MS),
    maxFiles: positiveInteger(options.maxFiles, USAGE_SCAN_MAX_FILES),
    maxLineBytes: positiveInteger(options.maxLineBytes, USAGE_SCAN_MAX_LINE_BYTES),
    maxDecompressedBytes: positiveInteger(options.maxDecompressedBytes, USAGE_SCAN_MAX_DECOMPRESSED_BYTES),
    maxFrameBytes: positiveInteger(options.maxFrameBytes, USAGE_SCAN_MAX_FRAME_BYTES),
    chunkBytes: positiveInteger(options.chunkBytes, USAGE_SCAN_READ_CHUNK_BYTES),
    statBatch: positiveInteger(options.statBatch, USAGE_SCAN_STAT_BATCH),
    maxCacheEntries: positiveInteger(options.maxCacheEntries, USAGE_SCAN_MAX_CACHE_ENTRIES),
    maxCacheFileBytes: positiveInteger(options.maxCacheFileBytes, USAGE_SCAN_MAX_CACHE_FILE_BYTES),
    disableZstd: options.disableZstd === true,
    quiet: options.quiet === true,
  };
  if (ids.length === 0) {
    return { rows: new Map(), fallbacks: [], skipped: 0, notes: [], timedOut: false, stats: createStats() };
  }
  return withScanLock(async () => {
    runtime.activeTasks += 1;
    try {
      if (Date.now() >= deadlineEpoch) {
        const skipped = ids.length;
        return {
          rows: new Map(),
          fallbacks: [],
          skipped,
          notes: [`冷会话快速扫描跳过 ${skipped} 个会话（${reasonLabel('budget')} ${skipped}）`, '冷会话快速扫描达到总预算，未完成会话已跳过（可重试）'],
          timedOut: true,
          stats: { ...createStats(), requested: ids.length, skipped },
        };
      }
      // 仅显式测试/诊断模式可在调用线程扫描；正常请求失败即降级。
      if (options.useWorker === false || options.workerMode === 'off') {
        const outcome = await runUsageScanJob(job, { asyncDecompress: true });
        return summarizeOutcome(ids, outcome, []);
      }
      if (typeof Worker !== 'function') {
        return summarizeOutcome(ids, { workerFailed: true, failure: '扫描线程不可用' });
      }
      const outcome = await runWorkerJob(options.workerScript, job, deadlineEpoch);
      if (outcome.unavailable) {
        return summarizeOutcome(ids, { ...outcome, workerFailed: true, failure: outcome.error });
      }
      return summarizeOutcome(ids, outcome);
    } finally {
      runtime.activeTasks -= 1;
    }
  });
}
