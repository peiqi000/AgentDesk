/**
 * P160 要求与口径核心块 —— 总控窗每轮装配时的〔要求与口径｜核心块〕。
 *
 * 为什么：要求记在项目账本同级的 要求.json 里，模型装配系统提示时看不到；
 * 这里把 状态=生效 的要求接到系统提示段上，宿主每轮重新求值，要求改了下一轮生效，不用重启宿主、不靠模型自己读文件。
 *
 * 必须保证：
 * - 只给总控窗文字（账本 总控.sessionId === 本会话）；员工窗 / 商讨窗 / 无项目返回空串，不注入空段。
 * - 注册落在该 agent 自己的作用域；拿不到 systemPrompt 或 ctx.on 就静默跳过；文案不出现花括号变量，注册带 interpolate:false。
 * - P305 起账本、登记表、要求.json、目标树、计划、挂账均由装配内共享只读上下文（lib/common/prompt-context.js）懒加载：
 *   同装配每文件最多读/stat 各一次，同步链结束即丢弃，不跨轮缓存。
 * - P297/P298 渲染主路径是 evaluateRequirements 的逐条结果：不再有项目级 legacy 整体回退，只有 状态=生效 的条目参与、逐条独立判定；
 *   旧全文 1500 截断只保留在弃用导出 legacyRequirementsSectionText 里，不入主路径。
 * - 受众有效且短规则有效（trim 后 1–上限码点）→ 按受众 + 范围输出 `- [强度] R#｜短规则`，完整不截断；
 *   受众无效/缺失 → 不向任何窗口注入该条正文、短规则或缺口提示，只进总控诊断/全景/CLI；
 *   短规则缺失/空白/非字符串/超上限、同 id 内容冲突 → 对该条已知受众输出固定缺口提示 `- R#｜要求缺口：原因（请总控补全）`，不拼旧正文、不泄露原文；
 *   范围非法/关联失效（scope-invalid）保守保留给受众并报缺口；上下文未知（scope-unconfirmed）目标/任务条保守保留；可靠不命中（scope-excluded）排除。
 * - 文件缺失/空数组=可读空表；broken/unreadable 是文件级错误，只在总控诊断给出，员工/商讨窗空串。
 * - 要求列表 1500 码点是监测线：超线只在总控段尾追加一行〔预算监测〕，不截断/不省略任何适用规则；正常合法数据不追加诊断或预算行。
 * - 缓存键为 路径 + mtimeMs + size + ctimeMs；成功保存要求后由 board 调 invalidateRequirementsCache 主动失效该账本目录的要求缓存；未变文件不重读。
 * - P211 旧口径迁移门控：要求注入按窗口受众只读短规则（总控/员工/商讨窗；窗口受众以账本 总控.sessionId 优先，其余按会话头 agentPreset，worker* → 员工，discuss/cordis → 商讨窗）；
 *   生效要求全部有合法 短规则 与合法 受众 才走新路径，任一条缺失/非法按原迁移门控回退；停用/已被取代条目不算缺口。
 *   旧全文路径每条展示 R#、强度、要求正文与代价/范围/到期，只读不写。
 *
 * 目标与计划 / 待处理：
 * - P195 目标可完成提醒（只读、仅在候选出现时注入）：候选与全景 awaitingCompletionRecord 同口径（source=confirmed、status=active，
 *   直接环节只计账本存在的 id，total>0 且全部 pass/作废）；候选按原顺序排在目标块最前（最多列 3 个，余下只报数量），不随普通行截断；
 *   无候选时目标块与 P186 逐字一致；有候选时只列非候选普通行，预算仍为 GOALS_SECTION_BUDGET；绝不自动登记或推进目标。
 * - P228 总控专属只读投影：每轮求值仅总控受众读取账本同级的 计划.json 与 挂账.json；
 *   计划只列 待办/已排单 的合法条目（按编号去重保序），最多 8 条、列表行与溢出提示合计 ≤300 Unicode 码点，
 *   装不下或超 8 条写 `- 另有N条看全景`，预算独立、不挤占要求与目标；
 *   待清理只统计 状态=未清 的记录（P256：新条目按 类型 验证/用户要求/后续事项 统计；未迁移旧条目按原 清偿批次 兜底归类，不报错不丢计数），
 *   只输出数量与类别、不输出原文；新路径与 legacy 回退都只给总控追加这两段；
 *   没有要求/目标但仍有计划或未清挂账时核心块照常出现，两者都没有才空串；不传 plans/debts 的旧调用输出逐字不变。
 * - P303 待处理行改由 lib/common/debt-projection.js 的 projectDebts 纯函数投影产出：
 *   固定格式 `- 待处理：未清<open>条｜在途候选<c>｜历史留存<h>｜关联待核<u>｜可办<a>`，其后沿用 类型 / 旧 清偿批次 类别计数段；未清为 0 不出该行；
 *   四类计数与 items 来自同一个 projectDebts、合计对账；挂账或目标树任一变化（path/mtime/size）都会使下一次求值重新投影；
 *   只给总控受众读取与输出，员工/商讨窗/普通窗不读挂账与目标树、不传也不出现该行；result.budget.debts 保持 {chars,count}（按新行与未清数重算）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { readJson, readSettings } from './index.js';
import { requirementScopeContextOf } from '../common/project-context.js';
import {
  PROMPT_CONTEXT_FLAG,
  invalidatePromptContext,
  promptContextForWindow,
  windowPresetOf,
} from '../common/prompt-context.js';
import {
  DEBT_LABELS,
  projectDebts,
} from '../common/debt-projection.js';
import { REQUIREMENT_SHORT_RULE_LIMIT } from '../common/要求短规则.js';
import { quickrefRoleOfWindow, toolQuickrefOf } from '../common/工具速查.js';

export { REQUIREMENT_SHORT_RULE_LIMIT };

/** 这一段在系统提示里的名字与位置（排在 settings 的 9000 之后）。 */
export const REQUIREMENTS_SECTION_NAME = 'command-deck:requirements';
export const REQUIREMENTS_SECTION_ORDER = 9001;

/** 段标题、提醒句与核心块字数预算（预算只计标题与提醒句之间的清单正文）。 */
export const REQUIREMENTS_SECTION_TITLE = '〔要求与口径｜核心块〕';
export const REQUIREMENTS_SECTION_REMINDER = '收尾前判断一次，拿不准就记，记了说明编号';
export const REQUIREMENTS_SECTION_BUDGET = 1500;
/** P211：短规则上限（Unicode 码点，含标点；P13/F4 起取共享契约，权威为 记账.py REQ_SHORT_RULE_MAX）与三受众枚举（与数据层同一口径）。 */
export const REQUIREMENT_AUDIENCE_NAMES = Object.freeze(['总控', '员工', '商讨窗']);
/** P297：关键授权守卫动作受控枚举（与 记账.py REQ_GUARD_ACTIONS 同口径）。 */
export const REQUIREMENT_GUARD_ACTIONS = Object.freeze(['dispatch', 'handoff', 'requirement-write', 'release', 'rule-write']);
/** P297：会阻断关键授权动作的缺口原因（其余只报不拦；scope-excluded 是可靠范围排除不是缺口）。 */
export const REQUIREMENT_GUARD_BLOCKING_REASONS = Object.freeze([
  'missing-short', 'short-empty', 'short-over-40',
  'audience-missing', 'audience-invalid', 'scope-invalid', 'duplicate-conflict',
]);
const GUARD_REASON_LABELS = Object.freeze({
  'missing-short': '缺短规则',
  'short-empty': '短规则空白',
  'short-over-40': `短规则超过 ${REQUIREMENT_SHORT_RULE_LIMIT} 字`,
  'audience-missing': '缺受众',
  'audience-invalid': '受众非法',
  'scope-invalid': '范围非法',
  'duplicate-conflict': '同编号内容冲突',
  'scope-unconfirmed': '范围未确认',
  'legacy-global': '旧条缺适用类型按全局读',
});
/** 商讨窗的会话预设：discuss（现行）与 cordis（旧会话）。 */
const DISCUSS_PRESET_NAMES = Object.freeze(['discuss', 'cordis']);
/** P186：常驻目标投影预算（最多 5 条生效目标，整段约 500–600 汉字）。 */
export const GOALS_SECTION_MAX = 5;
export const GOALS_SECTION_BUDGET = 600;
const GOALS_HEADING = '生效目标（只列进行中；完成/放弃/调整/长备注按目标ID查）：';
/** P195：可完成提醒最多具名列出几个候选，以及只在候选出现时才注入的固定动作指引。 */
export const GOAL_COMPLETION_REMINDER_TITLE = '【目标可完成待登记】';
export const GOALS_COMPLETION_MAX = 3;
const GOAL_COMPLETION_REMINDER_HEAD = `${GOAL_COMPLETION_REMINDER_TITLE}以下目标直接环节已全结束，仅表示可核对，程序不自动达成。核对验收口径与交付物，达标后用记账.py goal-event --动作 完成 --id <稳定id> --来源 总控 --依据 <依据> 登记完成；未达标不要登记，按规则调整或放弃：`;
/** P228：总控计划段最多列出的条数、列表行与溢出提示合计的独立码点预算（不含 `计划：` 标题）。 */
export const PLANS_SECTION_MAX = 8;
export const PLANS_SECTION_BUDGET = 300;
const PLANS_SECTION_TITLE = '计划：';
/** P228：待清理固定类别顺序；其它批次类别按挂账数组首次出现的顺序排在后面。 */
export const DEBT_CATEGORY_ORDER = Object.freeze(['重启验证', '收口待验', '打包前必补', '试点前置', '后续优化']);
/** P256：新口径待处理类型（固定顺序）；未迁移旧条目继续走 DEBT_CATEGORY_ORDER 兜底。 */
export const DEBT_TYPE_ORDER = Object.freeze(['验证', '用户要求', '后续事项']);

/** 强度由强到弱；表外的强度排在最后，不改变合法三档的相对顺序。 */
export const REQUIREMENTS_STRENGTH_ORDER = Object.freeze(['必须', '应当', '可以']);

/** 每条要求除正文外可展示的字段（空的不写）。 */
const OPTIONAL_FIELDS = Object.freeze(['代价', '用在哪', '范围', '到期']);

/** 非空字符串（去掉首尾空格），其余一律空串。 */
function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * P297/P305：读要求文件并区分文件状态（现读、不跨装配缓存；不再把坏 JSON / 顶层非数组静默当空表）。
 * fileStatus: ok | missing | unreadable | broken；missing 与空数组=可读空表。
 * 提示装配路径走 prompt-context.js 的上下文快照；本函数保留给执行守卫（每次 fresh）与兼容调用。
 * @param requirementsFile 要求.json 绝对路径
 * @returns {{ fileStatus:'ok'|'missing'|'unreadable'|'broken', requirements:Array, error?:string }}
 */
export function requirementsFileOf(requirementsFile) {
  const empty = status => ({ fileStatus: status, requirements: [] });
  if (typeof requirementsFile !== 'string' || requirementsFile === '') return empty('missing');
  let exists = false;
  try {
    exists = fs.existsSync(requirementsFile);
  } catch {
    return empty('unreadable');
  }
  if (!exists) return empty('missing');
  let text;
  try {
    text = fs.readFileSync(requirementsFile, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    return { fileStatus: 'unreadable', requirements: [], error: String(error?.message ?? error) };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { fileStatus: 'broken', requirements: [], error: String(error?.message ?? error) };
  }
  if (!Array.isArray(value)) {
    return { fileStatus: 'broken', requirements: [], error: '顶层不是数组' };
  }
  return { fileStatus: 'ok', requirements: value };
}

/**
 * P298/P305：成功保存要求后的失效兼容入口；转发到统一失效入口 invalidatePromptContext。
 * 接受要求.json 路径或账本目录路径；不写任何文件。
 * @param target 要求.json 绝对路径或所在账本目录
 * @returns {boolean} 是否接受了失效请求（空路径返回 false）
 */
export function invalidateRequirementsCache(target) {
  const raw = nonEmpty(target);
  if (raw === '') return false;
  const file = path.basename(raw).toLowerCase() === '要求.json' ? raw : path.join(raw, '要求.json');
  invalidatePromptContext([file]);
  return true;
}

/** P228/P305：只读 JSON 顶层数组（现读）；缺失、坏文件、形状不对都按空数组。 */
function jsonArrayOf(file) {
  if (typeof file !== 'string' || file === '') return [];
  const read = readJson(file);
  return read.exists && read.error === undefined && Array.isArray(read.value) ? read.value : [];
}

/**
 * P228：总控计划账本只读投影（带缓存，路径 + mtime + size）。只认顶层数组，不改原条目。
 * @param plansFile 计划.json 绝对路径
 * @returns 原始计划数组；缺失、坏 JSON、非数组按空数组
 */
export function plansOf(plansFile) {
  return jsonArrayOf(plansFile);
}

/**
 * P228：挂账只读投影（带缓存，路径 + mtime + size）。只认顶层数组，不改原条目。
 * @param debtsFile 挂账.json 绝对路径
 * @returns 原始挂账数组；缺失、坏 JSON、非数组按空数组
 */
export function debtsOf(debtsFile) {
  return jsonArrayOf(debtsFile);
}

/** 按 Unicode 字截短并加省略号；不超过 max 字。 */
function clipText(text, max) {
  const chars = Array.from(nonEmpty(text).replace(/\s+/gu, ' '));
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`;
}

/**
 * P195：单个目标的直接环节只读投影。纯函数，不改 goal / ledger。
 * 与全景 buildProjectBundle 的 projection 同口径：只计账本里存在的环节（同 id 首个有效条目），
 * source=confirmed 且 status=active、total>0 且 closed===total 才是可完成待登记候选。
 * 缺账本、坏形状、非对象条目都按无关联/无候选降级，不抛。
 * @param goal 目标树归一后的目标（或同形状对象）
 * @param ledger 账本 JSON 对象（读取其 `环节` 数组）
 * @returns {{ total:number, passed:number, running:number, pendingAcceptance:number,
 *   closed:number, allEnded:boolean, awaitingCompletionRecord:boolean }}
 */
export function goalCompletionProjection(goal, ledger) {
  const projection = {
    total: 0,
    passed: 0,
    running: 0,
    pendingAcceptance: 0,
    closed: 0,
    allEnded: false,
    awaitingCompletionRecord: false,
  };
  const statusById = new Map();
  const rawStages = ledger !== null && typeof ledger === 'object' && !Array.isArray(ledger)
    && Array.isArray(ledger['环节'])
    ? ledger['环节']
    : [];
  for (const item of rawStages) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = nonEmpty(item.id);
    if (id === '' || statusById.has(id)) continue;
    statusById.set(id, nonEmpty(item['状态']));
  }
  const target = goal !== null && typeof goal === 'object' && !Array.isArray(goal) ? goal : {};
  const counted = new Set();
  for (const rawId of Array.isArray(target.stageIds) ? target.stageIds : []) {
    const stageId = nonEmpty(rawId);
    if (stageId === '' || counted.has(stageId) || !statusById.has(stageId)) continue;
    counted.add(stageId);
    const status = statusById.get(stageId);
    projection.total += 1;
    if (status === 'pass') projection.passed += 1;
    if (status === '已发' || status === '进行中') projection.running += 1;
    if (status === '待验收') projection.pendingAcceptance += 1;
    if (status === 'pass' || status === '作废') projection.closed += 1;
  }
  projection.allEnded = projection.total > 0 && projection.closed === projection.total;
  projection.awaitingCompletionRecord = target.source === 'confirmed'
    && target.status === 'active' && projection.allEnded;
  return projection;
}

/**
 * P195：按输入目标顺序返回可完成待登记候选（只读、不排序输入）。
 * @param goals 归一后的目标列表
 * @param ledger 账本 JSON 对象
 * @returns {{ goal:object, projection:ReturnType<typeof goalCompletionProjection> }[]}
 */
export function goalCompletionCandidates(goals, ledger) {
  const candidates = [];
  for (const goal of Array.isArray(goals) ? goals : []) {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) continue;
    const projection = goalCompletionProjection(goal, ledger);
    if (projection.awaitingCompletionRecord) candidates.push({ goal, projection });
  }
  return candidates;
}

/** P186：普通生效目标行（保持不变）。 */
function ordinaryGoalLine(goal) {
  const raw = goal.raw && typeof goal.raw === 'object' ? goal.raw : {};
  const acceptance = nonEmpty(raw['验收口径']) || nonEmpty(raw['验收标准']);
  const quoteSource = Array.isArray(goal.quotes) && goal.quotes.length > 0
    ? goal.quotes[0]?.text
    : (nonEmpty(goal.quote) || nonEmpty(goal.excerpt));
  const parts = [`- ${nonEmpty(goal.number) || nonEmpty(goal.internalId) || 'G?'}｜${clipText(goal.title, 24) || '（无标题）'}`];
  if (acceptance !== '') parts.push(`验收：${clipText(acceptance, 36)}`);
  if (nonEmpty(quoteSource) !== '') parts.push(`原话：“${clipText(quoteSource, 30)}”`);
  return parts.join('｜');
}

/** P186 原样：无候选时普通目标块，最多 5 行，整块不超过 600 字，尾部让位。 */
function legacyGoalsText(active) {
  const lines = [];
  const shown = Math.min(active.length, GOALS_SECTION_MAX);
  for (let index = 0; index < shown; index += 1) lines.push(ordinaryGoalLine(active[index]));
  let body = `${GOALS_HEADING}\n${lines.join('\n')}`;
  let omitted = active.length - shown;
  const notice = count => `另有${count}个生效目标，按目标ID查`;
  if (omitted > 0) body += `\n${notice(omitted)}`;
  while (charCount(body) > GOALS_SECTION_BUDGET && lines.length > 1) {
    lines.pop();
    omitted += 1;
    body = `${GOALS_HEADING}\n${lines.join('\n')}\n${notice(omitted)}`;
  }
  return body;
}

/**
 * P195：候选提醒整段生成。标题固定，最多具名 3 个；行内只截标题，不截稳定 id、统计或指引。
 * 即使遇到病态超长 id，也只少列几个候选并把余量计入省略句，绝不让目标块突破 600 字或留下半句。
 */
function goalCompletionReminderText(candidates) {
  const lines = [];
  const limit = Math.min(candidates.length, GOALS_COMPLETION_MAX);
  for (let index = 0; index < limit; index += 1) {
    const { goal, projection } = candidates[index];
    const number = nonEmpty(goal.number) || 'G?';
    const title = clipText(goal.title, 24) || '（无标题）';
    const internalId = nonEmpty(goal.internalId) || '（缺目标ID）';
    const line = `- ${number} ${title}（${internalId}｜直接环节${projection.total}，已结束${projection.closed}）`;
    const omittedIfAdded = candidates.length - lines.length - 1;
    const tailIfAdded = omittedIfAdded > 0 ? `\n另有${omittedIfAdded}个目标可完成待登记，按ID查` : '';
    const bodyIfAdded = `${GOAL_COMPLETION_REMINDER_HEAD}\n${[...lines, line].join('\n')}${tailIfAdded}`;
    if (charCount(bodyIfAdded) > GOALS_SECTION_BUDGET) break;
    lines.push(line);
  }
  const omitted = candidates.length - lines.length;
  const tail = omitted > 0 ? `\n另有${omitted}个目标可完成待登记，按ID查` : '';
  return `${GOAL_COMPLETION_REMINDER_HEAD}${lines.length > 0 ? `\n${lines.join('\n')}` : ''}${tail}`;
}

/**
 * P186/P195：常驻目标块纯函数。只列 status=active 的已确认目标，按派生层级编号排序。
 * 不传 ledger 或没有可完成候选时，输出与 P186 逐字一致（最多 5 行、整块 ≤600 字）。
 * 传 ledger 且出现候选时：整段提醒排最前（最多 3 个，余量只报数量），候选不再重复成普通行；
 * 其余普通行仍用旧格式/旧顺序，预算仍 600，放不下只从普通行尾部让位，提醒永不被截。
 * @param goals 归一后的目标列表
 * @param ledger 可选，账本 JSON 对象；缺省按旧行为不提示
 */
export function goalsSectionText(goals, ledger) {
  const active = (Array.isArray(goals) ? goals : []).filter(goal =>
    goal !== null && typeof goal === 'object' && goal.status === 'active');
  if (active.length === 0) return '';
  const candidates = goalCompletionCandidates(active, ledger);
  if (candidates.length === 0) return legacyGoalsText(active);
  const candidateGoals = new Set(candidates.map(item => item.goal));
  const ordinary = active.filter(goal => !candidateGoals.has(goal));
  const reminder = goalCompletionReminderText(candidates);
  if (ordinary.length === 0) return reminder;
  const allowance = GOALS_SECTION_BUDGET - charCount(reminder) - 1;
  const lines = ordinary.slice(0, GOALS_SECTION_MAX).map(ordinaryGoalLine);
  const notice = count => `另有${count}个生效目标，按目标ID查`;
  for (let kept = lines.length; kept >= 1; kept -= 1) {
    const omitted = ordinary.length - kept;
    let block = `${GOALS_HEADING}\n${lines.slice(0, kept).join('\n')}`;
    if (omitted > 0) block += `\n${notice(omitted)}`;
    if (charCount(block) <= allowance) return `${reminder}\n${block}`;
  }
  const onlyNotice = notice(ordinary.length);
  return charCount(onlyNotice) <= allowance ? `${reminder}\n${onlyNotice}` : reminder;
}

/** P228：计划条目是否为可读普通对象。 */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * P228：从原始计划数组取出可列行（纯函数、不抛、不改原对象）。
 * 只认 状态=待办/已排单 且编号、动作非空的条目；同编号只取首次出现的合法条目，顺序按原数组。
 * @returns 形如 `- N1｜待办｜动作` 的行文本数组
 */
function planLinesOf(plans) {
  const lines = [];
  const seenIds = new Set();
  for (const item of Array.isArray(plans) ? plans : []) {
    if (!isRecord(item)) continue;
    const id = nonEmpty(item['编号']);
    const action = nonEmpty(item['动作']);
    const status = nonEmpty(item['状态']);
    if (id === '' || action === '' || seenIds.has(id)) continue;
    if (status !== '待办' && status !== '已排单') continue;
    let statusText = '待办';
    if (status === '已排单') {
      const stage = nonEmpty(item['承接环节']);
      statusText = stage === '' ? '已排单' : `已排单 ${stage}`;
    }
    const waiting = nonEmpty(item['等']);
    lines.push(`- ${id}｜${statusText}｜${action}${waiting === '' ? '' : `（等${waiting}）`}`);
    seenIds.add(id);
  }
  return lines;
}

/**
 * P228：计划段（含 `计划：` 标题；无合法未结束条目返回空串）。
 * 最多 8 条，列表行加溢出提示合计不超过 300 个 Unicode 码点（换行也计入，不含标题）。
 * 从可列条数上限向下找能装下的最大条数；装不下的剩余全部计入溢出提示，连第一条都装不下时只留提示。
 */
function plansSectionText(plans) {
  const allLines = planLinesOf(plans);
  if (allLines.length === 0) return '';
  const total = allLines.length;
  for (let kept = Math.min(total, PLANS_SECTION_MAX); kept >= 0; kept -= 1) {
    const omitted = total - kept;
    const lines = allLines.slice(0, kept);
    if (omitted > 0) lines.push(`- 另有${omitted}条看全景`);
    const listText = lines.join('\n');
    if (charCount(listText) <= PLANS_SECTION_BUDGET) return `${PLANS_SECTION_TITLE}\n${listText}`;
  }
  // 提示本身在数组长度上限内必然远小于预算；保留兜底只为函数始终有返回值。
  return `${PLANS_SECTION_TITLE}\n- 另有${total}条看全景`;
}

/** P228：清偿批次 → 待处理类别（去首尾空白；未知批次保留原名，空则未分类）。 */
function debtCategoryOf(batch) {
  const value = nonEmpty(batch);
  if (value === '重启验证') return '重启验证';
  if (value.endsWith('收口')) return '收口待验';
  if (value === 'Git G-1收尾') return '打包前必补';
  if (value === '试点开启后验证') return '试点前置';
  if (value === '后续优化') return '后续优化';
  return value === '' ? '未分类' : value;
}

/** P256：一条待处理归入统计类别：合法新 类型 优先，其余/旧条目按 清偿批次 兜底。 */
function debtStatCategoryOf(item) {
  const type = nonEmpty(item['类型']);
  if (DEBT_TYPE_ORDER.includes(type)) return type;
  return debtCategoryOf(item['清偿批次']);
}

/**
 * P303：规范化目标（loadGoalTree 的 internalId/status/source）→ 投影输入 `[{ id, status, source }]`。
 * 非数组原样返回 undefined，让投影按「目标树缺失/不是数组」降级并记 anomalies。
 */
function projectionGoalsOf(goals) {
  if (!Array.isArray(goals)) return undefined;
  const out = [];
  for (const goal of goals) {
    if (!isRecord(goal)) continue;
    const id = nonEmpty(goal.internalId) || nonEmpty(goal.id);
    out.push({
      id,
      status: nonEmpty(goal.status),
      source: nonEmpty(goal.source),
    });
  }
  return out;
}

/** P303：挂账/目标入参 → 唯一投影（授权与前置条件只由调用方显式传入，不缓存、不推断）。 */
function debtProjectionOf(debts, goals, extra = {}) {
  const context = isRecord(extra) ? extra : {};
  return projectDebts({
    debts,
    goals: projectionGoalsOf(goals),
    authorization: context.authorization,
    preconditions: context.preconditions,
  });
}

/**
 * P303：待处理行（纯函数、不抛、不读原文）。基于 projectDebts 的固定四类段 + 现有类别计数段。
 * 格式固定：`- 待处理：未清<open>条｜在途候选<c>｜历史留存<h>｜关联待核<u>｜可办<a>`，
 * 其后沿用 类型（新条目优先）/ 清偿批次（旧条目兜底）类别计数段，格式与顺序保持。
 * 未清为 0 返回空串。
 */
function debtsLineOfProjection(projection) {
  const counts = projection.counts;
  if (counts.open === 0) return '';
  const categoryCounts = new Map();
  for (const item of projection.items) {
    const category = debtStatCategoryOf(item);
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
  }
  const ordered = [
    ...DEBT_TYPE_ORDER.filter(category => categoryCounts.has(category)),
    ...DEBT_CATEGORY_ORDER.filter(category => categoryCounts.has(category)),
  ];
  for (const category of categoryCounts.keys()) {
    if (!DEBT_TYPE_ORDER.includes(category) && !DEBT_CATEGORY_ORDER.includes(category)) ordered.push(category);
  }
  let line = `- 待处理：未清${counts.open}条`
    + `｜${DEBT_LABELS.candidate}${counts.candidate}`
    + `｜${DEBT_LABELS.historical}${counts.historical}`
    + `｜${DEBT_LABELS.unverified}${counts.unverified}`
    + `｜${DEBT_LABELS.actionable}${counts.actionable}`;
  for (const category of ordered) line += `｜${category} ${categoryCounts.get(category)}`;
  return line;
}

/**
 * P303：待处理行入口（纯函数、不抛）。分类与可办只由共用投影给出；
 * 授权/前置条件不传时 可办 为 0（当前数据不自动升级）。
 */
function debtsSectionLine(debts, goals, extra) {
  return debtsLineOfProjection(debtProjectionOf(debts, goals, extra));
}

/** P303：总控专属追加段（计划段、待处理行，依次排列）；非总控受众一律空串。 */
function totalExtrasText(source, audience) {
  if (audience !== '总控') return '';
  const parts = [];
  const plansText = plansSectionText(source.plans);
  if (plansText !== '') parts.push(plansText);
  const debtsText = debtsSectionLine(source.debts, source.goals, {
    authorization: source.authorization,
    preconditions: source.preconditions,
  });
  if (debtsText !== '') parts.push(debtsText);
  return parts.join('\n');
}

/** 字数按 Unicode 字符（code point）数：中文一字算一字，代理对也只算一字。 */
function charCount(text) {
  return Array.from(text).length;
}

/** 强度序号：必须 0、应当 1、可以 2；表外值排最后。 */
function strengthRank(strength) {
  const index = REQUIREMENTS_STRENGTH_ORDER.indexOf(strength);
  return index === -1 ? REQUIREMENTS_STRENGTH_ORDER.length : index;
}

/** R# 的数字部分；不合 R# 形状的排最后。 */
function requirementNumber(id) {
  const matched = /^R(\d+)$/iu.exec(id);
  return matched === null ? Number.POSITIVE_INFINITY : Number(matched[1]);
}

/** 排序：强度 必须→应当→可以，同强度按编号数字升序；再同则按 id 文本稳定兜底。 */
function compareRequirements(left, right) {
  const byStrength = strengthRank(left.strength) - strengthRank(right.strength);
  if (byStrength !== 0) return byStrength;
  const byNumber = requirementNumber(left.id) - requirementNumber(right.id);
  if (Number.isFinite(byNumber) && byNumber !== 0) return byNumber;
  return left.id.localeCompare(right.id, 'en', { numeric: true });
}

/** 短规则去首尾空白后的文本；非字符串按空串（只读，不改原对象）。 */
function shortRuleTextOf(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 受众取值校验：非空数组、每项只能是三枚举之一；合法返回去重保序的副本，否则 null。 */
function validAudiencesOf(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string' || !REQUIREMENT_AUDIENCE_NAMES.includes(item)) return null;
    if (!result.includes(item)) result.push(item);
  }
  return result.length > 0 ? result : null;
}

/**
 * P211：迁移门控读数（纯函数、只读、不抛）。只看 `状态=生效` 的要求：
 * 全部具备合法 `短规则`（去首尾空白后 1–上限码点，并尽量短）与合法 `受众` 才 migrated=true（走新路径）；
 * 任一缺失或非法则 migrated=false（整体回退旧总控路径）；停用 / 已被取代条目不参与。
 * @param requirements 要求.json 的原始数组
 * @returns {{ mode:'new'|'legacy', migrated:boolean, activeCount:number, migratedCount:number,
 *   gapCount:number, gaps:{ id:string, reasons:string[] }[] }}
 */
export function requirementsGateOf(requirements) {
  const active = [];
  for (const item of Array.isArray(requirements) ? requirements : []) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item['状态'] !== '生效') continue;
    active.push(item);
  }
  const gaps = [];
  let migratedCount = 0;
  for (const item of active) {
    const reasons = [];
    const rawShort = item['短规则'];
    const shortText = shortRuleTextOf(rawShort);
    const shortChars = Array.from(shortText).length;
    if (typeof rawShort !== 'string') {
      reasons.push('缺少短规则或不是字符串');
    } else if (shortChars === 0) {
      reasons.push('短规则空白');
    } else if (shortChars > REQUIREMENT_SHORT_RULE_LIMIT) {
      reasons.push(`短规则 ${shortChars} 字超过 ${REQUIREMENT_SHORT_RULE_LIMIT}`);
    }
    const audiences = validAudiencesOf(item['受众']);
    if (audiences === null) {
      const raw = item['受众'];
      reasons.push(!Array.isArray(raw)
        ? '缺少受众或不是数组'
        : raw.length === 0 ? '受众为空数组' : '受众含未知值');
    }
    if (reasons.length === 0) {
      migratedCount += 1;
    } else {
      gaps.push({ id: nonEmpty(item['id']) || '(无编号)', reasons });
    }
  }
  return {
    mode: gaps.length === 0 ? 'new' : 'legacy',
    migrated: gaps.length === 0,
    activeCount: active.length,
    migratedCount,
    gapCount: gaps.length,
    gaps,
  };
}

/** P211：会话预设 → 受众。worker* 为员工，discuss / cordis 为商讨窗；standard、未知、空一律 null。 */
export function audienceOfPreset(preset) {
  const value = typeof preset === 'string' ? preset.trim() : '';
  if (value === '') return null;
  if (/^worker/i.test(value)) return '员工';
  if (DISCUSS_PRESET_NAMES.includes(value)) return '商讨窗';
  return null;
}

/**
 * P211：窗口受众映射（旧/新对照读数）。
 * 总控以账本 `总控.sessionId`（roleOf 给的 orchestrator）优先，再看会话头预设；
 * 其余窗口只认 会话头 agentPreset（worker* → 员工，discuss/cordis → 商讨窗），认不出为 null。
 */
export function requirementsAudienceOfWindow(role, preset) {
  if (role === 'orchestrator') return '总控';
  return audienceOfPreset(preset);
}

/** P297：稳定序列化（键排序），用于同 id 内容是否等价的比较。 */
function stableCanonical(value) {
  if (Array.isArray(value)) return `[${value.map(stableCanonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${stableCanonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * P297：要求统一只读评估（纯函数；与 记账.py evaluate_requirements 同口径）。
 *
 * 输入 { requirements, fileStatus?, audience?, context? }：
 * - fileStatus 缺省：requirements 缺失/null=missing、非数组=broken、数组=ok；
 * - 仅 状态==='生效' 的条目参与；逐条独立判定，不再整体回退；
 * - active[] 每条给出 status='inject'|'gap'、reasons、critical、guardedActions、受众/范围上下文等；
 * - gaps[] 报生效缺口（含 scope-unconfirmed），criticalGaps[] 只收关键授权条目的阻断性缺口；
 * - rendered 给三受众可注入行数/字符数与要求列表预算（limit=1500、overBy）；
 * - 文件 missing/空数组=可读空表；broken/unreadable 返回文件级状态且不产出条目。
 * 本单只提供读数，不改 requirementsSectionText/requirementsSectionFor 的现有渲染输出。
 */
export function evaluateRequirements(input = {}) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const requirements = source.requirements;
  let fileStatus = typeof source.fileStatus === 'string' ? source.fileStatus : null;
  if (fileStatus === null) {
    if (requirements === undefined || requirements === null) fileStatus = 'missing';
    else if (!Array.isArray(requirements)) fileStatus = 'broken';
    else fileStatus = 'ok';
  }
  if (!['ok', 'missing', 'unreadable', 'broken'].includes(fileStatus)) fileStatus = 'broken';
  const audience = typeof source.audience === 'string' && REQUIREMENT_AUDIENCE_NAMES.includes(source.audience)
    ? source.audience
    : null;
  const result = {
    fileStatus,
    active: [],
    gaps: [],
    criticalGaps: [],
    rendered: {
      audiences: Object.fromEntries(REQUIREMENT_AUDIENCE_NAMES.map(name => [name, { lines: 0, chars: 0 }])),
      sectionText: null,
    },
    budget: {
      requirements: { chars: 0, count: 0, limit: REQUIREMENTS_SECTION_BUDGET, overBy: 0 },
      goals: { chars: 0, count: 0, limit: GOALS_SECTION_BUDGET, overBy: 0 },
      plans: { chars: 0, count: 0, limit: PLANS_SECTION_BUDGET, overBy: 0 },
      debts: { chars: 0, count: 0 },
      sectionChars: 0,
      promptChars: null,
    },
    legacySemantics: { missingScopeAsGlobal: true },
  };
  if (fileStatus !== 'ok') return result;
  const rawItems = Array.isArray(requirements) ? requirements : [];
  const groups = new Map();
  const groupOrder = [];
  for (const item of rawItems) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item['状态'] !== '生效') continue;
    const rid = nonEmpty(item['id']);
    const key = rid === '' ? '(无编号)' : rid;
    if (!groups.has(key)) {
      groups.set(key, []);
      groupOrder.push(key);
    }
    groups.get(key).push(item);
  }
  const context = source.context !== null && typeof source.context === 'object' && !Array.isArray(source.context)
    ? source.context : {};
  const contextSet = (value) => {
    if (!Array.isArray(value)) return null;
    const set = new Set();
    for (const entry of value) {
      const text = nonEmpty(entry);
      if (text !== '') set.add(text);
    }
    return set;
  };
  const goalContext = contextSet(context.goalIds);
  const stageContext = contextSet(context.stageIds);
  const idListOrNull = (value) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) return null;
    const out = [];
    for (const entry of value) {
      const text = nonEmpty(entry);
      if (text === '') return null;
      if (!out.includes(text)) out.push(text);
    }
    return out;
  };
  const blockingSet = new Set(REQUIREMENT_GUARD_BLOCKING_REASONS);
  const entries = [];
  for (const rid of groupOrder) {
    const group = groups.get(rid);
    const canon = new Set(group.map(item => stableCanonical(item)));
    const conflict = canon.size > 1;
    const item = group[0];
    const strength = nonEmpty(item['强度']);
    const critical = group.some(one => one['关键授权'] === true);
    const guardedActions = [];
    for (const one of group) {
      if (Array.isArray(one['守卫动作'])) {
        for (const raw of one['守卫动作']) {
          const action = nonEmpty(raw);
          if (REQUIREMENT_GUARD_ACTIONS.includes(action) && !guardedActions.includes(action)) guardedActions.push(action);
        }
      }
    }
    const reasons = [];
    // 短规则
    const shortRaw = item['短规则'];
    let shortText = '';
    if (typeof shortRaw !== 'string') {
      reasons.push('missing-short');
    } else {
      shortText = shortRaw.trim();
      const count = charCount(shortText);
      if (count === 0) reasons.push('short-empty');
      else if (count > REQUIREMENT_SHORT_RULE_LIMIT) reasons.push('short-over-40');
    }
    // 受众
    const audRaw = item['受众'];
    const knownAudiences = [];
    let audiences = null;
    if (audRaw === undefined || audRaw === null || (Array.isArray(audRaw) && audRaw.length === 0)) {
      reasons.push('audience-missing');
    } else if (!Array.isArray(audRaw)) {
      reasons.push('audience-invalid');
    } else {
      let valid = true;
      for (const entry of audRaw) {
        const text = nonEmpty(entry);
        if (text !== '' && REQUIREMENT_AUDIENCE_NAMES.includes(text)) {
          if (!knownAudiences.includes(text)) knownAudiences.push(text);
        } else {
          valid = false;
        }
      }
      if (valid && knownAudiences.length > 0) audiences = knownAudiences;
      else reasons.push('audience-invalid');
    }
    // 适用范围
    const scopeText = nonEmpty(item['适用类型']);
    let scopeSource = 'declared';
    let scopeType = scopeText;
    let scopeInvalid = false;
    if (scopeText === '') {
      scopeType = '全局';
      scopeSource = 'legacy-global';
      reasons.push('legacy-global');
    } else if (!['全局', '目标', '任务'].includes(scopeText)) {
      scopeSource = 'invalid';
      scopeInvalid = true;
    }
    const targetLinks = idListOrNull(item['关联目标']);
    const taskLinks = idListOrNull(item['关联环节']);
    if (targetLinks === null || taskLinks === null) {
      scopeInvalid = true;
    } else if (scopeType === '全局') {
      if (targetLinks.length > 0 || taskLinks.length > 0) scopeInvalid = true;
    } else if (scopeType === '目标') {
      if (taskLinks.length > 0 || targetLinks.length === 0) scopeInvalid = true;
    } else if (scopeType === '任务') {
      if (targetLinks.length > 0 || taskLinks.length === 0) scopeInvalid = true;
    }
    if (scopeInvalid) {
      scopeSource = 'invalid';
      reasons.push('scope-invalid');
    }
    let inScope = true;
    if (!conflict && !scopeInvalid) {
      if (scopeType === '目标') {
        if (goalContext === null) reasons.push('scope-unconfirmed');
        else if (!(targetLinks ?? []).some(id => goalContext.has(id))) {
          inScope = false;
          reasons.push('scope-excluded');
        }
      } else if (scopeType === '任务') {
        if (stageContext === null) reasons.push('scope-unconfirmed');
        else if (!(taskLinks ?? []).some(id => stageContext.has(id))) {
          inScope = false;
          reasons.push('scope-excluded');
        }
      }
    }
    let finalReasons = reasons;
    if (conflict) {
      finalReasons = ['duplicate-conflict'];
      inScope = false;
    }
    const blocking = finalReasons.filter(reason => blockingSet.has(reason));
    const status = blocking.length > 0 ? 'gap' : 'inject';
    let visibleTo = [];
    if (status === 'inject' && inScope && audiences !== null) visibleTo = [...audiences];
    entries.push({
      id: rid === '' ? '(无编号)' : rid,
      strength,
      status,
      reasons: finalReasons,
      critical,
      guardedActions,
      audienceSource: audiences !== null ? 'declared' : (finalReasons.includes('audience-invalid') ? 'invalid' : 'missing'),
      audiences: audiences ?? [],
      knownAudiences,
      scope: { type: scopeType, source: scopeSource },
      linkage: { goals: targetLinks ?? [], tasks: taskLinks ?? [] },
      shortRule: shortText,
      inScope: conflict ? false : inScope,
      visibleTo,
    });
  }
  entries.sort(compareRequirements);
  result.active = entries;
  const gapReasonSet = new Set([...REQUIREMENT_GUARD_BLOCKING_REASONS, 'scope-unconfirmed']);
  for (const entry of entries) {
    const gapReasons = entry.reasons.filter(reason => gapReasonSet.has(reason));
    if (gapReasons.length === 0) continue;
    const gap = {
      id: entry.id,
      reasons: gapReasons,
      knownAudiences: entry.knownAudiences,
      critical: entry.critical,
      guardedActions: entry.guardedActions,
    };
    result.gaps.push(gap);
    if (entry.critical && gapReasons.some(reason => blockingSet.has(reason))) {
      result.criticalGaps.push({
        id: entry.id,
        guardedActions: entry.guardedActions,
        reasons: gapReasons,
      });
    }
  }
  const lineOf = entry => `- [${entry.strength}] ${entry.id}｜${entry.shortRule}`;
  for (const name of REQUIREMENT_AUDIENCE_NAMES) {
    const lines = entries
      .filter(entry => entry.status === 'inject' && entry.inScope && entry.visibleTo.includes(name))
      .map(lineOf);
    result.rendered.audiences[name] = {
      lines: lines.length,
      chars: charCount(lines.join('\n')),
    };
  }
  let chosen;
  if (audience !== null) {
    chosen = entries.filter(entry => entry.status === 'inject' && entry.inScope && entry.visibleTo.includes(audience));
  } else {
    const seen = new Set();
    chosen = [];
    for (const entry of entries) {
      if (entry.status !== 'inject' || !entry.inScope || entry.visibleTo.length === 0 || seen.has(entry.id)) continue;
      seen.add(entry.id);
      chosen.push(entry);
    }
  }
  const body = chosen.map(lineOf).join('\n');
  const chars = charCount(body);
  result.budget.requirements = {
    chars,
    count: chosen.length,
    limit: REQUIREMENTS_SECTION_BUDGET,
    overBy: Math.max(0, chars - REQUIREMENTS_SECTION_BUDGET),
  };
  // P298：可算项预算（目标块 / 计划段 / 待清理行 / 整段正文），由调用方按需传对应输入；
  // 不传时保持旧读数（仅要求列表字数），不改变既有字段形状。
  const goalInput = Array.isArray(source.goals) ? source.goals : [];
  const activeGoalRows = goalInput.filter(goal => goal !== null && typeof goal === 'object' && goal.status === 'active');
  const goalsBlock = activeGoalRows.length > 0 ? goalsSectionText(goalInput, source.ledger) : '';
  const planInput = Array.isArray(source.plans) ? source.plans : [];
  const plansBlock = plansSectionText(planInput);
  const debtInput = Array.isArray(source.debts) ? source.debts : [];
  const debtProjection = debtProjectionOf(debtInput, source.goals, {
    authorization: source.authorization,
    preconditions: source.preconditions,
  });
  const debtsBlock = debtsLineOfProjection(debtProjection);
  const openDebtCount = debtProjection.counts.open;
  result.budget.goals = {
    chars: charCount(goalsBlock),
    count: activeGoalRows.length,
    limit: GOALS_SECTION_BUDGET,
    overBy: Math.max(0, charCount(goalsBlock) - GOALS_SECTION_BUDGET),
  };
  result.budget.plans = {
    chars: charCount(plansBlock),
    count: planLinesOf(planInput).length,
    limit: PLANS_SECTION_BUDGET,
    overBy: Math.max(0, charCount(plansBlock) - PLANS_SECTION_BUDGET),
  };
  result.budget.debts = { chars: charCount(debtsBlock), count: openDebtCount };
  const bodyPartsForBudget = [];
  if (audience === '总控' && goalsBlock !== '') bodyPartsForBudget.push(goalsBlock);
  if (chosen.length > 0) bodyPartsForBudget.push(body);
  if (audience === '总控') {
    const extrasForBudget = [plansBlock, debtsBlock].filter(part => part !== '');
    if (extrasForBudget.length > 0) bodyPartsForBudget.push(extrasForBudget.join('\n'));
  }
  result.budget.sectionChars = charCount(bodyPartsForBudget.join('\n'));
  return result;
}

/**
 * P297：关键授权守卫（与 记账.py requirement_guard_violation 同口径）。
 * - 要求文件 missing/空数组=可读空表放行；broken/unreadable 失败关闭（requirement_guard_file）；
 * - 仅 关键授权===true 且 守卫动作 包含 action 的阻断性缺口才拒绝（requirement_guard_gap）；
 * - 每次现读要求文件；拒绝消息含编号、原因与修法。
 * @returns null 放行，或 { code, message }
 */
export function requirementGuardViolation(options = {}) {
  const action = nonEmpty(options.action);
  let fileStatus = typeof options.fileStatus === 'string' ? options.fileStatus : null;
  let requirements = options.requirements;
  let error = '';
  if (fileStatus === null) {
    let file = nonEmpty(options.requirementsFile);
    if (file === '') {
      const ledgerFile = nonEmpty(options.ledgerFile);
      file = ledgerFile === '' ? '' : path.join(path.dirname(ledgerFile), '要求.json');
    }
    const info = requirementsFileOf(file);
    fileStatus = info.fileStatus;
    requirements = info.requirements;
    error = info.error ?? '';
  }
  if (fileStatus === 'broken' || fileStatus === 'unreadable') {
    const detail = error === '' ? '' : `：${error}`;
    return {
      code: 'requirement_guard_file',
      message: `requirement_guard_file：要求.json 读不出来或已损坏（文件状态=${fileStatus}${detail}），无法确认关键授权；`
        + `动作「${action}」失败关闭且零副作用。修法：先核对并修复 要求.json（可从 账本\\备份\\ 恢复要求旧版，`
        + '或用 记账.py restore-requirement --by 本项目总控 / save-requirement 逐条恢复），'
        + '再用 记账.py list-requirements 看文件状态与评估摘要；只读查看放行。',
    };
  }
  const evaluated = evaluateRequirements({ requirements, fileStatus });
  const hits = evaluated.criticalGaps.filter(gap => (gap.guardedActions ?? []).includes(action));
  if (hits.length === 0) return null;
  const parts = [];
  const repairs = [];
  for (const gap of hits) {
    const why = gap.reasons.map(reason => `${GUARD_REASON_LABELS[reason] ?? reason}（${reason}）`).join('、');
    parts.push(`${gap.id}：${why}`);
    repairs.push(`记账.py save-requirement --id ${gap.id} --短规则 <1-${REQUIREMENT_SHORT_RULE_LIMIT}字> --受众 <总控|员工|商讨窗>`);
  }
  return {
    code: 'requirement_guard_gap',
    message: `requirement_guard_gap：以下关键授权要求存在缺口，动作「${action}」被拒绝且零副作用：${parts.join('；')}。`
      + `修法：${repairs.join('；')}（或由总控核对 关键授权 / 守卫动作 并补齐相应字段），补好后重试；`
      + '只读诊断用 记账.py list-requirements。',
  };
}

/**
 * 从原始要求里取出可列的生效条目。只读不写、不改正文。
 * 缺 id / 强度 / 要求（或类型不对）的坏条目跳过，不影响其余要求。
 */
function activeEntries(requirements) {
  const entries = [];
  for (const item of Array.isArray(requirements) ? requirements : []) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item['状态'] !== '生效') continue;
    const id = nonEmpty(item['id']);
    const strength = nonEmpty(item['强度']);
    const body = item['要求'];
    if (id === '' || strength === '' || typeof body !== 'string' || body === '') continue;
    entries.push({ raw: item, id, strength, body });
  }
  return entries.sort(compareRequirements);
}

/** 单条要求的核心块文本：正文原样，非空可选字段跟在后面；空字段不写。 */
function entryText(entry) {
  const parts = [`- [${entry.strength}] ${entry.id}｜要求：${entry.body}`];
  for (const field of OPTIONAL_FIELDS) {
    const value = entry.raw[field];
    if (typeof value === 'string' && value.trim() !== '') parts.push(`${field}：${value}`);
  }
  return parts.join('｜');
}

/** 截断后的段尾提示（N 为没有列入核心块的生效要求条数）。 */
function omittedNotice(count) {
  return `还有${count}条未列入，看全量`;
}

/** P211 新路径的生效条目：只读 短规则 与 受众，不读 要求 全文与展示字段。 */
function migratedEntries(requirements) {
  const entries = [];
  for (const item of Array.isArray(requirements) ? requirements : []) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item['状态'] !== '生效') continue;
    const id = nonEmpty(item['id']);
    const strength = nonEmpty(item['强度']);
    const shortRule = shortRuleTextOf(item['短规则']);
    const audiences = validAudiencesOf(item['受众']);
    if (audiences === null) continue;
    entries.push({ id, strength, shortRule, audiences });
  }
  return entries.sort(compareRequirements);
}

/** P211 新路径单行：只有编号、强度和短规则。 */
function migratedEntryText(entry) {
  return `- [${entry.strength}] ${entry.id}｜${entry.shortRule}`;
}

/** P211/P228 新路径：按受众过滤、不截断、不设上限；总控才带目标块与计划/待清理，无匹配返回空串。 */
function migratedRequirementsSectionText(source, audience) {
  const entries = migratedEntries(source.requirements).filter(entry => entry.audiences.includes(audience));
  const goalsText = audience === '总控' ? goalsSectionText(source.goals, source.ledger) : '';
  const extrasText = totalExtrasText(source, audience);
  if (entries.length === 0 && goalsText === '' && extrasText === '') return '';
  const bodyParts = [];
  if (goalsText !== '') bodyParts.push(goalsText);
  if (entries.length > 0) bodyParts.push(entries.map(migratedEntryText).join('\n'));
  if (extrasText !== '') bodyParts.push(extrasText);
  return [REQUIREMENTS_SECTION_TITLE, bodyParts.join('\n'), REQUIREMENTS_SECTION_REMINDER].join('\n');
}

/**
 * P160/P186/P195 旧路径（实现原样保留，门控未通过时回退与新旧对照都用它）：
 * 不是总控 → 空串。排序后按顺序尽量装；整份装不下时从尾部截，
 * 并把「还有N条未列入，看全量」留在预算内，附在清单末尾、提醒句之前。
 * @param input { role, audience?, requirements, goals?, ledger?, plans?, debts? }
 * @returns 标题 + 清单 + 提醒句，或空串
 */
export function legacyRequirementsSectionText(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
  if (source.role !== 'orchestrator') return '';
  const entries = activeEntries(source.requirements);
  const goalsText = goalsSectionText(source.goals, source.ledger);
  const explicitAudience = typeof source.audience === 'string' && REQUIREMENT_AUDIENCE_NAMES.includes(source.audience)
    ? source.audience
    : null;
  const extrasText = totalExtrasText(source, explicitAudience ?? '总控');
  if (entries.length === 0 && goalsText === '' && extrasText === '') return '';

  const lines = entries.map(entryText);
  const fullBody = lines.join('\n');
  let body = fullBody;
  if (charCount(fullBody) > REQUIREMENTS_SECTION_BUDGET) {
    const total = entries.length;
    let keptCount = 0;
    let used = 0;
    for (let index = 0; index < total; index += 1) {
      const length = charCount(lines[index]);
      const nextUsed = used + (keptCount === 0 ? length : 1 + length);
      const remaining = total - index - 1;
      if (remaining === 0) {
        // 全部装下就不需要未列入提示；这里仍守预算上限。
        if (nextUsed <= REQUIREMENTS_SECTION_BUDGET) {
          keptCount = index + 1;
          used = nextUsed;
        }
        break;
      }
      const nextBodyLength = nextUsed + 1 + charCount(omittedNotice(remaining));
      if (nextBodyLength > REQUIREMENTS_SECTION_BUDGET) break;
      keptCount = index + 1;
      used = nextUsed;
    }
    const remaining = total - keptCount;
    const notice = omittedNotice(remaining);
    body = keptCount === 0 ? notice : `${lines.slice(0, keptCount).join('\n')}\n${notice}`;
  }
  const bodyParts = [];
  if (goalsText !== '') bodyParts.push(goalsText);
  if (entries.length > 0) bodyParts.push(body);
  if (extrasText !== '') bodyParts.push(extrasText);
  return [REQUIREMENTS_SECTION_TITLE, bodyParts.join('\n'), REQUIREMENTS_SECTION_REMINDER].join('\n');
}

/** P298：短规则缺口向已知受众输出的固定提示原因（不拼旧正文、不泄露原文）。 */
const REQUIREMENT_GAP_PROMPT_LABELS = Object.freeze({
  'missing-short': '短规则缺失',
  'short-empty': '短规则空白',
  'short-over-40': `短规则超过 ${REQUIREMENT_SHORT_RULE_LIMIT} 字`,
  'duplicate-conflict': '同编号内容冲突',
});

/**
 * P298：单个受众应看到的清单行（纯函数）。
 * - 受众无效/缺失（audiences 为空）→ 不出任何行（不扩散）；
 * - 范围可靠排除（scope-excluded）→ 不出行；
 * - 短规则缺口 / 同 id 内容冲突 → 固定缺口提示（含编号/原因/请总控补全），不泄露原文；
 * - 其余（含 scope-invalid 保守保留、scope-unconfirmed 保守保留、legacy-global）→ `- [强度] R#｜短规则`。
 */
function requirementLinesFor(entries, audience) {
  const lines = [];
  for (const entry of entries) {
    if (!Array.isArray(entry.audiences) || !entry.audiences.includes(audience)) continue;
    if (entry.reasons.includes('scope-excluded')) continue;
    const promptReasons = entry.reasons.filter(reason => Object.hasOwn(REQUIREMENT_GAP_PROMPT_LABELS, reason));
    if (promptReasons.length > 0) {
      const labels = promptReasons.map(reason => REQUIREMENT_GAP_PROMPT_LABELS[reason]).join('、');
      lines.push(`- ${entry.id}｜要求缺口：${labels}（请总控补全）`);
      continue;
    }
    if (entry.inScope !== true) continue;
    lines.push(`- [${entry.strength}] ${entry.id}｜${entry.shortRule}`);
  }
  return lines;
}

/**
 * P298：总控诊断区（只给总控段尾；正常合法数据无缺口、无文件错误时返回空串，不改变既有输出）。
 * 只列阻断性缺口（缺短规则/受众非法/范围非法/冲突）与文件级错误；scope-unconfirmed 不是异常不列。
 */
function requirementDiagnosticsText(evaluated) {
  const parts = [];
  if (evaluated.fileStatus === 'broken' || evaluated.fileStatus === 'unreadable') {
    parts.push(`〔要求诊断〕要求文件读不到或已损坏（fileStatus=${evaluated.fileStatus}）：不注入任何要求正文；`
      + '请总控核对修复 要求.json（可看全景或 记账.py list-requirements）');
  }
  const gapParts = [];
  for (const gap of evaluated.gaps) {
    const blocking = (gap.reasons ?? []).filter(reason => REQUIREMENT_GUARD_BLOCKING_REASONS.includes(reason));
    if (blocking.length === 0) continue;
    const labels = blocking.map(reason => `${GUARD_REASON_LABELS[reason] ?? reason}（${reason}）`).join('、');
    gapParts.push(`${gap.id}${gap.critical === true ? '（关键授权）' : ''}：${labels}`);
  }
  if (gapParts.length > 0) {
    parts.push(`〔要求诊断〕生效要求缺口：${gapParts.join('；')}（只报编号与原因，不向非受众泄露原文）`);
  }
  return parts.join('\n');
}

/** P298：预算监测行（只在总控要求列表超过 1500 码点时追加；只报告不截断）。 */
function requirementBudgetReportLine(chars, count) {
  return `〔预算监测〕要求列表 ${chars}/${REQUIREMENTS_SECTION_BUDGET} 字，`
    + `超出 ${chars - REQUIREMENTS_SECTION_BUDGET} 字（来源：要求.json，适用 ${count} 条）`;
}

/**
 * 一扇窗这一刻该显示的核心块（纯函数，单测直接调）。
 * P298：改走 `evaluateRequirements` 逐条结果——逐条降级、范围过滤、预算只报告不截断、坏文件显式诊断；
 * 不再有项目级 legacy 整体回退（`legacyRequirementsSectionText` 只作兼容/弃用导出）。
 * 受众缺省按 role 推导（orchestrator → 总控、employee → 员工）；认不出受众返回空串。
 * `context` 缺省=上下文未知（只做受众与全局过滤，目标/任务条保守保留并标 scope-unconfirmed）。
 * @param input { role, audience?, requirements, fileStatus?, context?, goals?, ledger?, plans?, debts? }
 * @returns 标题 + 清单（总控含目标块）+ 提醒句，或空串
 */
export function requirementsSectionText(input) {
  const source = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const explicit = typeof source.audience === 'string' && REQUIREMENT_AUDIENCE_NAMES.includes(source.audience)
    ? source.audience
    : null;
  const audience = explicit ?? (source.role === 'orchestrator' ? '总控' : source.role === 'employee' ? '员工' : null);
  if (audience === null) return '';
  const fileGap = source.requirementFileGap !== null && typeof source.requirementFileGap === 'object'
    && !Array.isArray(source.requirementFileGap)
    ? source.requirementFileGap
    : null;
  const evaluated = evaluateRequirements({
    requirements: fileGap !== null ? [] : source.requirements,
    fileStatus: fileGap !== null ? 'ok' : source.fileStatus,
    audience,
    context: source.context,
    goals: source.goals,
    ledger: source.ledger,
    plans: source.plans,
    debts: source.debts,
    authorization: source.authorization,
    preconditions: source.preconditions,
  });
  const lines = requirementLinesFor(evaluated.active, audience);
  const goalsText = audience === '总控' ? goalsSectionText(source.goals, source.ledger) : '';
  const extrasText = totalExtrasText(source, audience);
  const diagnostics = audience === '总控' ? requirementDiagnosticsText(evaluated) : '';
  let gapText = '';
  if (fileGap !== null) {
    const label = fileGap.status === 'missing' ? '缺失' : '损坏';
    if (audience === '总控') {
      const where = nonEmpty(fileGap.path) === '' ? '' : `（${nonEmpty(fileGap.path)}）`;
      gapText = `- 要求缺口：要求.json ${label}${where}；本轮不注入要求正文，请总控核对修复后重试。`;
    } else {
      gapText = `- 要求缺口：要求.json ${label}；本轮不注入要求正文。`;
    }
  }
  const bodyParts = [];
  if (goalsText !== '') bodyParts.push(goalsText);
  if (gapText !== '') bodyParts.push(gapText);
  if (lines.length > 0) bodyParts.push(lines.join('\n'));
  if (extrasText !== '') bodyParts.push(extrasText);
  if (diagnostics !== '') bodyParts.push(diagnostics);
  if (audience === '总控' && lines.length > 0) {
    const listText = lines.join('\n');
    const listChars = charCount(listText);
    if (listChars > REQUIREMENTS_SECTION_BUDGET) bodyParts.push(requirementBudgetReportLine(listChars, lines.length));
  }
  const base = bodyParts.length === 0
    ? ''
    : [REQUIREMENTS_SECTION_TITLE, bodyParts.join('\n'), REQUIREMENTS_SECTION_REMINDER].join('\n');
  const quickref = typeof source.quickrefRole === 'string' ? toolQuickrefOf(source.quickrefRole) : '';
  if (quickref === '') return base;
  return base === '' ? quickref : `${base}\n${quickref}`;
}

/** P305：取本装配共享的只读上下文；也接受直接注入的 PromptContext（测试/复用）。 */
function contextOf(context, sessionId, cwd, headerPreset) {
  if (context !== null && typeof context === 'object' && context.__promptContext === PROMPT_CONTEXT_FLAG) {
    return context;
  }
  return promptContextForWindow({
    sessionId,
    cwd,
    headerPreset,
    registryFile: context?.registryFile,
    settingsFile: context?.settingsPaths?.file,
    settingsLogFile: context?.settingsPaths?.log,
    settingsReader: readSettings,
  });
}

/** P305：身份无法确认（登记表/账本缺失或损坏）时的简短中性缺口说明（不含任何规则原文）。 */
export function identityGapNoticeText(gap) {
  const file = nonEmpty(gap?.file);
  const name = file === '' ? (gap?.kind === 'registry' ? '登记表' : '账本') : path.basename(file);
  const label = gap?.status === 'missing' ? '缺失' : '损坏';
  return `〔提示数据缺口〕${name} ${label}，本轮无法确认窗口身份，不输出角色规则、设置与要求内容；请核对文件后重试。`;
}

/** P305：非总控受众不加载目标树；只按账本 环节[].员工窗口 推出 stageIds，目标条按上下文未知保守保留。 */
function requirementStageContextOf(ledger, sessionId) {
  const sid = nonEmpty(sessionId);
  if (sid === '') return null;
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const stageIds = [];
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    if (nonEmpty(stage['员工窗口']) !== sid) continue;
    const id = nonEmpty(stage.id);
    if (id !== '' && !stageIds.includes(id)) stageIds.push(id);
  }
  return stageIds.length === 0 ? null : { stageIds };
}

/**
 * 按一扇窗的会话 id、cwd 与会话头预设现算这一段（每轮装配时调）。
 * P305：身份与文件读取全部来自共享 PromptContext；员工/商讨窗只加载 要求.json（不加载目标/计划/挂账/设置）；
 * 总控才加载目标树、计划、挂账。登记表/账本缺失或损坏时只给简短中性缺口说明。
 * @param context { registryFile } 或 PromptContext
 * @param sessionId 本会话 id
 * @param cwd 本会话工作目录
 * @param agentPreset 会话头 agentPreset（可缺；缺省按非总控认不出受众）
 * @returns 段文本，或空串
 */
export function requirementsSectionFor(context, sessionId, cwd, agentPreset) {
  try {
    const session = nonEmpty(sessionId);
    if (session === '') return '';
    const ctx = contextOf(context, session, cwd, nonEmpty(agentPreset));
    const gap = ctx.identityGap();
    if (gap !== null) return identityGapNoticeText(gap);
    const identity = ctx.identity();
    const role = identity.role;
    const audience = identity.audience;
    if (audience === null || audience === undefined) return '';
    const project = identity.project;
    if (project === null || project === undefined) return '';
    const ledgerValue = identity.ledger !== null && typeof identity.ledger === 'object'
      && !Array.isArray(identity.ledger)
      ? identity.ledger
      : null;
    const goalsSnap = audience === '总控' ? ctx.goals() : null;
    const goals = goalsSnap !== null && goalsSnap.status === 'ok' && Array.isArray(goalsSnap.value)
      ? goalsSnap.value
      : [];
    const requirementsSnap = ctx.requirements();
    const quickrefRole = quickrefRoleOfWindow({
      audience,
      mode: identity.mode,
      preset: nonEmpty(agentPreset),
    });
    const input = {
      role,
      audience,
      requirements: requirementsSnap.status === 'ok' && Array.isArray(requirementsSnap.value)
        ? requirementsSnap.value
        : [],
      fileStatus: 'ok',
      ledger: ledgerValue,
      ...(quickrefRole === '' ? {} : { quickrefRole }),
    };
    if (requirementsSnap.status !== 'ok') {
      input.requirementFileGap = {
        status: requirementsSnap.status === 'missing' ? 'missing' : 'broken',
        path: requirementsSnap.path,
      };
    }
    if (audience === '总控') input.goals = goals;
    // P298/P305：总控用账本环节+目标树反查完整范围上下文；非总控不加载目标树，只按账本推出 stageIds
    // （目标/任务条按上下文未知保守保留），无可靠映射不传 context。
    const scopeContext = audience === '总控'
      ? requirementScopeContextOf(ledgerValue, goals, session)
      : requirementStageContextOf(ledgerValue, session);
    if (scopeContext !== null) input.context = scopeContext;
    if (audience === '总控') {
      const plansSnap = ctx.plans();
      const debtsSnap = ctx.debts();
      input.plans = plansSnap.status === 'ok' && Array.isArray(plansSnap.value) ? plansSnap.value : [];
      input.debts = debtsSnap.status === 'ok' && Array.isArray(debtsSnap.value) ? debtsSnap.value : [];
    }
    return requirementsSectionText(input);
  } catch {
    return '';
  }
}

/**
 * 给一扇窗注册这一段：在 agent 自己的作用域里挂 systemPrompt.section。
 * 拿不到 systemPrompt 服务（ctx.inject 的回调永不执行）或宿主没有 ctx.inject 时不注册、不抛。
 * @param agent 宿主 agent（session.id / session.header.cwd / session.header.agentPreset / ctx）
 * @param context { registryFile }
 * @param pluginCtx 插件上下文（用于回退查 sessions 服务）
 */
function registerForAgent(agent, context, pluginCtx) {
  if (agent === null || typeof agent !== 'object') return;
  const sessionId = nonEmpty(agent.session?.id);
  if (sessionId === '') return;
  const cwd = nonEmpty(agent.session?.header?.cwd);
  const agentCtx = agent.ctx;
  if (agentCtx === null || typeof agentCtx !== 'object' || typeof agentCtx.inject !== 'function') return;
  try {
    agentCtx.inject(['systemPrompt'], (promptCtx) => {
      if (promptCtx === null || typeof promptCtx !== 'object' || promptCtx.systemPrompt === null
        || typeof promptCtx.systemPrompt !== 'object' || typeof promptCtx.systemPrompt.section !== 'function'
        || typeof promptCtx.effect !== 'function') return;
      try {
        promptCtx.effect(function* commandDeckRequirementsSection() {
          yield promptCtx.systemPrompt.section({
            name: REQUIREMENTS_SECTION_NAME,
            order: REQUIREMENTS_SECTION_ORDER,
            // 文案里没有 {{…}}；这个键给认它的新版本宿主，本机这版忽略未知键。
            interpolate: false,
            text: () => requirementsSectionFor(context, sessionId, cwd, windowPresetOf(agent, pluginCtx, sessionId)),
          });
        }, 'dsh-input-switch: 要求与口径系统提示段');
      } catch {
        // 注册失败只影响这一段：宿主其余提示段与插件功能照常
      }
    });
  } catch {
    // inject 抛错（服务不可用、作用域已销毁）同样只跳过这一段
  }
}

/**
 * 插件装载处调一次：监听 agent/created，对每扇窗按上面的口径注册这一段。
 * 作用域随 agent 销毁，注册不用手工撤销；返回的 disposer 只用于插件卸载时摘掉监听。
 * @param ctx 插件上下文（要有 on）
 * @param context { registryFile }
 * @returns () => void
 */
export function registerRequirementsSection(ctx, context) {
  try {
    if (ctx === null || typeof ctx !== 'object' || typeof ctx.on !== 'function') return () => {};
    const dispose = ctx.on('agent/created', (payload) => {
      try {
        registerForAgent(payload?.agent, context ?? {}, ctx);
      } catch {
        // 单扇窗注册失败不拖累其它窗
      }
    });
    return typeof dispose === 'function' ? dispose : () => {};
  } catch {
    return () => {};
  }
}
