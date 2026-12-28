/**
 * P176/P183：正式目标树 `目标树.json` 的只读契约与降级解析。
 *
 * 只有 `source: "confirmed"` 的节点会进入正式 bundle；候选节点、缺必填字段、
 * 重复 id、孤儿与成环节点全部隔离并在 issues 留诊断，不拖垮其它账本视图。
 * 层级编号只由父子关系与创建时间派生，内部 id 与 legacyId 保持不变。
 * 目标树只描述结构/状态/来源；旧字段 requirementIds 不再是关联真相源，
 * 解析时忽略且不回写 —— 长期要求与目标的关联只认 要求.json 每条记录的 关联目标。
 */

import fs from 'node:fs';
import path from 'node:path';

export const GOAL_STATUS_LABELS = {
  active: '进行中',
  achieved: '已达成',
  abandoned: '已放弃',
  adjusted: '已调整',
};

export const GOAL_SOURCE_LABELS = {
  candidate: '候选',
  confirmed: '已确认',
};

const VALID_STATUSES = new Set(Object.keys(GOAL_STATUS_LABELS));
const VALID_SOURCES = new Set(Object.keys(GOAL_SOURCE_LABELS));

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value) {
  return typeof value === 'string' ? value : '';
}

function trimmed(value) {
  return textOf(value).trim();
}

function stringList(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    const text = trimmed(item);
    if (text !== '' && !out.includes(text)) out.push(text);
  }
  return out;
}

function normalizeQuotes(raw, goalId, createdAt) {
  const quotes = [];
  if (Array.isArray(raw.quotes)) {
    for (const item of raw.quotes) {
      if (!plainObject(item) || typeof item.text !== 'string' || item.text.length === 0) continue;
      const seq = Number(item.seq);
      quotes.push({
        text: item.text,
        excerpt: item.excerpt === true,
        ref: trimmed(item.ref),
        time: trimmed(item.time),
        session: trimmed(item.session),
        seq: Number.isFinite(seq) && item.seq !== '' && item.seq !== null && item.seq !== undefined ? seq : null,
      });
    }
    return quotes;
  }
  const common = {
    ref: trimmed(raw.ref),
    time: trimmed(raw.time),
    session: trimmed(raw.session),
    seq: Number.isFinite(Number(raw.seq)) && raw.seq !== '' && raw.seq !== null && raw.seq !== undefined ? Number(raw.seq) : null,
  };
  if (typeof raw.quote === 'string' && raw.quote.length > 0) {
    quotes.push({ text: raw.quote, excerpt: false, ...common });
  }
  if (typeof raw.excerpt === 'string' && raw.excerpt.length > 0) {
    quotes.push({ text: raw.excerpt, excerpt: true, ...common });
  }
  return quotes;
}

function normalizeRoot(raw) {
  const root = { title: '', subtitle: '', ultimate: null };
  if (!plainObject(raw.root)) return { root, issues: [] };
  root.title = trimmed(raw.root.title);
  root.subtitle = trimmed(raw.root.subtitle);
  const issues = [];
  if (raw.root.ultimate !== undefined && raw.root.ultimate !== null) {
    const ultimate = raw.root.ultimate;
    if (!plainObject(ultimate) || typeof ultimate.text !== 'string' || ultimate.text.length === 0) {
      issues.push({ kind: 'invalid-root', message: 'root.ultimate 缺少非空 text，已忽略根目标原话' });
    } else {
      const seq = Number(ultimate.seq);
      root.ultimate = {
        text: ultimate.text,
        ref: trimmed(ultimate.ref),
        time: trimmed(ultimate.time),
        session: trimmed(ultimate.session),
        seq: Number.isFinite(seq) && ultimate.seq !== '' && ultimate.seq !== null && ultimate.seq !== undefined ? seq : null,
      };
    }
  }
  return { root, issues };
}

function emptyResult(file, state, error = '') {
  return {
    state,
    ok: state !== 'invalid',
    available: false,
    error,
    issues: [],
    file,
    root: { title: '', subtitle: '', ultimate: null },
    currentGoalId: null,
    goals: [],
    total: 0,
  };
}

/**
 * 把已解析的 `目标树.json` JSON 值归一成正式内部结构。
 * @param raw JSON 值
 * @param options { file?:string }
 */
export function normalizeGoalTree(raw, options = {}) {
  const file = textOf(options.file);
  if (!plainObject(raw)) {
    return { ...emptyResult(file, 'invalid', '目标树.json 顶层应为对象'), issues: [{ kind: 'invalid-file', message: '目标树.json 顶层应为对象' }] };
  }
  if (!Array.isArray(raw.goals)) {
    return { ...emptyResult(file, 'invalid', '目标树.json 缺少 goals 数组'), issues: [{ kind: 'invalid-file', message: '目标树.json 缺少 goals 数组' }] };
  }

  const issues = [];
  const { root, issues: rootIssues } = normalizeRoot(raw);
  issues.push(...rootIssues);
  const seenIds = new Set();
  const accepted = new Map();

  raw.goals.forEach((item, index) => {
    if (!plainObject(item)) {
      issues.push({ kind: 'invalid-node', index, message: `第 ${index + 1} 条目标不是对象，已隔离` });
      return;
    }
    const id = trimmed(item.id);
    if (id === '') {
      issues.push({ kind: 'missing-id', index, message: `第 ${index + 1} 条目标缺少稳定 id，已隔离` });
      return;
    }
    if (seenIds.has(id)) {
      issues.push({ kind: 'duplicate-id', id, index, message: `目标 id「${id}」重复，后出现的第 ${index + 1} 条已隔离` });
      return;
    }
    seenIds.add(id);

    const title = trimmed(item.title);
    if (title === '') {
      issues.push({ kind: 'invalid-node', id, index, message: `目标「${id}」缺少标题，已隔离` });
      return;
    }
    const source = trimmed(item.source);
    if (!VALID_SOURCES.has(source)) {
      issues.push({ kind: 'invalid-node', id, index, message: `目标「${id}」source 只能是 candidate 或 confirmed，已隔离` });
      return;
    }
    if (source !== 'confirmed') {
      issues.push({ kind: 'unconfirmed', id, index, message: `目标「${id}」仍是候选（未确认），不进入正式只读 bundle` });
      return;
    }
    const status = trimmed(item.status);
    if (!VALID_STATUSES.has(status)) {
      issues.push({ kind: 'invalid-node', id, index, message: `目标「${id}」status 不在 active/achieved/abandoned/adjusted 内，已隔离` });
      return;
    }
    const createdAtRaw = trimmed(item.createdAt);
    const createdAtMs = Date.parse(createdAtRaw);
    if (createdAtRaw === '' || !Number.isFinite(createdAtMs)) {
      issues.push({ kind: 'invalid-node', id, index, message: `目标「${id}」缺少可解析的 createdAt，已隔离` });
      return;
    }
    let parentInternalId = null;
    if (item.parentId !== undefined && item.parentId !== null && item.parentId !== '') {
      if (typeof item.parentId !== 'string' || item.parentId.trim() === '') {
        issues.push({ kind: 'invalid-node', id, index, message: `目标「${id}」parentId 必须是非空字符串或 null，已隔离` });
        return;
      }
      parentInternalId = item.parentId.trim();
    }

    let legacyId = '';
    if (item.legacyId !== undefined && item.legacyId !== null) {
      if (typeof item.legacyId === 'string' || Number.isFinite(item.legacyId)) {
        legacyId = String(item.legacyId).trim();
      } else {
        issues.push({ kind: 'invalid-field', id, message: `目标「${id}」legacyId 类型不对，已忽略该旧号` });
      }
    }
    const stageIds = stringList(item.stageIds);
    if (stageIds === null && item.stageIds !== undefined) {
      issues.push({ kind: 'invalid-field', id, message: `目标「${id}」stageIds 应为字符串数组，已按空关联处理` });
    }
    const notes = stringList(item.notes);
    if (notes === null && item.notes !== undefined) {
      issues.push({ kind: 'invalid-field', id, message: `目标「${id}」notes 应为字符串数组，已按空说明处理` });
    }
    let removedStrategy = null;
    if (item.removedStrategy !== undefined && item.removedStrategy !== null) {
      if (plainObject(item.removedStrategy) && trimmed(item.removedStrategy.title) !== '' && trimmed(item.removedStrategy.text) !== '') {
        removedStrategy = { title: trimmed(item.removedStrategy.title), text: trimmed(item.removedStrategy.text) };
      } else {
        issues.push({ kind: 'invalid-field', id, message: `目标「${id}」removedStrategy 需含 title/text，已忽略` });
      }
    }
    const quotes = normalizeQuotes(item, id, createdAtRaw);
    const originRaw = trimmed(item.来源);
    const origin = originRaw === '总控拆解' ? 'controller' : 'user';
    accepted.set(id, {
      internalId: id,
      parentInternalId,
      title,
      source,
      origin,
      originLabel: origin === 'controller' ? '总控拆解' : '用户',
      basis: trimmed(item.依据),
      creator: trimmed(item.创建者),
      status,
      statusLabel: GOAL_STATUS_LABELS[status],
      statusNote: trimmed(item.statusNote),
      createdAt: new Date(createdAtMs).toISOString(),
      createdAtRaw,
      createdAtMs,
      inputIndex: index,
      quote: textOf(item.quote),
      excerpt: textOf(item.excerpt),
      quotes,
      notes: notes ?? [],
      candidateNote: trimmed(item.candidateNote),
      removedStrategy,
      legacyId,
      stageIds: stageIds ?? [],
      raw: item,
    });
  });

  // 迭代清掉孤儿（父节点不存在、未确认或已被隔离的子树）。
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, node] of [...accepted.entries()]) {
      if (node.parentInternalId === null) continue;
      if (accepted.has(node.parentInternalId)) continue;
      accepted.delete(id);
      issues.push({ kind: 'orphan', id, message: `目标「${id}」的父节点「${node.parentInternalId}」不存在或已隔离，节点已隔离` });
      changed = true;
    }
  }

  const children = new Map();
  for (const node of accepted.values()) {
    const key = node.parentInternalId ?? '__root__';
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(node);
  }
  const byCreated = (a, b) => a.createdAtMs - b.createdAtMs || a.inputIndex - b.inputIndex;
  for (const list of children.values()) list.sort(byCreated);

  // 从根可达的是合法森林；不可达节点处在环上或挂在环下，一并隔离。
  const roots = children.get('__root__') ?? [];
  const reached = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const node = stack.pop();
    if (reached.has(node.internalId)) continue;
    reached.add(node.internalId);
    for (const kid of children.get(node.internalId) ?? []) stack.push(kid);
  }
  for (const [id, node] of [...accepted.entries()]) {
    if (reached.has(id)) continue;
    accepted.delete(id);
    issues.push({ kind: 'cycle', id, message: `目标「${id}」的父子链成环或无法从项目根到达，节点已隔离` });
  }

  const ordered = [];
  function assign(node, parentNumber, depth, ordinal) {
    const number = depth === 0 ? `G${ordinal}` : `${parentNumber}.${ordinal}`;
    node.number = number;
    node.parentNumber = parentNumber;
    node.depth = depth;
    ordered.push(node);
    const kids = (children.get(node.internalId) ?? []).sort(byCreated);
    kids.forEach((kid, index) => {
      if (accepted.has(kid.internalId)) assign(kid, number, depth + 1, index + 1);
    });
  }
  roots.forEach((rootNode, index) => {
    if (accepted.has(rootNode.internalId)) assign(rootNode, null, 0, index + 1);
  });

  let currentGoalId = trimmed(raw.currentGoalId) || null;
  if (currentGoalId !== null && !accepted.has(currentGoalId)) {
    issues.push({ kind: 'unknown-current', id: currentGoalId, message: `currentGoalId「${currentGoalId}」未指向可用且已确认的目标，当前主线保持未标记` });
    currentGoalId = null;
  }
  for (const node of ordered) node.isCurrent = node.internalId === currentGoalId;

  const realIssues = issues.filter(issue => issue.kind !== 'invalid-field');
  if (ordered.length === 0) {
    if (issues.length === 0) {
      return { ...emptyResult(file, 'empty'), root, issues, total: 0 };
    }
    const onlyUnconfirmed = issues.every(issue => issue.kind === 'unconfirmed');
    if (onlyUnconfirmed) {
      return { ...emptyResult(file, 'unconfirmed'), root, issues, total: 0 };
    }
    const error = `目标树.json 没有可用目标（${issues.length} 条问题已隔离）`;
    return { ...emptyResult(file, 'invalid', error), issues, root, total: 0 };
  }
  const state = issues.length > 0 ? 'partial' : 'ready';
  return {
    state,
    ok: true,
    available: true,
    error: '',
    issues,
    file,
    root,
    currentGoalId,
    goals: ordered,
    total: ordered.length,
    quarantined: realIssues.filter(issue => ['invalid-node', 'missing-id', 'duplicate-id', 'orphan', 'cycle', 'unconfirmed'].includes(issue.kind)).length,
  };
}

/**
 * 读 `<账本目录>\目标树.json`：不存在＝尚未建立；坏 JSON＝invalid；都不抛。
 * @param file 目标树文件绝对路径
 */
export function loadGoalTree(file) {
  const target = textOf(file);
  if (target === '') return emptyResult(target, 'missing');
  if (!fs.existsSync(target)) return emptyResult(target, 'missing');
  let text = '';
  try {
    text = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      ...emptyResult(target, 'invalid', `读不了目标树.json：${why}`),
      issues: [{ kind: 'read-error', message: `读不了目标树.json：${why}` }],
    };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return {
      ...emptyResult(target, 'invalid', `目标树.json 不是合法 JSON：${why}`),
      issues: [{ kind: 'invalid-json', message: `目标树.json 不是合法 JSON：${why}` }],
    };
  }
  return normalizeGoalTree(value, { file: target });
}

/**
 * P300：直接从共享 state 的 goalTree/读取状态归一目标树，不重复读文件、不重复判定缺失/损坏。
 * state 的 inputs.files['目标树.json'].read 为 missing/broken/ok，对应同一 missing/invalid/ready 契约。
 */
export function goalTreeFromState(state, options = {}) {
  const file = textOf(options.file);
  const info = state?.inputs?.files?.['目标树.json'];
  const read = trimmed(info?.read);
  const missing = Array.isArray(state?.missing)
    ? state.missing.find(item => plainObject(item) && trimmed(item.source) === '目标树.json')
    : null;
  if (read === 'missing' || read === '') return emptyResult(file, 'missing');
  if (read !== 'ok') {
    const why = trimmed(missing?.reason) || '目标树.json 读不到或已损坏';
    return {
      ...emptyResult(file, 'invalid', why),
      issues: [{ kind: 'read-error', message: why }],
    };
  }
  return normalizeGoalTree(state?.goalTree ?? null, { file });
}

export function goalTreeFileName() {
  return '目标树.json';
}

export function goalTreePathForLedger(ledgerFile) {
  return path.join(path.dirname(ledgerFile), goalTreeFileName());
}
