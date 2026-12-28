/**
 * P320：指挥全景「用量与费用」只读聚合。
 *
 * 边界：
 * - 只读宿主内置 `sessionQuery` 的会话目录与原始事件（listSessions/readSession；兼容 listEvents）；
 * - 计价完全使用插件内嵌价表（embedded-pricing.js），不在运行时读取外部插件/配置/存储；
 * - 不写账本/设置/外部插件文件，不发网络请求；冷会话扫描缓存只在插件自有目录（usage-scan.js）；
 * - 按项目归属逐会话读取原始事件，汇总 token、调用次数与 CNY 估算费用；
 * - 目录服务失败才降级为 unavailable；单会话读取/解析失败只跳过并计数，不影响其它会话。
 */

import { estimateEmbeddedCost } from './embedded-pricing.js';
import {
  USAGE_SCAN_MAX_FALLBACK_SESSIONS,
  USAGE_SCAN_SESSION_TIMEOUT_MS,
  USAGE_SCAN_TOTAL_TIMEOUT_MS,
  scanColdSessionUsages,
} from './usage-scan.js';

export const USAGE_CURRENCY = 'CNY';
export const USAGE_TIMEOUT_MS = 60000;
export const USAGE_CALL_TIMEOUT_MS = USAGE_TIMEOUT_MS;
export const USAGE_TOTAL_TIMEOUT_MS = 120000;
export const USAGE_SESSION_TIMEOUT_MS = 15000;
export const USAGE_SESSION_CONCURRENCY = 2;
export const USAGE_CACHE_TTL_MS = 45000;

const VALID_ID_MAX = 512;
const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'];

function textOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function round(value, digits) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const factor = 10 ** digits;
  return Math.round((number + Number.EPSILON) * factor) / factor;
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function isoTime(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

function eventTimeMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Windows 路径归一口径：统一斜杠、合并重复分隔、去尾分隔、小写。 */
export function normalizeUsagePath(value) {
  let text = textOf(value);
  if (text === '') return '';
  text = text.replace(/\\/gu, '/').replace(/\/+/gu, '/');
  if (text.length > 1) text = text.replace(/\/+$/u, '');
  return text.toLowerCase();
}

/** 归一登记项目描述：{ name, root, controller, stages:[{ id, window }] }。 */
export function normalizeUsageProjects(projects) {
  const list = Array.isArray(projects) ? projects : [];
  return list.map((project, index) => {
    const source = project !== null && typeof project === 'object' && !Array.isArray(project) ? project : {};
    const name = textOf(source.name) || `项目${index + 1}`;
    const root = normalizeUsagePath(source.root);
    const controller = textOf(source.controller ?? source.controllerSessionId ?? source['总控会话']);
    const stages = [];
    const seen = new Set();
    for (const rawStage of Array.isArray(source.stages) ? source.stages : []) {
      if (rawStage === null || typeof rawStage !== 'object' || Array.isArray(rawStage)) continue;
      const id = textOf(rawStage.id ?? rawStage['编号']);
      if (id === '' || seen.has(id)) continue;
      seen.add(id);
      const windowId = textOf(rawStage.window ?? rawStage['员工窗口']);
      stages.push({ id, window: windowId });
    }
    return { name, root, controller, stages };
  });
}

/** 归一会话目录记录（兼容 `{ header: {...} }` 与直接 header）。 */
export function normalizeUsageHeaders(records) {
  const map = new Map();
  for (const raw of Array.isArray(records) ? records : []) {
    if (raw === null || typeof raw !== 'object') continue;
    const header = raw.header !== null && typeof raw.header === 'object' ? raw.header : raw;
    const id = textOf(header.id);
    if (id === '' || id.length > VALID_ID_MAX || map.has(id)) continue;
    map.set(id, {
      id,
      cwd: typeof header.cwd === 'string' ? header.cwd : '',
      origin: textOf(header.origin),
      parentSession: textOf(header.parentSession),
      live: typeof raw.live === 'boolean' ? raw.live : null,
    });
  }
  return map;
}

function rootMatches(cwdNorm, rootNorm) {
  if (cwdNorm === '' || rootNorm === '') return false;
  return cwdNorm === rootNorm || cwdNorm.startsWith(`${rootNorm}/`);
}

function longestProjectIndex(cwdNorm, roots) {
  let best = -1;
  let bestLength = -1;
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index];
    if (!rootMatches(cwdNorm, root)) continue;
    if (root.length > bestLength) {
      best = index;
      bestLength = root.length;
    }
  }
  return best;
}

/**
 * 归属纯函数：只读会话头与登记项目/环节，输出每个会话归到哪个项目的哪个环节
 * （或总控组、未挂环节，或不计入）。
 *
 * 规则：
 * - 总控会话（及其子代理链）单列到 controller，优先于员工窗口/cwd；
 * - 员工窗口命中的会话无条件归该环节所在项目；
 * - 其余会话按 cwd 落在哪个登记工程根下归项目（多根重叠取最长前缀）；
 * - origin === 'subagent' 沿 parentSession 链归到最近的非子代理祖先，继承其归属；
 * - 不属于任何登记工程且不在员工窗口/总控表中的会话标记 projectIndex:null，不计入。
 */
export function planUsageAttribution(input = {}) {
  const projects = normalizeUsageProjects(input.projects);
  const headers = input.headers instanceof Map
    ? input.headers
    : normalizeUsageHeaders(input.headers);
  const includeSubagentCost = input.includeSubagentCost === true;
  const notes = [];

  const sessions = new Map();
  for (const [id, header] of headers) {
    const key = textOf(id);
    if (key === '' || key.length > VALID_ID_MAX || sessions.has(key)) continue;
    sessions.set(key, {
      id: key,
      cwd: typeof header?.cwd === 'string' ? header.cwd : '',
      origin: textOf(header?.origin),
      parentSession: textOf(header?.parentSession),
    });
  }

  const controllerMap = new Map();
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    const controller = projects[projectIndex].controller;
    if (controller === '' || controller.length > VALID_ID_MAX) continue;
    const existing = controllerMap.get(controller);
    if (existing !== undefined) {
      if (existing !== projectIndex) {
        notes.push(`总控会话 ${controller} 出现在多个登记项目，只归第一个项目（${projects[existing].name}）`);
      }
      continue;
    }
    controllerMap.set(controller, projectIndex);
    if (!sessions.has(controller)) sessions.set(controller, { id: controller, cwd: '', origin: '', parentSession: '' });
  }

  const windowMap = new Map();
  for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
    for (const stage of projects[projectIndex].stages) {
      if (stage.window === '') continue;
      const existing = windowMap.get(stage.window);
      if (existing !== undefined) {
        if (existing.projectIndex !== projectIndex || existing.stageId !== stage.id) {
          notes.push(`员工窗口 ${stage.window} 在多个环节登记，只归第一个环节（${projects[existing.projectIndex].name}/${existing.stageId}）`);
        }
        continue;
      }
      windowMap.set(stage.window, { projectIndex, stageId: stage.id });
    }
  }

  // 账本里的员工窗口即使不在会话目录里，也作为可归属会话参与取数。
  for (const [windowId] of windowMap) {
    if (sessions.has(windowId) || windowId.length > VALID_ID_MAX) continue;
    sessions.set(windowId, { id: windowId, cwd: '', origin: '', parentSession: '' });
  }

  const roots = projects.map(project => project.root);
  const anchorMemo = new Map();

  const anchorOf = (startId) => {
    if (anchorMemo.has(startId)) return anchorMemo.get(startId);
    const path = [];
    const seen = new Set();
    let current = startId;
    let orphan = false;
    for (;;) {
      const header = sessions.get(current);
      if (header === undefined) {
        orphan = true;
        break;
      }
      if (header.origin !== 'subagent') break;
      if (seen.has(current)) {
        orphan = true;
        break;
      }
      seen.add(current);
      if (header.parentSession === '') {
        orphan = true;
        break;
      }
      const parentHeader = sessions.get(header.parentSession);
      if (parentHeader === undefined) {
        orphan = true;
        break;
      }
      path.push(current);
      current = header.parentSession;
    }
    const result = { anchorId: current, orphan };
    for (const member of path) anchorMemo.set(member, result);
    anchorMemo.set(startId, result);
    return result;
  };

  const baseGroupOf = (id) => {
    const controllerProject = controllerMap.get(id);
    if (controllerProject !== undefined) {
      return { projectIndex: controllerProject, stageId: null, controller: true };
    }
    const windowHit = windowMap.get(id);
    if (windowHit !== undefined) {
      return { projectIndex: windowHit.projectIndex, stageId: windowHit.stageId, controller: false };
    }
    const header = sessions.get(id);
    const cwdNorm = normalizeUsagePath(header?.cwd ?? '');
    if (cwdNorm === '') return null;
    const projectIndex = longestProjectIndex(cwdNorm, roots);
    if (projectIndex < 0) return null;
    return { projectIndex, stageId: null, controller: false };
  };

  const sessionGroups = new Map();
  let orphanSubagents = 0;
  let excludedSessions = 0;
  for (const [id, header] of sessions) {
    const anchor = anchorOf(id);
    const isSubagent = header.origin === 'subagent';
    if (isSubagent && anchor.orphan) orphanSubagents += 1;
    const group = baseGroupOf(anchor.anchorId);
    if (group === null) {
      excludedSessions += 1;
      sessionGroups.set(id, {
        projectIndex: null,
        stageId: null,
        controller: false,
        anchorId: anchor.anchorId,
        orphan: anchor.orphan,
        isSubagent,
      });
      continue;
    }
    sessionGroups.set(id, {
      projectIndex: group.projectIndex,
      stageId: group.stageId,
      controller: group.controller === true,
      anchorId: anchor.anchorId,
      orphan: anchor.orphan,
      isSubagent,
    });
  }

  const queryIds = [];
  for (const [id, info] of sessionGroups) {
    if (info.projectIndex === null) continue;
    if (includeSubagentCost && info.anchorId !== id) continue;
    queryIds.push(id);
  }

  return {
    projects,
    headers: sessions,
    sessionGroups,
    queryIds,
    notes,
    orphanSubagents,
    excludedSessions,
  };
}

function zeroSession(id) {
  return {
    id: textOf(id),
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    found: false,
    lastAt: null,
    provider: '',
    model: '',
  };
}

function normalizeSessionRow(raw, id) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return zeroSession(id);
  const input = round(finiteNonNegative(raw.input), 6);
  const output = round(finiteNonNegative(raw.output), 6);
  const cacheRead = round(finiteNonNegative(raw.cacheRead), 6);
  const cacheWrite = round(finiteNonNegative(raw.cacheWrite), 6);
  const reasoning = round(finiteNonNegative(raw.reasoning), 6);
  return {
    id: textOf(raw.id) || textOf(id),
    tokens: round(input + output + cacheRead + cacheWrite, 6),
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    calls: round(finiteNonNegative(raw.calls), 6),
    cost: round(finiteNonNegative(raw.cost), 8),
    apiCost: round(finiteNonNegative(raw.apiCost ?? raw.cost), 8),
    found: raw.found === true,
    lastAt: raw.lastAt === null || raw.lastAt === undefined ? null : isoTime(raw.lastAt),
    provider: textOf(raw.provider),
    model: textOf(raw.model),
  };
}

function emptyAggregate() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    found: false,
  };
}

function addSessionToAggregate(target, row) {
  for (const field of TOKEN_FIELDS) target[field] += finiteNonNegative(row?.[field]);
  target.calls += finiteNonNegative(row?.calls);
  target.cost += finiteNonNegative(row?.cost);
  target.apiCost += finiteNonNegative(row?.apiCost);
  if (row?.found === true) target.found = true;
}

function sortSessions(rows) {
  return [...rows].sort((a, b) => {
    const diff = (Number(b.cost) || 0) - (Number(a.cost) || 0);
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id), 'en', { numeric: true });
  });
}

function finalizeGroup(aggregate, sessions) {
  const input = round(aggregate.input, 6);
  const output = round(aggregate.output, 6);
  const cacheRead = round(aggregate.cacheRead, 6);
  const cacheWrite = round(aggregate.cacheWrite, 6);
  const reasoning = round(aggregate.reasoning, 6);
  return {
    tokens: round(input + output + cacheRead + cacheWrite, 6),
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    calls: round(aggregate.calls, 6),
    cost: round(aggregate.cost, 8),
    apiCost: round(aggregate.apiCost, 8),
    sessionCount: sessions.length,
    found: aggregate.found === true,
    sessions: sortSessions(sessions),
  };
}

function sumGroups(groups) {
  const totals = {
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    sessionCount: 0,
  };
  for (const group of groups) {
    for (const key of Object.keys(totals)) totals[key] += Number(group[key]) || 0;
  }
  const denominator = totals.input + totals.cacheRead + totals.cacheWrite;
  const cacheHitRate = denominator > 0 ? round(totals.cacheRead / denominator, 6) : null;
  return {
    tokens: round(totals.tokens, 6),
    input: round(totals.input, 6),
    output: round(totals.output, 6),
    cacheRead: round(totals.cacheRead, 6),
    cacheWrite: round(totals.cacheWrite, 6),
    reasoning: round(totals.reasoning, 6),
    calls: round(totals.calls, 6),
    cost: round(totals.cost, 8),
    apiCost: round(totals.apiCost, 8),
    sessionCount: totals.sessionCount,
    cacheHitRate,
  };
}

function groupFromSessions(id, sessions) {
  const aggregate = emptyAggregate();
  for (const row of sessions) addSessionToAggregate(aggregate, row);
  const group = finalizeGroup(aggregate, sessions);
  return id === undefined ? group : { id, ...group };
}

/**
 * 纯函数：按归属计划与逐会话用量行汇总每个登记项目的 usage。
 * 输入 { projects, headers, sessionsById, generatedAt, skippedSessions, notes }。
 */
export function buildUsageModels(input = {}) {
  const projects = normalizeUsageProjects(input.projects);
  const headers = input.headers instanceof Map
    ? input.headers
    : normalizeUsageHeaders(input.headers);
  const plan = planUsageAttribution({ projects, headers, includeSubagentCost: input.includeSubagentCost === true });
  const generatedAt = isoTime(input.generatedAt);
  const sessionsById = input.sessionsById instanceof Map
    ? input.sessionsById
    : (input.sessionsById !== null && typeof input.sessionsById === 'object'
      ? new Map(Object.entries(input.sessionsById))
      : new Map());
  const notes = [...plan.notes];
  if (Array.isArray(input.notes)) {
    for (const note of input.notes) {
      if (typeof note === 'string' && note.trim() !== '') notes.push(note.trim());
    }
  }
  if (plan.orphanSubagents > 0) notes.push(`有 ${plan.orphanSubagents} 个子代理找不到父会话，已按其自身 cwd 或员工窗口尝试归属`);
  if (plan.excludedSessions > 0) notes.push(`有 ${plan.excludedSessions} 个会话不属于任何登记工程且不在员工窗口表中，未计入`);
  const skippedSessions = Number.isFinite(Number(input.skippedSessions)) && Number(input.skippedSessions) > 0
    ? Math.trunc(Number(input.skippedSessions))
    : 0;

  const states = projects.map(project => {
    const stageGroups = new Map();
    for (const stage of project.stages) stageGroups.set(stage.id, []);
    return { project, stageGroups, controllerSessions: [], unassignedSessions: [] };
  });

  const targetOf = info => {
    if (info === null || info === undefined || info.projectIndex === null) return null;
    const state = states[info.projectIndex];
    if (state === undefined) return null;
    if (info.controller === true) return state.controllerSessions;
    if (info.stageId !== null && info.stageId !== undefined) {
      const group = state.stageGroups.get(info.stageId);
      return group === undefined ? null : group;
    }
    return state.unassignedSessions;
  };

  for (const [id, info] of plan.sessionGroups) {
    const target = targetOf(info);
    if (target === null) continue;
    const raw = sessionsById.get(id);
    target.push(normalizeSessionRow(raw, id));
  }

  return states.map(state => {
    const stages = state.project.stages.map(stage => (
      groupFromSessions(stage.id, state.stageGroups.get(stage.id) ?? [])
    ));
    const controller = groupFromSessions(state.project.controller, state.controllerSessions);
    const unassigned = groupFromSessions(undefined, state.unassignedSessions);
    const totals = sumGroups([...stages, controller, unassigned]);
    return {
      state: 'ok',
      currency: USAGE_CURRENCY,
      generatedAt,
      totals,
      stages,
      controller,
      unassigned,
      skippedSessions,
      notes: [...notes],
    };
  });
}

function unavailableSessions() {
  return [];
}

function unavailableGroup(id) {
  const base = {
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    sessionCount: 0,
    found: false,
    sessions: unavailableSessions(),
  };
  return id === undefined ? base : { id: textOf(id), ...base };
}

function unavailableStages(project) {
  const normalized = normalizeUsageProjects([project])[0];
  return normalized.stages.map(stage => ({ id: stage.id, ...unavailableGroup(undefined) }));
}

/** 降级形状：每个登记项目一份 state:'unavailable'，阶段与总控组仍按账本全部列出。 */
export function unavailableProjectUsages(projects, reason, generatedAt) {
  const message = textOf(reason) || '用量与费用统计不可用';
  const when = isoTime(generatedAt);
  return normalizeUsageProjects(projects).map(project => ({
    state: 'unavailable',
    reason: message,
    currency: USAGE_CURRENCY,
    generatedAt: when,
    totals: {
      tokens: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      calls: 0,
      cost: 0,
      apiCost: 0,
      sessionCount: 0,
      cacheHitRate: null,
    },
    stages: unavailableStages(project),
    controller: unavailableGroup(project.controller),
    unassigned: unavailableGroup(undefined),
    skippedSessions: 0,
    notes: [message],
  }));
}

class UsageTimeout extends Error {}

function withTimeout(promise, timeoutMs) {
  if (!(Number(timeoutMs) > 0)) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new UsageTimeout(`超时（${timeoutMs}ms）`)), timeoutMs);
    Promise.resolve(promise).then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function eventsOf(result) {
  if (Array.isArray(result)) return result;
  if (result === null || typeof result !== 'object') return null;
  for (const key of ['events', 'entries', 'log', 'records', 'items']) {
    if (Array.isArray(result[key])) return result[key];
  }
  return null;
}

function usageRouteOf(event) {
  const data = event?.data;
  if (data === null || typeof data !== 'object') return null;
  const config = data.header?.config ?? data.config;
  if (config && typeof config === 'object') {
    const provider = textOf(config.provider);
    const model = textOf(config.model);
    if (provider !== '' || model !== '') return { provider, model };
  }
  if (event?.type === 'model/selection') {
    const provider = textOf(data.provider ?? data.source?.provider);
    const model = textOf(data.model ?? data.source?.model);
    if (provider !== '' || model !== '') return { provider, model };
  }
  return null;
}

function numberIfFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function hasUsageNumbers(usage) {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return false;
  return ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']
    .some(key => numberIfFinite(usage[key]) !== undefined);
}

function seededPrefixCutOf(events) {
  let header = null;
  for (const event of events) {
    if (event !== null && typeof event === 'object' && event.type === 'session') {
      header = event;
      break;
    }
  }
  if (header === null) return 0;
  if (Number.isSafeInteger(header.seedLength) && header.seedLength >= 0) return header.seedLength;
  if (header.isSeeded === false) return 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event !== null && typeof event === 'object'
      && event.type === 'session/end-seed'
      && event.data?.inherited === true
      && Number.isSafeInteger(event.seq) && event.seq >= 0) {
      return event.seq;
    }
  }
  return header.isSeeded === true ? null : 0;
}

/**
 * 解析一个会话的原始事件。只计入已结算的 assistant/message：
 * - 同一 turn/step 的多条记录只保留最后一条，避免失败/重试重复；
 * - assistant/attempt 的流内 usage 不计入（不是最终结算事件）；
 * - 缺少 source.provider/model 时用之前最近的 request/header 路由；
 * - isSeeded 会话按 session/end-seed 的 inherited 切点跳过继承前缀。
 */
export function parseSessionEvents(events) {
  const list = Array.isArray(events) ? events : [];
  const picked = new Map();
  let route = { provider: '', model: '' };
  const prefixCut = seededPrefixCutOf(list);
  for (let index = 0; index < list.length; index += 1) {
    const event = list[index];
    if (event === null || typeof event !== 'object') continue;
    if (prefixCut !== null && prefixCut > 0
      && Number.isSafeInteger(event.seq) && event.seq >= 0 && event.seq < prefixCut) continue;
    const nextRoute = usageRouteOf(event);
    if (nextRoute !== null) route = nextRoute;
    if (event.type !== 'assistant/message') continue;
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {};
    const usage = data.usage;
    if (!hasUsageNumbers(usage)) continue;
    const source = data.message?.source !== null && typeof data.message?.source === 'object' ? data.message.source : {};
    const provider = textOf(source.provider) || route.provider;
    const model = textOf(source.model) || route.model;
    const turn = data.turn !== undefined && data.turn !== null ? String(data.turn) : '';
    const step = data.step !== undefined && data.step !== null ? String(data.step) : '';
    const key = turn !== '' && step !== '' ? `${turn}/${step}` : `event:${index}`;
    picked.set(key, {
      index,
      usage,
      provider,
      model,
      timeMs: eventTimeMs(event.time),
    });
  }

  const row = {
    id: '',
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    calls: 0,
    cost: 0,
    apiCost: 0,
    found: false,
    lastAt: null,
    provider: '',
    model: '',
  };
  let lastMs = null;
  for (const record of picked.values()) {
    const tokens = {
      input: finiteNonNegative(record.usage.inputTokens),
      output: finiteNonNegative(record.usage.outputTokens),
      cacheRead: finiteNonNegative(record.usage.cacheReadTokens),
      cacheWrite: finiteNonNegative(record.usage.cacheWriteTokens),
      reasoning: finiteNonNegative(record.usage.reasoningTokens),
    };
    for (const field of TOKEN_FIELDS) row[field] += tokens[field];
    const estimate = estimateEmbeddedCost(tokens, record.provider, record.model, record.timeMs ?? NaN);
    row.cost += estimate.cost;
    row.apiCost += estimate.cost;
    row.calls += 1;
    row.found = true;
    if (record.provider !== '') row.provider = record.provider;
    if (record.model !== '') row.model = record.model;
    if (record.timeMs !== null && (lastMs === null || record.timeMs > lastMs)) lastMs = record.timeMs;
  }
  row.input = round(row.input, 6);
  row.output = round(row.output, 6);
  row.cacheRead = round(row.cacheRead, 6);
  row.cacheWrite = round(row.cacheWrite, 6);
  row.reasoning = round(row.reasoning, 6);
  row.tokens = round(row.input + row.output + row.cacheRead + row.cacheWrite, 6);
  row.calls = round(row.calls, 6);
  row.cost = round(row.cost, 8);
  row.apiCost = round(row.apiCost, 8);
  row.lastAt = lastMs === null ? null : new Date(lastMs).toISOString();
  return row;
}

/**
 * 逐会话聚合结果只存在内存。冷会话凭持久层版本复用；其它会话沿用短 TTL。
 */
export function createSessionUsageCache(options = {}) {
  const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : USAGE_CACHE_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const cache = new Map();
  const stats = { hits: 0, misses: 0, sets: 0 };
  const nowMs = () => {
    const value = now();
    if (value instanceof Date) return value.getTime();
    const number = Number(value);
    return Number.isFinite(number) ? number : Date.now();
  };
  return {
    ttlMs,
    stats,
    get(id, version = null) {
      const key = textOf(id);
      if (key === '') return null;
      const entry = cache.get(key);
      const previous = entry?.version;
      const matches = version === null
        ? previous === null && nowMs() < entry.expiresAt
        : previous?.source === version.source && previous?.revision === version.revision;
      if (entry === undefined || !matches) {
        cache.delete(key);
        stats.misses += 1;
        return null;
      }
      cache.delete(key);
      cache.set(key, entry);
      stats.hits += 1;
      return entry.value;
    },
    set(id, value, version = null) {
      const key = textOf(id);
      if (key === '') return value;
      cache.delete(key);
      cache.set(key, { value, version, expiresAt: nowMs() + ttlMs });
      if (cache.size > 2048) cache.delete(cache.keys().next().value);
      stats.sets += 1;
      return value;
    },
    clear() {
      cache.clear();
    },
  };
}

/**
 * 宿主取数入口：只用 sessionQuery 只读目录与事件，不读取任何外部计价/配置。
 */
export async function collectProjectUsages(ctx, projects, options = {}) {
  const normalizedProjects = normalizeUsageProjects(projects);
  const requestNow = options.now instanceof Date ? options.now : new Date();
  const targetIndexRaw = Number.isInteger(options.targetProjectIndex) ? options.targetProjectIndex : null;
  const targetIndex = targetIndexRaw !== null && targetIndexRaw >= 0 && targetIndexRaw < normalizedProjects.length
    ? targetIndexRaw
    : null;
  const pick = models => (targetIndex !== null ? [models[targetIndex]] : models);
  const unavailable = reason => pick(unavailableProjectUsages(normalizedProjects, reason, requestNow));

  let sessionQuery;
  try {
    const get = typeof ctx?.get === 'function' ? name => ctx.get(name) : () => undefined;
    sessionQuery = get('sessionQuery');
  } catch (error) {
    return unavailable(`读取宿主服务失败：${errorText(error)}`);
  }
  if (!sessionQuery || typeof sessionQuery.listSessions !== 'function') {
    return unavailable('会话目录服务 sessionQuery 不可用（取不到 listSessions）');
  }
  if (typeof sessionQuery.readSession !== 'function' && typeof sessionQuery.listEvents !== 'function') {
    return unavailable('会话目录服务 sessionQuery 缺少读取会话事件的只读方法');
  }

  const listTimeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : USAGE_TIMEOUT_MS;
  const totalTimeoutMs = Number(options.totalTimeoutMs) > 0 ? Number(options.totalTimeoutMs) : USAGE_TOTAL_TIMEOUT_MS;
  const sessionTimeoutMs = Number(options.sessionTimeoutMs) > 0
    ? Number(options.sessionTimeoutMs)
    : Math.min(USAGE_SESSION_TIMEOUT_MS, listTimeoutMs);
  const rawConcurrency = Number(options.concurrency);
  const concurrency = Number.isFinite(rawConcurrency)
    ? Math.max(1, Math.min(8, Math.trunc(rawConcurrency)))
    : USAGE_SESSION_CONCURRENCY;
  const deadline = Date.now() + totalTimeoutMs;
  const callTimeout = () => {
    const left = deadline - Date.now();
    if (!(left > 0)) throw new UsageTimeout('用量统计总预算已用完');
    return left;
  };

  let records;
  try {
    records = await withTimeout(
      Promise.resolve().then(() => sessionQuery.listSessions()),
      Math.min(listTimeoutMs, callTimeout()),
    );
  } catch (error) {
    return unavailable(`会话目录 listSessions 失败：${errorText(error)}`);
  }
  if (!Array.isArray(records)) {
    return unavailable('会话目录 listSessions 返回不是数组');
  }
  const headers = normalizeUsageHeaders(records);
  const plan = planUsageAttribution({ projects: normalizedProjects, headers });
  const targetSet = targetIndex !== null
    ? new Set([targetIndex])
    : new Set(normalizedProjects.keys());
  const ids = [];
  for (const [id, info] of plan.sessionGroups) {
    if (info.projectIndex !== null && targetSet.has(info.projectIndex)) ids.push(id);
  }

  const sessionCache = options.sessionCache && typeof options.sessionCache.get === 'function'
    && typeof options.sessionCache.set === 'function'
    ? options.sessionCache
    : null;
  let persistence;
  try { persistence = ctx?.get?.('sessionPersistence'); } catch { /* 旧宿主沿用短缓存 */ }
  const activeReads = options.activeReads instanceof Set ? options.activeReads : new Set();
  const rowsById = new Map();
  const scanOptions = options.scanOptions !== null && typeof options.scanOptions === 'object'
    ? options.scanOptions
    : {};
  const scanDisabled = options.scan === false || scanOptions.enabled === false;
  const coldIds = [];
  const initialQueue = [];
  for (const id of ids) {
    if (!scanDisabled && headers.get(id)?.live === false) coldIds.push(id);
    else initialQueue.push(id);
  }
  let skippedSessions = 0;
  const scanNotes = [];
  let scanTimedOut = false;
  if (coldIds.length > 0) {
    const remainingMs = deadline - Date.now();
    const requestedTotal = Number(scanOptions.totalTimeoutMs) > 0
      ? Number(scanOptions.totalTimeoutMs)
      : USAGE_SCAN_TOTAL_TIMEOUT_MS;
    const scanTotal = Math.min(requestedTotal, Math.max(1, remainingMs));
    let scan = null;
    try {
      scan = await scanColdSessionUsages({
        ids: coldIds,
        dshHome: scanOptions.dshHome,
        sessionsRoot: scanOptions.sessionsRoot,
        cacheFile: scanOptions.cacheFile,
        cacheEnabled: scanOptions.cacheEnabled,
        totalTimeoutMs: scanTotal,
        sessionTimeoutMs: Number(scanOptions.sessionTimeoutMs) > 0
          ? Number(scanOptions.sessionTimeoutMs)
          : USAGE_SCAN_SESSION_TIMEOUT_MS,
        maxFiles: scanOptions.maxFiles,
        maxLineBytes: scanOptions.maxLineBytes,
        maxDecompressedBytes: scanOptions.maxDecompressedBytes,
        maxFrameBytes: scanOptions.maxFrameBytes,
        chunkBytes: scanOptions.chunkBytes,
        statBatch: scanOptions.statBatch,
        maxCacheEntries: scanOptions.maxCacheEntries,
        maxCacheFileBytes: scanOptions.maxCacheFileBytes,
        disableZstd: scanOptions.disableZstd === true,
        quiet: scanOptions.quiet === true,
        useWorker: scanOptions.useWorker,
        workerMode: scanOptions.workerMode,
        workerScript: scanOptions.workerScript,
      });
    } catch (error) {
      scanNotes.push(`冷会话快速扫描异常，历史用量暂未计入：${errorText(error)}`);
      scan = { rows: new Map(), fallbacks: [], skipped: coldIds.length, notes: [], timedOut: false };
    }
    for (const [id, row] of scan.rows || []) rowsById.set(id, row);
    skippedSessions += Number(scan.skipped) || 0;
    scanTimedOut = scan.timedOut === true;
    for (const note of Array.isArray(scan.notes) ? scan.notes : []) {
      if (typeof note === 'string' && note.trim() !== '') scanNotes.push(note.trim());
    }
    const fallbackCap = Number(scanOptions.maxFallbackSessions) > 0
      ? Math.trunc(Number(scanOptions.maxFallbackSessions))
      : USAGE_SCAN_MAX_FALLBACK_SESSIONS;
    const fallbacks = Array.isArray(scan.fallbacks) ? scan.fallbacks : [];
    for (let index = 0; index < fallbacks.length; index += 1) {
      if (index < fallbackCap) initialQueue.push(fallbacks[index]);
      else skippedSessions += 1;
    }
    if (fallbacks.length > fallbackCap) {
      scanNotes.push(`冷会话快速扫描回退数量超过上限 ${fallbackCap}，其余 ${fallbacks.length - fallbackCap} 个会话已跳过`);
    }
  }
  const queue = initialQueue;
  let next = 0;
  let budgetExhausted = scanTimedOut;
  const readTimeout = () => Math.min(sessionTimeoutMs, callTimeout());

  const versionOf = async id => {
    if (sessionCache === null || headers.get(id)?.live !== false || typeof persistence?.stat !== 'function') return null;
    try {
      const ms = Math.min(2000, readTimeout());
      const snapshot = await withTimeout(Promise.resolve().then(() => persistence.stat(id, {
        signal: AbortSignal.timeout(Math.max(1, Math.ceil(ms))),
      })), ms);
      return typeof snapshot?.revision === 'string' ? { source: persistence, revision: snapshot.revision } : null;
    } catch {
      return null;
    }
  };

  const readOne = async id => {
    const version = await versionOf(id);
    const cached = sessionCache?.get(id, version);
    if (cached !== null && cached !== undefined) return cached;
    const method = typeof sessionQuery.readSession === 'function'
      ? sessionQuery.readSession
      : sessionQuery.listEvents;
    // HTTP 超时不代表宿主已停止读取。槽位只能在真实工作结束时归还。
    while (activeReads.size >= concurrency) {
      await withTimeout(Promise.race(activeReads), readTimeout());
    }
    const ms = readTimeout();
    let abandoned = false;
    const work = (async () => {
      await new Promise(resolve => setImmediate(resolve));
      if (abandoned) throw new UsageTimeout('读取已超时');
      const raw = await method.call(sessionQuery, id);
      await new Promise(resolve => setImmediate(resolve));
      if (abandoned) throw new UsageTimeout('读取已超时');
      const events = eventsOf(raw);
      if (events === null) throw new Error('readSession 返回形状无法识别出事件数组');
      return { ...parseSessionEvents(events), id };
    })();
    const settled = work.then(() => {}, () => {});
    activeReads.add(settled);
    settled.then(() => activeReads.delete(settled));
    let row;
    try {
      row = await withTimeout(work, ms);
    } catch (error) {
      abandoned = true;
      throw error;
    }
    if (sessionCache !== null) {
      const verified = version === null ? null : await versionOf(id);
      if (version === null || verified?.revision === version.revision) sessionCache.set(id, row, version);
    }
    return row;
  };

  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= queue.length) return;
      const id = queue[index];
      try {
        const row = await readOne(id);
        rowsById.set(id, row);
      } catch (error) {
        skippedSessions += 1;
        if (error instanceof UsageTimeout) {
          budgetExhausted = true;
          return;
        }
      }
    }
  };
  const workers = [];
  for (let index = 0; index < Math.min(concurrency, queue.length); index += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  skippedSessions += Math.max(0, queue.length - next);

  const notes = [...scanNotes];
  if (skippedSessions > 0) {
    notes.push(`有 ${skippedSessions} 个会话读取或解析失败，已跳过其用量，其它会话不受影响${budgetExhausted ? '（读取超时，可重试）' : ''}`);
  }
  return pick(buildUsageModels({
    projects: normalizedProjects,
    headers,
    sessionsById: rowsById,
    generatedAt: isoTime(requestNow),
    skippedSessions,
    notes,
  }));
}
