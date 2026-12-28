/**
 * P305（方案 #33）：系统提示装配的共享只读上下文。
 *
 * 一次同步装配内（同一 sessionId + 规范化 cwd + 会话头预设 + 登记表/设置路径），
 * 三个提示段共享同一份 `PromptContext`：登记表、账本、要求、目标、计划、挂账、设置、
 * 插件契约与适配记录都只在首次需要时读盘一次，身份只解析一次，各段只做纯渲染；
 * 同步调用链结束后由微任务自动丢弃，不建进程级单例，不跨会话/跨项目/跨轮复用。
 *
 * 新鲜度：没有跨装配文件缓存，每次装配从磁盘取当前版本；同大小同 mtime 替换在下一装配可见。
 * 当前装配内不热改：装配中途改文件只影响下一装配。
 * `invalidatePromptContext(files?)` 是写成功后的统一失效入口：只记失效序号，不篡改正在求值的快照；
 * 由于每次装配都现读，下一装配自然读到新值。
 *
 * 坏/缺文件：每个快照都带 `status: 'ok' | 'missing' | 'broken'` 与 stamp，绝不把坏文件伪装成空表；
 * 异常与缺失同时记入 `diagnostics`。不写任何文件，不修改入参，不调用任何写脚本。
 */

import fs from 'node:fs';
import path from 'node:path';
import { nonEmpty, normalizePath, readRegistry } from './project-context.js';
import { resolveWindowIdentity } from './window-identity.js';
import { resolveCapacity } from './容量设置.js';
import { normalizeGoalTree } from '../board/panorama/contract.js';
import {
  ADAPTER_FILE_NAME,
  readAdapterFile,
  readPluginContract,
} from '../switch/plugin-contract.js';

/** 上下文标记：供各段识别传入的是 PromptContext 还是普通 options。 */
export const PROMPT_CONTEXT_FLAG = true;

/** 同一同步调用链内的装配租约：key -> PromptContext，微任务里释放。 */
const activeContexts = new Map();

/** 失效入口的最近一次记录（只读观测，不影响生产语义）。 */
let invalidationSerial = 0;
let lastInvalidation = { serial: 0, files: [], at: 0 };

function stampOf(stat) {
  return {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    ino: typeof stat.ino === 'number' ? stat.ino : Number(stat.ino) || 0,
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error) {
  return String(error?.message ?? error ?? '');
}

/**
 * 读一个 JSON 文件快照：stat 一次、读一次、解析一次。
 * status: ok | missing | broken（读失败或坏 JSON / 顶层非数组由调用方按需再判）。
 */
function readJsonSnapshot(file) {
  if (typeof file !== 'string' || file === '') {
    return { path: '', status: 'missing', value: null, stamp: null, error: '' };
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      return { path: file, status: 'missing', value: null, stamp: null, error: '' };
    }
    return { path: file, status: 'broken', value: null, stamp: null, error: messageOf(error) };
  }
  const stamp = stampOf(stat);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    return { path: file, status: 'broken', value: null, stamp, error: messageOf(error) };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { path: file, status: 'broken', value: null, stamp, error: messageOf(error) };
  }
  return { path: file, status: 'ok', value, stamp, error: '' };
}

function readRegistrySnapshot(file, readRegistryImpl) {
  if (typeof file !== 'string' || file === '') {
    return {
      path: '',
      status: 'missing',
      value: { file: '', 默认根: null, 项目: [], ok: false, reason: 'missing' },
      stamp: null,
      error: '',
    };
  }
  let stat = null;
  let statError = null;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    statError = error;
  }
  if (statError !== null && statError?.code !== 'ENOENT' && statError?.code !== 'ENOTDIR') {
    return {
      path: file,
      status: 'broken',
      value: { file, 默认根: null, 项目: [], ok: false, reason: 'broken' },
      stamp: null,
      error: messageOf(statError),
    };
  }
  const canonical = readRegistryImpl(file);
  const status = canonical?.reason === 'missing'
    ? 'missing'
    : (canonical?.reason === 'broken' ? 'broken' : 'ok');
  return {
    path: file,
    status,
    value: canonical,
    stamp: stat === null ? null : stampOf(stat),
    error: status === 'ok' ? '' : String(canonical?.reason ?? ''),
  };
}

function defaultSettingsValue() {
  return {
    settings: { fullAutopilot: false, allowWorkerSkills: false },
    capacity: resolveCapacity(null, { corrupt: false }),
    corrupt: false,
    exists: false,
  };
}

function readSettingsLocal(file, snapshot) {
  if (snapshot.status === 'missing') return defaultSettingsValue();
  if (snapshot.status !== 'ok' || !isPlainObject(snapshot.value)) {
    return {
      settings: { fullAutopilot: false, allowWorkerSkills: false },
      capacity: resolveCapacity(null, { corrupt: true }),
      corrupt: true,
      exists: true,
    };
  }
  return {
    settings: {
      fullAutopilot: snapshot.value.fullAutopilot === true,
      allowWorkerSkills: snapshot.value.allowWorkerSkills === true,
    },
    capacity: resolveCapacity(snapshot.value, { corrupt: false }),
    corrupt: false,
    exists: true,
  };
}

/** 按会话读取当前一轮的会话头预设：活会话服务优先，其次 agent 会话头，都无则空串。 */
function presetFromSessions(scope, sessionId) {
  try {
    const sessions = typeof scope?.get === 'function' ? scope.get('sessions') : undefined;
    const session = sessions?.get?.(sessionId);
    if (session === undefined || session === null) return null;
    return typeof session.header?.agentPreset === 'string' ? session.header.agentPreset.trim() : '';
  } catch {
    return null;
  }
}

/**
 * 三个提示段共用的本窗预设解析（保证键一致、不跨受众串快照）。
 * @param agent 宿主 agent（session.header.agentPreset / ctx）
 * @param pluginCtx 插件上下文（用于回退查 sessions 服务）
 * @param sessionId 会话 id
 * @returns 预设名（去首尾空白），读不到为空串
 */
export function windowPresetOf(agent, pluginCtx, sessionId) {
  const sid = nonEmpty(sessionId);
  const live = presetFromSessions(pluginCtx, sid) ?? presetFromSessions(agent?.ctx, sid);
  if (live !== null) return live;
  return nonEmpty(agent?.session?.header?.agentPreset);
}

function contextKeyOf(scope) {
  return [
    scope.sessionId,
    normalizePath(scope.cwd),
    scope.headerPreset,
    normalizePath(scope.registryFile),
    normalizePath(scope.settingsFile),
    normalizePath(scope.settingsLogFile),
    normalizePath(scope.projectRoot),
    normalizePath(scope.ledgerFile),
  ].join('\u0000');
}

/**
 * 每装配/每会话返回同一 PromptContext；同一同步调用链内后续段复用，
 * 同步调用链结束后由微任务丢弃。宿主若异步分次调用各段，各自建上下文（不混版本）。
 * @param options { sessionId, cwd, headerPreset?, registryFile?, settingsFile?, settingsLogFile?,
 *   settingsPaths?, settingsReader?, projectRoot?, ledgerFile? }
 */
export function promptContextForWindow(options = {}) {
  const scope = {
    sessionId: nonEmpty(options.sessionId),
    cwd: nonEmpty(options.cwd),
    headerPreset: nonEmpty(options.headerPreset ?? options.preset),
    registryFile: nonEmpty(options.registryFile),
    settingsFile: nonEmpty(options.settingsFile ?? options.settingsPaths?.file),
    settingsLogFile: nonEmpty(options.settingsLogFile ?? options.settingsPaths?.log),
    projectRoot: nonEmpty(options.projectRoot),
    ledgerFile: nonEmpty(options.ledgerFile),
  };
  const key = contextKeyOf(scope);
  const existing = activeContexts.get(key);
  if (existing !== undefined) return existing;
  const context = createPromptContext({ ...scope, settingsReader: options.settingsReader });
  activeContexts.set(key, context);
  const release = () => {
    if (activeContexts.get(key) === context) activeContexts.delete(key);
  };
  if (typeof queueMicrotask === 'function') queueMicrotask(release);
  else Promise.resolve().then(release);
  return context;
}

/**
 * 创建一个独立的只读 PromptContext（不进入装配租约；供 promptContextForWindow 与测试辅助用）。
 * @param options scope 字段 + settingsReader(file, logFile)（缺省按内建口径读设置）
 */
export function createPromptContext(options = {}) {
  const scope = {
    sessionId: nonEmpty(options.sessionId),
    cwd: nonEmpty(options.cwd),
    headerPreset: nonEmpty(options.headerPreset ?? options.preset),
    registryFile: nonEmpty(options.registryFile),
    settingsFile: nonEmpty(options.settingsFile ?? options.settingsPaths?.file),
    settingsLogFile: nonEmpty(options.settingsLogFile ?? options.settingsPaths?.log),
    projectRoot: nonEmpty(options.projectRoot),
    ledgerFile: nonEmpty(options.ledgerFile),
  };
  const settingsReader = typeof options.settingsReader === 'function' ? options.settingsReader : null;
  const diagnostics = [];
  const memo = new Map();

  const remember = (key, build) => {
    if (memo.has(key)) return memo.get(key);
    const value = build();
    memo.set(key, value);
    return value;
  };
  const diagnose = (entry) => {
    const exists = diagnostics.some(item => item.segment === entry.segment && item.path === entry.path
      && item.status === entry.status && item.code === entry.code);
    if (!exists) diagnostics.push(entry);
  };
  const statusLabel = status => (status === 'missing' ? '缺失' : '损坏');

  const registry = () => remember('registry', () => {
    const snap = readRegistrySnapshot(scope.registryFile, readRegistry);
    if (scope.registryFile !== '' && snap.status !== 'ok') {
      diagnose({
        path: snap.path,
        segment: 'registry',
        status: snap.status,
        code: `registry_${snap.status}`,
        message: `登记表${statusLabel(snap.status)}${snap.error === '' ? '' : `：${snap.error}`}`,
      });
    }
    return snap;
  });

  const ledger = (file) => {
    const raw = nonEmpty(file);
    return remember(`ledger:${normalizePath(raw)}`, () => {
      const snap = readJsonSnapshot(raw);
      const out = {
        path: raw,
        status: snap.status,
        value: snap.status === 'ok' ? snap.value : null,
        stamp: snap.stamp,
        error: snap.error,
      };
      if (raw !== '' && out.status !== 'ok') {
        diagnose({
          path: raw,
          segment: 'ledger',
          status: out.status,
          code: `ledger_${out.status}`,
          message: `账本${statusLabel(out.status)}${out.error === '' ? '' : `：${out.error}`}`,
        });
      }
      return out;
    });
  };

  const identity = () => remember('identity', () => {
    const reg = registry();
    return resolveWindowIdentity({
      registry: reg.value,
      ...(scope.registryFile === '' ? {} : { registryFile: scope.registryFile }),
      sessionId: scope.sessionId,
      cwd: scope.cwd,
      headerPreset: scope.headerPreset,
      ...(scope.projectRoot === '' ? {} : { projectRoot: scope.projectRoot }),
      ...(scope.ledgerFile === '' ? {} : { ledgerFile: scope.ledgerFile }),
      loadLedger: (file) => {
        const snap = ledger(file);
        return {
          status: snap.status === 'ok' ? 'ok' : (snap.status === 'missing' ? 'missing' : 'unreadable'),
          value: snap.value,
        };
      },
    });
  });

  /** 身份无法确认（登记表/账本缺失或损坏）时返回缺口信息；否则 null。 */
  const identityGap = () => {
    if (scope.registryFile !== '') {
      const reg = registry();
      if (reg.status === 'missing' || reg.status === 'broken') {
        return { kind: 'registry', file: scope.registryFile, status: reg.status };
      }
    }
    const resolved = identity();
    const reason = typeof resolved?.reason === 'string' ? resolved.reason : '';
    const matched = /^ledger_(missing|unreadable|broken)$/u.exec(reason);
    if (matched !== null && resolved?.ok !== true) {
      const file = nonEmpty(resolved.ledgerFile) || nonEmpty(resolved.project?.['账本']);
      return { kind: 'ledger', file, status: matched[1] === 'missing' ? 'missing' : 'broken' };
    }
    return null;
  };

  const projectLedgerFile = () => {
    const resolved = identity();
    return nonEmpty(resolved?.project?.['账本']) || scope.ledgerFile;
  };

  const settings = () => remember('settings', () => {
    const file = scope.settingsFile;
    if (file === '') {
      return { path: '', status: 'missing', value: defaultSettingsValue(), stamp: null, error: '' };
    }
    let stat = null;
    let statError = null;
    let value;
    if (settingsReader !== null) {
      try {
        stat = fs.statSync(file);
      } catch (error) {
        statError = error;
      }
      try {
        value = settingsReader(file, scope.settingsLogFile === '' ? `${file}.log` : scope.settingsLogFile);
      } catch (error) {
        value = defaultSettingsValue();
      }
    } else {
      const raw = readJsonSnapshot(file);
      value = readSettingsLocal(file, raw);
      if (raw.status === 'missing') {
        statError = Object.assign(new Error('missing'), { code: 'ENOENT' });
      } else if (raw.status === 'broken') {
        statError = Object.assign(new Error(raw.error || 'broken'), { code: 'EINVAL' });
      } else {
        stat = { size: raw.stamp?.size, mtimeMs: raw.stamp?.mtimeMs, ctimeMs: raw.stamp?.ctimeMs, ino: raw.stamp?.ino };
      }
    }
    const exists = value?.exists === true;
    let status = 'ok';
    if (!exists) status = statError !== null && statError?.code !== 'ENOENT' && statError?.code !== 'ENOTDIR'
      ? 'broken'
      : 'missing';
    else if (value?.corrupt === true) status = 'broken';
    if (statError !== null && statError?.code !== 'ENOENT' && statError?.code !== 'ENOTDIR') status = 'broken';
    const out = {
      path: file,
      status,
      value,
      stamp: stat === null || stat?.size === undefined ? null : {
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        ino: typeof stat.ino === 'number' ? stat.ino : Number(stat.ino) || 0,
      },
      error: status === 'broken' ? String(value?.error ?? statError?.message ?? '设置文件损坏').slice(0, 200) : '',
    };
    if (status === 'broken') {
      diagnose({
        path: file,
        segment: 'settings',
        status,
        code: 'settings_broken',
        message: `设置文件损坏，本轮按内建默认：${out.error}`,
      });
    }
    return out;
  });

  const requirementsFile = () => {
    const ledgerFile = projectLedgerFile();
    if (ledgerFile === '') return '';
    return path.join(path.dirname(ledgerFile), '要求.json');
  };

  const requirements = () => remember('requirements', () => {
    const file = requirementsFile();
    if (file === '') return { path: '', status: 'missing', value: null, stamp: null, error: '' };
    const snap = readJsonSnapshot(file);
    let status = snap.status;
    let value = snap.value;
    let error = snap.error;
    if (status === 'ok' && !Array.isArray(value)) {
      status = 'broken';
      value = null;
      error = '顶层不是数组';
    }
    if (status !== 'ok') value = null;
    const out = { path: file, status, value, stamp: snap.stamp, error };
    if (status !== 'ok') {
      diagnose({
        path: file,
        segment: 'requirements',
        status,
        code: `requirements_${status}`,
        message: `要求文件${statusLabel(status)}${error === '' ? '' : `：${error}`}`,
      });
    }
    return out;
  });

  const jsonArray = (key, fileName, segment) => remember(key, () => {
    const ledgerFile = projectLedgerFile();
    if (ledgerFile === '') {
      return { path: '', status: 'missing', value: null, stamp: null, error: '' };
    }
    const file = path.join(path.dirname(ledgerFile), fileName);
    const snap = readJsonSnapshot(file);
    let status = snap.status;
    let value = snap.value;
    let error = snap.error;
    if (status === 'ok' && !Array.isArray(value)) {
      status = 'broken';
      value = null;
      error = '顶层不是数组';
    }
    const out = { path: file, status, value: status === 'ok' ? value : null, stamp: snap.stamp, error };
    if (status === 'broken') {
      diagnose({
        path: file,
        segment,
        status,
        code: `${segment}_broken`,
        message: `${fileName} 损坏${error === '' ? '' : `：${error}`}`,
      });
    }
    return out;
  });

  const goals = () => remember('goals', () => {
    const ledgerFile = projectLedgerFile();
    if (ledgerFile === '') {
      return { path: '', status: 'missing', value: null, stamp: null, error: '', tree: null };
    }
    const file = path.join(path.dirname(ledgerFile), '目标树.json');
    const snap = readJsonSnapshot(file);
    if (snap.status !== 'ok') {
      const out = { path: file, status: snap.status, value: null, stamp: snap.stamp, error: snap.error, tree: null };
      if (snap.status === 'broken') {
        diagnose({
          path: file,
          segment: 'goals',
          status: 'broken',
          code: 'goals_broken',
          message: `目标树损坏${snap.error === '' ? '' : `：${snap.error}`}`,
        });
      }
      return out;
    }
    let tree;
    try {
      tree = normalizeGoalTree(snap.value, { file });
    } catch (error) {
      diagnose({ path: file, segment: 'goals', status: 'broken', code: 'goals_broken', message: messageOf(error) });
      return { path: file, status: 'broken', value: null, stamp: snap.stamp, error: messageOf(error), tree: null };
    }
    if (tree?.state === 'invalid') {
      diagnose({
        path: file,
        segment: 'goals',
        status: 'broken',
        code: 'goals_broken',
        message: String(tree.error ?? '目标树结构无效'),
      });
      return { path: file, status: 'broken', value: null, stamp: snap.stamp, error: String(tree.error ?? ''), tree };
    }
    return {
      path: file,
      status: 'ok',
      value: tree?.available === true && Array.isArray(tree.goals) ? tree.goals : [],
      stamp: snap.stamp,
      error: '',
      tree,
    };
  });

  const pluginContract = () => remember('pluginContract', () => {
    let value;
    try {
      value = readPluginContract();
    } catch (error) {
      value = { ok: false, reason: messageOf(error), packageFile: '', guideFile: '' };
    }
    const status = value?.ok === true ? 'ok' : 'broken';
    const out = { path: nonEmpty(value?.packageFile), status, value, stamp: null, error: status === 'ok' ? '' : String(value?.reason ?? '') };
    if (status === 'broken') {
      diagnose({
        path: out.path,
        segment: 'pluginContract',
        status,
        code: 'plugin_contract_broken',
        message: `插件契约读不到：${out.error}`,
      });
    }
    return out;
  });

  const adapterRecord = () => remember('adapterRecord', () => {
    const ledgerFile = projectLedgerFile();
    if (ledgerFile === '') {
      return { path: '', status: 'missing', value: null, stamp: null, error: '' };
    }
    const file = path.join(path.dirname(ledgerFile), ADAPTER_FILE_NAME);
    let value;
    try {
      value = readAdapterFile(file);
    } catch (error) {
      value = { exists: false, valid: false, registered: false, reason: messageOf(error) };
    }
    const status = value?.valid === true ? 'ok' : (value?.exists === true ? 'broken' : 'missing');
    const out = { path: file, status, value, stamp: null, error: status === 'broken' ? String(value?.reason ?? '') : '' };
    if (status === 'broken') {
      diagnose({
        path: file,
        segment: 'adapterRecord',
        status,
        code: 'adapter_record_broken',
        message: `插件适配记录损坏：${out.error}`,
      });
    }
    return out;
  });

  return {
    __promptContext: PROMPT_CONTEXT_FLAG,
    scope,
    diagnostics,
    registry,
    ledger,
    identity,
    identityGap,
    settings,
    requirements,
    goals,
    plans: () => jsonArray('plans', '计划.json', 'plans'),
    debts: () => jsonArray('debts', '挂账.json', 'debts'),
    pluginContract,
    adapterRecord,
  };
}

/**
 * 写成功后的统一失效入口。不篡改正在求值的装配快照；默认每次装配现读，
 * 因此下一装配自然拿到新值。保留 files 参数与失效序号供写入口与测试核对。
 * @param files 受影响文件路径（字符串或数组；可省略）
 * @returns {{ok:true, serial:number, files:string[], active:number}}
 */
export function invalidatePromptContext(files = null) {
  const list = Array.isArray(files)
    ? files.map(nonEmpty).filter(item => item !== '')
    : (nonEmpty(files) === '' ? [] : [nonEmpty(files)]);
  invalidationSerial += 1;
  lastInvalidation = { serial: invalidationSerial, files: list, at: Date.now() };
  return { ok: true, serial: invalidationSerial, files: list.slice(), active: activeContexts.size };
}

/** 测试辅助：最近一次失效记录（副本）。 */
export function promptInvalidationState() {
  return { serial: invalidationSerial, files: lastInvalidation.files.slice(), at: lastInvalidation.at };
}

/** 测试辅助：当前同步装配租约里的上下文数量。 */
export function activePromptContextCount() {
  return activeContexts.size;
}
