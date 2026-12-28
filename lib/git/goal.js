/**
 * P302 Git 目标反查（纯读）：按账本目标树把环节解析到唯一正式目标。
 * 只读 目标树.json，不调用任何 git、不写任何文件；失败返回可机读 code。
 *
 * 规则：
 * - 目标树缺失 → goal_tree_missing；坏 JSON / 顶层非对象 / goals 非数组 /
 *   目标缺合法 id、source、status / stageIds 非字符串数组 / id 重复 → goal_tree_invalid。
 * - 只统计 source === 'confirmed' 且 stageIds 含该环节；不按 status 过滤（achieved 可追溯）。
 * - 唯一命中 → 用目标稳定 id；≥2 → goal_ambiguous；0 命中时：
 *   账本内终态历史环节（pass / 作废 / conditional）→ unassigned；
 *   其余（未发 / 已发 / 进行中 / 待验收等活跃或新环节）→ goal_missing。
 * - 环节不在账本（stage 缺失或没有 id）→ stage_not_found。
 */
import fs from 'node:fs';
import path from 'node:path';

export const GOAL_TREE_FILE_NAME = '目标树.json';
export const UNASSIGNED_GOAL = 'unassigned';
export const HISTORICAL_STAGE_STATES = Object.freeze(new Set(['pass', '作废', 'conditional']));
export const ACTIVE_STAGE_STATES = Object.freeze(new Set(['未发', '已发', '进行中', '待验收']));

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validGoalId(value) {
  return typeof value === 'string' && /^goal-[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value);
}

function goalFail(code, message, extra = {}) {
  return { ok: false, code, message, ...extra };
}

/** 结构校验；没问题返回 null，否则返回具体问题文字。 */
export function goalTreeProblem(tree) {
  if (!isPlainObject(tree)) return '顶层必须是对象';
  if (!Array.isArray(tree.goals)) return 'goals 必须是数组';
  const ids = new Set();
  for (let index = 0; index < tree.goals.length; index += 1) {
    const goal = tree.goals[index];
    if (!isPlainObject(goal)) return `goals[${index}] 必须是对象`;
    if (!validGoalId(goal.id)) return `goals[${index}].id 必须是 goal- 开头的稳定 id`;
    if (ids.has(goal.id)) return `目标 id 重复：${goal.id}`;
    ids.add(goal.id);
    if (typeof goal.source !== 'string' || goal.source.trim() === '') return `目标 ${goal.id} 缺少合法 source`;
    if (typeof goal.status !== 'string' || goal.status.trim() === '') return `目标 ${goal.id} 缺少合法 status`;
    if (!Array.isArray(goal.stageIds) || goal.stageIds.some(item => typeof item !== 'string')) {
      return `目标 ${goal.id} 的 stageIds 必须是字符串数组`;
    }
  }
  return null;
}

/**
 * 读并校验 <账本目录>\目标树.json。
 * @param project 至少含 ledger（账本.json 路径）
 * @returns {{ok:true, tree:object, file:string} | {ok:false, code:string, message:string}}
 */
export function readGoalTree(project) {
  const ledger = isPlainObject(project) && typeof project.ledger === 'string' ? project.ledger.trim() : '';
  if (ledger === '') {
    return goalFail('goal_tree_missing', '拿不到账本路径，无法定位目标树.json；拒绝且未写任何 Git 记录/提交。');
  }
  const file = path.join(path.dirname(ledger), GOAL_TREE_FILE_NAME);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return goalFail('goal_tree_missing', `目标树不存在：${file}。无法按账本反查正式目标；拒绝且未写任何 Git 记录/提交。`);
    }
    return goalFail('goal_tree_invalid', `目标树不可读：${file}（${error?.message ?? String(error)}）。拒绝且未写任何 Git 记录/提交。`);
  }
  let tree;
  try {
    tree = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch (error) {
    return goalFail('goal_tree_invalid', `目标树不是合法 JSON：${file}（${error?.message ?? String(error)}）。拒绝且未写任何 Git 记录/提交。`);
  }
  const problem = goalTreeProblem(tree);
  if (problem !== null) {
    return goalFail('goal_tree_invalid', `目标树结构非法：${file}（${problem}）。拒绝且未写任何 Git 记录/提交。`);
  }
  return { ok: true, file, tree };
}

/**
 * 按已校验的目标树解析环节目标。
 * @param tree readGoalTree 返回的 tree
 * @param stage 账本里的环节对象（至少 id 与 状态）；环节不在账本时传 null/undefined
 * @param stageId 可选，仅用于不在账本时的提示文字
 * @returns {{ok:true, goalId:string, source:string, goalStatus?:string|null}
 *   | {ok:false, code:string, message:string, candidates?:string[]}}
 */
export function resolveStageGoal({ tree, stage, stageId } = {}) {
  const wantedId = typeof stageId === 'string' ? stageId.trim() : '';
  const stageObject = isPlainObject(stage) ? stage : null;
  const id = stageObject !== null && typeof stageObject.id === 'string' ? stageObject.id.trim() : '';
  if (stageObject === null || id === '') {
    return goalFail('stage_not_found', `账本里没有环节 ${wantedId || id || '（未知）'}，无法解析目标；拒绝且未写任何 Git 记录/提交。`);
  }
  const problem = goalTreeProblem(tree);
  if (problem !== null) {
    return goalFail('goal_tree_invalid', `目标树结构非法（${problem}）；拒绝且未写任何 Git 记录/提交。`);
  }
  const matches = tree.goals.filter(goal => goal.source === 'confirmed' && goal.stageIds.includes(id));
  if (matches.length === 1) {
    return { ok: true, goalId: matches[0].id, source: 'goal-tree', goalStatus: matches[0].status };
  }
  if (matches.length > 1) {
    const candidates = matches.map(goal => goal.id);
    return goalFail(
      'goal_ambiguous',
      `环节 ${id} 同时列在 ${matches.length} 个已确认目标里：${candidates.join('、')}；不猜最具体的目标，拒绝且未写任何 Git 记录/提交。`,
      { candidates },
    );
  }
  const state = typeof stageObject['状态'] === 'string' ? stageObject['状态'].trim() : '';
  if (HISTORICAL_STAGE_STATES.has(state)) {
    return { ok: true, goalId: UNASSIGNED_GOAL, source: 'historical-unlinked', goalStatus: null };
  }
  return goalFail(
    'goal_missing',
    `环节 ${id}（状态=${state || '空'}）没有关联任何已确认目标；活跃/新环节必须先在目标树挂到唯一正式目标，拒绝且未写任何 Git 记录/提交。`,
    { stageId: id, status: state },
  );
}

/** 一步完成“读树 + 解析”；任何失败都在读代码/写盘之前返回。 */
export function resolveGoalForProject(project, stage, stageId) {
  const read = readGoalTree(project);
  if (!read.ok) return read;
  return resolveStageGoal({ tree: read.tree, stage, stageId });
}
