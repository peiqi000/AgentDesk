/**
 * P177 Git G-1：Git 管理四键的强约束、受管路径/仓库资格校验与只读状态探测。
 *
 * 这一份只做三件事，不建 `lib/git/`、不初始化仓库、不暂存、不提交、不切分支、不改 hooks 或任何 Git 配置：
 * 1. 设置值归整（`managedPathsOf`、`gitSettingsOf`）——读设置时把外部写坏的值收回安全默认；
 * 2. 受管路径与仓库资格校验（`canonicalManagedPath`、`validateManagedPaths`、`qualifyGitSettings`）——
 *    只做字面检查 + 文件系统只读检查 + `git rev-parse / ls-files` 只读查询，失败时给出中文原因；
 * 3. 只读状态（`gitStatusProbe`）——总开关关闭时直接回「未启用」，一条 git 命令都不执行；
 *    启用时只调用只读子命令，取仓库名、分支、HEAD 短哈希与工作区脏净。
 *
 * 所有 git 调用都走 `runGit(args)` 参数数组（`spawnSync(gitBin, args)`，`shell: false`），不拼 shell；
 * 并带 `--no-optional-locks` 与 `GIT_OPTIONAL_LOCKS=0`，避免 `git status` 顺手刷新 `.git/index`。
 * `runGit` 可注入（自测用它记录命令日志或模拟 Git 不存在），正式运行用 `defaultGitRunner`。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const GIT_ENABLED_KEY = 'gitEnabled';
export const GIT_MANAGED_PATHS_KEY = 'gitManagedPaths';
export const GIT_MODE_KEY = 'gitMode';
export const GIT_AUTO_PUSH_KEY = 'gitAutoPush';
export const GIT_MODE_ACCEPTANCE = 'acceptance';
/** 第一版要求的最低 Git 版本（G-2 的 `git init -b` 需要 2.28+）。 */
export const GIT_MIN_VERSION = Object.freeze([2, 28, 0]);
/** 第一版拒绝列入受管路径的工程根目录名（大小写、尾点/空格、路径写法归一后比较）。 */
export const GIT_PROTECTED_ROOTS = Object.freeze(['账本', '总控', '员工资料', '归档', '.git']);
export const GIT_SETTINGS_KEYS = Object.freeze([GIT_ENABLED_KEY, GIT_MANAGED_PATHS_KEY, GIT_MODE_KEY, GIT_AUTO_PUSH_KEY]);
/** 只读候选检测：默认最多向下 5 层（覆盖本工程 01_开发工作区/成品/发布/源/dsh-command-deck），并封顶目录数与候选数。 */
export const GIT_SCAN_MAX_DEPTH = 5;
export const GIT_SCAN_MAX_CANDIDATES = 50;
export const GIT_SCAN_MAX_DIRS = 2000;
/** 工程标记文件名：命中任意一个即视为可纳管目录的证据。 */
export const GIT_SCAN_MARKERS = Object.freeze([
  'package.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'composer.json',
  'Gemfile',
  'mix.exs',
  'pubspec.yaml',
]);

const IS_WINDOWS = process.platform === 'win32';
const GIT_TIMEOUT_MS = 15000;
const LFS_SCAN_FILE_LIMIT = 5000;
const GIT_SCAN_MARKER_BY_KEY = new Map(GIT_SCAN_MARKERS.map(name => [segmentKey(name), name]));

/** 归整受管路径（读侧用）：只留非空字符串，去首尾空白，反斜杠换成正斜杠，去重保序。 */
export function managedPathsOf(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.trim().replace(/\\/gu, '/');
    if (text === '' || out.includes(text)) continue;
    out.push(text);
  }
  return out;
}

/** 从设置对象里取 Git 四键的生效值：gitMode 恒为 acceptance，gitAutoPush 恒为 false。 */
export function gitSettingsOf(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    gitEnabled: source[GIT_ENABLED_KEY] === true,
    gitManagedPaths: managedPathsOf(source[GIT_MANAGED_PATHS_KEY]),
    gitMode: GIT_MODE_ACCEPTANCE,
    gitAutoPush: false,
  };
}

/** 路径段的比较键：去尾点/尾空格（Windows 会吃掉它们）、NFC、大小写不敏感。 */
function segmentKey(segment) {
  return String(segment).replace(/[. ]+$/u, '').normalize('NFC').toLowerCase();
}

function isProtectedSegment(segment) {
  const key = segmentKey(segment);
  return GIT_PROTECTED_ROOTS.some(root => segmentKey(root) === key);
}

function realKey(target) {
  return IS_WINDOWS ? String(target).toLowerCase() : String(target);
}

function realPathOf(target) {
  return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(target) : fs.realpathSync(target);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function firstLine(text) {
  const lines = String(text ?? '').split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '');
  return lines[0] ?? '';
}

function toPosix(text) {
  return String(text).replace(/\\/gu, '/');
}

/**
 * 受管路径的字面校验与规范化（纯函数，不碰文件系统、不跑 git）。
 * 只接受相对工程根、以 `/` 分隔、仍在工程根内的已有目录写法；拒绝空串、绝对路径（盘符 / UNC / 前导斜杠）、
 * `..`、工程根本身（`.`）、含冒号等非法字符、以及 `账本/总控/员工资料/归档/.git` 与其内部路径。
 * @param raw 一条受管路径
 * @returns {{ ok:true, path:string, segments:string[] } | { ok:false, code:string, message:string }}
 */
export function canonicalManagedPath(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'bad-type', message: `受管路径必须是字符串，收到 ${JSON.stringify(raw)}。` };
  }
  const text = raw.trim();
  if (text === '') return { ok: false, code: 'empty', message: '受管路径不能为空。' };
  if (/^[A-Za-z]:/u.test(text) || text.startsWith('/') || text.startsWith('\\') || path.win32.isAbsolute(text) || path.posix.isAbsolute(text)) {
    return { ok: false, code: 'absolute', message: `受管路径必须是相对工程根目录的路径，不能是绝对路径：${text}` };
  }
  if (text.includes('\0')) return { ok: false, code: 'invalid-name', message: `受管路径写法不合法（含非法字符）：${text}` };
  const parts = text.replace(/\\/gu, '/').split('/');
  if (parts.some(part => part === '..')) {
    return { ok: false, code: 'escape', message: `受管路径不能包含 .. 跳出工程根：${text}` };
  }
  const segments = parts.filter(part => part !== '' && part !== '.');
  if (segments.length === 0) {
    return { ok: false, code: 'root', message: `受管路径不能是工程根本身（.）：${text}` };
  }
  if (segments.some(segment => segment.includes(':'))) {
    return { ok: false, code: 'invalid-name', message: `受管路径写法不合法（含非法字符「:」）：${text}` };
  }
  const first = segments[0];
  if (isProtectedSegment(first)) {
    return { ok: false, code: 'protected', root: first, message: `受管目录不能指向受保护目录「${first}」：${text}（账本、总控、员工资料、归档、.git 及其内部路径不能列为受管路径）` };
  }
  if (segments.some(segment => segmentKey(segment) === '.git')) {
    return { ok: false, code: 'protected', root: '.git', message: `受管目录不能指向受保护目录「.git」：${text}（账本、总控、员工资料、归档、.git 及其内部路径不能列为受管路径）` };
  }
  return { ok: true, path: segments.join('/'), segments };
}

/**
 * 受管路径校验（只读）。
 * - checkFileSystem=false：只做字面校验（关闭 Git 管理时允许先存路径草稿，不需要目录已存在）；
 * - checkFileSystem=true：另外核对工程根与每条路径存在、是目录、真实路径仍在工程根内（拦符号链接/联接点逃逸），
 *   并把真实落点也过一遍受保护目录检查。
 * @returns {{ ok:boolean, problems:Array<{code:string,index?:number,path?:string,message:string}>, entries:Array }}
 */
export function validateManagedPaths({ rawPaths, projectRoot, checkFileSystem = true } = {}) {
  const list = Array.isArray(rawPaths) ? rawPaths : [];
  const problems = [];
  const entries = [];
  let realRoot = null;
  if (checkFileSystem === true) {
    if (typeof projectRoot !== 'string' || projectRoot.trim() === '') {
      return { ok: false, problems: [{ code: 'project-root', message: '缺少工程根 projectRoot，无法校验受管路径。' }], entries: [] };
    }
    try {
      if (!fs.statSync(projectRoot).isDirectory()) throw new Error('不是目录');
      realRoot = realPathOf(projectRoot);
    } catch {
      return { ok: false, problems: [{ code: 'project-root', message: `工程根不存在或不是目录：${projectRoot}` }], entries: [] };
    }
  }
  const seenCanonical = new Set();
  const seenReal = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const raw = list[index];
    const checked = canonicalManagedPath(raw);
    const shown = typeof raw === 'string' ? raw.trim() : JSON.stringify(raw);
    if (!checked.ok) {
      problems.push({ code: checked.code, index, path: shown, message: checked.message });
      continue;
    }
    if (seenCanonical.has(checked.path)) continue;
    if (checkFileSystem !== true) {
      seenCanonical.add(checked.path);
      entries.push({ input: raw, canonical: checked.path, segments: checked.segments });
      continue;
    }
    const candidate = path.join(projectRoot, ...checked.segments);
    let stat = null;
    try {
      stat = fs.statSync(candidate);
    } catch {
      stat = null;
    }
    if (stat === null) {
      problems.push({ code: 'not-found', index, path: checked.path, message: `受管路径不存在：${checked.path}（相对工程根 ${projectRoot}）` });
      continue;
    }
    if (!stat.isDirectory()) {
      problems.push({ code: 'not-directory', index, path: checked.path, message: `受管路径只能是目录（不能是文件）：${checked.path}` });
      continue;
    }
    let realCandidate = null;
    try {
      realCandidate = realPathOf(candidate);
    } catch {
      realCandidate = null;
    }
    if (realCandidate === null) {
      problems.push({ code: 'not-found', index, path: checked.path, message: `受管路径读不出来（符号链接可能已损坏）：${checked.path}` });
      continue;
    }
    const relative = path.relative(realRoot, realCandidate);
    if (relative === '') {
      problems.push({ code: 'root', index, path: checked.path, message: `受管路径不能是工程根本身（解析后是工程根）：${checked.path}` });
      continue;
    }
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      problems.push({ code: 'symlink-escape', index, path: checked.path, message: `受管路径经符号链接或联接点逃出了工程根：${checked.path} → ${realCandidate}` });
      continue;
    }
    const realSegments = relative.split(path.sep).filter(part => part !== '');
    const hitFirst = realSegments.length > 0 && isProtectedSegment(realSegments[0]);
    const hitGit = realSegments.some(segment => segmentKey(segment) === '.git');
    if (hitFirst || hitGit) {
      const root = hitFirst ? realSegments[0] : '.git';
      problems.push({ code: 'protected', index, path: checked.path, message: `受管目录不能指向受保护目录「${root}」：${checked.path}（实际落在 ${toPosix(relative)}）` });
      continue;
    }
    if (seenReal.has(realKey(realCandidate))) continue;
    seenCanonical.add(checked.path);
    seenReal.add(realKey(realCandidate));
    entries.push({ input: raw, canonical: checked.path, segments: checked.segments, realPath: realCandidate, realSegments });
  }
  return { ok: problems.length === 0, problems, entries };
}

/**
 * 默认 Git 执行器：参数数组、shell:false、UTF-8、超时、GIT_OPTIONAL_LOCKS=0（不刷新索引）、不交互。
 * @param options.gitBin git 可执行文件名或路径（缺省 'git'，从 PATH 找）
 * @returns (args:string[], options?:{timeout?:number}) => { status:number|null, stdout:string, stderr:string, error:Error|null }
 */
export function defaultGitRunner({ gitBin = 'git' } = {}) {
  const bin = typeof gitBin === 'string' && gitBin.trim() !== '' ? gitBin.trim() : 'git';
  return (args, options = {}) => {
    const timeout = Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : GIT_TIMEOUT_MS;
    const result = spawnSync(bin, Array.isArray(args) ? args : [], {
      encoding: 'utf8',
      timeout,
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    });
    return {
      status: typeof result.status === 'number' ? result.status : null,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      error: result.error ?? null,
    };
  };
}

/** 带 `--no-optional-locks -C <dir>` 的只读 git 调用。 */
function gitAt(runGit, dir, argv) {
  return runGit(['--no-optional-locks', '-C', dir, ...argv]);
}

function shortError(result) {
  if (result?.error) return errorMessage(result.error);
  const line = firstLine(result?.stderr);
  if (line !== '') return line;
  return `退出码 ${String(result?.status)}`;
}

/** Git 可用性与版本检查（只跑 `git --version`）。 */
export function checkGitAvailable(runGit) {
  let result;
  try {
    result = runGit(['--version']);
  } catch (error) {
    return { ok: false, reason: `Git 不可用：无法启动 git（${errorMessage(error)}）。` };
  }
  if (result?.error) {
    const code = result.error.code;
    if (code === 'ENOENT' || code === 'EACCES') {
      return { ok: false, reason: 'Git 不可用：找不到 git 命令（未安装或不在 PATH 里）。' };
    }
    return { ok: false, reason: `Git 不可用：无法启动 git（${errorMessage(result.error)}）。` };
  }
  if (result.status !== 0) {
    const line = firstLine(result.stderr);
    return { ok: false, reason: `Git 不可用：git --version 失败（${line === '' ? `退出码 ${String(result.status)}` : line}）。` };
  }
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/u.exec(result.stdout);
  if (match === null) return { ok: false, reason: 'Git 不可用：无法识别 git --version 的输出。' };
  const version = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  let older = false;
  for (let index = 0; index < 3; index += 1) {
    if (version[index] === GIT_MIN_VERSION[index]) continue;
    older = version[index] < GIT_MIN_VERSION[index];
    break;
  }
  if (older) {
    return { ok: false, version: version.join('.'), reason: `Git 版本过旧：当前 ${version.join('.')}，第一版需要 ${GIT_MIN_VERSION.join('.')} 及以上。` };
  }
  return { ok: true, version: version.join('.'), raw: result.stdout.trim() };
}

function looksLikeBare(dir) {
  try {
    return fs.statSync(path.join(dir, 'HEAD')).isFile()
      && fs.statSync(path.join(dir, 'objects')).isDirectory()
      && fs.statSync(path.join(dir, 'refs')).isDirectory();
  } catch {
    return false;
  }
}

/** 从受管目录往上（到工程根为止）找有没有 `.git` 标记：有但 rev-parse 不认 → 按仓库损坏/不可读处理。 */
function hasGitMarkerUpward(realDir, realRoot) {
  let current = realDir;
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      if (fs.existsSync(path.join(current, '.git'))) return true;
    } catch {
      // 读不到就继续往上
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    if (realRoot !== null && realKey(current) === realKey(realRoot)) break;
    current = parent;
  }
  return false;
}

/** 单条受管目录的只读归属判定：repo（普通工作树）/ none（不在任何仓库）/ bare / unreadable / git-failed。 */
function classifyEntry(entry, runGit, realRoot) {
  const top = gitAt(runGit, entry.realPath, ['rev-parse', '--show-toplevel']);
  if (top.error) return { kind: 'git-failed', detail: errorMessage(top.error) };
  if (top.status === 0 && top.stdout.trim() !== '') {
    try {
      return { kind: 'repo', repoRoot: realPathOf(top.stdout.trim()) };
    } catch {
      return { kind: 'unreadable', detail: '无法解析仓库根路径' };
    }
  }
  const bare = gitAt(runGit, entry.realPath, ['rev-parse', '--is-bare-repository']);
  if (bare.status === 0 && bare.stdout.trim() === 'true') return { kind: 'bare' };
  if (looksLikeBare(entry.realPath)) return { kind: 'bare' };
  if (hasGitMarkerUpward(entry.realPath, realRoot)) {
    return { kind: 'unreadable', detail: firstLine(top.stderr) || `rev-parse 退出码 ${String(top.status)}` };
  }
  return { kind: 'none' };
}

/** 在受管目录内扫 Git LFS 指针（只读文件头 128 字节，跳过 .git，封顶 5000 个文件）。 */
function scanLfsPointers(rootDir) {
  const hits = [];
  let visited = 0;
  const stack = [rootDir];
  while (stack.length > 0 && visited < LFS_SCAN_FILE_LIMIT) {
    const dir = stack.pop();
    let items = [];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      if (item.name === '.git') continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!item.isFile()) continue;
      visited += 1;
      if (visited > LFS_SCAN_FILE_LIMIT) break;
      let fd;
      try {
        fd = fs.openSync(full, 'r');
        const buffer = Buffer.alloc(128);
        const read = fs.readSync(fd, buffer, 0, 128, 0);
        const head = buffer.subarray(0, read).toString('utf8');
        if (/^version https:\/\/git-lfs\.github\.com\/spec\/v1\r?\n/u.test(head)) {
          hits.push(toPosix(path.relative(rootDir, full)));
        }
      } catch {
        // 读不了的文件跳过，不影响其它文件
      } finally {
        if (fd !== undefined) {
          try {
            fs.closeSync(fd);
          } catch {
            // 关不掉就算了
          }
        }
      }
    }
  }
  return hits;
}

/** 仓库形态检查：子模块（superproject / .gitmodules / gitlink 160000）与 Git LFS 指针。 */
function detectRepoProblems(entries, repoRoot, runGit) {
  const problems = [];
  const push = problem => {
    if (!problems.some(item => item.message === problem.message)) problems.push(problem);
  };
  // 仓库根下的 .gitmodules：声明了子模块（即使子模块还没检出）也按子模块形态拒绝。
  if (fs.existsSync(path.join(repoRoot, '.gitmodules'))) {
    push({ code: 'submodule', path: '.gitmodules', message: '检测到子模块配置（.gitmodules）：第一版只管理普通文件仓库，不处理子模块。' });
  }
  for (const entry of entries) {
    const sup = gitAt(runGit, entry.realPath, ['rev-parse', '--show-superproject-working-tree']);
    if (sup.status === 0 && sup.stdout.trim() !== '') {
      push({ code: 'submodule', path: entry.canonical, message: `检测到子模块：受管路径「${entry.canonical}」位于子模块内（父仓库 ${sup.stdout.trim()}），第一版只管理普通文件仓库，不处理子模块。` });
    }
    const nestedGitmodules = path.join(entry.realPath, '.gitmodules');
    if (nestedGitmodules !== path.join(repoRoot, '.gitmodules') && fs.existsSync(nestedGitmodules)) {
      const rel = toPosix(path.relative(repoRoot, nestedGitmodules)) || '.gitmodules';
      push({ code: 'submodule', path: rel, message: `检测到子模块配置（${rel}）：第一版只管理普通文件仓库，不处理子模块。` });
    }
    const rel = toPosix(path.relative(repoRoot, entry.realPath));
    if (rel !== '' && rel !== '.' && !rel.startsWith('..')) {
      const ls = gitAt(runGit, repoRoot, ['ls-files', '--stage', '-z', '--', rel]);
      if (ls.status === 0) {
        for (const record of ls.stdout.split('\0')) {
          if (!record.startsWith('160000 ')) continue;
          const at = record.indexOf('\t');
          const gitlink = at >= 0 ? record.slice(at + 1) : rel;
          push({ code: 'submodule', path: gitlink, message: `检测到子模块（gitlink：${gitlink}）：第一版只管理普通文件仓库，不处理子模块。` });
        }
      }
    }
    for (const hit of scanLfsPointers(entry.realPath)) {
      push({ code: 'lfs', path: `${entry.canonical}/${hit}`, message: `检测到 Git LFS 指针（${entry.canonical}/${hit}）：第一版只管理普通文件仓库，不处理 Git LFS。` });
    }
  }
  return problems;
}

/**
 * 受管路径 + 仓库资格校验（保存前用；只读）。
 * - enabled=false：只做字面校验，绝不跑 git；
 * - enabled=true：至少一条路径；逐条查存在/目录/联接点逃逸/受保护目录；核对 Git 可用与版本；
 *   按 `git rev-parse --show-toplevel` 归属仓库：多条必须在同一仓库根下；全都无仓库时只有恰好一条可留给 G-2 初始化；
 *   子模块 / Git LFS 指针 / 裸仓库 / 损坏仓库一律拒绝并给出中文原因。
 * @returns {{ ok:boolean, enabled:boolean, problems:Array, paths:string[], repoRoot:string|null, needsInit:boolean }}
 */
export function qualifyGitSettings({ rawPaths, projectRoot, enabled = true, runGit, gitBin = 'git' } = {}) {
  const list = Array.isArray(rawPaths) ? rawPaths : [];
  if (enabled !== true) {
    const lexical = validateManagedPaths({ rawPaths: list, projectRoot, checkFileSystem: false });
    return {
      ok: lexical.ok,
      enabled: false,
      problems: lexical.problems,
      paths: lexical.ok ? lexical.entries.map(entry => entry.canonical) : [],
      repoRoot: null,
      needsInit: false,
    };
  }
  const checked = validateManagedPaths({ rawPaths: list, projectRoot, checkFileSystem: true });
  if (!checked.ok) {
    return { ok: false, enabled: true, problems: checked.problems, paths: checked.entries.map(entry => entry.canonical), repoRoot: null, needsInit: false };
  }
  if (checked.entries.length === 0) {
    return {
      ok: false,
      enabled: true,
      problems: [{ code: 'paths-required', message: '启用 Git 管理时，受管目录至少填一条（相对工程根，每行一条）。' }],
      paths: [],
      repoRoot: null,
      needsInit: false,
    };
  }
  const canonicalPaths = checked.entries.map(entry => entry.canonical);
  const fail = (problems, extra = {}) => ({ ok: false, enabled: true, problems, paths: canonicalPaths, repoRoot: null, needsInit: false, ...extra });
  const run = typeof runGit === 'function' ? runGit : defaultGitRunner({ gitBin });
  const availability = checkGitAvailable(run);
  if (!availability.ok) {
    return fail([{ code: 'git-unavailable', message: `${availability.reason}没有写设置，也没有探测仓库。` }]);
  }
  let realRoot = null;
  try {
    realRoot = realPathOf(projectRoot);
  } catch {
    realRoot = null;
  }
  const problems = [];
  const repoEntries = [];
  const noneEntries = [];
  for (const entry of checked.entries) {
    const cls = classifyEntry(entry, run, realRoot);
    if (cls.kind === 'repo') {
      repoEntries.push({ entry, repoRoot: cls.repoRoot });
    } else if (cls.kind === 'none') {
      noneEntries.push(entry);
    } else if (cls.kind === 'bare') {
      problems.push({ code: 'bare', path: entry.canonical, message: `检测到裸仓库（${entry.canonical}）：第一版只管理普通文件仓库，不处理裸仓库。` });
    } else if (cls.kind === 'git-failed') {
      problems.push({ code: 'git-unavailable', path: entry.canonical, message: `Git 不可用：执行 git 失败（${cls.detail}）；没有写设置。` });
    } else {
      problems.push({ code: 'unreadable', path: entry.canonical, message: `仓库无法读取（${entry.canonical}）：可能已损坏或没有权限（${cls.detail}）；第一版只管理可正常读取的普通文件仓库。` });
    }
  }
  const groups = new Map();
  for (const item of repoEntries) {
    const key = realKey(item.repoRoot);
    if (!groups.has(key)) groups.set(key, { repoRoot: item.repoRoot, entries: [] });
    groups.get(key).entries.push(item.entry);
  }
  for (const group of groups.values()) {
    for (const problem of detectRepoProblems(group.entries, group.repoRoot, run)) {
      if (!problems.some(item => item.message === problem.message)) problems.push(problem);
    }
  }
  if (problems.length > 0) return fail(problems);
  if (groups.size > 1) {
    const detail = [...groups.values()]
      .map(group => `${group.entries.map(entry => entry.canonical).join('、')} 属于仓库「${path.basename(group.repoRoot)}」（${group.repoRoot}）`)
      .join('；');
    return fail([{
      code: 'multi-repo',
      paths: repoEntries.map(item => item.entry.canonical),
      message: `受管路径分属不同仓库，第一版只支持一个仓库：${detail}。请只保留同一个仓库下的目录。`,
    }]);
  }
  if (groups.size === 1) {
    const group = [...groups.values()][0];
    if (noneEntries.length > 0) {
      return fail([{
        code: 'mixed-repo',
        message: `受管路径不在同一个仓库：${group.entries.map(entry => entry.canonical).join('、')} 属于仓库「${path.basename(group.repoRoot)}」（${group.repoRoot}）；${noneEntries.map(entry => entry.canonical).join('、')} 不在任何 Git 仓库里。第一版只支持一个仓库，请把目录放进同一个仓库，或一次只启用一个目录。`,
      }]);
    }
    return { ok: true, enabled: true, problems: [], paths: canonicalPaths, repoRoot: group.repoRoot, needsInit: false };
  }
  if (checked.entries.length === 1) {
    return { ok: true, enabled: true, problems: [], paths: canonicalPaths, repoRoot: null, needsInit: true };
  }
  return fail([{
    code: 'multi-no-repo',
    message: `这些受管路径都不在任何 Git 仓库里：${canonicalPaths.join('、')}。第一版不会自动在父目录或家目录建仓库；请把要纳管的代码放进同一个仓库，或一次只启用一个目录。`,
  }]);
}

/** 分支名：优先读 git 的 HEAD 文件（未提交的新仓库也能拿到 main/master），分离头指针如实标注。 */
function branchOf(runGit, repoRoot) {
  let headFile = path.join(repoRoot, '.git', 'HEAD');
  const located = gitAt(runGit, repoRoot, ['rev-parse', '--git-path', 'HEAD']);
  if (located.status === 0 && located.stdout.trim() !== '') {
    const raw = located.stdout.trim();
    headFile = path.isAbsolute(raw) ? raw : path.resolve(repoRoot, raw);
  }
  try {
    const text = fs.readFileSync(headFile, 'utf8').trim();
    if (text.startsWith('ref: refs/heads/')) return text.slice('ref: refs/heads/'.length).trim();
    if (text.startsWith('ref: ')) return text.slice('ref: '.length).trim();
    if (/^[0-9a-f]{40,64}$/iu.test(text)) return '（分离头指针）';
  } catch {
    // 读不到 HEAD 文件就退回 git 查询
  }
  const abbrev = gitAt(runGit, repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const name = abbrev.status === 0 ? abbrev.stdout.trim() : '';
  if (name === '' || name === 'HEAD') return name === 'HEAD' ? '（分离头指针）' : '（未知）';
  return name;
}

/**
 * 只读 Git 状态探测。
 * - `gitEnabled !== true`：直接回 `{state:'disabled', text:'未启用'}`，一条 git 命令都不执行；
 * - 启用：先校验受管路径/仓库（只读），再取仓库名、分支、HEAD 短哈希、工作区脏净。
 * 全程只调用 `--version / rev-parse / ls-files / status` 只读子命令；不 init、不 add、不 commit、不切分支、不改 hooks。
 * @returns {{ ok:true, state:string, enabled:boolean, text:string, worktreeText:string|null, hint:string|null, repo:object|null, paths:string[] }}
 */
export function gitStatusProbe({ projectRoot, settings, runGit, gitBin = 'git' } = {}) {
  const git = gitSettingsOf(settings);
  if (git.gitEnabled !== true) {
    return { ok: true, state: 'disabled', enabled: false, text: '未启用', worktreeText: null, hint: null, repo: null, paths: [] };
  }
  const run = typeof runGit === 'function' ? runGit : defaultGitRunner({ gitBin });
  let qualified;
  try {
    qualified = qualifyGitSettings({ rawPaths: git.gitManagedPaths, projectRoot, enabled: true, runGit: run });
  } catch (error) {
    return { ok: true, state: 'invalid', enabled: true, text: `配置校验失败：${errorMessage(error)}`, worktreeText: null, hint: null, repo: null, paths: [] };
  }
  if (!qualified.ok) {
    const unavailable = qualified.problems.some(problem => problem.code === 'git-unavailable');
    const messages = qualified.problems.map(problem => problem.message);
    const unavailableText = messages.find(message => message.startsWith('Git ')) ?? messages[0] ?? 'Git 不可用。';
    return {
      ok: true,
      state: unavailable ? 'git-unavailable' : 'invalid',
      enabled: true,
      text: unavailable ? unavailableText : `配置无效：${messages.join('；')}`,
      worktreeText: null,
      hint: null,
      repo: null,
      paths: qualified.paths ?? [],
    };
  }
  if (qualified.needsInit) {
    return {
      ok: true,
      state: 'no-repo',
      enabled: true,
      text: '未找到仓库',
      worktreeText: null,
      hint: `未找到仓库：可在受管目录「${qualified.paths[0]}」内新建仓库并记录基线（初始化由后续 G-2 在用户确认后执行；本步骤只读，不会自动创建仓库）。`,
      repo: null,
      paths: qualified.paths,
    };
  }
  const repoRoot = qualified.repoRoot;
  const name = path.basename(repoRoot);
  const branch = branchOf(run, repoRoot);
  const verify = gitAt(run, repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const hasCommit = verify.status === 0 && verify.stdout.trim() !== '';
  let head = '尚无提交';
  if (hasCommit) {
    const shortResult = gitAt(run, repoRoot, ['rev-parse', '--short', 'HEAD']);
    const short = shortResult.status === 0 ? shortResult.stdout.trim() : '';
    head = short !== '' ? short : verify.stdout.trim().slice(0, 7);
  }
  const status = gitAt(run, repoRoot, ['status', '--porcelain', '-z', '--untracked-files=normal']);
  if (status.error || status.status !== 0) {
    return {
      ok: true,
      state: 'repo-unreadable',
      enabled: true,
      text: `仓库无法读取（${name}）：git status 失败（${shortError(status)}）`,
      worktreeText: null,
      hint: null,
      repo: null,
      paths: qualified.paths,
    };
  }
  const changed = status.stdout.split('\0').filter(item => item !== '');
  const dirty = changed.length > 0;
  const worktreeText = dirty ? '工作区：有未提交改动' : '工作区：干净';
  return {
    ok: true,
    state: 'ready',
    enabled: true,
    text: `仓库：${name} · 分支：${branch} · HEAD：${head}`,
    worktreeText,
    worktree: dirty ? '有未提交改动' : '干净',
    dirty,
    changedCount: changed.length,
    hint: null,
    repo: { name, root: repoRoot, branch, head, hasCommit, dirty },
    paths: qualified.paths,
  };
}

function scanSkipReason(name) {
  const raw = String(name ?? '');
  if (raw === '' || raw.startsWith('.')) return true;
  const key = segmentKey(raw);
  if (key === 'node_modules') return true;
  return GIT_PROTECTED_ROOTS.some(root => segmentKey(root) === key);
}

function positiveLimit(value, fallback, max) {
  if (!Number.isInteger(value) || value <= 0) return fallback;
  return Math.min(value, max);
}

/**
 * 只读候选检测：从工程根向下有限层找可纳管目录（只读文件系统 + 只读 git rev-parse，不写任何东西）。
 *
 * 候选条件：目录内含工程标记文件（GIT_SCAN_MARKERS）或目录自身是 Git 工作树根（含 .git 文件/目录）。
 * 不列为候选：隐藏目录/文件、node_modules、任意一段为 账本/总控/员工资料/归档/.git 的目录、
 * 符号链接/联接点（不跟随）、权限读不到的目录、工程根自身。命中候选后不再向内部继续找（只留最外层）。
 * 路径仍经 canonicalManagedPath + validateManagedPaths 同一套口径复核；仓库归属复用 classifyEntry（只读 rev-parse）。
 * 数量、深度、目录数都有上限；超限只标 truncated/truncatedReasons，不抛异常。
 * @returns {{ ok:boolean, code?:string, message:string, projectRoot?:string, candidates:Array, truncated:boolean,
 *   truncatedReasons:string[], scannedDirs:number, unreadableDirs:number, limits:object }}
 */
export function scanGitCandidates({
  projectRoot,
  maxDepth = GIT_SCAN_MAX_DEPTH,
  maxCandidates = GIT_SCAN_MAX_CANDIDATES,
  maxDirs = GIT_SCAN_MAX_DIRS,
  runGit,
  gitBin = 'git',
} = {}) {
  const depthLimit = positiveLimit(maxDepth, GIT_SCAN_MAX_DEPTH, 32);
  const candidateLimit = positiveLimit(maxCandidates, GIT_SCAN_MAX_CANDIDATES, 1000);
  const dirLimit = positiveLimit(maxDirs, GIT_SCAN_MAX_DIRS, 50000);
  const limits = { maxDepth: depthLimit, maxCandidates: candidateLimit, maxDirs: dirLimit };
  const empty = (code, message) => ({
    ok: false, code, message, candidates: [], truncated: false, truncatedReasons: [],
    scannedDirs: 0, unreadableDirs: 0, limits,
  });
  if (typeof projectRoot !== 'string' || projectRoot.trim() === '') {
    return empty('project-root', '缺少工程根 projectRoot，无法检测候选目录。');
  }
  let realRoot = null;
  try {
    if (!fs.statSync(projectRoot).isDirectory()) throw new Error('不是目录');
    realRoot = realPathOf(projectRoot);
  } catch {
    return empty('project-root', `工程根不存在或不是目录：${projectRoot}`);
  }
  const run = typeof runGit === 'function' ? runGit : defaultGitRunner({ gitBin });
  const candidates = [];
  const truncatedReasons = [];
  const addReason = reason => {
    if (!truncatedReasons.includes(reason)) truncatedReasons.push(reason);
  };
  let scannedDirs = 0;
  let unreadableDirs = 0;
  const queue = [{ dir: realRoot, rel: '', depth: 0 }];
  let cursor = 0;
  let stopped = false;
  while (cursor < queue.length && stopped !== true) {
    if (scannedDirs >= dirLimit) {
      addReason('directories');
      break;
    }
    const current = queue[cursor];
    cursor += 1;
    scannedDirs += 1;
    let entries = [];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      unreadableDirs += 1;
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : (a.name > b.name ? 1 : 0)));
    const markers = [];
    let hasGit = false;
    const childDirs = [];
    for (const item of entries) {
      const name = String(item.name ?? '');
      const full = path.join(current.dir, name);
      let stat = null;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      const nameKey = segmentKey(name);
      if (stat.isDirectory()) {
        if (current.depth >= 1 && nameKey === '.git') hasGit = true;
        if (scanSkipReason(name)) continue;
        childDirs.push({ name, rel: current.rel === '' ? name : `${current.rel}/${name}` });
        continue;
      }
      if (current.depth < 1 || !stat.isFile()) continue;
      if (nameKey === '.git') {
        hasGit = true;
        continue;
      }
      const marker = GIT_SCAN_MARKER_BY_KEY.get(nameKey);
      if (marker !== undefined && !markers.includes(marker)) markers.push(marker);
    }
    const orderedMarkers = GIT_SCAN_MARKERS.filter(name => markers.includes(name));
    const looksCandidate = current.depth >= 1 && (orderedMarkers.length > 0 || hasGit);
    let accepted = false;
    if (looksCandidate) {
      const lexical = canonicalManagedPath(current.rel);
      if (lexical.ok) {
        const checked = validateManagedPaths({
          rawPaths: [current.rel], projectRoot: realRoot, checkFileSystem: true,
        });
        if (checked.ok && checked.entries.length === 1) {
          if (candidates.length >= candidateLimit) {
            addReason('candidates');
            stopped = true;
            break;
          }
          const entry = checked.entries[0];
          let repoStatus = 'none';
          let inGitRepo = false;
          let repoRoot = null;
          let repoName = null;
          try {
            const cls = classifyEntry(entry, run, realRoot);
            repoStatus = cls.kind;
            if (cls.kind === 'repo') {
              inGitRepo = true;
              repoRoot = cls.repoRoot;
              repoName = path.basename(cls.repoRoot);
            }
          } catch {
            repoStatus = 'git-failed';
          }
          const evidence = orderedMarkers.slice();
          if (hasGit) evidence.push('.git');
          candidates.push({
            path: current.rel,
            markers: orderedMarkers,
            hasGit,
            evidence,
            inGitRepo,
            repoRoot,
            repoName,
            repoStatus,
          });
          accepted = true;
        }
      }
    }
    if (accepted) continue; // 只保留最外层：命中候选后不再向内部找
    if (childDirs.length > 0) {
      if (current.depth >= depthLimit) {
        addReason('depth');
        continue;
      }
      for (const child of childDirs) {
        queue.push({ dir: path.join(current.dir, child.name), rel: child.rel, depth: current.depth + 1 });
      }
    }
  }
  candidates.sort((a, b) => (a.path < b.path ? -1 : (a.path > b.path ? 1 : 0)));
  const truncated = truncatedReasons.length > 0;
  const message = candidates.length === 0
    ? '没有检测到可纳管的目录：工程根下未找到含 package.json 等工程标记或 .git 的目录。'
    : '';
  return {
    ok: true,
    projectRoot,
    candidates,
    truncated,
    truncatedReasons,
    scannedDirs,
    unreadableDirs,
    limits,
    message,
  };
}
