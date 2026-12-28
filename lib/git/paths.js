/**
 * 路径与哈希工具：受管/受保护路径判定、请求清单归一、时区时间、文件哈希。
 * 所有 Git 提交路径使用仓库相对的 `/` 分隔形式，不拼 shell、不使用 `-z` 的未转义输出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

/** 这些目录/文件永不进入 Git 记录或提交。 */
export const FORBIDDEN_SEGMENTS = Object.freeze([
  '账本', '总控', '员工资料', '归档', '.git', '证据', '备份', '待删除', 'git记录.json',
]);

function segmentKey(segment) {
  return String(segment).replace(/[. ]+$/u, '').normalize('NFC').toLowerCase();
}

function realKey(target) {
  return process.platform === 'win32' ? path.resolve(target).toLowerCase() : path.resolve(target);
}

export function toPosix(value) {
  return String(value).replace(/\\/gu, '/');
}

export function isoLocal(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function sha256File(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function isInside(child, parent) {
  const c = realKey(child);
  const p = realKey(parent);
  return c === p || c.startsWith(`${p}${path.sep}`);
}

export function realpathOf(target) {
  try {
    return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(target) : fs.realpathSync(target);
  } catch {
    return null;
  }
}

/** 对尚不存在的文件也解析真实落点：沿父目录向上找第一个存在的祖先，再拼回剩余段。 */
export function resolveRealLoose(target) {
  let current = path.resolve(target);
  const tail = [];
  for (let depth = 0; depth < 128; depth += 1) {
    const real = realpathOf(current);
    if (real !== null) return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    const parent = path.dirname(current);
    if (parent === current) return null;
    tail.push(path.basename(current));
    current = parent;
  }
  return null;
}

/** 检查一个仓库相对路径是否越过禁区。 */
export function forbiddenInRepoPath(repoRel) {
  const parts = toPosix(repoRel).split('/').filter(Boolean);
  if (parts.length === 0) return '路径为空';
  for (const part of parts) {
    if (FORBIDDEN_SEGMENTS.includes(segmentKey(part))) return `路径含禁止纳管的目录或文件名「${part}」`;
  }
  return null;
}

/** 把设置中的受管目录转换为仓库相对目录（`/` 分隔）。 */
export function managedRepoRelPaths({ projectRoot, repoRoot, managedPaths }) {
  const out = [];
  for (const item of managedPaths) {
    const abs = path.resolve(projectRoot, ...item.replace(/\\/gu, '/').split('/'));
    if (!isInside(abs, repoRoot)) {
      return { ok: false, code: 'managed_outside_repo', message: `受管目录不在仓库根内：${item}（仓库 ${repoRoot}）` };
    }
    const rel = toPosix(path.relative(repoRoot, abs)).replace(/^\.\/+/u, '').replace(/\/+$/u, '');
    // 新仓库建在唯一受管目录内时，受管目录就是仓库根；Git pathspec 用 `.` 表示。
    if (rel === '' || rel === '.') {
      if (!out.includes('.')) out.push('.');
      continue;
    }
    if (rel === '..' || rel.startsWith('../')) return { ok: false, code: 'managed_outside_repo', message: `受管目录越过仓库根：${item}` };
    const denied = forbiddenInRepoPath(rel);
    if (denied) return { ok: false, code: 'forbidden_path', message: `受管目录禁止纳管：${item}（${denied}）` };
    if (!out.includes(rel)) out.push(rel);
  }
  return { ok: true, paths: out };
}

/**
 * 归一 `files`：绝对路径或相对工程根/仓库根的路径 → 唯一仓库相对 `/` 路径。
 * 每条都必须真实落在受管目录与仓库根内；禁止账本/证据/备份/员工资料等。
 */
export function normalizeRequestedFiles({ rawFiles, projectRoot, repoRoot, managedPaths }) {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    return { ok: false, code: 'no_files', message: 'files 必须是非空路径数组；没有清单，不提交也不回退。' };
  }
  const realRepo = realpathOf(repoRoot) ?? path.resolve(repoRoot);
  const realManaged = managedPaths.map(item => resolveRealLoose(path.resolve(projectRoot, ...item.replace(/\\/gu, '/').split('/')))).filter(Boolean);
  const managedCheck = managedRepoRelPaths({ projectRoot, repoRoot: realRepo, managedPaths });
  if (!managedCheck.ok) return managedCheck;
  const files = [];
  const absoluteByRel = new Map();
  for (const raw of rawFiles) {
    const shown = typeof raw === 'string' ? raw.trim() : JSON.stringify(raw);
    if (typeof raw !== 'string' || raw.trim() === '') {
      return { ok: false, code: 'bad_file_path', path: shown, message: `files 里有空路径或非字符串：${shown}` };
    }
    if (raw.includes('\0')) return { ok: false, code: 'bad_file_path', path: shown, message: `files 路径含非法字符：${shown}` };
    const candidates = path.isAbsolute(raw)
      ? [path.resolve(raw)]
      : [path.resolve(projectRoot, raw), path.resolve(realRepo, raw)];
    let picked = null;
    let lastReason = '';
    for (const candidate of candidates) {
      const realCandidate = resolveRealLoose(candidate);
      if (realCandidate === null || !isInside(realCandidate, realRepo)) {
        lastReason = '不在仓库根内或符号链接逃出仓库';
        continue;
      }
      const rel = toPosix(path.relative(realRepo, realCandidate));
      if (rel === '' || rel === '.' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) {
        lastReason = '不是仓库内的具体文件路径';
        continue;
      }
      const denied = forbiddenInRepoPath(rel);
      if (denied) return { ok: false, code: 'forbidden_path', path: shown, repoPath: rel, message: `拒绝纳管路径「${shown}」：${denied}。` };
      if (!realManaged.some(root => isInside(realCandidate, root))) {
        lastReason = '不在受管目录内';
        continue;
      }
      picked = { rel, realCandidate };
      break;
    }
    if (picked === null) {
      return { ok: false, code: 'path_outside_managed', path: shown, message: `路径「${shown}」越出受管目录或仓库根（${lastReason || '不允许的路径'}）；整次拒绝，未写任何文件。` };
    }
    if (!absoluteByRel.has(picked.rel)) {
      files.push(picked.rel);
      absoluteByRel.set(picked.rel, picked.realCandidate);
    }
  }
  files.sort();
  return { ok: true, files, absoluteByRel, managedRepoRelPaths: managedCheck.paths, realRepo };
}

/** 在员工资料/<环节目录>/待删除 下为新建文件安排不覆盖的落点；同名冲突返回 null。 */
export function pendingDeleteTarget({ projectRoot, stageDir, repoRel }) {
  const stageText = toPosix(stageDir ?? '').replace(/^\.\/+/u, '').replace(/\/+$/u, '');
  if (stageText === '' || stageText.startsWith('/') || /^[A-Za-z]:/u.test(stageText)
    || stageText.split('/').some(part => part === '..' || part === '')) {
    return { ok: false, code: 'bad_stage_dir', message: `环节目录不合法，不能安全安排待删除落点：${stageDir}` };
  }
  const root = path.resolve(projectRoot);
  const employeeRoot = path.join(root, '员工资料');
  const stageAbs = path.resolve(root, ...stageText.split('/'));
  if (!isInside(stageAbs, employeeRoot) || realKey(stageAbs) === realKey(employeeRoot)) {
    return { ok: false, code: 'bad_stage_dir', message: `环节目录必须位于工程根下的 员工资料 内：${stageDir}` };
  }
  const targetDir = path.join(stageAbs, '待删除');
  const base = path.basename(toPosix(repoRel));
  if (base === '' || base === '.' || base === '..') return { ok: false, code: 'bad_file_name', message: `新建文件没有可保留的文件名：${repoRel}` };
  const target = path.join(targetDir, base);
  if (!isInside(target, targetDir)) return { ok: false, code: 'bad_file_name', message: `待删除落点越界：${repoRel}` };
  return { ok: true, targetDir, target, stageAbs };
}
