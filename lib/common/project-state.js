/**
 * P300：结构化现状 state 的唯一 JS 读取/校验/裁剪器。
 *
 * 权威生成方是 `<账本目录>\现状生成.py`（`--json` 不写盘，常规生成写 `<账本目录>\现状.json`）。
 * 本模块只读：校验 `schemaVersion / generatorVersion / meta.project.rootHash / inputs.files / inputHash`，
 * 任何缺失、损坏、版本不符、批次或根不符都返回 `{ok:false, reason, stale:true}`，绝不返回旧 state 当现状。
 * 纯 GET 路径默认不落盘：现状.json 新鲜就读它；缺失/过期时只允许调用方显式允许的 `--json` 内存快照。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const STATE_SCHEMA_VERSION = 1;
export const STATE_GENERATOR_VERSION = '现状生成.py/1';
export const STATE_FILE_NAME = '现状.json';
export const STATE_SCRIPT_NAME = '现状生成.py';
export const STATE_INPUT_FILES = Object.freeze([
  '账本.json', '挂账.json', '决策.json', '要求.json',
  '目标树.json', '进度检查点.jsonl', '环节事件.jsonl', '收工事件.jsonl',
]);

export function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * 请求内共享的原始字节读取缓存（同一文件同一请求只读盘一次）。
 * 返回值：{exists:boolean, bytes:Buffer|null, error:string}
 */
export function cachedRawBytes(cache, file) {
  const key = path.resolve(String(file ?? ''));
  if (cache !== null && cache !== undefined && cache.raw instanceof Map && cache.raw.has(key)) {
    return cache.raw.get(key);
  }
  let result = { exists: false, bytes: null, error: '' };
  try {
    const stat = fs.statSync(key);
    if (!stat.isFile()) {
      result = { exists: true, bytes: null, error: '目标不是常规文件' };
    } else {
      result = { exists: true, bytes: fs.readFileSync(key), error: '' };
    }
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? error.code : '';
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      result = { exists: false, bytes: null, error: '' };
    } else {
      result = { exists: true, bytes: null, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (cache !== null && cache !== undefined && cache.raw instanceof Map) cache.raw.set(key, result);
  return result;
}

/** 工程根归一：绝对路径 + Windows 小写 + 去末尾分隔符；与 Python root_key_value 同口径。 */
export function rootKeyOf(root) {
  let value = path.resolve(String(root ?? ''));
  if (process.platform === 'win32') value = value.toLowerCase();
  return value.replace(/[\\/]+$/u, '');
}

export function rootHashOf(root) {
  return sha256Hex(Buffer.from(rootKeyOf(root), 'utf8'));
}

export function stateFilePath(ledgerDir) {
  return path.join(ledgerDir, STATE_FILE_NAME);
}

/** 按与 Python state_input_digest 同一规范计算：排序后的 [名, read, sha256] JSON 的 sha256。 */
export function inputDigestOf(files) {
  const payload = Object.keys(files).sort().map(name => [name, files[name].read, files[name].sha256]);
  return sha256Hex(Buffer.from(JSON.stringify(payload), 'utf8'));
}

/** 现读 8 类输入原始字节并算哈希；只读文件，不解析业务。 */
export function readInputHashes(ledgerDir, cache = null) {
  const files = {};
  for (const name of STATE_INPUT_FILES) {
    const file = path.join(ledgerDir, name);
    const entry = { sha256: '', size: 0, read: 'missing' };
    const raw = cachedRawBytes(cache, file);
    if (raw.exists && raw.bytes !== null && raw.error === '') {
      entry.sha256 = sha256Hex(raw.bytes);
      entry.size = raw.bytes.length;
      entry.read = 'ok';
    } else if (raw.exists) {
      entry.read = 'broken';
    }
    files[name] = entry;
  }
  return files;
}

/**
 * 校验 state 是当前输入的新鲜状态。
 * 只报事实原因：缺失 / 损坏（含版本不符、根不符、批次不符）/ 输入已变化。
 * @param {object} state
 * @param {{root?:string, expectedSchema?:number, expectedGenerator?:string, expectedBatch?:string,
 *   ledgerDir?:string, inputFiles?:object}} options
 * @returns {{ok:true}|{ok:false, reason:string, stale:boolean}}
 */
export function validateState(state, options = {}) {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) {
    return { ok: false, stale: true, reason: '状态不是对象' };
  }
  const expectedSchema = options.expectedSchema ?? STATE_SCHEMA_VERSION;
  if (state.schemaVersion !== expectedSchema) {
    return { ok: false, stale: true, reason: `架构版本不符（${String(state.schemaVersion)} ≠ ${String(expectedSchema)}）` };
  }
  const expectedGenerator = nonEmpty(options.expectedGenerator) || STATE_GENERATOR_VERSION;
  if (state.generatorVersion !== expectedGenerator) {
    return { ok: false, stale: true, reason: `生成器版本不符（${String(state.generatorVersion)} ≠ ${expectedGenerator}）` };
  }
  const inputs = state.inputs;
  if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)
      || inputs.files === null || typeof inputs.files !== 'object' || Array.isArray(inputs.files)
      || typeof inputs.hash !== 'string' || inputs.hash === '') {
    return { ok: false, stale: true, reason: '状态缺少 inputs.files 或 inputs.hash' };
  }
  for (const name of STATE_INPUT_FILES) {
    const info = inputs.files[name];
    if (info === null || typeof info !== 'object' || Array.isArray(info)
        || typeof info.sha256 !== 'string' || !['ok', 'missing', 'broken'].includes(info.read)) {
      return { ok: false, stale: true, reason: `状态缺少输入登记：${name}` };
    }
  }
  if (inputDigestOf(inputs.files) !== inputs.hash) {
    return { ok: false, stale: true, reason: '状态 inputs.hash 与输入登记不一致' };
  }
  const root = nonEmpty(options.root);
  if (root !== '') {
    const recorded = nonEmpty(state.meta?.project?.rootHash);
    const actual = rootHashOf(root);
    if (recorded === '' || recorded !== actual) {
      return { ok: false, stale: true, reason: '状态属于别的工程根' };
    }
  }
  const expectedBatch = nonEmpty(options.expectedBatch);
  if (expectedBatch !== '' && nonEmpty(state.meta?.batch) !== expectedBatch) {
    return { ok: false, stale: true, reason: `状态批次不符（${nonEmpty(state.meta?.batch) || '空'} ≠ ${expectedBatch}）` };
  }
  const ledgerDir = nonEmpty(options.ledgerDir);
  if (ledgerDir !== '') {
    const current = options.inputFiles ?? readInputHashes(ledgerDir, options.cache ?? null);
    for (const name of STATE_INPUT_FILES) {
      const was = inputs.files[name];
      const now = current[name];
      if (!now) return { ok: false, stale: true, reason: `当前输入缺失：${name}` };
      if (was.read === 'missing') {
        if (now.read !== 'missing') return { ok: false, stale: true, reason: `输入已变化：${name}（原缺失，现存在）` };
        continue;
      }
      if (now.read === 'missing') return { ok: false, stale: true, reason: `输入已变化：${name}（原存在，现缺失）` };
      if (now.sha256 !== was.sha256) return { ok: false, stale: true, reason: `输入已变化：${name}` };
    }
  }
  return { ok: true };
}

/** 读取并校验 `<账本目录>\现状.json`；只读、不刷新。 */
export function readState(options = {}) {
  const ledgerDir = nonEmpty(options.ledgerDir);
  if (ledgerDir === '') return { ok: false, stale: true, missing: true, reason: '没有给账本目录' };
  const file = stateFilePath(ledgerDir);
  if (!fs.existsSync(file)) return { ok: false, stale: true, missing: true, reason: '现状.json 不存在' };
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch (error) {
    return { ok: false, stale: true, missing: false, reason: `现状.json 损坏：${error instanceof Error ? error.message : String(error)}` };
  }
  const checked = validateState(state, { ...options, ledgerDir });
  if (!checked.ok) return { ...checked, missing: false };
  return { ok: true, state, file };
}

/**
 * 调 `<账本目录>\交接包生成.py --json`（经总控委托钩子到 现状生成.py）取内存快照，不写任何文件。
 * @returns {{ok:true, state:object, command:string}|{ok:false, error:string}}
 */
export function runGeneratorState(options = {}) {
  const generator = nonEmpty(options.generatorPath) || path.join(nonEmpty(options.ledgerDir), '交接包生成.py');
  const registryFile = nonEmpty(options.registryFile);
  const root = nonEmpty(options.root);
  if (nonEmpty(options.ledgerDir) !== '' && generator === path.join(options.ledgerDir, '交接包生成.py')
      && !fs.existsSync(path.join(options.ledgerDir, STATE_SCRIPT_NAME))) {
    return { ok: false, error: '状态生成器不存在' };
  }
  if (!fs.existsSync(generator)) return { ok: false, error: '状态生成器不存在' };
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15_000;
  const configured = nonEmpty(options.python);
  const envPython = nonEmpty(process.env.DSH_PYTHON);
  const candidates = [];
  const add = (command, prefix = []) => {
    if (command === '' || candidates.some(item => item.command === command && item.prefix.join('\u0000') === prefix.join('\u0000'))) return;
    candidates.push({ command, prefix });
  };
  add(configured);
  add(envPython);
  add('python');
  add('python3');
  add('py', ['-3']);
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
  let lastMissing = '';
  for (const candidate of candidates) {
    const args = [...candidate.prefix, '-B', generator];
    if (registryFile !== '') args.push('--registry', registryFile);
    if (root !== '') args.push('--root', root);
    if (nonEmpty(options.idleEventFile) !== '') args.push('--idle-event-file', nonEmpty(options.idleEventFile));
    if (nonEmpty(options.runningEventFile) !== '') args.push('--running-event-file', nonEmpty(options.runningEventFile));
    args.push('--json');
    const completed = spawnSync(candidate.command, args, {
      cwd: nonEmpty(options.cwd) || os.tmpdir(),
      env,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (completed.error?.code === 'ENOENT') { lastMissing = candidate.command; continue; }
    if (completed.error?.code === 'ETIMEDOUT' || completed.signal === 'SIGTERM') {
      return { ok: false, error: '接班卡生成器超时' };
    }
    if (completed.error) return { ok: false, error: `接班卡生成器启动失败：${completed.error.message}` };
    if (completed.status !== 0) {
      const detail = String(completed.stderr || completed.stdout || '').trim();
      const first = detail.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)[0] || '';
      return { ok: false, error: `接班卡生成器退出码 ${String(completed.status)}${first === '' ? '' : `：${first}`}` };
    }
    const text = String(completed.stdout || '').trim();
    let state;
    try {
      state = JSON.parse(text);
    } catch (error) {
      return { ok: false, error: `状态生成器输出不是合法 JSON：${error instanceof Error ? error.message : String(error)}` };
    }
    const checked = validateState(state, { root, expectedSchema: options.expectedSchema, expectedGenerator: options.expectedGenerator });
    if (!checked.ok) return { ok: false, error: `状态不可用：${checked.reason}` };
    return { ok: true, state, command: candidate.command };
  }
  return { ok: false, error: `找不到可用的 Python 解释器${lastMissing === '' ? '' : `（最后尝试 ${lastMissing}）`}` };
}

/**
 * 取当前新鲜 state：先读 现状.json 校验；允许刷新时再取 `--json` 内存快照。
 * 可传 requestCache（同请求内复用校验结果与已跑快照）。
 */
export function ensureState(options = {}) {
  const ledgerDir = nonEmpty(options.ledgerDir);
  if (ledgerDir === '') return { ok: false, reason: '没有给账本目录', stale: true };
  const cache = options.cache;
  if (cache && cache.states instanceof Map && cache.states.has(ledgerDir)) return cache.states.get(ledgerDir);
  const remember = (result) => {
    if (cache && cache.states instanceof Map) cache.states.set(ledgerDir, result);
    return result;
  };
  const read = readState({
    ledgerDir, root: options.root, expectedSchema: options.expectedSchema,
    expectedGenerator: options.expectedGenerator, expectedBatch: options.expectedBatch, cache,
  });
  if (read.ok) return remember({ ok: true, state: read.state, source: 'file' });
  if (options.allowRefresh !== true) return remember({ ok: false, reason: read.reason, stale: true });
  const generated = runGeneratorState({
    ledgerDir, root: options.root, registryFile: options.registryFile,
    generatorPath: options.generatorPath, python: options.python, timeoutMs: options.timeoutMs,
    idleEventFile: options.idleEventFile, runningEventFile: options.runningEventFile,
  });
  if (generated.ok) return remember({ ok: true, state: generated.state, source: 'generator' });
  return remember({ ok: false, reason: `${read.reason}；刷新失败：${generated.error}`, stale: true });
}

/** 视图裁剪（只读）：按受众返回 state 切片，绝不返回未授权字段（源会话正文/写入许可）。 */
export function sliceStateForView(view, state) {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return null;
  const base = {
    schemaVersion: state.schemaVersion,
    generatorVersion: state.generatorVersion,
    inputHash: state.inputHash,
    batch: state.batch,
    meta: state.meta,
  };
  const name = nonEmpty(view);
  if (name === 'board') {
    return {
      ...base, goals: state.goals, stages: state.stages, debts: state.debts,
      requirements: state.requirements, decisions: state.decisions,
      userDecisions: state.userDecisions, evidence: state.evidence,
      acceptance: state.acceptance, missing: state.missing,
    };
  }
  if (name === 'discuss') {
    return {
      ...base, goals: state.goals, stages: state.stages, debts: state.debts,
      requirements: state.requirements, decisions: state.decisions,
      acceptance: state.acceptance, views: state.views,
    };
  }
  if (name === 'handoff') {
    return { ...base, goals: state.goals, stages: state.stages, userDecisions: state.userDecisions };
  }
  return base;
}

/** 请求内缓存容器：只活在一次请求里，不跨请求复用授权或账本。 */
export function createRequestCache() {
  return {
    states: new Map(),
    json: new Map(),
    models: new Map(),
    goalTrees: new Map(),
    raw: new Map(),
    registry: null,
  };
}
