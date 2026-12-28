/**
 * 商讨插件的自带工具箱（不引用任何别的包）。
 *
 * 只做四件事，全部是纯函数或只碰一个 JSON 文件：
 * - 链接表读写：`discuss-links.json` 形如 { "<子会话id>": { "父": "<父会话id>", "建于": "..." } }
 * - 会话摘要：把 readSurface 的 events 压成「用户/助手/系统注入」正文，按轮数与字数封顶
 * - cwd 判定：两个路径字符串必须完全相等才放行
 * - 投递：走宿主 schedule 服务 create → run → delete，取回 messageId
 *
 * 系统衔接材料的固定标识（P109 旧注入 `INJECT_MARKER`、P198 现状卡 `CARD_MARKER`）
 * 与说者标记 `ROLE_TAGS` 也放在这里：写盘侧、读回侧与展示识别只认这一处常量。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 宿主数据目录（P101）：读 DSH_HOME，缺省回落 ~/.dsh-new。
 * 只在运行期算，不写死任何一台机器的绝对路径；与 dispatch\guard.js 的同名函数同口径。
 */
export function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  return configured === '' ? path.join(os.homedir(), '.dsh-new') : configured;
}

/** 链接表默认位置；patch 的 config.linksFile 可覆盖。 */
export const DEFAULT_LINKS_FILE = path.join(dshHome(), 'storages', 'discuss-links.json');

/** 会话 id 形状（宿主用 session-<uuid>）。 */
export const SESSION_ID = /^session-[A-Za-z0-9-]{8,}$/u;

/** 默认摘要口径：最近 8 轮、每条 400 字、总量 6000 字。 */
export const SUMMARY_DEFAULT = Object.freeze({ turns: 8, perItem: 400, total: 6000 });

/** 详细摘要口径：最近 30 轮、每条 400 字、总量 20000 字。 */
export const SUMMARY_DETAIL = Object.freeze({ turns: 30, perItem: 400, total: 20000 });

/** 投递正文首行前缀。 */
export const SYNC_PREFIX = '〔商讨｜来自';

/**
 * P201 投递的文档指针与防全文复制口径（单一真相源）。
 * - 文档路径只接受调用方 cwd 内的绝对路径；解析符号链接后仍必须落在 cwd 内。
 * - 只读 UTF-8 文本（可带 BOM）；二进制、非法 UTF-8、含控制字符或超过上限都明确拒绝。
 * - 防复制只作用于「给了文档路径且文件可读」的调用：先比归一化全文，再比正文内容 shingle 覆盖率。
 */
export const SYNC_DOC_KEYS = Object.freeze(['文档路径', 'documentPath', 'docPath', 'document_path', 'doc_path']);
export const SYNC_INLINE_KEYS = Object.freeze(['内嵌全文', 'inlineFullText', 'inline_full_text', 'allowFullText', 'allow_full_text', 'embedFullText']);
export const SYNC_DOC_MAX_BYTES = 2 * 1024 * 1024;
export const SYNC_COPY_MIN_CHARS = 120;
export const SYNC_COPY_SHINGLE = 8;
export const SYNC_COPY_THRESHOLD = 0.85;
export const SYNC_DOC_FULLTEXT_CODE = 'discuss_doc_fulltext_copy';
export const SYNC_DOC_FULLTEXT_EMBEDDED_CODE = 'discuss_doc_fulltext_embedded';

/** 文档指针取值的可读错误：{present:false} / {present:true, raw} / {present:true, invalid:true}。 */
export function documentPathOf(args) {
  if (args === null || typeof args !== 'object') return { present: false };
  let found = null;
  for (const key of SYNC_DOC_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(args, key)) continue;
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (typeof value !== 'string') return { present: true, invalid: true, raw: value };
    const trimmed = value.trim();
    if (found !== null && found !== trimmed) return { present: true, invalid: true, raw: trimmed, conflict: true };
    found = trimmed;
  }
  if (found === null) return { present: false };
  return { present: true, raw: found };
}

/** 是否显式声明「用户明确要求内嵌全文」：只认布尔 true，字符串不算，避免模型随手写个 true 绕过。 */
export function inlineFullTextOf(args) {
  if (args === null || typeof args !== 'object') return false;
  return SYNC_INLINE_KEYS.some(key => args[key] === true);
}

/** 展示口径的文本归一化：NFC、去 BOM、统一换行、去行尾空白、合并重复换行、去首尾空白。 */
export function normalizeSyncText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/^\uFEFF/u, '')
    .normalize('NFC')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{2,}/gu, '\n')
    .trim();
}

/** 近似比较用的内容形式：只留字母、数字、组合记号，转小写；忽略空白、标点与 Markdown 装饰。 */
export function syncContentOf(text) {
  if (typeof text !== 'string') return '';
  return (text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).join('');
}

function shingleCounts(content, size) {
  const counts = new Map();
  for (let index = 0; index + size <= content.length; index += 1) {
    const key = content.slice(index, index + size);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * 确定性比较「总结」与文档正文：返回是否疑似整文复制及读数，不改动入参。
 * - exact_whole_copy：归一化后逐字相等（容忍空白、换行、BOM、全半角兼容差异、行尾空白）。
 * - whole_copy_content_equal：去掉所有空白、标点与 Markdown 装饰后内容序列相等。
 * - near_full_copy：文档内容 ≥ 120 字时，文档的 8 字 shingle（按出现次数计）有 ≥ 85% 出现在总结里。
 * 无文档路径的旧调用不进入这里，因此长摘要本身不会被误伤。
 */
export function inspectSyncCopy(summaryText, docText) {
  const docNormalized = normalizeSyncText(docText);
  const summaryNormalized = normalizeSyncText(summaryText);
  const docContent = syncContentOf(docText);
  const summaryContent = syncContentOf(summaryText);
  const metrics = {
    docChars: docNormalized.length,
    summaryChars: summaryNormalized.length,
    docContentChars: docContent.length,
    summaryContentChars: summaryContent.length,
    normalizedEqual: false,
    contentEqual: false,
    shingleSize: SYNC_COPY_SHINGLE,
    coverage: null,
    threshold: SYNC_COPY_THRESHOLD,
    minChars: SYNC_COPY_MIN_CHARS,
  };
  if (docNormalized === '') return { blocked: false, reason: 'empty_document', metrics };
  if (docNormalized === summaryNormalized) {
    metrics.normalizedEqual = true;
    metrics.contentEqual = docContent === summaryContent;
    return { blocked: true, reason: 'exact_whole_copy', metrics };
  }
  if (docContent !== '' && docContent === summaryContent) {
    metrics.contentEqual = true;
    metrics.normalizedEqual = false;
    return { blocked: true, reason: 'whole_copy_content_equal', metrics };
  }
  if (docContent.length >= SYNC_COPY_MIN_CHARS) {
    const docCounts = shingleCounts(docContent, SYNC_COPY_SHINGLE);
    const summaryCounts = shingleCounts(summaryContent, SYNC_COPY_SHINGLE);
    let total = 0;
    let covered = 0;
    for (const [shingle, count] of docCounts) {
      total += count;
      const inSummary = summaryCounts.get(shingle) ?? 0;
      covered += Math.min(count, inSummary);
    }
    const coverage = total === 0 ? 0 : covered / total;
    metrics.coverage = Math.round(coverage * 10000) / 10000;
    if (coverage >= SYNC_COPY_THRESHOLD) {
      return { blocked: true, reason: 'near_full_copy', metrics };
    }
  }
  return { blocked: false, reason: 'summary_ok', metrics };
}

const SYNC_DOC_MESSAGES = Object.freeze({
  discuss_doc_invalid_path: '文档路径非法：必须是本窗工作目录内某个文本文件的绝对路径（从盘符或根目录 / 开始）；相对路径、非字符串、歧义别名或含非法字符都不行。请改传正确的绝对路径，或不要传 文档路径。',
  discuss_doc_forbidden: '文档路径超出本窗工作目录，拒绝读取与投递。请改指向本窗工作目录内的文档；越界文件的内容不会被读入投递正文。',
  discuss_doc_not_found: '文档路径指向的文件不存在。请核对绝对路径是否写错；如果文档还没落盘，不要传 文档路径，把结论摘要直接写进 总结。',
  discuss_doc_not_file: '文档路径不是普通文件（可能是目录或设备）。请指向具体的文本文件，或不要传 文档路径。',
  discuss_doc_unreadable: '文档路径存在但读不了（权限或系统错误）。这次没有投递，也没有假装已附带文档；请修复可读性后重试，或改传不依赖该文件的纯摘要。',
  discuss_doc_not_text: '文档路径指向的不是 UTF-8 文本文件（二进制、损坏编码或含控制字符）。工具不读取它的正文当文档，也没有投递；请改指向 UTF-8 文本，或不要传 文档路径。',
  discuss_doc_too_large: '文档超过 2 MiB 上限，拒绝当作可校验的文档读取，这次没有投递。请改为直接给短摘要，或把文档拆小后再投。',
});

/** 文档指针失败的统一结构；不携带任何文件正文。 */
export function syncDocFailure(code, extra = {}) {
  const message = SYNC_DOC_MESSAGES[code] ?? '文档路径处理失败。';
  return {
    ok: false,
    code,
    error: { name: 'DiscussError', code, message },
    ...extra,
    hint: '本次未投递。请按提示修正 文档路径，或不要传 文档路径 而只投可独立阅读的摘要；不要假称文档已同步。',
  };
}

function mapDocFsError(error, fallback) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'discuss_doc_not_found';
  if (code === 'EISDIR') return 'discuss_doc_not_file';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' || code === 'EMFILE' || code === 'ENFILE') return 'discuss_doc_unreadable';
  if (code === 'ELOOP' || code === 'EINVAL' || code === 'ENAMETOOLONG') return 'discuss_doc_invalid_path';
  return fallback;
}

function insideRoot(root, target) {
  const fold = value => (process.platform === 'win32' ? value.toLowerCase() : value);
  const rel = path.relative(fold(root), fold(target));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * 校验并读取文档指针所指的文本文件。
 * @param rawPath 已由 documentPathOf 取出的去空白字符串
 * @param cwd 调用方商讨窗 cwd
 * @param io 测试可注入的 fs 适配（readFileSync/realpathSync/statSync），生产用真实 fs
 * @returns {ok:true, path, bytes, chars, text} 或 {ok:false, code, error, hint, ...}
 */
export function resolveSyncDocument(rawPath, cwd, io = {}) {
  const readFileSync = io.readFileSync ?? fs.readFileSync;
  const realpathSync = io.realpathSync ?? fs.realpathSync.native ?? fs.realpathSync;
  const statSync = io.statSync ?? fs.statSync;
  if (typeof rawPath !== 'string' || rawPath.trim() === '' || rawPath.includes('\u0000') || typeof cwd !== 'string' || cwd.trim() === '' || !path.isAbsolute(cwd) || !path.isAbsolute(rawPath.trim())) {
    return syncDocFailure('discuss_doc_invalid_path', { document: { path: typeof rawPath === 'string' ? rawPath : null } });
  }
  const raw = rawPath.trim();
  let lexicalRoot;
  let lexicalTarget;
  try {
    lexicalRoot = path.resolve(cwd);
    lexicalTarget = path.resolve(raw);
  } catch {
    return syncDocFailure('discuss_doc_invalid_path', { document: { path: raw } });
  }
  // 先做词法包含判断：显然在 cwd 外的路径连 realpath/stat 都不碰。
  if (!insideRoot(lexicalRoot, lexicalTarget)) {
    return syncDocFailure('discuss_doc_forbidden', { document: { path: raw } });
  }
  let rootReal;
  let fileReal;
  try {
    rootReal = realpathSync(lexicalRoot);
  } catch (error) {
    return syncDocFailure('discuss_doc_forbidden', { document: { path: raw }, detail: typeof error?.code === 'string' ? error.code : undefined });
  }
  try {
    fileReal = realpathSync(lexicalTarget);
  } catch (error) {
    const code = mapDocFsError(error, 'discuss_doc_unreadable');
    return syncDocFailure(code, { document: { path: raw }, detail: typeof error?.code === 'string' ? error.code : undefined });
  }
  // 解析符号链接后再判一次，防止 cwd 内的链接指向工作目录外。
  if (!insideRoot(rootReal, fileReal)) {
    return syncDocFailure('discuss_doc_forbidden', { document: { path: raw }, resolved: fileReal });
  }
  let stat;
  try {
    stat = statSync(fileReal);
  } catch (error) {
    return syncDocFailure(mapDocFsError(error, 'discuss_doc_unreadable'), { document: { path: fileReal }, detail: typeof error?.code === 'string' ? error.code : undefined });
  }
  if (stat === null || typeof stat !== 'object' || typeof stat.isFile !== 'function' || !stat.isFile()) {
    return syncDocFailure('discuss_doc_not_file', { document: { path: fileReal } });
  }
  if (typeof stat.size === 'number' && stat.size > SYNC_DOC_MAX_BYTES) {
    return syncDocFailure('discuss_doc_too_large', { document: { path: fileReal, bytes: stat.size } });
  }
  let buffer;
  try {
    buffer = readFileSync(fileReal);
  } catch (error) {
    return syncDocFailure(mapDocFsError(error, 'discuss_doc_unreadable'), { document: { path: fileReal }, detail: typeof error?.code === 'string' ? error.code : undefined });
  }
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
    return syncDocFailure('discuss_doc_unreadable', { document: { path: fileReal } });
  }
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (bytes.length > SYNC_DOC_MAX_BYTES) {
    return syncDocFailure('discuss_doc_too_large', { document: { path: fileReal, bytes: bytes.length } });
  }
  if (bytes.includes(0)) {
    return syncDocFailure('discuss_doc_not_text', { document: { path: fileReal, bytes: bytes.length } });
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return syncDocFailure('discuss_doc_not_text', { document: { path: fileReal, bytes: bytes.length } });
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)) {
    return syncDocFailure('discuss_doc_not_text', { document: { path: fileReal, bytes: bytes.length } });
  }
  return { ok: true, path: fileReal, bytes: bytes.length, chars: text.length, text };
}

/**
 * 商讨注入块的首行标识（P109）。
 * 注入载荷的第一行固定写它；读回侧（`dialogOf`）靠它把整块认成「系统注入」，
 * 不再当成一条真人发言。写盘侧与读回侧共用这一个常量，只有一处真相源。
 */
export const INJECT_MARKER = '〔源窗上下文｜自动注入〕';

/**
 * P198 商讨窗随启《项目现状卡》的首行固定标识与生产者来源。
 * 现状卡以 `source.kind='discuss'` 落盘（非 user、非退役 plugin）：宿主 UI 据此把它归为
 * 默认折叠的上下文注入行；guard.dialogOf 的 source 过滤让它不进入 read_source 摘要。
 */
export const CARD_MARKER = '〔商讨衔接｜项目现状卡｜自动生成〕';
export const CARD_SOURCE_KIND = 'discuss';

/**
 * 注入载荷里每条正文前的说者标记（P109）。
 * 源窗的说话人只有这几种：真人用户、助手、宿主自带的系统注入（AGENTS.md、时间戳等）。
 */
export const ROLE_TAGS = Object.freeze({ 用户: '[用户]', 助手: '[助手]', 系统: '[系统]' });

/** 读回时注入块归的这一档（不是真人发言，不计入轮数）。 */
export const INJECT_ROLE = '系统注入';

/** 这段正文是不是现状卡衔接材料：首行就是现状卡固定标识。 */
export function isCardBlock(text) {
  if (typeof text !== 'string') return false;
  const first = text.split('\n', 1)[0].trim();
  return first === CARD_MARKER;
}

/** 这段正文是不是商讨自动衔接块（旧源窗注入或 P198 现状卡）：首行就是固定标识。 */
export function isInjectBlock(text) {
  if (typeof text !== 'string') return false;
  const first = text.split('\n', 1)[0].trim();
  return first === INJECT_MARKER || first === CARD_MARKER;
}

/** 投递任务的兜底触发时间：正常路径 run 后立刻删除。 */
const FALLBACK_DELAY_SECONDS = 120;

/** 去空白后的文本；非字符串一律视为空串。 */
export function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 读 JSON：{exists:false} / {exists:true,value} / {exists:true,error}。 */
export function readJson(file) {
  if (typeof file !== 'string' || file === '' || !fs.existsSync(file)) return { exists: false };
  try {
    return { exists: true, value: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')) };
  } catch (error) {
    return { exists: true, error };
  }
}

/** 原子写 JSON：先写 .tmp，再 rename 覆盖。 */
export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 把链接表规整成 { 子id: {父, 建于} }；坏文件按空表处理。 */
export function normalizeLinks(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const links = {};
  for (const [child, entry] of Object.entries(source)) {
    if (!SESSION_ID.test(child)) continue;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const parent = nonEmpty(entry['父']);
    if (!SESSION_ID.test(parent)) continue;
    links[child] = {
      父: parent,
      建于: nonEmpty(entry['建于']) || new Date().toISOString(),
    };
  }
  return links;
}

/** 读链接表；不存在或坏文件都按空表处理。 */
export function readLinks(file) {
  const read = readJson(file);
  if (!read.exists || read.error !== undefined) return {};
  return normalizeLinks(read.value);
}

/** 某子会话的父会话 id；没有返回空串。 */
export function parentOf(links, childId) {
  const entry = links?.[childId];
  return entry !== undefined && typeof entry['父'] === 'string' ? entry['父'] : '';
}

/**
 * 记一条子→父链接，写盘后返回整张表。
 * 同一条子会话再记一次：保留最早的「建于」，只覆盖父与标题。
 */
export function addLink(file, childId, parentId, createdAt = '') {
  if (!SESSION_ID.test(childId)) throw new Error(`子会话 id 不合法：${String(childId)}`);
  if (!SESSION_ID.test(parentId)) throw new Error(`父会话 id 不合法：${String(parentId)}`);
  if (childId === parentId) throw new Error('父子会话不能是同一个会话');
  const links = readLinks(file);
  const previous = links[childId];
  links[childId] = {
    父: parentId,
    建于: previous !== undefined ? previous['建于'] : (nonEmpty(createdAt) || new Date().toISOString()),
  };
  writeJsonAtomic(file, links);
  return links;
}

/**
 * 从一条消息里取可见正文：只收 text 块，工具调用/图片/文件块跳过。
 * @param value 消息本体（{content:[...]}）或直接是字符串
 */
export function textOf(value) {
  if (typeof value === 'string') return value;
  const content = value?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text);
  }
  return parts.join('\n');
}

/** 截到 n 字，超出补省略号（省略号计入 n 字）。 */
export function clip(text, n) {
  if (typeof text !== 'string') return '';
  if (!Number.isSafeInteger(n) || n <= 0) return '';
  return text.length <= n ? text : `${text.slice(0, n - 1)}…`;
}

/**
 * 一条事件的正文与角色；不是用户/助手正文就返回 null。
 * 用户消息只看真人与投递（source.kind 不是 user 的注入上下文不算）。
 *
 * 系统注入/自动衔接块（旧 P109 `INJECT_MARKER` 或 P198 现状卡首行标识）一律不归对话：
 * read_source 只收同目录真人的消息与助手最终正文，不收历史自动注入、系统提醒或工具输出。
 * 现状卡本身以 source.kind='discuss' 落盘，不等同于真人的 user 来源。
 */
export function dialogOf(event) {
  if (event === null || typeof event !== 'object') return null;
  if (event.type === 'user/message') {
    const source = event.data?.source;
    if (source !== null && typeof source === 'object' && typeof source.kind === 'string' && source.kind !== 'user') {
      return null;
    }
    const text = textOf(event.data);
    if (text === '') return null;
    if (isInjectBlock(text)) return null;
    return { role: '用户', text };
  }
  if (event.type === 'assistant/message') {
    const text = textOf(event.data?.message);
    return text === '' ? null : { role: '助手', text };
  }
  return null;
}

/**
 * 把模型可见对话压成摘要：取最近 turns 轮（一轮 = 一条用户消息起，到下一个用户消息前），
 * 每条截到 perItem 字，从最新往回攒，总量不超过 total 字。
 * @param events readSurface 返回的 SurfaceEvent[]
 * @param options {turns, perItem, total}
 * @returns {lines: string[], turns: number, chars: number}
 */
export function summarize(events, options = {}) {
  const turns = Number.isSafeInteger(options.turns) && options.turns > 0 ? options.turns : SUMMARY_DEFAULT.turns;
  const perItem = Number.isSafeInteger(options.perItem) && options.perItem > 0 ? options.perItem : SUMMARY_DEFAULT.perItem;
  const total = Number.isSafeInteger(options.total) && options.total > 0 ? options.total : SUMMARY_DEFAULT.total;
  const list = Array.isArray(events) ? events : [];

  const picked = [];
  let seenTurns = 0;
  for (let index = list.length - 1; index >= 0 && seenTurns < turns; index -= 1) {
    const item = dialogOf(list[index]);
    if (item === null) continue;
    picked.push(item);
    if (item.role === '用户') seenTurns += 1;
  }
  picked.reverse();

  const lines = [];
  let chars = 0;
  for (let index = picked.length - 1; index >= 0; index -= 1) {
    const item = picked[index];
    const body = clip(item.text, perItem);
    const line = `[${item.role}] ${body}`;
    if (chars + line.length + 1 > total) {
      if (lines.length === 0) {
        // 最新一条本身就超长：截到总上限，至少给出一行
        const head = clip(body, Math.max(1, total - item.role.length - 3));
        lines.push(`[${item.role}] ${head}`);
        chars = lines[0].length;
      }
      break;
    }
    lines.unshift(line);
    chars += line.length + 1;
  }
  return { lines, turns: seenTurns, chars };
}

/** 两个 cwd 必须字符串完全相等；任一侧不是非空字符串都算不等。 */
export function sameCwd(left, right) {
  return typeof left === 'string' && typeof right === 'string' && left !== '' && left === right;
}

/** 调用方会话 id：exec.agent.session.id。 */
export function takeSessionId(exec) {
  const id = exec?.agent?.session?.id;
  return typeof id === 'string' && id !== '' ? id : '';
}

/** 调用方工作目录：exec.agent.session.header.cwd。 */
export function takeCwd(exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd !== '' ? cwd : '';
}

/** 标题超长截断（宿主会话标题有长度上限）。 */
export function clipTitle(title, max = 80) {
  const text = nonEmpty(title);
  return text.length <= max ? text : text.slice(0, max);
}

/**
 * 投递正文：第一行固定前缀，第二行起是正文。
 * P201：带文档指针时在摘要后附「文档：<绝对路径>」与按摘要请求处理的提示；不带指针时输出与旧版逐字一致。
 */
export function syncPrompt(childTitle, summary, documentPath = '') {
  const title = nonEmpty(childTitle) || '商讨窗';
  const body = typeof summary === 'string' ? summary.replace(/^\s+/u, '') : '';
  const head = `${SYNC_PREFIX} ${title}〕\n${body}`;
  const pointer = typeof documentPath === 'string' ? documentPath.trim() : '';
  if (pointer === '') return head;
  return `${head}\n\n文档：${pointer}\n（详细内容见该文档；请按上面的结论与请求处理。）`;
}

/**
 * 建任务 → 立即送达 → 无条件删任务，取回 messageId。
 * @param ctx 宿主上下文（需要 schedule 服务）
 * @param request {title, prompt, targetSessionId}
 * @returns {ok:true, messageId, targetSessionId, taskId} 或 {ok:false, error:{name,code,message}}
 */
export async function deliverToSession(ctx, request) {
  const schedule = ctx?.schedule;
  if (schedule === undefined || schedule === null) {
    return { ok: false, error: { name: 'DiscussError', code: 'schedule_unavailable', message: '宿主没有 schedule 服务，投递不了。' } };
  }
  let taskId = null;
  let receipt;
  try {
    const task = await schedule.create({
      title: clipTitle(request.title, 120) || '〔商讨投递〕',
      prompt: request.prompt,
      timing: { kind: 'after', after_seconds: FALLBACK_DELAY_SECONDS },
      target: { kind: 'session', sessionId: request.targetSessionId },
    });
    taskId = typeof task?.id === 'string' ? task.id : null;
    if (taskId === null) {
      return { ok: false, error: { name: 'DiscussError', code: 'missing_task_id', message: 'schedule.create 没返回任务 id。' } };
    }
    receipt = await schedule.run({ id: taskId });
    const messageId = typeof receipt?.lastDelivery?.messageId === 'string' ? receipt.lastDelivery.messageId : '';
    const targetSessionId = typeof receipt?.lastDelivery?.targetSessionId === 'string'
      ? receipt.lastDelivery.targetSessionId
      : '';
    if (messageId === '') {
      return {
        ok: false,
        error: { name: 'DiscussError', code: 'missing_delivery_receipt', message: 'schedule.run 没返回 lastDelivery.messageId。' },
        receipt,
      };
    }
    return { ok: true, messageId, targetSessionId, taskId };
  } catch (error) {
    return {
      ok: false,
      error: {
        name: typeof error?.name === 'string' ? error.name : 'DiscussError',
        code: typeof error?.code === 'string' ? error.code : 'delivery_failed',
        message: error instanceof Error ? error.message : String(error),
      },
      ...(taskId === null ? {} : { taskId }),
    };
  } finally {
    if (taskId !== null) {
      try {
        await schedule.edit({ id: taskId, action: 'delete' });
      } catch {
        // 删不掉就只剩兜底触发，不影响本次投递结果
      }
    }
  }
}
