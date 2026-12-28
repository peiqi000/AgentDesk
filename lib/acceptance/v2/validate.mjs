import { V2ValidationError } from './errors.mjs';
import {
  canonicalJson,
  deepFreeze,
  globToRegExp,
  isPlainObject,
  normalizeRelativePath,
  sha256,
} from './util.mjs';

export const V2_SCHEMA_VERSION = 2;
export const DEFAULT_TIMEOUT_MS = 120000;
export const MAX_TIMEOUT_MS = 600000;
export const DEFAULT_TOTAL_TIMEOUT_MS = 900000;
export const MIN_TOTAL_TIMEOUT_MS = 1000;
export const MAX_TOTAL_TIMEOUT_MS = 3600000;
export const MAX_CONCURRENCY = 4;
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const DEFAULT_MAX_REPORT_BYTES = 2 * 1024 * 1024;
export const MAX_REPORT_BYTES = 16 * 1024 * 1024;
export const MAX_REGEX_PATTERN = 2048;
export const MAX_REGEX_SUBJECT = 1024 * 1024;
export const MAX_ASSERTIONS = 64;
export const MAX_EDITS = 64;
export const MAX_OVERLAY = 64;
export const CHECK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const TOP_FIELDS = new Set(['version', 'checks', 'bounds', 'integrity', 'manualChecks']);
const BOUNDS_FIELDS = new Set(['totalTimeoutMs', 'maxConcurrency', 'maxOutputBytes', 'maxReportBytes']);
const INTEGRITY_FIELDS = new Set(['trustedPaths', 'protect', 'deliverables', 'exclude']);
const MANUAL_FIELDS = new Set(['id', 'name', 'criterion']);
const KIND_VALUES = new Set(['command', 'regression', 'mutation', 'fail_to_pass']);
const RUN_FIELDS = ['exec', 'command', 'cwd', 'timeoutMs', 'expectExit', 'env', 'assertions', 'report'];
const RUN_FIELD_SET = new Set(RUN_FIELDS);
const COMMAND_FIELDS = new Set(['id', 'name', 'kind', 'retries', ...RUN_FIELDS]);
const MUTATION_FIELDS = new Set(['id', 'name', 'kind', 'target', 'edits', 'red', 'green']);
const FAIL_TO_PASS_FIELDS = new Set(['id', 'name', 'kind', 'red', 'green']);
const RUN_KEYS = new Set(RUN_FIELDS);
const ASSERTION_OPS = new Set(['contains', 'notContains', 'matches', 'notMatches', 'regex']);
const COMPARE_OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte']);
const REPORT_OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains']);
const REGEX_FLAG_SET = new Set(['i', 'm', 's', 'u']);
const SECRET_ENV_RE = /(?:^|_)(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE_KEY|ACCESS_KEY|AUTH)(?:_|$)/i;
const RESERVED_ENV_RE = /^DSH_CHECK_/i;

/**
 * 账本/ 下的数据文件（总控合法记账会改写）的代表路径。
 * 账本/ 下的 *.py 脚本与 规则模板* 属于规则/脚本，不在账本数据范围内。
 */
export const LEDGER_DATA_PROBE_PATHS = Object.freeze([
  '账本/账本.json',
  '账本/决策.json',
  '账本/挂账.json',
  '账本/要求.json',
  '账本/目标树.json',
  '账本/计划.json',
  '账本/插件适配.json',
  '账本/进度检查点.jsonl',
  '账本/环节事件.jsonl',
  '账本/目标事件.jsonl',
  '账本/简报.md',
  '账本/接班卡.md',
  '账本/交接包.md',
  '账本/交班纪要.md',
  '账本/指挥开关.json',
  '账本/交接树.timeline.json',
  '账本/交接锁.json',
  '账本/索引/索引.json',
  '账本/备份/备份.json',
]);

/** 判断相对路径是否账本数据文件（账本/ 下除 *.py 脚本与 规则模板* 之外）。 */
export function isLedgerDataPath(relPath) {
  if (typeof relPath !== 'string' || !relPath.startsWith('账本/')) return false;
  const base = relPath.slice('账本/'.length).split('/').pop();
  if (base.endsWith('.py') || base.startsWith('规则模板')) return false;
  return true;
}

/** protect 模式是否会命中账本数据文件；命中则在校验阶段显式拒绝。 */
export function isLedgerDataProtectPattern(pattern) {
  const regex = globToRegExp(pattern);
  if (LEDGER_DATA_PROBE_PATHS.some(probe => regex.test(probe))) return true;
  if (!pattern.startsWith('账本/')) return false;
  const last = pattern.split('/').pop();
  if (last.endsWith('.py') || last.startsWith('规则模板')) return false;
  return true;
}

function fail(field, message) {
  throw new V2ValidationError(`${field}：${message}`, field);
}

function own(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

function exactKeys(obj, allowed, field) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new V2ValidationError(`${field}.${key}：未知字段；允许的字段为 ${[...allowed].join(' / ')}`, `${field}.${key}`);
    }
  }
}

function requireObject(raw, field) {
  if (!isPlainObject(raw)) fail(field, `必须是 JSON 对象（收到 ${Array.isArray(raw) ? '数组' : raw === null ? 'null' : typeof raw}）`);
  return raw;
}

function requireArray(raw, field, { min = 0, max = Infinity } = {}) {
  if (!Array.isArray(raw)) fail(field, `必须是数组（收到 ${typeof raw}）`);
  if (raw.length < min) fail(field, `至少需要 ${min} 项`);
  if (raw.length > max) fail(field, `最多允许 ${max} 项（收到 ${raw.length}）`);
  return raw;
}

function requireText(raw, field, { max = 2000, trim = true } = {}) {
  if (typeof raw !== 'string') fail(field, `必须是字符串（收到 ${typeof raw}）`);
  if (raw.includes('\0')) fail(field, '不能包含 NUL');
  const text = trim ? raw.trim() : raw;
  if (text.length === 0) fail(field, '不能为空或纯空白');
  if (raw.length > max) fail(field, `长度不能超过 ${max}（收到 ${raw.length}）`);
  return raw;
}

function validateId(raw, field) {
  if (typeof raw !== 'string') fail(field, `必须是字符串（收到 ${typeof raw}）`);
  if (!CHECK_ID_RE.test(raw)) fail(field, '格式必须为 [A-Za-z0-9][A-Za-z0-9_-]{0,63}');
  return raw;
}

function normalizePatternList(raw, field, { maxItems = 128, fallback = [] } = {}) {
  if (raw === undefined) return [...fallback];
  const list = requireArray(raw, field, { max: maxItems });
  const out = [];
  const seen = new Set();
  list.forEach((item, index) => {
    const normalized = normalizeRelativePath(item, `${field}[${index}]`, { pattern: true });
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  });
  return out;
}

function validateBounds(raw) {
  const bounds = raw === undefined ? {} : requireObject(raw, '$.bounds');
  exactKeys(bounds, BOUNDS_FIELDS, '$.bounds');
  const out = {
    totalTimeoutMs: DEFAULT_TOTAL_TIMEOUT_MS,
    maxConcurrency: 1,
    maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
    maxReportBytes: DEFAULT_MAX_REPORT_BYTES,
  };
  const integerInRange = (key, min, max) => {
    if (!own(bounds, key)) return;
    const value = bounds[key];
    if (typeof value !== 'number' || !Number.isInteger(value)) fail(`$.bounds.${key}`, '必须是整数');
    if (value < min || value > max) fail(`$.bounds.${key}`, `必须在 ${min}–${max} 之间（收到 ${value}）`);
    out[key] = value;
  };
  integerInRange('totalTimeoutMs', MIN_TOTAL_TIMEOUT_MS, MAX_TOTAL_TIMEOUT_MS);
  integerInRange('maxConcurrency', 1, MAX_CONCURRENCY);
  integerInRange('maxOutputBytes', 1, MAX_OUTPUT_BYTES);
  integerInRange('maxReportBytes', 1, MAX_REPORT_BYTES);
  return out;
}

function validateEnv(raw, field) {
  if (raw === undefined) return {};
  const env = requireObject(raw, field);
  const keys = Object.keys(env);
  if (keys.length > 64) fail(field, '显式 env 最多 64 项');
  const out = {};
  for (const key of keys) {
    const value = env[key];
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) fail(`${field}.${key}`, '变量名不合法（只允许字母、数字、下划线且不以数字开头）');
    if (RESERVED_ENV_RE.test(key)) fail(`${field}.${key}`, '变量名以 DSH_CHECK_ 开头，保留给运行器报告协议');
    if (SECRET_ENV_RE.test(key)) fail(`${field}.${key}`, '疑似凭据变量名；v2 只允许显式传入非秘密环境变量');
    if (typeof value !== 'string') fail(`${field}.${key}`, '变量值必须是字符串');
    if (value.includes('\0')) fail(`${field}.${key}`, '变量值不能包含 NUL');
    if (value.length > 32768) fail(`${field}.${key}`, '变量值长度不能超过 32768');
    out[key] = value;
  }
  return out;
}

function validateFlags(raw, field) {
  if (raw === undefined) return '';
  if (typeof raw !== 'string') fail(field, 'flags 必须是字符串');
  if (raw.length > 4) fail(field, 'flags 只允许 i/m/s/u 各一次');
  const seen = new Set();
  for (const char of raw) {
    if (!REGEX_FLAG_SET.has(char)) fail(field, `不允许的正则标志 ${JSON.stringify(char)}；只允许 i/m/s/u`);
    if (seen.has(char)) fail(field, `正则标志 ${char} 重复`);
    seen.add(char);
  }
  return [...seen].sort().join('');
}

function compileRegex(pattern, flags, field) {
  if (typeof pattern !== 'string') fail(field, 'pattern 必须是字符串');
  if (pattern.length === 0) fail(field, 'pattern 不能为空');
  if (pattern.length > MAX_REGEX_PATTERN) fail(field, `pattern 长度不能超过 ${MAX_REGEX_PATTERN}`);
  if (pattern.includes('\0')) fail(field, 'pattern 不能包含 NUL');
  try {
    // 只校验可编译；执行时仍限制输入长度，降低回溯输入规模。
    new RegExp(pattern, flags);
  } catch (error) {
    fail(field, `正则无法编译：${error.message}`);
  }
  return pattern;
}

function validateAssertion(raw, field) {
  const item = requireObject(raw, field);
  exactKeys(item, new Set(['stream', 'op', 'value', 'pattern', 'flags', 'capture', 'compare']), field);
  if (item.stream !== 'stdout' && item.stream !== 'stderr') fail(`${field}.stream`, '必须是 stdout 或 stderr');
  if (typeof item.op !== 'string' || !ASSERTION_OPS.has(item.op)) {
    fail(`${field}.op`, '必须是 contains / notContains / matches / notMatches / regex');
  }
  const out = { stream: item.stream, op: item.op };
  if (item.op === 'contains' || item.op === 'notContains') {
    requireText(item.value, `${field}.value`, { max: 65536, trim: false });
    for (const key of ['pattern', 'flags', 'capture', 'compare']) {
      if (own(item, key)) fail(`${field}.${key}`, `op=${item.op} 时不允许该字段`);
    }
    out.value = item.value;
    return out;
  }
  if (own(item, 'value')) fail(`${field}.value`, `op=${item.op} 时不允许 value`);
  const flags = validateFlags(item.flags, `${field}.flags`);
  compileRegex(item.pattern, flags, `${field}.pattern`);
  out.pattern = item.pattern;
  out.flags = flags;
  if (item.op === 'matches' || item.op === 'notMatches') {
    for (const key of ['capture', 'compare']) {
      if (own(item, key)) fail(`${field}.${key}`, `op=${item.op} 时不允许该字段`);
    }
    return out;
  }
  if (!own(item, 'compare')) {
    if (own(item, 'capture')) fail(`${field}.capture`, '没有 compare 时不能单独给 capture');
    return out;
  }
  const compare = requireObject(item.compare, `${field}.compare`);
  exactKeys(compare, new Set(['op', 'value']), `${field}.compare`);
  if (typeof compare.op !== 'string' || !COMPARE_OPS.has(compare.op)) {
    fail(`${field}.compare.op`, '必须是 eq / ne / gt / gte / lt / lte');
  }
  if (typeof compare.value !== 'number' || !Number.isFinite(compare.value)) {
    fail(`${field}.compare.value`, '必须是有限数字');
  }
  let capture = 1;
  if (own(item, 'capture')) {
    if (typeof item.capture !== 'number' || !Number.isInteger(item.capture) || item.capture < 1 || item.capture > 99) {
      fail(`${field}.capture`, '必须是 1–99 的整数');
    }
    capture = item.capture;
  }
  out.capture = capture;
  out.compare = { op: compare.op, value: compare.value };
  return out;
}

export function parseJsonPathStrict(raw, field = 'path') {
  if (typeof raw !== 'string') fail(field, 'path 必须是字符串');
  if (raw.length === 0 || raw.length > 256) fail(field, 'path 长度必须在 1–256 之间');
  if (raw[0] !== '$') fail(field, 'JSONPath 子集必须以 $ 开头');
  const segments = [];
  let i = 1;
  while (i < raw.length) {
    if (segments.length >= 32) fail(field, 'JSONPath 最多 32 段');
    const char = raw[i];
    if (char === '.') {
      i += 1;
      const match = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(raw.slice(i));
      if (!match) fail(field, `第 ${i + 1} 个字符处属性名不合法`);
      segments.push({ type: 'key', key: match[0] });
      i += match[0].length;
    } else if (char === '[') {
      i += 1;
      if (raw[i] === "'" || raw[i] === '"') {
        const quote = raw[i];
        i += 1;
        const start = i;
        while (i < raw.length && raw[i] !== quote) {
          if (raw[i] === '\\' || raw[i] === ']' || raw[i] === '\0') fail(field, '方括号属性名只接受简单引号字符串');
          i += 1;
        }
        if (raw[i] !== quote || i === start) fail(field, '方括号属性名引号未闭合或为空');
        segments.push({ type: 'key', key: raw.slice(start, i) });
        i += 1;
        if (raw[i] !== ']') fail(field, '缺少右方括号 ]');
        i += 1;
      } else {
        const match = /^\d+/.exec(raw.slice(i));
        if (!match) fail(field, '方括号只支持非负整数下标或单引号/双引号属性名');
        const index = Number(match[0]);
        if (!Number.isSafeInteger(index) || index > 100000) fail(field, '数组下标过大');
        segments.push({ type: 'index', index });
        i += match[0].length;
        if (raw[i] !== ']') fail(field, '缺少右方括号 ]');
        i += 1;
      }
    } else {
      fail(field, `第 ${i + 1} 个字符处只支持 .属性 或 [下标]/[属性]`);
    }
  }
  return segments;
}

function validateReport(raw, field) {
  const report = requireObject(raw, field);
  exactKeys(report, new Set(['format', 'assertions']), field);
  if (report.format !== 'json') fail(`${field}.format`, '只支持字面量 "json"');
  const list = requireArray(report.assertions, `${field}.assertions`, { min: 1, max: MAX_ASSERTIONS });
  const assertions = list.map((rawItem, index) => {
    const itemField = `${field}.assertions[${index}]`;
    const item = requireObject(rawItem, itemField);
    exactKeys(item, new Set(['path', 'op', 'value']), itemField);
    parseJsonPathStrict(item.path, `${itemField}.path`);
    if (typeof item.op !== 'string' || !REPORT_OPS.has(item.op)) {
      fail(`${itemField}.op`, '必须是 eq / ne / gt / gte / lt / lte / contains');
    }
    if (!own(item, 'value')) fail(`${itemField}.value`, '缺少比较值 value');
    const value = item.value;
    const primitive = value === null || typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value));
    if (!primitive) fail(`${itemField}.value`, '只允许字符串、有限数字、布尔或 null');
    if (['gt', 'gte', 'lt', 'lte'].includes(item.op) && typeof value !== 'number') {
      fail(`${itemField}.value`, `op=${item.op} 时 value 必须是有限数字`);
    }
    if (item.op === 'contains' && typeof value !== 'string' && typeof value !== 'number') {
      fail(`${itemField}.value`, 'op=contains 时 value 必须是字符串或数字');
    }
    return { path: item.path, op: item.op, value };
  });
  return { format: 'json', assertions };
}

function validateRun(raw, field, { red = false, allowedExtras = [] } = {}) {
  const run = requireObject(raw, field);
  const allowed = new Set([...RUN_KEYS, ...allowedExtras]);
  exactKeys(run, allowed, field);
  const hasExec = own(run, 'exec');
  const hasCommand = own(run, 'command');
  if (hasExec === hasCommand) fail(`${field}.exec`, 'exec 与 command 必须二选一，不能同时给或都不给');
  const out = {};
  if (hasExec) {
    const exec = requireObject(run.exec, `${field}.exec`);
    exactKeys(exec, new Set(['file', 'args']), `${field}.exec`);
    requireText(exec.file, `${field}.exec.file`, { max: 1024 });
    if (exec.file.includes('\0')) fail(`${field}.exec.file`, '不能包含 NUL');
    if (!Array.isArray(exec.args)) fail(`${field}.exec.args`, '必须是字符串数组');
    if (exec.args.length > 256) fail(`${field}.exec.args`, '最多 256 个参数');
    let total = 0;
    exec.args.forEach((arg, index) => {
      if (typeof arg !== 'string') fail(`${field}.exec.args[${index}]`, '必须是字符串');
      if (arg.includes('\0')) fail(`${field}.exec.args[${index}]`, '不能包含 NUL');
      if (arg.length > 8192) fail(`${field}.exec.args[${index}]`, '参数长度不能超过 8192');
      total += arg.length;
    });
    if (total > 65536) fail(`${field}.exec.args`, '参数总长度不能超过 65536');
    out.exec = { file: exec.file, args: [...exec.args] };
  } else {
    requireText(run.command, `${field}.command`, { max: 8192 });
    if (run.command.includes('\0')) fail(`${field}.command`, '不能包含 NUL');
    out.command = run.command;
  }
  out.cwd = own(run, 'cwd') ? normalizeRelativePath(run.cwd, `${field}.cwd`, { allowDot: true, pattern: false }) : '.';
  if (out.cwd === '') out.cwd = '.';
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (own(run, 'timeoutMs')) {
    if (typeof run.timeoutMs !== 'number' || !Number.isInteger(run.timeoutMs)) fail(`${field}.timeoutMs`, '必须是整数毫秒');
    if (run.timeoutMs < 1 || run.timeoutMs > MAX_TIMEOUT_MS) fail(`${field}.timeoutMs`, `必须在 1–${MAX_TIMEOUT_MS} 之间`);
    timeoutMs = run.timeoutMs;
  }
  out.timeoutMs = timeoutMs;
  if (red) {
    if (!own(run, 'expectExit')) fail(`${field}.expectExit`, '红灯必须显式给 expectExit:"nonzero" 或非 0 整数');
    if (run.expectExit === 'nonzero') out.expectExit = 'nonzero';
    else if (typeof run.expectExit === 'number' && Number.isInteger(run.expectExit) && run.expectExit !== 0) out.expectExit = run.expectExit;
    else fail(`${field}.expectExit`, '红灯 expectExit 必须是字符串 "nonzero" 或非 0 整数');
  } else if (own(run, 'expectExit')) {
    if (typeof run.expectExit !== 'number' || !Number.isInteger(run.expectExit)) fail(`${field}.expectExit`, '必须是整数');
    if (run.expectExit < -2147483648 || run.expectExit > 2147483647) fail(`${field}.expectExit`, '超出整数范围');
    out.expectExit = run.expectExit;
  } else {
    out.expectExit = 0;
  }
  out.env = validateEnv(run.env, `${field}.env`);
  if (own(run, 'assertions')) {
    const list = requireArray(run.assertions, `${field}.assertions`, { max: MAX_ASSERTIONS });
    out.assertions = list.map((item, index) => validateAssertion(item, `${field}.assertions[${index}]`));
  } else {
    out.assertions = [];
  }
  out.report = own(run, 'report') && run.report !== null ? validateReport(run.report, `${field}.report`) : null;
  return out;
}

function validateEdits(raw, field) {
  const list = requireArray(raw, field, { min: 1, max: MAX_EDITS });
  return list.map((rawItem, index) => {
    const itemField = `${field}[${index}]`;
    const item = requireObject(rawItem, itemField);
    exactKeys(item, new Set(['find', 'replace', 'occurrences']), itemField);
    requireText(item.find, `${itemField}.find`, { max: 65536, trim: false });
    if (item.find.length === 0) fail(`${itemField}.find`, '不能为空字符串');
    if (typeof item.replace !== 'string') fail(`${itemField}.replace`, '必须是字符串');
    if (item.replace.includes('\0')) fail(`${itemField}.replace`, '不能包含 NUL');
    if (item.replace.length > 65536) fail(`${itemField}.replace`, '长度不能超过 65536');
    let occurrences = 1;
    if (own(item, 'occurrences')) {
      if (typeof item.occurrences !== 'number' || !Number.isInteger(item.occurrences) || item.occurrences < 1 || item.occurrences > 1000) {
        fail(`${itemField}.occurrences`, '必须是 1–1000 的整数');
      }
      occurrences = item.occurrences;
    }
    return { find: item.find, replace: item.replace, occurrences };
  });
}

function validateTarget(raw, field) {
  const target = normalizeRelativePath(raw, field, { pattern: false });
  if (/[*?]/.test(target)) fail(field, 'target 不支持通配符');
  if (target === '账本' || target.startsWith('账本/')) {
    fail(field, '禁止把工程真实账本目录 账本/ 作为变异目标');
  }
  return target;
}

function validateOverlay(raw, field) {
  if (raw === undefined) return [];
  const list = requireArray(raw, field, { max: MAX_OVERLAY });
  const seen = new Set();
  return list.map((item, index) => {
    const normalized = normalizeRelativePath(item, `${field}[${index}]`, { pattern: false });
    if (seen.has(normalized)) fail(`${field}[${index}]`, `overlay 路径重复：${normalized}`);
    seen.add(normalized);
    return normalized;
  });
}

function validateCheck(raw, index) {
  const base = `$.checks[${index}]`;
  const check = requireObject(raw, base);
  if (!own(check, 'id')) fail(`${base}.id`, '缺少必填字段 id');
  const id = validateId(check.id, `${base}.id`);
  if (!own(check, 'name')) fail(`${base}.name`, '缺少必填字段 name');
  const name = requireText(check.name, `${base}.name`, { max: 200 });
  const kind = own(check, 'kind') ? check.kind : 'command';
  if (typeof kind !== 'string' || !KIND_VALUES.has(kind)) fail(`${base}.kind`, '必须是 command / regression / mutation / fail_to_pass');

  if (kind === 'command' || kind === 'regression') {
    exactKeys(check, COMMAND_FIELDS, base);
    const run = validateRun(check, base, { red: false, allowedExtras: ['id', 'name', 'kind', 'retries'] });
    let retries = 0;
    if (own(check, 'retries')) {
      if (typeof check.retries !== 'number' || !Number.isInteger(check.retries) || check.retries < 0 || check.retries > 2) {
        fail(`${base}.retries`, '必须是 0–2 的整数');
      }
      retries = check.retries;
    }
    return { id, name, kind, retries, ...run };
  }

  if (kind === 'mutation') {
    exactKeys(check, MUTATION_FIELDS, base);
    if (!own(check, 'target')) fail(`${base}.target`, '缺少必填字段 target');
    const target = validateTarget(check.target, `${base}.target`);
    if (!own(check, 'edits')) fail(`${base}.edits`, '缺少必填字段 edits');
    const edits = validateEdits(check.edits, `${base}.edits`);
    if (!own(check, 'red')) fail(`${base}.red`, '缺少必填字段 red');
    if (!own(check, 'green')) fail(`${base}.green`, '缺少必填字段 green');
    return {
      id,
      name,
      kind,
      target,
      edits,
      red: validateRun(check.red, `${base}.red`, { red: true }),
      green: validateRun(check.green, `${base}.green`, { red: false }),
    };
  }

  exactKeys(check, FAIL_TO_PASS_FIELDS, base);
  if (!own(check, 'red')) fail(`${base}.red`, '缺少必填字段 red');
  if (!own(check, 'green')) fail(`${base}.green`, '缺少必填字段 green');
  const redRaw = requireObject(check.red, `${base}.red`);
  if (!own(redRaw, 'against')) fail(`${base}.red.against`, '缺少必填字段 against（baseline 或 mutation）');
  if (redRaw.against !== 'baseline' && redRaw.against !== 'mutation') {
    fail(`${base}.red.against`, '必须是 baseline 或 mutation');
  }
  const red = validateRun(redRaw, `${base}.red`, {
    red: true,
    allowedExtras: ['against', 'overlay', 'edits', 'target'],
  });
  const overlay = validateOverlay(redRaw.overlay, `${base}.red.overlay`);
  if (redRaw.against === 'baseline') {
    for (const key of ['target', 'edits']) {
      if (own(redRaw, key)) fail(`${base}.red.${key}`, 'against=baseline 时不允许 target/edits；坏变异路径请用 against=mutation');
    }
    red.against = 'baseline';
    red.overlay = overlay;
  } else {
    if (!own(redRaw, 'target')) fail(`${base}.red.target`, 'against=mutation 时必须给 target');
    if (!own(redRaw, 'edits')) fail(`${base}.red.edits`, 'against=mutation 时必须给 edits');
    red.against = 'mutation';
    red.target = validateTarget(redRaw.target, `${base}.red.target`);
    red.edits = validateEdits(redRaw.edits, `${base}.red.edits`);
    red.overlay = overlay;
  }
  const green = validateRun(check.green, `${base}.green`, { red: false });
  return { id, name, kind, red, green };
}

/**
 * 严格校验并规范化 dsh-checks v2；返回冻结的新对象，不修改入参。
 * version:1 给出改用 runner.mjs 旧入口的清晰错误，不静默按 v2 处理。
 */
export function validateV2Spec(input) {
  const obj = requireObject(input, '$');
  if (obj.version === 1) {
    throw new V2ValidationError('$.version：version:1 是旧格式，请交给 runner.mjs（v1）处理；v2 只接受字面量 2', '$.version');
  }
  exactKeys(obj, TOP_FIELDS, '$');
  if (!own(obj, 'version')) fail('$.version', '缺少 version（必须为数字 2）');
  if (obj.version !== V2_SCHEMA_VERSION || typeof obj.version !== 'number') {
    fail('$.version', `必须为数字 ${V2_SCHEMA_VERSION}（收到 ${JSON.stringify(obj.version)}）`);
  }
  if (!own(obj, 'checks')) fail('$.checks', '缺少 checks（必须是非空数组）');
  const rawChecks = requireArray(obj.checks, '$.checks', { min: 1, max: 256 });
  const bounds = validateBounds(obj.bounds);
  const integrityRaw = obj.integrity === undefined ? {} : requireObject(obj.integrity, '$.integrity');
  exactKeys(integrityRaw, INTEGRITY_FIELDS, '$.integrity');
  const protect = normalizePatternList(integrityRaw.protect, '$.integrity.protect');
  protect.forEach((pattern, index) => {
    if (isLedgerDataProtectPattern(pattern)) {
      throw new V2ValidationError(
        `$.integrity.protect[${index}]：模式 ${JSON.stringify(pattern)} 会命中账本数据文件；protect 只保护规则/脚本/运行时代码，账本/ 下除 *.py 脚本与 规则模板* 外的数据文件会被总控合法记账改写，不能放进 protect`,
        `$.integrity.protect[${index}]`,
      );
    }
  });
  const integrity = {
    trustedPaths: normalizePatternList(integrityRaw.trustedPaths, '$.integrity.trustedPaths'),
    protect,
    deliverables: normalizePatternList(integrityRaw.deliverables, '$.integrity.deliverables'),
    exclude: normalizePatternList(integrityRaw.exclude, '$.integrity.exclude'),
  };
  const manualRaw = obj.manualChecks === undefined ? [] : requireArray(obj.manualChecks, '$.manualChecks', { max: 64 });
  const manualChecks = manualRaw.map((rawItem, index) => {
    const base = `$.manualChecks[${index}]`;
    const item = requireObject(rawItem, base);
    exactKeys(item, MANUAL_FIELDS, base);
    if (!own(item, 'id')) fail(`${base}.id`, '缺少必填字段 id');
    if (!own(item, 'name')) fail(`${base}.name`, '缺少必填字段 name');
    if (!own(item, 'criterion')) fail(`${base}.criterion`, '缺少必填字段 criterion');
    return {
      id: validateId(item.id, `${base}.id`),
      name: requireText(item.name, `${base}.name`, { max: 200 }),
      criterion: requireText(item.criterion, `${base}.criterion`, { max: 2000 }),
    };
  });
  const checks = rawChecks.map(validateCheck);
  const ids = new Map();
  for (const [index, check] of checks.entries()) {
    if (ids.has(check.id)) fail(`$.checks[${index}].id`, `id 重复：${JSON.stringify(check.id)} 与 ${ids.get(check.id)} 相同`);
    ids.set(check.id, `$.checks[${index}]`);
  }
  const manualIds = new Map();
  for (const [index, item] of manualChecks.entries()) {
    if (ids.has(item.id)) fail(`$.manualChecks[${index}].id`, `id 与检查冲突：${JSON.stringify(item.id)}`);
    if (manualIds.has(item.id)) fail(`$.manualChecks[${index}].id`, `人工项 id 重复：${JSON.stringify(item.id)}`);
    manualIds.set(item.id, index);
  }
  return deepFreeze({
    version: V2_SCHEMA_VERSION,
    checks,
    bounds,
    integrity,
    manualChecks,
  });
}

/** 从发单 markdown 提取唯一 dsh-checks 围栏并严格校验 v2。 */
export function parseV2Checks(markdown) {
  if (typeof markdown !== 'string') throw new V2ValidationError(`markdown：发单内容必须是字符串（收到 ${typeof markdown}）`, 'markdown');
  const lines = markdown.split(/\r?\n/);
  const blocks = [];
  let open = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (open === null) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!match) continue;
      const fence = match[1];
      const info = match[2].trim();
      if (fence[0] === '`' && info.includes('`')) continue;
      open = { char: fence[0], length: fence.length, info, startLine: i + 1, content: [] };
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === open.char && close[1].length >= open.length) {
      if (open.info === 'dsh-checks') blocks.push({ startLine: open.startLine, content: open.content.join('\n') });
      open = null;
      continue;
    }
    open.content.push(line);
  }
  if (open !== null && open.info === 'dsh-checks') {
    throw new V2ValidationError(`第 ${open.startLine} 行的 dsh-checks 围栏没有闭合`, 'dsh-checks');
  }
  if (blocks.length === 0) throw new V2ValidationError('找不到 dsh-checks 围栏块', 'dsh-checks');
  if (blocks.length > 1) throw new V2ValidationError(`找到 ${blocks.length} 个 dsh-checks 块，只允许 1 个`, 'dsh-checks');
  let parsed;
  try {
    parsed = JSON.parse(blocks[0].content);
  } catch (error) {
    throw new V2ValidationError(`dsh-checks 块（第 ${blocks[0].startLine} 行起）不是合法 JSON：${error.message}`, 'dsh-checks');
  }
  return validateV2Spec(parsed);
}

export function specSha256Of(input) {
  return normalizedSpecSha256(validateV2Spec(input));
}

// 同步版本供 seal/runner/verify 使用，避免调用方忘记规范化。
export function normalizedSpecSha256(normalized) {
  return sha256(canonicalJson(normalized));
}
