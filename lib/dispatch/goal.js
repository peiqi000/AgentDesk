/**
 * P191/P255：任务必挂目标的共用校验与最具体/拆解预检。
 *
 * 目标唯一真相源是本项目 账本目录\目标树.json 的 goals[].id（稳定内部 id，形如
 * goal-<12位十六进制>）。这里只读校验、不写任何文件；最终权威仍是账本目录的
 * 记账.py attach/add-stage（JS 预检 + 账本脚本二次校验，避免预检通过后被改坏）。
 *
 * P255/P9 口径：
 * - 建环节入口（dispatch kind:"new"、dispatch_stage、记账.py attach/add-stage）一律必挂
 *   目标稳定内部 id：目标存在、source=confirmed（正式确认；候选不生效）、status=active。
 * - 最具体（P9 起默认仅告警）：目标下已有进行中的子目标时默认放行并返回 warnings；
 *   显式 requireMostSpecific=true（记账.py --要求最具体）才严格拒绝。
 * - 同一环节只能属于一个目标。
 * - 总控拆解只在建环节同笔发生（newChildGoal 声明）：父目标须进行中；标题/验收口径/依据必填；
 *   从用户目标起向下最多拆解 2 层（默认 2，可配置 1–3；目标树顶层 拆解层数上限）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const GOAL_ID_RE = /^goal-[0-9a-f]{12}(?:-[0-9]+)?$/u;
export const GOAL_STATUS_TEXT = Object.freeze({
  active: '进行中',
  achieved: '已达成',
  abandoned: '已放弃',
  adjusted: '已调整',
});
const GOAL_STATUSES = ['active', 'achieved', 'abandoned', 'adjusted'];
export const GOAL_DEPTH_FIELD = '拆解层数上限';
export const GOAL_DEPTH_DEFAULT = 2;
export const GOAL_DEPTH_MIN = 1;
export const GOAL_DEPTH_MAX = 3;
export const GOAL_ORIGIN_USER = '用户';
export const GOAL_ORIGIN_DECOMPOSED = '总控拆解';

/**
 * P11：JS 侧全部目标校验的错误/警告文案只从这里产出。
 * 错误码与 账本\记账.py 的 goal_* 前缀保持同一组（见 lib\common\目标校验一致性夹具.json）。
 */
const GOAL_MESSAGES = Object.freeze({
  goalIdRequired: 'goalId 必填：目标稳定内部 id 字符串（形如 goal-0123456789ab）；所有新任务必须挂正式进行中目标，不再允许不挂目标。',
  goalIdNonString: 'goalId 必填且必须是目标稳定内部 id 字符串（形如 goal-0123456789ab）；所有新任务必须挂正式进行中目标。',
  goalIdFormat: raw => `goalId「${raw}」不是目标稳定内部 id（形如 goal-0123456789ab，由 goal_event 返回）；只收目标树.json 的稳定内部 id，不收 G1/G5.4 这类显示编号或 legacyId。`,
  projectUnmatched: cwd => `goalId 必须属于新窗 cwd 对应的已登记工程；当前 cwd=${cwd || '空'} 没有命中项目登记表，不能挂目标。`,
  treeMissingDir: '缺目标账本目录，无法读取 目标树.json。',
  treeMissing: file => `本项目没有 目标树.json（${file}），不能挂目标；先用总控 goal-event 建立正式目标或顶层候选并由用户确认。`,
  treeBadJson: message => `目标树.json 不是合法 JSON（${message}），不能挂目标；先修复 账本\\目标树.json。`,
  treeBadShape: '目标树.json 结构不对（顶层应为对象且含 goals 数组），不能挂目标；先修复 账本\\目标树.json。',
  treeBadNode: '目标树.json 有缺少稳定 id 或不是对象的节点，不能挂目标；先修复目标树。',
  treeBadTitle: '目标树.json 有缺少标题的节点，不能挂目标；先修复目标树。',
  treeBadStageIds: id => `目标树.json 的目标 ${id} 的 stageIds 不是字符串数组，不能挂目标；先修复目标树。`,
  goalNotFound: raw => `目标 ${raw} 不存在于本项目 目标树.json；请核对 goal_event 返回的稳定内部 id（不是显示编号 G1/G5.4，也不是 legacyId）。`,
  goalNotConfirmed: (raw, source) => `目标 ${raw} 不是正式确认目标（source=${source || '空'}，需要 confirmed），不能挂环节；候选不生效，先由用户明确确认（goal-event --动作 确认候选）或走正式目标创建流程。`,
  goalInvalidNode: raw => `目标 ${raw} 节点无效（孤立、成环、重复 id 或缺字段），不能挂环节；先修复 目标树.json。`,
  goalNotActive: (raw, status, text) => `目标 ${raw} 当前状态 ${status || '空'}（${text}），只能把新任务挂到 active 进行中目标；改挂进行中目标。`,
  goalNotSpecific: (raw, children) => `目标 ${raw} 下已有进行中的子目标（${children}），不是最具体目标；新环节必须挂到其中某个进行中子目标（其下没有进行中子目标时才可挂父目标）。`,
  goalNotSpecificWarning: (raw, children) => `警告：目标 ${raw} 下已有进行中的子目标（${children}），不是最具体目标；默认仅告警放行（建议改挂最具体子目标；需要严格拒绝时显式 requireMostSpecific=true 或 --要求最具体）。`,
  goalConflict: (stageId, links, raw) => `环节 ${stageId} 已挂在目标 ${links} 下，同一环节只能属于一个目标，不能挂到 ${raw}；先用 记账.py link-stages 调整原归属。`,
  newChildNotObject: 'newChildGoal 必须是对象 { title, acceptance, basis }（三项必填，总控拆解子目标的标题、验收口径与依据）',
  newChildRequired: 'newChildGoal.title / newChildGoal.acceptance / newChildGoal.basis 三项必填且非空（总控拆解子目标的标题、验收口径与依据）',
  newChildBadId: value => `newChildGoal.id 不是目标稳定内部 id（形如 goal-0123456789ab，收到 ${JSON.stringify(value)}）`,
  newChildNeedsGoal: 'newChildGoal 必须配合必填 goalId（父目标稳定内部 id）；所有新任务必须挂正式进行中目标。',
  newChildNeedsStage: 'newChildGoal 同笔拆解需要 title 可解析环节编号（如 P900 名称）；拆解只在建环节同笔发生。',
  parentBroken: raw => `父目标 ${raw} 的层级链断链或成环，不能拆解。`,
  childConflict: (childId, parentRaw) => `拆解子目标 id ${childId} 已存在且不属于父目标 ${parentRaw} / 未挂本环节；换目标或核对目标树。`,
  depthExceeded: (depth, raw) => `拆解层数超限：从用户目标起最多拆解 ${depth} 层（用户目标→子目标→孙目标），父目标 ${raw} 已在该上限；可用 记账.py goal-event --动作 拆解配置 --层数 1–${GOAL_DEPTH_MAX} 调整。`,
  depthInvalid: raw => `目标树.json 的 ${GOAL_DEPTH_FIELD} 必须是 ${GOAL_DEPTH_MIN}–${GOAL_DEPTH_MAX} 的整数（收到 ${JSON.stringify(raw)}）。`,
});

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(code, message, goalId = '') {
  return {
    ok: false,
    ...(nonEmpty(goalId) === '' ? {} : { goalId: nonEmpty(goalId) }),
    code,
    error: { name: 'GoalValidation', code, message },
  };
}

/** 统一错误构造器：所有目标校验失败都经这里产出 {ok:false, code, error:{name,code,message}}。 */
export function goalValidationError(code, message, goalId = '') {
  return fail(code, message, goalId);
}

/** 非最具体告警的唯一文案（JS 与 记账.py 逐字一致，保证结果 warnings 去重后只出现一次）。 */
export function goalMostSpecificWarning(goalId, activeChildren) {
  return GOAL_MESSAGES.goalNotSpecificWarning(goalId, activeChildren.join('、'));
}

/** 与 记账.py confirmed_goal_ids 同口径：confirmed、字段合法、非孤立/成环的节点 id 集合。 */
export function confirmedGoalIds(tree) {
  const accepted = new Map();
  for (const goal of Array.isArray(tree?.goals) ? tree.goals : []) {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) continue;
    const gid = nonEmpty(goal.id);
    if (gid === '' || accepted.has(gid)) continue;
    if (nonEmpty(goal.title) === '') continue;
    if (nonEmpty(goal.source) !== 'confirmed') continue;
    if (!GOAL_STATUSES.includes(nonEmpty(goal.status))) continue;
    const created = nonEmpty(goal.createdAt);
    if (created === '' || !Number.isFinite(Date.parse(created))) continue;
    let parent = goal.parentId;
    if (parent !== undefined && parent !== null && parent !== '') {
      if (typeof parent !== 'string' || parent.trim() === '') continue;
      parent = parent.trim();
    } else {
      parent = null;
    }
    accepted.set(gid, parent);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const gid of [...accepted.keys()]) {
      const parent = accepted.get(gid);
      if (parent !== null && !accepted.has(parent)) {
        accepted.delete(gid);
        changed = true;
      }
    }
  }
  const children = new Map();
  for (const [gid, parent] of accepted) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(gid);
  }
  const reached = new Set();
  const stack = [...(children.get(null) ?? [])];
  while (stack.length > 0) {
    const gid = stack.pop();
    if (reached.has(gid)) continue;
    reached.add(gid);
    stack.push(...(children.get(gid) ?? []));
  }
  return reached;
}

function readTreeStrict(ledgerDir) {
  const dir = nonEmpty(ledgerDir);
  if (dir === '') return { ok: false, code: 'goal_tree_invalid', message: GOAL_MESSAGES.treeMissingDir };
  const file = path.join(dir, '目标树.json');
  if (!fs.existsSync(file)) {
    return {
      ok: false,
      code: 'goal_tree_invalid',
      message: GOAL_MESSAGES.treeMissing(file),
    };
  }
  let tree;
  try {
    tree = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch (error) {
    return {
      ok: false,
      code: 'goal_tree_invalid',
      message: GOAL_MESSAGES.treeBadJson(error instanceof Error ? error.message : String(error)),
    };
  }
  if (!plainObject(tree) || !Array.isArray(tree.goals)) {
    return {
      ok: false,
      code: 'goal_tree_invalid',
      message: GOAL_MESSAGES.treeBadShape,
    };
  }
  for (const goal of tree.goals) {
    if (!plainObject(goal) || typeof goal.id !== 'string' || goal.id.trim() === '') {
      return { ok: false, code: 'goal_tree_invalid', message: GOAL_MESSAGES.treeBadNode };
    }
    if (typeof goal.title !== 'string' || goal.title.trim() === '') {
      return { ok: false, code: 'goal_tree_invalid', message: GOAL_MESSAGES.treeBadTitle };
    }
    if (goal.stageIds !== undefined && (!Array.isArray(goal.stageIds) || goal.stageIds.some(item => typeof item !== 'string'))) {
      return {
        ok: false,
        code: 'goal_tree_invalid',
        message: GOAL_MESSAGES.treeBadStageIds(goal.id.trim()),
      };
    }
  }
  return { ok: true, file, tree };
}

/** 目标下正式确认且 status=active 的后代 id 列表（最具体判定）。 */
export function goalActiveChildIds(tree, goalId) {
  return goalActiveDescendantIds(tree, goalId);
}

/** 目标下进行中的正式确认后代节点 id（完成前必须逐个收口）。 */
export function goalActiveDescendantIds(tree, goalId) {
  const formal = confirmedGoalIds(tree);
  const goals = Array.isArray(tree?.goals) ? tree.goals : [];
  const byId = new Map();
  const children = new Map();
  for (const goal of goals) {
    if (!plainObject(goal)) continue;
    const gid = nonEmpty(goal.id);
    if (gid === '') continue;
    if (!byId.has(gid)) byId.set(gid, goal);
    const parent = nonEmpty(goal.parentId);
    if (parent !== '') {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(gid);
    }
  }
  const out = [];
  const seen = new Set();
  const stack = [...(children.get(nonEmpty(goalId)) ?? [])];
  while (stack.length > 0) {
    const gid = stack.pop();
    if (seen.has(gid) || gid === goalId) continue;
    seen.add(gid);
    if (formal.has(gid) && nonEmpty(byId.get(gid)?.status) === 'active') out.push(gid);
    stack.push(...(children.get(gid) ?? []));
  }
  return out;
}

/** 距顶层根目标的边数（顶层=0，子=1，孙=2…）；断链/成环返回 null。 */
export function goalDepth(tree, goalId) {
  const byId = new Map();
  for (const goal of Array.isArray(tree?.goals) ? tree.goals : []) {
    if (!plainObject(goal)) continue;
    const gid = nonEmpty(goal.id);
    if (gid !== '' && !byId.has(gid)) byId.set(gid, goal);
  }
  let depth = 0;
  let cur = nonEmpty(goalId);
  const seen = new Set();
  while (cur !== '') {
    if (seen.has(cur) || !byId.has(cur)) return null;
    seen.add(cur);
    const parent = nonEmpty(byId.get(cur).parentId);
    if (parent === '') return depth;
    depth += 1;
    if (depth > 100) return null;
    cur = parent;
  }
  return null;
}

/** 读目标树顶层 拆解层数上限；缺省 2，只收 1–3 整数。 */
export function maxDecomposeDepth(tree) {
  const raw = plainObject(tree) ? tree[GOAL_DEPTH_FIELD] : undefined;
  if (raw === undefined || raw === null || raw === '') return { ok: true, depth: GOAL_DEPTH_DEFAULT };
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < GOAL_DEPTH_MIN || raw > GOAL_DEPTH_MAX) {
    return {
      ok: false,
      code: 'goal_tree_invalid',
      error: GOAL_MESSAGES.depthInvalid(raw),
    };
  }
  return { ok: true, depth: raw };
}

/** 环节已挂的目标 id 列表（按目标顺序、去重）。 */
export function stageGoalLinks(tree, stageId) {
  const sid = nonEmpty(stageId);
  const out = [];
  if (sid === '') return out;
  for (const goal of Array.isArray(tree?.goals) ? tree.goals : []) {
    if (!plainObject(goal) || typeof goal.id !== 'string') continue;
    const ids = Array.isArray(goal.stageIds) ? goal.stageIds : [];
    const gid = goal.id.trim();
    if (ids.includes(sid) && !out.includes(gid)) out.push(gid);
  }
  return out;
}

/** 与 记账.py prepare_new_child_goal 同算法：父目标 + 环节 id 确定性生成子目标 id。 */
export function makeChildGoalId(parentId, stageId) {
  return `goal-${sha256Hex(`拆解|${parentId}|${stageId}`).slice(0, 12)}`;
}

function sha256Hex(text) {
  // 复用 node:crypto，避免自己实现哈希
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function validateGoalInTree({
  tree,
  goalId,
  requireActive = true,
  checkSpecific = false,
  requireMostSpecific = false,
  stageId = '',
}) {
  const raw = goalId;
  const goal = tree.goals.find(item => item.id.trim() === raw);
  if (goal === undefined) {
    return fail('goal_invalid', GOAL_MESSAGES.goalNotFound(raw), raw);
  }
  if (nonEmpty(goal.source) !== 'confirmed') {
    return fail('goal_invalid', GOAL_MESSAGES.goalNotConfirmed(raw, nonEmpty(goal.source)), raw);
  }
  if (!confirmedGoalIds(tree).has(raw)) {
    return fail('goal_invalid', GOAL_MESSAGES.goalInvalidNode(raw), raw);
  }
  const status = nonEmpty(goal.status);
  if (requireActive && status !== 'active') {
    return fail('goal_not_active', GOAL_MESSAGES.goalNotActive(raw, status, GOAL_STATUS_TEXT[status] ?? '未知'), raw);
  }
  const warnings = [];
  const strictSpecific = checkSpecific === true || requireMostSpecific === true;
  if (requireActive) {
    const activeChildren = goalActiveChildIds(tree, raw);
    if (activeChildren.length > 0) {
      if (strictSpecific) {
        return fail('goal_not_specific', GOAL_MESSAGES.goalNotSpecific(raw, activeChildren.join('、')), raw);
      }
      warnings.push(goalMostSpecificWarning(raw, activeChildren));
    }
  }
  if (nonEmpty(stageId) !== '') {
    const links = stageGoalLinks(tree, stageId);
    if (links.length > 0 && (links.length > 1 || links[0] !== raw)) {
      return fail('goal_conflict', GOAL_MESSAGES.goalConflict(stageId, links.join('、'), raw), raw);
    }
  }
  return { ok: true, goalId: raw, goal, tree, ...(warnings.length > 0 ? { warnings } : {}) };
}

/**
 * 校验一个必填 goalId：缺失/非字符串/格式错/不存在/非正式确认/非进行中/环节已挂别的目标
 * 均在写入前拒绝；非最具体默认只返回 warnings，requireMostSpecific=true 或 checkSpecific=true 才拒绝。
 * @returns { ok:true, goalId, goal, tree, warnings? } 或 { ok:false, code, error:{name,code,message} }
 */
export function validateGoal({
  ledgerDir,
  goalId,
  requireActive = true,
  checkSpecific = false,
  requireMostSpecific = false,
  stageId = '',
} = {}) {
  if (goalId === undefined || goalId === null) {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdRequired);
  }
  if (typeof goalId !== 'string') {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdNonString);
  }
  const raw = goalId.trim();
  if (raw === '') {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdRequired);
  }
  if (!GOAL_ID_RE.test(raw)) {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdFormat(raw), raw);
  }
  const read = readTreeStrict(ledgerDir);
  if (!read.ok) return fail(read.code, read.message, raw);
  return validateGoalInTree({
    tree: read.tree,
    goalId: raw,
    requireActive,
    checkSpecific,
    requireMostSpecific,
    stageId,
  });
}

/** 校验 newChildGoal 声明形状；返回 { ok:true, declaration } 或失败。 */
export function validateNewChildDeclarationShape(declaration) {
  if (!plainObject(declaration)) {
    return fail('goal_invalid', GOAL_MESSAGES.newChildNotObject);
  }
  const title = nonEmpty(declaration.title);
  const acceptance = nonEmpty(declaration.acceptance);
  const basis = nonEmpty(declaration.basis);
  if (title === '' || acceptance === '' || basis === '') {
    return fail('goal_invalid', GOAL_MESSAGES.newChildRequired);
  }
  let id = '';
  if (declaration.id !== undefined && declaration.id !== null && declaration.id !== '') {
    if (typeof declaration.id !== 'string' || !GOAL_ID_RE.test(declaration.id.trim())) {
      return fail('goal_invalid', GOAL_MESSAGES.newChildBadId(declaration.id));
    }
    id = declaration.id.trim();
  }
  return { ok: true, declaration: { title, acceptance, basis, ...(id === '' ? {} : { id }) } };
}

/**
 * 校验同笔拆解声明：父目标须存在、正式确认、进行中（不要求父目标最具体——子目标就是在其下新建）；
 * 标题/验收口径/依据必填；层数不超上限（默认 2，可配置 1–3）；子目标 id 不冲突。
 * @returns { ok:true, parentGoalId, childId, declaration, replay, tree } 或失败。
 */
export function validateNewChildGoal({ ledgerDir, parentGoalId, declaration, stageId = '' } = {}) {
  const shape = validateNewChildDeclarationShape(declaration);
  if (!shape.ok) return shape;
  const decl = shape.declaration;
  const read = readTreeStrict(ledgerDir);
  if (!read.ok) return fail(read.code, read.message, nonEmpty(parentGoalId));
  const tree = read.tree;
  if (parentGoalId === undefined || parentGoalId === null || typeof parentGoalId !== 'string' || parentGoalId.trim() === '') {
    return fail('goal_invalid', GOAL_MESSAGES.newChildNeedsGoal);
  }
  const parentRaw = parentGoalId.trim();
  if (!GOAL_ID_RE.test(parentRaw)) {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdFormat(parentRaw), parentRaw);
  }
  const parentCheck = validateGoalInTree({ tree, goalId: parentRaw, requireActive: true, checkSpecific: false });
  if (!parentCheck.ok) return parentCheck;
  const limit = maxDecomposeDepth(tree);
  if (!limit.ok) return fail(limit.code, limit.error, parentRaw);
  const parentDepth = goalDepth(tree, parentRaw);
  if (parentDepth === null) {
    return fail('goal_invalid', GOAL_MESSAGES.parentBroken(parentRaw), parentRaw);
  }
  if (parentDepth + 1 > limit.depth) {
    return fail('goal_depth_exceeded', GOAL_MESSAGES.depthExceeded(limit.depth, parentRaw), parentRaw);
  }
  const childId = decl.id || (nonEmpty(stageId) !== '' ? makeChildGoalId(parentRaw, stageId.trim()) : '');
  let replay = false;
  if (childId !== '') {
    const existing = tree.goals.find(item => item.id.trim() === childId);
    if (existing !== undefined) {
      const matchesParent = nonEmpty(existing.parentId) === parentRaw;
      const decomposed = nonEmpty(existing.来源) === GOAL_ORIGIN_DECOMPOSED;
      const confirmed = nonEmpty(existing.source) === 'confirmed';
      const linked = nonEmpty(stageId) === '' || (Array.isArray(existing.stageIds) && existing.stageIds.includes(stageId.trim()));
      if (!(matchesParent && decomposed && confirmed && linked)) {
        return fail('goal_conflict', GOAL_MESSAGES.childConflict(childId, parentRaw), parentRaw);
      }
      replay = true;
    }
  }
  return { ok: true, parentGoalId: parentRaw, childId, declaration: decl, replay, tree };
}

/**
 * P11：派活入口唯一的目标预检函数。index.js 的 dispatch kind:"new" 与 flow.js 的
 * dispatch_stage 都只调用这里，不再各自实现目标存在/状态/最具体/重复挂载/子目标校验。
 *
 * 普通挂载返回 { ok:true, goalId, goal, tree, warnings? }；
 * newChildGoal 同笔拆解返回 { ok:true, goalId: 子目标id, parentGoalId, newChildGoal:{...decl,id}, declaration, tree }；
 * 失败返回 { ok:false, goalId?, code, error:{name:'GoalValidation',code,message} }。
 * projectMatched=false 时按 index 的 cwd 未命中项目登记表拒绝；记账.py 的 attach/add-stage
 * 会再次执行同一策略（两层门禁都保留）。
 */
export function validateGoalForDispatch({
  ledgerDir,
  goalId,
  stageId = '',
  newChildGoal: rawNewChild = undefined,
  allowEmptyChildId = false,
  requireMostSpecific = false,
  projectMatched = true,
  cwd = '',
} = {}) {
  if (goalId === undefined || goalId === null) {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdRequired);
  }
  if (typeof goalId !== 'string') {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdNonString);
  }
  const raw = goalId.trim();
  if (raw === '') {
    return fail('goal_invalid', GOAL_MESSAGES.goalIdRequired);
  }
  if (projectMatched === false) {
    return fail('goal_invalid', GOAL_MESSAGES.projectUnmatched(cwd), raw);
  }
  if (rawNewChild !== undefined && rawNewChild !== null) {
    const checked = validateNewChildGoal({
      ledgerDir,
      parentGoalId: raw,
      declaration: rawNewChild,
      stageId,
    });
    if (!checked.ok) {
      return fail(checked.code, checked.error.message, raw);
    }
    if (nonEmpty(checked.childId) === '' && !allowEmptyChildId) {
      return fail('goal_invalid', GOAL_MESSAGES.newChildNeedsStage, raw);
    }
    return {
      ok: true,
      goalId: checked.childId,
      parentGoalId: checked.parentGoalId,
      newChildGoal: { ...checked.declaration, id: checked.childId },
      declaration: checked.declaration,
      replay: checked.replay,
      tree: checked.tree,
    };
  }
  const checked = validateGoal({
    ledgerDir,
    goalId: raw,
    requireActive: true,
    requireMostSpecific: requireMostSpecific === true,
    stageId,
  });
  if (!checked.ok) {
    return fail(checked.code, checked.error.message, raw);
  }
  return {
    ok: true,
    goalId: checked.goalId,
    goal: checked.goal,
    tree: checked.tree,
    ...(Array.isArray(checked.warnings) && checked.warnings.length > 0 ? { warnings: checked.warnings } : {}),
  };
}
