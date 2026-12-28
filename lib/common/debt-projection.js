/**
 * P303（G13 #07/#08）待处理四类只读投影 —— 三处消费共用的唯一分类与可办判定。
 *
 * 纯函数：不 import fs / path / child_process / fetch，不用 Date / 随机数，不写文件、不改入参，
 * 不调用 记账.py，坏形状降级并记 anomalies，不抛异常。
 *
 * 输入：{ debts, goals, authorization?, preconditions? }
 * - debts：挂账.json 的原始数组（只读）；只统计 `状态 === '未清'` 为未清（open），`已清` 只进 closed；
 *   其它未知状态 / 非对象条目记 anomalies，不计入 open、不静默丢；
 * - goals：规范化目标数组 `[{ id, status, source }]`；分类只看显式 `关联目标` 与这份目标表
 *   （active / achieved / abandoned + confirmed），不按来源环节、编号前缀或清偿批次补齐归属；
 * - authorization：可选 `{ debtIds: string[], basis: string }`，本轮显式执行授权；缺省=无授权；
 * - preconditions：可选 `{ [编号]: { satisfied: boolean, basis?: string } }`，缺记录=待核实，不默认满足。
 *
 * 输出：{ counts: { total, open, closed, candidate, historical, unverified, actionable },
 *         reconciled: candidate + historical + unverified === open,
 *         items: [{ ...原字段, 分类, actionable, blockers }],
 *         anomalies: [{ 编号, 原因 }] }
 *
 * 四类中文名固定：在途候选 / 历史留存 / 关联待核 / 可办。
 * - 在途候选：关联目标存在、source=confirmed、status=active；
 * - 历史留存：关联目标存在、source=confirmed、status=achieved|abandoned（保留原目标，不清偿、不自动复活）；
 * - 关联待核：缺关联目标、目标不存在/未确认/状态未知、目标树缺失/非数组/重复 id、同目标冲突；
 * - 可办：仅在途候选且同时满足 授权（debtIds 含该编号且 basis 非空）+ 前置条件 satisfied===true
 *   + 无冲突（重复编号、同目标未清同标题、目标树重复 id）。
 */

export const DEBT_LABEL_CANDIDATE = '在途候选';
export const DEBT_LABEL_HISTORICAL = '历史留存';
export const DEBT_LABEL_UNVERIFIED = '关联待核';
export const DEBT_LABEL_ACTIONABLE = '可办';

/** 四类标签常量（键为英文，值为固定中文名）。 */
export const DEBT_LABELS = Object.freeze({
  candidate: DEBT_LABEL_CANDIDATE,
  historical: DEBT_LABEL_HISTORICAL,
  unverified: DEBT_LABEL_UNVERIFIED,
  actionable: DEBT_LABEL_ACTIONABLE,
});

export const DEBT_OPEN_STATE = '未清';
export const DEBT_CLOSED_STATE = '已清';

const KNOWN_GOAL_STATUSES = Object.freeze(['active', 'achieved', 'abandoned']);

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function emptyCounts() {
  return {
    total: 0,
    open: 0,
    closed: 0,
    candidate: 0,
    historical: 0,
    unverified: 0,
    actionable: 0,
  };
}

function fallbackProjection(label, error) {
  return {
    counts: emptyCounts(),
    reconciled: true,
    items: [],
    anomalies: [{ 编号: '', 原因: `${label}：${error instanceof Error ? error.message : String(error)}` }],
  };
}

/**
 * 只读投影入口（纯函数）。
 * @param {{ debts?: any[], goals?: any[], authorization?: object, preconditions?: object }} input
 * @returns {{ counts: object, reconciled: boolean, items: object[], anomalies: object[] }}
 */
export function projectDebts(input) {
  try {
    return project(input);
  } catch (error) {
    return fallbackProjection('待处理投影降级', error);
  }
}

function project(input) {
  const source = plainObject(input) ? input : {};
  const anomalies = [];
  const addAnomaly = (id, reason) => {
    anomalies.push({ 编号: typeof id === 'string' ? id : '', 原因: reason });
  };

  // ---------- 目标表（只认 { id, status, source }） ----------
  let goalsUsable = false;
  const goalsMap = new Map();
  if (Array.isArray(source.goals)) {
    goalsUsable = true;
    source.goals.forEach((goal, index) => {
      if (!plainObject(goal)) {
        addAnomaly('', `目标树第${index + 1}项不是对象`);
        return;
      }
      const id = trimmed(goal.id);
      if (id === '') {
        addAnomaly('', `目标树第${index + 1}项缺id`);
        return;
      }
      if (goalsMap.has(id)) {
        // 重复 id 一律视为目标表冲突：该目标的条目归 关联待核，其它目标仍可独立判定。
        goalsMap.get(id).duplicate = true;
        addAnomaly(id, `目标树重复id：${id}`);
        return;
      }
      goalsMap.set(id, {
        id,
        status: trimmed(goal.status),
        source: trimmed(goal.source),
        duplicate: false,
      });
    });
  } else if (source.goals !== undefined && source.goals !== null) {
    addAnomaly('', '目标树不是数组');
  } else {
    addAnomaly('', '目标树缺失');
  }

  // ---------- 授权 / 前置条件上下文（坏形状降级，不缓存） ----------
  let authorization = null;
  if (source.authorization !== undefined && source.authorization !== null) {
    if (plainObject(source.authorization)) authorization = source.authorization;
    else addAnomaly('', '授权上下文不是对象');
  }
  let preconditions = null;
  if (source.preconditions !== undefined && source.preconditions !== null) {
    if (plainObject(source.preconditions)) preconditions = source.preconditions;
    else addAnomaly('', '前置条件上下文不是对象');
  }
  const authorizedIds = new Set();
  let authorizationBasis = '';
  if (authorization !== null) {
    if (Array.isArray(authorization.debtIds)) {
      for (const rawId of authorization.debtIds) {
        const id = trimmed(rawId);
        if (id !== '') authorizedIds.add(id);
      }
    }
    authorizationBasis = trimmed(authorization.basis);
  }

  // ---------- 挂账逐条分流 ----------
  const debtList = Array.isArray(source.debts) ? source.debts : [];
  if (source.debts !== undefined && source.debts !== null && !Array.isArray(source.debts)) {
    addAnomaly('', '挂账不是数组');
  }
  const openRecords = [];
  let closed = 0;
  for (let index = 0; index < debtList.length; index += 1) {
    const raw = debtList[index];
    if (!plainObject(raw)) {
      addAnomaly('', `挂账第${index + 1}条不是对象`);
      continue;
    }
    const status = trimmed(raw['状态']);
    if (status === DEBT_CLOSED_STATE) {
      closed += 1;
      continue;
    }
    if (status !== DEBT_OPEN_STATE) {
      addAnomaly(trimmed(raw['编号']), `未知状态：${status === '' ? '空' : status}`);
      continue;
    }
    openRecords.push({ raw, id: trimmed(raw['编号']) });
  }

  // 重复编号：未清与其它已落账条目重号都算冲突（编号为空不计入重复，另记缺编号）。
  const idCounts = new Map();
  for (const raw of debtList) {
    if (!plainObject(raw)) continue;
    const id = trimmed(raw['编号']);
    if (id === '') continue;
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const duplicateIds = new Set();
  for (const [id, count] of idCounts) {
    if (count > 1) {
      duplicateIds.add(id);
      addAnomaly(id, `重复编号：${id}`);
    }
  }

  // 同目标未清同标题：按去首尾空白后的 关联目标 + 标题 分组。
  const titleKeys = new Map();
  for (const record of openRecords) {
    const goalId = trimmed(record.raw['关联目标']);
    const title = trimmed(record.raw['标题']);
    if (goalId === '' || title === '') continue;
    const key = `${goalId}\u0000${title}`;
    titleKeys.set(key, (titleKeys.get(key) ?? 0) + 1);
  }
  const titleConflictKeys = new Set();
  for (const [key, count] of titleKeys) {
    if (count <= 1) continue;
    titleConflictKeys.add(key);
    const [goalId, title] = key.split('\u0000');
    addAnomaly('', `同目标未清同标题：${goalId}｜${title}`);
  }

  // ---------- 分类与可办 ----------
  const items = [];
  const counts = emptyCounts();
  counts.total = debtList.length;
  counts.closed = closed;
  for (const record of openRecords) {
    const { raw, id } = record;
    const goalId = trimmed(raw['关联目标']);
    const blockers = [];
    let category = DEBT_LABEL_UNVERIFIED;
    let goal = null;

    if (id === '') {
      blockers.push('缺编号');
      addAnomaly('', '未清条目缺编号');
    }
    if (goalId === '') {
      blockers.push('关联目标缺失');
    } else if (!goalsUsable) {
      blockers.push('目标树缺失或不是数组');
    } else if (!goalsMap.has(goalId)) {
      blockers.push('关联目标不存在');
      addAnomaly(id, `关联目标不存在：${goalId}`);
    } else {
      goal = goalsMap.get(goalId);
      if (goal.duplicate) {
        blockers.push('目标树重复id');
      } else if (goal.source !== 'confirmed') {
        blockers.push('目标来源未确认');
      } else if (!KNOWN_GOAL_STATUSES.includes(goal.status)) {
        blockers.push('目标状态未知');
      } else if (goal.status === 'active') {
        category = DEBT_LABEL_CANDIDATE;
      } else {
        category = DEBT_LABEL_HISTORICAL;
        blockers.push('目标已终态（历史留存）');
      }
    }

    const duplicated = id !== '' && duplicateIds.has(id);
    const titleConflict = goalId !== '' && trimmed(raw['标题']) !== ''
      && titleConflictKeys.has(`${goalId}\u0000${trimmed(raw['标题'])}`);
    let actionable = false;

    if (category === DEBT_LABEL_CANDIDATE) {
      // 可办三条件同时满足：显式授权 + 前置条件已核实满足 + 无冲突。
      const authorized = id !== '' && authorizedIds.has(id) && authorizationBasis !== '';
      if (!authorized) {
        if (id !== '' && authorizedIds.has(id) && authorizationBasis === '') blockers.push('授权依据为空');
        else blockers.push('未记录执行授权');
      }
      let preconditionSatisfied = false;
      if (preconditions !== null) {
        const entry = preconditions[id];
        if (plainObject(entry)) {
          if (entry.satisfied === true) preconditionSatisfied = true;
          else blockers.push('前置条件未满足');
        } else {
          blockers.push('前置条件未记录');
        }
      } else {
        blockers.push('前置条件未记录');
      }
      if (duplicated) blockers.push('重复编号');
      if (titleConflict) blockers.push('同目标未清同标题');
      actionable = authorized && preconditionSatisfied && !duplicated && !titleConflict && id !== '';
    }

    counts.open += 1;
    if (category === DEBT_LABEL_CANDIDATE) counts.candidate += 1;
    else if (category === DEBT_LABEL_HISTORICAL) counts.historical += 1;
    else counts.unverified += 1;
    if (actionable) counts.actionable += 1;

    items.push({
      ...raw,
      分类: category,
      actionable,
      blockers,
    });
  }

  return {
    counts,
    reconciled: counts.candidate + counts.historical + counts.unverified === counts.open,
    items,
    anomalies,
  };
}
