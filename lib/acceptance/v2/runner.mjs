import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { AcceptanceV2Error, V2SecurityError, V2ValidationError } from './errors.mjs';
import {
  copyTree,
  EXECUTION_COPY_EXCLUDE,
  expandIntegrityTargets,
  manifestOf,
  manifestSha256 as manifestHash,
  removeTreeSync,
  snapshotTree,
  verifySealedStore,
} from './seal.mjs';
import {
  canonicalJson,
  deepEqual,
  globToRegExp,
  isInside,
  isPlainObject,
  matchesAny,
  SHA256_RE,
  sha256,
  toPosix,
} from './util.mjs';
import {
  MAX_REGEX_SUBJECT,
  normalizedSpecSha256,
  parseJsonPathStrict,
  specSha256Of,
  validateV2Spec,
} from './validate.mjs';

export const RESULT_SCHEMA = 'dsh-check-result/v2';
export const EVIDENCE_MANIFEST_SCHEMA = 'dsh-check-evidence-manifest/v2';
export const KERNEL_VERSION = '2.0.0';
export const ATTEMPT_DIR_PREFIX = 'attempt-';

const ENV_WHITELIST = new Set([
  'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LANGUAGE', 'NUMBER_OF_PROCESSORS',
]);

/** runId 只由四项上下文决定，不含时间、路径或随机数。 */
export function computeRunId(context) {
  if (!isPlainObject(context)) throw new V2ValidationError('context：computeRunId 需要对象');
  const { stageId, windowId, turnSeq, specSha256 } = context;
  if (typeof stageId !== 'string' || stageId.trim() === '' || stageId.length > 200 || stageId.includes('\0')) {
    throw new V2ValidationError('context.stageId：必须是非空字符串（≤200 且不含 NUL）');
  }
  if (typeof windowId !== 'string' || windowId.trim() === '' || windowId.length > 200 || windowId.includes('\0')) {
    throw new V2ValidationError('context.windowId：必须是非空字符串（≤200 且不含 NUL）');
  }
  if (typeof turnSeq !== 'number' || !Number.isSafeInteger(turnSeq) || turnSeq < 0) {
    throw new V2ValidationError('context.turnSeq：必须是非负安全整数');
  }
  if (typeof specSha256 !== 'string' || !SHA256_RE.test(specSha256)) {
    throw new V2ValidationError('context.specSha256：必须是 64 位小写 SHA256');
  }
  const digest = sha256(`dsh-acceptance-v2\0${stageId}\0${windowId}\0${turnSeq}\0${specSha256}`);
  return `run-${digest.slice(0, 32)}`;
}

function pad2(number) {
  return String(number).padStart(2, '0');
}

function safeError(code, message, errorClass, retryable = false) {
  return { code, message, class: errorClass, retryable };
}

function isAbortSignal(value) {
  return value && typeof value === 'object' && typeof value.addEventListener === 'function' && 'aborted' in value;
}

function normalizeSealedEnv(sealedEnv) {
  if (!isPlainObject(sealedEnv)) throw new V2ValidationError('sealedEnv：必须是封存上下文对象（由 sealV2 生成）');
  for (const key of ['stageId', 'windowId']) {
    if (typeof sealedEnv[key] !== 'string' || sealedEnv[key].trim() === '' || sealedEnv[key].length > 200 || sealedEnv[key].includes('\0')) {
      throw new V2ValidationError(`sealedEnv.${key}：必须是非空字符串（≤200 且不含 NUL）`);
    }
  }
  if (typeof sealedEnv.turnSeq !== 'number' || !Number.isSafeInteger(sealedEnv.turnSeq) || sealedEnv.turnSeq < 0) {
    throw new V2ValidationError('sealedEnv.turnSeq：必须是非负安全整数');
  }
  const attempt = sealedEnv.attempt === undefined ? 1 : sealedEnv.attempt;
  if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1 || attempt > 100000) {
    throw new V2ValidationError('sealedEnv.attempt：必须是 1–100000 的整数');
  }
  if (!isPlainObject(sealedEnv.spec)) throw new V2ValidationError('sealedEnv.spec：缺少规范化的 v2 清单');
  if (typeof sealedEnv.specSha256 !== 'string' || !SHA256_RE.test(sealedEnv.specSha256)) {
    throw new V2ValidationError('sealedEnv.specSha256：必须是 64 位小写 SHA256');
  }
  if (typeof sealedEnv.baselineManifestSha256 !== 'string' || !SHA256_RE.test(sealedEnv.baselineManifestSha256)) {
    throw new V2ValidationError('sealedEnv.baselineManifestSha256：必须是 64 位小写 SHA256');
  }
  if (typeof sealedEnv.storeDir !== 'string' || sealedEnv.storeDir.trim() === '') {
    throw new V2ValidationError('sealedEnv.storeDir：必须是非空目录路径');
  }
  const candidateRaw = sealedEnv.candidateRoot ?? sealedEnv.sourceRoot;
  if (typeof candidateRaw !== 'string' || candidateRaw.trim() === '') {
    throw new V2ValidationError('sealedEnv.candidateRoot/sourceRoot：缺少候选根目录');
  }
  if (sealedEnv.signal !== undefined && !isAbortSignal(sealedEnv.signal)) {
    throw new V2ValidationError('sealedEnv.signal：必须是 AbortSignal 或省略');
  }
  const mode = sealedEnv.mode === undefined ? 'kernel' : sealedEnv.mode;
  if (typeof mode !== 'string' || mode.trim() === '' || mode.length > 64) {
    throw new V2ValidationError('sealedEnv.mode：必须是 ≤64 的非空字符串');
  }
  const clock = sealedEnv.clock === undefined ? () => new Date() : sealedEnv.clock;
  if (typeof clock !== 'function') throw new V2ValidationError('sealedEnv.clock：必须是返回 Date 的函数');
  let now;
  try {
    now = clock();
  } catch (error) {
    throw new V2ValidationError(`sealedEnv.clock 调用失败：${error.message}`);
  }
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new V2ValidationError('sealedEnv.clock 必须返回合法 Date');
  return {
    stageId: sealedEnv.stageId,
    windowId: sealedEnv.windowId,
    turnSeq: sealedEnv.turnSeq,
    attempt,
    spec: validateV2Spec(sealedEnv.spec),
    specSha256: sealedEnv.specSha256,
    baselineManifestSha256: sealedEnv.baselineManifestSha256,
    storeDir: path.resolve(sealedEnv.storeDir),
    candidateRoot: path.resolve(candidateRaw),
    signal: sealedEnv.signal || null,
    mode,
    now,
  };
}

function listFilesRecursively(dir, prefix = '') {
  const out = [];
  const names = fs.readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const abs = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) throw new V2SecurityError(`证据目录不允许符号链接：${rel}`, 'EVIDENCE_SYMLINK');
    if (stat.isDirectory()) out.push(...listFilesRecursively(abs, rel));
    else if (stat.isFile()) out.push({ path: rel, abs, size: stat.size });
    else throw new V2SecurityError(`证据目录出现非普通文件：${rel}`, 'EVIDENCE_SPECIAL_FILE');
  }
  return out;
}

function artifactRole(relPath) {
  if (relPath === 'spec.json') return 'spec';
  if (relPath === 'result.json') return 'result';
  if (relPath.endsWith('.stdout.txt')) return 'stdout';
  if (relPath.endsWith('.stderr.txt')) return 'stderr';
  if (relPath.endsWith('.report.json')) return 'report';
  return 'evidence';
}

function buildSafeEnv(explicit, baseEnv, reportPath) {
  const map = new Map();
  const put = (key, value) => {
    if (value === undefined) return;
    const normalizedKey = process.platform === 'win32' ? key.toUpperCase() : key;
    map.set(normalizedKey, [key, String(value)]);
  };
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && ENV_WHITELIST.has(key.toUpperCase())) put(key, value);
  }
  put('NO_COLOR', '1');
  put('PYTHONIOENCODING', 'utf-8');
  for (const [key, value] of Object.entries(explicit || {})) put(key, value);
  if (reportPath) put('DSH_CHECK_REPORT', reportPath);
  return Object.fromEntries([...map.values()]);
}

function resolveInsideLexical(root, relative) {
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, ...relative.split('/'));
  if (abs !== rootAbs && !isInside(rootAbs, abs)) {
    throw new V2SecurityError(`相对路径逃逸沙箱：${relative}`, 'PATH_ESCAPE', { path: relative });
  }
  return abs;
}

function readCandidateFile(root, relative) {
  const rootAbs = path.resolve(root);
  const abs = resolveInsideLexical(rootAbs, relative);
  const realRoot = fs.realpathSync(rootAbs);
  let real;
  try {
    real = fs.realpathSync(abs);
  } catch (error) {
    throw new AcceptanceV2Error(`候选文件不存在或不可读：${relative}（${error.code || error.message}）`, { code: 'TARGET_MISSING' });
  }
  if (!isInside(realRoot, real)) {
    throw new V2SecurityError(`候选文件经符号链接逃逸根：${relative}`, 'SYMLINK_ESCAPE', { path: relative });
  }
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new AcceptanceV2Error(`候选路径不是普通文件：${relative}`, { code: 'TARGET_NOT_FILE' });
  return fs.readFileSync(real);
}

function writeSandboxFile(sandboxRoot, relative, bytes) {
  const abs = resolveInsideLexical(sandboxRoot, relative);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
}

function applyTrusted(sandboxRoot, trusted, baselineTreeRoot) {
  for (const item of trusted) {
    const src = resolveInsideLexical(baselineTreeRoot, item.path);
    const dst = resolveInsideLexical(sandboxRoot, item.path);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    try {
      if (fs.existsSync(dst)) fs.chmodSync(dst, 0o666);
    } catch { /* 写入时会暴露真实权限错误 */ }
    fs.copyFileSync(src, dst);
  }
}

function prepareSandbox(sourceRoot, dest, ctx) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // 执行副本保留被 integrity.exclude 排除的仓库文件（观察范围不裁剪执行副本），
  // 只跳过可再生目录；目录链接只跳过链接本身、不跟随（观察快照仍默认拒绝未排除目录联接）。
  copyTree(sourceRoot, dest, { excludePatterns: EXECUTION_COPY_EXCLUDE, skipDirectoryLinks: true });
  applyTrusted(dest, ctx.trusted, ctx.baselineTreeRoot);
}

/** 清理临时副本/scratch：稳健处理只读项；清理失败只告警，不改变已完成的检查结果。 */
function cleanupTempTree(target) {
  try {
    removeTreeSync(target);
    return null;
  } catch (error) {
    console.warn(`[acceptance-v2] 临时树清理失败（保留已完成检查结果）：${target}（${error.code || error.message}）`);
    return error;
  }
}

function applyEditsText(text, edits) {
  let current = text;
  for (const [index, edit] of edits.entries()) {
    const parts = current.split(edit.find);
    const actual = parts.length - 1;
    if (actual !== edit.occurrences) {
      return {
        ok: false,
        error: safeError(
          'EDIT_ANCHOR_MISMATCH',
          `第 ${index + 1} 个 edit 的 find 实际出现 ${actual} 次，要求恰好 ${edit.occurrences} 次；未执行任何检查阶段`,
          'control',
          false,
        ),
      };
    }
    current = parts.join(edit.replace);
  }
  return { ok: true, text: current, error: null };
}

function exitMatches(expected, exitCode) {
  if (expected === 'nonzero') return typeof exitCode === 'number' && exitCode !== 0;
  return exitCode === expected;
}

function compareNumber(actual, op, expected) {
  if (typeof actual !== 'number' || !Number.isFinite(actual)) return false;
  switch (op) {
    case 'eq': return actual === expected;
    case 'ne': return actual !== expected;
    case 'gt': return actual > expected;
    case 'gte': return actual >= expected;
    case 'lt': return actual < expected;
    case 'lte': return actual <= expected;
    default: return false;
  }
}

function evaluateStreamAssertion(assertion, stdoutText, stderrText) {
  const subject = (assertion.stream === 'stdout' ? stdoutText : stderrText).slice(0, MAX_REGEX_SUBJECT);
  const base = { kind: 'stream', stream: assertion.stream, op: assertion.op };
  if (assertion.op === 'contains') {
    const ok = subject.includes(assertion.value);
    return { ...base, value: assertion.value, ok, reason: ok ? `stdout/stderr(${assertion.stream}) 包含期望文本` : `${assertion.stream} 未包含期望文本` };
  }
  if (assertion.op === 'notContains') {
    const ok = !subject.includes(assertion.value);
    return { ...base, value: assertion.value, ok, reason: ok ? `${assertion.stream} 未出现禁止文本` : `${assertion.stream} 出现禁止文本` };
  }
  const regex = new RegExp(assertion.pattern, assertion.flags);
  const match = regex.exec(subject);
  if (assertion.op === 'matches' || assertion.op === 'notMatches') {
    const ok = assertion.op === 'matches' ? match !== null : match === null;
    return { ...base, pattern: assertion.pattern, flags: assertion.flags, ok, reason: ok ? `${assertion.stream} 正则${assertion.op === 'matches' ? '命中' : '未命中'}` : `${assertion.stream} 正则${assertion.op === 'matches' ? '未命中' : '命中'}` };
  }
  if (!assertion.compare) {
    const ok = match !== null;
    return { ...base, pattern: assertion.pattern, flags: assertion.flags, ok, reason: ok ? `${assertion.stream} 正则命中` : `${assertion.stream} 正则未命中` };
  }
  if (!match) {
    return { ...base, pattern: assertion.pattern, flags: assertion.flags, ok: false, reason: `${assertion.stream} 正则未命中，无法读取捕获组 ${assertion.capture}` };
  }
  const rawCaptured = match[assertion.capture];
  const actual = rawCaptured === undefined || rawCaptured === '' ? NaN : Number(rawCaptured);
  const ok = compareNumber(actual, assertion.compare.op, assertion.compare.value);
  return {
    ...base,
    pattern: assertion.pattern,
    flags: assertion.flags,
    capture: assertion.capture,
    compare: assertion.compare,
    captured: rawCaptured === undefined ? null : rawCaptured,
    actual: Number.isFinite(actual) ? actual : null,
    ok,
    reason: ok
      ? `捕获组 ${assertion.capture}=${rawCaptured} 满足 ${assertion.compare.op} ${assertion.compare.value}`
      : `捕获组 ${assertion.capture}=${rawCaptured === undefined ? '(缺失)' : JSON.stringify(rawCaptured)} 不满足 ${assertion.compare.op} ${assertion.compare.value}`,
  };
}

function getJsonPath(rootValue, segments) {
  let current = rootValue;
  for (const segment of segments) {
    if (segment.type === 'key') {
      if (typeof current !== 'object' || current === null || Array.isArray(current) || !Object.prototype.hasOwnProperty.call(current, segment.key)) {
        return { found: false, value: undefined };
      }
      current = current[segment.key];
    } else {
      if (!Array.isArray(current) || segment.index >= current.length) return { found: false, value: undefined };
      current = current[segment.index];
    }
  }
  return { found: true, value: current };
}

function shortJson(value, max = 160) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function evaluateReportAssertion(assertion, reportValue) {
  const base = { kind: 'report', path: assertion.path, op: assertion.op, value: assertion.value };
  const located = getJsonPath(reportValue, parseJsonPathStrict(assertion.path));
  if (!located.found) return { ...base, actual: null, ok: false, reason: `报告 JSONPath ${assertion.path} 不存在` };
  const actual = located.value;
  let ok = false;
  if (assertion.op === 'eq') ok = deepEqual(actual, assertion.value);
  else if (assertion.op === 'ne') ok = !deepEqual(actual, assertion.value);
  else if (assertion.op === 'contains') {
    if (typeof actual === 'string') ok = actual.includes(String(assertion.value));
    else if (Array.isArray(actual)) ok = actual.some(item => deepEqual(item, assertion.value));
    else ok = false;
  } else ok = compareNumber(actual, assertion.op, assertion.value);
  return {
    ...base,
    actual: actual === undefined ? null : shortJson(actual),
    ok,
    reason: ok ? `报告 ${assertion.path}=${shortJson(actual)} 满足 ${assertion.op} ${shortJson(assertion.value)}` : `报告 ${assertion.path}=${shortJson(actual)} 不满足 ${assertion.op} ${shortJson(assertion.value)}`,
  };
}

function killProcessTree(child) {
  if (!child) return;
  const pid = child.pid;
  if (!pid) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    return;
  }
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir;
    const taskkill = systemRoot ? path.join(systemRoot, 'System32', 'taskkill.exe') : 'taskkill';
    try {
      spawnSync(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } catch { /* 回退到直接 kill */ }
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    return;
  }
  try { process.kill(-pid, 'SIGKILL'); } catch { /* 回退到直接 kill */ }
  try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
}

function errorAttemptRecord(run, error) {
  return {
    phase: '',
    attempt: 1,
    execution: run.exec ? { mode: 'exec', file: run.exec.file, args: [...run.exec.args] } : { mode: 'shell', command: run.command },
    cwd: run.cwd,
    timeoutMs: run.timeoutMs,
    expectedExit: run.expectExit,
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    truncated: false,
    durationMs: 0,
    verdict: 'error',
    exitMatched: false,
    assertions: [],
    stdout: null,
    stderr: null,
    report: null,
    error,
    failureReasons: [],
  };
}

async function executeAttempt(params) {
  const { phase, attemptNo, sandboxRoot, run, evidenceDir, scratchRoot, safeId, bounds, runSignal } = params;
  const started = Date.now();
  const rawBase = `checks/${safeId}/${phase}-${pad2(attemptNo)}`;
  const stdoutRel = `${rawBase}.stdout.txt`;
  const stderrRel = `${rawBase}.stderr.txt`;
  const stdoutAbs = path.join(evidenceDir, ...stdoutRel.split('/'));
  const stderrAbs = path.join(evidenceDir, ...stderrRel.split('/'));
  fs.mkdirSync(path.dirname(stdoutAbs), { recursive: true });
  const execution = run.exec
    ? { mode: 'exec', file: run.exec.file, args: [...run.exec.args] }
    : { mode: 'shell', command: run.command };
  const baseRecord = {
    phase,
    attempt: attemptNo,
    execution,
    cwd: run.cwd,
    timeoutMs: run.timeoutMs,
    expectedExit: run.expectExit,
    exitCode: null,
    signal: null,
    timedOut: false,
    cancelled: false,
    truncated: false,
    durationMs: 0,
    verdict: 'error',
    exitMatched: false,
    assertions: [],
    stdout: null,
    stderr: null,
    report: null,
    error: null,
    failureReasons: [],
    detectedSyntaxError: false,
  };

  function writeEmptyLogs() {
    const empty = Buffer.alloc(0);
    fs.writeFileSync(stdoutAbs, empty);
    fs.writeFileSync(stderrAbs, empty);
    const meta = rel => ({ path: rel, sha256: sha256(empty), size: 0, storedBytes: 0, observedBytes: 0, truncated: false });
    baseRecord.stdout = meta(stdoutRel);
    baseRecord.stderr = meta(stderrRel);
  }

  if (runSignal.aborted) {
    const reason = runSignal.reason || { code: 'CANCELLED', message: '调用方取消' };
    const budget = reason.code === 'TOTAL_BUDGET_EXCEEDED';
    writeEmptyLogs();
    baseRecord.verdict = budget ? 'timeout' : 'cancelled';
    baseRecord.cancelled = true;
    baseRecord.error = safeError(reason.code || (budget ? 'TOTAL_BUDGET_EXCEEDED' : 'CANCELLED'), reason.message || '已取消', 'infrastructure', false);
    baseRecord.durationMs = Date.now() - started;
    return baseRecord;
  }

  let cwdReal;
  try {
    const sandboxAbs = path.resolve(sandboxRoot);
    const realRoot = fs.realpathSync(sandboxAbs);
    const candidateCwd = path.resolve(sandboxAbs, ...run.cwd.split('/'));
    if (candidateCwd !== sandboxAbs && !isInside(sandboxAbs, candidateCwd)) {
      throw new AcceptanceV2Error(`cwd 逃逸沙箱根：${run.cwd}`, { code: 'PATH_ESCAPE' });
    }
    let realCwd;
    try {
      realCwd = fs.realpathSync(candidateCwd);
    } catch (error) {
      throw new AcceptanceV2Error(`cwd 不存在：${run.cwd}（${error.code || error.message}）`, { code: 'CWD_MISSING' });
    }
    if (!isInside(realRoot, realCwd)) throw new AcceptanceV2Error(`cwd 经符号链接逃逸沙箱根：${run.cwd}`, { code: 'PATH_ESCAPE' });
    if (!fs.statSync(realCwd).isDirectory()) throw new AcceptanceV2Error(`cwd 不是目录：${run.cwd}`, { code: 'CWD_NOT_DIRECTORY' });
    cwdReal = realCwd;
  } catch (error) {
    writeEmptyLogs();
    baseRecord.error = safeError(error.code || 'CWD_ERROR', error.message, 'configuration', false);
    baseRecord.durationMs = Date.now() - started;
    return baseRecord;
  }

  const reportScratch = run.report
    ? path.join(scratchRoot, 'reports', safeId, `${phase}-${pad2(attemptNo)}.json`)
    : null;
  if (reportScratch) fs.mkdirSync(path.dirname(reportScratch), { recursive: true });
  const env = buildSafeEnv(run.env, process.env, reportScratch);
  const maxOutput = bounds.maxOutputBytes;
  let child = null;
  let stdoutChunks = [];
  let stderrChunks = [];
  let stdoutStored = 0;
  let stderrStored = 0;
  let stdoutObserved = 0;
  let stderrObserved = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let stdoutText = '';
  let stderrText = '';
  let timedOut = false;
  let cancelledReason = null;
  let outputLimit = false;
  let spawnError = null;
  let closeCode = null;
  let closeSignal = null;
  let finished = false;
  let timer = null;
  let onAbort = null;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (runSignal && onAbort) {
      try { runSignal.removeEventListener('abort', onAbort); } catch { /* ignore */ }
    }
  };

  if (runSignal.aborted) {
    const reason = runSignal.reason || { code: 'CANCELLED', message: '调用方取消' };
    cancelledReason = reason;
  } else {
    try {
      child = spawn(run.exec ? run.exec.file : run.command, run.exec ? run.exec.args : [], {
        cwd: cwdReal,
        env,
        shell: !run.exec,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      });
    } catch (error) {
      spawnError = error;
    }
  }

  if (child) {
    const capture = (chunk, which) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (which === 'stdout') {
        stdoutObserved += buffer.length;
        if (stdoutStored < maxOutput) {
          const take = Math.min(maxOutput - stdoutStored, buffer.length);
          if (take > 0) {
            stdoutChunks.push(buffer.subarray(0, take));
            stdoutStored += take;
          }
        }
        if (stdoutObserved > maxOutput && !stdoutTruncated) {
          stdoutTruncated = true;
          outputLimit = true;
          killProcessTree(child);
        }
      } else {
        stderrObserved += buffer.length;
        if (stderrStored < maxOutput) {
          const take = Math.min(maxOutput - stderrStored, buffer.length);
          if (take > 0) {
            stderrChunks.push(buffer.subarray(0, take));
            stderrStored += take;
          }
        }
        if (stderrObserved > maxOutput && !stderrTruncated) {
          stderrTruncated = true;
          outputLimit = true;
          killProcessTree(child);
        }
      }
    };
    child.stdout.on('data', chunk => capture(chunk, 'stdout'));
    child.stderr.on('data', chunk => capture(chunk, 'stderr'));

    const completion = new Promise(resolve => {
      const finish = (code, signal) => {
        if (finished) return;
        finished = true;
        closeCode = typeof code === 'number' ? code : null;
        closeSignal = signal || null;
        cleanup();
        resolve();
      };
      child.once('error', error => {
        spawnError = error;
        if (!child.pid) finish(null, null);
      });
      child.once('close', (code, signal) => finish(code, signal));
    });

    onAbort = () => {
      if (finished) return;
      cancelledReason = runSignal.reason || { code: 'CANCELLED', message: '调用方取消' };
      killProcessTree(child);
    };
    runSignal.addEventListener('abort', onAbort, { once: true });
    if (runSignal.aborted) onAbort();
    timer = setTimeout(() => {
      if (finished) return;
      timedOut = true;
      killProcessTree(child);
    }, run.timeoutMs);
    await completion;
  } else {
    cleanup();
  }

  const durationMs = Date.now() - started;
  const stdoutBuf = Buffer.concat(stdoutChunks);
  const stderrBuf = Buffer.concat(stderrChunks);
  stdoutText = stdoutBuf.toString('utf8');
  stderrText = stderrBuf.toString('utf8');
  const marker = (truncated, stored, observed, limit) =>
    `\n...[dsh-check-v2 TRUNCATED: stored=${stored}; observed=${observed}; limit=${limit}]...\n`;
  const stdoutFileBuf = stdoutTruncated
    ? Buffer.concat([stdoutBuf, Buffer.from(marker(true, stdoutStored, stdoutObserved, maxOutput), 'utf8')])
    : stdoutBuf;
  const stderrFileBuf = stderrTruncated
    ? Buffer.concat([stderrBuf, Buffer.from(marker(true, stderrStored, stderrObserved, maxOutput), 'utf8')])
    : stderrBuf;
  fs.writeFileSync(stdoutAbs, stdoutFileBuf);
  fs.writeFileSync(stderrAbs, stderrFileBuf);
  baseRecord.stdout = {
    path: stdoutRel,
    sha256: sha256(stdoutFileBuf),
    size: stdoutFileBuf.length,
    storedBytes: stdoutBuf.length,
    observedBytes: stdoutObserved,
    truncated: stdoutTruncated,
  };
  baseRecord.stderr = {
    path: stderrRel,
    sha256: sha256(stderrFileBuf),
    size: stderrFileBuf.length,
    storedBytes: stderrBuf.length,
    observedBytes: stderrObserved,
    truncated: stderrTruncated,
  };

  const assertions = [];
  for (const assertion of run.assertions) {
    assertions.push(evaluateStreamAssertion(assertion, stdoutText, stderrText));
  }

  let reportProblem = null;
  let reportValue = null;
  if (run.report) {
    const reportRel = `${rawBase}.report.json`;
    const reportAbs = path.join(evidenceDir, ...reportRel.split('/'));
    let reportStat = null;
    try {
      reportStat = fs.lstatSync(reportScratch);
    } catch {
      reportProblem = safeError('REPORT_MISSING', `检查声明了 JSON 报告，但未找到 DSH_CHECK_REPORT 指向的文件：${path.basename(reportScratch)}`, 'evidence', false);
    }
    if (reportStat) {
      if (reportStat.isSymbolicLink() || !reportStat.isFile()) {
        reportProblem = safeError('REPORT_INVALID', 'DSH_CHECK_REPORT 必须是普通文件，不能是符号链接或目录', 'evidence', false);
      } else if (reportStat.size > bounds.maxReportBytes) {
        reportProblem = safeError('REPORT_TOO_LARGE', `报告大小 ${reportStat.size} 超过上限 ${bounds.maxReportBytes}`, 'evidence', false);
      } else {
        let reportBytes;
        try {
          reportBytes = fs.readFileSync(reportScratch);
        } catch (error) {
          reportProblem = safeError('REPORT_IO_ERROR', `读取报告失败：${error.code || error.message}`, 'evidence', false);
        }
        if (reportBytes) {
          fs.writeFileSync(reportAbs, reportBytes);
          baseRecord.report = { path: reportRel, sha256: sha256(reportBytes), size: reportBytes.length };
          try {
            reportValue = JSON.parse(reportBytes.toString('utf8'));
          } catch (error) {
            reportProblem = safeError('REPORT_INVALID', `报告不是合法 JSON：${error.message}`, 'evidence', false);
          }
        }
      }
    }
    if (run.report.assertions.length > 0) {
      for (const assertion of run.report.assertions) {
        if (reportValue === null) {
          assertions.push({
            kind: 'report', path: assertion.path, op: assertion.op, value: assertion.value,
            actual: null, ok: false, reason: reportProblem ? reportProblem.message : '报告不可用，无法求值',
          });
        } else {
          assertions.push(evaluateReportAssertion(assertion, reportValue));
        }
      }
    }
  }

  const exitCode = closeCode;
  const exitMatched = exitMatches(run.expectExit, exitCode);
  const allAssertionsOk = assertions.every(item => item.ok);
  const failureReasons = [];
  if (!exitMatched) {
    failureReasons.push(`退出码 ${exitCode === null ? 'null' : exitCode}${closeSignal ? `（signal=${closeSignal}）` : ''} 不满足期望 ${run.expectExit}`);
  }
  for (const assertion of assertions) {
    if (!assertion.ok) failureReasons.push(`断言未通过：${assertion.reason}`);
  }
  baseRecord.exitCode = exitCode;
  baseRecord.signal = closeSignal;
  baseRecord.timedOut = timedOut;
  baseRecord.cancelled = Boolean(cancelledReason);
  baseRecord.truncated = stdoutTruncated || stderrTruncated;
  baseRecord.durationMs = durationMs;
  baseRecord.exitMatched = exitMatched;
  baseRecord.assertions = assertions;
  baseRecord.failureReasons = failureReasons;
  baseRecord.detectedSyntaxError = /(?:^|\r?\n)(?:SyntaxError|IndentationError|TabError):/.test(`${stdoutText}\n${stderrText}`);

  if (cancelledReason) {
    const budget = cancelledReason.code === 'TOTAL_BUDGET_EXCEEDED';
    baseRecord.verdict = budget ? 'timeout' : 'cancelled';
    baseRecord.error = safeError(cancelledReason.code || (budget ? 'TOTAL_BUDGET_EXCEEDED' : 'CANCELLED'), cancelledReason.message || '已取消', 'infrastructure', false);
  } else if (timedOut) {
    baseRecord.verdict = 'timeout';
    baseRecord.error = safeError('CHECK_TIMEOUT', `检查超时（${run.timeoutMs}ms），已终止进程树`, 'infrastructure', true);
  } else if (outputLimit) {
    baseRecord.verdict = 'error';
    baseRecord.error = safeError('OUTPUT_LIMIT', `输出超过上限 ${maxOutput} 字节，已截断并终止进程树`, 'limit', false);
  } else if (spawnError) {
    baseRecord.verdict = 'error';
    const detail = spawnError.code ? `${spawnError.code}: ${spawnError.message}` : spawnError.message;
    baseRecord.error = safeError('SPAWN_ERROR', `启动子进程失败：${detail}`, 'infrastructure', true);
  } else if (closeSignal && exitCode === null) {
    baseRecord.verdict = 'error';
    baseRecord.error = safeError('PROCESS_SIGNALED', `子进程被信号 ${closeSignal} 终止`, 'infrastructure', false);
  } else if (reportProblem) {
    baseRecord.verdict = 'error';
    baseRecord.error = reportProblem;
  } else {
    baseRecord.verdict = exitMatched && allAssertionsOk ? 'pass' : 'fail';
  }
  return baseRecord;
}

function reportExpectation(report) {
  if (!report) return null;
  return {
    format: report.format,
    assertions: report.assertions.map(({ path: jsonPath, op, value }) => ({ path: jsonPath, op, value })),
  };
}

function runExpectation(run) {
  return {
    exit: run.expectExit,
    assertions: run.assertions,
    report: reportExpectation(run.report),
    timeoutMs: run.timeoutMs,
    cwd: run.cwd,
  };
}

function buildExpectation(check) {
  if (check.kind === 'command' || check.kind === 'regression') {
    return {
      type: check.kind,
      exit: check.expectExit,
      assertions: check.assertions,
      report: reportExpectation(check.report),
      retries: check.retries,
    };
  }
  if (check.kind === 'mutation') {
    return {
      type: 'mutation',
      target: check.target,
      edits: check.edits.map((edit, index) => ({ index: index + 1, find: edit.find, replace: edit.replace, occurrences: edit.occurrences })),
      greenBefore: runExpectation(check.green),
      red: runExpectation(check.red),
      greenAfter: runExpectation(check.green),
    };
  }
  const red = {
    against: check.red.against,
    overlay: check.red.overlay,
    ...runExpectation(check.red),
  };
  if (check.red.against === 'mutation') {
    red.target = check.red.target;
    red.edits = check.red.edits.map((edit, index) => ({ index: index + 1, find: edit.find, replace: edit.replace, occurrences: edit.occurrences }));
  }
  return { type: 'fail_to_pass', red, green: runExpectation(check.green) };
}

function finalizeCheck(check, fields) {
  const attempts = fields.attempts || [];
  const last = attempts.at(-1) || null;
  const flattenedAssertions = fields.assertions || attempts.flatMap(attempt =>
    attempt.assertions.map(assertion => ({ ...assertion, phase: attempt.phase, attempt: attempt.attempt })));
  return {
    id: check.id,
    name: check.name,
    kind: check.kind,
    verdict: fields.verdict,
    exitCode: fields.exitCode !== undefined ? fields.exitCode : (last ? last.exitCode : null),
    signal: fields.signal !== undefined ? fields.signal : (last ? last.signal : null),
    timedOut: fields.timedOut !== undefined ? fields.timedOut : attempts.some(attempt => attempt.timedOut),
    durationMs: fields.durationMs ?? 0,
    attempts,
    assertions: flattenedAssertions,
    hashes: fields.hashes || {},
    expectation: buildExpectation(check),
    error: fields.error ?? null,
  };
}

function preRunError(check, code, message, durationMs = 0, hashes = {}) {
  return finalizeCheck(check, {
    verdict: 'error',
    attempts: [],
    hashes,
    durationMs,
    error: safeError(code, message, 'control', false),
  });
}

function preferInfra(current, next) {
  if (!next) return current;
  if (!current) return next;
  const rank = { error: 1, timeout: 2, cancelled: 3 };
  return (rank[next.verdict] || 0) > (rank[current.verdict] || 0) ? next : current;
}

async function runCommandCheck(check, ctx) {
  const started = Date.now();
  const attempts = [];
  let last = null;
  for (let attemptNo = 1; attemptNo <= check.retries + 1; attemptNo += 1) {
    const sandbox = path.join(ctx.scratchRoot, check.id, `run-${pad2(attemptNo)}`);
    let created = false;
    try {
      if (!ctx.runSignal.aborted) {
        prepareSandbox(ctx.candidateRoot, sandbox, ctx);
        created = true;
      }
      last = await executeAttempt({
        phase: 'run', attemptNo, sandboxRoot: created ? sandbox : ctx.scratchRoot,
        run: check, evidenceDir: ctx.evidenceDir, scratchRoot: ctx.scratchRoot,
        safeId: check.id, bounds: ctx.spec.bounds, runSignal: ctx.runSignal,
      });
      attempts.push(last);
    } finally {
      if (created) cleanupTempTree(sandbox);
    }
    if (!last) break;
    if (last.verdict === 'pass' || last.verdict === 'fail' || last.verdict === 'cancelled') break;
    if (!last.error || !last.error.retryable) break;
    if (ctx.runSignal.aborted || attemptNo > check.retries) break;
  }
  const outcome = last || errorAttemptRecord(check, safeError('CHECK_NOT_RUN', '检查未产生运行记录', 'control', false));
  return finalizeCheck(check, {
    verdict: outcome.verdict,
    attempts,
    durationMs: Date.now() - started,
    hashes: {},
    error: outcome.error || null,
  });
}

async function runPhase(ctx, check, phase, attemptNo, sourceRoot, run, setup) {
  const sandbox = path.join(ctx.scratchRoot, check.id, `${phase}-${pad2(attemptNo)}`);
  let created = false;
  try {
    if (!ctx.runSignal.aborted) {
      prepareSandbox(sourceRoot, sandbox, ctx);
      created = true;
      if (setup) await setup(sandbox);
    }
    return await executeAttempt({
      phase, attemptNo, sandboxRoot: created ? sandbox : ctx.scratchRoot,
      run, evidenceDir: ctx.evidenceDir, scratchRoot: ctx.scratchRoot,
      safeId: check.id, bounds: ctx.spec.bounds, runSignal: ctx.runSignal,
    });
  } finally {
    if (created) cleanupTempTree(sandbox);
  }
}

async function runMutationCheck(check, ctx) {
  const started = Date.now();
  const attempts = [];
  const hashes = { targetBefore: null, targetMutated: null, targetRestored: null, originalAfter: null };
  let originalBytes;
  try {
    originalBytes = readCandidateFile(ctx.candidateRoot, check.target);
  } catch (error) {
    return preRunError(check, error.code || 'TARGET_MISSING', error.message, Date.now() - started, hashes);
  }
  const beforeSha = sha256(originalBytes);
  hashes.targetBefore = beforeSha;
  const originalText = originalBytes.toString('utf8');
  if (!Buffer.from(originalText, 'utf8').equals(originalBytes)) {
    return preRunError(check, 'TARGET_NOT_UTF8', `变异目标不是合法 UTF-8 文本：${check.target}`, Date.now() - started, hashes);
  }
  const edited = applyEditsText(originalText, check.edits);
  if (!edited.ok) return preRunError(check, edited.error.code, edited.error.message, Date.now() - started, hashes);
  const mutatedBytes = Buffer.from(edited.text, 'utf8');
  const mutatedSha = sha256(mutatedBytes);
  hashes.targetMutated = mutatedSha;
  if (mutatedSha === beforeSha) {
    return preRunError(check, 'MUTATION_NO_CHANGE', 'edits 全部应用后文件字节未变化，拒绝把未变异当红方证明', Date.now() - started, hashes);
  }

  let infra = null;
  const failureMessages = [];
  let greenBeforePassed = false;
  let redPassed = false;
  let greenAfterPassed = false;
  let redSyntaxSuspect = false;

  const greenBefore = await runPhase(ctx, check, 'green-before', 1, ctx.candidateRoot, check.green);
  attempts.push(greenBefore);
  if (greenBefore.verdict === 'pass') greenBeforePassed = true;
  else if (greenBefore.verdict === 'fail') failureMessages.push(`green-before：${greenBefore.failureReasons.join('；') || '原始绿跑未通过'}`);
  else infra = preferInfra(infra, { verdict: greenBefore.verdict, error: greenBefore.error, phase: 'green-before' });

  if (greenBeforePassed) {
    const red = await runPhase(ctx, check, 'red-mutated', 1, ctx.candidateRoot, check.red, sandbox => {
      const targetAbs = resolveInsideLexical(sandbox, check.target);
      const current = fs.readFileSync(targetAbs).toString('utf8');
      const local = applyEditsText(current, check.edits);
      if (!local.ok) throw new AcceptanceV2Error(local.error.message, { code: local.error.code });
      const bytes = Buffer.from(local.text, 'utf8');
      if (sha256(bytes) !== mutatedSha) throw new V2SecurityError('副本内变异后哈希与内存预计算不一致', 'MUTATION_HASH_MISMATCH');
      fs.writeFileSync(targetAbs, bytes);
    });
    attempts.push(red);
    if (red.verdict === 'pass') {
      redPassed = true;
      if (check.red.assertions.length === 0 && red.detectedSyntaxError) redSyntaxSuspect = true;
    } else if (red.verdict === 'fail') {
      failureMessages.push(`red-mutated：${red.failureReasons.join('；') || '注入缺陷后红灯未命中预期'}`);
    } else infra = preferInfra(infra, { verdict: red.verdict, error: red.error, phase: 'red-mutated' });
  }

  if (greenBeforePassed && !ctx.runSignal.aborted) {
    const greenAfter = await runPhase(ctx, check, 'green-after', 1, ctx.candidateRoot, check.green, sandbox => {
      const targetAbs = resolveInsideLexical(sandbox, check.target);
      const bytes = fs.readFileSync(targetAbs);
      hashes.targetRestored = sha256(bytes);
      if (hashes.targetRestored !== beforeSha) {
        throw new V2SecurityError('重建干净副本后的目标哈希与变异前不一致', 'RESTORE_HASH_MISMATCH');
      }
    });
    attempts.push(greenAfter);
    if (greenAfter.verdict === 'pass') {
      if (hashes.targetRestored === beforeSha) greenAfterPassed = true;
      else infra = preferInfra(infra, { verdict: 'error', error: safeError('RESTORE_HASH_MISMATCH', '恢复副本哈希不一致', 'integrity', false), phase: 'green-after' });
    } else if (greenAfter.verdict === 'fail') {
      failureMessages.push(`green-after：${greenAfter.failureReasons.join('；') || '恢复后未复绿'}`);
    } else infra = preferInfra(infra, { verdict: greenAfter.verdict, error: greenAfter.error, phase: 'green-after' });
  }

  try {
    hashes.originalAfter = sha256(readCandidateFile(ctx.candidateRoot, check.target));
  } catch (error) {
    infra = preferInfra(infra, { verdict: 'error', error: safeError('ORIGINAL_TARGET_MISSING_AFTER', `运行后原目标不可读：${error.message}`, 'integrity', false), phase: 'original-after' });
  }
  if (hashes.originalAfter !== beforeSha) {
    infra = preferInfra(infra, { verdict: 'error', error: safeError('ORIGINAL_TARGET_CHANGED', '候选原目标哈希在运行期间发生变化', 'integrity', false), phase: 'original-after' });
  }
  if (redSyntaxSuspect) {
    infra = preferInfra(infra, { verdict: 'error', error: safeError('RED_SUSPECT_SYNTAX', '红跑仅以语法错误退出且没有预期断言，不能当作真红灯', 'control', false), phase: 'red-mutated' });
  }

  let verdict;
  let error = null;
  if (infra) {
    verdict = infra.verdict;
    error = infra.error || safeError('INFRA_ERROR', '基础设施错误', 'infrastructure', false);
    if (failureMessages.length > 0) error = { ...error, message: `${error.message}；同时控制阶段失败：${failureMessages.join('；')}` };
  } else if (!greenBeforePassed || !redPassed || !greenAfterPassed) {
    verdict = 'fail';
    error = safeError('MUTATION_CONTROL_FAILED', failureMessages.join('；') || '变异控制流未全部满足', 'control', false);
  } else {
    verdict = 'pass';
  }
  return finalizeCheck(check, {
    verdict, attempts, hashes, durationMs: Date.now() - started, error,
  });
}

async function applyCandidateOverlay(sandbox, ctx, overlays) {
  for (const item of overlays) {
    const bytes = readCandidateFile(ctx.candidateRoot, item.path);
    if (sha256(bytes) !== item.sha256) {
      throw new V2SecurityError(`overlay 源文件在运行期间变化：${item.path}`, 'OVERLAY_CHANGED');
    }
    writeSandboxFile(sandbox, item.path, bytes);
  }
}

async function runFailToPassCheck(check, ctx) {
  const started = Date.now();
  const attempts = [];
  const red = check.red;
  const hashes = { overlay: [] };
  const overlays = [];
  for (const item of red.overlay) {
    try {
      const bytes = readCandidateFile(ctx.candidateRoot, item);
      const entry = { path: item, source: 'candidate', sha256: sha256(bytes) };
      overlays.push(entry);
      hashes.overlay.push(entry);
    } catch (error) {
      return preRunError(check, 'OVERLAY_MISSING', `overlay 源文件不可用：${item}（${error.message}）`, Date.now() - started, hashes);
    }
  }
  if (red.against === 'baseline' && !ctx.baselineReady) {
    return preRunError(check, 'MISSING_BASELINE', 'against=baseline 需要有效封存基线，但基线缺失或不可信', Date.now() - started, hashes);
  }

  let beforeSha = null;
  let mutatedSha = null;
  let mutatedBytes = null;
  let redTarget = null;
  if (red.against === 'mutation') {
    redTarget = red.target;
    let originalBytes;
    try {
      originalBytes = readCandidateFile(ctx.candidateRoot, redTarget);
    } catch (error) {
      return preRunError(check, error.code || 'TARGET_MISSING', error.message, Date.now() - started, hashes);
    }
    beforeSha = sha256(originalBytes);
    hashes.targetBefore = beforeSha;
    const originalText = originalBytes.toString('utf8');
    if (!Buffer.from(originalText, 'utf8').equals(originalBytes)) {
      return preRunError(check, 'TARGET_NOT_UTF8', `坏变异目标不是合法 UTF-8：${redTarget}`, Date.now() - started, hashes);
    }
    const edited = applyEditsText(originalText, red.edits);
    if (!edited.ok) return preRunError(check, edited.error.code, edited.error.message, Date.now() - started, hashes);
    mutatedBytes = Buffer.from(edited.text, 'utf8');
    mutatedSha = sha256(mutatedBytes);
    hashes.targetMutated = mutatedSha;
    if (mutatedSha === beforeSha) return preRunError(check, 'MUTATION_NO_CHANGE', '坏变异 edits 应用后字节未变化', Date.now() - started, hashes);
  }

  let infra = null;
  const failureMessages = [];
  let redPassed = false;
  let greenPassed = false;
  let redSyntaxSuspect = false;
  const redSource = red.against === 'baseline' ? ctx.baselineTreeRoot : ctx.candidateRoot;
  const redAttempt = await runPhase(ctx, check, red.against === 'baseline' ? 'red-baseline' : 'red-mutated', 1, redSource, red, sandbox => {
    return (async () => {
      await applyCandidateOverlay(sandbox, ctx, overlays);
      if (red.against === 'mutation') {
        const targetAbs = resolveInsideLexical(sandbox, redTarget);
        const current = fs.readFileSync(targetAbs).toString('utf8');
        const local = applyEditsText(current, red.edits);
        if (!local.ok) throw new AcceptanceV2Error(local.error.message, { code: local.error.code });
        const bytes = Buffer.from(local.text, 'utf8');
        if (sha256(bytes) !== mutatedSha) throw new V2SecurityError('坏变异副本哈希与预计算不一致', 'MUTATION_HASH_MISMATCH');
        fs.writeFileSync(targetAbs, bytes);
      }
    })();
  });
  attempts.push(redAttempt);
  if (redAttempt.verdict === 'pass') {
    redPassed = true;
    if (red.assertions.length === 0 && redAttempt.detectedSyntaxError) redSyntaxSuspect = true;
  } else if (redAttempt.verdict === 'fail') {
    failureMessages.push(`${redAttempt.phase}：${redAttempt.failureReasons.join('；') || '红方未命中预期失败'}`);
  } else infra = preferInfra(infra, { verdict: redAttempt.verdict, error: redAttempt.error, phase: redAttempt.phase });

  if (!ctx.runSignal.aborted) {
    const greenAttempt = await runPhase(ctx, check, 'green', 1, ctx.candidateRoot, check.green, sandbox => {
      return (async () => {
        await applyCandidateOverlay(sandbox, ctx, overlays);
        if (red.against === 'mutation') {
          const targetAbs = resolveInsideLexical(sandbox, redTarget);
          const bytes = fs.readFileSync(targetAbs);
          hashes.targetRestored = sha256(bytes);
          if (hashes.targetRestored !== beforeSha) throw new V2SecurityError('失败转通过绿方副本哈希与原始候选不一致', 'RESTORE_HASH_MISMATCH');
        }
      })();
    });
    attempts.push(greenAttempt);
    if (greenAttempt.verdict === 'pass') {
      if (red.against === 'baseline' || hashes.targetRestored === beforeSha) greenPassed = true;
      else infra = preferInfra(infra, { verdict: 'error', error: safeError('RESTORE_HASH_MISMATCH', '绿方复跑前哈希未恢复', 'integrity', false), phase: 'green' });
    } else if (greenAttempt.verdict === 'fail') {
      failureMessages.push(`green：${greenAttempt.failureReasons.join('；') || '候补绿方未通过'}`);
    } else infra = preferInfra(infra, { verdict: greenAttempt.verdict, error: greenAttempt.error, phase: 'green' });
  }
  if (red.against === 'mutation') {
    try {
      hashes.originalAfter = sha256(readCandidateFile(ctx.candidateRoot, redTarget));
    } catch (error) {
      infra = preferInfra(infra, { verdict: 'error', error: safeError('ORIGINAL_TARGET_MISSING_AFTER', `运行后候选目标不可读：${error.message}`, 'integrity', false), phase: 'original-after' });
    }
    if (hashes.originalAfter !== beforeSha) {
      infra = preferInfra(infra, { verdict: 'error', error: safeError('ORIGINAL_TARGET_CHANGED', '候补候选原目标哈希在运行期间变化', 'integrity', false), phase: 'original-after' });
    }
  }
  if (redSyntaxSuspect) {
    infra = preferInfra(infra, { verdict: 'error', error: safeError('RED_SUSPECT_SYNTAX', '红方仅报语法错误且未声明预期断言，不能当作真红灯', 'control', false), phase: redAttempt.phase });
  }
  let verdict;
  let error = null;
  if (infra) {
    verdict = infra.verdict;
    error = infra.error || safeError('INFRA_ERROR', '基础设施错误', 'infrastructure', false);
    if (failureMessages.length > 0) error = { ...error, message: `${error.message}；同时控制阶段失败：${failureMessages.join('；')}` };
  } else if (!redPassed || !greenPassed) {
    verdict = 'fail';
    error = safeError('FAIL_TO_PASS_CONTROL_FAILED', failureMessages.join('；') || '失败转通过控制流未满足', 'control', false);
  } else {
    verdict = 'pass';
  }
  return finalizeCheck(check, { verdict, attempts, hashes, durationMs: Date.now() - started, error });
}

async function runCheckSafely(check, ctx) {
  try {
    if (!ctx.baselineReady) return preRunError(check, 'BASELINE_UNTRUSTED', '封存基线缺失或被改动，拒绝在不可信基线上自动判绿');
    if (check.kind === 'command' || check.kind === 'regression') return await runCommandCheck(check, ctx);
    if (check.kind === 'mutation') return await runMutationCheck(check, ctx);
    return await runFailToPassCheck(check, ctx);
  } catch (error) {
    return preRunError(check, error.code || 'CHECK_INTERNAL_ERROR', error.message || String(error));
  }
}

function computeDeliverables(baselineFiles, candidateFiles, patterns) {
  const regexes = patterns.map(globToRegExp);
  if (regexes.length === 0) return { added: [], modified: [], deleted: [], total: 0 };
  const baseMap = new Map(baselineFiles.map(entry => [entry.path, entry]));
  const candMap = new Map(candidateFiles.map(entry => [entry.path, entry]));
  const paths = [...new Set([...baseMap.keys(), ...candMap.keys()])].filter(item => matchesAny(item, regexes)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const added = [];
  const modified = [];
  const deleted = [];
  for (const item of paths) {
    const base = baseMap.get(item);
    const cand = candMap.get(item);
    if (!base && cand) added.push({ path: item, sha256: cand.sha256 });
    else if (base && !cand) deleted.push({ path: item, sha256: base.sha256 });
    else if (base.sha256 !== cand.sha256) modified.push({ path: item, baselineSha256: base.sha256, sha256: cand.sha256 });
  }
  return { added, modified, deleted, total: added.length + modified.length + deleted.length };
}

function computeProtection(spec, baselineFiles, candidateFiles) {
  const regexes = spec.integrity.protect.map(globToRegExp);
  const baseMap = new Map(baselineFiles.map(entry => [entry.path, entry]));
  const candMap = new Map(candidateFiles.map(entry => [entry.path, entry]));
  const paths = [...new Set([...baseMap.keys(), ...candMap.keys()])].filter(item => matchesAny(item, regexes)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return paths.map(item => {
    const expected = baseMap.get(item)?.sha256 ?? null;
    const actual = candMap.get(item)?.sha256 ?? null;
    return { path: item, expectedSha256: expected, actualSha256: actual, ok: expected === actual };
  });
}

function sumCheckVerdicts(checks) {
  const counts = { pass: 0, fail: 0, error: 0, timeout: 0, cancelled: 0 };
  for (const check of checks) counts[check.verdict] += 1;
  return counts;
}

/**
 * 纯内核运行入口：校验封存上下文 → 只读快照候选 → 在所有检查的隔离副本中执行 → 写证据与清单。
 * 不写账本、不发通知、不改候选根，也不返回总控最终裁决。
 */
export async function runV2(rawSpec, rawSealedEnv) {
  if (!isPlainObject(rawSealedEnv)) throw new V2ValidationError('sealedEnv：必须是 sealV2 返回的上下文对象');
  const inputSpec = rawSpec == null ? rawSealedEnv.spec : rawSpec;
  const normalizedInput = validateV2Spec(inputSpec);
  const sealedSpec = validateV2Spec(rawSealedEnv.spec);
  const inputSha = normalizedSpecSha256(normalizedInput);
  const sealedSpecSha = normalizedSpecSha256(sealedSpec);
  if (inputSha !== sealedSpecSha) throw new AcceptanceV2Error('传入 spec 与封存上下文中的 spec 不一致', { code: 'SEALED_SPEC_MISMATCH' });
  if (typeof rawSealedEnv.specSha256 !== 'string' || rawSealedEnv.specSha256 !== inputSha) {
    throw new AcceptanceV2Error('sealedEnv.specSha256 与规范化 spec 哈希不一致', { code: 'SEALED_SPEC_SHA_MISMATCH' });
  }
  const sealed = normalizeSealedEnv(rawSealedEnv);
  const spec = normalizedInput;
  const specSha256 = inputSha;
  sealed.spec = spec;
  sealed.specSha256 = specSha256;
  const runId = computeRunId({ stageId: sealed.stageId, windowId: sealed.windowId, turnSeq: sealed.turnSeq, specSha256 });
  let candidateStat;
  try {
    candidateStat = fs.statSync(sealed.candidateRoot);
  } catch (error) {
    throw new V2ValidationError(`sealedEnv.candidateRoot：候选目录不可读（${error.code || error.message}）`);
  }
  if (!candidateStat.isDirectory()) throw new V2ValidationError('sealedEnv.candidateRoot：候选路径不是目录');
  if (!fs.existsSync(sealed.storeDir) || !fs.statSync(sealed.storeDir).isDirectory()) {
    throw new V2ValidationError('sealedEnv.storeDir：store 目录不存在（先调用 sealV2）');
  }
  if (isInside(fs.realpathSync(sealed.candidateRoot), fs.realpathSync(sealed.storeDir))) {
    throw new V2SecurityError('store 不能位于候选目录内', 'STORE_INSIDE_ROOT');
  }
  if (isInside(fs.realpathSync(sealed.storeDir), fs.realpathSync(sealed.candidateRoot))) {
    throw new V2SecurityError('候选目录不能位于 store 内', 'ROOT_INSIDE_STORE');
  }

  const candidateSnapshot = snapshotTree(sealed.candidateRoot, { excludePatterns: spec.integrity.exclude });
  const candidateManifest = candidateSnapshot.manifest;
  const candidateShaStart = candidateSnapshot.manifestSha256;
  const runDir = path.join(sealed.storeDir, 'runs', runId);
  const evidenceDir = path.join(runDir, `${ATTEMPT_DIR_PREFIX}${sealed.attempt}`);
  if (fs.existsSync(evidenceDir)) {
    throw new AcceptanceV2Error(`同 runId+attempt 的证据目录已存在，拒绝覆盖：${evidenceDir}`, { code: 'ATTEMPT_EXISTS' });
  }
  fs.mkdirSync(evidenceDir, { recursive: true });
  const specBytes = Buffer.from(canonicalJson(spec), 'utf8');
  fs.writeFileSync(path.join(evidenceDir, 'spec.json'), specBytes);
  if (sha256(specBytes) !== specSha256) throw new AcceptanceV2Error('spec.json 哈希不一致', { code: 'SPEC_HASH_MISMATCH' });

  const startedAt = sealed.now.toISOString();
  const startedMs = Date.now();
  const baselineCheck = verifySealedStore(sealed.storeDir, sealed.baselineManifestSha256, spec.integrity.exclude);
  const baselineReady = baselineCheck.ok;
  let trusted = [];
  if (baselineReady) {
    try {
      const targets = expandIntegrityTargets(spec, baselineCheck.manifest);
      trusted = targets.trusted;
    } catch (error) {
      return finishRunFatalBeforeChecks({ sealed, spec, runId, evidenceDir, startedAt, startedMs, error });
    }
  }
  const baselineFiles = baselineReady ? baselineCheck.manifest.files : [];
  const protect = computeProtection(spec, baselineFiles, candidateManifest.files);
  const candidateMap = new Map(candidateManifest.files.map(entry => [entry.path, entry]));
  const trustedReport = trusted.map(item => ({
    path: item.path,
    expectedSha256: item.sha256,
    candidateSha256: candidateMap.get(item.path)?.sha256 ?? null,
    overridden: candidateMap.get(item.path)?.sha256 !== item.sha256,
  }));
  const deliverables = baselineReady
    ? computeDeliverables(baselineFiles, candidateManifest.files, spec.integrity.deliverables)
    : { added: [], modified: [], deleted: [], total: 0 };
  const findings = [];
  if (!baselineReady) {
    findings.push({
      code: baselineCheck.error.code,
      severity: 'needs_human',
      message: `封存基线缺失或被改动，无法信任上游输入：${baselineCheck.error.message}`,
    });
  }
  for (const item of protect) {
    if (!item.ok) {
      findings.push({
        code: item.expectedSha256 === null ? 'PROTECT_ADDED' : item.actualSha256 === null ? 'PROTECT_DELETED' : 'PROTECT_MODIFIED',
        severity: 'deterministic',
        path: item.path,
        message: `受保护文件发生变化：${item.path}（期望 ${item.expectedSha256 ?? '不存在'}，实测 ${item.actualSha256 ?? '不存在'}）`,
      });
    }
  }

  const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-acceptance-v2-'));
  const controller = new AbortController();
  let budgetFired = false;
  const budgetTimer = setTimeout(() => {
    budgetFired = true;
    controller.abort({
      code: 'TOTAL_BUDGET_EXCEEDED',
      message: `整次运行预算 ${spec.bounds.totalTimeoutMs}ms 已耗尽`,
    });
  }, spec.bounds.totalTimeoutMs);
  const externalSignal = sealed.signal;
  const onExternalAbort = () => {
    if (!controller.signal.aborted) controller.abort({ code: 'CANCELLED', message: '调用方通过 AbortSignal 取消' });
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const ctx = {
    spec,
    candidateRoot: sealed.candidateRoot,
    baselineReady,
    baselineTreeRoot: baselineCheck.treeRoot,
    trusted,
    evidenceDir,
    scratchRoot,
    runSignal: controller.signal,
  };
  let checkResults;
  try {
    checkResults = new Array(spec.checks.length);
    let nextIndex = 0;
    const lane = async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= spec.checks.length) return;
        checkResults[index] = await runCheckSafely(spec.checks[index], ctx);
      }
    };
    const lanes = Math.min(spec.bounds.maxConcurrency, spec.checks.length);
    await Promise.all(Array.from({ length: lanes }, () => lane()));
  } finally {
    clearTimeout(budgetTimer);
    if (externalSignal) {
      try { externalSignal.removeEventListener('abort', onExternalAbort); } catch { /* ignore */ }
    }
    cleanupTempTree(scratchRoot);
  }

  let candidateAfterSha = null;
  try {
    const after = snapshotTree(sealed.candidateRoot, { excludePatterns: spec.integrity.exclude });
    candidateAfterSha = after.manifestSha256;
    if (candidateAfterSha !== candidateShaStart) {
      findings.push({
        code: 'CANDIDATE_CHANGED_DURING_RUN',
        severity: 'needs_human',
        message: '候选工作区在运行期间发生变化；本次结果只对应开始时的候选快照，不自动判绿或判红',
      });
    }
  } catch (error) {
    findings.push({
      code: error.code || 'CANDIDATE_UNREADABLE_AFTER',
      severity: 'needs_human',
      message: `运行后无法重算候选清单：${error.message}`,
    });
  }

  return finalizeRun({
    sealed, spec, runId, evidenceDir, startedAt, startedMs, checkResults,
    specSha256, baselineCheck, baselineReady, candidateShaStart, candidateAfterSha,
    trustedReport, protect, deliverables, findings, budgetFired,
  });
}

function finalizeRunFatalBeforeChecks() {
  // expandIntegrityTargets 在封存时已校验；运行期若基线清单结构异常，verifySealedStore 已拦截。
  // 此分支属于不可预期内部错误，抛出比伪造一份全绿更有用。
  throw new AcceptanceV2Error('封存基线清单无法展开 trustedPaths，拒绝继续运行', { code: 'BASELINE_TARGETS_INVALID' });
}

function finalizeRun(input) {
  const {
    sealed, spec, runId, evidenceDir, startedAt, startedMs, checkResults,
    specSha256, baselineCheck, baselineReady, candidateShaStart, candidateAfterSha,
    trustedReport, protect, deliverables, findings, budgetFired,
  } = input;
  const counts = sumCheckVerdicts(checkResults);
  const unresolved = [];
  for (const item of spec.manualChecks) {
    unresolved.push({
      code: 'MANUAL_CHECK',
      checkId: item.id,
      message: `人工项：${item.name}——${item.criterion}`,
    });
  }
  for (const check of checkResults) {
    if (check.verdict === 'error' || check.verdict === 'timeout' || check.verdict === 'cancelled') {
      unresolved.push({
        code: check.error?.code || check.verdict.toUpperCase(),
        checkId: check.id,
        message: `检查 ${check.id} 未形成可信机器结论：${check.error?.message || check.verdict}`,
      });
    }
  }
  for (const finding of findings) {
    if (finding.severity === 'needs_human') {
      unresolved.push({
        code: finding.code,
        checkId: null,
        message: finding.message,
      });
    }
  }
  if (budgetFired && !unresolved.some(item => item.code === 'TOTAL_BUDGET_EXCEEDED')) {
    unresolved.push({
      code: 'TOTAL_BUDGET_EXCEEDED',
      checkId: null,
      message: `整次运行预算 ${spec.bounds.totalTimeoutMs}ms 已耗尽`,
    });
  }
  const uncertain = spec.manualChecks.length > 0
    || counts.error + counts.timeout + counts.cancelled > 0
    || findings.some(item => item.severity === 'needs_human')
    || budgetFired;
  const deterministicFailure = counts.fail > 0 || findings.some(item => item.severity === 'deterministic');
  let wouldVerdict;
  if (uncertain) wouldVerdict = 'needs_human';
  else if (deterministicFailure) wouldVerdict = 'reject';
  else if (counts.pass === spec.checks.length && baselineReady) wouldVerdict = 'pass';
  else wouldVerdict = 'needs_human';

  const protectOk = protect.every(item => item.ok);
  const candidateStable = candidateAfterSha === candidateShaStart;
  const integrity = {
    ok: baselineReady && protectOk && candidateStable && findings.length === 0,
    baseline: {
      ok: baselineReady,
      expectedManifestSha256: sealed.baselineManifestSha256,
      verifiedManifestSha256: baselineReady ? baselineCheck.manifestSha256 ?? sealed.baselineManifestSha256 : null,
      treeRoot: baselineReady ? baselineCheck.treeRoot : null,
      error: baselineReady ? null : baselineCheck.error,
    },
    trusted: trustedReport,
    protect,
    protectOk,
    candidateStable,
    candidateAfterManifestSha256: candidateAfterSha,
    deliverables,
    findings,
  };
  const endedAtDate = new Date();
  const result = {
    schema: RESULT_SCHEMA,
    kernelVersion: KERNEL_VERSION,
    mode: sealed.mode,
    runId,
    stageId: sealed.stageId,
    windowId: sealed.windowId,
    turnSeq: sealed.turnSeq,
    attempt: sealed.attempt,
    specSha256,
    baselineManifestSha256: sealed.baselineManifestSha256,
    candidateManifestSha256: candidateShaStart,
    startedAt,
    endedAt: endedAtDate.toISOString(),
    durationMs: Date.now() - startedMs,
    bounds: spec.bounds,
    summary: {
      total: checkResults.length,
      ...counts,
    },
    checks: checkResults,
    manualChecks: spec.manualChecks,
    unresolved,
    integrity,
    wouldVerdict,
  };
  const resultPath = path.join(evidenceDir, 'result.json');
  fs.writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  const files = listFilesRecursively(evidenceDir)
    .filter(item => item.path !== 'manifest.json')
    .map(item => {
      const bytes = fs.readFileSync(item.abs);
      return { path: item.path, sha256: sha256(bytes), size: bytes.length, role: artifactRole(item.path) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = {
    schema: EVIDENCE_MANIFEST_SCHEMA,
    algorithm: 'sha256',
    runId,
    attempt: sealed.attempt,
    files,
  };
  const manifestPath = path.join(evidenceDir, 'manifest.json');
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(manifestPath, manifestBytes);
  const manifestSha256 = sha256(manifestBytes);
  return {
    result,
    runId,
    attempt: sealed.attempt,
    attemptDir: evidenceDir,
    resultPath,
    manifestPath,
    manifestSha256,
  };
}
