/**
 * Git 命令执行器：只接收参数数组，shell:false；在启动前按子命令白名单拦截危险操作。
 * 第一版没有 push / remote / fetch / reset / clean / checkout / rebase / filter / amend / force。
 */
import { spawnSync } from 'node:child_process';

export const PLUGIN_NAME = 'DSH 总控';
export const PLUGIN_EMAIL = 'orchestrator@dsh.local';
export const DEFAULT_TIMEOUT_MS = 30000;

/** 允许第一版 G-2 使用的只读或受控写子命令。 */
export const ALLOWED_SUBCOMMANDS = Object.freeze(new Set([
  '--version', 'status', 'rev-parse', 'init', 'symbolic-ref', 'read-tree', 'write-tree',
  'add', 'commit', 'log', 'show', 'ls-tree', 'ls-files', 'diff', 'restore', 'cat-file',
  'hash-object', 'merge-base', 'rev-list', 'diff-tree',
]));

function lower(value) {
  return String(value).toLowerCase();
}

/**
 * 启动前静态拦截：参数数组里出现危险子命令/开关立即抛错，绝不启动子进程。
 * 这不是提交后的日志审计，而是代码层的硬闸。
 */
export function assertSafeGitArgs(args) {
  if (!Array.isArray(args)) throw Object.assign(new Error('Git 参数必须是数组。'), { code: 'unsafe_git_command' });
  const all = args.map(lower);
  for (const arg of all) {
    if (arg === '--hard' || arg === '--force' || arg === '-f' || arg === '--amend'
      || arg === '--no-verify' || arg === '--mirror' || arg === '--rebase'
      || arg.startsWith('--force-with-lease')) {
      throw Object.assign(new Error(`拒绝执行危险 Git 参数：${arg}`), { code: 'unsafe_git_command' });
    }
  }
  let command = null;
  let restoreStaged = false;
  if (args.length === 1 && String(args[0]) === '--version') {
    command = '--version';
  }
  for (let index = 0; index < args.length; index += 1) {
    if (command !== null) break;
    const arg = String(args[index]);
    if (arg === '-C' || arg === '-c' || arg === '--git-dir' || arg === '--work-tree' || arg === '--namespace') {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    command = lower(arg);
    if (command === 'restore' && args.slice(index + 1).some(item => lower(item) === '--staged' || lower(item) === '-s')) {
      restoreStaged = true;
    }
    break;
  }
  if (command === null || !ALLOWED_SUBCOMMANDS.has(command)) {
    throw Object.assign(new Error(`第一版拒绝 Git 子命令：${command ?? '（没有可识别的子命令）'}`), { code: 'unsafe_git_command' });
  }
  if (restoreStaged) {
    throw Object.assign(new Error('回退只允许恢复工作树，不能恢复暂存区。'), { code: 'unsafe_git_command' });
  }
}

/**
 * 默认进程执行器：gitBin 可为 PATH 中的 git 或显式路径；环境从 process.env 继承，
 * 允许调用方传临时 GIT_INDEX_FILE。绝不修改全局/仓库配置、hooks 或远端。
 */
export function spawnGit({ gitBin = 'git' } = {}) {
  const bin = typeof gitBin === 'string' && gitBin.trim() !== '' ? gitBin.trim() : 'git';
  return (args, options = {}) => {
    const timeout = Number.isFinite(options.timeout) && options.timeout > 0 ? options.timeout : DEFAULT_TIMEOUT_MS;
    const result = spawnSync(bin, args, {
      cwd: options.cwd,
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_OPTIONAL_LOCKS: '0',
        GIT_TERMINAL_PROMPT: '0',
        ...(options.env ?? {}),
      },
    });
    return {
      status: typeof result.status === 'number' ? result.status : null,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      error: result.error ?? null,
    };
  };
}

/** 给注入的执行器统一套上安全闸；返回结果规整为 {status,stdout,stderr,error}。 */
export function guardedRunner(runner, { gitBin = 'git' } = {}) {
  if (typeof runner !== 'function') return guardedRunner(spawnGit({ gitBin }));
  return (args, options = {}) => {
    assertSafeGitArgs(args);
    const result = runner(args, options) ?? {};
    if (typeof result.stdout !== 'string' || typeof result.stderr !== 'string') {
      // 兼容持有 Buffer 的执行器。
      if (Buffer.isBuffer(result.stdout)) result.stdout = result.stdout.toString('utf8');
      if (Buffer.isBuffer(result.stderr)) result.stderr = result.stderr.toString('utf8');
    }
    return {
      status: typeof result.status === 'number' ? result.status : null,
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      error: result.error ?? null,
    };
  };
}

export function firstLine(text) {
  return String(text ?? '').split(/\r?\n/u).map(line => line.trim()).find(line => line !== '') ?? '';
}

export function shortGitError(result) {
  if (result?.error) return result.error.message ?? String(result.error);
  const line = firstLine(result?.stderr);
  return line !== '' ? line : `退出码 ${String(result?.status)}`;
}

/** 跑一条 git，不自动抛错；调用方按 status 判分支。 */
export function git(run, repoRoot, argv, options = {}) {
  const args = ['-C', repoRoot, ...argv];
  return run(args, options);
}

/** 跑一条 git，非零退出则抛出带原始 stderr 的错误。 */
export function gitOk(run, repoRoot, argv, options = {}) {
  const result = git(run, repoRoot, argv, options);
  if (result.error) {
    const error = new Error(`无法启动 git：${result.error.message ?? String(result.error)}`);
    error.code = result.error.code === 'ENOENT' ? 'git_unavailable' : 'git_failed';
    error.result = result;
    throw error;
  }
  if (result.status !== 0) {
    const error = new Error(`git ${argv[0]} 失败：${shortGitError(result)}`);
    error.code = 'git_failed';
    error.result = result;
    throw error;
  }
  return result;
}

/** 检查 git --version，返回 {ok,version} 或中文错误。 */
export function checkGit(run) {
  let result;
  try {
    result = run(['--version']);
  } catch (error) {
    return { ok: false, code: 'git_unavailable', message: `Git 不可用：${error.message ?? String(error)}` };
  }
  if (result.error) {
    return { ok: false, code: 'git_unavailable', message: `Git 不可用：${result.error.message ?? String(result.error)}` };
  }
  if (result.status !== 0) return { ok: false, code: 'git_unavailable', message: `Git 不可用：${shortGitError(result)}` };
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/u.exec(result.stdout);
  if (!match) return { ok: false, code: 'git_unavailable', message: 'Git 不可用：无法识别 git --version 输出。' };
  const version = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  const min = [2, 28, 0];
  for (let index = 0; index < 3; index += 1) {
    if (version[index] === min[index]) continue;
    if (version[index] < min[index]) {
      return { ok: false, code: 'git_too_old', message: `Git 版本过旧：当前 ${version.join('.')}，需要 2.28.0 及以上。` };
    }
    break;
  }
  return { ok: true, version: version.join('.'), raw: result.stdout.trim() };
}

/** 插件自己的提交身份只经命令行 -c 临时传入；不写全局、仓库配置。 */
export function identityArgs() {
  return ['-c', `user.name=${PLUGIN_NAME}`, '-c', `user.email=${PLUGIN_EMAIL}`, '-c', 'commit.gpgsign=false'];
}
