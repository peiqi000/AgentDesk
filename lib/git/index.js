/**
 * @local/dsh-git Host 入口：注册总控专用的 git_status / git_begin / git_accept / git_rollback。
 * 模块加载不探测 Git；只有总控身份与开关都通过后，调用对应核心函数。
 */
import path from 'node:path';
import { prepareCall, callerOf, readGitSettings, resolveCaller, defaultRegistryFile, defaultSettingsFile } from './guard.js';
import { guardedRunner, spawnGit } from './runner.js';
import { onServerSettingsChanged } from '../common/容量设置.js';
import {
  gitStatus, gitBegin, gitAccept, gitRollback, baselinePreview, initializeBaseline,
} from './engine.js';

export const name = 'dsh-git';
export const inject = ['tools'];

export const TOOL_NAMES = Object.freeze(['git_status', 'git_begin', 'git_accept', 'git_rollback']);

const COMMON = '仅由本项目账本登记的总控会话调用；第一版只做验收点提交；不推送、不自动改写历史、绝不改写历史；员工与普通/商讨窗不可用。';

export const TOOL_DESCRIPTIONS = Object.freeze({
  git_status: `git_status：只读查看 Git 管理开关、仓库/分支/HEAD、首次基线与各环节验收/回退事实。${COMMON}`,
  git_begin: `git_begin：在验收前为本环节记首个基线提交（当前 HEAD），幂等且不切分支、不写工作区。${COMMON}`,
  git_accept: `git_accept：验收通过后由总控提交本环节 files 的当前内容（含新增/修改/删除），只走路径限定临时索引、运行仓库 hooks；同回执幂等，不推进账本状态，成功后由总控另行记账。${COMMON}`,
  git_rollback: `git_rollback：退回本环节文件到基线；已验收按 Git记录清单，未验收须显式 files；后续提交/用户改动冲突时整体拒绝，不删新建文件而是移入本环节待删除。${COMMON}`,
});

function define(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: options.execute,
  };
}

function objectParameters(properties, required = []) {
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

const stageId = { type: 'string', description: '账本环节编号，例如 P182。' };
const fileList = { type: 'array', items: { type: 'string' }, description: '真实改动文件的绝对路径或相对路径（相对工程根或仓库根）。' };

function safeCall(ctxName, work) {
  try {
    return work();
  } catch (error) {
    return {
      ok: false,
      code: typeof error?.code === 'string' ? error.code : 'git_tool_failed',
      message: `${ctxName} 执行失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 注册四工具。config 可覆盖 registryFile / settingsFile；deps 可在测试注入 gitRunner / clock / beforeRecordWrite。
 */
export function apply(ctx, config = {}, deps = {}) {
  const registryFile = config?.registryFile || defaultRegistryFile();
  const settingsFile = config?.settingsFile || defaultSettingsFile();
  const runner = guardedRunner(
    typeof deps?.gitRunner === 'function' ? deps.gitRunner : (typeof config?.gitRunner === 'function' ? config.gitRunner : spawnGit({ gitBin: config?.gitBin || 'git' })),
    { gitBin: config?.gitBin || 'git' },
  );

  const run = (toolName, args, exec) => safeCall(toolName, () => {
    const who = callerOf(exec);
    const caller = prepareCall({ ...who, registryFile, settingsFile });
    if (!caller.ok) return caller;
    const options = { run: runner, clock: deps.clock, beforeRecordWrite: deps.beforeRecordWrite };
    if (toolName === 'git_status') return gitStatus(caller, options);
    if (toolName === 'git_begin') return gitBegin(caller, args ?? {}, options);
    if (toolName === 'git_accept') return gitAccept(caller, args ?? {}, options);
    return gitRollback(caller, args ?? {}, options);
  });

  const definitions = [
    define({
      name: 'git_status',
      description: TOOL_DESCRIPTIONS.git_status,
      parameters: objectParameters({}),
      execute(args, exec) { return run('git_status', args, exec); },
    }),
    define({
      name: 'git_begin',
      description: TOOL_DESCRIPTIONS.git_begin,
      parameters: objectParameters({ stageId }, ['stageId']),
      execute(args, exec) { return run('git_begin', args, exec); },
    }),
    define({
      name: 'git_accept',
      description: TOOL_DESCRIPTIONS.git_accept,
      parameters: objectParameters({
        stageId,
        receiptPath: { type: 'string', description: '该环节回执文件的路径（绝对或相对工程根）；工具读取并计算 SHA-256。' },
        files: fileList,
        summary: { type: 'string', description: '可选：提交第一行中文摘要，最多 50 字；省略时用“环节编号 + 账本环节名称”。' },
      }, ['stageId', 'receiptPath', 'files']),
      execute(args, exec) { return run('git_accept', args, exec); },
    }),
    define({
      name: 'git_rollback',
      description: TOOL_DESCRIPTIONS.git_rollback,
      parameters: objectParameters({
        stageId,
        files: { ...fileList, description: '可选；已验收时只按记录清单，传入也必须一致。未验收且无记录清单时必填，且须从回执/改动清单核对。' },
        reason: { type: 'string', description: '可选：回退原因/说明，写入 Git记录。' },
      }, ['stageId']),
      execute(args, exec) { return run('git_rollback', args, exec); },
    }),
  ];

  // P302：工具可见性随有效 Git 开关动态切换。保存 register 返回的 disposer，幂等注册/注销。
  let disposers = [];
  let registered = false;

  const deactivate = () => {
    const current = disposers;
    disposers = [];
    registered = false;
    for (let index = current.length - 1; index >= 0; index -= 1) {
      try {
        if (typeof current[index] === 'function') current[index]();
      } catch {
        // 单个 disposer 失败不抛出宿主
      }
    }
  };

  const registerTools = () => {
    if (registered) return true;
    if (typeof ctx?.tools?.register !== 'function') return false;
    const next = [];
    try {
      for (const definition of definitions) next.push(ctx.tools.register(definition));
    } catch {
      for (let index = next.length - 1; index >= 0; index -= 1) {
        try {
          if (typeof next[index] === 'function') next[index]();
        } catch {
          // 回滚清理失败不掩盖注册失败
        }
      }
      disposers = [];
      registered = false;
      return false;
    }
    disposers = next;
    registered = true;
    return true;
  };

  const syncVisibility = () => {
    let enabled = false;
    try {
      enabled = readGitSettings({ settingsFile }).ok === true;
    } catch {
      enabled = false;
    }
    try {
      if (enabled) return registerTools();
      deactivate();
      return false;
    } catch {
      try { deactivate(); } catch { /* 隐藏失败也不抛出宿主 */ }
      return false;
    }
  };

  const sameSettingsFile = (file) => {
    if (typeof file !== 'string' || file.trim() === '') return false;
    try {
      const left = path.resolve(file);
      const right = path.resolve(settingsFile);
      return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
    } catch {
      return file === settingsFile;
    }
  };

  let offSettings = null;
  let offAgent = null;
  try {
    offSettings = onServerSettingsChanged((payload) => {
      if (payload && typeof payload.file === 'string' && payload.file.trim() !== '' && !sameSettingsFile(payload.file)) return;
      syncVisibility();
    });
  } catch {
    offSettings = null;
  }
  try {
    if (typeof ctx?.on === 'function') {
      const off = ctx.on('agent/created', () => { syncVisibility(); });
      if (typeof off === 'function') offAgent = off;
    }
  } catch {
    offAgent = null;
  }

  syncVisibility();

  const cleanup = () => {
    if (typeof offSettings === 'function') {
      try { offSettings(); } catch { /* 忽略取消订阅失败 */ }
    }
    offSettings = null;
    if (typeof offAgent === 'function') {
      try { offAgent(); } catch { /* 忽略取消监听失败 */ }
    }
    offAgent = null;
    deactivate();
  };

  try {
    if (typeof ctx?.effect === 'function') ctx.effect(() => cleanup, 'dsh-git: tool visibility lifecycle');
  } catch {
    // 宿主没有 effect 或注册失败：不阻断加载
  }

  return {
    registerTools,
    deactivate,
    syncVisibility,
    cleanup,
    toolNames: () => (registered ? [...TOOL_NAMES] : []),
  };
}

export {
  gitStatus, gitBegin, gitAccept, gitRollback, baselinePreview, initializeBaseline,
  prepareCall, readGitSettings, resolveCaller, defaultRegistryFile, defaultSettingsFile,
};
export { guardedRunner, spawnGit, assertSafeGitArgs, ALLOWED_SUBCOMMANDS } from './runner.js';
export { readRecord, writeRecordAtomic, RECORD_VERSION } from './record.js';
export { normalizeRequestedFiles, managedRepoRelPaths, pendingDeleteTarget, isoLocal, sha256File } from './paths.js';
export { readGitSummary, runSummaryCli, RECENT_LIMIT } from './summary.js';
