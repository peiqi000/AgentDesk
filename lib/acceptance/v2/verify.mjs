import fs from 'node:fs';
import path from 'node:path';
import { ResultVerificationError, V2ValidationError } from './errors.mjs';
import { computeRunId, EVIDENCE_MANIFEST_SCHEMA, RESULT_SCHEMA } from './runner.mjs';
import {
  canonicalJson,
  isPlainObject,
  normalizeRelativePath,
  SHA256_RE,
  sha256,
  toPosix,
} from './util.mjs';
import { normalizedSpecSha256, validateV2Spec } from './validate.mjs';

const VERDICTS = new Set(['pass', 'fail', 'timeout', 'cancelled', 'error']);
const WOULD_VERDICTS = new Set(['pass', 'reject', 'needs_human']);

function fail(message, details = null) {
  throw new ResultVerificationError(message, details);
}

function expectedRole(relPath) {
  if (relPath === 'spec.json') return 'spec';
  if (relPath === 'result.json') return 'result';
  if (relPath.endsWith('.stdout.txt')) return 'stdout';
  if (relPath.endsWith('.stderr.txt')) return 'stderr';
  if (relPath.endsWith('.report.json')) return 'report';
  return 'evidence';
}

function enumerateFiles(rootAbs, prefix = '') {
  const out = [];
  const names = fs.readdirSync(path.join(rootAbs, prefix)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const name of names) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const abs = path.join(rootAbs, ...rel.split('/'));
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) fail(`证据目录含符号链接，拒绝跟随：${rel}`);
    if (stat.isDirectory()) out.push(...enumerateFiles(rootAbs, rel));
    else if (stat.isFile()) out.push({ path: rel, abs, size: stat.size });
    else fail(`证据目录含非普通文件：${rel}`);
  }
  return out;
}

function exactKeys(obj, allowed, label) {
  if (!isPlainObject(obj)) fail(`${label} 必须是对象`);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(`${label} 含未知字段 ${key}`);
  }
}

/**
 * 校验一次运行尝试的证据目录：清单自洽、逐文件哈希、结果 schema/verdict/runId。
 * 可选 expectedManifestSha256 作为外部锚点（journal/通知里保存的 manifest 哈希）。
 */
export function verifyV2Result(runDir, options = {}) {
  if (typeof runDir !== 'string' || runDir.trim() === '') fail('runDir 必须是非空目录路径');
  if (!isPlainObject(options)) fail('options 必须是对象');
  const root = path.resolve(runDir);
  let rootStat;
  try {
    rootStat = fs.lstatSync(root);
  } catch (error) {
    fail(`证据目录不可读：${root}（${error.code || error.message}）`);
  }
  if (!rootStat.isDirectory()) fail(`证据路径不是目录：${root}`);
  const manifestPath = path.join(root, 'manifest.json');
  let manifestStat;
  try {
    manifestStat = fs.lstatSync(manifestPath);
  } catch (error) {
    fail(`证据清单缺失：manifest.json（${error.code || error.message}）`);
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) fail('manifest.json 必须是普通文件，不能是符号链接');
  const manifestBytes = fs.readFileSync(manifestPath);
  const manifestHash = sha256(manifestBytes);
  if (options.expectedManifestSha256 !== undefined) {
    if (typeof options.expectedManifestSha256 !== 'string' || !SHA256_RE.test(options.expectedManifestSha256)) {
      fail('expectedManifestSha256 必须是 64 位小写 SHA256');
    }
    if (manifestHash !== options.expectedManifestSha256) {
      fail(`证据清单哈希与外部锚点不符：期望 ${options.expectedManifestSha256}，实测 ${manifestHash}`);
    }
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    fail(`manifest.json 不是合法 JSON：${error.message}`);
  }
  exactKeys(manifest, new Set(['schema', 'algorithm', 'runId', 'attempt', 'files']), 'manifest');
  if (manifest.schema !== EVIDENCE_MANIFEST_SCHEMA) fail(`manifest.schema 不匹配：${JSON.stringify(manifest.schema)}`);
  if (manifest.algorithm !== 'sha256') fail(`manifest.algorithm 只支持 sha256：${JSON.stringify(manifest.algorithm)}`);
  if (typeof manifest.runId !== 'string' || !/^run-[a-f0-9]{32}$/.test(manifest.runId)) fail('manifest.runId 格式不合法');
  if (typeof manifest.attempt !== 'number' || !Number.isInteger(manifest.attempt) || manifest.attempt < 1) fail('manifest.attempt 必须是正整数');
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) fail('manifest.files 必须是非空数组');

  const declared = new Map();
  let previous = null;
  manifest.files.forEach((entry, index) => {
    exactKeys(entry, new Set(['path', 'sha256', 'size', 'role']), `manifest.files[${index}]`);
    let normalized;
    try {
      normalized = normalizeRelativePath(entry.path, `manifest.files[${index}].path`, { pattern: false });
    } catch (error) {
      fail(`manifest.files[${index}].path 不合法：${error.message}`);
    }
    if (normalized !== entry.path) fail(`manifest.files[${index}].path 不是规范 POSIX 相对路径：${entry.path}`);
    if (entry.path === 'manifest.json') fail('manifest.files 不应包含 manifest.json 自身');
    if (previous !== null && previous >= entry.path) fail('manifest.files 未按路径严格排序或含重复项');
    previous = entry.path;
    if (typeof entry.sha256 !== 'string' || !SHA256_RE.test(entry.sha256)) fail(`manifest.files[${index}].sha256 格式不合法`);
    if (typeof entry.size !== 'number' || !Number.isInteger(entry.size) || entry.size < 0) fail(`manifest.files[${index}].size 不合法`);
    if (entry.role !== expectedRole(entry.path)) fail(`manifest.files[${index}].role 与路径不符：${JSON.stringify(entry.role)}`);
    if (declared.has(entry.path)) fail(`manifest.files 路径重复：${entry.path}`);
    declared.set(entry.path, entry);
  });

  const actual = enumerateFiles(root).filter(item => item.path !== 'manifest.json');
  const actualMap = new Map(actual.map(item => [item.path, item]));
  const missing = [...declared.keys()].filter(item => !actualMap.has(item));
  const extra = [...actualMap.keys()].filter(item => !declared.has(item));
  if (missing.length > 0) fail(`证据文件缺失：${missing.join('、')}`, { missing });
  if (extra.length > 0) fail(`证据目录存在清单外的多余文件：${extra.join('、')}`, { extra });
  for (const entry of declared.values()) {
    const disk = actualMap.get(entry.path);
    if (disk.size !== entry.size) fail(`证据大小不符：${entry.path} 期望 ${entry.size}，实测 ${disk.size}`);
    const digest = sha256(fs.readFileSync(disk.abs));
    if (digest !== entry.sha256) fail(`证据 SHA256 不符：${entry.path} 期望 ${entry.sha256}，实测 ${digest}`);
  }
  if (!declared.has('result.json')) fail('证据清单缺少 result.json');
  if (!declared.has('spec.json')) fail('证据清单缺少 spec.json');

  let result;
  try {
    result = JSON.parse(fs.readFileSync(path.join(root, 'result.json'), 'utf8'));
  } catch (error) {
    fail(`result.json 不是合法 JSON：${error.message}`);
  }
  if (!isPlainObject(result)) fail('result.json 顶层必须是对象');
  if (result.schema !== RESULT_SCHEMA) fail(`result.schema 不匹配：${JSON.stringify(result.schema)}`);
  if (result.runId !== manifest.runId) fail(`result.runId 与清单不一致：${result.runId} ≠ ${manifest.runId}`);
  if (result.attempt !== manifest.attempt) fail(`result.attempt 与清单不一致：${result.attempt} ≠ ${manifest.attempt}`);
  if (typeof result.stageId !== 'string' || typeof result.windowId !== 'string'
    || typeof result.turnSeq !== 'number' || typeof result.specSha256 !== 'string') {
    fail('result 缺少身份或哈希字段');
  }
  if (!WOULD_VERDICTS.has(result.wouldVerdict)) fail(`result.wouldVerdict 是未知枚举：${JSON.stringify(result.wouldVerdict)}`);
  if (!Array.isArray(result.checks)) fail('result.checks 必须是数组');
  if (!Array.isArray(result.manualChecks)) fail('result.manualChecks 必须是数组');
  if (!Array.isArray(result.unresolved)) fail('result.unresolved 必须是数组');
  if (!isPlainObject(result.integrity)) fail('result.integrity 必须是对象');
  if (!SHA256_RE.test(result.baselineManifestSha256 || '')) fail('result.baselineManifestSha256 格式不合法');
  if (!SHA256_RE.test(result.candidateManifestSha256 || '')) fail('result.candidateManifestSha256 格式不合法');

  const specBytes = fs.readFileSync(path.join(root, 'spec.json'));
  if (sha256(specBytes) !== result.specSha256) fail(`spec.json 字节哈希与 result.specSha256 不符`);
  let rawSpec;
  try {
    rawSpec = JSON.parse(specBytes.toString('utf8'));
  } catch (error) {
    fail(`spec.json 不是合法 JSON：${error.message}`);
  }
  let spec;
  try {
    spec = validateV2Spec(rawSpec);
  } catch (error) {
    fail(`spec.json 不能通过 v2 校验：${error.message}`);
  }
  if (normalizedSpecSha256(spec) !== result.specSha256) fail('spec 规范化哈希与 result.specSha256 不符');
  if (canonicalJson(spec) !== specBytes.toString('utf8')) fail('spec.json 不是规范化字节');
  let expectedRunId;
  try {
    expectedRunId = computeRunId({
      stageId: result.stageId,
      windowId: result.windowId,
      turnSeq: result.turnSeq,
      specSha256: result.specSha256,
    });
  } catch (error) {
    fail(`result 运行身份字段不合法：${error.message}`);
  }
  if (expectedRunId !== result.runId) fail(`result.runId 与 stageId/windowId/turnSeq/specSha 重算不一致：期望 ${expectedRunId}`);
  if (result.checks.length !== spec.checks.length) fail(`检查数量不符：结果 ${result.checks.length}，清单 ${spec.checks.length}`);
  const counts = { pass: 0, fail: 0, error: 0, timeout: 0, cancelled: 0 };
  result.checks.forEach((check, index) => {
    if (!isPlainObject(check)) fail(`result.checks[${index}] 必须是对象`);
    if (check.id !== spec.checks[index].id || check.kind !== spec.checks[index].kind) {
      fail(`result.checks[${index}] 与 spec 检查顺序/id/kind 不一致`);
    }
    if (typeof check.verdict !== 'string' || !VERDICTS.has(check.verdict)) {
      fail(`检查 ${String(check.id)} 出现未知 verdict：${JSON.stringify(check.verdict)}`);
    }
    counts[check.verdict] += 1;
    if (!Array.isArray(check.attempts)) fail(`检查 ${check.id} 缺少 attempts 数组`);
    if (!Array.isArray(check.assertions)) fail(`检查 ${check.id} 缺少 assertions 数组`);
    if (!isPlainObject(check.hashes)) fail(`检查 ${check.id} 缺少 hashes 对象`);
    for (const [attemptIndex, attempt] of check.attempts.entries()) {
      for (const stream of ['stdout', 'stderr']) {
        const artifact = attempt[stream];
        if (!isPlainObject(artifact) || typeof artifact.path !== 'string' || typeof artifact.sha256 !== 'string') {
          fail(`检查 ${check.id} 第 ${attemptIndex + 1} 次尝试缺少 ${stream} 证据哈希`);
        }
        const listed = declared.get(artifact.path);
        if (!listed) fail(`结果引用的 ${stream} 证据不在清单中：${artifact.path}`);
        if (listed.sha256 !== artifact.sha256) fail(`结果引用的 ${stream} 证据哈希与清单不符：${artifact.path}`);
      }
      if (attempt.report) {
        if (!isPlainObject(attempt.report) || typeof attempt.report.path !== 'string') fail(`检查 ${check.id} 的报告证据结构不合法`);
        const listed = declared.get(attempt.report.path);
        if (!listed) fail(`结果引用的报告证据不在清单中：${attempt.report.path}`);
        if (listed.sha256 !== attempt.report.sha256) fail(`结果引用的报告证据哈希与清单不符：${attempt.report.path}`);
      }
    }
  });
  if (isPlainObject(result.summary)) {
    for (const key of Object.keys(counts)) {
      if (result.summary[key] !== counts[key]) fail(`result.summary.${key} 与 checks 重算不符`);
    }
  }
  if (result.wouldVerdict === 'pass') {
    if (result.manualChecks.length > 0) fail('result.wouldVerdict=pass 但存在 manualChecks，不一致');
    if (result.unresolved.length > 0) fail('result.wouldVerdict=pass 但 unresolved 非空，不一致');
    if (counts.pass !== result.checks.length) fail('result.wouldVerdict=pass 但并非所有检查 pass');
    if (result.integrity.ok !== true) fail('result.wouldVerdict=pass 但 integrity.ok 不为 true');
  }
  return {
    ok: true,
    runId: result.runId,
    attempt: result.attempt,
    manifestSha256: manifestHash,
    checkedFiles: declared.size,
    result,
    runDir: root,
  };
}
