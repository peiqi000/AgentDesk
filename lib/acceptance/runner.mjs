#!/usr/bin/env node
/**
 * P209 验收检查清单运行器（影子期）。
 *
 * 读取发单 markdown 里一个 ```dsh-checks 围栏的 JSON（version 1），严格校验后逐条在指定
 * cwd（相对工程根、必须落在工程根内）用系统默认 shell 跑 command，记录退出码、耗时、
 * 是否超时与原始 stdout/stderr，把结果写到该环节目录下的 `自动验收\`。
 *
 * 只写输出目录（及系统临时目录）；不改产品、账本、发单。不接事件、不接 dispatch、不改规则。
 * 详见同目录 README.md。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const VERSION = 1;
export const DEFAULT_TIMEOUT_MS = 120000;
export const MAX_TIMEOUT_MS = 600000;
export const DEFAULT_CWD = '.';
export const DEFAULT_EXPECT_EXIT = 0;
export const MAX_BUFFER_BYTES = 64 * 1024 * 1024;
export const MAX_SUMMARY_LINES = 10;

const CHECK_FIELDS = new Set(['id', 'name', 'command', 'cwd', 'expectExit', 'timeoutMs']);
const TOP_FIELDS = new Set(['version', 'checks']);
const RECOMMENDED_ID = /^[A-Za-z0-9_-]+$/;

/** 校验/解析类错误（CLI 退出码 2）。 */
export class ChecksError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'ChecksError';
    this.field = field;
  }
}

/** 用法、读文件、写文件等 CLI 层错误（退出码 2）。 */
export class CliError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliError';
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function quoteValue(value) {
  try {
    const text = JSON.stringify(value);
    return text.length > 80 ? text.slice(0, 77) + '...' : text;
  } catch {
    return String(value);
  }
}

function fail(field, message) {
  throw new ChecksError(`${field}：${message}`, field);
}

/**
 * 严格校验并规范化一份 dsh-checks 对象。
 * 成功返回 { version: 1, checks: [{ id, name, command, cwd, expectExit, timeoutMs }] }（补默认值，不修改入参）。
 * 不合法抛 ChecksError，message 带字段路径与原因。
 */
export function validateChecks(obj) {
  if (!isPlainObject(obj)) {
    fail('$', `必须是 JSON 对象（实际 ${Array.isArray(obj) ? '数组' : typeof obj}）`);
  }
  for (const key of Object.keys(obj)) {
    if (!TOP_FIELDS.has(key)) {
      fail(`$.${key}`, `未知顶层字段；只认 version 与 checks（检查是否拼写错误）`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(obj, 'version') || obj.version === undefined) {
    fail('$.version', '缺少 version（必须为 1）');
  }
  if (obj.version !== VERSION || typeof obj.version !== 'number') {
    fail('$.version', `必须为数字 ${VERSION}（收到 ${quoteValue(obj.version)}）`);
  }
  if (!Object.prototype.hasOwnProperty.call(obj, 'checks') || obj.checks === undefined) {
    fail('$.checks', '缺少 checks（必须是非空数组）');
  }
  if (!Array.isArray(obj.checks)) {
    fail('$.checks', `必须是数组（收到 ${quoteValue(obj.checks)}）`);
  }
  if (obj.checks.length === 0) {
    fail('$.checks', '不能为空数组，至少写一条检查');
  }

  const seenIds = new Map();
  const normalized = [];
  obj.checks.forEach((raw, index) => {
    const base = `$.checks[${index}]`;
    if (!isPlainObject(raw)) {
      fail(base, `必须是对象（收到 ${Array.isArray(raw) ? '数组' : typeof raw}）`);
    }
    for (const key of Object.keys(raw)) {
      if (!CHECK_FIELDS.has(key)) {
        fail(`${base}.${key}`, `未知字段；每条检查只认 ${[...CHECK_FIELDS].join(' / ')}（检查是否拼写错误）`);
      }
    }

    if (!Object.prototype.hasOwnProperty.call(raw, 'id') || raw.id === undefined) fail(`${base}.id`, '缺少必填字段 id');
    if (typeof raw.id !== 'string') fail(`${base}.id`, `必须是字符串（收到 ${quoteValue(raw.id)}）`);
    if (raw.id.trim() === '') fail(`${base}.id`, '不能为空或纯空白');
    if (seenIds.has(raw.id)) {
      fail(`${base}.id`, `id 重复：${quoteValue(raw.id)} 与 ${seenIds.get(raw.id)} 相同；每条检查的 id 必须唯一`);
    }
    seenIds.set(raw.id, base);

    if (!Object.prototype.hasOwnProperty.call(raw, 'name') || raw.name === undefined) fail(`${base}.name`, '缺少必填字段 name');
    if (typeof raw.name !== 'string') fail(`${base}.name`, `必须是字符串（收到 ${quoteValue(raw.name)}）`);
    if (raw.name.trim() === '') fail(`${base}.name`, '不能为空或纯空白');

    if (!Object.prototype.hasOwnProperty.call(raw, 'command') || raw.command === undefined) fail(`${base}.command`, '缺少必填字段 command');
    if (typeof raw.command !== 'string') fail(`${base}.command`, `必须是字符串（收到 ${quoteValue(raw.command)}）`);
    if (raw.command.trim() === '') fail(`${base}.command`, '不能为空或纯空白');

    let cwd = DEFAULT_CWD;
    if (Object.prototype.hasOwnProperty.call(raw, 'cwd') && raw.cwd !== undefined) {
      if (typeof raw.cwd !== 'string') fail(`${base}.cwd`, `必须是字符串（收到 ${quoteValue(raw.cwd)}）`);
      if (raw.cwd.trim() === '') fail(`${base}.cwd`, '不能为空或纯空白；缺省请省略或写 "."');
      cwd = raw.cwd;
    }

    let expectExit = DEFAULT_EXPECT_EXIT;
    if (Object.prototype.hasOwnProperty.call(raw, 'expectExit') && raw.expectExit !== undefined) {
      if (typeof raw.expectExit !== 'number' || !Number.isInteger(raw.expectExit)) {
        fail(`${base}.expectExit`, `必须是整数（收到 ${quoteValue(raw.expectExit)}）`);
      }
      expectExit = raw.expectExit;
    }

    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (Object.prototype.hasOwnProperty.call(raw, 'timeoutMs') && raw.timeoutMs !== undefined) {
      if (typeof raw.timeoutMs !== 'number' || !Number.isInteger(raw.timeoutMs)) {
        fail(`${base}.timeoutMs`, `必须是整数毫秒（收到 ${quoteValue(raw.timeoutMs)}）`);
      }
      if (raw.timeoutMs <= 0) {
        fail(`${base}.timeoutMs`, `必须是正整数毫秒（收到 ${raw.timeoutMs}）`);
      }
      if (raw.timeoutMs > MAX_TIMEOUT_MS) {
        fail(`${base}.timeoutMs`, `不能超过上限 ${MAX_TIMEOUT_MS}（收到 ${raw.timeoutMs}）`);
      }
      timeoutMs = raw.timeoutMs;
    }

    normalized.push({
      id: raw.id,
      name: raw.name,
      command: raw.command,
      cwd,
      expectExit,
      timeoutMs,
    });
  });

  return { version: VERSION, checks: normalized };
}

/**
 * 从发单 markdown 找出唯一的 ```dsh-checks 围栏块，JSON.parse 后校验。
 * 正确跳过其它围栏（含外层更长的围栏里的示例）。
 * 成功返回 normalize 后的 { version: 1, checks: [...] }；失败抛 ChecksError。
 */
export function parseChecks(markdown) {
  if (typeof markdown !== 'string') {
    throw new ChecksError(`发单内容必须是字符串（收到 ${typeof markdown}）`, 'markdown');
  }
  const lines = markdown.split(/\r?\n/);
  const blocks = [];
  let open = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (open === null) {
      const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!m) continue;
      const fence = m[1];
      const info = m[2].trim();
      // CommonMark：反引号围栏的 info 串不能含反引号
      if (fence[0] === '`' && info.includes('`')) continue;
      open = { char: fence[0], length: fence.length, info, startLine: i + 1, content: [] };
      continue;
    }
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === open.char && close[1].length >= open.length) {
      if (open.info === 'dsh-checks') {
        blocks.push({ startLine: open.startLine, endLine: i + 1, content: open.content.join('\n') });
      }
      open = null;
      continue;
    }
    open.content.push(line);
  }
  if (open !== null && open.info === 'dsh-checks') {
    throw new ChecksError(
      `第 ${open.startLine} 行的 dsh-checks 围栏没有闭合：请用独立一行三个反引号 \`\`\` 结束 JSON 块`,
      'dsh-checks',
    );
  }
  if (blocks.length === 0) {
    throw new ChecksError(
      '发单里找不到 dsh-checks 块：请在发单末尾加一个 ```dsh-checks 围栏，内容为 {"version":1,"checks":[...]} 的合法 JSON（格式见 lib/acceptance/README.md）',
      'dsh-checks',
    );
  }
  if (blocks.length > 1) {
    throw new ChecksError(
      `发单里有 ${blocks.length} 个 dsh-checks 块（第 ${blocks.map(b => b.startLine).join('、')} 行），只允许 1 个；请合并或删掉多余块`,
      'dsh-checks',
    );
  }
  const block = blocks[0];
  let parsed;
  try {
    parsed = JSON.parse(block.content);
  } catch (err) {
    throw new ChecksError(`dsh-checks 块（第 ${block.startLine} 行起）不是合法 JSON：${err.message}`, 'dsh-checks');
  }
  return validateChecks(parsed);
}

/** 工程根缺省值：本文件位于 <根>/成品/dsh-command-deck/lib/acceptance/runner.mjs，向上四级。 */
export function defaultRoot() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', '..', '..');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 校验每条检查的 cwd 解析后落在 root 内；返回每条解析后的绝对 cwd（不跑命令、不写盘）。 */
export function resolveCheckCwds(spec, root) {
  const rootAbs = path.resolve(root);
  return spec.checks.map((check, index) => {
    const abs = path.resolve(rootAbs, check.cwd);
    if (!isInside(rootAbs, abs)) {
      fail(`$.checks[${index}].cwd`, `解析为 ${abs}，超出工程根 ${rootAbs}；cwd 必须落在工程根内`);
    }
    return abs;
  });
}

/**
 * 解析 --stage：读 <root>/账本/账本.json，找到环节的 发单 与 目录。
 * 返回 { stage, orderPath, outDir, dirPath }。读不到/找不到抛 CliError（退出码 2）。
 */
export function resolveStage(stage, root) {
  const rootAbs = path.resolve(root);
  if (typeof stage !== 'string' || stage.trim() === '') {
    throw new CliError('--stage 需要环节编号（如 P209）');
  }
  const ledgerPath = path.join(rootAbs, '账本', '账本.json');
  let raw;
  try {
    raw = fs.readFileSync(ledgerPath, 'utf8');
  } catch (err) {
    throw new CliError(`读不到账本 ${ledgerPath}：${err.message}（可用 --root 指定工程根）`);
  }
  let ledger;
  try {
    ledger = JSON.parse(raw);
  } catch (err) {
    throw new CliError(`账本不是合法 JSON：${ledgerPath}：${err.message}`);
  }
  const items = ledger && Array.isArray(ledger.环节) ? ledger.环节 : null;
  if (!items) {
    throw new CliError(`账本里没有「环节」数组：${ledgerPath}`);
  }
  const item = items.find(entry => entry && entry.id === stage);
  if (!item) {
    const ids = items.map(entry => entry && entry.id).filter(Boolean);
    throw new CliError(`账本里找不到环节 ${stage}（现有：${ids.length ? ids.join('、') : '无'}）`);
  }
  if (typeof item.发单 !== 'string' || item.发单.trim() === '') {
    throw new CliError(`账本里环节 ${stage} 缺少「发单」字段`);
  }
  if (typeof item.目录 !== 'string' || item.目录.trim() === '') {
    throw new CliError(`账本里环节 ${stage} 缺少「目录」字段`);
  }
  const orderPath = path.resolve(rootAbs, item.发单);
  const dirPath = path.resolve(rootAbs, item.目录);
  if (!isInside(rootAbs, dirPath)) {
    throw new CliError(`账本里环节 ${stage} 的「目录」解析为 ${dirPath}，超出工程根 ${rootAbs}`);
  }
  return { stage, orderPath, outDir: path.join(dirPath, '自动验收'), dirPath };
}

function safeId(id) {
  const cleaned = id.replace(/[^A-Za-z0-9_-]/g, '_');
  return cleaned === '' ? 'check' : cleaned;
}

function formatStamp(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, m => m.replace('.', '-')).replace(/:/g, '-');
}

function buildSummaryLines(result) {
  const lines = [];
  const head = `[dsh-checks] 共 ${result.total} 条：通过 ${result.passed}，失败 ${result.failed}，超时 ${result.timedOut}（${result.durationMs}ms）`;
  lines.push(head);
  const room = MAX_SUMMARY_LINES - 1;
  const checks = result.checks;
  if (checks.length <= room) {
    for (const c of checks) {
      lines.push(`[${c.verdict}] ${c.id} exit=${c.exitCode === null ? 'null' : c.exitCode} ${c.durationMs}ms`);
    }
  } else {
    for (const c of checks.slice(0, room - 1)) {
      lines.push(`[${c.verdict}] ${c.id} exit=${c.exitCode === null ? 'null' : c.exitCode} ${c.durationMs}ms`);
    }
    lines.push(`… 另有 ${checks.length - (room - 1)} 条未展开（见 检查结果-最新.json）`);
  }
  return lines;
}

/** 把运行结果拼成 stdout 摘要（≤10 行）。 */
export function formatSummary(result) {
  return buildSummaryLines(result).join('\n');
}

/**
 * 逐条运行检查并把结果与原始输出写到 outDir。
 * 选项：{ root, outDir, order, stage?, now? }。
 * 返回 { result, jsonPath, latestPath, exitCode, summary: string[] }。
 * 校验失败（含 cwd 越界）在跑任何命令之前抛 ChecksError，不建目录、不写文件。
 */
export function runChecks(inputSpec, options) {
  const rootAbs = path.resolve(options.root);
  const outDir = path.resolve(options.outDir);
  const orderPath = options.order ? path.resolve(options.order) : null;
  const stage = options.stage ?? null;
  const now = options.now instanceof Date ? options.now : new Date();

  const spec = validateChecks(inputSpec);
  const cwds = resolveCheckCwds(spec, rootAbs);

  if (!fs.existsSync(rootAbs) || !fs.statSync(rootAbs).isDirectory()) {
    throw new CliError(`工程根不存在或不是目录：${rootAbs}`);
  }
  if (!orderPath || !fs.existsSync(orderPath)) {
    throw new CliError(`发单文件不存在：${orderPath ?? '(未给 order)'}`);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const startedAll = Date.now();
  const results = [];
  spec.checks.forEach((check, index) => {
    const absCwd = cwds[index];
    const relCwd = toPosix(path.relative(rootAbs, absCwd)) || '.';
    const prefix = String(index + 1).padStart(2, '0') + '_' + safeId(check.id);
    const stdoutName = `${prefix}.stdout.txt`;
    const stderrName = `${prefix}.stderr.txt`;

    const started = Date.now();
    let res;
    try {
      res = spawnSync(check.command, {
        cwd: absCwd,
        shell: true,
        timeout: check.timeoutMs,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      });
    } catch (err) {
      res = { error: err, status: null, signal: null, stdout: '', stderr: '' };
    }
    const durationMs = Date.now() - started;

    const timedOut = !!(res.error && res.error.code === 'ETIMEDOUT');
    const spawnFailed = !!(res.error && !timedOut);
    const exitCode = typeof res.status === 'number' ? res.status : null;
    const stdout = typeof res.stdout === 'string' ? res.stdout : (Buffer.isBuffer(res.stdout) ? res.stdout.toString('utf8') : '');
    const stderr = typeof res.stderr === 'string' ? res.stderr : (Buffer.isBuffer(res.stderr) ? res.stderr.toString('utf8') : '');

    fs.writeFileSync(path.join(outDir, stdoutName), stdout, 'utf8');
    fs.writeFileSync(path.join(outDir, stderrName), stderr, 'utf8');

    let verdict;
    if (timedOut) verdict = 'timeout';
    else if (spawnFailed) verdict = 'fail';
    else verdict = exitCode === check.expectExit ? 'pass' : 'fail';

    results.push({
      id: check.id,
      name: check.name,
      command: check.command,
      cwd: relCwd,
      expectExit: check.expectExit,
      timeoutMs: check.timeoutMs,
      exitCode,
      signal: res.signal ?? null,
      timedOut,
      durationMs,
      verdict,
      stdoutFile: stdoutName,
      stderrFile: stderrName,
      error: res.error ? (res.error.code ? `${res.error.code}: ${res.error.message}` : res.error.message) : null,
    });
  });

  const durationMs = Date.now() - startedAll;
  const passed = results.filter(r => r.verdict === 'pass').length;
  const failed = results.filter(r => r.verdict === 'fail').length;
  const timedOut = results.filter(r => r.verdict === 'timeout').length;

  const result = {
    version: VERSION,
    timestamp: now.toISOString(),
    stage,
    order: orderPath,
    root: rootAbs,
    total: results.length,
    passed,
    failed,
    timedOut,
    durationMs,
    checks: results,
  };

  const stamp = formatStamp(now);
  let baseName = `检查结果-${stamp}`;
  let jsonPath = path.join(outDir, `${baseName}.json`);
  let suffix = 2;
  while (fs.existsSync(jsonPath)) {
    jsonPath = path.join(outDir, `${baseName}-${suffix}.json`);
    suffix += 1;
  }
  const latestPath = path.join(outDir, '检查结果-最新.json');
  const jsonText = JSON.stringify(result, null, 2) + '\n';
  fs.writeFileSync(jsonPath, jsonText, 'utf8');
  fs.writeFileSync(latestPath, jsonText, 'utf8');

  const exitCode = failed > 0 || timedOut > 0 ? 1 : 0;
  return { result, jsonPath, latestPath, exitCode, summary: buildSummaryLines(result) };
}

const USAGE = [
  '用法：',
  '  node runner.mjs --stage <Pxxx> [--root <工程根>] [--out <输出目录>]',
  '  node runner.mjs --order <发单路径> --out <输出目录> [--root <工程根>]',
  '',
  '  --stage  从 <root>/账本/账本.json 取该环节的 发单 与 目录，结果写到 <root>/<目录>/自动验收/',
  '  --order  直接指定发单 markdown（相对路径以工程根为基准）',
  '  --out    输出目录（相对路径以工程根为基准）；--order 必填',
  '  --root   工程根（缺省由脚本位置向上四级推导）',
  '退出码：0 全过；1 有 fail 或 timeout；2 用法/解析/校验/IO 错误。',
].join('\n');

/** 解析 CLI 参数；不合法抛 CliError。 */
export function parseArgs(argv) {
  const opts = {};
  const flags = new Set(['stage', 'order', 'out', 'root']);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new CliError(`不认识的参数 ${JSON.stringify(arg)}；参数要写成 --stage P209 这种形式`);
    }
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (!flags.has(name)) {
      throw new CliError(`不认识的选项 --${name}；只支持 --stage / --order / --out / --root / --help`);
    }
    let value;
    if (eq >= 0) {
      value = arg.slice(eq + 1);
    } else {
      value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new CliError(`选项 --${name} 缺少取值`);
      }
      i += 1;
    }
    if (value.trim() === '') throw new CliError(`选项 --${name} 的取值为空`);
    if (Object.prototype.hasOwnProperty.call(opts, name)) throw new CliError(`选项 --${name} 重复出现`);
    opts[name] = value;
  }
  return opts;
}

/**
 * CLI 入口：返回退出码（0/1/2），stdout/stderr 写入传入的 io（默认 process）。
 */
export function main(argv, io = {}) {
  const writeOut = io.stdout ? io.stdout : text => process.stdout.write(text);
  const writeErr = io.stderr ? io.stderr : text => process.stderr.write(text);
  try {
    const opts = parseArgs(argv);
    if (opts.help) {
      writeOut(USAGE + '\n');
      return 0;
    }
    const root = path.resolve(opts.root ?? defaultRoot());
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      throw new CliError(`工程根不存在或不是目录：${root}`);
    }
    let orderPath;
    let outDir;
    let stage = null;
    if (opts.stage && opts.order) {
      throw new CliError('--stage 与 --order 只能二选一');
    }
    if (opts.stage) {
      const info = resolveStage(opts.stage, root);
      orderPath = info.orderPath;
      outDir = opts.out ? path.resolve(root, opts.out) : info.outDir;
      stage = opts.stage;
    } else if (opts.order) {
      if (!opts.out) throw new CliError('--order 需要同时给 --out <目录>');
      orderPath = path.resolve(root, opts.order);
      outDir = path.resolve(root, opts.out);
    } else {
      throw new CliError('缺少 --stage 或 --order；' + USAGE.split('\n')[1].trim());
    }

    let markdown;
    try {
      markdown = fs.readFileSync(orderPath, 'utf8');
    } catch (err) {
      throw new CliError(`读不到发单 ${orderPath}：${err.message}`);
    }
    const spec = parseChecks(markdown);
    // 先在跑命令之前做完全部校验（含 cwd 落在工程根内），失败不建目录、不跑命令
    resolveCheckCwds(spec, root);

    const run = runChecks(spec, { root, outDir, order: orderPath, stage });
    for (const line of run.summary) writeOut(line + '\n');
    return run.exitCode;
  } catch (err) {
    if (err instanceof ChecksError || err instanceof CliError) {
      writeErr(`[dsh-checks 错误] ${err.message}\n`);
      return 2;
    }
    writeErr(`[dsh-checks 错误] ${err && err.stack ? err.stack : String(err)}\n`);
    return 2;
  }
}

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false;
    const self = fileURLToPath(import.meta.url);
    const a = path.resolve(process.argv[1]);
    const b = path.resolve(self);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2));
}
