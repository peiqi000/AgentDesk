/**
 * P182 Git G-2 核心：状态、环节基线、验收点提交、路径限定回退、首次基线。
 * 所有写操作只用受控 Git 子命令与系统临时索引；记录只写账本同级的 Git记录.json。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { qualifyGitSettings, gitStatusProbe } from '../switch/git-settings.js';
import {
  checkGit, guardedRunner, git, gitOk, firstLine, shortGitError, identityArgs, spawnGit,
} from './runner.js';
import { readRecord, writeRecordAtomic, cloneRecord, RECORD_VERSION } from './record.js';
import { resolveGoalForProject } from './goal.js';
import {
  normalizeRequestedFiles, managedRepoRelPaths, isoLocal, sha256File, toPosix,
  pendingDeleteTarget, isInside, realpathOf, resolveRealLoose, forbiddenInRepoPath,
} from './paths.js';

export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const ALLOWED_BEGIN_STATES = Object.freeze(new Set(['已发', '进行中', '待验收']));
export const EXCLUDED_TEXT = '不纳管：账本、员工资料（含证据、回执、待删除/备份）、总控、归档、.git、Git记录.json 及任何受保护/未列入受管目录的内容。';

function fail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function runnerOf(options = {}) {
  return guardedRunner(options.run ?? options.runGit ?? spawnGit({ gitBin: options.gitBin }), { gitBin: options.gitBin });
}

function settingsProblem(caller) {
  const settings = caller?.settings;
  if (settings?.gitEnabled !== true) return fail('git_disabled', 'Git 管理未启用（gitEnabled 不是 true）。拒绝且未运行任何 Git 命令。');
  if (settings.gitMode !== undefined && settings.gitMode !== 'acceptance') {
    return fail('unsupported_mode', `第一版只支持验收点提交模式 acceptance，收到 gitMode=${JSON.stringify(settings.gitMode)}。拒绝且未运行任何 Git 命令。`);
  }
  if (!Array.isArray(settings.gitManagedPaths) || settings.gitManagedPaths.length === 0
    || settings.gitManagedPaths.some(item => typeof item !== 'string')) {
    return fail('settings_invalid', 'gitManagedPaths 必须是非空字符串数组。拒绝且未运行任何 Git 命令。');
  }
  return null;
}

function isHookFailure(result) {
  const text = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`.toLowerCase();
  return /(?:\.git[\\/]hooks|hook declined|\bhook\b|pre-commit|commit-msg|prepare-commit-msg|post-commit)/u.test(text);
}

function repoError(qualified) {
  const problems = Array.isArray(qualified.problems) ? qualified.problems : [];
  const unavailable = problems.some(item => item.code === 'git-unavailable');
  const message = problems.map(item => String(item.message ?? '').trim()).filter(Boolean).join('；') || '仓库资格校验失败。';
  return fail(unavailable ? 'git_unavailable' : 'repo_invalid', `${message}${/[。；]$/u.test(message) ? '' : '。'}`);
}

function qualify(caller, run) {
  return qualifyGitSettings({
    rawPaths: caller.settings.gitManagedPaths,
    projectRoot: caller.project.root,
    enabled: true,
    runGit: run,
  });
}

function sameKey(a, b) {
  const left = path.resolve(String(a));
  const right = path.resolve(String(b));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function sameList(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => item === b[index]);
}

function repoContext(caller, run, { requireRecord = true } = {}) {
  const q = qualify(caller, run);
  if (!q.ok) return { ok: false, ...repoError(q) };
  const read = readRecord(caller.recordFile);
  if (!read.ok) return read;
  if (q.needsInit) {
    if (requireRecord) return fail('repo_not_initialized', '还没有可用的 Git 仓库。请先在设置面板「Git 管理」中按二次确认流程创建仓库并记录首次基线。');
    return { ok: true, qualified: q, recordRead: read, initialized: false };
  }
  if (!read.exists) {
    if (requireRecord) return fail('not_initialized', 'Git 仓库已存在，但还没有首次基线记录。请先在设置面板「Git 管理」中确认并记录首次基线。');
    return { ok: true, qualified: q, recordRead: read, initialized: false };
  }
  const record = read.record;
  if (!sameKey(record.repoRoot, q.repoRoot) || !sameList(record.managedPaths, q.paths)) {
    return fail('record_mismatch', `Git记录与当前仓库/受管目录不一致（记录仓库=${record.repoRoot}，当前仓库=${q.repoRoot}；记录目录=${record.managedPaths.join('、')}，当前目录=${q.paths.join('、')}）。请人工核对，不会擅自重写记录。`);
  }
  return { ok: true, qualified: q, recordRead: read, record, initialized: true };
}

function readHead(run, repoRoot) {
  const headResult = git(run, repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const hasHead = headResult.status === 0 && headResult.stdout.trim() !== '';
  return { hasHead, head: hasHead ? headResult.stdout.trim() : null };
}

function branchName(run, repoRoot) {
  const result = git(run, repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (result.status === 0 && result.stdout.trim() !== '') return result.stdout.trim();
  const fallback = git(run, repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return fallback.status === 0 && fallback.stdout.trim() !== '' ? fallback.stdout.trim() : 'HEAD';
}

function treeFiles(run, repoRoot, commit, pathspecs = []) {
  const args = ['ls-tree', '-r', '-z', '--name-only', commit];
  if (pathspecs.length > 0) args.push('--', ...pathspecs);
  const result = git(run, repoRoot, args);
  if (result.status !== 0) return [];
  return result.stdout.split('\0').map(item => toPosix(item)).filter(Boolean).sort();
}

function statusChanged(run, repoRoot, pathspecs) {
  const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'];
  if (pathspecs.length > 0) args.push('--', ...pathspecs);
  const result = git(run, repoRoot, args);
  if (result.status !== 0) return { ok: false, message: shortGitError(result), result };
  const changed = [];
  for (const token of result.stdout.split('\0')) {
    if (token.length < 4) continue;
    const xy = token.slice(0, 2);
    if (xy === '!!') continue;
    const rel = toPosix(token.slice(3));
    if (rel !== '' && !changed.includes(rel)) changed.push(rel);
  }
  return { ok: true, changed: changed.sort() };
}

function commitChangedFiles(run, repoRoot, commit) {
  const result = git(run, repoRoot, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', commit]);
  if (result.status !== 0) return null;
  return result.stdout.split('\0').map(item => toPosix(item)).filter(Boolean).sort();
}

function parseTrailers(message) {
  const out = {};
  for (const line of String(message ?? '').split(/\r?\n/u)) {
    const match = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/u.exec(line);
    if (match && !(match[1] in out)) out[match[1]] = match[2].trim();
  }
  return out;
}

function readCommitMessage(run, repoRoot, sha) {
  const result = git(run, repoRoot, ['show', '-s', '--format=%B', sha]);
  return result.status === 0 ? result.stdout : '';
}

function stageCommits(run, repoRoot, stageId) {
  const result = git(run, repoRoot, ['log', '--max-count=2000', '--format=%H%x00%B%x1e', 'HEAD']);
  if (result.status !== 0) return [];
  const matches = [];
  for (const chunk of result.stdout.split('\x1e')) {
    const text = chunk.replace(/^\r?\n/u, '');
    const at = text.indexOf('\0');
    if (at < 0) continue;
    const sha = text.slice(0, at).trim();
    const message = text.slice(at + 1);
    const trailers = parseTrailers(message);
    if (trailers['Stage-Id'] !== stageId) continue;
    matches.push({
      sha,
      message,
      summary: firstLine(message),
      goalId: trailers['Goal-Id'] ?? '',
      stageId: trailers['Stage-Id'] ?? '',
      receiptSha256: trailers['Receipt-SHA256'] ?? '',
      acceptedAt: trailers['Accepted-At'] ?? '',
    });
  }
  return matches;
}

function isAncestor(run, repoRoot, ancestor, descendant) {
  return git(run, repoRoot, ['merge-base', '--is-ancestor', ancestor, descendant]).status === 0;
}

function createTempIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-git-index-'));
  return { dir, file: path.join(dir, 'index'), env: { GIT_INDEX_FILE: path.join(dir, 'index') } };
}

function cleanupTempIndex(temp) {
  try {
    if (temp?.dir && fs.existsSync(temp.dir)) fs.rmSync(temp.dir, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不掩盖主结果；它不在项目里。
  }
}

function prepareTempIndex({ run, repoRoot, temp, baseCommit, pathspecs }) {
  const treeArgs = baseCommit ? ['read-tree', baseCommit] : ['read-tree', '--empty'];
  const tree = git(run, repoRoot, treeArgs, { env: temp.env });
  if (tree.status !== 0) return fail('temp_index_failed', `初始化临时索引失败：${shortGitError(tree)}。未改暂存区、未提交。`);
  const addArgs = ['add', '-A'];
  if (pathspecs.length > 0) addArgs.push('--', ...pathspecs);
  const added = git(run, repoRoot, addArgs, { env: temp.env });
  if (added.status !== 0) return fail('temp_index_failed', `在临时索引中暂存受控路径失败：${shortGitError(added)}。真实暂存区未动、未提交。`);
  const diff = git(run, repoRoot, ['diff', '--cached', '--name-only', '-z', '--no-renames', baseCommit ?? EMPTY_TREE, '--', ...(pathspecs.length > 0 ? pathspecs : ['.'])], { env: temp.env });
  if (diff.status !== 0) return fail('temp_index_failed', `读取临时索引改动清单失败：${shortGitError(diff)}。未提交。`);
  return { ok: true, changed: diff.stdout.split('\0').map(item => toPosix(item)).filter(Boolean).sort() };
}

function commitTemp({ run, repoRoot, temp, message, allowEmpty = false }) {
  const args = [...identityArgs(), 'commit', '-m', message];
  if (allowEmpty) args.push('--allow-empty');
  const result = git(run, repoRoot, args, { env: temp.env });
  if (result.error) return fail('git_unavailable', `Git 不可用：${result.error.message ?? String(result.error)}；未提交。`);
  if (result.status !== 0) {
    const detail = shortGitError(result);
    if (isHookFailure(result)) return fail('hook_failed', `仓库原有 hook 拒绝提交：${detail}。没有生成提交，也未写成功记录。`);
    return fail('commit_failed', `提交失败：${detail}。没有写成功记录。`);
  }
  const shaResult = git(run, repoRoot, ['rev-parse', 'HEAD']);
  if (shaResult.status !== 0) return fail('commit_failed', `提交后读不回 HEAD：${shortGitError(shaResult)}。`);
  return { ok: true, sha: shaResult.stdout.trim() };
}

function syncIndex(run, repoRoot, pathspecs) {
  const result = git(run, repoRoot, ['add', '-A', '--', ...(pathspecs.length > 0 ? pathspecs : ['.'])]);
  return result.status === 0 ? { ok: true } : { ok: false, message: shortGitError(result) };
}

function recordWriteFailure(error, extra = {}) {
  return fail(error?.code === 'record_write_failed' ? error.code : 'record_write_failed', errorText(error), extra);
}

function summarizeStage(stageId, entry) {
  return {
    stageId,
    status: entry.status,
    goalId: entry.goalId,
    baselineCommit: entry.baselineCommit,
    acceptedCommit: entry.acceptedCommit ?? null,
    files: Array.isArray(entry.files) ? entry.files : [],
    begunAt: entry.begunAt,
    acceptedAt: entry.acceptedAt ?? null,
    rollback: entry.rollback ?? null,
  };
}

/** git_status：开启且身份通过后的只读状态；不创建仓库/记录，不改 index。 */
export function gitStatus(caller, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  const run = runnerOf(options);
  const availability = checkGit(run);
  if (!availability.ok) return fail(availability.code, availability.message);
  const q = qualify(caller, run);
  if (!q.ok) return repoError(q);
  const read = readRecord(caller.recordFile);
  if (!read.ok) return read;
  const probe = gitStatusProbe({ projectRoot: caller.project.root, settings: caller.settings, runGit: run });
  if (q.needsInit) {
    return {
      ok: true, enabled: true, initialized: false, state: 'no-repo', text: probe.text,
      hint: '仓库尚未创建。在设置面板「Git 管理」点“创建仓库并记录基线…”，阅读清单并再次确认后才会执行初始化。',
      repo: null, managedPaths: q.paths, baseline: null, stages: [],
    };
  }
  if (!read.exists) {
    return {
      ok: true, enabled: true, initialized: false, state: 'needs-baseline', text: probe.text,
      worktreeText: probe.worktreeText, repo: probe.repo, managedPaths: q.paths, baseline: null, stages: [],
      hint: probe.repo?.hasCommit
        ? '仓库已存在但尚无首次基线记录。请在设置面板「Git 管理」确认记录首次基线；受管路径有改动时须明确选择一并记入。'
        : '仓库还没有提交。请在设置面板「Git 管理」确认创建首次基线提交。',
    };
  }
  const record = read.record;
  if (!sameKey(record.repoRoot, q.repoRoot) || !sameList(record.managedPaths, q.paths)) {
    return fail('record_mismatch', `Git记录与当前仓库/受管目录不一致（记录仓库=${record.repoRoot}，当前仓库=${q.repoRoot}）。请人工核对，不会覆盖。`);
  }
  return {
    ok: true, enabled: true, initialized: true, state: probe.state, text: probe.text,
    worktreeText: probe.worktreeText, dirty: probe.dirty === true, repo: probe.repo,
    managedPaths: record.managedPaths, baseline: record.baseline,
    stages: Object.entries(record.stages).map(([id, entry]) => summarizeStage(id, entry)),
  };
}

/** git_begin：记首个基线；重复调用不改首个基线。 */
export function gitBegin(caller, args = {}, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  const run = runnerOf(options);
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const stageId = typeof args.stageId === 'string' ? args.stageId.trim() : '';
  if (stageId === '') return fail('bad_request', 'stageId 必填。');
  // P302：schema 已删 goalId；旧直调只兼容省略 / unassigned，其它值（含真实目标 id）拒绝且零 Git、零写盘。
  if (args.goalId !== undefined && args.goalId !== null && args.goalId !== 'unassigned' && args.goalId !== '') {
    return fail('goal_not_supported', `git_begin 不再接受 goalId 入参（收到 ${JSON.stringify(args.goalId)}）；目标由服务端按账本目标树反查，请省略或只传 unassigned。拒绝且未写任何 Git 记录/提交。`);
  }
  const stage = caller.stages.find(item => item && item.id === stageId);
  if (!stage) return fail('stage_not_found', `账本里没有环节 ${stageId}。`);
  const state = typeof stage['状态'] === 'string' ? stage['状态'].trim() : '';
  if (!ALLOWED_BEGIN_STATES.has(state)) {
    return fail('stage_state_not_allowed', `环节 ${stageId} 的状态是「${state || '空'}」，只有 已发 / 进行中 / 待验收 可以记基线；未发、作废、pass 等状态拒绝。`);
  }
  // 先后顺序：身份/开关（guard）→ 环节存在/状态 → 目标解析；失败在任何 git 调用与写盘之前返回。
  const goal = resolveGoalForProject(caller.project, stage, stageId);
  if (!goal.ok) return goal;
  const ctx = repoContext(caller, run, { requireRecord: true });
  if (!ctx.ok) return ctx;
  const head = readHead(run, ctx.qualified.repoRoot);
  if (!head.hasHead) return fail('no_head', '仓库还没有任何提交，无法记环节基线。请先记录首次基线。');
  const record = ctx.record;
  const existing = record.stages[stageId];
  if (existing?.baselineCommit) {
    if (existing.goalId !== goal.goalId) {
      return fail('goal_mismatch', `环节 ${stageId} 已有基线的目标是「${existing.goalId ?? '（缺字段）'}」，按当前目标树应解析为 ${goal.goalId}；拒绝复用且未改写记录。`, { existingGoalId: existing.goalId ?? null, goalId: goal.goalId });
    }
    return { ok: true, idempotent: true, stageId, baselineCommit: existing.baselineCommit, allowedPaths: existing.allowedPaths, begunAt: existing.begunAt, goalId: existing.goalId, message: '该环节已有首个基线，重复调用未改写。' };
  }
  const at = isoLocal(clock());
  const stageDirRaw = typeof stage['目录'] === 'string' && stage['目录'].trim() !== ''
    ? stage['目录'].trim()
    : path.join('员工资料', `${stageId}_${String(stage['名称'] ?? '返工').trim() || '返工'}`);
  const next = cloneRecord(record);
  next.stages[stageId] = {
    goalId: goal.goalId,
    status: 'baseline',
    baselineCommit: head.head,
    allowedPaths: [...record.managedPaths],
    stageDir: toPosix(stageDirRaw).replace(/\/+$/u, ''),
    begunAt: at,
    receiptPath: null,
    receiptSha256: null,
    acceptedCommit: null,
    acceptedAt: null,
    files: [],
    rollback: null,
  };
  try {
    writeRecordAtomic(caller.recordFile, next, options);
  } catch (error) {
    return recordWriteFailure(error);
  }
  return {
    ok: true, idempotent: false, stageId, baselineCommit: head.head, allowedPaths: [...record.managedPaths],
    begunAt: at, goalId: goal.goalId, message: '已记录该环节的首个基线；未切分支、未写工作区。',
  };
}

function normalizeReceipt(receiptPath, projectRoot) {
  if (typeof receiptPath !== 'string' || receiptPath.trim() === '') return { ok: false, message: 'receiptPath 必填。' };
  const candidate = path.isAbsolute(receiptPath) ? path.resolve(receiptPath) : path.resolve(projectRoot, receiptPath);
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return { ok: false, message: `回执不是普通文件：${candidate}` };
    const real = realpathOf(candidate) ?? candidate;
    return { ok: true, path: real, sha256: sha256File(real) };
  } catch (error) {
    return { ok: false, message: `回执不可读：${candidate}（${error.message ?? String(error)}）` };
  }
}

function validateSummary(summary, fallback) {
  let text = typeof summary === 'string' && summary.trim() !== '' ? summary.trim() : fallback;
  text = text.replace(/[\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!/[\p{Script=Han}]/u.test(text)) return { ok: false, message: '提交第一行必须是中文摘要（至少含一个汉字）。' };
  if ([...text].length > 50) return { ok: false, message: `提交第一行中文摘要不得超过 50 字，当前 ${[...text].length} 字。` };
  return { ok: true, summary: text };
}

function compareSets(expected, actual) {
  const a = new Set(expected);
  const b = new Set(actual);
  return {
    missing: [...a].filter(item => !b.has(item)).sort(),
    extra: [...b].filter(item => !a.has(item)).sort(),
  };
}

function existingAccepted(caller, run, ctx, stageId, receipt, files, options, goalId) {
  const matches = stageCommits(run, ctx.qualified.repoRoot, stageId);
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    return fail('duplicate_stage_commits', `Git 历史里找到 ${matches.length} 个带 Stage-Id=${stageId} 的提交，无法安全判定唯一验收点。请人工核对。`, { commits: matches.map(item => item.sha) });
  }
  const found = matches[0];
  if (found.receiptSha256 !== receipt.sha256) {
    return fail('receipt_mismatch', `环节 ${stageId} 已有验收提交 ${found.sha}，其回执 SHA-256 与本次不同；拒绝重复提交。请新开返工环节或人工处理。`, { commit: found.sha });
  }
  const changed = commitChangedFiles(run, ctx.qualified.repoRoot, found.sha);
  if (changed === null) return fail('commit_unreadable', `无法读取已有验收提交 ${found.sha} 的改动清单。`);
  const diff = compareSets(files, changed);
  if (diff.missing.length > 0 || diff.extra.length > 0) {
    return fail('existing_commit_mismatch', `已有提交 ${found.sha} 的改动清单与传入 files 不一致。缺少：${diff.missing.join('、') || '无'}；多出：${diff.extra.join('、') || '无'}。`, { commit: found.sha });
  }
  // 恢复以已有提交的 trailer Goal-Id 为事实，与当前解析目标核对；不一致不改写已有提交、不补写记录。
  if (found.goalId !== goalId) {
    return fail('goal_mismatch', `环节 ${stageId} 的历史验收提交 ${found.sha} 记录的目标是「${found.goalId || '（缺 Goal-Id）'}」，按当前目标树应解析为 ${goalId}；拒绝补写记录，不改写已有提交。`, { commit: found.sha, trailerGoalId: found.goalId, goalId });
  }
  const record = cloneRecord(ctx.record);
  const previous = record.stages[stageId];
  record.stages[stageId] = {
    ...previous,
    status: 'committed',
    acceptedCommit: found.sha,
    acceptedAt: found.acceptedAt || isoLocal(new Date()),
    receiptPath: receipt.path,
    receiptSha256: found.receiptSha256,
    files,
    summary: found.summary,
    goalId: found.goalId,
    rollback: null,
  };
  try {
    writeRecordAtomic(caller.recordFile, record, options);
  } catch (error) {
    return recordWriteFailure(error, { commit: found.sha });
  }
  return {
    ok: true, idempotent: true, recovered: true, stageId, commit: found.sha,
    receiptSha256: found.receiptSha256, receiptPath: receipt.path, files, acceptedAt: found.acceptedAt, goalId: found.goalId,
    nextStep: `请由总控运行 记账.py set-state --id ${stageId} --to pass；Git 工具不改账本状态。`,
    message: '已在 Git 历史中找到该环节同回执的验收提交，补齐了 Git记录；没有重复提交。',
  };
}

/** git_accept：路径限定的验收点提交，支持同回执幂等与记录失败后的历史补录。 */
export function gitAccept(caller, args = {}, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  const run = runnerOf(options);
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const stageId = typeof args.stageId === 'string' ? args.stageId.trim() : '';
  if (stageId === '') return fail('bad_request', 'stageId 必填。');
  const stage = caller.stages.find(item => item && item.id === stageId);
  if (!stage) return fail('stage_not_found', `账本里没有环节 ${stageId}。`);
  const state = typeof stage['状态'] === 'string' ? stage['状态'].trim() : '';
  if (!ALLOWED_BEGIN_STATES.has(state)) {
    return fail('stage_state_not_allowed', `环节 ${stageId} 当前状态为「${state || '空'}」，不能做验收点提交（pass / 未发 / 作废 / reject 等均拒绝）。`);
  }
  // 先后顺序：身份/开关（guard）→ 环节存在/状态 → 目标解析；失败在任何 git 调用与写盘之前返回。
  const goal = resolveGoalForProject(caller.project, stage, stageId);
  if (!goal.ok) return goal;
  const ctx = repoContext(caller, run, { requireRecord: true });
  if (!ctx.ok) return ctx;
  const entry = ctx.record.stages[stageId];
  if (!entry?.baselineCommit) return fail('not_begun', `环节 ${stageId} 尚未记录基线。请先由总控调用 git_begin；回执到达后发现没记时也可补记当时 HEAD。`);
  if (entry.status === 'rolledBack') return fail('stage_rolled_back', `环节 ${stageId} 已回退，拒绝用旧回执再次验收；请新开返工环节。`);
  const receipt = normalizeReceipt(args.receiptPath, caller.project.root);
  if (!receipt.ok) return fail('receipt_unreadable', `${receipt.message}；未提交、未写记录。`);
  if (entry.acceptedCommit) {
    if (entry.receiptSha256 === receipt.sha256) {
      if (entry.goalId !== goal.goalId) {
        return fail('goal_mismatch', `环节 ${stageId} 已记录的验收目标是「${entry.goalId ?? '（缺字段）'}」，按当前目标树应解析为 ${goal.goalId}；拒绝复用且未改写记录。`, { existingGoalId: entry.goalId ?? null, goalId: goal.goalId, commit: entry.acceptedCommit });
      }
      return {
        ok: true, idempotent: true, stageId, commit: entry.acceptedCommit, receiptSha256: entry.receiptSha256,
        receiptPath: entry.receiptPath, files: entry.files, acceptedAt: entry.acceptedAt, goalId: entry.goalId,
        nextStep: `请由总控运行 记账.py set-state --id ${stageId} --to pass；Git 工具不改账本状态。`,
        message: '同环节同回执已验收，返回原提交，没有新增提交。',
      };
    }
    return fail('receipt_mismatch', `环节 ${stageId} 已用另一份回执验收（原 SHA-256=${entry.receiptSha256}，本次=${receipt.sha256}）；拒绝重复提交。请新开返工环节或人工处理。`, { commit: entry.acceptedCommit });
  }
  const normalized = normalizeRequestedFiles({
    rawFiles: args.files, projectRoot: caller.project.root, repoRoot: ctx.qualified.repoRoot, managedPaths: ctx.record.managedPaths,
  });
  if (!normalized.ok) return normalized;
  const recovered = existingAccepted(caller, run, ctx, stageId, receipt, normalized.files, options, goal.goalId);
  if (recovered !== null) return recovered;
  const summaryCheck = validateSummary(args.summary, `${stageId} ${String(stage['名称'] ?? '').trim()}`);
  if (!summaryCheck.ok) return fail('bad_summary', summaryCheck.message);
  const changed = statusChanged(run, ctx.qualified.repoRoot, normalized.managedRepoRelPaths);
  if (!changed.ok) return fail('status_failed', `读取工作区状态失败：${changed.message}；未提交。`);
  const diff = compareSets(normalized.files, changed.changed);
  if (diff.missing.length > 0 || diff.extra.length > 0) {
    return fail('files_mismatch', `files 与工作区受管路径内的真实改动不一致。清单有但工作区无改动：${diff.missing.join('、') || '无'}；工作区有改动但清单未列：${diff.extra.join('、') || '无'}。未提交、未写记录。`, { missing: diff.missing, extra: diff.extra });
  }
  // 同一文件若被更早已验收环节在本次基线之后提交，要求串行重做，不静默叠加。
  for (const [otherId, other] of Object.entries(ctx.record.stages)) {
    if (otherId === stageId || other?.status !== 'committed' || !other.acceptedCommit) continue;
    const overlap = normalized.files.filter(file => Array.isArray(other.files) && other.files.includes(file));
    if (overlap.length > 0 && isAncestor(run, ctx.qualified.repoRoot, entry.baselineCommit, other.acceptedCommit)) {
      return fail('path_overlap', `环节 ${stageId} 的清单与已验收环节 ${otherId}（提交 ${other.acceptedCommit}）相交：${overlap.join('、')}。请串行重做，不静默合并。未提交。`, { conflictStage: otherId, files: overlap });
    }
  }
  const at = isoLocal(clock());
  const message = `${summaryCheck.summary}\n\nGoal-Id: ${goal.goalId}\nStage-Id: ${stageId}\nReceipt-SHA256: ${receipt.sha256}\nAccepted-At: ${at}\n`;
  const temp = createTempIndex();
  let sha;
  try {
    const currentHead = readHead(run, ctx.qualified.repoRoot);
    if (!currentHead.hasHead) return fail('no_head', '当前 HEAD 不可读，无法建立验收提交。未提交。');
    const prepared = prepareTempIndex({
      // 以调用时的 HEAD 为父树：并行环节 B 验收时保留 A 已验收提交，只叠加 B 的 files。
      run, repoRoot: ctx.qualified.repoRoot, temp, baseCommit: currentHead.head, pathspecs: normalized.files,
    });
    if (!prepared.ok) return prepared;
    const diff2 = compareSets(normalized.files, prepared.changed);
    if (diff2.missing.length > 0 || diff2.extra.length > 0) {
      return fail('files_mismatch', `临时索引里的实际改动与 files 不一致。缺少：${diff2.missing.join('、') || '无'}；多出：${diff2.extra.join('、') || '无'}。未提交。`);
    }
    const committed = commitTemp({ run, repoRoot: ctx.qualified.repoRoot, temp, message });
    if (!committed.ok) return committed;
    sha = committed.sha;
  } finally {
    cleanupTempIndex(temp);
  }
  const sync = syncIndex(run, ctx.qualified.repoRoot, normalized.files);
  const next = cloneRecord(ctx.record);
  next.stages[stageId] = {
    ...entry,
    status: 'committed',
    acceptedCommit: sha,
    acceptedAt: at,
    receiptPath: receipt.path,
    receiptSha256: receipt.sha256,
    files: normalized.files,
    summary: summaryCheck.summary,
    goalId: goal.goalId,
    rollback: null,
  };
  try {
    writeRecordAtomic(caller.recordFile, next, options);
  } catch (error) {
    return recordWriteFailure(error, { commit: sha, files: normalized.files, acceptedAt: at });
  }
  return {
    ok: true, idempotent: false, recovered: false, stageId, commit: sha,
    receiptSha256: receipt.sha256, receiptPath: receipt.path, files: normalized.files, acceptedAt: at, goalId: goal.goalId,
    message: `已提交验收点 ${sha}；只含清单内 ${normalized.files.length} 个文件。${sync.ok ? '' : `（注意：真实暂存区的清单路径同步失败：${sync.message}；提交与记录已保存。）`}`,
    ...(sync.ok ? {} : { indexSyncWarning: sync.message }),
    nextStep: `请由总控运行 记账.py set-state --id ${stageId} --to pass；Git 工具不改账本状态。`,
  };
}

/** git_rollback：先全量冲突检查，再恢复跟踪文件 / 移走新建文件；不碰无关暂存与工作区。 */
export function gitRollback(caller, args = {}, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  const run = runnerOf(options);
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const stageId = typeof args.stageId === 'string' ? args.stageId.trim() : '';
  if (stageId === '') return fail('bad_request', 'stageId 必填。');
  if (!caller.stages.some(item => item && item.id === stageId)) return fail('stage_not_found', `账本里没有环节 ${stageId}。`);
  const ctx = repoContext(caller, run, { requireRecord: true });
  if (!ctx.ok) return ctx;
  const entry = ctx.record.stages[stageId];
  if (!entry?.baselineCommit) return fail('not_begun', `环节 ${stageId} 没有基线，无法回退。`);
  if (entry.status === 'rolledBack') {
    return { ok: true, idempotent: true, stageId, status: 'rolledBack', rollback: entry.rollback, message: '该环节已回退，重复调用未再改文件。' };
  }
  const repoRoot = ctx.record.repoRoot;
  const managed = managedRepoRelPaths({ projectRoot: caller.project.root, repoRoot, managedPaths: ctx.record.managedPaths });
  if (!managed.ok) return managed;
  let rawFiles;
  if (Array.isArray(entry.files) && entry.files.length > 0) {
    rawFiles = entry.files;
    if (Array.isArray(args.files) && args.files.length > 0) {
      const supplied = normalizeRequestedFiles({ rawFiles: args.files, projectRoot: caller.project.root, repoRoot, managedPaths: ctx.record.managedPaths });
      if (!supplied.ok) return supplied;
      const diff = compareSets(rawFiles, supplied.files);
      if (diff.missing.length > 0 || diff.extra.length > 0) {
        return fail('files_mismatch', `已验收环节 ${stageId} 只按 Git记录 的清单回退；传入 files 与记录不一致。缺少：${diff.missing.join('、') || '无'}；多出：${diff.extra.join('、') || '无'}。未改任何文件。`);
      }
    }
  } else {
    if (!Array.isArray(args.files) || args.files.length === 0) {
      return fail('no_file_list', `环节 ${stageId} 尚未验收且没有已记文件清单；必须显式传入从回执/改动清单核对出的 files，不能把当前所有改动都回退。未改任何文件。`);
    }
    rawFiles = args.files;
  }
  const normalized = normalizeRequestedFiles({ rawFiles, projectRoot: caller.project.root, repoRoot, managedPaths: ctx.record.managedPaths });
  if (!normalized.ok) return normalized;
  const files = normalized.files;
  const baselineFiles = new Set(treeFiles(run, repoRoot, entry.baselineCommit, managed.paths));
  const conflicts = [];
  const restored = [];
  const newFiles = [];
  const acceptedMode = entry.status === 'committed' && typeof entry.acceptedCommit === 'string' && entry.acceptedCommit !== '';
  for (const file of files) {
    const abs = path.join(repoRoot, ...file.split('/'));
    const latestResult = git(run, repoRoot, ['log', '-1', '--format=%H', 'HEAD', '--', file]);
    const latest = latestResult.status === 0 ? latestResult.stdout.trim() : '';
    if (acceptedMode) {
      if (latest !== entry.acceptedCommit) {
        conflicts.push({ path: file, reason: `验收提交 ${entry.acceptedCommit} 之后有较新提交改过该文件（最近改动提交=${latest || '无'}）` });
        continue;
      }
      const worktreeDiff = git(run, repoRoot, ['diff', '--quiet', entry.acceptedCommit, '--', file]);
      const untracked = git(run, repoRoot, ['ls-files', '--others', '--exclude-standard', '-z', '--', file]);
      if (worktreeDiff.status !== 0 || (untracked.status === 0 && untracked.stdout.trim() !== '')) {
        conflicts.push({ path: file, reason: '工作区内容已被用户改动（与已验收提交不一致）或出现未跟踪文件' });
        continue;
      }
    } else {
      if (latest !== '' && latest !== entry.baselineCommit) {
        conflicts.push({ path: file, reason: `基线 ${entry.baselineCommit} 之后有较新提交改过该文件（最近改动提交=${latest}）` });
        continue;
      }
      if (baselineFiles.has(file)) {
        const diff = git(run, repoRoot, ['diff', '--quiet', entry.baselineCommit, '--', file]);
        if (diff.status === 0) {
          conflicts.push({ path: file, reason: '相对基线没有可回退的改动（no_change）' });
          continue;
        }
        restored.push(file);
      } else {
        let exists = false;
        try { exists = fs.statSync(abs).isFile(); } catch { exists = false; }
        if (!exists) {
          conflicts.push({ path: file, reason: '相对基线没有可回退的新建文件（no_change）' });
          continue;
        }
        newFiles.push({ file, abs });
      }
    }
    if (acceptedMode) {
      if (baselineFiles.has(file)) restored.push(file);
      else newFiles.push({ file, abs });
    }
  }
  const moves = [];
  const targetNames = new Set();
  const realEmployeeRoot = resolveRealLoose(path.join(caller.project.root, '员工资料'));
  for (const item of newFiles) {
    const target = pendingDeleteTarget({ projectRoot: caller.project.root, stageDir: entry.stageDir, repoRel: item.file });
    if (!target.ok) {
      conflicts.push({ path: item.file, reason: target.message });
      continue;
    }
    const realTargetDir = resolveRealLoose(target.targetDir);
    if (realEmployeeRoot === null || realTargetDir === null || !isInside(realTargetDir, realEmployeeRoot)) {
      conflicts.push({ path: item.file, reason: '待删除落点经符号链接/联接点越出本工程 员工资料，拒绝移动' });
      continue;
    }
    if (targetNames.has(target.target.toLowerCase())) {
      conflicts.push({ path: item.file, reason: `多个新建文件同名，待删除目标冲突：${target.target}` });
      continue;
    }
    if (fs.existsSync(target.target)) {
      conflicts.push({ path: item.file, reason: `待删除位置已有同名文件，拒绝覆盖：${target.target}` });
      continue;
    }
    targetNames.add(target.target.toLowerCase());
    moves.push({ file: item.file, from: item.abs, ...target });
  }
  if (conflicts.length > 0) {
    return fail('rollback_conflict', `回退整体拒绝，未改任何文件。冲突：${conflicts.map(item => `${item.path}（${item.reason}）`).join('；')}`, { conflicts });
  }
  if (restored.length === 0 && moves.length === 0) return fail('nothing_to_rollback', '没有可回退的文件。未改任何文件。');
  if (restored.length > 0) {
    const result = git(run, repoRoot, ['restore', `--source=${entry.baselineCommit}`, '--worktree', '--', ...restored]);
    if (result.status !== 0) return fail('restore_failed', `路径限定恢复失败：${shortGitError(result)}。未移动新建文件；请检查后重试。`);
  }
  const moved = [];
  const movedFiles = [];
  for (const item of moves) {
    try {
      fs.mkdirSync(item.targetDir, { recursive: true });
      if (fs.existsSync(item.target)) throw Object.assign(new Error('目标同名文件已存在'), { code: 'target_exists' });
      try {
        fs.renameSync(item.from, item.target);
      } catch (error) {
        if (error?.code !== 'EXDEV') throw error;
        fs.copyFileSync(item.from, item.target, fs.constants.COPYFILE_EXCL);
        fs.unlinkSync(item.from);
      }
      moved.push({ from: item.file, to: item.target });
      movedFiles.push(item.file);
    } catch (error) {
      return fail('move_failed', `新建文件移入待删除失败：${item.file}（${error.message ?? String(error)}）。已恢复的跟踪文件：${restored.join('、') || '无'}；已移动：${movedFiles.join('、') || '无'}。记录未写成功，请人工核对现场。`, { restored, moved });
    }
  }
  const at = isoLocal(clock());
  const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
  const rollback = { at, reason, restored, moved };
  const next = cloneRecord(ctx.record);
  next.stages[stageId] = { ...entry, status: 'rolledBack', rollback };
  try {
    writeRecordAtomic(caller.recordFile, next, options);
  } catch (error) {
    return recordWriteFailure(error, { restored, moved });
  }
  return {
    ok: true, idempotent: false, stageId, status: 'rolledBack', at, reason, restored, moved,
    nextStep: '由总控按账本状态调用 记账.py reject 或记待处理；Git 工具不改账本状态。',
    message: `已按环节基线恢复 ${restored.length} 个跟踪文件，将 ${moved.length} 个新建文件移入本环节 待删除；未动无关暂存与工作区，未删除新建文件。`,
  };
}

function countFiles(root) {
  let count = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) count += 1;
    }
  }
  return count;
}

/** 设置面板只读预览：将初始化目录 / 纳入文件数 / 不纳管内容 / 已有仓库脏清单。 */
export function baselinePreview(caller, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  const run = runnerOf(options);
  const q = qualify(caller, run);
  if (!q.ok) return repoError(q);
  if (q.needsInit) {
    const dir = path.resolve(caller.project.root, ...q.paths[0].split('/'));
    return {
      ok: true, needsInit: true, repoRoot: dir, branch: 'main', hasHead: false, head: null,
      managedPaths: q.paths, fileCount: countFiles(dir), dirtyPaths: [], needsDirtyConfirm: false,
      exclusions: EXCLUDED_TEXT, message: `将在 ${dir} 创建 Git 仓库；首次基线提交纳入 ${countFiles(dir)} 个受管文件。`,
    };
  }
  const repoRoot = q.repoRoot;
  const head = readHead(run, repoRoot);
  const managed = managedRepoRelPaths({ projectRoot: caller.project.root, repoRoot, managedPaths: q.paths });
  if (!managed.ok) return managed;
  const status = statusChanged(run, repoRoot, managed.paths);
  if (!status.ok) return fail('status_failed', `读取工作区状态失败：${status.message}`);
  const dirtyPaths = status.changed;
  const fileCount = head.hasHead ? dirtyPaths.length : countFiles(path.resolve(caller.project.root, ...q.paths[0].split('/')));
  return {
    ok: true, needsInit: false, repoRoot, branch: branchName(run, repoRoot), hasHead: head.hasHead, head: head.head,
    managedPaths: q.paths, fileCount, dirtyPaths, needsDirtyConfirm: dirtyPaths.length > 0,
    exclusions: EXCLUDED_TEXT,
    message: head.hasHead
      ? (dirtyPaths.length > 0
        ? `已有仓库：记录当前 HEAD 或把受管路径内的 ${dirtyPaths.length} 个未提交改动一并记作基线（只提交受管路径）。`
        : `已有仓库且受管路径干净：只记录当前 HEAD ${head.head.slice(0, 7)}，无需新建基线提交。`)
      : `已有仓库尚无提交：需新建首次基线提交，纳入 ${fileCount} 个受管文件。`,
  };
}

function recordAfterBaseline(caller, run, q, details, options) {
  const record = {
    version: RECORD_VERSION,
    repoRoot: details.repoRoot,
    branch: details.branch,
    managedPaths: [...q.paths],
    baseline: {
      commit: details.commit,
      branch: details.branch,
      at: details.at,
      files: details.files,
      source: details.source,
    },
    stages: {},
  };
  try {
    writeRecordAtomic(caller.recordFile, record, options);
  } catch (error) {
    return recordWriteFailure(error, { commit: details.commit, baseline: record.baseline });
  }
  return {
    ok: true, initialized: true, alreadyInitialized: false, repoRoot: details.repoRoot,
    branch: details.branch, commit: details.commit, baseline: record.baseline, recordFile: caller.recordFile,
    message: details.source === 'existing-clean'
      ? `已有仓库且受管路径干净：已把当前 HEAD ${details.commit.slice(0, 7)} 记为首次基线，没有新建提交。`
      : `首次基线已提交 ${details.commit.slice(0, 7)}，记录已保存。`,
  };
}

/**
 * 初始化/首次基线：confirm 必须逐字 true；新仓库只在唯一受管目录内 init；
 * 已有仓库脏改动必须 includeDirty===true；取消/未确认/失败均不写记录。
 */
export function initializeBaseline(caller, args = {}, options = {}) {
  const denied = settingsProblem(caller);
  if (denied) return denied;
  if (args.confirm !== true) {
    return fail('confirm_required', '未获得用户的二次确认（confirm 不是 true）：没有初始化仓库、没有提交、没有写记录。');
  }
  const run = runnerOf(options);
  const clock = typeof options.clock === 'function' ? options.clock : () => new Date();
  const initialRecord = readRecord(caller.recordFile);
  if (!initialRecord.ok) return initialRecord;
  if (initialRecord.exists) {
    return {
      ok: true, initialized: true, alreadyInitialized: true, repoRoot: initialRecord.record.repoRoot,
      branch: initialRecord.record.branch, commit: initialRecord.record.baseline?.commit ?? null,
      baseline: initialRecord.record.baseline ?? null, message: 'Git记录 已存在：已有首次基线，没有重复初始化或重复提交。',
    };
  }
  const q = qualify(caller, run);
  if (!q.ok) return repoError(q);
  const at = isoLocal(clock());
  if (q.needsInit) {
    if (q.paths.length !== 1) return fail('multi_no_repo', '没有已有仓库时只允许一条受管目录；拒绝初始化。');
    const repoRoot = path.resolve(caller.project.root, ...q.paths[0].split('/'));
    let created = false;
    const init = git(run, repoRoot, ['init', '-b', 'main']);
    if (init.status === 0) {
      created = true;
    } else {
      const retry = git(run, repoRoot, ['init']);
      if (retry.status !== 0) {
        if (fs.existsSync(path.join(repoRoot, '.git'))) {
          try { fs.rmSync(path.join(repoRoot, '.git'), { recursive: true, force: true }); } catch { /* 不掩盖初始化失败 */ }
        }
        return fail('init_failed', `初始化 Git 仓库失败：${shortGitError(retry)}。未写记录。`);
      }
      created = true;
      const symbolic = git(run, repoRoot, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      if (symbolic.status !== 0) {
        try { fs.rmSync(path.join(repoRoot, '.git'), { recursive: true, force: true }); } catch { /* 忽略 */ }
        return fail('init_failed', `设置主分支 main 失败：${shortGitError(symbolic)}。已撤销本次新建的空仓库。`);
      }
    }
    if (!created) return fail('init_failed', '初始化 Git 仓库失败。');
    const temp = createTempIndex();
    let sha;
    try {
      const prepared = prepareTempIndex({ run, repoRoot, temp, baseCommit: null, pathspecs: ['.'] });
      if (!prepared.ok) {
        try { fs.rmSync(path.join(repoRoot, '.git'), { recursive: true, force: true }); } catch { /* 忽略 */ }
        return prepared;
      }
      const message = `记录首次基线\n\nBaseline: true\nManaged-Paths: ${q.paths.join(', ')}\n`;
      const committed = commitTemp({ run, repoRoot, temp, message });
      if (!committed.ok) {
        // 只撤销本次新建的仓库；受管文件一个未动。
        if (fs.existsSync(path.join(repoRoot, '.git')) && !readHead(run, repoRoot).hasHead) {
          try { fs.rmSync(path.join(repoRoot, '.git'), { recursive: true, force: true }); } catch { /* 保留现场 */ }
        }
        return committed;
      }
      sha = committed.sha;
    } finally {
      cleanupTempIndex(temp);
    }
    syncIndex(run, repoRoot, ['.']);
    const branch = branchName(run, repoRoot);
    const files = treeFiles(run, repoRoot, sha, ['.']);
    return recordAfterBaseline(caller, run, q, { repoRoot, branch, commit: sha, at, files, source: 'new-init' }, options);
  }
  const repoRoot = q.repoRoot;
  const managed = managedRepoRelPaths({ projectRoot: caller.project.root, repoRoot, managedPaths: q.paths });
  if (!managed.ok) return managed;
  const head = readHead(run, repoRoot);
  const changed = statusChanged(run, repoRoot, managed.paths);
  if (!changed.ok) return fail('status_failed', `读取工作区状态失败：${changed.message}。未记录首次基线。`);
  const dirtyPaths = changed.changed;
  if (head.hasHead) {
    const headTrailers = parseTrailers(readCommitMessage(run, repoRoot, head.head));
    const baselinePaths = String(headTrailers['Managed-Paths'] ?? '').split(',').map(item => item.trim()).filter(Boolean);
    if (headTrailers['Baseline'] === 'true' && sameList(baselinePaths, q.paths)) {
      const files = treeFiles(run, repoRoot, head.head, managed.paths);
      return recordAfterBaseline(caller, run, q, { repoRoot, branch: branchName(run, repoRoot), commit: head.head, at, files, source: 'recovered-baseline' }, options);
    }
  }
  if (!head.hasHead && dirtyPaths.length === 0) {
    const temp = createTempIndex();
    let sha;
    try {
      const prepared = prepareTempIndex({ run, repoRoot, temp, baseCommit: null, pathspecs: managed.paths });
      if (!prepared.ok) return prepared;
      const committed = commitTemp({ run, repoRoot, temp, message: `记录首次基线\n\nBaseline: true\nManaged-Paths: ${q.paths.join(', ')}\n`, allowEmpty: true });
      if (!committed.ok) return committed;
      sha = committed.sha;
    } finally {
      cleanupTempIndex(temp);
    }
    const branch = branchName(run, repoRoot);
    return recordAfterBaseline(caller, run, q, { repoRoot, branch, commit: sha, at, files: treeFiles(run, repoRoot, sha, managed.paths), source: 'existing-empty' }, options);
  }
  if (dirtyPaths.length > 0 && args.includeDirty !== true) {
    return fail('dirty_not_confirmed', `受管路径内有 ${dirtyPaths.length} 个未提交改动：${dirtyPaths.join('、')}。必须由用户在确认框明确选择“把这些受管改动一起记作基线”（includeDirty:true）才提交；本次未提交、未写记录。`, { dirtyPaths });
  }
  if (dirtyPaths.length === 0) {
    const files = treeFiles(run, repoRoot, head.head, managed.paths);
    return recordAfterBaseline(caller, run, q, { repoRoot, branch: branchName(run, repoRoot), commit: head.head, at, files, source: 'existing-clean' }, options);
  }
  const temp = createTempIndex();
  let sha;
  try {
    const prepared = prepareTempIndex({ run, repoRoot, temp, baseCommit: head.hasHead ? head.head : null, pathspecs: managed.paths });
    if (!prepared.ok) return prepared;
    const unexpected = prepared.changed.filter(file => !managed.paths.some(root => root === '.' || file === root || file.startsWith(`${root}/`)));
    if (unexpected.length > 0) return fail('baseline_scope_violation', `内部校验失败：首次基线临时索引出现受管路径外文件：${unexpected.join('、')}。未提交。`);
    const committed = commitTemp({ run, repoRoot, temp, message: `记录首次基线\n\nBaseline: true\nManaged-Paths: ${q.paths.join(', ')}\n` });
    if (!committed.ok) return committed;
    sha = committed.sha;
  } finally {
    cleanupTempIndex(temp);
  }
  syncIndex(run, repoRoot, managed.paths);
  const branch = branchName(run, repoRoot);
  return recordAfterBaseline(caller, run, q, { repoRoot, branch, commit: sha, at, files: treeFiles(run, repoRoot, sha, managed.paths), source: 'existing-dirty' }, options);
}
