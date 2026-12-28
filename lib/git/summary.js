/**
 * G-3 唯一只读摘要适配层：消费 G-1 设置与 G-2 Git记录，供候选交接包与看板复用。
 * 不写文件、不写 Git 对象/索引/配置；关闭、缺失、损坏、无仓库或 Git 不可用时静默不可用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGitSettings, defaultSettingsFile } from './guard.js';
import { readRecord } from './record.js';
import { guardedRunner, spawnGit, checkGit, git } from './runner.js';
import { isInside, realpathOf } from './paths.js';

export const RECENT_LIMIT = 3;
const COMMIT_RE = /^[0-9a-f]{7,64}$/iu;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unavailable(code) {
  return { ok: false, available: false, code, reason: code };
}

function commitOf(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  return COMMIT_RE.test(text) ? text : null;
}

function timeOf(value) {
  const parsed = Date.parse(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function readSummary(options = {}) {
  const projectRoot = typeof options?.projectRoot === 'string' ? options.projectRoot.trim() : '';
  let recordFile = typeof options?.recordFile === 'string' ? options.recordFile.trim() : '';
  if (recordFile === '' && projectRoot !== '') recordFile = path.join(projectRoot, '账本', 'Git记录.json');
  if (recordFile === '') return unavailable('record_path_missing');
  const settingsFile = typeof options?.settingsFile === 'string' && options.settingsFile.trim() !== ''
    ? options.settingsFile.trim()
    : defaultSettingsFile();

  const settings = readGitSettings({ settingsFile });
  if (!settings.ok) return unavailable(settings.code || 'git_disabled');
  const read = readRecord(recordFile);
  if (!read.ok) return unavailable(read.code || 'record_corrupt');
  if (!read.exists || !isPlainObject(read.record)) return unavailable('record_missing');
  const record = read.record;
  if (typeof record.repoRoot !== 'string' || record.repoRoot.trim() === '' || !path.isAbsolute(record.repoRoot.trim())) {
    return unavailable('record_invalid');
  }
  if (typeof record.branch !== 'string' || record.branch.trim() === '') return unavailable('record_invalid');
  if (record.baseline !== undefined && record.baseline !== null && !isPlainObject(record.baseline)) {
    return unavailable('record_invalid');
  }

  let repoRoot = path.resolve(record.repoRoot.trim());
  let repoStat;
  try { repoStat = fs.statSync(repoRoot); } catch { return unavailable('repo_missing'); }
  if (!repoStat.isDirectory()) return unavailable('repo_missing');
  const realRepo = realpathOf(repoRoot);
  if (realRepo === null) return unavailable('repo_missing');
  if (projectRoot !== '') {
    const realProject = realpathOf(path.resolve(projectRoot));
    if (realProject === null || !isInside(realRepo, realProject)) return unavailable('repo_outside_project');
  }
  if (!fs.existsSync(path.join(realRepo, '.git'))) return unavailable('repo_missing');
  repoRoot = realRepo;

  const accepted = [];
  const pendingBaseline = [];
  for (const [stageId, entry] of Object.entries(record.stages)) {
    if (!isPlainObject(entry)) return unavailable('record_invalid');
    const baselineCommit = entry.baselineCommit === undefined || entry.baselineCommit === null || entry.baselineCommit === ''
      ? null
      : commitOf(entry.baselineCommit);
    const acceptedCommit = entry.acceptedCommit === undefined || entry.acceptedCommit === null || entry.acceptedCommit === ''
      ? null
      : commitOf(entry.acceptedCommit);
    if (entry.baselineCommit !== undefined && entry.baselineCommit !== null && entry.baselineCommit !== '' && baselineCommit === null) {
      return unavailable('record_invalid');
    }
    if (entry.acceptedCommit !== undefined && entry.acceptedCommit !== null && entry.acceptedCommit !== '' && acceptedCommit === null) {
      return unavailable('record_invalid');
    }
    if (entry.status === 'committed') {
      const acceptedAt = typeof entry.acceptedAt === 'string' ? entry.acceptedAt.trim() : '';
      if (acceptedCommit === null || acceptedAt === '' || !Number.isFinite(Date.parse(acceptedAt))) {
        return unavailable('record_invalid');
      }
      accepted.push({
        stageId,
        commit: acceptedCommit,
        short: acceptedCommit.slice(0, 7),
        acceptedAt,
      });
    } else if (entry.status === 'baseline') {
      if (baselineCommit !== null && acceptedCommit === null) {
        pendingBaseline.push({
          stageId,
          baselineCommit,
          short: baselineCommit.slice(0, 7),
          begunAt: typeof entry.begunAt === 'string' ? entry.begunAt.trim() : '',
        });
      }
    } else if (entry.status !== 'rolledBack') {
      return unavailable('record_invalid');
    }
  }
  accepted.sort((a, b) => (timeOf(b.acceptedAt) - timeOf(a.acceptedAt))
    || b.acceptedAt.localeCompare(a.acceptedAt)
    || a.stageId.localeCompare(b.stageId));
  pendingBaseline.sort((a, b) => b.begunAt.localeCompare(a.begunAt) || a.stageId.localeCompare(b.stageId));

  let run;
  try {
    const rawRunner = typeof options?.runGit === 'function'
      ? options.runGit
      : typeof options?.gitRunner === 'function'
        ? options.gitRunner
        : spawnGit({ gitBin: options?.gitBin });
    run = guardedRunner(rawRunner, { gitBin: options?.gitBin });
  } catch {
    return unavailable('git_unavailable');
  }
  const availability = checkGit(run);
  if (!availability.ok) return unavailable(availability.code || 'git_unavailable');

  const readOnlyEnv = { GIT_OPTIONAL_LOCKS: '0' };
  let head = null;
  let headSource = null;
  try {
    const headResult = git(run, repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'], { env: readOnlyEnv });
    if (headResult.error) return unavailable('git_unavailable');
    if (headResult.status === 0) {
      const found = commitOf(String(headResult.stdout ?? '').split(/\r?\n/u)[0]);
      if (found !== null) {
        head = found;
        headSource = 'git';
      }
    }
  } catch {
    return unavailable('git_unavailable');
  }
  if (head === null && isPlainObject(record.baseline)) {
    const fallback = commitOf(record.baseline.commit);
    if (fallback !== null) {
      head = fallback;
      headSource = 'record-baseline';
    }
  }

  let dirty = null;
  try {
    const status = git(run, repoRoot, ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal'], { env: readOnlyEnv });
    if (!status.error && status.status === 0) dirty = String(status.stdout ?? '').trim() !== '';
  } catch {
    dirty = null;
  }

  const acceptedByStage = {};
  for (const item of accepted) {
    acceptedByStage[item.stageId] = { commit: item.commit, short: item.short, acceptedAt: item.acceptedAt };
  }
  return {
    ok: true,
    available: true,
    repoRoot,
    repoName: path.basename(repoRoot) || repoRoot,
    branch: record.branch.trim(),
    head,
    headShort: head === null ? null : head.slice(0, 7),
    headSource,
    recent: accepted.slice(0, RECENT_LIMIT).map(item => ({ ...item })),
    acceptedByStage,
    pendingBaseline,
    dirty,
  };
}

/**
 * 安全读取只读摘要；任何异常都折成不可用，调用方无需 try/catch。
 * 输入：projectRoot / settingsFile / recordFile / runGit / gitRunner / gitBin。
 */
export function readGitSummary(options = {}) {
  try {
    return readSummary(options);
  } catch {
    return unavailable('summary_failed');
  }
}

function parseCli(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (value === undefined) continue;
    if (flag === '--root') { options.projectRoot = value; index += 1; }
    else if (flag === '--settings') { options.settingsFile = value; index += 1; }
    else if (flag === '--record') { options.recordFile = value; index += 1; }
  }
  return options;
}

export function runSummaryCli(argv = process.argv.slice(2)) {
  return JSON.stringify(readGitSummary(parseCli(Array.isArray(argv) ? argv : [])));
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
const selfPath = fileURLToPath(import.meta.url);
const isMain = invoked !== '' && (process.platform === 'win32'
  ? invoked.toLowerCase() === selfPath.toLowerCase()
  : invoked === selfPath);
if (isMain) process.stdout.write(`${runSummaryCli()}\n`);
