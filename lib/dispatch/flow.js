/**
 * P185 流程减负 A：总控专用「派发与登记」「验收落账」合成事件（影子验收，默认关闭）。
 *
 * 设计原则（定稿 03 §4、§6、§7）：
 * - 事件不是第二套账本：账本/挂账/决策/要求仍只由同目录 记账.py 写；本模块只做全量校验、
 *   幂等串联、事件流水（流程事件.json / 流程事件.jsonl）、失败续跑与派生刷新编排。
 * - 判断与执行分开：裁决、结论、清偿/新增挂账、要求变更全部由总控显式给出，本模块不推断。
 * - 失败不假成功：对外只有「全部成功」「可重试的部分进度（列明已完成/待完成）」「校验失败零副作用」。
 * - 同一 requestId + 同一业务内容：已完成直接返回原结果；中途失败按事件流水续跑，每一步先回读账本/
 *   挂账/决策/要求确认是否已生效，已生效则跳过，绝不重复加 D/G/R、重复加退回次数或重复开窗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { validateGoalForDispatch, makeChildGoalId, stageGoalLinks } from './goal.js';
import { resolveWindowIdentity, validateWritePaths } from '../common/window-identity.js';
import { controlFiles, masterSwitchOff } from './guard.js';
import { requirementGuardViolation } from '../switch/requirements-section.js';
import {
  NEW_INSTALL_CAPACITY,
  createWindowQueue,
  isCapacityValue,
} from '../common/容量设置.js';

export const FLOW_EVENT_FILE = '流程事件.json';
export const FLOW_LOG_FILE = '流程事件.jsonl';
export const AUTO_ACCEPTANCE_SCHEMA = 'dsh-acceptance-auto-verdict/v1';
export const AUTO_ACCEPTANCE_ACTOR = 'acceptance-engine';
/** P266：员工窗收工自动置待验收的固定可识别操作者（记账.py set-state --by）。 */
export const IDLE_PENDING_ACTOR = 'idle-auto-pending';
/** P292：统一收工与完成判定的唯一待验收写入口操作者。 */
export const COMPLETION_GATE_ACTOR = 'completion-gate';
export const TASK_TYPES = ['实施', '只读探查'];
export const VERDICTS = ['pass', 'conditional', 'reject'];
export const DEBT_TYPES = ['验证', '用户要求', '后续事项'];
const REQ_STATES = ['生效', '停用', '已被取代'];
const REQ_STRENGTHS = ['必须', '应当', '可以'];
const REQ_NEXT = { 生效: ['停用', '已被取代'], 停用: ['生效', '已被取代'], 已被取代: [] };
const STAGE_TEXT_MAX = 300;
const REQ_TEXT_MAX = 300;
const REQ_NOTE_MAX = 120;
const DISPATCH_SECTIONS = ['验收目标', '已知事实', '要做的事', '判据', '边界', '回报格式'];

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 稳定序列化：对象键排序，用于 requestId 的载荷指纹。 */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    if (text.trim() === '') return fallback;
    const value = JSON.parse(text);
    return value;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 + attempt * 5);
    }
  }
}

function sleepSyncMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, Math.floor(ms)));
}

/** P274：跨进程短锁（目录锁）；用于流程事件读改写串行，防止两个进程互相覆盖丢事件。 */
function withDirLockSync(lockDir, fn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockDir);
        if (Date.now() - stat.mtimeMs > 60000) fs.rmdirSync(lockDir);
      } catch { /* 另一个进程刚好释放或清不掉：继续等 */ }
      if (Date.now() > deadline) throw new Error(`等待跨进程锁超时：${lockDir}`);
      sleepSyncMs(10 + Math.random() * 15);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmdirSync(lockDir); } catch { /* ignore */ }
  }
}

async function withDirLock(lockDir, fn, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.mkdirSync(lockDir);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(lockDir);
        if (Date.now() - stat.mtimeMs > 120000) fs.rmdirSync(lockDir);
      } catch { /* ignore */ }
      if (Date.now() > deadline) throw new Error(`等待跨进程锁超时：${lockDir}`);
      await new Promise(resolve => setTimeout(resolve, 15 + Math.floor(Math.random() * 20)));
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.rmdirSync(lockDir); } catch { /* ignore */ }
  }
}

function requestLockDir(env, requestId) {
  return path.join(ledgerDirOf(env), `.flow-req-${sha256(requestId).slice(0, 16)}.lock`);
}

function mutateJournalRecord(env, requestId, mutator) {
  return withDirLockSync(path.join(ledgerDirOf(env), '.流程事件.lock'), () => {
    const journal = loadJournal(env);
    const record = journal['事件'][requestId];
    if (record === undefined) throw new Error(`流程事件里找不到 requestId=${requestId}`);
    mutator(record);
    saveJournal(env, journal);
    return record;
  });
}

function appendLog(ledgerDir, line) {
  try {
    fs.appendFileSync(path.join(ledgerDir, FLOW_LOG_FILE), `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`, 'utf8');
  } catch {
    // 事件流水追加失败不影响已落账事实；主事件文件仍保留 steps。
  }
}

function hashFile(file) {
  try {
    return { ok: true, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function inside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function fail(name, code, message, extra = {}) {
  return { ok: false, code, error: { name, code, message }, ...extra };
}

function shortWindow(sessionId) {
  const id = nonEmpty(sessionId);
  if (id === '') return '';
  return id.startsWith('session-') ? `…${id.slice(-8)}` : id.slice(0, 12);
}

function ledgerDirOf(env) {
  return path.dirname(env.ledgerFile);
}

/**
 * P301：容量池。正式入口由 dispatch/index.js 传入与普通派发共用的进程单例；
 * 直接单测 flow.js 时按 env 对象隔离一份同口径池，避免跨测试夹具串占用。
 */
const fallbackCapacityPools = new WeakMap();

function capacityPoolOf(env) {
  if (env?.capacityPool !== null && typeof env?.capacityPool === 'object'
    && typeof env.capacityPool.acquireEventHold === 'function'
    && typeof env.capacityPool.syncEventHolds === 'function') {
    return env.capacityPool;
  }
  if (env === null || typeof env !== 'object') return null;
  let pool = fallbackCapacityPools.get(env);
  if (pool === undefined) {
    pool = createWindowQueue({
      ticketIds: 'unique',
      limitOf: () => (isCapacityValue(env.parallelLimit) ? env.parallelLimit : NEW_INSTALL_CAPACITY),
    });
    fallbackCapacityPools.set(env, pool);
  }
  return pool;
}

/**
 * P301：事件活跃持有键。所有 dispatch_stage 事件（不论 allowParallel 真假）都算；
 * 状态 pending/partial、或 done 且对应账本环节仍在已发/进行中/待验收，都占用容量池。
 */
function activeDispatchHoldKeys(env) {
  const journal = loadJournal(env);
  const ledger = readJson(env.ledgerFile, null);
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const keys = [];
  for (const rec of Object.values(journal['事件'] ?? {})) {
    if (rec?.['类型'] !== '派发') continue;
    const status = rec['状态'];
    if (status !== 'pending' && status !== 'partial' && status !== 'done') continue;
    if (status === 'done') {
      const stage = stages.find(item => item?.id === rec['环节']);
      if (!stage || !['已发', '进行中', '待验收'].includes(stage['状态'])) continue;
    }
    const key = nonEmpty(rec['requestId']);
    if (key !== '') keys.push(key);
  }
  return keys;
}

/** 按当前账本/事件对账本项目的活跃事件持有；释放已终态事件，补回重启后仍在跑的持有。 */
function syncEventHoldsFor(env) {
  const pool = capacityPoolOf(env);
  if (pool === null || env === null || typeof env !== 'object' || nonEmpty(env.ledgerFile) === '') return pool;
  const scope = ledgerDirOf(env);
  pool.syncEventHolds(scope, activeDispatchHoldKeys(env));
  return pool;
}

/** P301：供 dispatch/index.js 在插件装载/普通派活前按登记表逐工程恢复或清理活跃事件持有。 */
export function syncCapacityEventHolds(env) {
  return syncEventHoldsFor(env);
}

/** P255：回读 目标树.json，确认 goalId 的 stageIds 已包含该环节（goalId 必填）。 */
function goalStageLinked(ledgerDir, goalId, stageId) {
  const id = nonEmpty(goalId);
  if (id === '') return false;
  const tree = readJson(path.join(ledgerDir, '目标树.json'), null);
  if (tree === null || typeof tree !== 'object' || Array.isArray(tree) || !Array.isArray(tree.goals)) return false;
  const goal = tree.goals.find(item => item !== null && typeof item === 'object' && nonEmpty(item.id) === id);
  return goal !== undefined && Array.isArray(goal.stageIds) && goal.stageIds.includes(stageId);
}

function loadJournal(env) {
  const data = readJson(path.join(ledgerDirOf(env), FLOW_EVENT_FILE), { 版本: 1, 事件: {} });
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { 版本: 1, 事件: {} };
  if (data['事件'] === null || typeof data['事件'] !== 'object' || Array.isArray(data['事件'])) data['事件'] = {};
  data['版本'] = 1;
  return data;
}

function saveJournal(env, journal) {
  writeJsonAtomic(path.join(ledgerDirOf(env), FLOW_EVENT_FILE), journal);
}

/** 身份闸：账本 总控.sessionId 必须等于本会话。与 guard.js 同口径（只看账本）。 */
export function identityError(env) {
  if (!env || env.enabled !== true) {
    return fail('FlowGuard', 'event_disabled', '流程事件默认关闭：需在插件配置显式开启后由本项目总控调用。');
  }
  // P294：与 dispatch/guard.js 同一主开关口径（新名字优先、兼容旧 桥接开关.json；任一 enabled:false 即拒）。
  let control = { masterSwitchFile: null, legacyMasterSwitchFile: null };
  if (env.registry !== undefined && env.registry !== null) {
    try { control = controlFiles(env.registry); } catch { /* 登记表形状不对时按无控制文件处理，其余闸照旧 */ }
  }
  const switchFiles = [control.masterSwitchFile, control.legacyMasterSwitchFile];
  const ledgerDir = nonEmpty(env.ledgerFile) === '' ? '' : path.dirname(env.ledgerFile);
  if (ledgerDir !== '') switchFiles.push(path.join(ledgerDir, '指挥总开关.json'), path.join(ledgerDir, '桥接开关.json'));
  const off = masterSwitchOff(switchFiles);
  if (off !== null) {
    return fail('DispatchGuard', 'dispatch_disabled',
      `指挥总开关关着（${off} 里 enabled:false）；修法：把 ${off} 里的 enabled 改成 true 后重试。`);
  }
  const ledger = readJson(env.ledgerFile, null);
  if (ledger === null || typeof ledger !== 'object') {
    return fail('FlowGuard', 'not_registered', `账本读不出来：${env.ledgerFile}`);
  }
  const current = nonEmpty(ledger['总控']?.sessionId);
  const caller = nonEmpty(env.sessionId);
  if (current === '') return fail('FlowGuard', 'not_orchestrator', '这个工程还没有总控；点输入框上的指挥开关接管后再调用。');
  if (caller === '') return fail('FlowGuard', 'not_orchestrator', '该事件工具只给本项目总控用；员工/商讨/普通窗/其他项目总控一律拒绝。');
  const identity = resolveWindowIdentity({
    registry: env.registry,
    ledger: ledger,
    ledgerFile: env.ledgerFile,
    ledgerOnly: true,
    cwd: nonEmpty(env.root) === '' ? undefined : env.root,
    sessionId: caller,
  });
  if (identity.role !== 'orchestrator' || identity.identity.orchestrator !== current) {
    return fail('FlowGuard', 'not_orchestrator', '该事件工具只给本项目总控用；员工/商讨/普通窗/其他项目总控一律拒绝。');
  }
  return null;
}

// ─────────────────────────── 派发与登记事件 ───────────────────────────

function validateDispatch(args, env) {
  const errors = [];
  const warnings = [];
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const requestId = nonEmpty(a.requestId);
  if (requestId === '') errors.push('requestId 必填（稳定请求标识，重试沿用同一个）');
  if (requestId.length > 120) errors.push('requestId 最长 120 字符');
  const name = nonEmpty(a.name);
  if (name === '') errors.push('name 必填（环节短名称，写进标题与目录）');
  if (/[\\/:*?"<>|\r\n]/u.test(name)) errors.push('name 不能含 \\ / : * ? " < > | 或换行');
  if (name.length > 60) errors.push('name 最长 60 字符');
  const taskType = nonEmpty(a.taskType);
  if (!TASK_TYPES.includes(taskType)) errors.push(`taskType 只能是 ${TASK_TYPES.join(' / ')}（收到 ${taskType || '空'}）`);
  const prefix = nonEmpty(a.prefix);
  if (prefix !== '' && !/^[A-Z]{1,2}$/u.test(prefix)) errors.push('prefix 只能是 1–2 个大写字母（不传则按账本现有前缀规则分配）');
  const part = nonEmpty(a.part) || 'P0';
  const rawWritePaths = a.writePaths === undefined || a.writePaths === null ? [] : a.writePaths;
  const checkedPaths = validateWritePaths(rawWritePaths, {
    projectRoot: nonEmpty(env.root),
    ownStageDir: '',
    taskType,
  });
  let writePathsError = '';
  if (!checkedPaths.ok) {
    writePathsError = checkedPaths.code || 'write_manifest_invalid';
    errors.push(`writePaths 无效（${writePathsError}）：${checkedPaths.errors.join('；')}`);
  }
  const content = a.content !== null && typeof a.content === 'object' && !Array.isArray(a.content) ? a.content : null;
  if (content === null) {
    errors.push('content 必填（对象：验收目标/已知事实/要做的事/判据/边界/回报格式）');
  } else {
    for (const key of DISPATCH_SECTIONS) {
      const value = content[key];
      const ok = Array.isArray(value) ? value.length > 0 && value.every(item => nonEmpty(String(item)) !== '') : nonEmpty(value) !== '';
      if (!ok) errors.push(`content.${key} 必填且不能为空`);
    }
  }
  if (typeof a.allowParallel !== 'undefined' && typeof a.allowParallel !== 'boolean') errors.push('allowParallel 只能是布尔值');
  if (typeof a.requireMostSpecific !== 'undefined' && typeof a.requireMostSpecific !== 'boolean') {
    errors.push('requireMostSpecific 只能是布尔值（默认 false；true 时目标非最具体严格拒绝）');
  }
  const requireMostSpecific = a.requireMostSpecific === true;
  let goalId = '';
  let newChildGoal = null;
  let goalError = null;
  const ledgerFile = nonEmpty(env.ledgerFile);
  const ledgerDir = ledgerFile === '' ? path.join(env.root, '账本') : path.dirname(ledgerFile);
  const checkedGoal = validateGoalForDispatch({
    ledgerDir,
    goalId: a.goalId,
    stageId: '',
    newChildGoal: a.newChildGoal,
    allowEmptyChildId: true,
    requireMostSpecific,
  });
  if (!checkedGoal.ok) {
    goalError = checkedGoal.error;
    errors.push(checkedGoal.error.message);
  } else if (checkedGoal.newChildGoal !== undefined) {
    goalId = checkedGoal.parentGoalId;
    newChildGoal = checkedGoal.declaration;
  } else {
    goalId = checkedGoal.goalId;
    if (Array.isArray(checkedGoal.warnings)) warnings.push(...checkedGoal.warnings);
  }
  let orderRel = '';
  if (a.orderPath !== undefined && a.orderPath !== null && nonEmpty(String(a.orderPath)) !== '') {
    orderRel = String(a.orderPath).replace(/\//gu, '\\').trim();
    if (path.isAbsolute(orderRel) || orderRel.split('\\').includes('..')) errors.push('orderPath 必须是工程根下的相对路径，不能绝对路径或含 ..');
  }
  const ledger = readJson(env.ledgerFile, null);
  if (ledger === null || typeof ledger !== 'object') {
    errors.push(`账本读不出来：${env.ledgerFile}`);
  } else {
    if (!Array.isArray(ledger['环节'])) errors.push('账本.环节 不是数组');
    const parts = Array.isArray(ledger['部分']) ? ledger['部分'] : [];
    if (!parts.some(p => p && p['id'] === part)) errors.push(`part ${part} 不存在；先用 add-part 建部分，或改传账本里已有的部分 id`);
  }
  return {
    errors, requestId, name, taskType, prefix, part, content, orderRel,
    allowParallel: a.allowParallel === true, goalId, newChildGoal, a,
    requireMostSpecific, warnings, goalError,
    writePaths: checkedPaths.ok ? checkedPaths.paths : [],
    writePathsError,
  };
}

/** 从 记账.py 的 stdout/stderr 提取「警告：」行，保持顺序并去重。 */
function ledgerWarningsOf(run) {
  const text = `${run?.stdout ?? ''}\n${run?.stderr ?? ''}`;
  const out = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith('警告：') && !out.includes(line)) out.push(line);
  }
  return out;
}

function mergeWarnings(target, incoming) {
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text !== '' && !target.includes(text)) target.push(text);
  }
  return target;
}

function renderList(value) {
  if (Array.isArray(value)) return value.map((item, i) => `${i + 1}. ${String(item).trim()}`).join('\n');
  return String(value ?? '').trim();
}

function renderDispatchOrder(id, args, name, taskType, part, orderRel, writePaths = []) {
  const c = args.content;
  const scope = taskType === '只读探查'
    ? '只读探查单：只查证、复现、做最小诊断实验；不改产品代码、规则、正式配置、账本或用户文件；诊断脚本与证据只放本环节目录；不调用发单/记账/交接工具，不派生任务。'
    : '实施单：只写发单点名的工作目录与允许路径；不改真实账本/设置/别人的环节目录；不重启、不删除、不发布。';
  return [
    `# ${id} ${name}（${taskType}）`,
    '',
    `- 环节：${id}`,
    `- 任务类型：${taskType}`,
    `- 部分：${part}`,
    `- 允许写范围：${scope}`,
    `- 环节目录：员工资料\\${id}_${name}`,
    `- 发单文件：${orderRel}`,
    `- 授权写路径：${writePaths.length === 0 ? '（空：只可写本环节目录）' : writePaths.join('、')}`,
    '',
    '## 验收目标',
    '',
    renderList(c['验收目标']),
    '',
    '## 已知事实',
    '',
    renderList(c['已知事实']),
    '',
    '## 要做的事',
    '',
    renderList(c['要做的事']),
    '',
    '## 判据',
    '',
    renderList(c['判据']),
    '',
    '## 边界',
    '',
    renderList(c['边界']),
    '',
    '## 回报格式',
    '',
    renderList(c['回报格式']),
    '',
  ].join('\n');
}

function briefOf(id, name, taskType, orderRel, orderText) {
  const finishNote = taskType === '只读探查'
    ? '按下面的发单执行，完成后按探5 只向总控交短结论：'
    : `按下面的发单执行；只交产品代码与产品自身回归测试结果，不写验收自检/证据脚本或六段回执；完成后只向总控发一句「${id} 完成」，后台按发单封存的检查自动运行、存证并生成自动回执，最终由总控裁决：`;
  return [
    `〔系统投递｜来自 总控〕`,
    `环节 ${id}（${name}｜${taskType}）已派发；发单文件：${orderRel}。`,
    '发单全文已附在下面，无需再读该文件；它仅供留档与验收引用。',
    `任务类型：${taskType}。${taskType === '只读探查' ? '只查证、交证据，不改产品/规则/正式配置/账本/用户文件；不调用发单/记账/交接工具，不派生任务。' : '只在发单允许的路径内实施。'}`,
    finishNote,
    '',
    orderText,
  ].join('\n');
}

async function ledgerCall(env, argv) {
  const backend = env.backend ?? {};
  if (typeof backend.runLedger !== 'function') {
    return { ok: false, status: 1, stdout: '', stderr: '后端缺少 runLedger，无法调用 记账.py 预留编号' };
  }
  try {
    const run = await backend.runLedger({ argv, cwd: env.root, ledgerDir: ledgerDirOf(env) });
    const status = Number.isInteger(run?.status) ? run.status : (run?.ok === true ? 0 : 1);
    return {
      ok: run?.ok === true || status === 0,
      status,
      stdout: String(run?.stdout ?? ''),
      stderr: String(run?.stderr ?? ''),
    };
  } catch (error) {
    return { ok: false, status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
  }
}

function parseReservedStageId(text) {
  const match = /编号\s*=\s*([A-Z]{1,2}\d{1,4})/u.exec(String(text ?? ''));
  return match === null ? '' : match[1];
}

async function readStageRecord(env, requestId, itemKey) {
  const run = await ledgerCall(env, ['stage-status', '--requestId', requestId, '--itemKey', itemKey, '--json']);
  if (!run.ok) return null;
  try {
    const value = JSON.parse(run.stdout.trim());
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function reserveLedgerStage(env, options) {
  const argv = [
    'reserve-stage',
    '--requestId', options.requestId,
    '--itemKey', options.itemKey,
    '--指纹', options.fingerprint,
    '--名称', options.name,
    '--任务类型', options.taskType,
    '--部分', options.part,
    '--目标', options.goalId,
    '--入口', options.entry,
    '--by', env.sessionId,
  ];
  for (const writePath of Array.isArray(options.writePaths) ? options.writePaths : []) {
    if (nonEmpty(writePath) !== '') argv.push('--授权写路径', nonEmpty(writePath));
  }
  if (nonEmpty(options.prefix) !== '') argv.push('--前缀', nonEmpty(options.prefix));
  if (options.requireMostSpecific === true) argv.push('--要求最具体');
  if (nonEmpty(options.title) !== '') argv.push('--标题', nonEmpty(options.title));
  if (nonEmpty(options.orderPath) !== '') argv.push('--发单', nonEmpty(options.orderPath));
  if (nonEmpty(options.cwd) !== '') argv.push('--工作目录', nonEmpty(options.cwd));
  if (options.newChildGoal && typeof options.newChildGoal === 'object') {
    argv.push('--新子目标', String(options.newChildGoal.title ?? ''),
      '--新子目标验收口径', String(options.newChildGoal.acceptance ?? ''),
      '--新子目标依据', String(options.newChildGoal.basis ?? ''));
    if (nonEmpty(options.newChildGoal.id) !== '') argv.push('--新子目标id', nonEmpty(options.newChildGoal.id));
  }
  const run = await ledgerCall(env, argv);
  const stageId = parseReservedStageId(run.stdout);
  if (!run.ok || stageId === '') {
    return { ok: false, run, stageId, record: null };
  }
  const record = await readStageRecord(env, options.requestId, options.itemKey);
  return { ok: true, run, stageId, record };
}

async function stageStep(env, requestId, itemKey, step, extra = []) {
  const argv = ['stage-step', '--requestId', requestId, '--itemKey', itemKey,
    '--步骤', step, '--by', env.sessionId, ...extra];
  return ledgerCall(env, argv);
}

function flowFailureMessage(run) {
  const text = `${run?.stderr ?? ''}\n${run?.stdout ?? ''}`.trim();
  return text === '' ? `记账.py 退出码 ${String(run?.status ?? 1)}` : text;
}

/** P11：从 记账.py 的「拒绝：goal_*：…」取出与 JS 同一形状的目标错误（最终门禁对齐）。 */
function goalErrorFromLedgerText(text) {
  const match = /(?:^|\n)拒绝：(goal_[a-z_]+)：([^\n]*)/u.exec(String(text ?? ''));
  if (match === null) return null;
  return { name: 'GoalValidation', code: match[1], message: match[2].trim() };
}

async function runDispatch(args, env) {
  const guard = identityError(env);
  if (guard !== null) return guard;
  const requestId = nonEmpty(args?.requestId);
  if (requestId === '') {
    return fail('FlowValidation', 'validation_failed', '派发校验失败：requestId 必填（稳定请求标识，重试沿用同一个）', { errors: ['requestId 必填'] });
  }
  const payloadHash = sha256(canonical(args));
  // P274：同一 requestId 跨进程串行，避免同内容并发重放重复开窗/投递；不同请求互不阻塞。
  return withDirLock(requestLockDir(env, requestId), async () => {
    const ledgerDir = ledgerDirOf(env);
    const capacityPool = syncEventHoldsFor(env);
    const journalNow = loadJournal(env);
    const existing = journalNow['事件'][requestId];
    if (existing !== undefined) {
      if (existing['类型'] !== '派发') {
        return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已用于「${existing['类型']}」事件，不能改作派发；换新的 requestId。`, { requestId });
      }
      if (existing['载荷哈希'] !== payloadHash) {
        return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已用于另一份派发内容；同一请求只能重放原内容，修改内容请换新的 requestId。`, { requestId, stageId: existing['环节'] });
      }
      // P301：失败事件重试也先占容量；失败状态本身不持有容量，重试结束再按账本/事件对账。
      if (existing['状态'] === 'failed') {
        const retryHold = capacityPool === null ? { acquired: false, occupied: 0, limit: NEW_INSTALL_CAPACITY }
          : capacityPool.acquireEventHold(ledgerDir, requestId, { source: 'dispatch_stage', title: nonEmpty(existing['名称']) });
        if (retryHold.acquired !== true) {
          return fail('FlowValidation', 'parallel_full',
            `并行槽已满（已占 ${retryHold.occupied}/${retryHold.limit}；普通派发与事件共用容量池）；等已有单收工后再派。`,
            { errors: ['parallel_full'] });
        }
      }
      const resumed = await resumeDispatch(existing, env);
      syncEventHoldsFor(env);
      return resumed;
    }
    const checked = validateDispatch(args, env);
    if (checked.errors.length > 0) {
      return fail('FlowValidation', checked.writePathsError || 'validation_failed', `派发校验失败（${checked.errors.length} 项），未开窗、未占号、未写账本、未建目录：${checked.errors.join('；')}`, {
        errors: checked.errors,
        ...(checked.goalError === null || checked.goalError === undefined ? {} : { goalError: checked.goalError }),
      });
    }
    // P297：关键授权守卫（动作映射 dispatch_stage → dispatch；校验之后、预留/写盘之前）。
    const guardViolation = requirementGuardViolation({ ledgerFile: env.ledgerFile, action: 'dispatch' });
    if (guardViolation !== null) {
      return fail('DispatchGuard', guardViolation.code, guardViolation.message);
    }
    if (checked.orderRel !== '') {
      const candidateAbs = path.resolve(env.root, checked.orderRel);
      if (!inside(env.root, candidateAbs)) {
        return fail('FlowValidation', 'validation_failed', `orderPath 落在工程根之外：${checked.orderRel}`, { errors: ['orderPath_outside_root'] });
      }
    }
    // P33：与普通 dispatch 共用同一套 v2 解析与完整性预检；在容量占槽、占号、写发单、开窗前执行。
    // 预检用即将写入的实际发单文本，块存在但不合法时整单拒绝；无 dsh-checks/基础设施降级照旧放行。
    const { precheckDshChecks } = await import('../acceptance/shadow-engine.mjs');
    const previewOrder = renderDispatchOrder(
      'P0',
      checked.a,
      checked.name,
      checked.taskType,
      checked.part,
      checked.orderRel || '总控\\发单\\预检.md',
      checked.writePaths,
    );
    const orderPrecheck = precheckDshChecks(previewOrder, { root: env.root });
    if (orderPrecheck.ok !== true && orderPrecheck.block === true) {
      const message = `dsh-checks 预检失败（${orderPrecheck.mode}）：字段 ${orderPrecheck.field}；${orderPrecheck.reason}；自动验收不会运行，也不会生成自动验收回执。修法：${orderPrecheck.fix}`;
      return {
        ok: false,
        code: 'DSH_CHECKS_PRECHECK_FAILED',
        error: {
          name: 'DispatchChecksPrecheckError',
          code: 'DSH_CHECKS_PRECHECK_FAILED',
          message,
          field: orderPrecheck.field,
          mode: orderPrecheck.mode,
          reason: orderPrecheck.reason,
          fix: orderPrecheck.fix,
        },
        errors: [message],
        field: orderPrecheck.field,
        mode: orderPrecheck.mode,
        reason: orderPrecheck.reason,
        fix: orderPrecheck.fix,
      };
    }
    // P301：普通派发与事件共用同一个进程容量池；所有 dispatch_stage 都占一个持有槽，
    // allowParallel 只记录契约，不能再绕过容量。满槽仍即时 parallel_full，不入 FIFO。
    const hold = capacityPool === null ? { acquired: false, occupied: 0, limit: NEW_INSTALL_CAPACITY }
      : capacityPool.acquireEventHold(ledgerDir, requestId, { source: 'dispatch_stage', title: checked.name });
    if (hold.acquired !== true) {
      return fail('FlowValidation', 'parallel_full',
        `并行槽已满（已占 ${hold.occupied}/${hold.limit}；普通派发与事件共用容量池）；等已有单收工后再派。`,
        { errors: ['parallel_full'] });
    }
    const releaseHold = () => {
      if (capacityPool !== null && typeof capacityPool.releaseEventHold === 'function') {
        capacityPool.releaseEventHold(ledgerDir, requestId);
      }
    };
    // 编号只由 记账.py 在同一项目锁内分配并持久预留；同 requestId+项键+指纹重放返回原号。
    const itemKey = nonEmpty(args?.itemKey) || 'dispatch';
    const reserved = await reserveLedgerStage(env, {
      requestId,
      itemKey,
      fingerprint: payloadHash,
      name: checked.name,
      taskType: checked.taskType,
      writePaths: checked.writePaths,
      part: checked.part,
      goalId: checked.goalId,
      newChildGoal: checked.newChildGoal,
      prefix: checked.prefix,
      entry: 'dispatch_stage',
      requireMostSpecific: checked.requireMostSpecific,
    });
    if (!reserved.ok) {
      releaseHold();
      const message = flowFailureMessage(reserved.run);
      if (message.includes('request_conflict')) {
        return fail('FlowEventConflict', 'request_conflict', message, { requestId });
      }
      const ledgerGoalError = goalErrorFromLedgerText(message);
      return fail('FlowValidation', 'validation_failed',
        `派发校验失败（未开窗、未占号、未写账本）：${message}`,
        {
          errors: [message],
          ...(ledgerGoalError === null ? {} : { goalError: ledgerGoalError }),
        });
    }
    const id = reserved.stageId;
    const served = reserved.record ?? {};
    const effectiveGoalId = nonEmpty(served['目标id']) || checked.goalId;
    const parentGoalId = nonEmpty(served['父目标id']);
    const childDecl = served['新子目标'] && typeof served['新子目标'] === 'object' ? served['新子目标'] : null;
    const warnings = mergeWarnings([], checked.warnings);
    mergeWarnings(warnings, ledgerWarningsOf(reserved.run));
    mergeWarnings(warnings, served['警告']);
    const orderRel = checked.orderRel || `总控\\发单\\${id}-${checked.name}-第1轮.md`;
    const orderAbs = path.resolve(env.root, orderRel);
    const title = `${id} ${checked.name}`;
    const recordBase = {
      requestId,
      类型: '派发',
      载荷哈希: payloadHash,
      项键: itemKey,
      操作者: env.sessionId,
      时间: new Date().toISOString(),
      环节: id,
      名称: checked.name,
      任务类型: checked.taskType,
      授权写路径: checked.writePaths,
      部分: checked.part,
      申请并行: checked.allowParallel,
      目标id: effectiveGoalId,
      父目标id: parentGoalId,
      新子目标: childDecl,
       要求最具体: checked.requireMostSpecific,
       警告: warnings,
       目标: `目标=${effectiveGoalId}`,
      发单文件: orderRel,
      状态: 'partial',
      步骤: { 发单已写: false, 已占号: true, 已开窗: false, 已登记: false, 已投递: false },
      窗口: null,
      结果: null,
      错误: null,
      请求参数: args,
    };
    // 先写发单文件（预留已成功；写失败保留号位与恢复点）。
    try {
      fs.mkdirSync(path.dirname(orderAbs), { recursive: true });
      fs.writeFileSync(orderAbs, renderDispatchOrder(id, checked.a, checked.name, checked.taskType, checked.part, orderRel, checked.writePaths), 'utf8');
      recordBase['步骤']['发单已写'] = true;
      await stageStep(env, requestId, itemKey, 'order_written',
        ['--发单', orderRel, '--标题', title, '--工作目录', env.root]);
    } catch (error) {
      releaseHold();
      const message = error instanceof Error ? error.message : String(error);
      await stageStep(env, requestId, itemKey, 'order_written',
        ['--状态', 'failed', '--错误', `写发单失败（${orderRel}）：${message}`]);
      return fail('FlowStage', 'order_write_failed', `写发单文件失败（${orderRel}）：${message}；号位已保留，同一 requestId 重放只补写发单。`, { requestId, stageId: id, retryable: true });
    }
    // 再写流程事件（锁内读改写；若别的进程同请求抢先写入则按已记录处理）。
    let stored = null;
    try {
      stored = withDirLockSync(path.join(ledgerDir, '.流程事件.lock'), () => {
        const fresh = loadJournal(env);
        const prior = fresh['事件'][requestId];
        if (prior !== undefined) {
          if (prior['载荷哈希'] !== payloadHash) return { conflict: true, prior };
          return { existing: prior };
        }
        fresh['事件'][requestId] = recordBase;
        saveJournal(env, fresh);
        return { record: recordBase };
      });
    } catch (error) {
      releaseHold();
      const message = error instanceof Error ? error.message : String(error);
      return fail('FlowStage', 'journal_write_failed', `写流程事件失败：${message}；号位与发单已保留，同一 requestId 重放可续跑。`, { requestId, stageId: id, retryable: true });
    }
    if (stored.conflict) {
      releaseHold();
      return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已用于另一份派发内容；同一请求只能重放原内容。`, { requestId, stageId: stored.prior?.['环节'] });
    }
    if (stored.existing) {
      syncEventHoldsFor(env);
      return resumeDispatch(stored.existing, env);
    }
    appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'reserved', 环节: id, 操作者: env.sessionId });
    return resumeDispatch(stored.record, env);
  });
}

async function resumeDispatch(record, env) {
  const ledgerDir = ledgerDirOf(env);
  const requestId = record['requestId'];
  const itemKey = nonEmpty(record['项键']) || 'dispatch';
  const id = record['环节'];
  if (record['状态'] === 'done' && record['结果'] !== null) {
    return { ...record['结果'], replayed: true };
  }
  let current = record;
  let steps = current['步骤'];
  const update = (mutator) => {
    const next = mutateJournalRecord(env, requestId, (fresh) => {
      mutator(fresh);
    });
    current = next;
    steps = next['步骤'];
    return next;
  };
  const backend = env.backend ?? {};
  const orderAbs = path.resolve(env.root, record['发单文件']);
  const title = `${id} ${record['名称']}`;
  const warnings = mergeWarnings([], record['警告']);
  let orderText = '';
  try {
    orderText = fs.readFileSync(orderAbs, 'utf8');
  } catch (error) {
    if (steps['发单已写'] !== true && record['请求参数'] !== undefined && record['请求参数'] !== null) {
      try {
        fs.mkdirSync(path.dirname(orderAbs), { recursive: true });
        fs.writeFileSync(orderAbs, renderDispatchOrder(id, record['请求参数'], record['名称'], record['任务类型'], record['部分'], record['发单文件'], Array.isArray(record['授权写路径']) ? record['授权写路径'] : []), 'utf8');
        orderText = fs.readFileSync(orderAbs, 'utf8');
        update((fresh) => { fresh['步骤']['发单已写'] = true; });
        await stageStep(env, requestId, itemKey, 'order_written',
          ['--发单', record['发单文件'], '--标题', title, '--工作目录', env.root]);
      } catch (writeError) {
        const message = writeError instanceof Error ? writeError.message : String(writeError);
        await stageStep(env, requestId, itemKey, 'order_written',
          ['--状态', 'failed', '--错误', `写发单失败：${message}`]);
        return fail('FlowStage', 'order_write_failed', `写发单文件失败（${record['发单文件']}）：${message}；号位已保留，同一 requestId 重放只补写发单。`, { requestId, stageId: id, retryable: true });
      }
    } else {
      return fail('FlowStage', 'order_missing', `发单文件读不出来：${record['发单文件']}（${error instanceof Error ? error.message : String(error)}）`, { requestId, stageId: id });
    }
  }
  const brief = briefOf(id, record['名称'], record['任务类型'], record['发单文件'], orderText);

  // ① 开窗（已开过绝不重开；结果未知先对账）
  if (steps['已开窗'] !== true) {
    let served = await readStageRecord(env, requestId, itemKey);
    if (served && nonEmpty(served['窗口']) !== ''
      && served['步骤'] && served['步骤']['window_opened'] && served['步骤']['window_opened'].ok === true) {
      const adopted = nonEmpty(served['窗口']);
      update((fresh) => {
        fresh['窗口'] = adopted;
        fresh['步骤']['已开窗'] = true;
        fresh['状态'] = 'partial';
        fresh['错误'] = null;
      });
      record = loadJournal(env)['事件'][requestId];
    } else if (served && served['状态'] === 'opening' && nonEmpty(served['窗口']) === '') {
      return fail('FlowStage', 'open_unknown',
        `开窗结果未知（${served['错误'] ?? '上次开窗调用没有返回明确结果'}）；号位 ${id} 与发单已保留，禁止盲目重开：先核对宿主会话列表，确认窗口后用 记账.py stage-step --requestId ${requestId} --itemKey ${itemKey} --步骤 window_opened --窗口 <会话id> 续跑；确认无窗后用 --步骤 opening --状态 failed --错误 <原因> 再重放同一 requestId。`,
        { requestId, stageId: id, window: null, pending: ['开窗对账', '登记', '投递'], retryable: false });
    }
  }
  if (steps['已开窗'] !== true) {
    if (typeof backend.openWindow !== 'function') {
      record = update((fresh) => { fresh['状态'] = 'failed'; fresh['错误'] = '后端缺少 openWindow'; });
      await stageStep(env, requestId, itemKey, 'opening', ['--状态', 'failed', '--错误', '后端缺少 openWindow']);
      return fail('FlowStage', 'backend_unavailable', '派发事件后端未提供 openWindow；当前只做影子验收，默认后端不可用。', { requestId, stageId: id });
    }
    record = update((fresh) => { fresh['状态'] = 'opening'; fresh['错误'] = null; });
    await stageStep(env, requestId, itemKey, 'opening');
    let opened;
    let unknown = false;
    try {
      opened = await backend.openWindow({ title, cwd: env.root, brief, taskType: record['任务类型'], requestId, itemKey, stageId: id });
    } catch (error) {
      unknown = true;
      opened = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    if (!opened || opened.ok !== true || nonEmpty(opened.sessionId) === '') {
      const message = opened?.error?.message ?? opened?.error ?? '开窗后端未返回 sessionId';
      const openedCode = nonEmpty(opened?.code) || nonEmpty(opened?.error?.code);
      if (unknown) {
        record = update((fresh) => { fresh['状态'] = 'opening'; fresh['错误'] = `结果未知：${String(message)}`; fresh['步骤']['已开窗'] = false; });
        await stageStep(env, requestId, itemKey, 'opening',
          ['--状态', 'opening', '--错误', `结果未知：${String(message)}`]);
        appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'open-unknown', 环节: id, error: String(message) });
        return fail('FlowStage', 'open_unknown',
          `开窗结果未知：${message}；号位 ${id} 与发单已保留，禁止盲目重开：先核对宿主会话列表，确认窗口后用 记账.py stage-step --requestId ${requestId} --itemKey ${itemKey} --步骤 window_opened --窗口 <会话id> 续跑；确认无窗后用 --步骤 opening --状态 failed --错误 <原因> 再重放同一 requestId。`,
          { requestId, stageId: id, pending: ['开窗对账', '登记', '投递'], retryable: false });
      }
      record = update((fresh) => { fresh['状态'] = 'failed'; fresh['错误'] = String(message); fresh['步骤']['已开窗'] = false; });
      await stageStep(env, requestId, itemKey, 'opening', ['--状态', 'failed', '--错误', String(message)]);
      appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'open-failed', 环节: id, error: String(message) });
      const failureCode = openedCode === 'preset_unavailable' || openedCode === 'session_pending_cleanup' ? openedCode : 'open_failed';
      return fail(
        'FlowStage',
        failureCode,
        `开窗失败：${message}；未写账本、未报已发。${failureCode === 'open_failed' ? '同一 requestId 重放可续跑。' : '预设/身份边界阻断不摘预设降级，修正配置后换新请求或按修法重试。'}`,
        {
          requestId,
          stageId: id,
          done: ['发单已写', '已占号'],
          pending: ['开窗', '登记', '投递'],
          retryable: failureCode === 'open_failed',
          ...(nonEmpty(opened?.sessionId) === '' ? {} : { sessionId: opened.sessionId }),
        },
      );
    }
    const sessionId = opened.sessionId;
    record = update((fresh) => {
      fresh['步骤']['已开窗'] = true;
      fresh['窗口'] = sessionId;
      fresh['状态'] = 'partial';
      fresh['错误'] = null;
    });
    await stageStep(env, requestId, itemKey, 'window_opened', ['--窗口', sessionId]);
    appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'opened', 环节: id, 窗口: sessionId });
  }

  // ② 登记（先回读账本：已登记且窗口一致就跳过；attach 本身幂等）
  try {
    fs.mkdirSync(path.join(env.root, '员工资料', `${id}_${record['名称']}`), { recursive: true });
  } catch (error) {
    return fail('FlowStage', 'stage_dir_failed', `开窗已成功，建员工目录失败：${error instanceof Error ? error.message : String(error)}；未写账本、未报已发。同一 requestId 重放可续跑。`, { requestId, stageId: id, sessionId: record['窗口'], retryable: true });
  }
  const ledgerNow = readJson(env.ledgerFile, {});
  const stageNow = (ledgerNow['环节'] ?? []).find(item => item?.id === id);
  if (steps['已登记'] !== true) {
    if (stageNow && stageNow['员工窗口'] === record['窗口'] && stageNow['状态'] !== '未发'
      && goalStageLinked(ledgerDir, record['目标id'], id)) {
      record = update((fresh) => { fresh['步骤']['已登记'] = true; });
      await stageStep(env, requestId, itemKey, 'registered', ['--窗口', record['窗口']]);
    } else {
      if (typeof backend.registerStage !== 'function') {
        record = update((fresh) => { fresh['状态'] = 'failed'; fresh['错误'] = '后端缺少 registerStage'; });
        await stageStep(env, requestId, itemKey, 'registered', ['--状态', 'failed', '--错误', '后端缺少 registerStage']);
        return fail('FlowStage', 'backend_unavailable', '派发事件后端未提供 registerStage；当前只做影子验收。', { requestId, stageId: id, sessionId: record['窗口'], retryable: true });
      }
      let registered;
      try {
        registered = await backend.registerStage({
          stageId: id, name: record['名称'], part: record['部分'], orderPath: record['发单文件'],
          window: record['窗口'], ledgerFile: env.ledgerFile, ledgerDir, root: env.root,
          requestId, itemKey, taskType: record['任务类型'],
          writePaths: Array.isArray(record['授权写路径']) ? record['授权写路径'] : [],
          ...(nonEmpty(record['目标id']) === '' ? {} : { goalId: nonEmpty(record['目标id']) }),
          ...(nonEmpty(record['父目标id']) === '' ? {} : { parentGoalId: nonEmpty(record['父目标id']) }),
          ...(record['新子目标'] && typeof record['新子目标'] === 'object' ? { newChildGoal: record['新子目标'] } : {}),
        });
      } catch (error) {
        registered = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const after = readJson(env.ledgerFile, {});
      const stageAfter = (after['环节'] ?? []).find(item => item?.id === id);
      const goalNow = goalStageLinked(ledgerDir, record['目标id'], id);
      const okNow = registered?.ok === true && stageAfter && stageAfter['员工窗口'] === record['窗口']
        && stageAfter['状态'] !== '未发' && goalNow;
      if (!okNow) {
        const fallback = registered?.ok === true && !goalNow
          ? `登记后回读 目标树.json：目标 ${record['目标id']} 的 stageIds 里没有环节 ${id}`
          : '登记后回读核对不一致';
        const message = registered?.error?.message ?? registered?.error ?? fallback;
        record = update((fresh) => { fresh['状态'] = 'partial'; fresh['错误'] = String(message); });
        await stageStep(env, requestId, itemKey, 'registered',
          ['--状态', 'partial', '--错误', String(message), '--窗口', record['窗口']]);
        appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'register-failed', 环节: id, error: String(message) });
        return fail('FlowStage', 'register_failed', `开窗已成功、登记失败：${message}；未报已发。同一 requestId 重放从登记续跑，不重复开窗。`, { requestId, stageId: id, sessionId: record['窗口'], done: ['发单已写', '已占号', '已开窗'], pending: ['登记', '投递'], retryable: true });
      }
      record = update((fresh) => {
        fresh['步骤']['已登记'] = true;
        fresh['状态'] = 'partial';
        fresh['错误'] = null;
      });
      mergeWarnings(warnings, ledgerWarningsOf(registered));
      if (warnings.length > 0) {
        record = update((fresh) => { fresh['警告'] = [...warnings]; });
      }
      await stageStep(env, requestId, itemKey, 'registered', ['--窗口', record['窗口']]);
      appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'registered', 环节: id, 窗口: record['窗口'] });
    }
  }

  // ③ 投递启动指令
  if (steps['已投递'] !== true) {
    if (typeof backend.deliver !== 'function') {
      record = update((fresh) => { fresh['状态'] = 'failed'; fresh['错误'] = '后端缺少 deliver'; });
      await stageStep(env, requestId, itemKey, 'delivered', ['--状态', 'failed', '--错误', '后端缺少 deliver', '--窗口', record['窗口']]);
      return fail('FlowStage', 'backend_unavailable', '派发事件后端未提供 deliver；当前只做影子验收。', { requestId, stageId: id, sessionId: record['窗口'], retryable: true });
    }
    let delivered;
    try {
      delivered = await backend.deliver({
        sessionId: record['窗口'], title, text: brief, requestId, itemKey, stageId: id,
        root: env.root, orderPath: record['发单文件'],
      });
    } catch (error) {
      delivered = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    const deliveryExtras = {
      ...(delivered?.cleanupFailed === true ? { cleanupFailed: true } : {}),
      ...(delivered?.receipt !== undefined ? { receipt: delivered.receipt } : {}),
    };
    if (!delivered || delivered.ok !== true) {
      const message = delivered?.error?.message ?? delivered?.error ?? '投递后端未确认成功';
      record = update((fresh) => { fresh['状态'] = 'partial'; fresh['错误'] = String(message); });
      await stageStep(env, requestId, itemKey, 'delivered',
        ['--状态', 'partial', '--错误', String(message), '--窗口', record['窗口']]);
      appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'deliver-failed', 环节: id, error: String(message) });
      return fail('FlowStage', 'deliver_failed', `窗口已开、账本已登记，但启动指令投递失败：${message}；未报已发成功。同一 requestId 重放只重试投递，不重复开窗/占号。`, { requestId, stageId: id, sessionId: record['窗口'], done: ['发单已写', '已占号', '已开窗', '已登记'], pending: ['投递'], retryable: true, ...deliveryExtras });
    }
    record = update((fresh) => {
      fresh['步骤']['已投递'] = true;
      fresh['状态'] = 'done';
      fresh['错误'] = null;
      fresh['消息'] = delivered.messageId ?? null;
      if (Object.keys(deliveryExtras).length > 0) fresh['交付'] = deliveryExtras;
    });
  }

  const result = {
    ok: true,
    requestId,
    stageId: id,
    name: record['名称'],
    taskType: record['任务类型'],
    sessionId: record['窗口'],
    window: shortWindow(record['窗口']),
    status: '已发',
    target: record['目标'],
    ...(nonEmpty(record['目标id']) === '' ? {} : { goalId: nonEmpty(record['目标id']) }),
    ...(nonEmpty(record['父目标id']) === '' ? {} : { parentGoalId: nonEmpty(record['父目标id']) }),
    ...(record['交付'] !== null && typeof record['交付'] === 'object' ? record['交付'] : {}),
    ...(warnings.length > 0 ? { warnings: [...warnings] } : {}),
    next: '等回执；回执到达后按分级验收判定，再用验收落账事件或旧工具记账',
    summary: `已派 ${id} ${record['名称']}（${record['任务类型']}）｜员工窗口 ${shortWindow(record['窗口'])}｜${record['目标']}${nonEmpty(record['父目标id']) === '' ? '' : `（拆解自 ${nonEmpty(record['父目标id'])}）`}｜下一步：等回执`,
  };
  record = update((fresh) => { fresh['结果'] = result; fresh['状态'] = 'done'; });
  await stageStep(env, requestId, itemKey, 'delivered', ['--窗口', record['窗口']]);
  await stageStep(env, requestId, itemKey, 'done',
    ['--窗口', record['窗口'], '--结果', JSON.stringify(result)]);
  appendLog(ledgerDir, { requestId, 类型: '派发', 步骤: 'done', 环节: id, 窗口: record['窗口'] });
  return result;
}

// ─────────────────────────── 验收落账事件 ───────────────────────────

function validateAccept(args, env) {
  const errors = [];
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const requestId = nonEmpty(a.requestId);
  if (requestId === '') errors.push('requestId 必填（稳定请求标识，重试沿用同一个）');
  const stageId = nonEmpty(a.stageId);
  if (!/^[A-Z]{1,2}\d{1,4}$/u.test(stageId)) errors.push(`stageId 形状不对（收到 ${stageId || '空'}，应如 P186）`);
  const verdict = nonEmpty(a.verdict);
  if (!VERDICTS.includes(verdict)) errors.push(`verdict 只能是 ${VERDICTS.join(' / ')}（收到 ${verdict || '空'}）`);
  const conclusion = nonEmpty(a.conclusion);
  const impact = nonEmpty(a.impact);
  if (conclusion === '') errors.push('conclusion 必填（总控已给出的验收结论，写进本次 D 条）');
  if (impact === '') errors.push('impact 必填（总控已给出的影响面，写进本次 D 条）');
  if (conclusion.length > 500) errors.push('conclusion 最长 500 字符');
  if (verdict === 'reject' && nonEmpty(a.rejectionReason) === '') errors.push('reject 必须给 rejectionReason（退回说明，不替总控编造）');
  for (const unsupported of ['goalChanges', 'targetComplete', 'autoDisable', 'goalComplete', 'completeGoals']) {
    const value = a[unsupported];
    if (value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0) && value !== false && value !== '') {
      errors.push(`未支持：${unsupported} 属于 04 方案（目标完成/自动停用/目标确认），本事件不改目标、不自动确认达成；留空或走后续专门窗口`);
    }
  }

  // 证据引用：回执必须有真实文件且哈希一致；附加证据给了哈希也必须一致。
  const root = path.resolve(env.root);
  const receiptPath = nonEmpty(a.receiptPath);
  let receiptAbs = '';
  if (receiptPath === '') {
    errors.push('receiptPath 必填（员工回执路径，相对工程根或绝对路径，必须在工程根内）');
  } else {
    receiptAbs = path.resolve(root, receiptPath);
    if (!inside(root, receiptAbs)) errors.push(`receiptPath 不在工程根内：${receiptPath}`);
    else {
      const got = hashFile(receiptAbs);
      if (!got.ok) errors.push(`回执文件读不出来：${receiptPath}（${got.error}）`);
      else if (nonEmpty(a.receiptSha256).toLowerCase() !== got.sha256) errors.push(`receiptSha256 与回执文件实测哈希不一致（${receiptPath}）`);
    }
  }
  if (!/^[0-9a-fA-F]{64}$/u.test(nonEmpty(a.receiptSha256))) errors.push('receiptSha256 必填（回执文件的 SHA256，64 位十六进制）');
  const evidence = Array.isArray(a.evidence) ? a.evidence : [];
  if (a.evidence !== undefined && !Array.isArray(a.evidence)) errors.push('evidence 必须是数组');
  // 规范化留痕只记总控给出的路径/哈希与本次实测结果，不改原文、不推断缺失哈希。
  const normalizedEvidence = [];
  evidence.forEach((item, i) => {
    const p = nonEmpty(item?.path);
    if (p === '') { errors.push(`evidence[${i}].path 必填`); return; }
    const abs = path.resolve(root, p);
    if (!inside(root, abs)) { errors.push(`evidence[${i}].path 不在工程根内：${p}`); return; }
    const got = hashFile(abs);
    if (!got.ok) { errors.push(`evidence[${i}].path 读不出来：${p}（${got.error}）`); return; }
    const given = item?.sha256 === undefined ? null : nonEmpty(String(item.sha256)).toLowerCase();
    if (given !== null && given !== got.sha256) errors.push(`evidence[${i}] 哈希不一致：${p}`);
    normalizedEvidence.push({
      路径: path.relative(root, abs).split(path.sep).join('/'),
      给出哈希: given,
      实测哈希: got.sha256,
      哈希一致: given === null ? null : given === got.sha256,
    });
  });

  const ledger = readJson(env.ledgerFile, null);
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const stage = stages.find(item => item?.id === stageId);
  if (ledger === null || typeof ledger !== 'object') errors.push(`账本读不出来：${env.ledgerFile}`);
  else if (!stage) errors.push(`环节 ${stageId} 不存在`);
  else {
    if (stage['状态'] !== '待验收') errors.push(`环节 ${stageId} 状态是「${stage['状态']}」，只有「待验收」才能提交验收落账`);
    if (verdict === 'reject' && Number(stage['退回次数'] ?? 0) >= 2) errors.push(`环节 ${stageId} 退回次数已 2，按规则停手交人定夺，不能再 reject`);
  }

  const debts = readJson(path.join(path.dirname(env.ledgerFile), '挂账.json'), []);
  const debtList = Array.isArray(debts) ? debts : [];
  const clearDebts = Array.isArray(a.clearDebts) ? a.clearDebts : [];
  if (a.clearDebts !== undefined && !Array.isArray(a.clearDebts)) errors.push('clearDebts 必须是数组');
  const addDebts = Array.isArray(a.addDebts) ? a.addDebts : [];
  const conditionalGaps = Array.isArray(a.conditionalGaps) ? a.conditionalGaps : [];
  if (a.addDebts !== undefined && !Array.isArray(a.addDebts)) errors.push('addDebts 必须是数组');
  if (a.conditionalGaps !== undefined && !Array.isArray(a.conditionalGaps)) errors.push('conditionalGaps 必须是数组');
  const allAdds = [...addDebts.map((item, i) => ({ item, label: `addDebts[${i}]`, kind: 'debt' })),
    ...conditionalGaps.map((item, i) => ({ item, label: `conditionalGaps[${i}]`, kind: 'gap' }))];
  // P256/P304：新增待处理要环节唯一目标；清偿要核对条目与本次环节的同笔关系。需要时读一次目标树。
  let goals = null;
  if (allAdds.length > 0 || clearDebts.length > 0) {
    const treePath = path.join(path.dirname(env.ledgerFile), '目标树.json');
    const tree = readJson(treePath, null);
    goals = tree !== null && typeof tree === 'object' && !Array.isArray(tree) && Array.isArray(tree.goals)
      ? tree.goals.filter(goal => goal !== null && typeof goal === 'object' && !Array.isArray(goal))
      : null;
  }
  const stageLinks = goals === null ? null : goals
    .filter(goal => Array.isArray(goal.stageIds) && goal.stageIds.some(id => nonEmpty(id) === stageId))
    .map(goal => nonEmpty(goal.id))
    .filter(id => id !== '');
  const stageUniqueGoal = (() => {
    if (goals === null) return null;
    const formal = goals
      .filter(goal => stageLinks.includes(nonEmpty(goal.id))
        && nonEmpty(goal.source) === 'confirmed' && nonEmpty(goal.status) === 'active')
      .map(goal => nonEmpty(goal.id))
      .filter(id => id !== '');
    return formal.length === 1 ? formal[0] : null;
  })();
  const clearedSeen = new Set();
  clearDebts.forEach((item, i) => {
    const did = nonEmpty(item?.['编号']);
    const reason = nonEmpty(item?.['原因']);
    const result = nonEmpty(item?.['结果']);
    if (did === '') errors.push(`clearDebts[${i}].编号 必填`);
    if (reason === '') errors.push(`clearDebts[${i}].原因 必填（核销原因，不替总控编造）`);
    if (result === '') errors.push(`clearDebts[${i}].结果 必填（可核对结果/证据引用：路径、决策:D#、回执或具体核对结论）`);
    if (did !== '') {
      if (clearedSeen.has(did)) errors.push(`clearDebts 重复点名 ${did}`);
      clearedSeen.add(did);
      const hit = debtList.find(d => d?.['编号'] === did);
      if (!hit) errors.push(`clearDebts 指向的待处理 ${did} 不存在`);
      else if (hit['状态'] !== '未清') errors.push(`待处理 ${did} 状态是「${hit['状态']}」，不是未清，不能核销`);
      else {
        const itemGoal = nonEmpty(hit['关联目标']);
        const itemSource = nonEmpty(hit['来源环节']);
        const related = (stageUniqueGoal !== null && itemGoal === stageUniqueGoal) || itemSource === stageId;
        if (!related) {
          const goalNote = goals === null
            ? '目标树.json 读不出来，无法核对关联目标'
            : `本环节唯一 confirmed+active 目标=${stageUniqueGoal || '无'}`;
          errors.push(`clearDebts[${i}] 待处理 ${did} 与本次环节 ${stageId} 无同笔关系（条目关联目标=${itemGoal || '无'}、来源环节=${itemSource || '无'}；${goalNote}）；只可核销 关联目标=本环节唯一 confirmed+active 目标 或 来源环节=本环节编号 的条目，历史留存由总控显式 clear-debt 单独核销`);
        }
      }
    }
  });
  if (verdict === 'conditional' && allAdds.length === 0) {
    errors.push('conditional 缺的旁证必须落成待处理：conditionalGaps 或 addDebts 至少给一条，不能悄悄算全绿');
  }
  if (verdict === 'reject' && allAdds.length > 0) {
    errors.push('reject 不接受新增待处理（新增待处理只在 pass/conditional 同笔写入）');
  }
  allAdds.forEach(({ item, label }) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${label} 必须是对象（类型/标题/影响/下一步/细节?）`);
      return;
    }
    const type = nonEmpty(item['类型']);
    if (!DEBT_TYPES.includes(type)) errors.push(`${label}.类型 只能是 ${DEBT_TYPES.join(' / ')}（收到 ${type || '空'}）`);
    for (const field of ['标题', '影响', '下一步']) {
      if (nonEmpty(item[field]) === '') errors.push(`${label}.${field} 必填非空`);
    }
    if (item['细节'] !== undefined && typeof item['细节'] !== 'string') errors.push(`${label}.细节 必须是字符串`);
    for (const field of ['关联目标', '来源环节']) {
      if (item[field] !== undefined && nonEmpty(item[field]) !== '') {
        errors.push(`${label}.${field} 由账本自动写入（验收同笔取环节唯一目标与来源环节），总控不填`);
      }
    }
  });
  // P256：新增待处理需要环节唯一挂的正式进行中目标；同时校验同目标未清标题重复。
  if (allAdds.length > 0) {
    if (goals === null) {
      errors.push(`环节 ${stageId} 需要唯一关联目标才能新增待处理，但目标树.json 读不出来；先补齐唯一归属再通过`);
    } else {
      const links = stageLinks;
      if (links.length === 0) {
        errors.push(`环节 ${stageId} 没有挂目标，不能新增待处理；先补齐唯一目标归属再通过`);
      } else if (links.length > 1) {
        errors.push(`环节 ${stageId} 挂了多个目标（${links.join('、')}），不能确定新增待处理的关联目标；先补齐唯一归属再通过`);
      } else {
        const goal = goals.find(item => nonEmpty(item.id) === links[0]) ?? {};
        const source = nonEmpty(goal.source);
        const status = nonEmpty(goal.status);
        if (source !== 'confirmed' || status !== 'active') {
          errors.push(`环节 ${stageId} 的关联目标 ${links[0]} 不合法（source=${source || '空'}，status=${status || '空'}）；须为 confirmed 且 active，先补齐唯一归属再通过`);
        } else {
          const openByTitle = new Map();
          for (const d of debtList) {
            if (d?.['状态'] !== '未清' || nonEmpty(d?.['关联目标']) !== links[0]) continue;
            const title = nonEmpty(d?.['标题']);
            if (title !== '' && !openByTitle.has(title)) openByTitle.set(title, nonEmpty(d?.['编号']) || '（无编号）');
          }
          const batchTitles = new Set();
          allAdds.forEach(({ item, label }) => {
            if (item === null || typeof item !== 'object' || Array.isArray(item)) return;
            const title = nonEmpty(item['标题']);
            if (title === '') return;
            const existing = openByTitle.get(title);
            if (existing !== undefined) errors.push(`${label}.标题 与同一目标 ${links[0]} 下未清待处理 ${existing} 重复：${title}`);
            else if (batchTitles.has(title)) errors.push(`${label}.标题 在同一批新增里重复：${title}`);
            else batchTitles.add(title);
          });
        }
      }
    }
  }
  // 要求变更：先全量校验状态机与引用，再谈写入。
  const requirements = Array.isArray(a.requirements) ? a.requirements : [];
  if (a.requirements !== undefined && !Array.isArray(a.requirements)) errors.push('requirements 必须是数组');
  const reqList = readJson(path.join(path.dirname(env.ledgerFile), '要求.json'), []);
  const reqs = Array.isArray(reqList) ? reqList : [];
  const reqSeen = new Set();
  requirements.forEach((op, i) => {
    const label = `requirements[${i}]`;
    const action = nonEmpty(op?.action);
    if (!['add', 'save', 'set'].includes(action)) { errors.push(`${label}.action 只能是 add / save / set（新增/保存编辑/状态机改）`); return; }
    for (const key of Object.keys(op ?? {})) {
      if (key === 'action' || key === 'id') continue;
      if (((key === '关联目标') && Array.isArray(op[key]) && op[key].length > 0) || /目标|goal/iu.test(key)) {
        errors.push(`${label}: 正式目标账本未上线，不支持非空目标关联（${key}）；本条拒绝`);
      }
    }
    if (action === 'add') {
      if (op.id !== undefined && nonEmpty(String(op.id)) !== '') errors.push(`${label}: add 不接受 id（编号由账本脚本分配）`);
      const text = nonEmpty(op['要求']);
      const strength = nonEmpty(op['强度']);
      if (text === '') errors.push(`${label}: add 必填 要求`);
      else if (text.length > REQ_TEXT_MAX) errors.push(`${label}: 要求 最长 ${REQ_TEXT_MAX} 字符`);
      if (!REQ_STRENGTHS.includes(strength)) errors.push(`${label}: 强度 只能是 ${REQ_STRENGTHS.join(' / ')}`);
      if (op['补充说明'] !== undefined && String(op['补充说明'] ?? '').trim().length > REQ_NOTE_MAX) errors.push(`${label}: 补充说明 最长 ${REQ_NOTE_MAX} 字符`);
      for (const key of ['代价', '用在哪', '不适用', '范围', '到期', '来源', '被取代为', '取代了', '状态']) {
        if (op[key] !== undefined && op[key] !== null && nonEmpty(String(op[key])) !== '') errors.push(`${label}: add 只走 save-requirement 字段（要求/强度/补充说明/关联目标），不支持 ${key}；换支持的字段或先新增再设`);
      }
      if (Array.isArray(op['关联目标']) && op['关联目标'].length > 0) errors.push(`${label}: 目标账本未上线，关联目标 只能为空`);
    } else if (action === 'set') {
      const id = nonEmpty(op.id);
      const hit = reqs.find(r => r?.['id'] === id);
      if (id === '') errors.push(`${label}: set 必填 id`);
      else if (!hit) errors.push(`${label}: 要求 ${id} 不存在`);
      else {
        const from = String(hit['状态'] ?? '');
        const to = nonEmpty(op['状态']);
        if (!REQ_STATES.includes(to)) errors.push(`${label}: 状态 只能是 ${REQ_STATES.join(' / ')}`);
        else if (!REQ_NEXT[from]?.includes(to)) errors.push(`${label}: 状态迁移不合法 ${from} → ${to}（${id}）`);
        if (to === '已被取代') {
          const sup = nonEmpty(op['被取代为']);
          if (sup === '' || sup === id || !reqs.some(r => r?.['id'] === sup)) errors.push(`${label}: 设为已被取代需要 被取代为 指向另一条存在的要求`);
        }
        for (const key of Object.keys(op ?? {})) {
          if (!['action', 'id', '状态', '被取代为'].includes(key)) errors.push(`${label}: set 只接受 状态/被取代为，不支持 ${key}`);
        }
      }
      if (reqSeen.has(`set:${id}`)) errors.push(`${label}: 同一要求 ${id} 在一次事件里出现多次`);
      reqSeen.add(`set:${id}`);
    } else {
      const id = nonEmpty(op.id);
      const hit = reqs.find(r => r?.['id'] === id);
      if (id === '') errors.push(`${label}: save 必填 id（新增用 action:add）`);
      else if (!hit) errors.push(`${label}: 要求 ${id} 不存在`);
      else if (hit['状态'] === '已被取代') errors.push(`${label}: 要求 ${id} 已被取代，是历史终态`);
      else {
        const keys = Object.keys(op ?? {}).filter(k => !['action', 'id'].includes(k));
        if (keys.length === 0) errors.push(`${label}: save 没有给出要改的字段`);
        for (const key of Object.keys(op ?? {})) {
          if (!['action', 'id', '要求', '强度', '状态', '补充说明', '关联目标'].includes(key)) errors.push(`${label}: save 不支持字段 ${key}`);
        }
        if (op['要求'] !== undefined) {
          const text = nonEmpty(op['要求']);
          if (text === '' || text.length > REQ_TEXT_MAX) errors.push(`${label}: 要求 需 1–${REQ_TEXT_MAX} 字符`);
        }
        if (op['强度'] !== undefined && !REQ_STRENGTHS.includes(nonEmpty(op['强度']))) errors.push(`${label}: 强度 只能是 ${REQ_STRENGTHS.join(' / ')}`);
        if (op['状态'] !== undefined) {
          const from = String(hit['状态'] ?? '');
          const to = nonEmpty(op['状态']);
          if (!['生效', '停用'].includes(to)) errors.push(`${label}: save 的 状态 只接受 生效/停用（已被取代用 action:set）`);
          else if (to === from || !REQ_NEXT[from]?.includes(to)) errors.push(`${label}: 状态 ${from} → ${to} 不合法或无变化（${id}）`);
        }
        if (op['补充说明'] !== undefined && String(op['补充说明'] ?? '').trim().length > REQ_NOTE_MAX) errors.push(`${label}: 补充说明 最长 ${REQ_NOTE_MAX} 字符`);
        if (Array.isArray(op['关联目标']) && op['关联目标'].length > 0) errors.push(`${label}: 目标账本未上线，关联目标 只能为空`);
        if (op['关联目标'] !== undefined && !Array.isArray(op['关联目标'])) errors.push(`${label}: 关联目标 必须是数组`);
      }
      if (reqSeen.has(`save:${id}`)) errors.push(`${label}: 同一要求 ${id} 在一次事件里出现多次`);
      reqSeen.add(`save:${id}`);
    }
  });

  return {
    errors, a, requestId, stageId, verdict, receiptAbs, ledger, stage, debtList, clearDebts, allAdds, requirements, reqs,
    evidence: normalizedEvidence,
  };
}

async function runAcceptInner(args, env) {
  const guard = identityError(env);
  if (guard !== null) return guard;
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const requestId = nonEmpty(a.requestId);
  const rawStageId = nonEmpty(a.stageId);
  const ledgerDir = ledgerDirOf(env);
  // P294：同一环节的验收请求跨进程串行（不同环节互不阻塞）；编号与落账序列由 记账.py 项目锁统一编排。
  const lockKey = /^[A-Za-z0-9_-]{1,40}$/u.test(rawStageId) ? rawStageId : sha256(rawStageId).slice(0, 16);
  return withDirLock(path.join(ledgerDir, `.flow-accept-${lockKey}.lock`), async () => {
    const journal = loadJournal(env);
    const existing = requestId === '' ? undefined : journal['事件'][requestId];
    if (existing !== undefined) {
      if (existing['类型'] !== '验收') {
        return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已用于「${existing['类型']}」事件，不能改作验收；换新的 requestId。`, { requestId });
      }
      const payloadHash = sha256(canonical(args));
      if (existing['载荷哈希'] !== payloadHash) {
        return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已提交过另一份验收内容；裁决/回执/变更不可改写，更正请走新的更正流程。`, { requestId, stageId: existing['环节'] });
      }
      return resumeAccept(existing, env);
    }
    // 同一环节已经落账过：换 requestId 再提交（哪怕同裁决/改裁决）一律冲突，保留历史。
    for (const rec of Object.values(journal['事件'])) {
      if (rec?.['类型'] === '验收' && rec['环节'] === rawStageId) {
        return fail('FlowEventConflict', 'stage_already_accepted', `环节 ${rawStageId} 已有验收事件（requestId=${rec['requestId']}，裁决=${rec['裁决']}，状态=${rec['状态']}）；同一环节落账后不可用新请求重复提交或改裁决，请走更正流程。`, { requestId, stageId: rawStageId });
      }
    }
    const checked = validateAccept(args, env);
    if (checked.errors.length > 0) {
      return fail('FlowValidation', 'validation_failed', `验收校验失败（${checked.errors.length} 项），整组零写入：${checked.errors.join('；')}`, { errors: checked.errors, requestId });
    }
    // P297：关键授权守卫（动作映射 accept_stage → requirement-write；校验之后、写事件/账本之前）。
    const guardViolation = requirementGuardViolation({ ledgerFile: env.ledgerFile, action: 'requirement-write' });
    if (guardViolation !== null) {
      return fail('DispatchGuard', guardViolation.code, guardViolation.message);
    }
    const payload = acceptCommitPayload(checked, args, env);
    const record = {
      requestId: checked.requestId,
      类型: '验收',
      载荷哈希: sha256(canonical(args)),
      操作者: env.sessionId,
      时间: new Date().toISOString(),
      环节: checked.stageId,
      裁决: checked.verdict,
      回执: checked.receiptAbs,
      回执哈希: nonEmpty(args.receiptSha256).toLowerCase(),
      ...(nonEmpty(args.rejectionReason) === '' ? {} : { 退回说明: nonEmpty(args.rejectionReason) }),
      证据: checked.evidence,
      证前: payload.before,
      摘要: {
        结论: payload.decision.结论,
        影响面: payload.decision.影响面,
        日期: payload.decision.日期,
      },
      提交: payload,
      计划: null,
      步骤: { 状态已写: false, 决策已写: false, 挂账已写: false, 要求已写: false },
      状态: 'pending',
      结果: null,
      错误: null,
      派生: null,
    };
    // 流程事件读改写一律持 .流程事件.lock；并发请求不会互相覆盖丢事件。
    const inserted = withDirLockSync(path.join(ledgerDir, '.流程事件.lock'), () => {
      const fresh = loadJournal(env);
      const prior = fresh['事件'][checked.requestId];
      if (prior !== undefined) return { existing: prior };
      for (const rec of Object.values(fresh['事件'])) {
        if (rec?.['类型'] === '验收' && rec['环节'] === checked.stageId) return { conflict: rec };
      }
      fresh['事件'][checked.requestId] = record;
      saveJournal(env, fresh);
      return { record };
    });
    if (inserted.conflict !== undefined) {
      return fail('FlowEventConflict', 'stage_already_accepted', `环节 ${checked.stageId} 已有验收事件（requestId=${inserted.conflict['requestId']}）；同一环节落账后不可用新请求重复提交或改裁决，请走更正流程。`, { requestId, stageId: checked.stageId });
    }
    if (inserted.existing !== undefined) {
      const prior = inserted.existing;
      if (prior['类型'] !== '验收' || prior['载荷哈希'] !== record['载荷哈希']) {
        return fail('FlowEventConflict', 'request_conflict', `requestId ${requestId} 已用于另一份验收内容；裁决/回执/变更不可改写，更正请走新的更正流程。`, { requestId, stageId: prior['环节'] });
      }
      return resumeAccept(prior, env);
    }
    appendLog(ledgerDir, {
      requestId: record.requestId, 类型: '验收', 步骤: 'reserved', 环节: record['环节'], 裁决: record['裁决'], 操作者: env.sessionId,
      ...(record['退回说明'] === undefined ? {} : { 退回说明: record['退回说明'] }),
      证据: record['证据'],
    });
    return resumeAccept(record, env);
  });
}

/** P301：验收落账后按账本/事件对账，环节终态释放事件容量持有。 */
export async function runAccept(args, env) {
  const result = await runAcceptInner(args, env);
  syncEventHoldsFor(env);
  return result;
}

function acceptCommitPayload(checked, args, env) {
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const stage = checked.stage ?? {};
  const rootAbs = path.resolve(env.root);
  const receiptAbs = nonEmpty(checked.receiptAbs);
  let receipt = '';
  if (receiptAbs !== '') {
    const rel = path.relative(rootAbs, receiptAbs);
    if (rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)) receipt = rel.split(path.sep).join('/');
  }
  let order = '';
  const rawOrder = nonEmpty(stage['发单']);
  if (rawOrder !== '' && !/^[A-Za-z]:/u.test(rawOrder) && !rawOrder.startsWith('/') && !rawOrder.startsWith('\\')
    && fs.existsSync(path.resolve(env.root, rawOrder))) {
    order = rawOrder.split(path.sep).join('/');
  }
  const requirements = (Array.isArray(a.requirements) ? a.requirements : []).map(op => {
    if (op === null || typeof op !== 'object' || Array.isArray(op)) return {};
    const copy = {};
    for (const key of ['action', 'id', '要求', '强度', '状态', '补充说明', '适用类型', '短规则', '受众', '关联目标', '关联环节', '被取代为']) {
      if (op[key] !== undefined) copy[key] = op[key];
    }
    return copy;
  });
  return {
    requestId: checked.requestId,
    stageId: checked.stageId,
    verdict: checked.verdict,
    by: env.sessionId,
    before: { 状态: nonEmpty(stage['状态']), 退回次数: Number(stage['退回次数'] ?? 0) },
    decision: { 结论: nonEmpty(a.conclusion), 影响面: nonEmpty(a.impact), 日期: new Date().toISOString().slice(0, 10) },
    clearDebts: checked.clearDebts.map(item => ({
      编号: nonEmpty(item?.['编号']),
      原因: nonEmpty(item?.['原因']),
      结果: nonEmpty(item?.['结果']),
    })),
    addDebts: checked.allAdds.map(({ item }) => {
      const entry = {
        类型: nonEmpty(item?.['类型']),
        标题: nonEmpty(item?.['标题']),
        影响: nonEmpty(item?.['影响']),
        下一步: nonEmpty(item?.['下一步']),
      };
      if (typeof item?.['细节'] === 'string' && item['细节'].trim() !== '') entry['细节'] = item['细节'].trim();
      return entry;
    }),
    requirements,
    receipt,
    order,
  };
}

function parseAcceptCommit(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const value = JSON.parse(lines[i]);
      if (value !== null && typeof value === 'object' && typeof value.ok === 'boolean') return value;
    } catch { /* 非 JSON 行继续往前找 */ }
  }
  return null;
}

const ACCEPT_STEP_LABELS = ['状态已写', '决策已写', '挂账已写', '要求已写', '凭据已写'];

function acceptDoneLabels(steps) {
  const s = steps !== null && typeof steps === 'object' ? steps : {};
  return ACCEPT_STEP_LABELS.filter(key => s[key] === true);
}

function acceptPendingLabels(steps) {
  const s = steps !== null && typeof steps === 'object' ? steps : {};
  return ACCEPT_STEP_LABELS.filter(key => s[key] !== true);
}

async function resumeAccept(record, env) {
  const ledgerDir = ledgerDirOf(env);
  const requestId = record['requestId'];
  const stageId = record['环节'];
  const backend = env.backend ?? {};
  if (record['状态'] === 'done' && record['结果'] !== null) {
    return { ...record['结果'], replayed: true };
  }
  const alreadyCommitted = record['提交完成'] === true && record['计划'] !== null
    && typeof record['计划'] === 'object';
  const updateRecord = (mutator) => withDirLockSync(path.join(ledgerDir, '.流程事件.lock'), () => {
    const fresh = loadJournal(env);
    const current = fresh['事件'][requestId];
    if (current === undefined || current['类型'] !== '验收') return null;
    mutator(current);
    saveJournal(env, fresh);
    return current;
  });
  let current = record;
  if (!alreadyCommitted) {
    const runLedger = typeof backend.runLedger === 'function' ? backend.runLedger : null;
    if (runLedger === null) {
      return fail('FlowAccept', 'commit_failed', '后端缺少 runLedger（影子验收需要注入临时工程脚本后端）',
        { requestId, stageId, verdict: record['裁决'], landed: false, done: acceptDoneLabels(record['步骤']), pending: acceptPendingLabels(record['步骤']), retryable: true });
    }
    const argv = ['accept-commit', '--requestId', requestId, '--payload', JSON.stringify(record['提交']), '--by', env.sessionId, '--defer-derived'];
    let out;
    try {
      out = await runLedger({ argv, cwd: env.root, ledgerDir, ledgerFile: env.ledgerFile });
    } catch (error) {
      out = { ok: false, status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
    }
    const parsed = parseAcceptCommit(out?.stdout);
    if (parsed === null || parsed.ok !== true) {
      const message = parsed?.message || String(out?.stderr ?? '').trim() || String(out?.stdout ?? '').trim() || `记账.py 退出码 ${String(out?.status ?? out?.error ?? '未知')}`;
      const code = parsed?.code || 'commit_failed';
      const steps = parsed?.steps ?? record['步骤'] ?? {};
      const retryable = parsed?.retryable !== false;
      const done = Array.isArray(parsed?.done) ? parsed.done.filter(x => ACCEPT_STEP_LABELS.includes(x)) : acceptDoneLabels(steps);
      const pending = Array.isArray(parsed?.pending) ? parsed.pending.filter(x => ACCEPT_STEP_LABELS.includes(x)) : acceptPendingLabels(steps);
      const landed = parsed?.landed === true;
      updateRecord((rec) => {
        rec['状态'] = 'partial';
        rec['错误'] = message;
        rec['步骤'] = {
          ...(rec['步骤'] ?? {}),
          状态已写: steps?.['状态已写'] === true,
          决策已写: steps?.['决策已写'] === true,
          挂账已写: steps?.['挂账已写'] === true,
          要求已写: steps?.['要求已写'] === true,
        };
      });
      appendLog(ledgerDir, { requestId, 类型: '验收', 步骤: 'partial', 环节: stageId, code, error: message });
      return fail('FlowAccept', code, message, {
        requestId, stageId, verdict: record['裁决'], landed, done, pending, retryable,
        ...(record['退回说明'] === undefined ? {} : { 退回说明: record['退回说明'] }),
      });
    }
    // 记账.py 已在项目锁内完成/返回原计划：把计划与步骤回写流程事件（只写事件，由事件锁串行）。
    const plan = parsed.plan !== null && typeof parsed.plan === 'object' ? parsed.plan : record['计划'];
    const steps = parsed.steps !== null && typeof parsed.steps === 'object' ? parsed.steps : {};
    const committed = updateRecord((rec) => {
      rec['计划'] = plan;
      rec['步骤'] = {
        ...(rec['步骤'] ?? {}),
        状态已写: steps['状态已写'] === true,
        决策已写: steps['决策已写'] === true,
        挂账已写: steps['挂账已写'] === true,
        要求已写: steps['要求已写'] === true,
      };
      rec['提交完成'] = true;
      rec['错误'] = null;
    });
    if (committed !== null) current = committed;
  }
  // 派生刷新（账本已落；失败如实返回待刷新，重放只重刷派生不重复记账）
  const effectivePlan = current['计划'] ?? record['计划'];
  let derived;
  if (typeof backend.refreshDerived !== 'function') {
    derived = { ok: false, refreshed: [], pending: ['简报', '交接包', '摘要索引'], skipped: [], missing: [], error: '后端未提供 refreshDerived' };
  } else {
    try {
      const outDerived = await backend.refreshDerived({ root: env.root, ledgerDir, ledgerFile: env.ledgerFile });
      const refreshed = Array.isArray(outDerived?.refreshed) ? outDerived.refreshed : [];
      const pending = Array.isArray(outDerived?.pending) ? outDerived.pending : (outDerived?.ok === true ? [] : ['派生文件']);
      const skipped = Array.isArray(outDerived?.skipped) ? outDerived.skipped : [];
      const missing = Array.isArray(outDerived?.missing) ? outDerived.missing : [];
      derived = { ok: outDerived?.ok === true && pending.length === 0, refreshed, pending, skipped, missing,
        ...(outDerived?.ok === true && pending.length === 0 ? {} : (outDerived?.error ? { error: outDerived.error } : {})) };
    } catch (error) {
      derived = { ok: false, refreshed: [], pending: ['简报', '交接包', '摘要索引'], skipped: [], missing: [], error: error instanceof Error ? error.message : String(error) };
    }
  }
  const changes = {
    decisions: [effectivePlan['决策']],
    debtsCleared: (effectivePlan['清偿'] ?? []).map(item => item['编号'] ?? item.id),
    debtsAdded: (effectivePlan['新增挂账'] ?? []).map(item => item.id ?? item['编号']),
    requirements: (effectivePlan['要求'] ?? []).map(op => ({ action: op.action, id: op.plannedId })),
  };
  const before = current['证前'] ?? record['证前'] ?? { 退回次数: 0 };
  const derivedText = derived.ok
    ? `已刷新（${derived.refreshed.join('、') || '无派生文件'}）`
    : `待刷新（${derived.pending.join('、')}；账本已落，同一 requestId 重放只重刷派生）`;
  const summary = `${stageId} ${current['裁决'] === 'reject' ? '已退回（退回次数=' + (Number(before['退回次数'] ?? 0) + 1) + '）' : current['裁决'] === 'pass' ? '已通过' : '已记条件通过'}｜新增 ${changes.decisions.join('、')}`
    + (changes.debtsCleared.length ? `｜清 ${changes.debtsCleared.join('、')}` : '')
    + (changes.debtsAdded.length ? `｜新增 ${changes.debtsAdded.join('、')}` : '')
    + (changes.requirements.length ? `｜要求 ${changes.requirements.map(r => r.id).join('、')}` : '')
    + `｜派生：${derivedText}｜目标：未改动（未上线，不自动确认达成）`;
  const stageStatus = current['裁决'] === 'reject' ? '已发' : current['裁决'];
  const round = current['裁决'] === 'reject' ? Number(before['退回次数'] ?? 0) + 1 : Number(before['退回次数'] ?? 0);
  const result = {
    ok: true,
    landed: true,
    requestId,
    stageId,
    verdict: current['裁决'],
    stageStatus,
    round,
    changes,
    derived,
    target: '未改动（不自动确认目标达成；关联任务型要求只在任务终态时随事件自动停用；目标完成须另记目标事件）',
    ...(current['退回说明'] === undefined ? {} : { 退回说明: current['退回说明'] }),
    证据: current['证据'] ?? [],
    status: derived.ok ? 'done' : 'partial',
    ...(derived.ok
      ? { next: '按变更摘要向用户汇报；明细用 show --id 或流程事件流水查' }
      : { retryable: true, next: '账本已落；用同一 requestId 重放只重试派生刷新，不会重复记账' }),
    summary,
  };
  updateRecord((rec) => {
    rec['派生'] = derived;
    rec['状态'] = derived.ok ? 'done' : 'partial';
    rec['错误'] = derived.ok ? null : `派生刷新未完成：${derived.pending.join('、')}`;
    rec['结果'] = result;
  });
  appendLog(ledgerDir, { requestId, 类型: '验收', 步骤: derived.ok ? 'done' : 'derived-pending', 环节: stageId, 派生: derived });
  return result;
}

export async function runDispatchStage(args, env) {
  return runDispatch(args, env);
}

export async function runAcceptStage(args, env) {
  return runAccept(args, env);
}

// ─────────────────────────── P222：受限机械落账入口 ───────────────────────────
//
// 与人工 accept_stage 完全分开：没有总控身份闸，也不接受人工自由文本；只处理自动引擎从
// 封存 verifier 生成的受限记录。它不写 流程事件.json，不接受清欠/挂账/要求/目标字段，
// 只调用注入的 runLedger（正式接线是临时/候选 记账.py）与 refreshDerived。

const AUTO_HASH_FIELDS = ['specSha', 'baselineSha', 'evidenceHash', 'resultSha', 'receiptJsonSha', 'receiptMdSha'];
const AUTO_RECORD_FIELDS = new Set([
  'schema', 'actor', 'mode', 'action', 'requestId', 'runId', 'stageId', 'windowId', 'turnSeq',
  'specSha', 'baselineSha', 'evidenceHash', 'resultSha', 'receiptJsonSha', 'receiptMdSha',
  'evidenceDir', 'receiptJsonPath', 'receiptMdPath', 'root', 'ledgerFile', 'rulesRevision',
  'machineVerdict', 'intentAt', 'beforeStatus', 'beforeRound', 'facts',
]);
const AUTO_EMPTY_DERIVED = Object.freeze({ ok: false, refreshed: [], pending: ['简报', '交接包', '摘要索引'], skipped: [], missing: [] });

function autoFail(code, message, extra = {}) {
  return { ok: false, code, error: { name: 'AutoAccept', code, message }, ...extra };
}

function autoPlain(value, max) {
  return String(value ?? '').replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim().slice(0, max);
}

/** 由受限事实生成验收 D 条文本；不接受调用方传入自由结论。 */
export function buildAutoDecision(record) {
  const stageId = nonEmpty(record?.stageId);
  const runId = nonEmpty(record?.runId);
  const evidenceHash = nonEmpty(record?.evidenceHash);
  const receiptJsonSha = nonEmpty(record?.receiptJsonSha);
  const receiptMdSha = nonEmpty(record?.receiptMdSha);
  const impact = `仅环节 ${stageId}；不自动清欠或新增挂账、不增改停用要求、不自动确认目标或改其他环节。`;
  if (record?.action === 'pass') {
    const passed = Number(record?.facts?.passed ?? 0);
    const total = Number(record?.facts?.total ?? 0);
    const conclusion = `自动验收引擎（${AUTO_ACCEPTANCE_ACTOR}）：机器判据通过，硬检查 ${passed}/${total} 全过；runId=${runId}；证据manifest=${evidenceHash}；回执JSON=${receiptJsonSha}；回执MD=${receiptMdSha}。未自动确认目标或清欠。`;
    return { conclusion, impact };
  }
  if (record?.action === 'reject') {
    const round = Number.isInteger(record?.beforeRound) ? record.beforeRound + 1 : '?';
    const failures = Array.isArray(record?.facts?.failures) ? record.facts.failures : [];
    const prefix = `自动验收引擎（${AUTO_ACCEPTANCE_ACTOR}）：确定性失败自动退回（第${round}次）。runId=${runId}；失败：`;
    const suffix = `；证据manifest=${evidenceHash}；回执JSON=${receiptJsonSha}。`;
    const pieces = failures.map(item => {
      const id = autoPlain(item?.id, 64) || '?';
      const expected = autoPlain(item?.expected, 110) || '（未给出）';
      const actual = autoPlain(item?.actual, 140) || '（未给出）';
      return `${id}（期望：${expected}；实测：${actual}）`;
    });
    const full = pieces.join('；');
    const room = 500 - prefix.length - suffix.length;
    let body = full;
    if (body.length > room) {
      const notice = `…（共${pieces.length}项，其余见证据）`;
      body = `${full.slice(0, Math.max(0, room - notice.length))}${notice}`;
    }
    return { conclusion: `${prefix}${body}${suffix}`, impact };
  }
  return null;
}

function validateAutoRecord(record, env) {
  const errors = [];
  const r = record !== null && typeof record === 'object' && !Array.isArray(record) ? record : {};
  const unknown = Object.keys(r).filter(key => !AUTO_RECORD_FIELDS.has(key));
  if (unknown.length > 0) errors.push(`记录含未支持的字段：${unknown.join(', ')}`);
  if (r.schema !== AUTO_ACCEPTANCE_SCHEMA) errors.push('schema 必须是自动验收记录');
  // P292：旧 pending 自动记录（历史 acceptance-engine）与统一入口记录可恢复读取；裁决记录仍只认 acceptance-engine。
  const allowedActors = r.action === 'pending'
    ? [AUTO_ACCEPTANCE_ACTOR, COMPLETION_GATE_ACTOR, IDLE_PENDING_ACTOR]
    : [AUTO_ACCEPTANCE_ACTOR];
  if (!allowedActors.includes(r.actor)) errors.push(`actor 必须是 ${allowedActors.join(' / ')}`);
  if (r.mode !== 'enforce') errors.push('mode 必须是 enforce');
  if (!['pending', 'pass', 'reject'].includes(r.action)) errors.push('action 只能是 pending / pass / reject');
  if (typeof r.runId !== 'string' || !/^run-[a-f0-9]{32}$/u.test(r.runId)) errors.push('runId 形状不对');
  if (typeof r.requestId !== 'string' || r.requestId !== `accept-auto:${r.runId}`) errors.push('requestId 必须是 accept-auto:<runId>');
  if (typeof r.stageId !== 'string' || !/^[A-Z]{1,2}\d{1,4}$/u.test(r.stageId)) errors.push('stageId 形状不对');
  if (typeof r.windowId !== 'string' || r.windowId.trim() === '') errors.push('windowId 必填');
  if (!Number.isInteger(r.turnSeq) || r.turnSeq < 0) errors.push('turnSeq 必须是非负整数');
  for (const key of AUTO_HASH_FIELDS) {
    if (typeof r[key] !== 'string' || !/^[0-9a-f]{64}$/u.test(r[key])) errors.push(`${key} 必须是 64 位小写 SHA256`);
  }
  if (typeof r.intentAt !== 'string' || !Number.isFinite(Date.parse(r.intentAt))) errors.push('intentAt 必须是可解析时间');
  if (!['已发', '进行中', '待验收'].includes(r.beforeStatus)) errors.push('beforeStatus 不合法');
  if (!Number.isInteger(r.beforeRound) || r.beforeRound < 0 || r.beforeRound > 2) errors.push('beforeRound 必须是 0–2 的整数');
  if (r.action === 'pending' && !['已发', '进行中'].includes(r.beforeStatus)) errors.push('pending 的 beforeStatus 必须是已发或进行中');
  if ((r.action === 'pass' || r.action === 'reject') && r.beforeStatus !== '待验收') errors.push('裁决的 beforeStatus 必须是待验收');
  if (r.action === 'reject' && r.beforeRound >= 2) errors.push('退回次数已 2，不允许生成自动退回');
  for (const key of ['evidenceDir', 'receiptJsonPath', 'receiptMdPath']) {
    if (typeof r[key] !== 'string' || r[key].trim() === '') errors.push(`${key} 必填`);
  }
  if (r.action === 'pass') {
    const f = r.facts;
    if (!f || !Number.isInteger(f.passed) || !Number.isInteger(f.total) || f.total < 1 || f.passed !== f.total) {
      errors.push('pass.facts 必须是硬检查全过的整数计数');
    }
    if (!buildAutoDecision(r)) errors.push('无法生成通过结论');
  }
  if (r.action === 'reject') {
    const f = r.facts;
    if (!f || !Array.isArray(f.failures) || f.failures.length === 0
      || !f.failures.every(item => nonEmpty(String(item?.id ?? '')) !== '' && nonEmpty(String(item?.expected ?? '')) !== ''
        && nonEmpty(String(item?.actual ?? '')) !== '')) {
      errors.push('reject.facts.failures 必须列出非空的失败 id、期望与实测');
    } else if (!buildAutoDecision(r)) errors.push('无法生成退回结论');
  }
  if (env === null || typeof env !== 'object' || nonEmpty(env.ledgerFile) === '' || nonEmpty(env.root) === '') {
    errors.push('落账环境缺少 root/ledgerFile');
  } else {
    if (nonEmpty(r.root) !== '' && path.resolve(r.root).toLowerCase() !== path.resolve(env.root).toLowerCase()
      && process.platform === 'win32') errors.push('record.root 与落账环境不一致');
    if (nonEmpty(r.root) !== '' && process.platform !== 'win32' && path.resolve(r.root) !== path.resolve(env.root)) errors.push('record.root 与落账环境不一致');
    if (nonEmpty(r.ledgerFile) !== '' && path.resolve(r.ledgerFile).toLowerCase() !== path.resolve(env.ledgerFile).toLowerCase()
      && process.platform === 'win32') errors.push('record.ledgerFile 与落账环境不一致');
    if (nonEmpty(r.ledgerFile) !== '' && process.platform !== 'win32' && path.resolve(r.ledgerFile) !== path.resolve(env.ledgerFile)) errors.push('record.ledgerFile 与落账环境不一致');
  }
  return errors;
}

function autoStageOf(ledger, stageId) {
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  return stages.find(item => item?.id === stageId) ?? null;
}

function autoStageFacts(stage) {
  if (!stage || typeof stage !== 'object') return null;
  return {
    status: typeof stage['状态'] === 'string' ? stage['状态'] : '',
    round: Number(stage['退回次数'] ?? 0),
    windowId: typeof stage['员工窗口'] === 'string' ? stage['员工窗口'] : '',
  };
}

function autoReadStageEvents(ledgerDir) {
  try {
    const file = path.join(ledgerDir, '环节事件.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/u).filter(line => line.trim() !== '').map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function autoOwnStageEvent(ledgerDir, record, from, to, round) {
  const lower = Date.parse(record.intentAt) - 2000;
  return autoReadStageEvents(ledgerDir).some(event => {
    if (event?.kind !== 'stage' || event.id !== record.stageId || event.from !== from || event.to !== to) return false;
    if (event.by !== AUTO_ACCEPTANCE_ACTOR && event.by !== IDLE_PENDING_ACTOR && event.by !== COMPLETION_GATE_ACTOR) return false;
    if (round !== undefined && Number(event.round ?? 0) !== round) return false;
    // P266/P292：收工自动待验收与统一入口待验收发生在引擎生成记录之前，按 from/to/round+固定操作者认，不卡 2 秒窗口。
    if (event.by === IDLE_PENDING_ACTOR || event.by === COMPLETION_GATE_ACTOR) return true;
    const at = Date.parse(event.at);
    return !Number.isFinite(at) || at >= lower;
  });
}

function autoOwnDecisions(ledgerDir, record) {
  const decisions = readJson(path.join(ledgerDir, '决策.json'), []);
  if (!Array.isArray(decisions)) return [];
  const marker = `runId=${record.runId}`;
  return decisions.filter(item => typeof item?.['结论'] === 'string'
    && item['结论'].startsWith(`自动验收引擎（${AUTO_ACCEPTANCE_ACTOR}）：`)
    && item['结论'].includes(marker));
}

function autoGuardedStop(guardResult, facts, extra = {}) {
  return {
    ok: false,
    code: typeof guardResult?.code === 'string' ? guardResult.code : 'stopped',
    stopped: guardResult?.closed === true ? 'closed' : true,
    closed: guardResult?.closed === true,
    message: typeof guardResult?.message === 'string' ? guardResult.message : '自动验收已停止，不启动新的写入',
    stop: guardResult?.stop ?? null,
    landed: facts?.stage === true && facts?.decision === true,
    factsLanded: facts?.stage === true && facts?.decision === true,
    facts: facts ?? { stage: false, decision: false, derived: false },
    ...extra,
  };
}

/**
 * P222 受限自动落账：单次只执行一种机械动作（收起待验收 / pass / reject）。
 * 同记录重放按账本、环节事件与自动 D 条回读续跑；不会重复迁移、加 D 或增加退回次数。
 * @param record 引擎生成的 dsh-acceptance-auto-verdict/v1 记录
 * @param env {root, ledgerFile, backend:{runLedger,refreshDerived}, guard?}
 */
export async function runAutoAccept(record, env) {
  const errors = validateAutoRecord(record, env);
  if (errors.length > 0) return autoFail('invalid_auto_record', `自动落账记录校验失败（${errors.length} 项）：${errors.join('；')}`, { errors });
  const ledgerDir = path.dirname(env.ledgerFile);
  const backend = env.backend !== null && typeof env.backend === 'object' ? env.backend : {};
  const calls = [];
  const call = async argv => {
    let out;
    try {
      out = typeof backend.runLedger === 'function'
        ? await backend.runLedger({ argv, cwd: env.root, ledgerDir, ledgerFile: env.ledgerFile })
        : { ok: false, status: 1, stdout: '', stderr: '后端缺少 runLedger（自动验收只经注入的候选/临时记账脚本写账）' };
    } catch (error) {
      out = { ok: false, status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) };
    }
    if (out === null || typeof out !== 'object') out = { ok: false, status: 1, stdout: '', stderr: 'runLedger 没有返回结果' };
    const message = String(out.stderr || out.stdout || `退出码 ${out.status ?? '未知'}`).trim();
    calls.push({
      argv,
      ok: out.ok === true,
      status: out.status ?? null,
      stdoutTail: String(out.stdout ?? '').split(/\r?\n/u).filter(Boolean).slice(-3).join(' ').slice(0, 300),
      stderrTail: String(out.stderr ?? '').split(/\r?\n/u).filter(Boolean).slice(-3).join(' ').slice(0, 300),
    });
    return { ok: out.ok === true, out, message };
  };
  const guard = async point => {
    if (typeof env.guard !== 'function') return null;
    try {
      const result = await env.guard({ point, record });
      if (result === null || result === undefined || result === false) return null;
      if (result === true) return { code: 'stopped', message: point };
      return typeof result === 'object' ? result : { code: 'stopped', message: String(result) };
    } catch (error) {
      return { code: 'GUARD_ERROR', message: error instanceof Error ? error.message : String(error) };
    }
  };
  const freshStage = () => autoStageOf(readJson(env.ledgerFile, null), record.stageId);
  const currentLedger = readJson(env.ledgerFile, null);
  if (currentLedger === null || typeof currentLedger !== 'object' || Array.isArray(currentLedger)) {
    return autoFail('ledger_unreadable', '账本读不出来，自动落账零写入', { facts: { stage: false, decision: false, derived: false } });
  }
  const initial = freshStage();
  if (initial === null) return autoFail('stage_missing', `环节 ${record.stageId} 不存在，自动落账零写入`);
  if (nonEmpty(initial['员工窗口']) !== record.windowId) {
    return autoFail('window_mismatch', `环节窗口与 run 不一致（账本 ${nonEmpty(initial['员工窗口']) || '空'}，run ${record.windowId}），让位人工`, {
      conflict: true, facts: autoStageFacts(initial),
    });
  }

  if (record.action === 'pending') {
    const facts = { stage: false, decision: false, derived: false };
    const cur = autoStageFacts(initial);
    if (cur.round !== record.beforeRound) {
      return autoFail('round_changed', `环节退回次数已变为 ${cur.round}（封存 ${record.beforeRound}），让位人工`, { conflict: true, facts: cur });
    }
    if (cur.status === '待验收') {
      if (!autoOwnStageEvent(ledgerDir, record, record.beforeStatus, '待验收', record.beforeRound)) {
        return autoFail('stage_changed_by_other', '环节已由人工或其他路径置为待验收，自动引擎不冒领、不覆盖', { conflict: true, facts: cur, operations: calls });
      }
      return { ok: true, landed: true, alreadyLanded: true, stageId: record.stageId, windowId: record.windowId, stage: cur, facts: { stage: true, decision: false, derived: false }, operations: calls };
    }
    if (cur.status !== record.beforeStatus || !['已发', '进行中'].includes(cur.status)) {
      return autoFail('stage_changed_by_other', `落账前环节状态是「${cur.status}」，与自动意图「${record.beforeStatus}→待验收」不符；让位人工、零覆盖`, { conflict: true, facts: cur, operations: calls });
    }
    const argv = ['set-state', '--id', record.stageId, '--to', '待验收', '--by', AUTO_ACCEPTANCE_ACTOR, '--defer-derived'];
    const g = await guard('pending:set-state');
    if (g !== null) return autoGuardedStop(g, facts, { operations: calls, stageBefore: cur });
    const ran = await call(argv);
    const after = freshStage();
    const next = autoStageFacts(after);
    if (next && next.windowId === record.windowId && next.status === '待验收' && next.round === record.beforeRound) {
      return { ok: true, landed: true, alreadyLanded: false, stageId: record.stageId, windowId: record.windowId, stageBefore: cur, stage: next, requestId: record.requestId, operations: calls };
    }
    if (next && next.windowId === record.windowId && next.status === cur.status && next.round === cur.round && !ran.ok) {
      return autoFail('ledger_write_failed', `写待验收失败：${ran.message}；账本未确认，可用同一自动记录续跑`, {
        retryable: true, facts: { stage: false, decision: false, derived: false }, stageBefore: cur, operations: calls,
      });
    }
    return autoFail('stage_conflict', `写待验收后账本为「${next?.status ?? '不可读'}」/退回 ${next?.round ?? '?'}，与预期不符；停止自动续跑，请人工核对`, {
      conflict: true, facts: next ?? cur, operations: calls,
    });
  }

  // pass / reject：只允许从自动已收拢的「待验收」出发；继续/退回后账本必须能证明是本引擎落的那一步。
  const facts = { stage: false, decision: false, derived: false };
  const cur = autoStageFacts(initial);
  const target = record.action;
  const targetStatus = target === 'pass' ? 'pass' : '已发';
  const targetRound = target === 'pass' ? record.beforeRound : record.beforeRound + 1;
  let alreadyStage = false;
  if (cur.round !== (target === 'pass' ? record.beforeRound : cur.status === '待验收' ? record.beforeRound : targetRound)) {
    return autoFail('round_changed', `环节退回次数是 ${cur.round}，与自动意图不符；让位人工、零覆盖`, { conflict: true, facts: cur, operations: calls });
  }
  if (cur.status === '待验收') {
    if (cur.round !== record.beforeRound) return autoFail('round_changed', '待验收环节退回次数与意图不符；让位人工', { conflict: true, facts: cur, operations: calls });
  } else if (cur.status === targetStatus && cur.round === targetRound
    && autoOwnStageEvent(ledgerDir, record, '待验收', targetStatus, targetRound)) {
    alreadyStage = true;
  } else {
    return autoFail('stage_changed_by_other', `裁决前环节已是「${cur.status}」/退回 ${cur.round}，不是本自动请求可续跑的账本事实；让位人工、零覆盖`, { conflict: true, facts: cur, operations: calls });
  }
  let stageAfter = cur;
  let callStage = null;
  if (!alreadyStage) {
    if (target === 'pass') {
      const reqs = readJson(path.join(ledgerDir, '要求.json'), []);
      const linked = (Array.isArray(reqs) ? reqs : []).filter(item => item && item['状态'] === '生效' && item['适用类型'] === '任务'
        && Array.isArray(item['关联环节']) && item['关联环节'].includes(record.stageId));
      if (linked.length > 0) {
        return autoFail('requirements_would_change', `环节关联着 ${linked.length} 条生效任务型要求，set-state pass 会按既有账本规则停用它们；自动验收不改要求，转人工`, {
          conflict: true, facts: cur, operations: calls,
        });
      }
    }
    const argv = target === 'pass'
      ? ['set-state', '--id', record.stageId, '--to', 'pass', '--by', AUTO_ACCEPTANCE_ACTOR, '--defer-derived']
      : ['reject', '--id', record.stageId, '--by', AUTO_ACCEPTANCE_ACTOR, '--defer-derived'];
    const g = await guard(`verdict:${target === 'pass' ? 'set-state' : 'reject'}`);
    if (g !== null) return autoGuardedStop(g, facts, { operations: calls, stageBefore: cur, stageAfter: cur });
    const ran = await call(argv);
    const after = freshStage();
    const next = autoStageFacts(after);
    if (next && next.windowId === record.windowId && next.status === targetStatus && next.round === targetRound) {
      facts.stage = true;
      stageAfter = next;
      callStage = ran;
    } else if (next && next.windowId === record.windowId && next.status === cur.status && next.round === cur.round && !ran.ok) {
      return autoFail('ledger_write_failed', `写 ${targetStatus} 失败：${ran.message}；账本未确认，可用同一自动记录续跑`, {
        retryable: true, facts, stageBefore: cur, operations: calls,
      });
    } else {
      return autoFail('stage_conflict', `写裁决后账本为「${next?.status ?? '不可读'}」/退回 ${next?.round ?? '?'}，与预期 ${targetStatus}/${targetRound} 不符；停止自动续跑，请人工核对`, {
        conflict: true, facts: next ?? cur, operations: calls,
      });
    }
  } else {
    facts.stage = true;
    stageAfter = cur;
  }

  const decision = buildAutoDecision(record);
  if (decision === null) return autoFail('template_failed', '无法生成受限机器事实模板', { facts, operations: calls });
  let owned = autoOwnDecisions(ledgerDir, record);
  if (owned.length > 1) {
    return autoFail('decision_duplicate', `同一 runId 已存在 ${owned.length} 条自动验收 D 条；停止自动续跑，请人工核对`, {
      conflict: true, facts: { ...facts, decisions: owned.map(item => item.id) }, operations: calls, stage: stageAfter,
    });
  }
  if (owned.length === 0) {
    const g = await guard('verdict:add-decision');
    if (g !== null) return autoGuardedStop(g, facts, { operations: calls, stageBefore: cur, stage: stageAfter, decisionText: decision });
    const argv = ['add-decision', '--结论', decision.conclusion, '--影响面', decision.impact, '--by', AUTO_ACCEPTANCE_ACTOR, '--defer-derived'];
    const ran = await call(argv);
    owned = autoOwnDecisions(ledgerDir, record);
    if (owned.length !== 1) {
      return autoFail('decision_failed', `写自动验收 D 条失败：${ran.ok ? '写后回读未找到，或同一 runId 出现重复' : ran.message}；账本状态已保留，可用同一自动记录续跑`, {
        retryable: true, facts, stageBefore: cur, stage: stageAfter, decisionText: decision, operations: calls,
      });
    }
  }
  const decisionId = owned[0]?.id ?? null;
  facts.decision = true;
  const g = await guard('verdict:refresh-derived');
  if (g !== null) {
    return autoGuardedStop(g, { ...facts, derived: false }, {
      operations: calls, stageBefore: cur, stage: stageAfter, decisionId, derived: { ...AUTO_EMPTY_DERIVED, ok: false, pending: ['派生未刷新（已停止）'] },
      stoppedBeforeDerived: true,
    });
  }
  let derived;
  if (typeof backend.refreshDerived !== 'function') {
    derived = { ...AUTO_EMPTY_DERIVED, refreshed: [], pending: [...AUTO_EMPTY_DERIVED.pending], error: '后端未提供 refreshDerived' };
  } else {
    try {
      const out = await backend.refreshDerived({ root: env.root, ledgerDir, ledgerFile: env.ledgerFile });
      const refreshed = Array.isArray(out?.refreshed) ? out.refreshed : [];
      const pending = Array.isArray(out?.pending) ? out.pending : (out?.ok === true ? [] : ['派生文件']);
      const skipped = Array.isArray(out?.skipped) ? out.skipped : [];
      const missing = Array.isArray(out?.missing) ? out.missing : [];
      derived = { ok: out?.ok === true && pending.length === 0, refreshed, pending, skipped, missing,
        ...(pending.length === 0 && out?.ok !== true ? { error: 'refreshDerived 未确认成功' } : {}),
        ...(out?.error ? { error: out.error } : {}) };
    } catch (error) {
      derived = { ...AUTO_EMPTY_DERIVED, refreshed: [], pending: [...AUTO_EMPTY_DERIVED.pending], error: error instanceof Error ? error.message : String(error) };
    }
  }
  facts.derived = derived.ok === true;
  const base = {
    ok: derived.ok === true,
    landed: true,
    factsLanded: true,
    alreadyLanded: alreadyStage && owned.length > 0,
    requestId: record.requestId,
    stageId: record.stageId,
    verdict: target,
    stageStatus: targetStatus,
    round: targetRound,
    stageBefore: alreadyStage ? { status: record.beforeStatus, round: record.beforeRound, windowId: record.windowId } : cur,
    stage: stageAfter,
    changes: { decisions: decisionId === null ? [] : [decisionId], debtsCleared: [], debtsAdded: [], requirements: [], goals: [] },
    decisionId,
    derived,
    facts,
    operations: calls,
    target: '未改动（自动验收不确认目标、不清欠、不增改停用要求、不改其他环节）',
    ...(target === 'reject' ? { rejectionReason: decision.conclusion } : {}),
  };
  if (derived.ok !== true) {
    return {
      ...base,
      code: 'derived_pending',
      retryable: true,
      partial: true,
      error: { name: 'AutoAccept', code: 'derived_pending', message: '账本状态与自动验收 D 条已落；派生刷新待完成，同一 requestId 重放只重试派生' },
    };
  }
  return base;
}

/**
 * P186：总控专用目标事件工具（默认关闭，config.goalEvent === true 才注册）。
 * 只把总控给出的用户原话/出处/依据机械交给账本 记账.py goal-event：
 * 校验、requestId 幂等/冲突、目标树与关联要求原子提交、回读与派生刷新全由脚本完成。
 */
export async function runGoalEvent(args, env) {
  const guard = identityError(env);
  if (guard !== null) return guard;
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const requestId = nonEmpty(a.requestId);
  if (!/^[A-Za-z0-9_.:-]{3,100}$/u.test(requestId)) {
    return fail('GoalEvent', 'invalid_request', 'requestId 必填（3–100 位字母数字或 _ . : -）；同一事件重试沿用同一个。');
  }
  const actionMap = {
    create: '创建', adjust: '调整', abandon: '放弃', achieve: '完成',
    candidate: '顶层候选', confirmCandidate: '确认候选', decompose: '拆解', configureDepth: '拆解配置',
    创建: '创建', 调整: '调整', 放弃: '放弃', 完成: '完成',
    顶层候选: '顶层候选', 确认候选: '确认候选', 拆解: '拆解', 拆解配置: '拆解配置',
  };
  const action = actionMap[nonEmpty(a.action ?? a.动作)];
  if (action === undefined) {
    return fail('GoalEvent', 'invalid_action', 'action 只能是 create / adjust / abandon / achieve / candidate / confirmCandidate / decompose / configureDepth（拆解只在建环节同笔发生，单独拆解被拒；用户目标改/弃只认用户明确指示）。');
  }
  const ledgerDir = ledgerDirOf(env);
  const backend = env.backend ?? {};
  const runLedger = typeof backend.runLedger === 'function'
    ? backend.runLedger
    : async ({ argv, cwd, ledgerDir: dir }) => {
      // argv 契约与注入后端一致：只传子命令与参数，脚本路径由执行方拼且只拼一次。
      const script = path.join(dir || ledgerDir, '记账.py');
      const ran = spawnSync(env.python || 'python', [script, ...argv], {
        cwd: cwd || env.root, env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, encoding: 'utf8', windowsHide: true, timeout: 120000,
      });
      return { ok: ran.status === 0, status: ran.status ?? 1, stdout: ran.stdout ?? '', stderr: ran.stderr ?? '' };
    };
  const argv = ['goal-event', '--requestId', requestId, '--动作', action, '--by', env.sessionId];
  const push = (flag, value) => {
    const text = nonEmpty(value);
    if (text !== '') argv.push(flag, text);
  };
  push('--id', a.id);
  push('--title', a.title);
  push('--parentId', a.parentId);
  push('--验收口径', a.acceptance ?? a['验收口径']);
  push('--原话', a.quote ?? a['原话']);
  push('--出处', a.ref ?? a['出处']);
  push('--依据', a.basis ?? a['依据']);
  push('--来源', a.source ?? a['来源']);
  push('--newTitle', a.newTitle);
  if (a.layer !== undefined && a.layer !== null && nonEmpty(String(a.layer)) !== '') {
    argv.push('--层数', String(a.layer).trim());
  } else if (a['层数'] !== undefined && a['层数'] !== null && nonEmpty(String(a['层数'])) !== '') {
    argv.push('--层数', String(a['层数']).trim());
  }
  let out;
  try {
    out = await runLedger({ argv, cwd: env.root, ledgerDir, ledgerFile: env.ledgerFile });
  } catch (error) {
    return fail('GoalEvent', 'run_failed', `跑 记账.py goal-event 失败：${error instanceof Error ? error.message : String(error)}`);
  }
  const stdout = nonEmpty(out?.stdout);
  if (out?.ok !== true) {
    const why = nonEmpty(out?.stderr) || stdout || `记账.py 退出码 ${String(out?.status ?? '未知')}`;
    return fail('GoalEvent', 'rejected', why);
  }
  const stored = latestGoalEventResult(ledgerDir, requestId) ?? {};
  const summary = nonEmpty(stored.summary) || (stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).pop() ?? '');
  const result = {
    ok: true,
    requestId,
    action: nonEmpty(stored.action) || action,
    goalId: nonEmpty(stored.goalId) || nonEmpty(a.id) || '',
    status: nonEmpty(stored.status) || 'done',
    stoppedRequirements: Array.isArray(stored.stoppedRequirements) ? stored.stoppedRequirements : [],
    derived: stored.derived !== undefined && stored.derived !== null ? stored.derived : null,
    summary,
    next: '按回执向用户汇报变化；目标进度由账本自动投影，完成不再由程序推断。',
  };
  return result;
}

function latestGoalEventResult(ledgerDir, requestId) {
  try {
    const file = path.join(ledgerDir, '目标事件.jsonl');
    if (!fs.existsSync(file)) return null;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/u).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const row = JSON.parse(lines[i]);
        if (row !== null && typeof row === 'object' && row.requestId === requestId
          && row['类型'] === '目标' && row['结果'] !== null && typeof row['结果'] === 'object') {
          return row['结果'];
        }
      } catch { /* 非 JSON 行跳过 */ }
    }
  } catch { /* 读不到按无结构化结果处理 */ }
  return null;
}

/** 只读查询一条事件（短回执的按需明细入口；不写盘）。 */
export function readFlowEvent(requestId, env) {
  const denied = identityError(env);
  if (denied !== null) return denied;
  const journal = loadJournal(env);
  const rec = journal['事件'][nonEmpty(requestId)];
  return rec === undefined ? { ok: false, error: '找不到该事件' } : { ok: true, event: rec };
}
