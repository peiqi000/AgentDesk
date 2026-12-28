/**
 * P176/P183：把现有看板模型与正式目标树适配成最终前端脚本消费的 bundle。
 *
 * 边界：
 * - 环节 / 要求 / 待处理 / 决策 / 回看来自本项目账本模型，不读取任何原型冻结数据；
 * - 目标只来自 `<账本目录>\目标树.json` 的 confirmed 节点；
 * - 长期要求与目标的关联只认 `要求.json` 每条记录的 `关联目标`（目标稳定内部 id）；
 *   目标树里的 requirementIds 不再作为真相源，读到也忽略、不回写；
 * - 决策与待处理的归属只是只读推导，不写回、不改原文；
 * - 未授权项目只给不可读占位，不带任何账本字段。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  GOAL_STATUS_LABELS,
  goalTreeFileName,
  goalTreePathForLedger,
  loadGoalTree,
} from './contract.js';
import { projectDebts } from '../../common/debt-projection.js';

const OPEN_DEBT_STATE = '未清';
const CLOSED_DEBT_STATE = '已清';
const UNASSIGNED_GOAL = null;
export const EVIDENCE_FIELDS = Object.freeze(['发单', '回执', '验收判定']);
export const EVIDENCE_FIELD_LABELS = Object.freeze({ 发单: '发单', 回执: '员工回执', 验收判定: '验收判定' });
const EVIDENCE_DECISION_RE = /^决策:(D[0-9]+)$/u;
const EVIDENCE_PATH_ILLEGAL_RE = /[\u0000-\u001f\u007f<>:"|?*]/u;
const EVIDENCE_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;
const EVIDENCE_PATH_MAX = 1024;

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function exactText(value) {
  return typeof value === 'string' ? value : '';
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * P199：登记路径与候选 记账.py 同一口径（词法层）。
 * 只允许工程根内相对路径；分隔符 / 与 \ 等价，但空段、.、..、盘符、冒号、UNC 与
 * Windows 非法/保留名全部拒绝。返回拆开的路径段，供真实路径解析再校验一次。
 */
export function evidencePathParts(value) {
  if (typeof value !== 'string') return { ok: false, reason: '路径不是字符串' };
  if (value.length === 0) return { ok: false, reason: '路径为空' };
  if (value.length > EVIDENCE_PATH_MAX) return { ok: false, reason: `路径过长（最多 ${EVIDENCE_PATH_MAX} 字符）` };
  if (value !== value.trim()) return { ok: false, reason: '路径首尾不能有空白' };
  if (value.startsWith('/') || value.startsWith('\\')) {
    return { ok: false, reason: '只允许相对路径，不能以分隔符开头（绝对路径/UNC）' };
  }
  if (EVIDENCE_PATH_ILLEGAL_RE.test(value)) {
    return { ok: false, reason: '路径含非法字符、盘符或协议样式' };
  }
  const parts = value.split(/[\\/]/u);
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      return { ok: false, reason: '路径不能含空段、单点或 ..' };
    }
    if (part.endsWith(' ') || part.endsWith('.')) {
      return { ok: false, reason: '路径段不能以空格或点结尾' };
    }
    if (EVIDENCE_RESERVED_RE.test(part)) {
      return { ok: false, reason: '路径含系统保留文件名' };
    }
  }
  return { ok: true, parts };
}

function strictlyInside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * P199：读侧/展示侧统一的凭据文件定位。只做 stat/realpath，不读取正文。
 * 返回 {ok:true, realPath, name, size} 或 {ok:false, state:'invalid'|'missing'|'forbidden', reason}。
 */
export function inspectEvidenceFile(rootPath, ref) {
  const lexical = evidencePathParts(ref);
  if (!lexical.ok) return { ok: false, state: 'invalid', reason: lexical.reason };
  const rootText = nonEmpty(rootPath);
  if (rootText === '' || !path.isAbsolute(rootText)) {
    return { ok: false, state: 'invalid', reason: '项目根目录未登记或不是绝对路径' };
  }
  const rootAbs = path.resolve(rootText);
  let rootReal = '';
  try {
    rootReal = fs.realpathSync(rootAbs);
  } catch {
    return { ok: false, state: 'missing', reason: '项目根目录不存在' };
  }
  const abs = path.resolve(rootAbs, ...lexical.parts);
  if (!strictlyInside(path.resolve(rootAbs), abs)) {
    return { ok: false, state: 'forbidden', reason: '路径解析后越出本项目工程根' };
  }
  let realPath = '';
  try {
    realPath = fs.realpathSync(abs);
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? error.code : '';
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, state: 'missing', reason: '文件不存在' };
    }
    return { ok: false, state: 'invalid', reason: '路径无法解析' };
  }
  if (!strictlyInside(rootReal, realPath)) {
    return { ok: false, state: 'forbidden', reason: '路径经符号链接/junction 解析后越出本项目工程根' };
  }
  let stat = null;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, state: 'missing', reason: '文件不存在' };
  }
  if (!stat.isFile()) return { ok: false, state: 'invalid', reason: '目标不是常规文件' };
  return { ok: true, realPath, name: path.basename(abs), size: stat.size };
}

/**
 * P199：把账本里的凭据字段归一为前端只读引用。绝不读取文件正文。
 * status: unregistered / unwritten / ready / missing / invalid / forbidden / decision / decision-missing
 */
export function makeEvidenceRef(stage, field, options = {}) {
  const fieldLabel = EVIDENCE_FIELD_LABELS[field] || field;
  const base = {
    field,
    fieldLabel,
    registered: false,
    status: field === '验收判定' ? 'unwritten' : 'unregistered',
    kind: 'none',
    ref: null,
    name: '',
    decisionId: '',
    openable: false,
    text: field === '验收判定' ? '未单独成文（未登记）' : '未登记',
  };
  const raw = plainObject(stage) ? stage[field] : undefined;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return base;
  if (typeof raw !== 'string' || raw !== raw.trim()) {
    return { ...base, registered: true, status: 'invalid', text: '已登记 · 登记值不可用' };
  }
  if (field === '验收判定') {
    const decision = EVIDENCE_DECISION_RE.exec(raw);
    if (decision !== null) {
      const decisionId = decision[1];
      const known = options.decisionIds instanceof Set
        ? options.decisionIds.has(decisionId)
        : Array.isArray(options.decisionIds) && options.decisionIds.includes(decisionId);
      if (!known) {
        return {
          ...base,
          registered: true,
          status: 'decision-missing',
          kind: 'decision',
          ref: raw,
          name: decisionId,
          decisionId,
          text: `已登记 · 决策记录不存在（${decisionId}）`,
        };
      }
      return {
        ...base,
        registered: true,
        status: 'decision',
        kind: 'decision',
        ref: raw,
        name: decisionId,
        decisionId,
        openable: true,
        text: `已登记 · ${decisionId}`,
      };
    }
    if (raw.startsWith('决策:')) {
      return { ...base, registered: true, status: 'invalid', text: '已登记 · 决策引用格式不合法' };
    }
  }
  const lexical = evidencePathParts(raw);
  if (!lexical.ok) {
    return { ...base, registered: true, status: 'invalid', kind: 'file', text: '已登记 · 登记值不可用' };
  }
  const displayName = lexical.parts[lexical.parts.length - 1];
  const inspected = inspectEvidenceFile(options.rootPath, raw);
  if (inspected.ok) {
    return {
      ...base,
      registered: true,
      status: 'ready',
      kind: 'file',
      ref: raw,
      name: inspected.name,
      openable: true,
      size: inspected.size,
      text: `已登记 · ${inspected.name}`,
    };
  }
  if (inspected.state === 'forbidden') {
    return {
      ...base,
      registered: true,
      status: 'forbidden',
      kind: 'file',
      name: displayName,
      text: '已登记 · 路径越界，拒绝打开',
    };
  }
  if (inspected.state === 'missing') {
    return {
      ...base,
      registered: true,
      status: 'missing',
      kind: 'file',
      ref: raw,
      name: displayName,
      text: `已登记 · 文件不存在（${displayName}）`,
    };
  }
  return {
    ...base,
    registered: true,
    status: 'invalid',
    kind: 'file',
    ref: raw,
    name: displayName,
    text: '已登记 · 登记值不可用',
  };
}

export function buildEvidenceForStage(stage, options = {}) {
  const evidence = {};
  for (const field of EVIDENCE_FIELDS) evidence[field] = makeEvidenceRef(stage, field, options);
  return evidence;
}

function formatClock(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isoClock(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

/**
 * P259：计划树只读投影的阶段口径。
 * pass → done；已发/进行中 → doing；待验收 → accepting；其余（作废、conditional 等）→ other。
 */
function planPhaseOf(status) {
  if (status === 'pass') return 'done';
  if (status === '已发' || status === '进行中') return 'doing';
  if (status === '待验收') return 'accepting';
  return 'other';
}

/** P259：员工窗短编号＝会话 id 去掉 `session-` 前缀后取前 8 位；没有则空串。 */
function shortWindowOf(windowId) {
  const text = nonEmpty(windowId);
  if (text === '') return '';
  const bare = text.startsWith('session-') ? text.slice('session-'.length) : text;
  return bare.slice(0, 8);
}

/**
 * P259：一次带齐计划树后续所有视图所需只读数据的 `planTree` 投影。
 * - goals 只来自 目标树.json 的 confirmed 节点，按目标树先序（父在前、同级按创建时间稳定排序）；
 * - stages 纳入账本全部环节，目标归属由 目标树.json 的 stageIds 派生（同一环节多处挂靠取先序第一个）；
 * - queue 来自 buildPanoramaSnapshot 传入的进程内队列快照，只收 goalId 属于本项目正式目标的票据；
 * - 每个数据块独立降级：读不到时该块给空数组/0，planTree.ok=false 并写明 reason，不抛错。
 */
function buildPlanTree({ goalTree, tasks, generatedAt, queueSnapshot }) {
  let reason = '';
  if (goalTree.state === 'invalid') reason = `目标树.json 不可用：${nonEmpty(goalTree.error) || '读不到'}`;
  else if (goalTree.state === 'missing') reason = '目标树.json 不存在';
  else if (goalTree.state === 'unconfirmed') reason = '目标树.json 没有已确认目标';
  else if (goalTree.state === 'empty') reason = '目标树.json 没有可用目标';

  const confirmedGoals = Array.isArray(goalTree.goals) ? goalTree.goals : [];
  const goals = confirmedGoals.map(goal => ({
    id: goal.internalId,
    number: goal.number,
    parentId: goal.parentInternalId ?? '',
    parentNumber: goal.parentNumber ?? '',
    title: goal.title,
    origin: goal.originLabel,
    status: goal.status,
    statusLabel: goal.statusLabel,
    acceptance: nonEmpty(goal.raw?.['验收口径']),
    createdAt: goal.createdAtRaw,
  }));
  const goalIds = new Set(confirmedGoals.map(goal => goal.internalId));
  const stageGoalId = new Map();
  for (const goal of confirmedGoals) {
    for (const stageId of (Array.isArray(goal.stageIds) ? goal.stageIds : [])) {
      if (!stageGoalId.has(stageId)) stageGoalId.set(stageId, goal.internalId);
    }
  }
  const stages = Object.values(tasks).map(task => {
    const raw = plainObject(task.raw) ? task.raw : {};
    const status = nonEmpty(raw['状态']);
    const phase = planPhaseOf(status);
    const openedAt = nonEmpty(raw['开窗时间']);
    const finishedAt = phase === 'done' || phase === 'accepting' ? nonEmpty(raw['最近动作']) : '';
    return {
      id: task.id,
      name: task.name,
      status,
      phase,
      goalId: stageGoalId.get(task.id) ?? '',
      openedAt,
      finishedAt,
      shortWindow: shortWindowOf(task.window),
    };
  });
  const queue = [];
  const rawTickets = Array.isArray(queueSnapshot?.tickets) ? queueSnapshot.tickets : [];
  rawTickets.forEach((item, index) => {
    if (!plainObject(item)) return;
    const goalId = nonEmpty(item.goalId);
    if (goalId === '' || !goalIds.has(goalId)) return;
    const position = Number.isInteger(item.position) && item.position > 0 ? item.position : index + 1;
    queue.push({
      ticketId: nonEmpty(item.ticketId),
      position,
      title: nonEmpty(item.title),
      waitedMs: Number.isFinite(item.waitedMs) && item.waitedMs >= 0 ? item.waitedMs : 0,
      goalId,
    });
  });
  const counts = {
    activeGoals: goals.filter(goal => goal.status === 'active').length,
    achievedGoals: goals.filter(goal => goal.status === 'achieved').length,
    doing: stages.filter(stage => stage.phase === 'doing').length,
    accepting: stages.filter(stage => stage.phase === 'accepting').length,
    queued: queue.length,
  };
  return {
    ok: reason === '',
    reason,
    snapshotAt: isoClock(generatedAt),
    goals,
    stages,
    queue,
    counts,
  };
}

/** 演示 builder 同一口径：内容前缀的【中】/【低】/【高】只用于展示分级。 */
function severityOf(text) {
  return text.startsWith('【中】') ? '中' : text.startsWith('【低】') ? '低' : text.startsWith('【高】') ? '高' : '未分级';
}

function linkedStageForDebt(raw, id, tasks) {
  for (const field of ['来源环节', '关联环节', 'taskId', '环节']) {
    const value = nonEmpty(raw[field]);
    if (value !== '' && Object.hasOwn(tasks, value)) return value;
  }
  const prefix = id.split('-', 1)[0];
  if (prefix !== '' && Object.hasOwn(tasks, prefix)) return prefix;
  const batch = nonEmpty(raw['清偿批次']);
  if (batch !== '' && Object.hasOwn(tasks, batch)) return batch;
  return null;
}

function matchedStageRefs(text, impact, tasks) {
  const refs = [];
  const pattern = /(?<![A-Za-z0-9])P(\d{1,4})(?![A-Za-z0-9])/gu;
  for (const field of [text, impact]) {
    for (const match of String(field ?? '').matchAll(pattern)) {
      const candidate = `P${match[1]}`;
      if (!Object.hasOwn(tasks, candidate) || refs.includes(candidate)) continue;
      refs.push(candidate);
    }
  }
  return refs;
}

/**
 * 单个已授权项目的真实只读 bundle。
 * @param {object} input { model, project:{名,根,账本}, generatedAt? }
 */
export function buildProjectBundle(input) {
  const model = input?.model;
  if (!plainObject(model) || model.ok !== true) throw new Error('buildProjectBundle 需要 buildModel 成功的模型');
  const project = input?.project ?? {};
  const name = nonEmpty(project['名']) || nonEmpty(model.project) || '（未命名项目）';
  const generatedAt = input?.generatedAt instanceof Date ? input.generatedAt : model.generatedAt;
  const clock = formatClock(generatedAt);
  const ledgerFile = nonEmpty(model.ledgerFile);
  // P300：优先消费读取方传入的同一份 state/contract 归一目标树（同请求每个账本只读一次）。
  const goalTree = plainObject(input?.goalTree)
    ? input.goalTree
    : loadGoalTree(goalTreePathForLedger(ledgerFile));
  const canSaveRequirements = input?.canSaveRequirements === true;
  const rootPath = nonEmpty(project['根']);
  const decisionIds = new Set(
    (Array.isArray(model.allDecisions) ? model.allDecisions : [])
      .filter(plainObject)
      .map(item => nonEmpty(item.id))
      .filter(Boolean),
  );

  // 环节：原文保留在 raw，前端字段只做展示映射。
  const tasks = {};
  for (const raw of Array.isArray(model.stages) ? model.stages : []) {
    if (!plainObject(raw)) continue;
    const id = nonEmpty(raw.id);
    if (id === '' || Object.hasOwn(tasks, id)) continue;
    const opened = exactText(raw['开窗时间']);
    const last = exactText(raw['最近动作']);
    const returns = Number(raw['退回次数']);
    tasks[id] = {
      id,
      name: nonEmpty(raw['名称']) || nonEmpty(raw.name) || id,
      status: nonEmpty(raw['状态']),
      date: opened !== '' ? opened.slice(0, 10) : '',
      time: opened !== '' ? opened : last,
      last,
      window: nonEmpty(raw['员工窗口']),
      returns: Number.isFinite(returns) ? Math.max(0, Math.trunc(returns)) : 0,
      goal: UNASSIGNED_GOAL,
      goalLinks: [],
      evidence: buildEvidenceForStage(raw, { rootPath, decisionIds }),
      raw,
    };
  }

  // 长期要求：保留原文与全部原始字段；目标关联只认 要求.json 的 关联目标（稳定内部 id）。
  const requirements = {};
  for (const raw of Array.isArray(model.requirements) ? model.requirements : []) {
    if (!plainObject(raw)) continue;
    const id = nonEmpty(raw.id);
    if (id === '' || Object.hasOwn(requirements, id)) continue;
    const note = nonEmpty(raw['补充说明']) || nonEmpty(raw['说明']) || nonEmpty(raw.note);
    const declaredLinks = Array.isArray(raw['关联目标'])
      ? raw['关联目标'].map(item => nonEmpty(item)).filter(item => item !== '')
      : [];
    const declaredTaskLinks = Array.isArray(raw['关联环节'])
      ? raw['关联环节'].map(item => nonEmpty(item)).filter(item => item !== '')
      : [];
    // P186：旧无 适用类型 的记录按全局读；三类适用范围互斥，生命周期只看结构化字段。
    const scopeType = nonEmpty(raw['适用类型'])
      || (declaredLinks.length > 0 ? '目标' : (declaredTaskLinks.length > 0 ? '任务' : '全局'));
    requirements[id] = {
      id,
      text: exactText(raw['要求']),
      status: nonEmpty(raw['状态']),
      strength: nonEmpty(raw['强度']),
      scopeType,
      stopSource: nonEmpty(raw['停用来源']),
      stopReason: exactText(raw['停用原因']),
      stopObjects: Array.isArray(raw['停用对象']) ? raw['停用对象'].map(nonEmpty).filter(Boolean) : [],
      stopEvent: nonEmpty(raw['停用触发事件']),
      stopTime: nonEmpty(raw['停用时间']),
      stopOperator: nonEmpty(raw['停用操作者']),
      restoreReason: exactText(raw['恢复原因']),
      restoreTime: nonEmpty(raw['恢复时间']),
      restoreOperator: nonEmpty(raw['恢复操作者']),
      restoreQuote: exactText(raw['恢复用户指示']),
      restoreRef: exactText(raw['恢复出处']),
      autoStopped: nonEmpty(raw['状态']) === '停用' && nonEmpty(raw['停用来源']) === '关联对象结束',
      declaredTaskLinks,
      linkedTaskIds: [],
      date: nonEmpty(raw['日期']),
      note,
      rawScope: exactText(raw['范围']),
      cost: exactText(raw['代价']),
      usage: exactText(raw['用在哪']),
      notApplicable: exactText(raw['不适用']),
      expiry: exactText(raw['到期']),
      source: exactText(raw['来源']),
      replacedBy: exactText(raw['被取代为']),
      replaces: exactText(raw['取代了']),
      batch: exactText(raw['批次']),
      linkedInternalIds: [],
      linkedGoals: [],
      declaredLinks,
      raw,
    };
  }
  for (const requirement of Object.values(requirements)) {
    requirement.linkedTaskIds = requirement.declaredTaskLinks.filter(stageId => Object.hasOwn(tasks, stageId));
    if (requirement.scopeType === '全局') {
      requirement.linkedInternalIds = [];
      requirement.linkedGoals = [];
    }
  }

  // 目标：只把 confirmed 节点映射给前端；显示编号 id 由服务端派生。
  const goalBundle = [];
  for (const goal of goalTree.goals) {
    const linkedTasks = goal.stageIds.filter(stageId => Object.hasOwn(tasks, stageId));
    const counts = {};
    let firstTaskTime = '';
    let lastTaskTime = '';
    for (const stageId of linkedTasks) {
      const task = tasks[stageId];
      counts[task.status] = (counts[task.status] || 0) + 1;
      const opened = exactText(task.raw?.['开窗时间']);
      const last = exactText(task.raw?.['最近动作']);
      const firstAt = opened || last;
      const lastAt = last || opened;
      if (firstAt !== '' && (firstTaskTime === '' || Date.parse(firstAt) < Date.parse(firstTaskTime))) firstTaskTime = firstAt;
      if (lastAt !== '' && (lastTaskTime === '' || Date.parse(lastAt) > Date.parse(lastTaskTime))) lastTaskTime = lastAt;
    }
    const quotes = goal.quotes.map(quote => ({
      text: quote.text,
      excerpt: quote.excerpt === true,
      ref: quote.ref,
      time: quote.time,
      session: quote.session,
      seq: quote.seq,
    }));
    const mapped = {
      id: goal.number,
      internalId: goal.internalId,
      parent: goal.parentNumber || 'root',
      title: goal.title,
      source: goal.source,
      origin: goal.origin,
      originLabel: goal.originLabel,
      basis: goal.basis,
      creator: goal.creator,
      status: goal.status,
      statusLabel: GOAL_STATUS_LABELS[goal.status] || goal.status,
      statusNote: goal.statusNote,
      quotes,
      requirements: [],
      notes: goal.notes,
      stages: linkedTasks,
      tasks: linkedTasks,
      counts,
      createdAt: goal.createdAt,
      createdAtOriginal: goal.createdAtRaw,
      current: goal.isCurrent === true,
      acceptance: nonEmpty(goal.raw?.['验收口径']),
      adjustedFrom: nonEmpty(goal.raw?.['调整自']),
      history: Array.isArray(goal.raw?.history) ? goal.raw.history : [],
      raw: goal.raw,
    };
    // P186：目标进度只从账本直接环节自动投影；P300 起优先直接消费 state 的唯一投影读数。
    const stateProjection = (input?.stateFacts ?? model.stateFacts)?.goalProjections?.[goal.internalId];
    const projection = plainObject(stateProjection)
      ? {
        total: Number(stateProjection.total) || 0,
        passed: Number(stateProjection.passed) || 0,
        running: Number(stateProjection.running) || 0,
        returned: Number(stateProjection.returned) || 0,
        pendingAcceptance: Number(stateProjection.pendingAcceptance) || 0,
        closed: Number(stateProjection.closed) || 0,
        allEnded: stateProjection.allEnded === true,
        awaitingCompletionRecord: stateProjection.awaitingCompletionRecord === true,
      }
      : (() => {
        const computed = { total: linkedTasks.length, passed: 0, running: 0, returned: 0, pendingAcceptance: 0, closed: 0, allEnded: false };
        for (const stageId of linkedTasks) {
          const rawStage = tasks[stageId].raw || {};
          const status = nonEmpty(rawStage['状态']);
          const returns = Number(rawStage['退回次数']);
          if (status === 'pass') computed.passed += 1;
          if (status === '已发' || status === '进行中') computed.running += 1;
          if (status === '待验收') computed.pendingAcceptance += 1;
          if (Number.isFinite(returns) && returns > 0) computed.returned += 1;
          if (status === 'pass' || status === '作废') computed.closed += 1;
        }
        computed.allEnded = computed.total > 0 && computed.closed === computed.total;
        computed.awaitingCompletionRecord = goal.status === 'active' && computed.allEnded;
        return computed;
      })();
    mapped.projection = projection;
    if (goal.legacyId !== '') mapped.legacyId = goal.legacyId;
    if (goal.removedStrategy !== null) mapped.removedStrategy = goal.removedStrategy;
    if (firstTaskTime !== '') mapped.firstTaskTime = firstTaskTime;
    if (lastTaskTime !== '') mapped.lastTaskTime = lastTaskTime;
    goalBundle.push(mapped);
  }

  // 要求 → 目标：只按 要求.json 的 关联目标 精确映射到已确认且存在的目标（稳定内部 id）。
  // 不扩写父子祖先后代，不读目标树的 requirementIds；找不到的 id 仅留在 raw 里供核对。
  const goalByInternal = new Map(goalBundle.map(goal => [goal.internalId, goal]));
  for (const requirement of Object.values(requirements)) {
    const linkedInternalIds = [];
    for (const internalId of (requirement.scopeType !== '任务' ? requirement.declaredLinks : [])) {
      if (!goalByInternal.has(internalId) || linkedInternalIds.includes(internalId)) continue;
      linkedInternalIds.push(internalId);
    }
    requirement.linkedInternalIds = linkedInternalIds;
    requirement.linkedGoals = linkedInternalIds.map(internalId => goalByInternal.get(internalId).id);
    for (const internalId of linkedInternalIds) {
      goalByInternal.get(internalId).requirements.push(requirement.id);
    }
  }

  // 环节 → 主归属目标（按目标展示顺序第一个声明该环节的目标）。
  const goalByStage = new Map();
  for (const goal of goalBundle) {
    for (const stageId of goal.tasks) {
      if (!goalByStage.has(stageId)) goalByStage.set(stageId, []);
      goalByStage.get(stageId).push(goal);
    }
  }
  for (const task of Object.values(tasks)) {
    const links = goalByStage.get(task.id) ?? [];
    task.goal = links.length > 0 ? links[0].id : UNASSIGNED_GOAL;
    task.goalLinks = links.map(goal => ({ id: goal.id, title: goal.title }));
  }

  // 待处理：P303 直接消费看板模型的共用投影（同一份 projectDebts 结果），不再另算第二套。
  // 分类只看显式 关联目标 与正式目标状态；缺失/冲突归「关联待核」，不用来源/编号前缀/批次兜底归属。
  const allDebts = Array.isArray(model.allDebts) ? model.allDebts : [];
  const projectionGoals = goalTree.goals.map(goal => ({
    id: nonEmpty(goal.internalId),
    status: nonEmpty(goal.status),
    source: nonEmpty(goal.source),
  }));
  const debtProjection = plainObject(model.debtProjection)
    ? model.debtProjection
    : projectDebts({ debts: allDebts, goals: projectionGoals });
  const debtProjectionItems = Array.isArray(debtProjection.items) ? debtProjection.items : [];
  const debts = [];
  for (const item of debtProjectionItems) {
    if (!plainObject(item)) continue;
    const { 分类: categoryRaw, actionable, blockers, ...raw } = item;
    // P300：未清口径全链统一为 状态 === '未清'（投影 items 只含未清条目）。
    if (nonEmpty(raw['状态']) !== OPEN_DEBT_STATE) continue;
    const id = nonEmpty(raw['编号']);
    if (id === '') continue;
    const legacyContent = exactText(raw['内容']);
    const title = exactText(raw['标题']);
    const impact = exactText(raw['影响']);
    const nextStep = exactText(raw['下一步']);
    const detail = exactText(raw['细节']);
    const type = exactText(raw['类型']);
    const sourceStage = nonEmpty(raw['来源环节']);
    const goalInternalId = nonEmpty(raw['关联目标']);
    const text = legacyContent !== '' ? legacyContent : title;
    const taskId = linkedStageForDebt(raw, id, tasks);
    const explicitGoal = goalInternalId === '' ? null : goalByInternal.get(goalInternalId) ?? null;
    const category = nonEmpty(categoryRaw) || '关联待核';
    const keepGoal = (category === '在途候选' || category === '历史留存') && explicitGoal !== null;
    const goal = keepGoal ? explicitGoal.id : UNASSIGNED_GOAL;
    debts.push({
      id,
      text,
      severity: severityOf(text),
      batch: exactText(raw['清偿批次']) || exactText(raw['批次']),
      status: exactText(raw['状态']),
      task: taskId,
      goal,
      goalLinks: keepGoal ? [{ id: explicitGoal.id, title: explicitGoal.title }] : [],
      // P256：待处理新字段（旧条目为空的保持可读，界面按 内容 回退显示）。
      title,
      type,
      impact,
      nextStep,
      detail,
      sourceStage,
      goalInternalId,
      raw,
      // P303：四类投影逐条结果（可读可筛；不改原文与旧字段）。
      分类: category,
      actionable: actionable === true,
      blockers: Array.isArray(blockers) ? blockers.map(nonEmpty).filter(text => text !== '') : [],
    });
  }
  const projectionCounts = plainObject(debtProjection.counts)
    ? { ...debtProjection.counts }
    : {
      total: allDebts.length, open: debts.length, closed: 0,
      candidate: 0, historical: 0, unverified: debts.length, actionable: 0,
    };

  // 决策：先按结论、再按影响面匹配真实环节号；首个有目标归属的为主归类。
  const goalRank = new Map(goalBundle.map((goal, index) => [goal.id, index]));
  const goalByDisplay = new Map(goalBundle.map(goal => [goal.id, goal]));
  const allDecisions = Array.isArray(model.allDecisions) ? model.allDecisions : [];
  const decisions = [];
  for (const raw of allDecisions) {
    if (!plainObject(raw)) continue;
    const id = nonEmpty(raw.id);
    if (id === '') continue;
    const text = exactText(raw['结论']);
    const impact = exactText(raw['影响面']);
    const refs = matchedStageRefs(text, impact, tasks);
    const mappedGoals = [];
    for (const ref of refs) {
      const goalId = tasks[ref]?.goal;
      if (goalId && goalRank.has(goalId) && !mappedGoals.includes(goalId)) mappedGoals.push(goalId);
    }
    const primary = mappedGoals.length > 0 ? mappedGoals[0] : UNASSIGNED_GOAL;
    const related = primary === null ? [] : [primary, ...mappedGoals.slice(1).sort((a, b) => goalRank.get(a) - goalRank.get(b))];
    decisions.push({
      id,
      text,
      impact,
      date: exactText(raw['日期']),
      batch: exactText(raw['批次']),
      goalRefs: refs,
      goal: primary,
      relatedGoals: related,
      goalLinks: related.map(goalId => ({ id: goalId, title: goalByDisplay.get(goalId)?.title ?? '' })),
      raw,
    });
  }

  const currentGoal = goalBundle.find(goal => goal.current) || null;
  const hasTree = goalBundle.length > 0;
  const noFacts = Object.keys(tasks).length === 0 && Object.keys(requirements).length === 0 && debts.length === 0 && decisions.length === 0;
  let subtitle = '';
  if (hasTree) subtitle = `${goalBundle.length} 个已确认目标${currentGoal ? ` · 当前主线 ${currentGoal.id}` : ''}`;
  else if (goalTree.state === 'invalid') subtitle = '目标树不可用，账本事实仍可查看';
  else if (goalTree.state === 'unconfirmed') subtitle = '尚无经确认的目标树';
  else if (noFacts) subtitle = '账本已登记，暂无记录';
  else subtitle = `账本已登记 ${Object.keys(tasks).length} 个环节，尚未建立目标树`;
  const root = {
    id: 'root',
    title: goalTree.root.title || name,
    subtitle: goalTree.root.subtitle || subtitle,
    status: 'active',
    ultimate: goalTree.root.ultimate,
    placeholder: !hasTree,
  };

  const issueCount = goalTree.issues.length;
  let disclaimer = '数据取自本项目真实账本。目标树只来自正式确认文件；长期要求与目标的关联取自 要求.json 的 关联目标（稳定内部 id）；要求、待办、决策与回看均按账本事实展示。';
  if (goalTree.state === 'invalid') {
    disclaimer = `数据取自本项目真实账本。目标树文件不可用（${goalTree.error}），其它账本事实仍正常展示。`;
  } else if (!hasTree) {
    disclaimer = '数据取自本项目真实账本。本项目尚无经确认的正式目标树；环节、待处理与决策保持未归属/未归类，长期要求按 关联目标 显示为全局适用。';
  } else if (issueCount > 0) {
    disclaimer += `目标树有 ${issueCount} 条降级诊断，详见只读数据中的 goalTree.issues。`;
  }

  const meta = {
    project: name,
    title: '项目账本',
    snapshotAt: clock,
    taskCount: Object.keys(tasks).length,
    openDebtCount: debts.length,
    // P303：四类投影计数（与 data.debtProjection.counts 同一份）。
    debtCounts: projectionCounts,
    decisionCount: decisions.length,
    requirementCount: Object.keys(requirements).length,
    goalCount: goalBundle.length,
    source: `${name} 账本：账本.json、要求.json、挂账.json、决策.json、进度检查点.jsonl、计划.json（只读；要求经 记账.py 授权写入）`,
    disclaimer,
    decisionGoalRule: '决策目标归类为只读推导：沿结论、影响面明确提到的员工环节号及其正式目标归属归并；最先提到且有归属的为主归类，其余列兼及目标；未提到则未归类，原文不改写。',
    debtGoalRule: '待处理分类按显式 关联目标 与正式目标状态：进行中目标→在途候选；终态目标→历史留存（保留原目标展示）；缺关联目标、目标不存在/未确认/状态未知或冲突→关联待核；可办仅在途候选且同时有执行授权、前置条件已满足、无冲突。',
    numbering: '层级编号：一级 G1、G2…；子目标为父编号加同级序号，如 G3.1；同级按创建时间稳定排序；内部 id 与 legacyId 保留用于核对。',
    ui: '正式全景 · 数据来自真实账本',
    goalTreeState: goalTree.state,
    goalTreeError: goalTree.error,
  };

  const recap = plainObject(model.recap) ? model.recap : null;
  const plans = Array.isArray(recap?.plans) ? recap.plans : [];
  const planTree = buildPlanTree({ goalTree, tasks, generatedAt, queueSnapshot: input?.queueSnapshot });
  return {
    id: name,
    name,
    batch: nonEmpty(model.batch) || '—',
    tagline: hasTree
      ? `${goalBundle.length} 个已确认目标${currentGoal ? ` · 主线 ${currentGoal.id}` : ''}`
      : goalTree.state === 'invalid'
        ? '目标树不可用 · 账本事实仍可查看'
        : '正式账本 · 尚未建立目标树',
    snapshotAt: clock,
    hasGoalTree: hasTree,
    sourceKind: 'real-ledger',
    canSaveRequirements,
    rootPath,
    meta,
    root,
    goals: goalBundle,
    tasks,
    requirements,
    debts,
    // P303：共用投影读数（items 已在 debts 中逐条带 分类/actionable/blockers）。
    debtProjection: {
      counts: projectionCounts,
      reconciled: debtProjection.reconciled === true,
      anomalies: Array.isArray(debtProjection.anomalies) ? debtProjection.anomalies : [],
    },
    decisions,
    recent: Array.isArray(model.recap?.recent) ? model.recap.recent : [],
    recap,
    // P227：计划也从同一个 model.recap 投影到顶层，旧字段一个不变；不可读项目只给空数组。
    plans,
    planGroups: Array.isArray(recap?.planGroups) ? recap.planGroups : [],
    nextPlan: recap?.nextPlan ?? null,
    planTree,
    goalTree: {
      state: goalTree.state,
      ok: goalTree.ok,
      available: goalTree.available,
      error: goalTree.error,
      file: goalTreeFileName(),
      issues: goalTree.issues,
      quarantined: goalTree.quarantined ?? 0,
      total: goalTree.total,
      currentGoalInternalId: currentGoal?.internalId ?? null,
    },
  };
}

/**
 * 未授权 / 读不到本项目的安全占位：只有登记名与错误原因，没有任何账本内容。
 */
export function buildUnavailableProject(name, reason, generatedAt = new Date()) {
  const label = nonEmpty(name) || '（未命名项目）';
  const why = nonEmpty(reason) || '项目暂时读不到';
  const clock = formatClock(generatedAt);
  return {
    id: label,
    name: label,
    batch: '—',
    tagline: `读不到：${why}`,
    snapshotAt: clock,
    hasGoalTree: false,
    sourceKind: 'unavailable',
    canSaveRequirements: false,
    rootPath: '',
    readError: why,
    meta: {
      project: label,
      title: '读不到本项目',
      snapshotAt: clock,
      taskCount: 0,
      openDebtCount: 0,
      debtCounts: { total: 0, open: 0, closed: 0, candidate: 0, historical: 0, unverified: 0, actionable: 0 },
      decisionCount: 0,
      requirementCount: 0,
      goalCount: 0,
      source: '',
      disclaimer: `本项目暂时读不到：${why}。不展示任何账本内容，也不借用其它项目的数据。`,
      decisionGoalRule: '',
      debtGoalRule: '',
      numbering: '',
      ui: '正式全景 · 本项目不可读',
    },
    root: {
      id: 'root',
      title: label,
      subtitle: `读不到：${why}`,
      status: 'active',
      ultimate: null,
      placeholder: true,
    },
    goals: [],
    tasks: {},
    requirements: {},
    debts: [],
    debtProjection: {
      counts: { total: 0, open: 0, closed: 0, candidate: 0, historical: 0, unverified: 0, actionable: 0 },
      reconciled: true,
      anomalies: [],
    },
    decisions: [],
    recent: [],
    recap: null,
    plans: [],
    planGroups: [],
    nextPlan: null,
    planTree: {
      ok: false,
      reason: `读不到本项目：${why}`,
      snapshotAt: isoClock(generatedAt),
      goals: [],
      stages: [],
      queue: [],
      counts: { activeGoals: 0, achievedGoals: 0, doing: 0, accepting: 0, queued: 0 },
    },
    goalTree: {
      state: 'unavailable',
      ok: false,
      available: false,
      error: why,
      file: goalTreeFileName(),
      issues: [],
      quarantined: 0,
      total: 0,
      currentGoalInternalId: null,
    },
  };
}

export { formatClock, severityOf, OPEN_DEBT_STATE, CLOSED_DEBT_STATE };
