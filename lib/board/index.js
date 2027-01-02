/**
 * @local/dsh-board — Host 半侧（桌面端看板入口的数据与页面）。
 *
 * 路由只读为主：GET /api/p2-board 返回页面或 format=json 模型；另有两个写 op：
 * - POST /api/p2-board?op=requirement-set（停用/生效要求，只调账本目录 记账.py set-requirement，手机上 --状态 由宿主拼，不直接改 JSON，P183）；
 * - POST /api/p2-board?view=panorama&op=requirement-save（正式全景页保存长期要求，只允许本项目总控，调同目录 记账.py save-requirement，
 *   成功后同一次请求回读磁盘返回完整 bundle，P183）。
 * 其余 POST 与 GET 之外的方法一律 405。现读 账本.json / 挂账.json / 决策.json 与 要求.json，按 看板-流程版 结构与配色拼 HTML；面板就用这份页面。
 *
 * 归属与权限：
 * - 默认显示「当前会话所在文件夹」对应的登记项目（P36 起不静默回落）；?view=all 才出全部项目总览（登记表顺序、默认折叠）。
 * - 拿不到会话上下文 / 目录没登记 / 没开指挥 / 账本不存在，各给一页空状态 + 下一步动作；顶部固定一行 `当前项目：<名>`。
 * - 参数只决定读哪本账、不改任何文件：sessionId / cwd / ledger（只认登记表里出现过的账本路径）/ view=all / format=json。
 * - P227：GET 读路用 judgeReadState，会话 cwd 命中已登记且账本可读的工程就能只读（总控、员工、普通窗、商讨窗、旧员工窗一致）；
 *   三种写 op（requirement-set/save/restore）另由 authorizePanoramaSave 逐请求重验本项目总控身份，非总控直调一律拒绝且零写盘；
 *   写入口只调账本目录里的 记账.py，不直接改任何 JSON。
 *
 * 页面与交互必须保证：
 * - 折叠：流程 / 环节明细 / 待处理 / 要求与口径四区块用 `<details data-board-fold="…" open>`，默认展开；
 *   状态存 localStorage（键 dsh-board:fold:<区块名>）。20 秒刷新只把新 body 搬进现有文档（client.js swapBoardContent），
 *   不重载整页，调 window.__dshBoard.applyFold() 把折叠状态落到新节点，折叠与滚动都不丢；总览页朴素 details 不带该属性，不受脚本影响。
 * - P135 筛选条：六个状态按钮 + 搜索框，就地过滤已渲染环节与明细行，选择存 localStorage（dsh-board:filter）；一个都没命中露「没有匹配的环节」（filterScript，由 applyFold 收尾补调 applyFilter）；
 *   进度条三段（绿 pass、黄 待验收、红 打回）并写「待验收 n · 打回 m」；明细行末有「打开会话」「复制会话 id」；
 *   JSON 回包多 dot / dotText（整本账状态点）与 sessions（会话 id → 环节状态与点色），侧栏状态点读这一份。
 * - P153「已收工」：账本状态仍 已发/进行中、但员工窗收工且收工时刻晚于最近动作的环节，读 `<DSH_HOME>\logs\收工事件.jsonl`，
 *   行与 sessions[] 带 idleSince / 待验收，点文案改「有环节待验收」、不再画转圈；账本一个字节不动，判不了维持原样、不编时间。
 * - P32 开工信号：同目录 `开工事件.jsonl` 记员工窗进入 running 的时刻；会话最后一次开工晚于最后一次收工时，
 *   该窗按在跑显示（压过旧收工），再次收工后恢复已收工/待验收；文件缺失、坏行与旧行为兼容。
 * - P139 排队条（data-queue-line）：一行 `在跑 3 / 排队 2（上限 6）`，数字来自 switch 插件 op=queue（P138，POST /api/p9-switch 同套 RPC 信封）；
 *   点开 [data-queue-list] 列排队位次/标题/已等时长；进场拉一次、每 10 秒一次，页面隐藏停表；
 *   读不到只写「排队信息读不到」，不弹错、不动其它部分；每次重画前重取节点，20 秒刷新后调 __dshBoard.applyQueue()。
 * - 读数不折成空集合：账本 / 挂账 / 决策 / 要求各带 {ok, reason}，读不到就写原因、不显示 0 条；三件套有一件读不到时页面顶部另有一行提示；账本没有环节是单独一态。
 * - P165「回看」：单项目详细页在顶部提示之后、筛选条之前多 [data-board-recap]，读同目录 进度检查点.jsonl
 *   （缺失/空=可读空表，坏行跳过并计数，读不了/全坏如实说读不到）；四部分：现在（当前主线 + 本轮最新检查点 + 相对时间）、
 *   该留意（只摆 30 分钟阈值上的三种事实）、最近动态（状态迁移与合法检查点，倒序最多 8 条）、
 *   自上次查看以来（页面脚本按账本键存基线；同页 20 秒刷新沿用打开时基线，由 __dshBoard.applyRecap() 重画）。
 *   模型派生 recap，format=json 顶层多同名键，旧顶层键一个不动。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  dshHome,
  employeeWindowIds,
  findOrchestratorProject,
  ledgerIdentityOf,
  matchProjectByRoot,
  nonEmpty,
  normalizePath,
  orchestratorIdOfLedger,
  readJsonFile,
  registryFileOf,
  requirementScopeContextOf,
} from '../common/project-context.js';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolveWindowIdentity } from '../common/window-identity.js';
import { invalidatePromptContext } from '../common/prompt-context.js';
import {
  evaluateRequirements,
  requirementsFileOf,
} from '../switch/requirements-section.js';
import {
  buildProjectBundle,
  buildUnavailableProject,
  renderPanoramaHtml,
  loadGoalTree,
  goalTreePathForLedger,
} from './panorama/index.js';
import {
  EVIDENCE_FIELDS,
  inspectEvidenceFile,
} from './panorama/bundle.js';
import { goalTreeFromState } from './panorama/contract.js';
import { readGitSummary } from '../git/summary.js';
import { cachedRawBytes, createRequestCache, ensureState } from '../common/project-state.js';
import { projectDebts } from '../common/debt-projection.js';
import { REQUIREMENT_SHORT_RULE_LIMIT } from '../common/要求短规则.js';

export const name = 'dsh-board';

/** 依赖 Host 的 connection 服务（Fetch 路由注册点）。 */
export const inject = ['connection'];

/** 路由路径（共享 /api 通道下的精确路径）。 */
const ROUTE_PATH = '/api/p2-board';

/** 指挥开关文件名：与账本同目录。 */
const SWITCH_NAME = '指挥开关.json';

/** 环节流水文件名：与账本同目录，一行一个事件（记账.py 追加写，P137）。 */
const EVENTS_NAME = '环节事件.jsonl';

/** 要求表文件名：与账本同目录（P159）；缺失当空表，不影响旧三件套。 */
const REQUIREMENTS_NAME = '要求.json';

/** P165：进度检查点文件名：与账本同目录，一行一条 JSON，只追加。缺失算可读空表。 */
const CHECKPOINTS_NAME = '进度检查点.jsonl';

/** P227：计划文件名：与账本同目录，只读。缺失、坏 JSON、非数组都按空计划。 */
const PLAN_NAME = '计划.json';
const PLAN_STATUSES = new Set(['待办', '已排单', '完成', '放弃']);
const PLAN_HISTORY_ACTIONS = new Set(['建立', '排单', '完成', '放弃']);

/** P165：「该留意」的阈值（30 分钟，按毫秒比）。 */
const RECAP_WATCH_MS = 30 * 60 * 1000;

/** P165：最近动态最多几条。 */
const RECAP_RECENT_LIMIT = 8;

/** P165：嵌进页面给「自上次查看以来」过滤的 feed 上限（最近这么多条关键事件）。 */
const RECAP_FEED_LIMIT = 50;

/** P165：最近动态 / feed 单条文字的上限（约 120 字）。 */
const RECAP_TEXT_LIMIT = 120;

/** 要求强度与可选展示字段：与 记账.py / 注入段同一口径（P160）。 */
const REQ_STRENGTHS = ['必须', '应当', '可以'];
const REQ_OPTIONAL_FIELDS = ['代价', '用在哪', '不适用', '范围', '到期'];
/** P210：要求的一等字段「短规则」「受众」；读侧只加数据、缺字段时安全回空/0。P13/F4：上限取自要求短规则契约（权威 记账.py），不在此写字面量。 */
const REQUIREMENT_SHORT_RULE_MAX = REQUIREMENT_SHORT_RULE_LIMIT;
const REQUIREMENT_AUDIENCES = ['总控', '员工', '商讨窗'];

/** P199：只读凭据文档每次最多返回 256 KiB 原始字节；更大的文件截断并如实标注。 */
const EVIDENCE_DOC_MAX_BYTES = 256 * 1024;

/** 复盘脚本文件名：与账本同目录（P137）。 */
const REVIEW_SCRIPT = '复盘生成.py';

/** 一个环节的时间线最多显示几条（P137）。 */
const TIMELINE_LIMIT = 20;

/** 跑复盘脚本的上限：一本几百环节的账够用了，卡住就报错，不挂住路由。 */
const REVIEW_TIMEOUT = 120000;

/** 跑 记账.py set-requirement 的上限：只改一条要求的字段，正常一两秒。 */
const REQUIREMENT_TIMEOUT = 30000;

/** 四种空状态（外加登记表读不到这一种错误）。 */
export const STATE = {
  unbound: '未绑定会话',
  unregistered: '项目未登记',
  switchOff: '未开启指挥',
  noLedger: '账本不存在',
};

/** 状态配色与中文口径，照看板-流程版。 */
const STATE_STYLE = {
  pass: ['#1f9d55', '已通过'],
  conditional: ['#d98324', '有条件通过'],
  进行中: ['#2563eb', '进行中'],
  待验收: ['#7c3aed', '待验收'],
  已发: ['#0891b2', '已发单'],
  未发: ['#6b7280', '未发'],
  作废: ['#9ca3af', '作废'],
  reject: ['#dc2626', '打回'],
};

/** 「作废」是终态：进明细、计数单列，不算在跑、不算待验收、不算失败。 */
const VOID_STATE = '作废';

/** P142：总览「正在运行的员工」只认这两种状态；待验收 / 打回都已经是等总控处理了。 */
const RUNNING_STATES = ['已发', '进行中'];

/**
 * P153：派活半侧在 turn/end 记下的收工事件（`<DSH_HOME>\logs\收工事件.jsonl`，一行一条 JSON）。
 * 看板只读它：状态还在「已发 / 进行中」、但该员工窗最后一次收工晚于最近动作，这一行就算「已收工」。
 */
const IDLE_EVENT_NAME = '收工事件.jsonl';

/** P32：派活半侧在员工窗进入 running 时记下的开工事件（与收工事件同目录，一行一条 JSON）。 */
const RUNNING_EVENT_NAME = '开工事件.jsonl';

/** P153：只认最近 24 小时内的收工行——更早的收工不再算待验收，读尾也省得整份解析大文件。 */
const IDLE_EVENT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** P153：只读事件文件的尾部这么多字节（一行一条，够放几千条）；从中间截断的半行丢掉。 */
const IDLE_EVENT_TAIL_BYTES = 256 * 1024;

/** P153：状态点文案——有环节已收工待验收时，不再写「有环节在跑」。 */
const DOT_TEXT_PENDING = '有环节待验收';

/** HTML 转义。 */
function e(value) {
  return String(value === null || value === undefined ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** 读 JSON：{done:false, reason} / {done:true, value}。 */
function readJson(file) {
  const target = nonEmpty(file);
  if (target === '') return { done: false, reason: '没有给文件路径' };
  const read = readJsonFile(target);
  if (!read.exists) return { done: false, reason: `文件不存在：${target}` };
  if (read.error !== undefined) {
    return {
      done: false,
      reason: `读不了：${target}（${read.error instanceof Error ? read.error.message : String(read.error)}）`,
    };
  }
  return { done: true, value: read.value };
}

/** P300：同请求内同一个 JSON 文件只读一次（cache 只在一次请求内存活）。 */
function cachedReadJson(cache, file) {
  if (cache === null || cache === undefined || !(cache.json instanceof Map)) return readJson(file);
  const key = path.resolve(String(file ?? ''));
  if (cache.json.has(key)) return cache.json.get(key);
  const raw = cachedRawBytes(cache, key);
  let result;
  if (!raw.exists) {
    result = { done: false, reason: `文件不存在：${file}` };
  } else if (raw.error !== '' || raw.bytes === null) {
    result = { done: false, reason: `读不了：${file}（${raw.error || '读不到内容'}）` };
  } else {
    try {
      result = { done: true, value: JSON.parse(raw.bytes.toString('utf8').replace(/^\uFEFF/u, '')) };
    } catch (error) {
      result = {
        done: false,
        reason: `读不了：${file}（${error instanceof Error ? error.message : String(error)}）`,
      };
    }
  }
  cache.json.set(key, result);
  return result;
}

/** P300：从 state 的 inputs.files 读取状态得到「文件读取结果」兼容形状。 */
function stateReadShape(state, name, value, label, expectArray) {
  const info = state?.inputs?.files?.[name];
  const read = nonEmpty(info?.read);
  if (read !== 'ok') {
    return { done: false, reason: read === 'missing' ? `文件不存在：${label}` : `${label} 读不到或已损坏` };
  }
  if (expectArray && !Array.isArray(value)) {
    return { done: false, reason: `${label}：结构不对（顶层应为数组）` };
  }
  return { done: true, value };
}

/** 一次读取的「读到没有、为什么」：三件套的读数状态都折成这个形状。 */
function readStateOf(result) {
  if (result === null || typeof result !== 'object' || result.done !== true) {
    const reason = result !== null && typeof result === 'object' && nonEmpty(result.reason) !== ''
      ? result.reason
      : '没有读到内容';
    return { ok: false, reason };
  }
  return { ok: true, reason: '' };
}

/** 待处理（`挂账.json`）/ 决策这种「顶层应是数组」的文件：读到了但结构不对，同样算读不到。 */
function listReadState(result, label) {
  const state = readStateOf(result);
  if (!state.ok) return { ok: false, reason: state.reason, list: [] };
  if (!Array.isArray(result.value)) {
    return { ok: false, reason: `${label}：结构不对（顶层应为数组）`, list: [] };
  }
  return { ok: true, reason: '', list: result.value };
}

/**
 * 读要求表（`要求.json`）：缺失/空数组算「空表、读得到」，坏 JSON / 顶层不是数组 / 读不出才算读不到。
 * P298：与注入侧共用 requirements-section.js 的 requirementsFileOf 文件状态（ok/missing/unreadable/broken），
 * 文件级错误不再当空表，供全景/摘要/要求页明示「要求.json 读不到或已损坏」。
 * @param file 要求.json 绝对路径
 * @returns {{ok:boolean, reason:string, list:object[], fileStatus:string}}
 */
function readRequirements(file) {
  const info = requirementsFileOf(nonEmpty(file));
  if (info.fileStatus === 'broken' || info.fileStatus === 'unreadable') {
    const detail = typeof info.error === 'string' && info.error !== '' ? `（${info.error}）` : '';
    return {
      ok: false,
      reason: `${REQUIREMENTS_NAME} 读不到或已损坏（文件状态=${info.fileStatus}${detail}）`,
      list: [],
      fileStatus: info.fileStatus,
    };
  }
  return {
    ok: true,
    reason: '',
    list: info.requirements.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item)),
    fileStatus: info.fileStatus,
  };
}

/** 强度序号：必须 0、应当 1、可以 2；表外值排最后。 */
function strengthRank(value) {
  const text = nonEmpty(value);
  const index = REQ_STRENGTHS.indexOf(text);
  return index === -1 ? REQ_STRENGTHS.length : index;
}

/** R# 的数字部分；不合 R# 形状的排最后。 */
function requirementNumber(value) {
  const hit = /^R(\d+)$/iu.exec(nonEmpty(value));
  return hit === null ? Number.POSITIVE_INFINITY : Number(hit[1]);
}

/** 要求排序：强度 必须→应当→可以，同强度按编号数字升序；再同则按 id 文本兜底。 */
function compareRequirements(left, right) {
  const byStrength = strengthRank(left?.['强度']) - strengthRank(right?.['强度']);
  if (byStrength !== 0) return byStrength;
  const byNumber = requirementNumber(left?.['id']) - requirementNumber(right?.['id']);
  if (Number.isFinite(byNumber) && byNumber !== 0) return byNumber;
  return String(left?.['id'] ?? '').localeCompare(String(right?.['id'] ?? ''), 'en', { numeric: true });
}

/** 状态显示：停用写成「已停用」，与页面其它状态词一致；其余原样。 */
function requirementStateText(state) {
  const text = nonEmpty(state);
  if (text === '停用') return '已停用';
  return text;
}

/** P210：按 Unicode 码点计字数（中文、标点、代理对都算 1），非字符串安全回 0。 */
function codePointLength(value) {
  return typeof value === 'string' ? Array.from(value).length : 0;
}

/** P210：读侧规整 受众——只收三枚举的字符串，去重保序；缺失/坏形状安全回空数组，不抛。 */
function requirementAudienceOf(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return [];
  const value = item['受众'];
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const text = entry.trim();
    if (text === '' || !REQUIREMENT_AUDIENCES.includes(text) || out.includes(text)) continue;
    out.push(text);
  }
  return out;
}

/** P210：读侧取 短规则——去首尾空白；缺失/非字符串安全回空串，不抛。 */
function requirementShortRuleOf(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) return '';
  const value = item['短规则'];
  return typeof value === 'string' ? value.trim() : '';
}

/** P210：要求条目带 短规则 / 受众 / 短规则字数（原字段一个不动；不合法形状安全回空/0）。 */
const REQUIREMENT_RAW_SOURCE = new WeakMap();

function withRequirementShortFields(item) {
  const source = item !== null && typeof item === 'object' && !Array.isArray(item) ? item : {};
  const shortRule = requirementShortRuleOf(source);
  const decorated = {
    ...source,
    '短规则': shortRule,
    '受众': requirementAudienceOf(source),
    '短规则字数': codePointLength(shortRule),
  };
  // 全景 bundle 的 raw 必须仍是原始记录（P176 逐项保真）；用 WeakMap 找回未加字段的原对象。
  REQUIREMENT_RAW_SOURCE.set(decorated, source);
  return decorated;
}

/**
 * P298：要求统计与评估同源（evaluateRequirements）。
 * - total：全部记录的短规则码点合计（兼容字段，全量档案口径，不代表某会话实际注入）；
 * - activeTotal / activeCount：评估器逐条结果（生效、同 id 去重后）的短规则码点合计与条数；
 * - missingShortRule / missingAudience：只数「生效」条目的缺口（missing-short/short-empty/short-over-40；
 *   audience-missing/audience-invalid）；停用 / 已被取代的缺字段不再计入缺口；
 * - evaluated：完整评估结果（fileStatus/gaps/criticalGaps/budget/active 等）供全景诊断同源读取。
 */
function requirementEvaluationOf(requirements, fileStatus, extras = {}) {
  const rawList = (Array.isArray(requirements) ? requirements : [])
    .filter(item => item !== null && typeof item === 'object' && !Array.isArray(item));
  const evaluated = evaluateRequirements({ requirements: rawList, fileStatus, ...extras });
  let total = 0;
  for (const item of rawList) total += codePointLength(requirementShortRuleOf(item));
  const gapWith = (reasons) => evaluated.gaps.filter(gap => (gap.reasons ?? []).some(reason => reasons.includes(reason)));
  return {
    evaluated,
    total,
    activeTotal: evaluated.active.reduce((sum, entry) => sum + codePointLength(entry.shortRule), 0),
    activeCount: evaluated.active.length,
    missingShortRule: gapWith(['missing-short', 'short-empty', 'short-over-40']).length,
    missingAudience: gapWith(['audience-missing', 'audience-invalid']).length,
  };
}

/** P210 兼容包装：旧调用签名返回同样的五个兼容字段（口径已切换为 P298 同源评估）。 */
function requirementShortTotals(requirements) {
  const report = requirementEvaluationOf(requirements);
  return {
    total: report.total,
    activeTotal: report.activeTotal,
    activeCount: report.activeCount,
    missingShortRule: report.missingShortRule,
    missingAudience: report.missingAudience,
  };
}

/**
 * P298：预测某受众 / 某账本环节窗上下文下实际会注入的要求条数、字数与超量（不把全局总数冒充会话实际数）。
 * - byAudience：三受众、无上下文（只做受众过滤，目标/任务条保守保留 scope-unconfirmed）；
 * - byWindow：按账本 `环节[].员工窗口` 归并的窗上下文（窗口多环节并集；target 上下文来自 confirmed+active 目标反查），
 *   员工窗按「员工」受众、总控窗按「总控」受众预测。
 */
function requirementForecastOf(rawRequirements, ledger, goals, fileStatus, extras = {}) {
  const raw = Array.isArray(rawRequirements) ? rawRequirements : [];
  const budgetInputs = { goals, ledger, plans: extras.plans, debts: extras.debts };
  const byAudience = {};
  for (const audience of REQUIREMENT_AUDIENCES) {
    const evaluated = evaluateRequirements({ requirements: raw, fileStatus, audience, ...budgetInputs });
    const budget = evaluated.budget.requirements;
    byAudience[audience] = {
      count: budget.count, chars: budget.chars, limit: budget.limit, overBy: budget.overBy,
    };
  }
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const controller = orchestratorIdOfLedger(ledger !== null && typeof ledger === 'object' ? ledger : {});
  const groups = new Map();
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    const windowId = nonEmpty(stage['员工窗口']);
    const stageId = nonEmpty(stage.id);
    if (windowId === '' || stageId === '') continue;
    if (!groups.has(windowId)) groups.set(windowId, []);
    groups.get(windowId).push(stage);
  }
  const byWindow = [];
  for (const [windowId, windowStages] of groups) {
    const audience = windowId === controller ? '总控' : '员工';
    const scope = requirementScopeContextOf({ 环节: windowStages }, goals, windowId) ?? { stageIds: [], goalIds: [] };
    const evaluated = evaluateRequirements({
      requirements: raw, fileStatus, audience, context: { stageIds: scope.stageIds, goalIds: scope.goalIds }, ...budgetInputs,
    });
    const budget = evaluated.budget.requirements;
    byWindow.push({
      window: windowId,
      audience,
      stages: scope.stageIds,
      goals: scope.goalIds,
      count: budget.count,
      chars: budget.chars,
      limit: budget.limit,
      overBy: budget.overBy,
    });
  }
  return {
    note: '预测注入按受众（无上下文，目标/任务条保守保留）与按账本环节窗上下文分别计算；不是全局记录总数',
    byAudience,
    byWindow,
  };
}

/** 会话 id 截短（照看板：去掉 session- 前缀取前 8 位）。 */
function shortSid(sid) {
  const text = nonEmpty(sid);
  if (text === '') return '—';
  return text.replace('session-', '').slice(0, 8);
}

/**
 * 读环节流水（`环节事件.jsonl`，P137）：一行一个 JSON 事件，只追加。
 *
 * 读不到 / 一行都解析不出来时如实返回 `{ok:false, reason}`，不折成空集合——
 * 页面要能区分「还没有流水」与「读不到流水」。个别坏行跳过并计数，不让一行脏数据
 * 把整条时间线判死。
 * @param file 流水文件绝对路径
 * @returns {{ok:boolean, reason:string, events:object[], badLines:number}}
 */
function readEvents(file) {
  const target = nonEmpty(file);
  if (target === '') return { ok: false, reason: '没有给流水文件路径', events: [], badLines: 0 };
  if (!fs.existsSync(target)) return { ok: false, reason: `文件不存在：${target}`, events: [], badLines: 0 };
  let text = '';
  try {
    text = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `读不了：${target}（${why}）`, events: [], badLines: 0 };
  }
  const events = [];
  let badLines = 0;
  for (const line of text.split(/\r?\n/u)) {
    const raw = line.trim();
    if (raw === '') continue;
    try {
      const item = JSON.parse(raw);
      if (item === null || typeof item !== 'object' || Array.isArray(item)) badLines += 1;
      else events.push(item);
    } catch {
      badLines += 1;
    }
  }
  if (events.length === 0 && badLines > 0) {
    return { ok: false, reason: `${target} 里没有一行能解析（${badLines} 行坏行）`, events: [], badLines };
  }
  return { ok: true, reason: '', events, badLines };
}

/**
 * P165：读进度检查点（`进度检查点.jsonl`，P164 的 「记账.py checkpoint」只往同目录追加）。
 *
 * 读态口径：
 * - 路径没给 / 文件不存在 / 空文件 → `{ok:true, rows:[], badLines:0}`（老账本正常，不是读不到）；
 * - 读失败（路径是目录、没权限、坏编码读不出来）→ `{ok:false, reason}`，原因带路径与原话；
 * - 逐行解析，坏行（不是 JSON / 不是对象 / 是数组）跳过并计数；
 * - 有坏行但至少一行合法 → `ok:true`，保留合法行与原文件顺序，`badLines` 如实计数；
 * - 没有一行合法且坏行 > 0 → `ok:false`，写明「没有一行能解析」——不能当成「还没有检查点」。
 * 合法的行原样进 `rows`（不排序、不去重）；字段归一化由 `checkpointOf` 负责。
 * @param {string} file 检查点文件绝对路径（与账本同目录）
 * @returns {{ok:boolean, reason:string, rows:object[], badLines:number, file:string}}
 */
function readCheckpoints(file) {
  const target = nonEmpty(file);
  if (target === '') return { ok: false, reason: '没有给检查点文件路径', rows: [], badLines: 0, file: target };
  if (!fs.existsSync(target)) return { ok: true, reason: '', rows: [], badLines: 0, file: target };
  let text = '';
  try {
    text = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `读不了：${target}（${why}）`, rows: [], badLines: 0, file: target };
  }
  const rows = [];
  let badLines = 0;
  for (const line of text.split(/\r?\n/u)) {
    const raw = line.trim();
    if (raw === '') continue;
    let item;
    try {
      item = JSON.parse(raw);
    } catch {
      badLines += 1;
      continue;
    }
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      badLines += 1;
      continue;
    }
    rows.push(item);
  }
  if (rows.length === 0 && badLines > 0) {
    return { ok: false, reason: `${target} 里没有一行能解析（${badLines} 行坏行）`, rows: [], badLines, file: target };
  }
  return { ok: true, reason: '', rows, badLines, file: target };
}

/**
 * P165：一行合法检查点 → 固定的 9 键对象（at,id,round,window,phase,summary,next,blocker,evidence）。
 * `at` 保留原串，解析交给显示层；`round` 归一成数字（P164 保证是整数），`evidence` 只留字符串。
 */
function checkpointOf(row) {
  const round = Number(row?.round);
  const idValue = row?.id;
  const atValue = row?.at;
  return {
    at: typeof atValue === 'string' ? atValue : '',
    id: typeof idValue === 'string' ? idValue : (idValue === null || idValue === undefined ? '' : String(idValue)),
    round: Number.isFinite(round) ? round : 0,
    window: typeof row?.window === 'string' ? row.window : '',
    phase: nonEmpty(row?.phase),
    summary: nonEmpty(row?.summary),
    next: nonEmpty(row?.next),
    blocker: nonEmpty(row?.blocker),
    evidence: Array.isArray(row?.evidence) ? row.evidence.filter(item => typeof item === 'string') : [],
  };
}

/**
 * P165：「某环节本轮最新检查点」的唯一口径：
 * `row.id === stage.id`、`Number(row.round) === Number(stage.退回次数 ?? 0)`、
 * `row.window === nonEmpty(stage.员工窗口)`；旧轮次、旧窗口、别的环节一律不认。
 */
function checkpointMatches(row, stage) {
  if (row === null || typeof row !== 'object' || stage === null || typeof stage !== 'object') return false;
  if (row.id !== stage.id) return false;
  const round = stage['退回次数'] ?? 0;
  if (!(Number(row.round) === Number(round))) return false;
  return row.window === nonEmpty(stage['员工窗口']);
}

/** P165：某环节本轮最新检查点＝文件顺序里最后一条匹配的；没有就是 null。 */
function latestCheckpointFor(stage, rows) {
  let found = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (checkpointMatches(row, stage)) found = checkpointOf(row);
  }
  return found;
}

/** P165：两条时间相差多久（不带「前」）：不到 1 分钟 / N 分钟 / N 小时 / N 天；认不出返回 null。 */
function relativeSpan(at, nowMs) {
  const ms = Date.parse(typeof at === 'string' ? at : '');
  if (!Number.isFinite(ms) || !Number.isFinite(nowMs)) return null;
  const diff = nowMs - ms;
  if (diff < 0) return '不到 1 分钟';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '不到 1 分钟';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}

/** P165：相对时间（分钟粒度）；认不出时间就退回 `shortTime(at)` 原文，不编时间。 */
function relativeAgo(at, nowMs) {
  const span = relativeSpan(at, nowMs);
  if (span !== null) return `${span}前`;
  return shortTime(at);
}

/** P165：动态文字上限（约 120 字），超了截断加省略号。 */
function clipRecapText(text) {
  const full = String(text ?? '');
  return full.length <= RECAP_TEXT_LIMIT ? full : `${full.slice(0, RECAP_TEXT_LIMIT - 1)}…`;
}

/**
 * P227：把 计划.json 的原始数组归一成只读展示投影。非法条目跳过，永不抛错。
 * 来源目标按确认目标树的稳定内部 id 映射为 G#；映射不到不伪造编号，归入未归类。
 */
function normalizePlanItems(raw, goalNumberMap = new Map()) {
  if (!Array.isArray(raw)) return [];
  const items = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const id = nonEmpty(entry['编号']);
    const action = nonEmpty(entry['动作']);
    const status = nonEmpty(entry['状态']);
    if (id === '' || action === '' || !PLAN_STATUSES.has(status)) continue;
    const history = [];
    for (const row of Array.isArray(entry['历史']) ? entry['历史'] : []) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
      const at = nonEmpty(row['时间']);
      const historyAction = nonEmpty(row['动作']);
      if (at === '' || !PLAN_HISTORY_ACTIONS.has(historyAction)) continue;
      history.push({
        时间: at,
        动作: historyAction,
        操作者: nonEmpty(row['操作者']),
        承接环节: nonEmpty(row['承接环节']),
      });
    }
    const targetInternalId = nonEmpty(entry['来源目标']);
    items.push({
      编号: id,
      动作: action,
      状态: status,
      来源要求: nonEmpty(entry['来源要求']),
      来源目标: targetInternalId === '' ? '' : (goalNumberMap.get(targetInternalId) || ''),
      来源目标内部id: targetInternalId,
      承接环节: nonEmpty(entry['承接环节']),
      等: nonEmpty(entry['等']),
      创建时间: nonEmpty(entry['创建时间']),
      更新时间: nonEmpty(entry['更新时间']),
      更新操作者: nonEmpty(entry['更新操作者']),
      历史: history,
    });
  }
  return items;
}

/** P227：按来源要求 → 来源目标 → 未归类分组；组间按首次出现顺序，组内保持计划数组顺序。 */
function groupPlanItems(items) {
  const groups = [];
  const byKey = new Map();
  for (const item of items) {
    let kind = 'unclassified';
    let label = '未归类';
    let key = 'unclassified';
    if (item.来源要求 !== '') {
      kind = 'requirement';
      label = item.来源要求;
      key = `requirement:${label}`;
    } else if (item.来源目标 !== '') {
      kind = 'goal';
      label = item.来源目标;
      key = `goal:${label}`;
    }
    let group = byKey.get(key);
    if (group === undefined) {
      group = { key, kind, label, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/**
 * P165：从模型已有的账本环节、环节事件、检查点读态派生「回看」。纯计算，不读盘、不读时钟。
 * - mainline：model.current 的口径（未通过且未作废里最近动作最晚）＋它的本轮最新检查点；
 * - watch：状态为 已发/进行中 的环节，只摆三种事实（收工待处理 / 距上次检查点 / 派单还没有检查点）；
 * - recent：关键事件倒序前 8 条；feed：同一份倒序前 50 条（浏览器过滤用）。
 * 关键事件＝环节流水里 kind=stage 且 from/to 都非空且不相等的状态迁移 ＋ 每一条合法检查点
 * ＋ P227 计划历史里每条合法的 建立/排单/完成/放弃（时间只取历史项的 时间）。
 * P227 新增 plans / planGroups / nextPlan；旧调用不传 plans 时计划为空、旧字段照旧。
 */
function buildRecap(stages, events, checkpoints, current, idleMap, nowMs, plans = []) {
  const read = {
    ok: checkpoints?.ok === true,
    reason: nonEmpty(checkpoints?.reason),
    badLines: Number.isFinite(checkpoints?.badLines) ? checkpoints.badLines : 0,
  };
  const rows = read.ok ? (Array.isArray(checkpoints?.rows) ? checkpoints.rows : []) : [];
  const stageById = new Map();
  for (const stage of stages) stageById.set(String(stage?.id ?? ''), stage);
  const labelOf = ident => {
    const id = ident === null || ident === undefined ? '' : String(ident);
    const stage = stageById.get(id);
    const name = stage === undefined ? '' : nonEmpty(stage['名称'] ?? stage.name);
    if (id === '') return '（未编号）';
    return name === '' ? id : `${id} ${name}`;
  };
  let mainline = null;
  if (current !== null && current !== undefined) {
    mainline = {
      id: String(current.id ?? ''),
      name: nonEmpty(current['名称'] ?? current.name),
      state: nonEmpty(current['状态']) || '未发',
      window: nonEmpty(current['员工窗口']),
      checkpoint: latestCheckpointFor(current, rows),
      sinceDispatchAt: nonEmpty(current['开窗时间']) || nonEmpty(current['最近动作']),
      openedAt: nonEmpty(current['开窗时间']),
      lastAction: nonEmpty(current['最近动作']),
    };
  }
  const watch = [];
  for (const stage of stages) {
    if (!RUNNING_STATES.includes(nonEmpty(stage['状态']))) continue;
    const id = String(stage.id ?? '');
    const name = nonEmpty(stage['名称'] ?? stage.name);
    const label = name === '' ? id : `${id} ${name}`;
    // ① 已收工：只读口径，先于检查点；读不到检查点也照样摆这条事实。
    const idleSince = idleSinceOf(stage, idleMap);
    if (idleSince !== '') {
      const idleMs = Date.parse(idleSince);
      if (Number.isFinite(idleMs)) {
        const minutes = Math.max(0, Math.floor((nowMs - idleMs) / 60000));
        watch.push({ kind: 'idle', id, name, minutes, text: `${label}：员工已收工 ${minutes} 分钟，等总控处理` });
        continue;
      }
    }
    // 检查点读不到时不拿「没有本轮检查点」当事实，只保留上面已收工的条目。
    if (!read.ok) continue;
    const checkpoint = latestCheckpointFor(stage, rows);
    if (checkpoint !== null) {
      // ② 有本轮检查点但已经 ≥30 分钟没更新。
      const atMs = Date.parse(checkpoint.at);
      if (Number.isFinite(atMs) && nowMs - atMs >= RECAP_WATCH_MS) {
        const minutes = Math.floor((nowMs - atMs) / 60000);
        watch.push({ kind: 'checkpoint-age', id, name, minutes, text: `${label}：距上次检查点 ${minutes} 分钟` });
      }
      continue;
    }
    // ③ 没有本轮检查点，但派单（开窗）已 ≥30 分钟；无开窗时间或缺检查点文件不报。
    const openedAt = Date.parse(nonEmpty(stage['开窗时间']));
    if (Number.isFinite(openedAt) && nowMs - openedAt >= RECAP_WATCH_MS) {
      const minutes = Math.floor((nowMs - openedAt) / 60000);
      watch.push({ kind: 'no-checkpoint', id, name, minutes, text: `${label}：派单 ${minutes} 分钟，还没有检查点` });
    }
  }
  const collected = [];
  let sequence = 0;
  for (const item of Array.isArray(events) ? events : []) {
    if (item === null || typeof item !== 'object' || item.kind !== 'stage') continue;
    const from = nonEmpty(item.from);
    const to = nonEmpty(item.to);
    if (from === '' || to === '' || from === to) continue;
    const at = typeof item.at === 'string' ? item.at : '';
    const id = nonEmpty(item.id);
    collected.push({
      at,
      kind: 'stage',
      id,
      text: clipRecapText(`${labelOf(id)}：${stateText(from)} → ${stateText(to)}`),
      ms: Date.parse(at),
      seq: sequence++,
    });
  }
  for (const row of rows) {
    const checkpoint = checkpointOf(row);
    let text = `${labelOf(checkpoint.id)}：进展：${checkpoint.summary}`;
    if (checkpoint.next !== '') text += `；下一步：${checkpoint.next}`;
    if (checkpoint.blocker !== '') text += `；卡点：${checkpoint.blocker}`;
    collected.push({
      at: checkpoint.at,
      kind: 'checkpoint',
      id: checkpoint.id,
      text: clipRecapText(text),
      ms: Date.parse(checkpoint.at),
      seq: sequence++,
    });
  }
  const planItems = Array.isArray(plans) ? plans.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item)) : [];
  for (const plan of planItems) {
    const id = nonEmpty(plan['编号']);
    const action = nonEmpty(plan['动作']);
    if (id === '') continue;
    for (const row of Array.isArray(plan['历史']) ? plan['历史'] : []) {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) continue;
      const at = nonEmpty(row['时间']);
      const historyAction = nonEmpty(row['动作']);
      if (at === '' || !PLAN_HISTORY_ACTIONS.has(historyAction)) continue;
      let text = `计划 ${id} ${historyAction}`;
      if (historyAction === '建立') {
        if (action !== '') text += `：${action}`;
      } else if (historyAction === '排单') {
        const stageId = nonEmpty(row['承接环节']) || nonEmpty(plan['承接环节']);
        if (stageId !== '') text += `：${stageId}`;
      }
      collected.push({
        at,
        kind: 'plan',
        id,
        text: clipRecapText(text),
        ms: Date.parse(at),
        seq: sequence++,
      });
    }
  }
  // 按时间倒序；认不出时间的排最后；同一时刻（含同秒）按来源出现次序（稳定）。
  collected.sort((left, right) => {
    const leftBad = !Number.isFinite(left.ms);
    const rightBad = !Number.isFinite(right.ms);
    if (leftBad && rightBad) return left.seq - right.seq;
    if (leftBad) return 1;
    if (rightBad) return -1;
    if (left.ms !== right.ms) return right.ms - left.ms;
    return left.seq - right.seq;
  });
  const ordered = collected.map(item => ({ at: item.at, kind: item.kind, id: item.id, text: item.text }));
  return {
    checkpointsRead: read,
    badLines: read.badLines,
    mainline,
    watch,
    recent: ordered.slice(0, RECAP_RECENT_LIMIT),
    feed: ordered.slice(0, RECAP_FEED_LIMIT),
    plans: planItems,
    planGroups: groupPlanItems(planItems),
    nextPlan: planItems.find(item => item['状态'] === '待办') || null,
  };
}

/** 按环节 id 归拢事件；保持文件顺序（追加写＝时间顺序，新的在后）。 */
function eventsByStage(events) {
  const map = new Map();
  for (const item of events) {
    const id = nonEmpty(item?.id);
    if (id === '') continue;
    const list = map.get(id);
    if (list === undefined) map.set(id, [item]);
    else list.push(item);
  }
  return map;
}

/**
 * 状态的人话（P141）：账本里三种英文码换成中文，本来就是中文的原样留着，认不出来也原样写。
 * 变更记录、明细表的「最近动作」都走这一张表，页面上不再出现 `pass` / `reject` 这种码。
 */
export const STATE_TEXT = {
  pass: '已通过',
  conditional: '有条件通过',
  reject: '打回',
  未发: '未发',
  已发: '已发',
  进行中: '进行中',
  待验收: '待验收',
  作废: '作废',
};

/** 一个状态码换人话；空串还是空串。 */
export function stateText(value) {
  const text = nonEmpty(value);
  if (text === '') return '';
  return STATE_TEXT[text] ?? text;
}

/** 备注里漏网的英文码顺手换掉（`reject：…` 这种前面已按规则处理）。 */
function humanizeTokens(text) {
  return String(text ?? '').replace(/\b(?:pass|conditional|reject)\b/gu, all => STATE_TEXT[all] ?? all);
}

/**
 * 时间的人话（P141）：`2026-12-07T13:50:29+08:00` → `12-07 13:50`。
 * 认不出的写法原样返回——宁可难看，也不把时间吞掉。
 */
export function shortTime(at) {
  const text = nonEmpty(at);
  const hit = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/u.exec(text);
  if (hit === null) return text;
  return `${hit[2]}-${hit[3]} ${hit[4]}:${hit[5]}`;
}

/** 动作的人话：先认 note（流水里最常见的就是它），认不出再按 kind。 */
const ACTION_RULES = [
  [/^set-state$/u, () => '改状态'],
  [/^reject[：:]\s*退回次数\s*=\s*(\d+)/u, hit => `打回（第 ${Number(hit[1])} 次）`],
  [/^reject(?=$|[：:])/u, () => '打回'],
  [/^attach(?=$|[：:])/u, () => '登记开窗'],
  [/^touch$/u, () => '记窗口'],
  [/^set-window(?=$|[：:])/u, () => '补登记窗口'],
  [/^补录/u, () => '补录'],
];

const KIND_TEXT = { decision: '定口径', debt: '待处理', stage: '记状态' };

/**
 * 一条流水「做了什么」（P141）：`set-state` → 改状态、`reject：退回次数=1` → 打回（第 1 次）、
 * `attach：…` → 登记开窗、`touch` → 记窗口、`set-window` → 补登记窗口、`补录：…` → 补录；
 * kind 是 decision / debt 的写「定口径 / 待处理」。认不出的备注原样留着（多半是中文说明）。
 * @returns {string}
 */
export function actionText(item) {
  const note = nonEmpty(item?.note);
  if (note !== '') {
    for (const [pattern, render] of ACTION_RULES) {
      const hit = pattern.exec(note);
      if (hit !== null) return render(hit);
    }
    return humanizeTokens(note);
  }
  return KIND_TEXT[nonEmpty(item?.kind)] ?? '';
}

/**
 * 谁改的（P141）：账本总控写「总控」，登记过的员工窗写「员工」，其余写短会话号；
 * 没写人（空 / `-`）就返回空串，那一整段在页面上去掉。
 */
function actorText(by, who) {
  const text = nonEmpty(by);
  if (text === '' || text === '-') return '';
  if (who !== null && typeof who === 'object') {
    if (nonEmpty(who.controller) !== '' && text === nonEmpty(who.controller)) return '总控';
    const employees = who.employees;
    if (employees !== null && employees !== undefined
      && typeof employees.has === 'function' && employees.has(text) === true) return '员工';
  }
  return shortSid(text);
}

/**
 * 一条事件的头（P141）：`from → to`，两头都换成中文；两头都空的（touch / set-window 这种
 * 只记动作的）不写这一段，交给 `actionText` 说做了什么。
 */
function eventHead(item) {
  const from = stateText(item?.from);
  const to = stateText(item?.to);
  if (from === '' && to === '') return '';
  return `${from === '' ? '—' : from} → ${to === '' ? '—' : to}`;
}

/**
 * 一个环节的时间线（P137，P141 改成说人话）：最近 TIMELINE_LIMIT 条，新的在上；写进明细行的
 * 「变更记录」列，沿用 `<details>` 折叠（不带 `data-board-fold`，走浏览器原生折叠）。
 * 三个状态各说各的：读不到 → 「读不到变更记录」；文件读到了但这条没事件 → 「暂无变更」；
 * 有事件 → `12-07 13:50 待验收 → 已通过 · 总控 · 改状态`。
 * @param stage 环节
 * @param timeline `buildModel` 折出来的那条时间线
 * @param who 可选：`{controller, employees}`——谁改的靠它认「总控 / 员工」，没有就写短会话号
 */
export function timelineCell(stage, timeline, who) {
  const id = String(stage?.id ?? '');
  if (timeline === null || typeof timeline !== 'object' || timeline.ok !== true) {
    return `<details class="tl" data-stage-timeline="${e(id)}"><summary>变更记录</summary>`
      + '<ul><li class="muted" data-timeline-missing="1">读不到变更记录</li></ul></details>';
  }
  const list = timeline.byId.get(id) ?? [];
  if (list.length === 0) {
    return `<details class="tl" data-stage-timeline="${e(id)}" data-timeline-count="0"><summary>变更 0</summary>`
      + '<ul><li class="muted">暂无变更</li></ul></details>';
  }
  const recent = list.slice(-TIMELINE_LIMIT).reverse();
  const items = recent.map(item => {
    const head = eventHead(item);
    const tail = [actorText(item?.by, who), actionText(item)].filter(text => text !== '').join(' · ');
    return `<li><span class="mono">${e(shortTime(item?.at))}</span>`
      + `${head === '' ? '' : ` <b>${e(head)}</b>`}`
      + `${tail === '' ? '' : ` <span class="muted">${head === '' ? '' : '· '}${e(tail)}</span>`}</li>`;
  }).join('');
  return `<details class="tl" data-stage-timeline="${e(id)}" data-timeline-count="${recent.length}"`
    + ` data-timeline-total="${list.length}"><summary>变更 ${list.length}</summary><ul>${items}</ul></details>`;
}


/** 环节排序键：id 里的数字（P1、P2…P16），不是数组插入顺序。 */
function stageOrder(stage) {
  const digits = String(stage?.id ?? '').replace(/\D/gu, '');
  return digits === '' ? 10 ** 6 : Number(digits);
}

/** 一条环节的配色与中文状态。 */
function stateOf(stage) {
  const state = nonEmpty(stage?.状态) || '未发';
  const hit = STATE_STYLE[state];
  return hit === undefined ? ['#6b7280', state] : hit;
}

/**
 * P135：看板顶部的六个筛选按钮（键、人话）。顺序照「当前最该看什么」排，不按账本顺序。
 * 键与 `data-stage-state` 的取值一一对应，页面内联脚本只认这六个键。
 */
export const FILTER_GROUPS = [
  ['all', '全部'],
  ['run', '进行中'],
  ['await', '待验收'],
  ['reject', '打回'],
  ['pass', '已通过'],
  ['void', '作废'],
];

/**
 * P135：一条环节落在哪个筛选组。
 * 账本状态实际取值是 `已发 / 进行中 / 待验收 / pass / conditional / reject / 作废`；
 * `pass` 是唯一算「已通过」的终态，`conditional`（有条件通过）与 `已发 / 进行中 / 未发` 一并归「进行中」——
 * 它们都还没落成终态（仅指筛选分组；P317 起状态点把 conditional 当已通过，见 dotOfState）。筛出来的是给眼睛看的一层，不改账本、不改计数口径。
 * @param stage 账本里的一条环节
 * @returns {'all'|'run'|'await'|'reject'|'pass'|'void'} 筛选键
 */
export function stageGroupOf(stage) {
  const state = nonEmpty(stage?.状态) || '未发';
  if (state === VOID_STATE) return 'void';
  if (state === 'pass') return 'pass';
  if (state === '待验收') return 'await';
  if (state === 'reject') return 'reject';
  return 'run';
}

/**
 * P135：一行的搜索串——编号、名称、会话 id、会话短 id（去掉 `session-` 的前 8 位）拼成一行小写文本，
 * 页面脚本对 `data-stage-search` 做子串匹配。三个字段都能搜到，都是人手上会抄的那个样子。
 */
export function stageSearchText(stage) {
  const sid = nonEmpty(stage?.['员工窗口']);
  const name = nonEmpty(stage?.['名称'] ?? stage?.name);
  const parts = [String(stage?.id ?? ''), name, sid];
  if (sid !== '') parts.push(shortSid(sid));
  return parts.filter(text => text !== '').join(' ').toLowerCase();
}

/**
 * P135：进度条分三段——绿＝已通过（pass）、黄＝待验收、红＝打回（reject）。
 * 分母是「非作废」的环节数（作废的环节不占进度，与 `pct` 同一口径）；三段百分比各自四舍五入，
 * 因此总和可能比 100 少 1，条形里留一条灰底，不硬凑。
 * @param counts { total, passed, awaiting, rejected, voided }
 * @returns {{base:number, pass:number, await:number, reject:number}}
 */
export function progressSegments(counts) {
  const total = Number(counts?.total ?? 0);
  const voided = Number(counts?.voided ?? 0);
  const base = Math.max(0, (Number.isFinite(total) ? total : 0) - (Number.isFinite(voided) ? voided : 0));
  const pctOf = value => (base === 0 ? 0 : Math.round((100 * Math.max(0, Number(value) || 0)) / base));
  return {
    base,
    pass: pctOf(counts?.passed),
    await: pctOf(counts?.awaiting),
    reject: pctOf(counts?.rejected),
  };
}

/**
 * P135：一个环节自己该亮哪种状态点（侧栏会话行与看板按钮共用这套口径）。
 * P317：绿＝已结束并通过（pass / conditional，有条件通过也算已通过）；红＝打回；
 * 蓝＝还没落成终态（已发 / 进行中 / 待验收 / 未发）；作废不画点。
 */
export function dotOfState(state) {
  const text = nonEmpty(state);
  if (text === 'pass' || text === 'conditional') return 'pass';
  if (text === 'reject') return 'reject';
  if (text === VOID_STATE || text === '') return '';
  return 'run';
}

/** 状态点的人话（悬停提示用）。 */
export const DOT_TEXT = { reject: '有打回', run: '有环节在跑', pass: '全部通过' };

/**
 * P135：整本账该亮哪种状态点（看板按钮用）。
 * P317：有打回 → 红；已通过 + 有条件通过 不足「总数 − 作废」（还有待验收、在跑等未结束环节）→ 蓝；
 * 非作废的都结束并通过 → 绿；账本里没有环节 → 不画点。
 * @param counts { 总数, 已通过, 有条件通过?, 打回, 待验收, 作废 }
 */
export function dotOf(counts) {
  const total = Number(counts?.总数 ?? 0);
  if (!(total > 0)) return '';
  if (Number(counts?.打回 ?? 0) > 0) return 'reject';
  const voided = Number(counts?.作废 ?? 0);
  const passed = Number(counts?.已通过 ?? 0) + Number(counts?.有条件通过 ?? 0);
  if (passed < total - voided) return 'run';
  return 'pass';
}

/** cwd 归一化：统一分隔符、去尾分隔符、小写（Windows 比较）。 */
function normalizeCwd(value) {
  return normalizePath(nonEmpty(value));
}

/** P227：折叠偏好的项目标识（只入哈希，不把机器路径写进 DOM/storage 键）。 */
function projectFoldKey(ledgerFile, name) {
  const digest = createHash('sha256')
    .update(`${normalizeCwd(ledgerFile)}\n${nonEmpty(name)}`, 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `p${digest}`;
}

/** 登记表里的项目条目（丢掉非对象）。 */
function projectEntries(registry) {
  if (registry === null || typeof registry !== 'object' || Array.isArray(registry)) return [];
  return Array.isArray(registry['项目'])
    ? registry['项目'].filter(item => item !== null && typeof item === 'object' && !Array.isArray(item))
    : [];
}

/**
 * cwd 命中哪个项目：最长前缀优先。
 * @returns {{项目:object, 名:string, 根:string, 账本:string, 开关:string, how:string} | null}
 */
export function matchProject(entries, cwd) {
  const target = normalizeCwd(cwd);
  if (target === '') return null;
  const usable = (Array.isArray(entries) ? entries : [])
    .filter(item => nonEmpty(item?.['根']) !== '' && nonEmpty(item?.['账本']) !== '');
  const hit = matchProjectByRoot(usable, cwd, item => nonEmpty(item['根']));
  if (hit === null) return null;
  const item = hit.item;
  const root = nonEmpty(item['根']);
  const ledger = nonEmpty(item['账本']);
  const label = nonEmpty(item['名']) || root;
  return {
    项目: item,
    名: label,
    根: root,
    账本: ledger,
    开关: path.join(path.dirname(ledger), SWITCH_NAME),
    how: `本会话的文件夹在「${label}」名下`,
  };
}

/**
 * 账本 `环节[].员工窗口` 里登记过的会话（去重）。
 * 这一列是派活开窗时记账写下的员工窗名单，也是 switch 插件 `countsAsEmployee` 的唯一来源；
 * 看板只拿它判「这扇窗算不算本工程的员工窗」，不看预设名、不看 `指挥开关.json` 的 继承。
 * 空值 / 非字符串一律跳过，`环节` 不是数组按「没有」处理（坏结构不抛）。
 * @param ledger 账本 JSON
 * @returns {string[]} 去重后的会话 id
 */
export function ledgerEmployeeWindows(ledger) {
  return employeeWindowIds(ledger);
}

/**
 * 看板这一关：按账本判「本会话能不能看这本账」，与 switch 插件同一口径。
 * - 本会话 == 账本 `总控.sessionId` → 开（总控窗）；
 * - 本会话在账本 `环节[].员工窗口` 里 → 开（员工窗；看板纯只读，没有写入口）；
 * - 两样都不是 → 关，并把总控与员工窗名单两边的口径写进 `how`；
 * - 请求只给 cwd、没有会话上下文时没有「本会话」可判，这一关放行（看板照常显示这一本账）。
 * `指挥开关.json` 不再参与这个判定（它只留员工窗「汇报」那一层语义）。
 * @param {{done:boolean, value?:object, reason?:string}} ledgerRead 账本的读取结果
 * @returns {{on:boolean, how:string}}
 */
export function switchGate(ledgerRead, sessionId) {
  if (ledgerRead === null || typeof ledgerRead !== 'object' || ledgerRead.done !== true) {
    const reason = ledgerRead !== null && typeof ledgerRead === 'object' && nonEmpty(ledgerRead.reason) !== ''
      ? ledgerRead.reason
      : '没有读到账本';
    return { on: false, how: `账本读不到（${reason}）` };
  }
  const ledger = ledgerRead.value;
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
    return { on: false, how: '账本结构不对（顶层应为对象）' };
  }
  const sid = nonEmpty(sessionId);
  if (sid === '') {
    return { on: true, how: '请求没有会话上下文（只给了 cwd），没有「本会话」可判，这一关放行' };
  }
  const resolved = resolveWindowIdentity({ ledger, sessionId: sid });
  const holder = resolved.identity.orchestrator;
  if (resolved.role === 'orchestrator') {
    return { on: true, how: `账本 总控.sessionId 就是本会话（${sid}）` };
  }
  if (resolved.role === 'employee' && resolved.identity.employeeWindow) {
    return { on: true, how: `本会话在账本 环节[].员工窗口 里（${sid}），按员工窗放行` };
  }
  return {
    on: false,
    how: `账本 总控.sessionId=${holder === '' ? '（空）' : holder}，不是本会话（${sid}）；环节[].员工窗口 名单里也没有本会话`,
  };
}

/**
 * 纯函数：判这一眼该显示什么。
 * 输入 `{ registry, cwd, sessionId, read }`；`read` 缺省是真读盘（单测可注入假读）。
 * 输出四种状态之一（或 `{ok:true,...}`）：
 * - `未绑定会话`：没有可用 cwd（没传 / sessionId 查不到），**不回落任何项目**；
 * - `项目未登记`：cwd 有值但不命中任何项目根（detail 带已登记的根清单）；
 * - `未开启指挥`：项目命中，但本会话既不是账本里的总控、也不在 `环节[].员工窗口` 名单里；
 * - `账本不存在`：项目命中，但账本读不到；
 * - 正常：`{ ok:true, 项目, 名, 根, 账本, ledgerFile, how }`。
 */
export function judgeState(input) {
  const read = typeof input?.read === 'function' ? input.read : readJson;
  const registry = input?.registry ?? null;
  const cwd = nonEmpty(input?.cwd);
  const sessionId = nonEmpty(input?.sessionId);

  if (registry === null || typeof registry !== 'object' || Array.isArray(registry)) {
    return { ok: false, reason: '读不到工程登记表', detail: '登记表不是对象：应形如 {"项目":[{"名","根","账本"}]}' };
  }
  const entries = projectEntries(registry);
  const roots = entries.map(item => nonEmpty(item['根'])).filter(root => root !== '');

  if (cwd === '') {
    const detail = sessionId === ''
      ? '请求既没带 cwd 参数，也没有 sessionId：看板拿不到「当前会话所在文件夹」，按没有会话上下文处理（不猜任何一个项目）。'
      : `sessionId ${sessionId} 查不到会话记录里的 cwd（会话可能已删除、或记录里没有 cwd）：看板按没有会话上下文处理（不猜任何一个项目）。`;
    return { ok: false, reason: STATE.unbound, detail, cwd, sessionId, roots };
  }

  const hit = matchProject(entries, cwd);
  if (hit === null) {
    return {
      ok: false,
      reason: STATE.unregistered,
      detail: `cwd ${cwd} 不落在任何已登记的项目根下。已登记的根：${roots.length === 0 ? '（登记表里没有带「根」的条目）' : roots.join('；')}`,
      cwd,
      sessionId,
      roots,
    };
  }

  // 指挥身份只认账本 总控.sessionId（与 switch 插件同一口径）：先读账本，再判本会话是不是总控。
  const ledgerRead = read(hit.账本);
  if (ledgerRead === null || typeof ledgerRead !== 'object' || ledgerRead.done !== true) {
    const reason = ledgerRead !== null && typeof ledgerRead === 'object' && nonEmpty(ledgerRead.reason) !== ''
      ? ledgerRead.reason
      : `读不了：${hit.账本}`;
    return {
      ok: false,
      reason: STATE.noLedger,
      detail: `项目「${hit.名}」命中（${hit.how}），但账本读不到：${reason}`,
      cwd,
      sessionId,
      roots,
      项目: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
      ledgerFile: hit.账本,
      how: hit.how,
    };
  }

  const gate = switchGate(ledgerRead, sessionId);
  if (!gate.on) {
    return {
      ok: false,
      reason: STATE.switchOff,
      detail: `项目「${hit.名}」命中（${hit.how}），但本会话不是这个工程的总控：${gate.how}。`,
      cwd,
      sessionId,
      roots,
      项目: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
      ledgerFile: hit.账本,
      how: hit.how,
    };
  }

  return {
    ok: true,
    project: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
    ledgerFile: hit.账本,
    how: hit.how,
    cwd,
    sessionId,
    switchFile: hit.开关,
  };
}

/**
 * P227：只读授权与写身份分开。只要 cwd 命中已登记工程且那一本账本可读（对象），
 * 任意会话（含普通窗/商讨窗/未登记会话）都可只读；不命中、无会话上下文、坏账本仍拒绝。
 * `canSaveRequirements` 只在本会话就是命中项目账本的 总控.sessionId 时为 true，供界面禁用写控件。
 * 旧 `judgeState` / `switchGate` 的拒绝口径和写判定保持原样，供旧视图与 POST 使用。
 */
export function judgeReadState(input) {
  const read = typeof input?.read === 'function' ? input.read : readJson;
  const registry = input?.registry ?? null;
  const cwd = nonEmpty(input?.cwd);
  const sessionId = nonEmpty(input?.sessionId);
  if (registry === null || typeof registry !== 'object' || Array.isArray(registry)) {
    return { ok: false, reason: '读不到工程登记表', detail: '登记表不是对象：应形如 {"项目":[{"名","根","账本"}]}' };
  }
  const entries = projectEntries(registry);
  const roots = entries.map(item => nonEmpty(item['根'])).filter(root => root !== '');
  if (cwd === '') {
    const detail = sessionId === ''
      ? '请求既没带 cwd 参数，也没有 sessionId：拿不到当前目录或会话上下文，不猜任何一个项目。'
      : `sessionId ${sessionId} 查不到会话记录里的 cwd：按没有上下文处理，不猜任何一个项目。`;
    return { ok: false, reason: STATE.unbound, detail, cwd, sessionId, roots };
  }
  const hit = matchProject(entries, cwd);
  if (hit === null) {
    return {
      ok: false,
      reason: STATE.unregistered,
      detail: `cwd ${cwd} 不落在任何已登记的项目根下。已登记的根：${roots.length === 0 ? '（登记表里没有带「根」的条目）' : roots.join('；')}`,
      cwd,
      sessionId,
      roots,
    };
  }
  const ledgerRead = read(hit.账本);
  if (ledgerRead === null || typeof ledgerRead !== 'object' || ledgerRead.done !== true) {
    const why = ledgerRead !== null && typeof ledgerRead === 'object' && nonEmpty(ledgerRead.reason) !== ''
      ? ledgerRead.reason
      : `读不了：${hit.账本}`;
    return {
      ok: false,
      reason: STATE.noLedger,
      detail: `项目「${hit.名}」命中（${hit.how}），但账本读不到：${why}`,
      cwd,
      sessionId,
      roots,
      项目: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
      ledgerFile: hit.账本,
      how: hit.how,
    };
  }
  const ledger = ledgerRead.value;
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
    return {
      ok: false,
      reason: STATE.noLedger,
      detail: `项目「${hit.名}」命中（${hit.how}），但账本结构不对（顶层应为对象）。`,
      cwd,
      sessionId,
      roots,
      项目: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
      ledgerFile: hit.账本,
      how: hit.how,
    };
  }
  const controller = orchestratorIdOfLedger(ledger);
  const resolved = resolveWindowIdentity({
    registry: { ok: true, 项目: entries },
    cwd,
    sessionId,
  });
  return {
    ok: true,
    readOnly: true,
    canSaveRequirements: sessionId !== '' && resolved.role === 'orchestrator'
      && resolved.project !== null && resolved.identity.orchestrator === controller,
    project: { 名: hit.名, 根: hit.根, 账本: hit.账本 },
    ledgerFile: hit.账本,
    how: `${hit.how}；只读查看`,
    cwd,
    sessionId,
    switchFile: hit.开关,
    controllerSessionId: controller,
  };
}

/**
 * P153：收工事件文件的落点：`<DSH_HOME>\logs\收工事件.jsonl`。
 * DSH_HOME 运行期现算（与诊断日志同一口径），config.idleEventFile 可覆盖。
 * @param configured patch 行里的 config.idleEventFile（可空）
 */
function idleEventFileOf(configured) {
  const value = nonEmpty(configured);
  return value === '' ? path.join(dshHomeOf(), 'logs', IDLE_EVENT_NAME) : value;
}

/**
 * P32：开工事件文件的落点。显式 config.runningEventFile 优先，否则与生效的收工事件文件同目录。
 * @param configured 配置里的 runningEventFile（可空）
 * @param idleEventFile 已解析的收工事件文件（空串按 DSH_HOME 现算）
 */
function runningEventFileOf(configured, idleEventFile) {
  const value = nonEmpty(configured);
  if (value !== '') return value;
  const base = nonEmpty(idleEventFile) === '' ? idleEventFileOf('') : nonEmpty(idleEventFile);
  return path.join(path.dirname(base), RUNNING_EVENT_NAME);
}

/**
 * P153：读文件尾部的一段文本（最多 IDLE_EVENT_TAIL_BYTES 字节）。
 * 从中间切开的半行丢掉；读不到（文件还没生成 / 没权限）回空串，由调用方当「没收到工」。
 * @param file 事件文件路径
 */
function readTailText(file) {
  try {
    const stat = fs.statSync(file);
    const size = Number.isFinite(stat.size) ? stat.size : 0;
    if (size <= 0) return '';
    const start = size > IDLE_EVENT_TAIL_BYTES ? size - IDLE_EVENT_TAIL_BYTES : 0;
    const length = size - start;
    const buffer = Buffer.alloc(length);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }
    const text = buffer.toString('utf8');
    if (start === 0) return text;
    const cut = text.indexOf('\n');
    return cut === -1 ? '' : text.slice(cut + 1);
  } catch {
    return '';
  }
}

/**
 * P153：事件文件的一行行文本 → 事件对象数组。
 * 坏行（不是 JSON / 不是对象 / 没有 at）跳过，不抛：一行坏了不该让看板整页读不到。
 * @param text 一行的 JSON 文本（可带末尾换行）
 */
function parseIdleEvents(text) {
  const raw = typeof text === 'string' ? text : '';
  const items = [];
  for (const line of raw.split('\n')) {
    const entry = line.trim();
    if (entry === '') continue;
    let value;
    try {
      value = JSON.parse(entry);
    } catch {
      continue;
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
    if (nonEmpty(value.at) === '') continue;
    items.push(value);
  }
  return items;
}

/** P153/P32：事件文件（收工 / 开工）的解析缓存：路径 → { stamp, items }；`mtime + size` 没变就不重读、不重解析。 */
const eventFileCache = new Map();

/**
 * P153/P32：只读事件文件 → `Map<会话 id, { at, stage, project }>`。
 * - 同一会话多条只留 at 最大的那条（返工后又收工 / 再唤醒，取最后一次）；
 * - 只解析尾部 IDLE_EVENT_TAIL_BYTES 里、且 at 落在最近 windowMs 内的行，更早的丢；
 * - 坏行跳过、读不到给空表：调用方按「没有事件」处理，页面维持原样，不编时间；
 * - 按「路径 + mtime + size」缓存：路由被轮询，文件没变就不重复读盘。
 */
function recentEventMap(target, options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0 ? options.windowMs : IDLE_EVENT_WINDOW_MS;
  const floor = nowMs - windowMs;
  let stamp = '';
  try {
    const stat = fs.statSync(target);
    stamp = `${stat.mtimeMs}:${stat.size}`;
  } catch {
    eventFileCache.delete(target);
    return new Map();
  }
  const cached = eventFileCache.get(target);
  let items;
  if (cached !== undefined && cached.stamp === stamp) {
    items = cached.items;
  } else {
    items = parseIdleEvents(readTailText(target));
    eventFileCache.set(target, { stamp, items });
  }
  const map = new Map();
  for (const item of items) {
    const at = nonEmpty(item.at);
    const time = Date.parse(at);
    if (Number.isNaN(time) || time < floor) continue;
    const sessionId = nonEmpty(item.sessionId);
    if (sessionId === '') continue;
    const previous = map.get(sessionId);
    // 「取最后一次」按时间值比（同一会话可能混着 Z 与 +08:00 两种写法）。
    if (previous !== undefined && !(time > Date.parse(previous.at))) continue;
    map.set(sessionId, { at, stage: nonEmpty(item.stage), project: nonEmpty(item.project) });
  }
  return map;
}

/**
 * P153：只读收工事件 → `Map<会话 id, { at, stage, project }>`。
 * @param file 事件文件路径（空串按 DSH_HOME 现算）
 * @param options.now 时间基准（毫秒，单测注入）
 * @param options.windowMs 只认最近多久（缺省 24 小时）
 * @returns {Map<string, { at: string, stage: string, project: string }>}
 */
export function recentIdleMap(file, options = {}) {
  const target = nonEmpty(file) === '' ? idleEventFileOf('') : nonEmpty(file);
  return recentEventMap(target, options);
}

/**
 * P32：只读开工事件 → `Map<会话 id, { at, stage, project }>`。
 * 解析、时间窗与缓存口径与 recentIdleMap 相同（同一份尾部读取与坏行容错）。
 * @param file 事件文件路径（空串按 DSH_HOME 现算）
 * @param options.now 时间基准（毫秒，单测注入）
 * @param options.windowMs 只认最近多久（缺省 24 小时）
 */
export function recentRunningMap(file, options = {}) {
  const target = nonEmpty(file) === '' ? runningEventFileOf('', '') : nonEmpty(file);
  return recentEventMap(target, options);
}

/**
 * P32：把最后一次开工晚于最后一次收工的会话从收工表里去掉（运行中压过旧收工）。
 * 没有开工事件、开工不晚于收工、开工表里没有该会话时，收工表原样保留。
 * @param idleMap recentIdleMap() 的结果
 * @param runningMap recentRunningMap() 的结果
 */
function effectiveIdleMap(idleMap, runningMap) {
  if (!(idleMap instanceof Map) || idleMap.size === 0) return idleMap;
  if (!(runningMap instanceof Map) || runningMap.size === 0) return idleMap;
  let changed = false;
  const result = new Map();
  for (const [sessionId, idle] of idleMap) {
    const running = runningMap.get(sessionId);
    if (running !== undefined) {
      const idleMs = Date.parse(nonEmpty(idle?.at));
      const runningMs = Date.parse(nonEmpty(running?.at));
      if (Number.isFinite(idleMs) && Number.isFinite(runningMs) && runningMs > idleMs) {
        changed = true;
        continue;
      }
    }
    result.set(sessionId, idle);
  }
  return changed ? result : idleMap;
}

/**
 * P153：这条环节「已收工」的收工时刻（没收到工就是空串）。
 * 三个条件全中才算：状态还在跑（已发 / 进行中）、登记了员工窗口、该窗最后一次收工晚于最近动作。
 * 最近动作为空时按「派单后就一直没动过」处理，收工即算；返工后最近动作变晚，就自动回到在跑。
 * @param stage 账本里的一条环节
 * @param idleMap recentIdleMap() 的结果
 */
function idleSinceOf(stage, idleMap) {
  if (!RUNNING_STATES.includes(nonEmpty(stage?.['状态']))) return '';
  const sessionId = nonEmpty(stage?.['员工窗口']);
  if (sessionId === '') return '';
  const at = nonEmpty(idleMap?.get?.(sessionId)?.at);
  if (at === '') return '';
  const atMs = Date.parse(at);
  if (Number.isNaN(atMs)) return '';
  const lastAction = nonEmpty(stage?.['最近动作']);
  if (lastAction !== '') {
    // 收工事件是 `...Z`、账本最近动作是 `...+08:00`，字符串比大小会比错，按时间值比。
    const lastMs = Date.parse(lastAction);
    // 最近动作认不出时间 → 判不了新旧，维持现状（按在跑），不编收工时刻。
    if (Number.isNaN(lastMs) || atMs <= lastMs) return '';
  }
  return at;
}

/**
 * P153：状态点文案。有环节已收工待验收就写「有环节待验收」，不再写「有环节在跑」；
 * 没有收工事件时口径与原来一字不差。
 * @param dot dotOf() 算出来的点色
 * @param idlePending 已收工、待验收的环节数
 */
function dotTextOf(dot, idlePending) {
  if (dot === '') return '';
  if (dot === 'run' && Number(idlePending) > 0) return DOT_TEXT_PENDING;
  return DOT_TEXT[dot] ?? '';
}

/** 读账本三件套并算出看板模型。 */
function buildModel(ledgerFile, options = {}) {
  const cache = options.cache !== null && typeof options.cache === 'object' ? options.cache : null;
  const base = path.dirname(ledgerFile);
  // P300：优先以共享现状 state 为事实源（现状.json 新鲜则读它；缺失/过期时允许不写盘的 --json 内存快照）。
  const stateResult = ensureState({
    ledgerDir: base,
    root: nonEmpty(options.projectRoot) || nonEmpty(options.root),
    registryFile: nonEmpty(options.registryFile),
    allowRefresh: options.allowStateRefresh !== false,
    cache,
  });
  const state = stateResult.ok === true ? stateResult.state : null;
  const ledgerRead = state !== null
    ? { done: true, value: state.ledger }
    : cachedReadJson(cache, ledgerFile);
  if (!ledgerRead.done) return { ok: false, reason: ledgerRead.reason, ledgerFile };
  const ledger = ledgerRead.value;
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
    return { ok: false, reason: `账本不是对象：${ledgerFile}`, ledgerFile };
  }
  const debtFile = path.join(base, '挂账.json');
  const decisionFile = path.join(base, '决策.json');
  const requirementsFile = path.join(base, REQUIREMENTS_NAME);
  const debtsRead = state !== null
    ? stateReadShape(state, '挂账.json', state.debts.items, '挂账.json', true)
    : cachedReadJson(cache, debtFile);
  const decisionsRead = state !== null
    ? stateReadShape(state, '决策.json', state.decisions.items, '决策.json', true)
    : cachedReadJson(cache, decisionFile);
  const requirementsRead = (() => {
    if (state === null) return readRequirements(requirementsFile);
    const readStatus = nonEmpty(state.requirements?.read) || 'missing';
    if (readStatus === 'broken') {
      return {
        ok: false,
        reason: `${REQUIREMENTS_NAME} 读不到或已损坏（文件状态=broken）`,
        list: [],
        fileStatus: 'broken',
      };
    }
    return {
      ok: true,
      reason: '',
      list: Array.isArray(state.requirements.items) ? state.requirements.items : [],
      fileStatus: readStatus === 'missing' ? 'missing' : 'ok',
    };
  })();
  // P137：环节流水单独读一份，读不到时页面照常渲染，只在时间线位置写「读不到流水」。
  const eventsFile = path.join(base, EVENTS_NAME);
  const eventsRead = (() => {
    if (state === null) return readEvents(eventsFile);
    const info = state.stageEvents ?? {};
    return {
      ok: info.ok === true,
      reason: nonEmpty(info.reason),
      events: Array.isArray(info.items) ? info.items : [],
      badLines: Number.isFinite(info.badLines) ? info.badLines : 0,
    };
  })();
  const timeline = {
    ok: eventsRead.ok,
    reason: eventsRead.reason,
    badLines: eventsRead.badLines,
    file: eventsFile,
    byId: eventsByStage(eventsRead.events),
  };
  // P165：进度检查点只读不写；读态与合法行原样带下去，派生「回看」时再用。
  const checkpointsFile = path.join(base, CHECKPOINTS_NAME);
  const checkpointsRead = (() => {
    if (state === null) return readCheckpoints(checkpointsFile);
    const info = state.checkpoints ?? {};
    return {
      ok: info.ok === true,
      reason: nonEmpty(info.reason),
      rows: Array.isArray(info.rows) ? info.rows : [],
      badLines: Number.isFinite(info.badLines) ? info.badLines : 0,
      file: checkpointsFile,
    };
  })();
  // P227：计划只读；缺失/坏 JSON/非数组按空计划，不抛、不影响账本与其它文件。
  const planFile = path.join(base, PLAN_NAME);
  const planRead = cachedReadJson(cache, planFile);
  const goalTreeNow = () => {
    const key = goalTreePathForLedger(ledgerFile);
    if (cache !== null && cache.goalTrees instanceof Map && cache.goalTrees.has(key)) {
      return cache.goalTrees.get(key);
    }
    let loaded;
    if (state === null) {
      loaded = loadGoalTree(key);
    } else {
      loaded = goalTreeFromState(state, { file: key });
    }
    if (cache !== null && cache.goalTrees instanceof Map) cache.goalTrees.set(key, loaded);
    return loaded;
  };
  let goalNumberMap = new Map();
  if (planRead.done && Array.isArray(planRead.value) && planRead.value.length > 0) {
    try {
      const goalTree = goalTreeNow();
      goalNumberMap = new Map(goalTree.goals.map(goal => [goal.internalId, goal.number]));
    } catch {
      goalNumberMap = new Map();
    }
  }
  const planItems = normalizePlanItems(planRead.done ? planRead.value : [], goalNumberMap);
  // 读不到 / 结构不对都算「读不到」：不折成空数组，免得渲染层再翻译成「没有待处理」。
  const debts = listReadState(debtsRead, '挂账.json');
  const decisions = listReadState(decisionsRead, '决策.json');
  const reads = {
    账本: { ok: true, reason: '' },
    挂账: { ok: debts.ok, reason: debts.reason },
    决策: { ok: decisions.ok, reason: decisions.reason },
    要求: { ok: requirementsRead.ok, reason: requirementsRead.reason },
  };
  // P153/P32：收工与开工事件只读（不改账本、不改状态）；最后一次开工晚于最后一次收工的会话按在跑算，
  // 再收工后又回到收工表，下游以同一份 idleMap 判定已收工/待验收。
  const idleEventFile = idleEventFileOf(options.idleEventFile);
  const runningEventFile = runningEventFileOf(options.runningEventFile, idleEventFile);
  const idleMap = effectiveIdleMap(recentIdleMap(idleEventFile), recentRunningMap(runningEventFile));

  const stages = (Array.isArray(ledger['环节']) ? ledger['环节'] : [])
    .filter(stage => stage !== null && typeof stage === 'object' && !Array.isArray(stage))
    .map(stage => ({ ...stage }))
    .sort((a, b) => stageOrder(a) - stageOrder(b) || String(a.id).localeCompare(String(b.id)));

  // P153：会话 → 最后一次收工时刻（同一扇窗登记了多条环节时，只要有一条已收工，这扇窗就算待验收）。
  const idleBySession = new Map();
  for (const stage of stages) {
    const since = idleSinceOf(stage, idleMap);
    if (since === '') continue;
    const sessionId = nonEmpty(stage['员工窗口']);
    if (sessionId === '') continue;
    const previous = nonEmpty(idleBySession.get(sessionId));
    if (previous === '' || since > previous) idleBySession.set(sessionId, since);
  }

  const total = stages.length;
  const passed = stages.filter(stage => stage['状态'] === 'pass').length;
  // P317：有条件通过是已结束的通过态，状态点与整体指示按已通过计入（筛选分组口径不变）。
  const conditional = stages.filter(stage => stage['状态'] === 'conditional').length;
  // 「作废」是终态：还是明细里的一行（总数照算），但不算在跑、不算待验收、不算失败。
  const voided = stages.filter(stage => stage['状态'] === VOID_STATE).length;
  const awaiting = stages.filter(stage => stage['状态'] === '待验收').length;
  const rejected = stages.filter(stage => stage['状态'] === 'reject').length;
  const openDebts = debts.ok
    ? debts.list.filter(debt => debt !== null && typeof debt === 'object' && nonEmpty(debt['状态']) === '未清')
    : [];
  const running = stages.filter(stage => stage['状态'] !== 'pass' && stage['状态'] !== VOID_STATE);
  let current = null;
  for (const stage of running) {
    if (current === null || String(stage['最近动作'] ?? '') > String(current['最近动作'] ?? '')) current = stage;
  }
  const currentId = current === null ? null : current.id;
  const active = total - voided;
  const pct = active === 0 ? (total === 0 ? 0 : 100) : Math.round((100 * passed) / active);
  const controller = ledger['总控'] !== null && typeof ledger['总控'] === 'object' ? ledger['总控'] : {};
  // P142：总览要的两组数——主控是谁 + 主控最后动过是什么时候；在跑的员工（只认「已发」「进行中」）。
  const controllerSessionId = orchestratorIdOfLedger(ledger);
  const runningRows = stages
    .filter(stage => RUNNING_STATES.includes(nonEmpty(stage['状态'])))
    .map(stage => {
      const idleSince = idleSinceOf(stage, idleMap);
      return {
        id: String(stage.id ?? ''),
        name: nonEmpty(stage['名称'] ?? stage.name),
        state: nonEmpty(stage['状态']),
        window: nonEmpty(stage['员工窗口']),
        openedAt: nonEmpty(stage['开窗时间']),
        lastAction: nonEmpty(stage['最近动作']),
        // P153：新加的两个字段，旧字段一个没动。idleSince 非空 = 已收工待验收。
        idleSince,
        待验收: idleSince !== '',
      };
    })
    .sort((a, b) => String(b.lastAction).localeCompare(String(a.lastAction)) || a.id.localeCompare(b.id));
  // P153：已收工待验收的环节数（只给显示用：不画转圈、文案换「待验收 · 已收工 N 分钟」）。
  const idlePending = runningRows.filter(row => row['待验收'] === true).length;
  // 主控最近动作：优先取环节流水里 by=总控会话 的最后一条；流水读不到就退回「账本里最新的一条最近动作」。
  const controllerLastAction = (() => {
    let latest = '';
    if (controllerSessionId !== '') {
      for (const list of timeline.byId.values()) {
        for (const item of list) {
          if (nonEmpty(item?.by) !== controllerSessionId) continue;
          const at = nonEmpty(item?.at);
          if (at > latest) latest = at;
        }
      }
    }
    if (latest !== '') return latest;
    for (const stage of stages) {
      const at = nonEmpty(stage['最近动作']);
      if (at > latest) latest = at;
    }
    return latest;
  })();
  // P135：侧栏会话行的状态点账——只列登记了员工窗的环节，一行一个会话（同一会话只留第一条）。
  const seenSessions = new Set();
  const sessions = [];
  for (const stage of stages) {
    const sessionId = nonEmpty(stage['员工窗口']);
    if (sessionId === '' || seenSessions.has(sessionId)) continue;
    seenSessions.add(sessionId);
    const state = nonEmpty(stage['状态']) || '未发';
    const idleSince = nonEmpty(idleBySession.get(sessionId));
    sessions.push({
      sessionId,
      id: String(stage.id ?? ''),
      name: nonEmpty(stage['名称'] ?? stage.name),
      状态: state,
      dot: dotOfState(state),
      // P153：新字段——已收工的会话在侧栏算「有环节待验收」，不算「有环节在跑」；
      // 旧字段（状态 / dot）一个没动，认不得新字段的调用方照旧。
      idleSince,
      待验收: idleSince !== '',
      dotText: idleSince === '' ? '' : DOT_TEXT_PENDING,
    });
  }
  // P165：回看用同一个 generatedAt 当「现在」，相对时间、30 分钟阈值都按它算。
  const generatedAt = new Date();
  const recap = buildRecap(stages, eventsRead.events, checkpointsRead, current, idleMap, generatedAt.getTime(), planItems);
  // P184 G-3：只在流程视图读取唯一只读摘要；关闭、无记录、坏记录或无权限时整段不显示。
  let git = null;
  if (options.collectGit === true) {
    try {
      git = readGitSummary({
        projectRoot: nonEmpty(options.projectRoot),
        recordFile: path.join(base, 'Git记录.json'),
        settingsFile: nonEmpty(options.gitSettingsFile) || undefined,
        runGit: typeof options.gitRunner === 'function' ? options.gitRunner : undefined,
      });
    } catch {
      git = null;
    }
  }

  // P210：要求条目带 短规则 / 受众 / 短规则字数，模型带总字数与缺口读数；只加数据，前端渲染另单。
  // P298：统计/缺口/预算/文件状态改与 evaluateRequirements 同源（按生效逐条缺口），保留兼容字段并标注口径。
  const requirements = [...requirementsRead.list].sort(compareRequirements).map(withRequirementShortFields);
  let requirementGoals = [];
  try {
    const requirementGoalTree = goalTreeNow();
    requirementGoals = requirementGoalTree.available === true ? requirementGoalTree.goals : [];
  } catch {
    requirementGoals = [];
  }
  const requirementPlanInput = planRead.done && Array.isArray(planRead.value) ? planRead.value : [];
  const requirementDebtInput = debts.ok ? debts.list : [];
  // P303（G13 #07/#08）：共用待处理投影（与提示/全景同一份纯函数）；只按显式 关联目标 与正式目标分类。
  const debtProjection = projectDebts({
    debts: requirementDebtInput,
    goals: requirementGoals.map(goal => ({
      id: nonEmpty(goal.internalId) || nonEmpty(goal.id),
      status: nonEmpty(goal.status),
      source: nonEmpty(goal.source),
    })),
  });
  const requirementBudgetInputs = {
    goals: requirementGoals, ledger, plans: requirementPlanInput, debts: requirementDebtInput,
  };
  const requirementEval = requirementEvaluationOf(requirementsRead.list, requirementsRead.fileStatus, requirementBudgetInputs);
  const requirementForecast = requirementForecastOf(
    requirementsRead.list, ledger, requirementGoals, requirementsRead.fileStatus,
    { plans: requirementPlanInput, debts: requirementDebtInput },
  );
  return {
    ok: true,
    ledgerFile,
    debtFile,
    decisionFile,
    requirementsFile,
    eventsFile,
    idleEventFile,
    runningEventFile,
    checkpointsFile,
    checkpointsRead,
    planFile,
    plans: planItems,
    planGroups: recap.planGroups,
    nextPlan: recap.nextPlan,
    timeline,
    debtsReadable: debts.ok,
    decisionsReadable: decisions.ok,
    requirementsReadable: requirementsRead.ok,
    reads,
    recentDecisions: decisions.ok ? decisions.list.slice(-5).reverse() : [],
    requirements,
    requirementShortTotal: requirementEval.total,
    requirementShortActiveTotal: requirementEval.activeTotal,
    requirementShortActiveCount: requirementEval.activeCount,
    requirementShortMissing: requirementEval.missingShortRule,
    requirementAudienceMissing: requirementEval.missingAudience,
    // P298：同源评估读数（文件状态/缺口明细/关键缺口/预算）与预测注入（按受众/按环节窗上下文）。
    requirementFileStatus: requirementEval.evaluated.fileStatus,
    requirementFileReadable: requirementEval.evaluated.fileStatus === 'ok' || requirementEval.evaluated.fileStatus === 'missing',
    requirementGaps: requirementEval.evaluated.gaps,
    requirementCriticalGaps: requirementEval.evaluated.criticalGaps,
    requirementBudget: requirementEval.evaluated.budget,
    requirementForecast,
    ledger,
    stages,
    total,
    passed,
    conditional,
    voided,
    awaiting,
    rejected,
    active,
    // P153：已收工的环节已经不在跑（只等验收），从「在跑」里扣掉。
    runningCount: running.length - idlePending,
    idlePending,
    pct,
    openDebts,
    allDebts: debts.ok ? debts.list : [],
    debtProjection,
    allDecisions: decisions.ok ? decisions.list : [],
    current,
    currentId,
    // P142：总览用的两组数（旧键一个没动）。
    controllerSessionId,
    controllerLastAction,
    running: runningRows,
    sessions,
    controller,
    project: nonEmpty(ledger['工程']) || path.basename(base),
    batch: nonEmpty(ledger['批次']),
    round: controller['接手轮次'],
    recap,
    generatedAt,
    git,
    // P300：state 为事实源时的只读投影读数（供全景 bundle 直接复用，不重复业务计算）。
    stateFacts: state === null
      ? null
      : {
        inputHash: state.inputHash,
        goalProjections: Object.fromEntries(
          (Array.isArray(state.goals?.ordered) ? state.goals.ordered : [])
            .map(goal => [goal.id, goal.projection]),
        ),
        debtCounts: state.debts?.counts ?? null,
        stageCounts: state.stages?.counts ?? null,
        requirementTotals: state.requirements?.totals ?? null,
      },
  };
}

/** 模型摘要（JSON 格式与按钮提示共用）。 */
function summaryOf(model, how, project) {
  // P135：看板按钮上那个状态点；判断口径与页面上同一个纯函数（dotOf）。
  const dot = dotOf({
    总数: model.total,
    已通过: model.passed,
    有条件通过: model.conditional,
    打回: model.rejected,
    待验收: model.awaiting,
    作废: model.voided,
  });
  return {
    ok: true,
    project: {
      名: model.project,
      根: nonEmpty(project?.根),
      账本: nonEmpty(project?.账本) || model.ledgerFile,
    },
    projectName: model.project,
    batch: model.batch,
    round: model.round,
    passed: model.passed,
    total: model.total,
    pct: model.pct,
    counts: {
      总数: model.total,
      已通过: model.passed,
      有条件通过: model.conditional,
      在跑: model.runningCount,
      待验收: model.awaiting,
      打回: model.rejected,
      作废: model.voided,
    },
    dot,
    // P153：有环节已收工待验收时，点上的话改成「有环节待验收」；没有收工事件时与原来一字不差。
    dotText: dotTextOf(dot, model.idlePending),
    // P153：新键——已收工待验收的环节数（旧宿主不认新键也不受影响）。
    idlePending: model.idlePending,
    idleEventFile: model.idleEventFile,
    runningEventFile: model.runningEventFile,
    // P142：总览要的「主控是谁」「谁在跑」——加在摘要里，旧键一个不动（旧宿主不认新键也不受影响）。
    controller: {
      sessionId: model.controllerSessionId,
      round: model.round,
      lastAction: model.controllerLastAction,
    },
    running: model.running,
    sessions: model.sessions,
    openDebts: model.reads.挂账.ok ? model.openDebts.length : null,
    openDebtsReason: model.reads.挂账.reason,
    // P303：四类投影与逐条分类/可办（旧键一个不动；读不到挂账时投影为空计数，页面按 reads 显示读不到）。
    debtProjection: model.debtProjection ?? null,
    // P161：要求全量给命令行断言与页面数据用；要求.json 缺失时是空数组、可读。
    requirements: model.requirements,
    // P210：短规则总字数（全部要求 / 仅生效）与迁移缺口；旧摘要键一个不动。
    requirementShortTotal: model.requirementShortTotal ?? 0,
    requirementShortActiveTotal: model.requirementShortActiveTotal ?? 0,
    requirementShortActiveCount: model.requirementShortActiveCount ?? 0,
    requirementShortMissing: model.requirementShortMissing ?? 0,
    requirementAudienceMissing: model.requirementAudienceMissing ?? 0,
    requirementsReadable: model.requirementsReadable,
    requirementsReason: model.reads.要求.reason,
    requirementsFile: model.requirementsFile,
    // P298：同源评估与预测注入读数（旧字段一个不动；新增字段只读）。
    requirementFileStatus: model.requirementFileStatus,
    requirementFileReadable: model.requirementFileReadable,
    requirementGaps: model.requirementGaps ?? [],
    requirementCriticalGaps: model.requirementCriticalGaps ?? [],
    requirementBudget: model.requirementBudget ?? null,
    requirementForecast: model.requirementForecast ?? null,
    empty: model.total === 0,
    reads: model.reads,
    current: model.current === null
      ? null
      : { id: model.current.id, name: model.current['名称'] ?? model.current.name, state: model.current['状态'] ?? '未发' },
    // P165：回看四部分的同一份数据（现在 / 该留意 / 最近动态 / 自上次查看以来的 feed）。
    // 旧顶层键一个不删不改名；命令行断言读这里。
    recap: model.recap,
    ...(model.git?.ok === true && model.git?.available === true ? { git: model.git } : {}),
    ledgerFile: model.ledgerFile,
    how,
    generatedAt: model.generatedAt.toISOString(),
  };
}

/** 页面外壳样式（照看板-流程版，另加空状态 / 总览 / 归属行）。 */
const STYLE = `*{box-sizing:border-box}
body{margin:0;padding:18px 22px;font:14px/1.6 "Microsoft YaHei",system-ui,sans-serif;background:#f6f7f9;color:#111}
h1{font-size:19px;margin:0 0 2px}
.muted{color:#6b7280}
.mono{font-family:Consolas,monospace;font-size:12px}
.top{display:flex;flex-wrap:wrap;gap:26px;align-items:center;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 18px}
.top b{font-size:15px}
.owner{background:#111;color:#fff;border-radius:8px;padding:7px 14px;font-size:13px;margin-bottom:12px}
.owner i{color:#a5b4fc;font-style:normal}
.jump{cursor:pointer}
.jump:hover b{text-decoration:underline}
.jump:focus-visible{outline:2px solid #2563eb;outline-offset:2px;border-radius:6px}
.bar{height:10px;background:#e5e7eb;border-radius:6px;overflow:hidden;width:220px;margin-top:6px;display:flex}
.bar>i{display:block;height:100%;background:#1f9d55}
.seg-pass{background:#1f9d55}
.seg-await{background:#d98324}
.seg-reject{background:#dc2626}
.segtext{font-size:12px;color:#6b7280;margin-top:4px}
.filterbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;margin-top:12px}
.fbgroup{display:flex;flex-wrap:wrap;gap:6px}
.fb{height:26px;padding:0 10px;border:1px solid #d1d5db;border-radius:6px;background:#fff;color:#374151;font:13px/24px "Microsoft YaHei",system-ui,sans-serif;cursor:pointer}
.fb.on{border-color:#2563eb;background:rgba(37,99,235,0.10);color:#1d4ed8;font-weight:700}
.fbsearch{height:26px;flex:1 1 220px;min-width:180px;padding:0 10px;border:1px solid #d1d5db;border-radius:6px;font:13px/24px "Microsoft YaHei",system-ui,sans-serif}
.nomatch{color:#b45309;font-size:13px}
.mini{height:24px;padding:0 8px;margin-right:6px;border:1px solid #d1d5db;border-radius:6px;background:#fff;color:#111;font:12px/22px "Microsoft YaHei",system-ui,sans-serif;cursor:pointer}
.mini:disabled{color:#9ca3af;cursor:not-allowed}
td.ops{white-space:nowrap}
.badge{white-space:nowrap;display:inline-block}
td:nth-child(3){white-space:nowrap}
.section{margin-top:16px}
.section h2{font-size:15px;margin:0 0 8px}
.pipe{display:flex;gap:8px;flex-wrap:wrap;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px}
.chip{width:104px;border-radius:8px;overflow:hidden;background:#fff;transition:.15s}
.chip-top{height:20px;color:#fff;font:700 11px/20px Consolas,monospace;text-align:center;letter-spacing:.5px}
.chip-id{font-weight:700;padding:6px 8px 0;font-size:13px}
.chip-name{padding:0 8px;font-size:12px;color:#374151;min-height:32px}
.chip-state{padding:0 8px;font-size:12px;font-weight:700}
.chip-sub{padding:2px 8px 8px;font-size:11px;color:#9ca3af;font-family:Consolas,monospace}
.cur-card{margin-top:14px;background:#fff;border:2px solid #111;border-radius:10px;padding:14px 18px}
.cur-card.done{border-color:#1f9d55}
.cur-title{font-size:15px;font-weight:700;margin-bottom:10px}
.cur-grid{display:flex;flex-wrap:wrap;gap:26px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden}
th,td{padding:7px 10px;text-align:left;border-bottom:1px solid #f0f1f3;font-size:13px}
th{background:#fafafa;color:#374151;font-weight:600}
tr.cur{background:#fffbea}
.badge{color:#fff;border-radius:5px;padding:1px 7px;font-size:12px}
.git-note{margin-top:12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;font-size:13px;color:#334155}
.git-note b{color:#0f172a}
.git-note .git-recent,.git-note .git-pending{margin-top:2px;color:#475569}
.git-badge{display:inline-block;margin-top:4px;padding:1px 6px;border:1px solid #cbd5e1;border-radius:5px;background:#f8fafc;color:#334155;font-size:11px;white-space:nowrap}
.cols{display:flex;gap:16px;flex-wrap:wrap}
.col{flex:1 1 380px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:12px 16px}
.col h2{font-size:14px;margin:0 0 8px}
ul{margin:0;padding-left:18px}
li{margin:4px 0}
.foot{margin-top:14px;color:#9ca3af;font-size:12px}
.err{background:#fff;border:2px solid #dc2626;border-radius:10px;padding:16px 20px}
.err h1{color:#b91c1c}
.err code{background:#f3f4f6;border-radius:4px;padding:1px 5px;font-family:Consolas,monospace;font-size:12px}
.empty{background:#fff;border:2px solid #d97706;border-radius:10px;padding:16px 20px}
.empty h1{color:#b45309;margin-bottom:6px}
.empty .why{font-size:14px;margin:0 0 8px}
.empty ol{margin:6px 0 0;padding-left:22px}
.empty li{margin:5px 0}
.empty code{background:#f3f4f6;border-radius:4px;padding:1px 5px;font-family:Consolas,monospace;font-size:12px}
.board-warn{background:#fff7ed;border:1px solid #fdba74;color:#9a3412;border-radius:8px;padding:8px 12px;margin-top:12px;font-size:13px}
.cur-card.empty-stages{border-color:#d97706}
.cur-card.empty-stages .cur-title{color:#b45309}
details{background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:10px 14px;margin:0 0 10px}
summary{cursor:pointer;font-size:14px;color:#374151}
summary b{font-size:15px;color:#111}
details[open] summary{margin-bottom:10px}
details[data-board-fold]>summary>h2{display:inline;margin:0}
details[data-board-fold]>summary{user-select:none}
.cols>details.col{min-width:0}
.subcols{display:flex;gap:16px;flex-wrap:wrap}
.subcol{flex:1 1 240px;min-width:0}
.subcol h3{font-size:13px;color:#374151;margin:0 0 6px}
.reqlist{list-style:none;padding-left:0;margin:0}
.reqlist>li{margin:0;padding:7px 0;border-top:1px solid #f0f1f3}
.reqlist>li:first-child{border-top:0;padding-top:0}
.req-head{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.req-state{font-size:12px;line-height:18px;border-radius:5px;padding:0 6px;background:#eef2ff;color:#3730a3;white-space:nowrap}
.req-state[data-req-state="停用"]{background:#f3f4f6;color:#4b5563}
.req-state[data-req-state="已被取代"]{background:#fef3c7;color:#92400e}
.req-strength{font-size:12px;color:#374151;background:#f9fafb;border:1px solid #e5e7eb;border-radius:5px;padding:0 6px;white-space:nowrap}
.req-body{margin-top:3px;word-break:break-word}
.req-extra{font-size:12px;margin-top:2px}
.req-toggle{font:12px/20px "Microsoft YaHei",system-ui,sans-serif;height:22px;padding:0 8px;border:1px solid #d1d5db;border-radius:6px;background:#fff;cursor:pointer}
.req-toggle:hover{border-color:#2563eb;color:#1d4ed8}
.req-toggle:disabled{color:#9ca3af;cursor:not-allowed}
.req-note{font-size:12px;min-height:1em;margin:8px 0 0}
.req-note.err{color:#b91c1c}
a.btn{display:inline-block;border:1px solid #d1d5db;border-radius:8px;padding:3px 10px;color:#111;text-decoration:none;background:#fff;font-size:13px}
.chip.chip-link{cursor:pointer}
.chip.chip-link:hover{box-shadow:0 6px 16px rgba(17,24,39,0.18)}
.chip.chip-link:focus-visible{outline:2px solid #2563eb;outline-offset:2px}
.chip.chip-off{opacity:0.55;cursor:default}
.toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:80%;background:#111;color:#fff;border-radius:8px;padding:8px 14px;font-size:13px;line-height:1.5;opacity:0;transition:opacity .18s;pointer-events:none;z-index:9}
.toast.show{opacity:1}
.reviewbox{display:flex;flex-direction:column;gap:6px;max-width:420px}
.reviewbox .btn{cursor:pointer;font:13px/1.6 "Microsoft YaHei",system-ui,sans-serif}
.review-note{font-size:12px;line-height:1.5;word-break:break-all;min-height:1em}
.review-note.err{color:#b91c1c}
.queuebox{position:relative;flex:0 0 auto;border:0;background:transparent;border-radius:0;padding:0;margin:0}
.queuebox>summary{font-size:13px;color:#374151;white-space:nowrap;padding:2px 8px;border:1px solid #d1d5db;border-radius:8px;background:#fff;list-style:none;cursor:pointer}
.queuebox>summary::-webkit-details-marker{display:none}
.queuebox>summary::before{content:"▸ ";color:#9ca3af}
.queuebox[open]>summary::before{content:"▾ "}
.queuebox[open]>summary{border-color:#9ca3af;margin-bottom:0}
.queuebox[data-queue-state="fail"]>summary{color:#b45309;border-color:#fdba74;background:#fff7ed}
.qlist{position:absolute;top:calc(100% + 6px);right:0;z-index:6;width:360px;max-width:min(360px,70vw);max-height:220px;overflow:auto;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;font-size:12px;line-height:1.7;white-space:normal;box-shadow:0 8px 20px rgba(17,24,39,0.14)}
.qlist ul{padding-left:16px}
.qlist .qitem{margin:2px 0}
.qlist .qfail{color:#b45309;margin:0}
.qlist .qempty{color:#9ca3af;margin:0}
td.tlcell{vertical-align:top}
details.tl{border:0;background:transparent;border-radius:0;padding:0;margin:0}
details.tl>summary{font-size:12px;color:#2563eb;cursor:pointer;white-space:nowrap}
details.tl[open]>summary{margin-bottom:4px}
details.tl>ul{padding-left:16px;margin:0}
details.tl>ul>li{font-size:12px;margin:2px 0}
.recap{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px 20px;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:14px 16px;margin-top:12px}
.recap-part{min-width:0}
.recap-part h3{font-size:14px;margin:0 0 8px;color:#111}
.recap-line{margin:3px 0;word-break:break-word}
.recap-chip{display:inline-block;font-size:12px;line-height:18px;border-radius:5px;padding:0 6px;background:#eef2ff;color:#1d4ed8;white-space:nowrap}
.recap-at{color:#374151}
.recap-phase,.recap-next,.recap-blocker,.recap-summary{margin:3px 0;font-size:13px;word-break:break-word}
.recap-blocker{color:#b45309}
.recap-readfail{color:#b45309;font-size:13px;word-break:break-word}
.recap-none{color:#6b7280;font-size:13px;margin-top:4px}
.recap-list{margin:0;padding-left:18px;font-size:13px}
.recap-list li{margin:3px 0;word-break:break-word}
`;

/** HTML 头 + 样式；可选项目标识供折叠脚本按项目隔离。 */
function htmlShell(title, body, projectKey = '') {
  const projectAttr = nonEmpty(projectKey) === '' ? '' : ` data-board-project-key="${e(projectKey)}"`;
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>${e(title)}</title>
<style>${STYLE}</style></head><body${projectAttr}>
${body}
</body></html>`;
}

/** 把参数原样拼回查询串（保留 sessionId / cwd / ledger，换 view 用）。 */
function queryOf(params, overrides) {
  const merged = new URLSearchParams();
  for (const key of ['sessionId', 'cwd', 'ledger']) {
    const value = nonEmpty(params.get(key));
    if (value !== '') merged.set(key, value);
  }
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (value === null || value === undefined || value === '') merged.delete(key);
    else merged.set(key, String(value));
  }
  const text = merged.toString();
  if (text !== '') return `?${text}`;
  // 没有任何保留参数时也要给出一个「空查询」，否则 href="" 会把 view=all 又带回去。
  return '?';
}

/**
 * 「生成复盘」按钮要请求的地址（P137）：在原来的查询串上补 `op=review` 与 `ledger=<账本>`，
 * 去掉 view / format，服务端就能定位到同一本账。
 */
function reviewHrefOf(request, ledgerFile) {
  const params = new URL(request.url).searchParams;
  return queryOf(params, { op: 'review', view: null, format: null, ledger: nonEmpty(ledgerFile) });
}

/** 错误页：可读的原因 + 账本位置 + 修复提示。 */
function errorPage(reason, detail) {
  const lines = [];
  lines.push('<div class="err">');
  lines.push('<h1>看板 · 暂时打不开</h1>');
  lines.push(`<p><b>原因：</b>${e(reason)}</p>`);
  if (detail !== undefined && detail !== '') lines.push(`<p class="muted mono">${e(detail)}</p>`);
  lines.push('<p>看板只读「账本三件套」：<code>账本.json</code>（环节）、<code>挂账.json</code>（待处理）、<code>决策.json</code>（口径）。</p>');
  lines.push('<p>检查登记表 <code>指挥项目.json</code> 里该工程的 <code>账本</code> 路径是否指向真实存在的文件；改完刷新本页即可。</p>');
  lines.push('</div>');
  return htmlShell('看板 · 暂时打不开', lines.join('\n'));
}

/** 四种空状态：一页一态，文案 + 下一步动作。 */
function statePage(state, allHref) {
  const reason = state.reason;
  const preset = {
    [STATE.unbound]: {
      why: '这个请求没有可用的会话工作目录，看板不知道你在哪个工程，所以什么都不显示（不猜任何一个项目）。',
      steps: [
        '在会话标题那一行点「看板」按钮 —— 按钮会带上本会话 id，看板据此认出工程。',
        `命令行断言可直接给工程根：<code>${e('/api/p2-board?cwd=<工程根>')}</code>（把 &lt;工程根&gt; 换成本机工程目录）。`,
        `想看登记表里所有工程：<a class="btn" href="${e(allHref)}">全部项目</a>。`,
      ],
      foot: '没有会话上下文就是这一页，看板不猜任何一个项目。',
    },
    [STATE.unregistered]: {
      why: '这个文件夹不属于登记表里的任何项目，看板不会拿别的项目的账来顶。',
      steps: [
        '把这个工程登记进 <code>指挥项目.json</code> 的「项目」数组（写「名」「根」「账本」三条）。',
        '或者在这个工程自己的窗口里打开看板 —— 只要目录登记过，就会自动对上。',
        `看已登记的工程：<a class="btn" href="${e(allHref)}">全部项目</a>。`,
      ],
      foot: '登记表改完刷新本页即可，不用重启宿主。',
    },
    [STATE.switchOff]: {
      why: '项目对上了，但账本里这个工程的总控不是本会话 —— 按账本口径，指挥没开在你这个窗口。',
      steps: [
        '在总控窗里打开看板；或点输入框上的「指挥」开关接管本工程（本会话会被写进账本 总控.sessionId）。',
        '看板不再读 <code>指挥开关.json</code> 判开没开：那个文件只留员工窗「汇报」的界面状态。',
        '接管完刷新本页即可，不用重启宿主。',
      ],
      foot: '这一页只说明「账本里的总控不是本会话」，不代表账本有问题。',
    },
    [STATE.noLedger]: {
      why: '项目对上了，但账本文件读不到 —— 没有账可看。',
      steps: [
        '核对 <code>指挥项目.json</code> 里该项目的「账本」是不是指向真实存在的 <code>账本.json</code>。',
        '账本由 <code>记账.py</code> 写；新工程先用 <code>记账.py</code> 建账，再看板。',
        `看其它工程：<a class="btn" href="${e(allHref)}">全部项目</a>。`,
      ],
      foot: '具体原因写在上面那行小字里；这一页说的是「账本打不开」，不是「账本里没有环节」。',
    },
  };
  const hit = preset[reason] ?? {
    why: '看板取不到这个工程的数据。',
    steps: ['核对登记表 <code>指挥项目.json</code>，改完刷新本页。'],
    foot: '',
  };

  const lines = [];
  lines.push(`<div class="owner">当前项目：无<i>（${e(reason)}｜${e(state.cwd === '' ? '请求没有 cwd' : `cwd ${state.cwd}`)}）</i></div>`);
  lines.push('<div class="empty">');
  lines.push(`<h1>看板 · ${e(reason)}</h1>`);
  lines.push(`<p class="why">${hit.why}</p>`);
  if (nonEmpty(state.detail) !== '') lines.push(`<p class="muted mono">${e(state.detail)}</p>`);
  lines.push('<p><b>下一步：</b></p>');
  lines.push(`<ol>${hit.steps.map(step => `<li>${step}</li>`).join('')}</ol>`);
  if (nonEmpty(hit.foot) !== '') lines.push(`<p class="foot">${hit.foot}</p>`);
  lines.push('</div>');
  return htmlShell(`看板 · ${reason}`, lines.join('\n'));
}

/**
 * 环节明细表（正常页与总览共用）。
 *
 * P135：
 * - 每行带 `data-dsh-board-row` + `data-stage-state`（筛选组）+ `data-stage-search`（编号/名称/会话 id 的小写串），
 *   页面内联脚本据此就地过滤，不用重新取数；
 * - 每行末尾「操作」列两颗小按钮：「打开会话」复用 `data-jump-session`（与头部总控会话同一条跳转），
 *   「复制会话 id」带 `data-copy-session`（`navigator.clipboard`，复制后一秒内换成「已复制」）；
 * - 没登记员工窗的环节：两颗按钮都 `disabled`，不带会话 id 属性，点了不会有任何动作。
 * P137：每行末尾再多一列「流水」——一个 `<details>` 折叠，点开显示该环节最近 20 条事件
 * （时间、from → to、人、备注）；没有事件写「暂无流水」，流水读不到写「读不到流水」。
 * 六个原有的列一个字没动，操作列仍在最后。
 */
function stageTable(model) {
  // P141：谁改的靠这两个口径认——账本总控 = 总控，登记过的员工窗 = 员工，其余写短会话号。
  const who = {
    controller: nonEmpty(model?.controller?.sessionId),
    employees: new Set((Array.isArray(model?.stages) ? model.stages : [])
      .map(stage => nonEmpty(stage?.['员工窗口']))
      .filter(sessionId => sessionId !== '')),
  };
  const rows = model.stages.map(stage => {
    const [color, label] = stateOf(stage);
    const sid = nonEmpty(stage['员工窗口']);
    const openButton = sid === ''
      ? '<button type="button" class="mini" data-open-session="" data-none="1" disabled title="该环节没登记员工窗口">打开会话</button>'
      : `<button type="button" class="mini" data-open-session="" data-jump-session="${e(sid)}" data-none="0" title="打开该环节的会话窗口">打开会话</button>`;
    const copyButton = sid === ''
      ? '<button type="button" class="mini" data-copy-session="" data-copy-disabled="1" disabled title="该环节没登记员工窗口">复制会话 id</button>'
      : `<button type="button" class="mini" data-copy-session="${e(sid)}" title="复制该环节的会话 id">复制会话 id</button>`;
    return `<tr data-dsh-board-row="" data-stage-id="${e(stage.id)}" data-stage-state="${stageGroupOf(stage)}" data-stage-search="${e(stageSearchText(stage))}"${stage.id === model.currentId ? ' class="cur"' : ''}>`
      + `<td>${e(stage.id)}</td><td>${e(stage['名称'] ?? stage.name)}</td>`
      + `<td><span class="badge" style="background:${color}">${e(label)}</span>${gitStageBadge(model, stage.id)}</td>`
      + `<td>${e(stage['退回次数'] ?? stage['退回'] ?? 0)}</td>`
      + `<td>${e(shortSid(stage['员工窗口']))}</td>`
      + `<td class="mono">${e(shortTime(stage['最近动作']))}</td>`
      + `<td class="tlcell">${timelineCell(stage, model.timeline, who)}</td>`
      + `<td class="ops">${openButton}${copyButton}</td></tr>`;
  }).join('');
  return `<table><thead><tr><th>编号</th><th>名称</th><th>状态</th><th>退回</th><th>员工窗</th><th>最近动作</th><th>变更记录</th><th>操作</th></tr></thead>`
    + `<tbody>${rows}</tbody></table>`;
}

/** P184 G-3：环节行内的只读验收短哈希徽标；仅有效摘要里有该环节已验收提交时出现。 */
function gitStageBadge(model, stageId) {
  const git = model?.git;
  if (git?.ok !== true || git?.available !== true) return '';
  const id = String(stageId ?? '');
  const entry = git.acceptedByStage !== null && typeof git.acceptedByStage === 'object'
    ? git.acceptedByStage[id]
    : null;
  const short = nonEmpty(entry?.short);
  if (short === '') return '';
  return `<div class="git-badge" data-git-badge="${e(short)}" data-git-stage="${e(id)}" title="只读：环节 ${e(id)} 的验收提交短哈希">Git 验收 <span class="mono">${e(short)}</span></div>`;
}

/** P184 G-3：流程看板顶部只读 Git 摘要；不可用时返回空串，页面按旧内容照常渲染。 */
function gitSummaryHtml(model) {
  const git = model?.git;
  if (git?.ok !== true || git?.available !== true) return '';
  const recent = Array.isArray(git.recent) ? git.recent : [];
  const recentHtml = recent.length === 0
    ? '暂无验收提交'
    : recent.map(item => `${e(nonEmpty(item?.stageId))} <span class="mono">${e(nonEmpty(item?.short))}</span>`).join('；');
  const pending = (Array.isArray(git.pendingBaseline) ? git.pendingBaseline : [])
    .map(item => nonEmpty(item?.stageId))
    .filter(Boolean);
  const dirtyText = git.dirty === false ? '干净' : (git.dirty === true ? '有未提交改动' : '未知');
  return `<div class="git-note" data-git-summary="" data-git-readonly="1">`
    + `<b>Git（只读）</b> · 仓库 <span class="mono">${e(nonEmpty(git.repoName))}</span>`
    + ` · 分支 <span class="mono">${e(nonEmpty(git.branch))}</span>`
    + ` · HEAD <span class="mono">${e(nonEmpty(git.headShort) || '未知')}</span>`
    + ` · 工作区 ${e(dirtyText)}`
    + `<div class="git-recent" data-git-recent="">最近验收：${recentHtml}</div>`
    + (pending.length > 0 ? `<div class="git-pending" data-git-pending="">有基线未验收：${e(pending.join('、'))}</div>` : '')
    + '</div>';
}

/**
 * 环节框的点击逻辑（页面内联脚本；单独导出，自检可直接跑）。
 *
 * 页面跑在「看板」面板的 iframe 里，自己碰不到宿主的会话导航：
 * 点有窗口的框、或点头部那行「总控会话」→ `postMessage({type:'dsh-board:open-session', sessionId})`
 * 给父页面，由浏览器半侧（client.js）的 `jumpToSession` 调宿主 `uiWorkspace.openSession` 切过去；
 * 两条入口发的是同一条消息，所以走的是同一段跳转。
 * 切不过去时父页面回一条 `dsh-board:open-session-result`，这里据此提示。
 * 没登记窗口的框（`data-none="1"`）不往外发，就地提示。
 * 认两种可点元素：环节框带 `data-dsh-board-chip`，头部「总控会话」那一行带 `data-jump-session`。
 */
export function chipJumpScript() {
  return `(function () {
  var OPEN = 'dsh-board:open-session';
  var RESULT = 'dsh-board:open-session-result';
  var JUMP = 'data-jump-session';
  var COPY = 'data-copy-session';
  var TEXT_NONE = '该环节没登记员工窗口';
  var TEXT_GONE = '该窗口已不存在';
  var TEXT_FAIL = '跳转没成功：宿主没有回应';
  var TEXT_ALONE = '这个页面不在看板面板里，点不动会话';
  var TEXT_COPIED = '已复制';
  var TEXT_COPY_FAIL = '复制没成功，请选中那串 id 手动复制';
  var COPY_MS = 1000;
  var WAIT = 1500;
  var pending = null;
  var toastTimer = 0;

  function toast(text) {
    var box = document.getElementById('dsh-board-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'dsh-board-toast';
      box.className = 'toast';
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.className = 'toast show';
    if (toastTimer !== 0) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      box.className = 'toast';
      toastTimer = 0;
    }, 2600);
  }

  function chipOf(node) {
    var cur = node;
    while (cur) {
      if (typeof cur.getAttribute === 'function'
        && (cur.getAttribute('data-dsh-board-chip') !== null || cur.getAttribute(JUMP) !== null)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  function copyNodeOf(node) {
    var cur = node;
    while (cur) {
      if (typeof cur.getAttribute === 'function' && cur.getAttribute(COPY) !== null) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  /**
   * P135：复制这一行的会话 id。剪贴板不可用（非安全上下文 / 浏览器拒）时就地提示一句，不抛错。
   * 成功时按钮文字在 1 秒内是「已复制」，随后换回原文案。
   */
  function copyId(node) {
    var sid = String(node.getAttribute(COPY) || '');
    if (sid === '') return;
    var current = node.textContent === null || node.textContent === undefined ? '' : String(node.textContent);
    var label = current === '' || current === TEXT_COPIED ? '复制会话 id' : current;
    var done = function () {
      node.textContent = TEXT_COPIED;
      window.setTimeout(function () { node.textContent = label; }, COPY_MS);
    };
    var fail = function () { toast(TEXT_COPY_FAIL); };
    var clipboard = null;
    try {
      clipboard = typeof navigator === 'undefined' ? null : (navigator.clipboard || null);
    } catch (error) {
      clipboard = null;
    }
    if (clipboard === null || typeof clipboard.writeText !== 'function') { fail(); return; }
    try {
      var job = clipboard.writeText(sid);
      if (job && typeof job.then === 'function') job.then(done, fail);
      else done();
    } catch (error) {
      fail();
    }
  }

  function ask(sessionId) {
    if (pending !== null) window.clearTimeout(pending.timer);
    pending = {
      sessionId: sessionId,
      timer: window.setTimeout(function () { pending = null; toast(TEXT_FAIL); }, WAIT),
    };
    parent.postMessage({ type: OPEN, sessionId: sessionId }, location.origin);
  }

  function jump(chip) {
    if (!chip) return;
    var jumpId = String(chip.getAttribute(JUMP) || '');
    // 头部「总控会话」那一行：有值就跳这个 id；没值（账本没有总控）本来就不带这个属性，什么都不做。
    if (jumpId === '' && chip.getAttribute(JUMP) !== null) return;
    var sid = jumpId !== '' ? jumpId : String(chip.getAttribute('data-session-id') || '');
    if (chip.getAttribute('data-none') === '1' || sid === '') { toast(TEXT_NONE); return; }
    if (!parent || parent === window) { toast(TEXT_ALONE); return; }
    ask(sid);
  }

  document.addEventListener('click', function (event) {
    // P135：「复制会话 id」先认——它不带 data-jump-session，别让它走到跳会话那一路。
    var copy = copyNodeOf(event.target);
    if (copy) { copyId(copy); return; }
    jump(chipOf(event.target));
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    jump(chipOf(event.target));
  });
  window.addEventListener('message', function (event) {
    if (event.origin !== location.origin) return;
    var data = event.data;
    if (data === null || typeof data !== 'object' || data.type !== RESULT) return;
    if (pending === null || data.sessionId !== pending.sessionId) return;
    window.clearTimeout(pending.timer);
    pending = null;
    if (data.ok === true) return;
    toast(String(data.message || TEXT_GONE));
  });
})();`;
}

/**
 * 折叠状态脚本（页面内联脚本；单独导出，自检可直接跑）。
 *
 * 折叠状态不能只留在 DOM 里：点开/收起时写 `localStorage`，加载时读回来。
 * 键名 `dsh-board:fold:<区块名>`，区块名取自 `data-board-fold` 属性（流程 / 环节明细 /
 * 待处理 / 最近定的口径），不同项目、不同页面共用同一套键。
 *
 * 只处理带 `data-board-fold` 的 `<details>`：正常页四个区块与总览页每个工程块都带这个属性
 * （总览的键名是「总览:<工程名>」），20 秒就地刷新后展开状态照样保持。
 * 没有这个属性的 `<details>` 原生折叠照旧，这段脚本碰不到。
 *
 * 对外钩子 `window.__dshBoard.applyFold()`：面板刷新时是就地换 body 内容（不重载文档），
 * 新搬进来的 `<details>` 需要重新落一遍折叠状态、重新挂 `toggle` 监听，就调这个函数。
 * 重复调用安全：同一个节点只挂一次监听（`data-board-fold-bound` 标记）。
 */
/**
 * P141：记住「哪些环节的变更记录是打开的」。
 *
 * 就地刷新换掉一行时，`<details>` 的展开状态本来会跟着没了。这里把打开的环节 id 存进 localStorage，
 * 节点换了以后按记录重新展开——**当场展开，不等**：父页面（client.js）换完节点在同一个任务里调
 * `window.__dshBoard.applyTimeline()`，浏览器只画一帧，看到的就是「打开着的样子」，
 * 不会先画一个合上的、几十毫秒后再弹开。
 * MutationObserver 只兜「别处把节点换了」这一种情况，回调里直接落位（微任务，仍在绘制之前）。
 * @returns {string} 内联脚本
 */
export function timelineKeepScript() {
  return `(function(){
  var KEY = 'dsh-board:tl-open';
  function readIds(){ try { var raw = localStorage.getItem(KEY); if (raw === null || raw === undefined) return []; var arr = JSON.parse(raw); return Array.isArray(arr) ? arr : []; } catch (e) { return null; } }
  function writeIds(ids){ try { localStorage.setItem(KEY, JSON.stringify(ids)); } catch (e) {} }
  function apply(){
    var ids = readIds();
    // 读不到记录（隐私模式 / 存储被禁）就一概不动：宁可保持页面上现在的样子，也不把用户点开的合上。
    if (ids === null) return 0;
    var nodes = document.querySelectorAll('details[data-stage-timeline]');
    var changed = 0;
    for (var i = 0; i < nodes.length; i += 1) {
      var id = nodes[i].getAttribute('data-stage-timeline');
      var want = ids.indexOf(id) >= 0;
      if (want && !nodes[i].open) { nodes[i].open = true; changed += 1; }
      else if (!want && nodes[i].open) { nodes[i].open = false; changed += 1; }
    }
    return changed;
  }
  document.addEventListener('toggle', function(event){
    var node = event.target;
    if (!node || !node.matches || !node.matches('details[data-stage-timeline]')) return;
    var id = node.getAttribute('data-stage-timeline');
    var ids = readIds();
    var at = ids.indexOf(id);
    if (node.open && at < 0) ids.push(id);
    if (!node.open && at >= 0) ids.splice(at, 1);
    writeIds(ids);
  }, true);
  var board = window.__dshBoard || (window.__dshBoard = {});
  board.applyTimeline = apply;
  apply();
  if (typeof MutationObserver === 'function') {
    new MutationObserver(function(){ apply(); }).observe(document.body, { childList: true, subtree: true });
  }
})();`;
}

export function foldScript() {
  return `(function () {
  var PREFIX = 'dsh-board:fold:';
  var PROJECT_ATTR = 'data-board-project-key';
  var DEFAULT_PROJECT = 'default';
  var OPEN = '1';
  var SHUT = '0';
  var ATTR = 'data-board-fold';
  var BOUND = 'data-board-fold-bound';
  var SELECTOR = 'details[' + ATTR + ']';

  function store() {
    try { return window.localStorage; } catch (error) { return null; }
  }

  function projectKeyOf(node) {
    var value = '';
    try {
      if (node && typeof node.getAttribute === 'function') value = node.getAttribute(PROJECT_ATTR) || '';
    } catch (error) { value = ''; }
    if (value === '') {
      try {
        var body = document && document.body;
        if (body && typeof body.getAttribute === 'function') value = body.getAttribute(PROJECT_ATTR) || '';
      } catch (error) { value = ''; }
    }
    return value === '' ? DEFAULT_PROJECT : String(value);
  }

  function scopedKey(projectKey, name) {
    return PREFIX + projectKey + ':' + name;
  }

  function read(name, projectKey) {
    var box = store();
    if (!box) return null;
    var key = scopedKey(projectKey, name);
    var current = null;
    try { current = box.getItem(key); } catch (error) { return null; }
    if (current !== null && current !== undefined) return current;
    // 旧全局键只作一次性迁移来源：先写当前项目新键，成功后才删旧键。
    var legacyKey = PREFIX + name;
    var legacy = null;
    try { legacy = box.getItem(legacyKey); } catch (error) { return null; }
    if (legacy === null || legacy === undefined) return null;
    try {
      box.setItem(key, legacy);
      box.removeItem(legacyKey);
    } catch (error) { /* 写不进新键就保留旧键，不丢偏好 */ }
    return legacy;
  }

  function write(name, open, projectKey) {
    var box = store();
    if (!box) return;
    var legacyKey = PREFIX + name;
    try {
      box.setItem(scopedKey(projectKey, name), open ? OPEN : SHUT);
      try { box.removeItem(legacyKey); } catch (error) { /* 新键已写入，旧键残留也不再被读取 */ }
    } catch (error) { return; }
  }

  function nameOf(node) {
    if (!node || typeof node.getAttribute !== 'function') return '';
    var value = node.getAttribute(ATTR);
    return value === null ? '' : String(value);
  }

  function apply(node) {
    var name = nameOf(node);
    if (name === '') return;
    var saved = read(name, projectKeyOf(node));
    if (saved === SHUT) node.removeAttribute('open');
    else if (saved === OPEN) node.setAttribute('open', '');
  }

  function watch(node) {
    if (!node || typeof node.getAttribute !== 'function') return;
    if (node.getAttribute(BOUND) === '1') return;
    node.setAttribute(BOUND, '1');
    node.addEventListener('toggle', function () {
      write(nameOf(node), node.hasAttribute('open'), projectKeyOf(node));
    });
  }

  function applyFold() {
    var list = document.querySelectorAll(SELECTOR);
    for (var i = 0; i < list.length; i += 1) {
      apply(list[i]);
      watch(list[i]);
    }
    // P135：就地刷新只换 body 节点、不重跑脚本——筛选状态的落位与监听在这里补一遍（筛选脚本不在就跳过）。
    // P139：排队条同理，换完节点用上一份快照立刻重画，不然要等下一个十秒；两件事各自兜错，一个坏了不挡另一个。
    try {
      var hook = window.__dshBoard;
      if (hook && typeof hook.applyFilter === 'function') hook.applyFilter();
    } catch (error) { /* 筛选那一侧坏了也不挡折叠 */ }
    try {
      var queueHook = window.__dshBoard;
      if (queueHook && typeof queueHook.applyQueue === 'function') queueHook.applyQueue();
    } catch (error) { /* 排队条那一侧坏了也不挡折叠 */ }
    // P165：回看里的「自上次查看以来」同样要活过就地刷新：新 DOM 换进来后按本次打开时记下的基线重画。
    try {
      var recapHook = window.__dshBoard;
      if (recapHook && typeof recapHook.applyRecap === 'function') recapHook.applyRecap();
    } catch (error) { /* 回看那一侧坏了也不挡折叠 */ }
    return list.length;
  }

  applyFold();
  var board = window.__dshBoard || (window.__dshBoard = {});
  board.applyFold = applyFold;
  board.ready = true;
})();`;
}

/**
 * P165：「回看」里的「自上次查看以来」（页面内联脚本；单独导出，自检可在假 DOM 里直接跑）。
 *
 * - 服务端把最近的 feed（≤50 条关键事件，倒序）写进 `[data-board-recap]` 的 `data-recap-feed`，
 *   把账本绝对路径写进 `data-recap-key`；脚本只读它们与 `localStorage`，不再取数、不加路由。
 * - `localStorage` 键 `dsh-board:recap-seen:<账本绝对路径>`，存上一次打开页面的毫秒时刻（数字字符串）；
 *   不同账本各用各的键，基线不串。
 * - **脚本第一次跑（= 一次新开页）时只算一次基线**：存过的 t0 → 只列 at 晚于 t0 的关键事件；
 *   没有 t0 → 写「第一次看，以下为最近 24 小时」并只列不早于打开时刻减 24 小时的事件；算完把已存时间
 *   推进到本次打开时刻。读 / 写 localStorage 抛错（或拿不到）→ 写「记不住上次查看时间，以下是最近 24 小时」，
 *   按同一个 24 小时窗口列，不抛异常、不记基线。
 * - 倒序列最多 20 条，超出写「另有 N 条」。
 * - 同页 20 秒就地刷新只换 DOM、不重跑脚本：`applyFold()` 收尾调 `__dshBoard.applyRecap()`，沿用上面那次
 *   打开时算出的基线（t0 或打开时刻减 24 小时）按新 DOM 里的 feed 重画——清单不清空、基线不提前到刷新时刻；
 *   新到达的关键事件也会因为晚于原基线而出现。只有关掉页面再新开，才用已保存的查看时间当新 t0。
 * @returns {string} 内联脚本
 */
export function recapScript() {
  return `(function () {
  var PREFIX = 'dsh-board:recap-seen:';
  var DAY = 24 * 60 * 60 * 1000;
  var LIMIT = 20;
  var openedAt = Date.now();
  var baseline = null;

  function captureBaseline(key) {
    var now = openedAt;
    var store = null;
    try { store = window.localStorage; } catch (error) { store = null; }
    if (!store) return { mode: 'memory', floor: now - DAY };
    var raw = null;
    try { raw = store.getItem(PREFIX + key); } catch (error) { return { mode: 'memory', floor: now - DAY }; }
    var saved = null;
    if (typeof raw === 'string' && raw !== '') {
      var value = Number(raw);
      if (isFinite(value) && value > 0) saved = value;
    }
    var state = saved === null
      ? { mode: 'first', floor: now - DAY }
      : { mode: 'baseline', t0: saved };
    try {
      store.setItem(PREFIX + key, String(now));
    } catch (error) {
      return { mode: 'memory', floor: now - DAY };
    }
    return state;
  }

  function timeOf(item) {
    if (!item || typeof item !== 'object') return NaN;
    return Date.parse(typeof item.at === 'string' ? item.at : '');
  }

  function shortAt(at) {
    var text = typeof at === 'string' ? at : '';
    if (text.length >= 16 && text.charAt(10) === 'T') {
      return text.slice(5, 7) + '-' + text.slice(8, 10) + ' ' + text.slice(11, 16);
    }
    if (text.length >= 16 && text.charAt(10) === ' ') {
      return text.slice(5, 7) + '-' + text.slice(8, 10) + ' ' + text.slice(11, 16);
    }
    return text;
  }

  function readText(item) {
    return item && typeof item.text === 'string' ? item.text : '';
  }

  function readFeed(root) {
    var raw = '';
    try {
      var value = root.getAttribute('data-recap-feed');
      raw = value === null || value === undefined ? '' : String(value);
    } catch (error) { raw = ''; }
    if (raw === '') return [];
    try {
      var parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) { return []; }
  }

  function applyRecap() {
    var root = document.querySelector('[data-board-recap]');
    if (!root) return 0;
    var note = root.querySelector('[data-recap-since-note]');
    var list = root.querySelector('[data-recap-since-list]');
    if (!note && !list) return 0;
    if (baseline === null) {
      var key = '';
      try { key = String(root.getAttribute('data-recap-key') || ''); } catch (error) { key = ''; }
      baseline = captureBaseline(key);
    }
    var strict = baseline.mode === 'baseline';
    var limitMs = strict ? baseline.t0 : baseline.floor;
    var heading = strict
      ? '上次查看之后的关键动态'
      : (baseline.mode === 'first' ? '第一次看，以下为最近 24 小时' : '记不住上次查看时间，以下是最近 24 小时');
    var feed = readFeed(root);
    var hits = [];
    for (var i = 0; i < feed.length; i += 1) {
      var at = timeOf(feed[i]);
      if (isNaN(at)) continue;
      if (strict ? at > limitMs : at >= limitMs) hits.push(feed[i]);
    }
    hits.sort(function (left, right) { return timeOf(right) - timeOf(left); });
    if (strict && hits.length === 0) heading = '上次查看之后暂无新的关键动态';
    if (note) note.textContent = heading;
    if (list) {
      list.textContent = '';
      var shown = hits.slice(0, LIMIT);
      for (var j = 0; j < shown.length; j += 1) {
        var row = document.createElement('li');
        row.setAttribute('data-recap-since-item', '');
        var when = shortAt(shown[j].at);
        row.textContent = (when === '' ? '' : when + ' ') + readText(shown[j]);
        list.appendChild(row);
      }
      if (hits.length > LIMIT) {
        var more = document.createElement('li');
        more.setAttribute('data-recap-since-more', '');
        more.className = 'muted';
        more.textContent = '另有 ' + (hits.length - LIMIT) + ' 条';
        list.appendChild(more);
      }
    }
    return hits.length;
  }

  var board = window.__dshBoard || (window.__dshBoard = {});
  board.applyRecap = applyRecap;
  applyRecap();
})();`;
}

/**
 * P135：筛选与搜索（页面内联脚本；单独导出，自检可直接跑）。
 *
 * 纯前端：只动页面上已经渲染出来的框与明细行（`[data-dsh-board-row]`），不重新取数、不加路由。
 * - 六个状态按钮（`[data-filter-state]`）选一个组；搜索框（`#dsh-board-search`）按编号 / 名称 / 会话 id
 *   做子串匹配（比对的是服务端写进 `data-stage-search` 的那串小写文本）；
 * - 两件事同时生效（与）；选择写 `localStorage` 的 `dsh-board:filter`（`{state, q}`），重开页面沿用；
 * - 一个都没命中就把 `#dsh-board-nomatch`（「没有匹配的环节」）露出来，并在 `#dsh-board-hit` 写「显示 0 / N 个环节」；
 * - 对外钩子 `window.__dshBoard.applyFilter()`：20 秒就地刷新只换 body 节点、不重跑脚本，新节点要靠它重新落
 *   筛选状态并重挂监听（`foldScript` 的 `applyFold` 收尾会调它一次）。重复调用安全：同一个节点只挂一次监听。
 */
export function filterScript() {
  return `(function () {
  var KEY = 'dsh-board:filter';
  var ROW = '[data-dsh-board-row]';
  var BTN = '[data-filter-state]';
  var BOUND = 'data-dsh-filter-bound';
  var SEARCH_ID = 'dsh-board-search';
  var HIT_ID = 'dsh-board-hit';
  var NONE_ID = 'dsh-board-nomatch';
  var state = 'all';
  var query = '';

  function store() {
    try { return window.localStorage; } catch (error) { return null; }
  }

  function save() {
    var box = store();
    if (!box) return;
    try { box.setItem(KEY, JSON.stringify({ state: state, q: query })); } catch (error) { /* 存不下就只活这一页 */ }
  }

  function load() {
    var box = store();
    if (!box) return;
    var raw = null;
    try { raw = box.getItem(KEY); } catch (error) { return; }
    if (typeof raw !== 'string' || raw === '') return;
    var saved = null;
    try { saved = JSON.parse(raw); } catch (error) { return; }
    if (saved === null || typeof saved !== 'object') return;
    if (typeof saved.state === 'string' && saved.state !== '') state = saved.state;
    if (typeof saved.q === 'string') query = saved.q.toLowerCase();
  }

  function attrText(node, name) {
    if (!node || typeof node.getAttribute !== 'function') return '';
    var value = node.getAttribute(name);
    return value === null || value === undefined ? '' : String(value);
  }

  function match(node) {
    if (state !== 'all' && attrText(node, 'data-stage-state') !== state) return false;
    if (query !== '') {
      var hay = attrText(node, 'data-stage-search').toLowerCase();
      if (hay.indexOf(query) < 0) return false;
    }
    return true;
  }

  function apply() {
    var rows = document.querySelectorAll(ROW);
    var shown = 0;
    var total = 0;
    for (var i = 0; i < rows.length; i += 1) {
      var node = rows[i];
      var ok = match(node);
      node.style.display = ok ? '' : 'none';
      // 环节框跟着一起藏/露，但计数只数明细行（表格行），不然同一环节会被算两遍。
      if (String(node.tagName || '').toUpperCase() === 'TR') {
        total += 1;
        if (ok) shown += 1;
      }
    }
    var buttons = document.querySelectorAll(BTN);
    for (var j = 0; j < buttons.length; j += 1) {
      var on = attrText(buttons[j], 'data-filter-state') === state;
      buttons[j].setAttribute('aria-pressed', on ? 'true' : 'false');
      buttons[j].className = on ? 'fb on' : 'fb';
    }
    var hit = document.getElementById(HIT_ID);
    if (hit) hit.textContent = '显示 ' + shown + ' / ' + total + ' 个环节';
    var none = document.getElementById(NONE_ID);
    if (none) none.style.display = shown === 0 ? '' : 'none';
    return shown;
  }

  function setState(next) {
    if (typeof next !== 'string' || next === '') return;
    state = next;
    save();
    apply();
  }

  function bindButton(button) {
    if (!button || typeof button.setAttribute !== 'function') return;
    if (button.getAttribute(BOUND) === '1') return;
    button.setAttribute(BOUND, '1');
    button.addEventListener('click', function () { setState(attrText(button, 'data-filter-state')); });
  }

  function bindSearch() {
    var input = document.getElementById(SEARCH_ID);
    if (!input) return;
    if (input.getAttribute(BOUND) === '1') { input.value = query; return; }
    input.setAttribute(BOUND, '1');
    input.value = query;
    input.addEventListener('input', function () {
      query = String(input.value === null || input.value === undefined ? '' : input.value).trim().toLowerCase();
      save();
      apply();
    });
  }

  function applyFilter() {
    var buttons = document.querySelectorAll(BTN);
    for (var i = 0; i < buttons.length; i += 1) bindButton(buttons[i]);
    bindSearch();
    return apply();
  }

  load();
  applyFilter();
  var board = window.__dshBoard || (window.__dshBoard = {});
  board.applyFilter = applyFilter;
})();`;
}

/**
 * 「生成复盘」按钮的页面脚本（P137）：点一下 GET `?op=review`，把服务端回的那一行
 * （成功＝路径 + 字数，失败＝原因）显示在按钮下面；请求进行中禁用按钮，防连点。
 * 单独导出，自检可以直接放进假 DOM 里跑。
 */
export function reviewScript() {
  return `(function () {
  var button = document.querySelector('[data-review-button]');
  var note = document.querySelector('[data-review-note]');
  if (!button) return;
  var url = button.getAttribute('data-review-url') || '';
  var TEXT_IDLE = '生成复盘';
  var TEXT_BUSY = '正在生成复盘…';
  var TEXT_FAIL = '生成复盘失败';
  function say(text, bad) {
    if (!note) return;
    note.textContent = text;
    note.className = bad ? 'review-note err' : 'review-note muted';
  }
  function done() {
    button.disabled = false;
    button.textContent = TEXT_IDLE;
  }
  button.addEventListener('click', function () {
    if (button.disabled) return;
    if (url === '') { say(TEXT_FAIL + '：页面没拿到复盘地址', true); return; }
    button.disabled = true;
    button.textContent = '生成中…';
    say(TEXT_BUSY, false);
    fetch(url, { cache: 'no-store' }).then(function (response) {
      return response.json();
    }).then(function (body) {
      if (body && body.ok === true) {
        say('复盘已生成：' + body.path + '（' + body.chars + ' 字）', false);
      } else {
        say(TEXT_FAIL + '：' + ((body && body.error) || '服务端没给原因'), true);
      }
      done();
    }).catch(function (error) {
      say(TEXT_FAIL + '：' + (error && error.message ? error.message : String(error)), true);
      done();
    });
  });
})();`;
}

/**
 * P139：标题行的「排队条」页面脚本（单独导出，自检可以直接放进假 DOM 里跑）。
 *
 * 数据来自 switch 插件的 `op=queue`（P138 加的）：`POST /api/p9-switch`，正文用面板同一套
 * rpc 信封 `{type:'client-request', rpcId, payload:{op:'queue', sessionId}}`，从回包的
 * `result` 取 `{ok, running, queued, limit, timeout, tickets}`。
 * 走 POST 而不是 `GET ?op=queue`：这条路由在 `lib\switch` 里只注册了 POST（`op=queue` 挂在
 * POST 的 handle 里），GET 落到共享通道就是 404；页面与宿主同源、带着同一份登录 cookie，
 * 所以直连 POST 就够，不需要在看板服务端再中转一层。
 *
 * 几条界面口径：
 * - 一行字 `在跑 3 / 排队 2（上限 6）`；`queued` 为 0 时只写前两段（上限跟着排队数走）。
 * - 点开列 `第 N 位 · <标题或「未命名」> · 已等 2 分 10 秒`；没有排队项写「没有排队的活」。
 * - 进场拉一次，之后 10 秒一次；`document.hidden` 时停表，回到前台立刻补一次。
 * - 任何失败（404 / 超时 / 抛错 / 回包形状不对）只把这行写成「排队信息读不到」，下一轮自己恢复。
 * - 20 秒整体刷新是就地换 body 节点（`<script>` 不重跑），所以每次画之前都重新取节点；
 *   `window.__dshBoard.applyQueue()` 给 `applyFold()` 收尾调，换完节点用上一份快照立刻重画。
 */
export function queueScript() {
  return `(function () {
  var LINE = '[data-queue-line]';
  var LIST = '[data-queue-list]';
  var DEFAULT_URL = '/api/p9-switch';
  var TEXT_LOADING = '排队信息读取中…';
  var TEXT_FAIL = '排队信息读不到';
  var TEXT_EMPTY = '没有排队的活';
  var POLL_MS = 10000;
  var phase = 'loading';
  var data = null;
  var reason = '';
  var timer = null;

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .split('&').join('&amp;')
      .split('<').join('&lt;')
      .split('>').join('&gt;')
      .split('"').join('&quot;')
      .split("'").join('&#39;');
  }

  /** 毫秒换成人话：不到一分钟写「45 秒」，上面写「2 分 10 秒」，再上面写「1 时 5 分」。 */
  function formatWaitMs(ms) {
    var seconds = Math.max(0, Math.round((typeof ms === 'number' && isFinite(ms) ? ms : 0) / 1000));
    if (seconds < 60) return seconds + ' 秒';
    var minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + ' 分 ' + (seconds % 60) + ' 秒';
    return Math.floor(minutes / 60) + ' 时 ' + (minutes % 60) + ' 分';
  }

  function lineText() {
    if (phase === 'fail') return TEXT_FAIL;
    if (data === null) return TEXT_LOADING;
    var text = '在跑 ' + data.running + ' / 排队 ' + data.queued;
    if (data.queued > 0 && data.limit !== null) text += '（上限 ' + data.limit + '）';
    return text;
  }

  function titleOf(ticket) {
    var title = ticket && typeof ticket.title === 'string' ? ticket.title.trim() : '';
    return title === '' ? '未命名' : title;
  }

  function itemText(ticket, index) {
    var position = ticket && typeof ticket.position === 'number' && ticket.position > 0
      ? Math.floor(ticket.position)
      : index + 1;
    var waited = ticket && typeof ticket.waitedMs === 'number' && isFinite(ticket.waitedMs) ? ticket.waitedMs : 0;
    return '第 ' + position + ' 位 · ' + titleOf(ticket) + ' · 已等 ' + formatWaitMs(waited);
  }

  function listHtml() {
    if (phase === 'fail') {
      return '<p class="qfail">' + esc(TEXT_FAIL + (reason === '' ? '' : '：' + reason)) + '</p>';
    }
    if (data === null) return '<p class="qempty">' + esc(TEXT_LOADING) + '</p>';
    if (data.tickets.length === 0) return '<p class="qempty">' + esc(TEXT_EMPTY) + '</p>';
    var rows = [];
    for (var i = 0; i < data.tickets.length; i += 1) {
      rows.push('<li class="qitem">' + esc(itemText(data.tickets[i], i)) + '</li>');
    }
    return '<ul>' + rows.join('') + '</ul>';
  }

  /**
   * 把当前状态画到页面上。每次现取节点：20 秒就地刷换的是 body 子节点，
   * 老节点已经不在文档里，抓着旧引用画等于白画。
   */
  function paint() {
    var line = document.querySelector(LINE);
    var list = document.querySelector(LIST);
    var text = lineText();
    if (line) {
      if (typeof line.setAttribute === 'function') line.setAttribute('data-queue-state', phase);
      var slot = typeof line.querySelector === 'function' ? line.querySelector('.qtext') : null;
      if (slot) slot.textContent = text; else line.textContent = text;
    }
    if (list) list.innerHTML = listHtml();
    return text;
  }

  function urlOf() {
    var line = document.querySelector(LINE);
    var value = line && typeof line.getAttribute === 'function' ? line.getAttribute('data-queue-url') : '';
    return value === null || value === undefined || String(value) === '' ? DEFAULT_URL : String(value);
  }

  function sessionOf() {
    var sid = '';
    try {
      sid = new URLSearchParams(window.location.search).get('sessionId') || '';
    } catch (error) { sid = ''; }
    if (sid !== '') return sid;
    var line = document.querySelector(LINE);
    var value = line && typeof line.getAttribute === 'function' ? line.getAttribute('data-queue-session') : '';
    return value === null || value === undefined ? '' : String(value);
  }

  /** 回包形状收一收：三个数字必须齐，排队项只留界面用得到的字段。 */
  function snapshotOf(result) {
    if (!result || result.ok !== true) return null;
    if (typeof result.running !== 'number' || typeof result.queued !== 'number') return null;
    var tickets = [];
    var list = Object.prototype.toString.call(result.tickets) === '[object Array]' ? result.tickets : [];
    for (var i = 0; i < list.length; i += 1) {
      var item = list[i];
      tickets.push({
        position: item && typeof item.position === 'number' ? item.position : i + 1,
        title: item && typeof item.title === 'string' ? item.title : '',
        waitedMs: item && typeof item.waitedMs === 'number' ? item.waitedMs : 0
      });
    }
    return {
      running: result.running,
      queued: result.queued,
      limit: typeof result.limit === 'number' && isFinite(result.limit) ? result.limit : null,
      timeout: typeof result.timeout === 'number' && isFinite(result.timeout) ? result.timeout : null,
      tickets: tickets
    };
  }

  function ok(next) {
    phase = 'ok';
    data = next;
    reason = '';
    paint();
  }

  function fail(message) {
    phase = 'fail';
    data = null;
    reason = message === null || message === undefined ? '' : String(message);
    paint();
  }

  /** 拉一次。返回 promise（自检要等它落地）；任何分支都不 reject。 */
  function refresh() {
    var url = urlOf();
    var sessionId = sessionOf();
    var body = JSON.stringify({
      type: 'client-request',
      rpcId: 'board-queue-' + String(Date.now()),
      payload: { op: 'queue', sessionId: sessionId }
    });
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: body,
      cache: 'no-store',
      credentials: 'same-origin'
    }).then(function (response) {
      if (!response || response.ok !== true) {
        throw new Error('HTTP ' + String(response && response.status ? response.status : 0));
      }
      return response.json();
    }).then(function (payload) {
      var result = payload && payload.result !== undefined ? payload.result : payload;
      var next = snapshotOf(result);
      if (next === null) {
        var why = result && result.error && result.error.message ? result.error.message : '回包形状不对';
        throw new Error(why);
      }
      ok(next);
      return next;
    }).catch(function (error) {
      fail(error && error.message ? error.message : String(error));
      return null;
    });
  }

  function hidden() {
    return document.hidden === true;
  }

  function start() {
    if (timer !== null) return;
    timer = setInterval(function () { refresh(); }, POLL_MS);
  }

  function stop() {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  }

  function loop() {
    if (hidden()) { stop(); return; }
    start();
    refresh();
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', function () { loop(); });
  }
  paint();
  loop();

  var board = window.__dshBoard || (window.__dshBoard = {});
  board.applyQueue = function () { return paint(); };
  board.refreshQueue = refresh;
  board.formatWaitMs = formatWaitMs;
  board.queueLineText = function () { return lineText(); };
  board.queueListHtml = function () { return listHtml(); };
})();`;
}

/**
 * 内部批次号换成人话：`B1` → `第 1 批`；纯数字 `2` 或已写成 `第3批` 的也照 `第 N 批`。没批次就空串。
 * 批次号是账本与发单之间对批用的（记账.py 按它排批），界面上只留「第几批」。
 */
function batchText(batch) {
  const raw = nonEmpty(batch);
  if (raw === '') return '';
  const numbered = /^[Bb]\s*(\d+)$/u.exec(raw);
  const number = numbered === null ? raw.replace(/^第\s*/u, '').replace(/\s*批$/u, '').trim() : numbered[1];
  return number === '' ? '' : `第 ${number} 批`;
}

/** 接手轮次换成人话：`10` → `总控第 10 任`；没有轮次就不写这一段（原来的 10/6 露了分母）。 */
function roundText(round) {
  const raw = String(round === null || round === undefined ? '' : round).trim();
  return raw === '' ? '' : `总控第 ${raw} 任`;
}

/**
 * 「要求」子栏的停用/生效按钮（页面内联脚本；单独导出，自检可直接跑）。
 *
 * 点一下把 `op=requirement-set&id=R#&to=停用|生效` POST 回看板路由，由宿主侧调
 * `记账.py set-requirement` 落盘；前端不改 JSON。成功后就地提示并重载这一页
 * （重新取数即显示新状态），失败把宿主回包里的可读原因写在同一栏下方。
 */
export function requirementScript() {
  return `(function () {
  var ENDPOINT = '/api/p2-board';
  var SEL = '[data-req-toggle]';
  var NOTE = '[data-req-note]';
  var TEXT_WAIT = '正在写入 记账.py…';
  var TEXT_DONE = '已改好，正在刷新…';
  var TEXT_NO_FETCH = '这个页面没有 fetch，改不了';
  var TEXT_NO_ID = '这一行没有编号，改不了';
  var TEXT_BAD = '没改成：';

  function noteEl() {
    return document.querySelector(NOTE);
  }

  function writeNote(text, bad) {
    var box = noteEl();
    if (!box) return;
    box.textContent = text;
    box.className = bad === true ? 'req-note err' : 'req-note';
  }

  function reasonOf(data, status) {
    if (data && typeof data.error === 'string' && data.error !== '') return data.error;
    if (data && typeof data.reason === 'string' && data.reason !== '') return data.reason;
    if (data && typeof data.detail === 'string' && data.detail !== '') return data.detail;
    return '宿主回了 HTTP ' + status;
  }

  function send(url) {
    if (typeof fetch !== 'function') return Promise.reject(new Error(TEXT_NO_FETCH));
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      credentials: 'same-origin'
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        return { status: response.status, data: data };
      });
    });
  }

  function onClick(event) {
    var target = event.target;
    var button = target && typeof target.closest === 'function' ? target.closest(SEL) : null;
    if (!button) return;
    var id = button.getAttribute('data-req-id') || '';
    var to = button.getAttribute('data-req-toggle') || '';
    if (id === '') {
      writeNote(TEXT_BAD + TEXT_NO_ID, true);
      return;
    }
    var params = new URLSearchParams(window.location.search);
    params.set('op', 'requirement-set');
    params.set('id', id);
    params.set('to', to);
    params.set('_', String(Date.now()));
    button.disabled = true;
    writeNote(TEXT_WAIT, false);
    send(ENDPOINT + '?' + params.toString()).then(function (reply) {
      var data = reply.data;
      if (data && data.ok === true) {
        writeNote(TEXT_DONE, false);
        window.setTimeout(function () { window.location.reload(); }, 180);
        return;
      }
      button.disabled = false;
      writeNote(TEXT_BAD + reasonOf(data, reply.status), true);
    }).catch(function (error) {
      button.disabled = false;
      writeNote(TEXT_BAD + (error && error.message ? error.message : String(error)), true);
    });
  }

  document.addEventListener('click', onClick);
})();`;
}

/**
 * 「要求」子栏的行：全量列，不截断；状态、强度、正文、非空可选字段都在一行块里。
 * 生效 / 停用 各带一颗切换按钮（已被取代 是终态，不给按钮）；按钮只带编号与目标状态，
 * 真正落盘由宿主侧调 记账.py set-requirement，前端不改 JSON。
 */
function requirementRowsHtml(model, canWrite = true) {
  if (model.reads.要求.ok !== true) {
    return `<li class="muted">读不到要求：${e(model.reads.要求.reason)}</li>`;
  }
  if (model.requirements.length === 0) return '<li class="muted">暂无要求</li>';
  return model.requirements.map(item => {
    const id = nonEmpty(item['id']) || '无编号';
    const state = nonEmpty(item['状态']) || '状态没写';
    const strength = nonEmpty(item['强度']) || '强度没写';
    const body = String(item['要求'] ?? '');
    const extras = [];
    for (const field of REQ_OPTIONAL_FIELDS) {
      const value = nonEmpty(item[field]);
      if (value !== '') extras.push(`${field}：${value}`);
    }
    const canToggle = state === '生效' || state === '停用';
    const nextState = state === '生效' ? '停用' : '生效';
    const toggle = canToggle
      ? `<button type="button" class="req-toggle" data-req-id="${e(id)}" data-req-toggle="${e(nextState)}"${canWrite ? '' : ' disabled'} title="${canWrite ? `把 ${e(id)} 改为${e(nextState)}（写 记账.py）` : '只读：只有本项目总控会话可以修改要求'}">${e(nextState)}</button>`
      : '<span class="muted">终态</span>';
    return `<li data-requirement-id="${e(id)}" data-requirement-state="${e(state)}">`
      + '<div class="req-head">'
      + `<b>${e(id)}</b>`
      + `<span class="req-state" data-req-state="${e(state)}">${e(requirementStateText(state))}</span>`
      + `<span class="req-strength">${e(strength)}</span>`
      + toggle
      + '</div>'
      + `<div class="req-body">${e(body)}</div>`
      + (extras.length === 0 ? '' : `<div class="req-extra muted">${e(extras.join('；'))}</div>`)
      + '</li>';
  }).join('');
}

/** 完整看板 HTML（结构、配色照 P2 的流程版）；owner 是登记表里的项目名（归属行用它）。 */
/**
 * P165：单项目详细页顶部的「回看」块（`[data-board-recap]`）。四部分：
 * - 现在：当前主线（model.current）＋本轮最新检查点，或「还没有检查点（派单于 X 前）」/「读不到检查点：原因」；
 * - 该留意：`recap.watch` 三种事实，空写「暂时没有要留意的」；
 * - 最近动态：`recap.recent` 最多 8 条，空写「暂无关键动态」；
 * - 自上次查看以来：占位由 `recapScript()` 按 `data-recap-feed` 与账本键在浏览器里画。
 * feed 与身份都嵌在 `data-*` 上，20 秒就地刷新换掉本块后脚本仍能从新节点读到。
 */
function recapHtml(model) {
  const recap = model.recap;
  const nowMs = model.generatedAt.getTime();
  const read = recap.checkpointsRead;
  const mainline = recap.mainline;
  let nowHtml = '';
  if (mainline === null) {
    nowHtml = '<div class="muted" data-recap-no-mainline="">现在没有在跑的环节</div>';
    if (read.ok !== true) {
      nowHtml += `<div class="recap-readfail" data-recap-readfail="">读不到检查点：${e(read.reason)}</div>`;
    }
  } else {
    const stateLabel = stateOf(model.current)[1];
    const head = `<div class="recap-line"><b>${e(mainline.id)}${mainline.name === '' ? '' : ` ${e(mainline.name)}`}</b>`
      + ` <span class="recap-chip">${e(stateLabel)}</span></div>`;
    const checkpoint = mainline.checkpoint;
    if (read.ok !== true) {
      nowHtml = `${head}<div class="recap-readfail" data-recap-readfail="">读不到检查点：${e(read.reason)}</div>`;
    } else if (checkpoint === null) {
      const base = mainline.sinceDispatchAt;
      const span = base === '' ? null : relativeSpan(base, nowMs);
      const suffix = span === null ? '' : `（派单于 ${span}前）`;
      nowHtml = `${head}<div class="recap-none" data-recap-none="">还没有检查点${e(suffix)}</div>`;
    } else {
      const lines = [
        head,
        `<div class="recap-line"><span class="muted">最新检查点</span> <span class="recap-at" data-recap-at="">${e(relativeAgo(checkpoint.at, nowMs))}</span></div>`,
      ];
      if (checkpoint.phase !== '') lines.push(`<div class="recap-phase" data-recap-phase="">阶段：${e(checkpoint.phase)}</div>`);
      if (checkpoint.summary !== '') lines.push(`<div class="recap-summary" data-recap-summary="">${e(checkpoint.summary)}</div>`);
      if (checkpoint.next !== '') lines.push(`<div class="recap-next" data-recap-next="">下一步：${e(checkpoint.next)}</div>`);
      if (checkpoint.blocker !== '') lines.push(`<div class="recap-blocker" data-recap-blocker="">卡点：${e(checkpoint.blocker)}</div>`);
      nowHtml = lines.join('');
    }
  }
  const watchHtml = recap.watch.length === 0
    ? '<div class="muted" data-recap-watch-empty="">暂时没有要留意的</div>'
    : `<ul class="recap-list" data-recap-watch-list="">${recap.watch.map(item => `<li data-recap-watch-item="" data-kind="${e(item.kind)}" data-id="${e(item.id)}">${e(item.text)}</li>`).join('')}</ul>`;
  const recentHtml = recap.recent.length === 0
    ? '<div class="muted" data-recap-recent-empty="">暂无关键动态</div>'
    : `<ul class="recap-list" data-recap-recent-list="">${recap.recent.map(item => `<li data-recap-recent-item="" data-kind="${e(item.kind)}" data-id="${e(item.id)}"><span class="mono muted">${e(shortTime(item.at))}</span> ${e(item.text)}</li>`).join('')}</ul>`;
  const feed = e(JSON.stringify(recap.feed));
  return `<section class="recap" data-board-recap="" data-recap-key="${e(model.ledgerFile)}" data-recap-feed-count="${recap.feed.length}" data-recap-feed="${feed}">
<div class="recap-part" data-recap-now="">
<h3>现在</h3>
${nowHtml}
</div>
<div class="recap-part" data-recap-watch="">
<h3>该留意</h3>
${watchHtml}
</div>
<div class="recap-part" data-recap-recent="">
<h3>最近动态</h3>
${recentHtml}
</div>
<div class="recap-part" data-recap-since="">
<h3>自上次查看以来</h3>
<p class="muted" data-recap-since-note=""></p>
<ul class="recap-list" data-recap-since-list=""></ul>
</div>
</section>`;
}

function boardHtml(model, allHref, owner, reviewHref, queueSessionId) {
  const ownerName = nonEmpty(owner) || model.project;
  const chips = [];
  for (const [index, stage] of model.stages.entries()) {
    const [color, label] = stateOf(stage);
    const isCurrent = stage.id === model.currentId;
    const border = isCurrent ? '3px solid #111' : '1px solid #d1d5db';
    const scale = isCurrent ? 'transform:scale(1.06);' : '';
    const sid = nonEmpty(stage['员工窗口']);
    // P135：框上另带筛选用的一份（筛选组 + 搜索串），与明细行同一套属性名，页面脚本一处过滤两处都动。
    const filterData = `data-dsh-board-row="" data-stage-id="${e(stage.id)}" data-stage-state="${stageGroupOf(stage)}" data-stage-search="${e(stageSearchText(stage))}"`;
    // 有窗口：可点（带 data-session-id）；没窗口：灰掉（data-none=1），点了由页面脚本提示。
    const attrs = sid === ''
      ? `class="chip chip-off" data-dsh-board-chip="" data-none="1" title="该环节没登记员工窗口" ${filterData}`
      : `class="chip chip-link" data-dsh-board-chip="" data-session-id="${e(sid)}" data-none="0" role="button" tabindex="0" title="点一下打开该环节的会话窗口" ${filterData}`;
    chips.push(
      `<div ${attrs} style="border:${border};${scale}">`
      + `<div class="chip-top" style="background:${color}">第 ${index + 1} 步</div>`
      + `<div class="chip-id">${e(stage.id)}</div>`
      + `<div class="chip-name">${e(stage['名称'] ?? stage.name)}</div>`
      + `<div class="chip-state" style="color:${color}">${e(label)}</div>`
      + `<div class="chip-sub">${e(shortSid(stage['员工窗口']))}</div>`
      + '</div>',
    );
  }

  // 三件套逐件说真话：读不到就写原因，绝不把「读不到」折成「没有」。
  // P303：待处理区消费 buildModel 的共用投影（四类计数 + 逐条分类标签 + 可办标记）。
  const debtProjection = model.debtProjection ?? null;
  const debtItemList = debtProjection?.items ?? model.openDebts.map(debt => ({
    ...debt, 分类: '关联待核', actionable: false, blockers: [],
  }));
  const debtCountsLine = debtProjection?.counts
    ? `<li class="muted" data-debt-counts="">未清${debtProjection.counts.open}条｜在途候选${debtProjection.counts.candidate}｜历史留存${debtProjection.counts.historical}｜关联待核${debtProjection.counts.unverified}｜可办${debtProjection.counts.actionable}</li>`
    : '';
  const debtRows = model.reads.挂账.ok !== true
    ? `<li class="muted">读不到待处理：${e(model.reads.挂账.reason)}</li>`
    : model.openDebts.length === 0
      ? '<li class="muted">没有待处理</li>'
      : `${debtCountsLine}${debtItemList.map(debt => {
        const title = nonEmpty(debt['标题']) || nonEmpty(debt['内容']);
        const type = nonEmpty(debt['类型']);
        const batch = nonEmpty(debt['清偿批次']);
        const note = type !== '' ? `（类型 ${e(type)}）` : (batch === '' ? '（还没定谁清）' : `（待 ${e(batch)} 清）`);
        const category = nonEmpty(debt['分类']) || '关联待核';
        const goalId = nonEmpty(debt['关联目标']);
        const keepGoal = (category === '历史留存' || category === '在途候选') && goalId !== '';
        const goalText = keepGoal ? `｜${category === '历史留存' ? '原目标' : '目标'} ${e(goalId)}` : '';
        const actionText = debt.actionable === true ? '｜可办' : '';
        return `<li data-debt-category="${e(category)}" data-debt-actionable="${debt.actionable === true ? 'true' : 'false'}"><b>${e(debt['编号'])}</b> <span class="muted">〔${e(category)}${actionText}〕</span> <span class="muted">${note}</span>${goalText === '' ? '' : `<span class="muted">${goalText}</span>`} ${e(title)}</li>`;
      }).join('')}`;

  const decisionRows = model.reads.决策.ok !== true
    ? `<li class="muted">读不到：${e(model.reads.决策.reason)}</li>`
    : model.recentDecisions.length === 0
      ? '<li class="muted">还没有口径记录</li>'
      : model.recentDecisions.map(item => `<li><span class="muted">${e(item.id)} ${e(item['日期'])}</span> ${e(item['结论'])}</li>`).join('');
  // P227：详细页同样对所有窗口只读开放；写控件只对账本里的真总控启用，其余禁用并说明。
  const viewerSessionId = nonEmpty(queueSessionId);
  const canWriteRequirements = viewerSessionId !== '' && viewerSessionId === nonEmpty(model.controllerSessionId);
  const requirementRows = requirementRowsHtml(model, canWriteRequirements);

  // 账本里连「环节」都没有：单独一态，不许说成「全部环节已通过」。
  const currentBlock = model.total === 0
    ? '<div class="cur-card empty-stages"><div class="cur-title">账本里没有环节（可能账本还没建或结构不对）</div></div>'
    : model.current === null
      ? '<div class="cur-card done"><div class="cur-title">全部环节已通过，没有在跑的阶段</div></div>'
    : `<div class="cur-card">`
      + `<div class="cur-title">当前阶段：${e(model.current.id)} ${e(model.current['名称'] ?? model.current.name)}</div>`
      + '<div class="cur-grid">'
      + `<div><span class="muted">状态</span><br><b>${e(stateOf(model.current)[1])}</b></div>`
      + `<div><span class="muted">员工窗</span><br><b class="mono">${e(model.current['员工窗口'] || '未登记')}</b></div>`
      + `<div><span class="muted">最近动作</span><br><b>${e(shortTime(model.current['最近动作']))}</b></div>`
      + `<div><span class="muted">退回次数</span><br><b>${e(model.current['退回次数'] ?? 0)}</b></div>`
      + `<div><span class="muted">发单</span><br><b class="mono">${e(model.current['发单'])}</b></div>`
      + '</div></div>';

  const now = model.generatedAt.toLocaleString('zh-CN', { hour12: false });
  // 头部只写人话：内部批次号（B1）换成「第 1 批」，接手轮次不露分母（原来的 10/6）。
  const subtitle = [batchText(model.batch), roundText(model.round)].filter(text => text !== '').join(' · ') || '—';
  // 总控会话：账本里有总控就带 data-jump-session（点一下走和环节框同一条跳转）；
  // 没有总控就写「无」，且不带这个属性——不可点。
  const controllerId = nonEmpty(model.controller?.sessionId);
  const controllerCell = controllerId === ''
    ? '<div><span class="muted">总控会话</span><br><b class="mono">无</b></div>'
    : `<div class="jump" data-jump-session="${e(controllerId)}" role="button" tabindex="0" title="点一下打开总控会话">`
      + `<span class="muted">总控会话</span><br><b class="mono">${e(shortSid(controllerId))}</b></div>`;

  // 三件套有一件读不到，顶部摘要就多一行；单件的原因在各自区块里。
  const brokenReads = Object.entries(model.reads)
    .filter(([, state]) => state.ok !== true)
    .map(([label, state]) => `${label}：${state.reason}`);
  const readWarning = brokenReads.length === 0
    ? ''
    : `<div class="board-warn">读不到：${e(brokenReads.join('；'))}</div>`;

  // P135：三段进度条与筛选条。进度条分母是「非作废」环节（与 pct 同一口径），旁边写待验收 / 打回各几条。
  const segments = progressSegments({
    total: model.total,
    passed: model.passed,
    awaiting: model.awaiting,
    rejected: model.rejected,
    voided: model.voided,
  });
  const barSegments = `<i class="seg-pass" style="width:${segments.pass}%"></i>`
    + `<i class="seg-await" style="width:${segments.await}%"></i>`
    + `<i class="seg-reject" style="width:${segments.reject}%"></i>`;
  const barLabel = `已通过 ${model.passed}、待验收 ${model.awaiting}、打回 ${model.rejected}`;
  const filterButtons = FILTER_GROUPS
    .map(([key, label]) => `<button type="button" class="fb${key === 'all' ? ' on' : ''}" data-filter-state="${key}" aria-pressed="${key === 'all' ? 'true' : 'false'}">${label}</button>`)
    .join('');

  return htmlShell(`看板 · ${ownerName}`, `
<div class="owner">当前项目：${e(ownerName)}</div>

<div class="top">
  <div><h1>${e(model.project)}</h1><div class="muted">${e(subtitle)}</div></div>
  <div><b>${model.passed} / ${model.total}</b> 环节已通过${model.voided > 0 ? `（作废 ${model.voided}）` : ''}<div class="bar" role="img" aria-label="${e(barLabel)}">${barSegments}</div><div class="segtext">待验收 ${model.awaiting} · 打回 ${model.rejected}</div></div>
  <div><span class="muted">待处理</span><br><b>${model.reads.挂账.ok ? `${model.openDebts.length} 条` : '读不到待处理'}</b></div>
  ${controllerCell}
  <div><span class="muted">生成时间</span><br><b>${e(now)}</b></div>
  <div><a class="btn" href="${e(allHref)}">全部项目</a></div>
  <details class="queuebox" data-queue-line="" data-queue-state="loading" data-queue-url="/api/p9-switch" data-queue-session="${e(nonEmpty(queueSessionId))}" title="点开看在排队的活与等了多久（10 秒刷新一次）">
    <summary><span class="qtext">排队信息读取中…</span></summary>
    <div class="qlist" data-queue-list=""><p class="qempty">排队信息读取中…</p></div>
  </details>
  <div class="reviewbox">
    <button type="button" class="btn" data-review-button="" data-review-url="${e(reviewHref ?? '')}" title="按这本账生成复盘草稿（账本\\复盘生成.py）">生成复盘</button>
    <div class="review-note muted" id="dsh-board-review-note" data-review-note="" role="status" aria-live="polite"></div>
  </div>
</div>

${readWarning}

${gitSummaryHtml(model)}

${recapHtml(model)}

<div class="filterbar" data-board-filter="">
  <div class="fbgroup" role="group" aria-label="按状态筛选">${filterButtons}</div>
  <input class="fbsearch" id="dsh-board-search" data-board-search="" type="search" autocomplete="off" placeholder="搜环节号、名称、会话 id" aria-label="搜环节号、名称、会话 id">
  <span class="muted" id="dsh-board-hit" data-board-hit=""></span>
  <span class="nomatch" id="dsh-board-nomatch" data-board-nomatch="" style="display:none">没有匹配的环节</span>
</div>

<details class="section" data-board-fold="流程" open><summary><h2>流程（左起按顺序，黑框=当前阶段）</h2></summary><div class="pipe">${chips.join('')}</div></details>

${currentBlock}

<details class="section" data-board-fold="环节明细" open><summary><h2>环节明细</h2></summary>
${stageTable(model)}</details>

<div class="section cols">
  <details class="col" data-board-fold="待处理" open><summary><h2>待处理</h2></summary><ul>${debtRows}</ul></details>
  <details class="col" data-board-fold="要求与口径" open><summary><h2>要求与口径</h2></summary>
    <div class="subcols">
      <section class="subcol" data-board-sub="要求"><h3>要求</h3>${canWriteRequirements ? '' : '<div class="muted" data-req-readonly-note="">要求为只读：只有本项目总控会话可以停用或启用。</div>'}<ul class="reqlist" data-board-requirements>${requirementRows}</ul><div class="req-note" data-req-note="" role="status" aria-live="polite"></div></section>
      <section class="subcol" data-board-sub="口径"><h3>口径</h3><ul>${decisionRows}</ul></section>
    </div>
  </details>
</div>

<script>${filterScript()}</script>
<script>${reviewScript()}</script>
<script>${queueScript()}</script>
<script>${chipJumpScript()}</script>
<script>${requirementScript()}</script>
<script>${recapScript()}</script>
<script>${foldScript()}</script>
<script>${timelineKeepScript()}</script>
`, projectFoldKey(model.ledgerFile, ownerName));
}

/** 全部项目总览：一项目一块，默认折叠（不带 open）。 */
function overviewHtml(blocks, state, currentHref) {
  const owner = state !== null && state !== undefined && state.ok === true
    ? `当前项目：${e(state.project.名)}`
    : `当前项目：${e(state?.reason ?? STATE.unbound)}<i>（总览照常可看）</i>`;

  const body = blocks.map(block => {
    const unreadable = nonEmpty(block['读不到']);
    const fold = `data-board-fold="总览:${e(block['名'])}" data-board-project-key="${e(projectFoldKey(block['账本'], block['名']))}"`;
    if (unreadable !== '') {
      return `<details ${fold}><summary><b>${e(block['名'])}</b> · 读不到：${e(unreadable)}</summary>`
        + `<p class="empty-line muted mono">账本 ${e(block['账本'])} 读不到：${e(unreadable)}</p></details>`;
    }
    const debtsText = block['未清挂账'] === null ? '读不到待处理' : `${block['未清挂账']} 条待处理`;
    const broken = nonEmpty(block['读不到件']);
    const warn = broken === '' ? '' : `<p class="board-warn">读不到：${e(broken)}</p>`;
    return `<details ${fold}><summary><b>${e(block['名'])}</b> · ${block['环节数']} 环节 · ${debtsText}</summary>`
      + `<div class="muted mono">账本 ${e(block['账本'])}</div>`
      + warn
      + stageTable(block.model)
      + '</details>';
  }).join('\n');

  return htmlShell('看板 · 全部项目', `
<div class="owner">${owner}</div>

<div class="top">
  <div><h1>全部项目</h1><div class="muted">按登记表顺序 · 共 ${blocks.length} 个 · 点标题展开</div></div>
  <div><a class="btn" href="${e(currentHref)}">只看当前项目</a></div>
</div>

<div class="section">
${body}
</div>

<div class="foot">本页只读登记表里列出的账本路径，不接受任意路径；展开某一块才看该工程的环节表。</div>
<script>${foldScript()}</script>
`);
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function htmlResponse(html) {
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * 查会话 cwd（P175）：只读这一个会话，不再 listSessions() 全量列会话。
 *
 * 1. 活会话优先：`ctx.get('sessions').get(sessionId)?.header.cwd`（同步拿到，零 IO）；
 * 2. 不在内存里时读单会话 observation：`sessionQuery.observeSession(sessionId, { projectionMode: 'none' })`，
 *    取 `.header.cwd`，用完立刻 `Symbol.dispose` 释放租约（冷会话也不列别的会话）；
 * 3. 服务缺失、抛错、会话不存在或没有 cwd → 回空串，交给上层按「未绑定会话」降级。
 * 显式 cwd / ledger 诊断参数的优先级不在这里改，由 resolve() 先判断。
 */
const sessionCwdPending = new WeakMap();
const SESSION_CWD_MAX_WAIT_MS = 1200;

function sessionCwd(ctx, sessionId) {
  if (sessionId === '') return '';
  try {
    const live = nonEmpty(ctx.get('sessions')?.get?.(sessionId)?.header?.cwd);
    if (live !== '') return live;
  } catch { /* continue with the cold lookup */ }
  let pending = sessionCwdPending.get(ctx);
  if (pending === undefined) sessionCwdPending.set(ctx, pending = new Map());
  if (pending.has(sessionId)) return pending.get(sessionId);
  if (pending.size >= 4) return '';
  const controller = new AbortController();
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(''); }, SESSION_CWD_MAX_WAIT_MS);
  });
  const work = coldSessionCwd(ctx, sessionId, controller.signal);
  const visible = Promise.race([work, timeout]);
  pending.set(sessionId, visible);
  const done = () => { clearTimeout(timer); pending.delete(sessionId); };
  work.then(done, done);
  return visible;
}

async function coldSessionCwd(ctx, sessionId, signal) {
  try {
    const persistence = ctx.get('sessionPersistence');
    if (typeof persistence?.stat === 'function') {
      const snapshot = await persistence.stat(sessionId, { signal });
      if (snapshot !== undefined && snapshot !== null) return nonEmpty(snapshot.header?.cwd);
    }
  } catch {
    // 旧宿主或不可用的持久层仍使用单会话 observation。
  }
  if (signal.aborted) return '';
  let query = null;
  try {
    query = ctx.get('sessionQuery');
  } catch {
    return '';
  }
  if (query === undefined || query === null || typeof query.observeSession !== 'function') return '';
  let observation = null;
  try {
    observation = await query.observeSession(sessionId, { projectionMode: 'none', signal });
    return nonEmpty(observation?.header?.cwd);
  } catch {
    return '';
  } finally {
    if (observation !== null && observation !== undefined) {
      try {
        const dispose = typeof Symbol === 'function' ? observation[Symbol.dispose] : null;
        if (typeof dispose === 'function') dispose.call(observation);
      } catch {
        // 释放失败不影响已经读到的 cwd
      }
    }
  }
}

/**
 * 全部项目：只读登记表里列出的账本，读不到的单独标，不挡别的块。
 * P153/P32：options.idleEventFile / options.runningEventFile 原样转给 buildModel（收工 / 开工事件落点）。
 */
function collectProjects(entries, options = {}) {
  return entries.map(item => {
    const label = nonEmpty(item['名']) || nonEmpty(item['根']) || '（未命名）';
    const ledgerFile = nonEmpty(item['账本']);
    if (ledgerFile === '') return { 名: label, 账本: '', 读不到: '登记表里这一条没有「账本」' };
    const model = buildModel(ledgerFile, { ...options, projectRoot: nonEmpty(item['根']) });
    if (model.ok !== true) return { 名: label, 账本: ledgerFile, 读不到: model.reason };
    const broken = Object.entries(model.reads)
      .filter(([, state]) => state.ok !== true)
      .map(([name, state]) => `${name}：${state.reason}`)
      .join('；');
    return {
      名: label,
      账本: ledgerFile,
      环节数: model.total,
      未清挂账: model.reads.挂账.ok ? model.openDebts.length : null,
      读不到件: broken,
      当前阶段: model.current === null
        ? null
        : { id: model.current.id, 名称: model.current['名称'] ?? model.current.name, 状态: model.current['状态'] ?? '未发' },
      model,
    };
  });
}

/**
 * 跑账本目录里的 复盘生成.py（P137，看板「生成复盘」按钮的服务端那一半）。
 *
 * 只做一件事：起一个 python 子进程，让脚本自己读写；用 `--json` 取一行机器可读结果
 * （`{ok:true, path, chars}`），把失败原因原样带回给页面，不吞错。
 * 解释器取 config.python → 环境变量 DSH_PYTHON → `python`；脚本路径默认
 * `<账本目录>\复盘生成.py`，可用 config.reviewScript 换。
 * @returns {{ok:true, path:string, chars:number}|{ok:false, error:string}}
 */
function runReview(state, config) {
  const ledgerFile = nonEmpty(state?.ledgerFile);
  if (ledgerFile === '') return { ok: false, error: '没有定位到账本，生成不了复盘' };
  const folder = path.dirname(ledgerFile);
  const script = nonEmpty(config?.reviewScript) || path.join(folder, REVIEW_SCRIPT);
  if (!fs.existsSync(script)) {
    return { ok: false, error: `账本目录里没有 ${REVIEW_SCRIPT}：${script}` };
  }
  const python = nonEmpty(config?.python) || nonEmpty(process.env.DSH_PYTHON) || 'python';
  let run = null;
  try {
    run = spawnSync(python, [script, '--json'], {
      cwd: folder,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8',
      timeout: REVIEW_TIMEOUT,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    return { ok: false, error: `起不了 ${python}：${error instanceof Error ? error.message : String(error)}` };
  }
  if (run.error) return { ok: false, error: `生成复盘失败：${run.error.message}` };
  const stdout = nonEmpty(run.stdout);
  const stderr = nonEmpty(run.stderr);
  if (run.status !== 0) {
    return { ok: false, error: `生成复盘失败（退出码 ${String(run.status)}）：${stderr || stdout || '脚本没输出'}` };
  }
  const last = stdout.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '').pop() ?? '';
  let body = null;
  try {
    body = JSON.parse(last);
  } catch {
    body = null;
  }
  if (body === null || typeof body !== 'object' || body.ok !== true || nonEmpty(body.path) === '') {
    return { ok: false, error: `复盘脚本没回可读的结果：${stdout || stderr || '没有输出'}` };
  }
  return { ok: true, path: nonEmpty(body.path), chars: Number(body.chars) || 0 };
}

/**
 * P183：组装正式全景的整份快照 bundle（GET 与写后回读共用同一份逻辑）。
 *
 * - P227 起，调用方已由 judgeReadState 确认请求命中了至少一个账本可读的已登记工程；
 *   普通窗、商讨窗、员工窗与总控窗都按同一只读口径，为所有登记项目构建真实只读 bundle；
 *   无上下文/未命中在路由层就拒绝，绝不调用这里，也不返回任何项目数据；
 *   坏账本、缺根或账本仍给安全占位，失败项目不借用其它项目数据；
 * - 每个项目带 `canSaveRequirements`：只有请求会话 === 那个项目账本的 总控.sessionId 才为 true；
 *   跨项目/非总控只读；写入口另由 authorizePanoramaSave 逐请求重验总控身份；
 * - `rootPath` 是登记表里的项目根，仅用于前端保存时定位当前显示的项目（服务端仍重验身份）。
 */
/**
 * P210/P298：全景 bundle 的每个项目要求条目带上 短规则 / 受众 / 短规则字数；项目带兼容统计字段与同源评估读数。
 * 兼容字段沿用旧名（requirementShortTotal 全量档案口径；active/missing 走 evaluateRequirements 生效逐条口径）；
 * 新增 requirementFileStatus / requirementGaps / requirementCriticalGaps / requirementBudget / requirementForecast。
 * 只在 index.js 的宿主数据层补齐（panorama/bundle.js 只保留原文与已有展示字段，前端渲染另单）。
 * @param bundle 全景快照
 * @param modelsByName 可选 Map<项目名, buildModel 模型>（用于文件状态/文件级错误），缺省按 ok 推断
 */
function attachRequirementShortFieldsToBundle(bundle, modelsByName = new Map(), modelsByKey = new Map()) {
  if (bundle === null || typeof bundle !== 'object' || !Array.isArray(bundle.projects)) return bundle;
  for (const project of bundle.projects) {
    if (project === null || typeof project !== 'object' || Array.isArray(project)) continue;
    const requirements = project.requirements;
    if (requirements === null || typeof requirements !== 'object' || Array.isArray(requirements)) continue;
    const rawList = [];
    for (const requirement of Object.values(requirements)) {
      if (requirement === null || typeof requirement !== 'object' || Array.isArray(requirement)) continue;
      const rawCandidate = requirement.raw !== null && typeof requirement.raw === 'object' && !Array.isArray(requirement.raw)
        ? requirement.raw
        : {};
      const raw = REQUIREMENT_RAW_SOURCE.get(rawCandidate) || rawCandidate;
      requirement.raw = raw;
      rawList.push(raw);
      const source = {
        '短规则': requirement['短规则'] !== undefined ? requirement['短规则'] : raw['短规则'],
        '受众': requirement['受众'] !== undefined ? requirement['受众'] : raw['受众'],
      };
      const shortRule = requirementShortRuleOf(source);
      const audiences = requirementAudienceOf(source);
      requirement['短规则'] = shortRule;
      requirement['受众'] = audiences;
      requirement['短规则字数'] = codePointLength(shortRule);
    }
    const model = modelsByKey.get(project.projectKey) || modelsByName.get(project.name);
    const fileStatus = model && typeof model.requirementFileStatus === 'string' ? model.requirementFileStatus : 'ok';
    const ledgerLike = {
      环节: Object.values(project.tasks && typeof project.tasks === 'object' ? project.tasks : {})
        .filter(task => task !== null && typeof task === 'object' && !Array.isArray(task))
        .map(task => ({ id: task.id, 员工窗口: task.window })),
    };
    const goalsLike = (Array.isArray(project.goals) ? project.goals : [])
      .filter(goal => goal !== null && typeof goal === 'object' && !Array.isArray(goal))
      .map(goal => ({
        internalId: goal.internalId,
        source: goal.source,
        status: goal.status,
        stageIds: Array.isArray(goal.stages) ? goal.stages : [],
      }));
    const plansLike = Array.isArray(project.plans) ? project.plans : [];
    const debtsLike = (Array.isArray(project.debts) ? project.debts : [])
      .map(debt => (debt !== null && typeof debt === 'object' && debt.raw !== null && typeof debt.raw === 'object' ? debt.raw : debt));
    const budgetInputs = { goals: goalsLike, ledger: ledgerLike, plans: plansLike, debts: debtsLike };
    const report = requirementEvaluationOf(rawList, fileStatus, budgetInputs);
    project.requirementShortTotal = report.total;
    project.requirementShortActiveTotal = report.activeTotal;
    project.requirementShortActiveCount = report.activeCount;
    project.requirementShortMissing = report.missingShortRule;
    project.requirementAudienceMissing = report.missingAudience;
    project.requirementFileStatus = report.evaluated.fileStatus;
    project.requirementFileReadable = fileStatus === 'ok' || fileStatus === 'missing';
    project.requirementGaps = report.evaluated.gaps;
    project.requirementCriticalGaps = report.evaluated.criticalGaps;
    project.requirementBudget = report.evaluated.budget;
    project.requirementForecast = requirementForecastOf(rawList, ledgerLike, goalsLike, fileStatus, { plans: plansLike, debts: debtsLike });
  }
  return bundle;
}

/**
 * P259：读一次进程内排队队列的只读快照（与 lib\dispatch 的 WINDOW_QUEUE_GLOBAL_KEY、
 * lib\switch 的 op=queue 同一个 globalThis 符号）。队列没加载、读不到或快照形状不对一律按 null（空队列），
 * 不抛错、不影响其它数据块；每次全景快照只读一次，传给全部项目 bundle 共用。
 */
const WINDOW_QUEUE_GLOBAL_KEY = 'dsh.superagent.window-queue';
function readWindowQueueSnapshot() {
  try {
    const shared = globalThis[Symbol.for(WINDOW_QUEUE_GLOBAL_KEY)];
    if (shared === null || shared === undefined || typeof shared !== 'object' || typeof shared.snapshot !== 'function') return null;
    const snapshot = shared.snapshot();
    if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * P319/P320：按需只读用量接口的参数白名单与项目描述。
 * 只按登记表里的项目读取（不接受任意路径）；用量计算只针对请求项目，
 * 其它登记项目只提供名称/根/环节窗口/总控会话用于归属与隔离，不读取其它项目会话事件。
 */
const USAGE_PARAMS = new Set(['view', 'op', 'format', 'sessionId', 'project', 'cwd']);

function usageProjectOfEntry(entry, read) {
  const name = nonEmpty(entry?.['名']) || nonEmpty(entry?.['根']) || '（未命名项目）';
  const root = nonEmpty(entry?.['根']);
  let controller = '';
  const stages = [];
  if (read !== null && typeof read === 'object' && read.done === true) {
    const ledger = read.value;
    if (ledger !== null && typeof ledger === 'object' && !Array.isArray(ledger)) {
      const orchestrator = ledger['总控'] !== null && typeof ledger['总控'] === 'object' ? ledger['总控'] : {};
      controller = nonEmpty(orchestrator['sessionId'] ?? orchestrator.sessionId);
      const seen = new Set();
      for (const raw of Array.isArray(ledger['环节']) ? ledger['环节'] : []) {
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const id = nonEmpty(raw.id ?? raw['编号']);
        if (id === '' || seen.has(id)) continue;
        seen.add(id);
        stages.push({ id, window: nonEmpty(raw['员工窗口'] ?? raw.window) });
      }
    }
  }
  return { name, root, controller, stages };
}

/**
 * P319：GET /api/p2-board?view=panorama&op=usage&format=json&project=...&sessionId=...
 * - 鉴权沿用全景只读/凭据口径：有会话身份时要求会话 cwd 命中任一登记工程或是任一登记项目总控；
 *   没有会话身份时只接受落在已登记工程内的 cwd；
 * - 只调用 usage-request.js 的只读缓存服务，不写账本/设置/磁盘，不调用任何写方法；
 * - 未就绪、服务缺失、抛错、超时都返回 usage.state='unavailable' + 可读 reason，HTTP 200 供页面展示重试。
 */
async function handleUsageRequest(params, registryFile, ctx, loadUsageApi, cache = null) {
  const extras = [...new Set([...params.keys()].filter(key => !USAGE_PARAMS.has(key)))];
  if (extras.length > 0) {
    return jsonResponse(400, {
      ok: false,
      error: `用量读取不接受参数：${extras.join('、')}；只按当前查看项目只读取用量`,
    });
  }
  const sessionId = nonEmpty(params.get('sessionId'));
  const selector = nonEmpty(params.get('project'));
  const explicitCwd = nonEmpty(params.get('cwd'));
  const registryRead = cachedReadJson(cache, registryFile);
  if (!registryRead.done) {
    return jsonResponse(500, { ok: false, error: `读不到工程登记表：${registryRead.reason}` });
  }
  const entries = projectEntries(registryRead.value);
  const cwd = explicitCwd !== '' ? explicitCwd : await sessionCwd(ctx, sessionId);
  let entry = selector !== '' ? registeredEvidenceProject(entries, selector) : null;
  if (selector !== '' && entry === null) {
    return jsonResponse(404, { ok: false, error: '当前查看项目不在登记表内或无法唯一定位' });
  }
  if (selector === '') {
    const hit = matchProject(entries, cwd);
    if (hit === null) {
      return jsonResponse(400, { ok: false, error: '读取用量需要当前查看项目 project，或能定位登记工程的会话/目录' });
    }
    entry = hit.项目;
  }
  if (sessionId !== '') {
    const allowed = canReadRegisteredEvidence(entries, entry, sessionId, cwd);
    if (!allowed.ok) return jsonResponse(allowed.status ?? 403, { ok: false, error: allowed.error });
  } else if (cwd === '' || matchProject(entries, cwd) === null) {
    return jsonResponse(403, { ok: false, error: '读取用量需要已登记的会话身份，或落在已登记工程内的目录' });
  }
  const targetLedgerFile = nonEmpty(entry['账本']);
  const targetRead = cachedReadJson(cache, targetLedgerFile);
  const targetIndex = entries.findIndex(item => item === entry);
  const index = targetIndex >= 0 ? targetIndex : 0;
  const projects = entries.map(item => usageProjectOfEntry(
    item,
    item === entry ? targetRead : cachedReadJson(cache, nonEmpty(item['账本'])),
  ));
  const targetName = nonEmpty(entry['名']) || nonEmpty(entry['根']) || '（未命名项目）';
  const targetRoot = nonEmpty(entry['根']);
  let api;
  try {
    api = await loadUsageApi();
  } catch {
    return jsonResponse(503, { ok: false, readOnly: true, error: '费用统计模块暂不可用，请重试' });
  }
  const { service: usageService, unavailableProjectUsages } = api;
  if (!targetRead.done) {
    const unavailable = unavailableProjectUsages(
      [projects[index]],
      `读不到项目账本：${targetRead.reason}`,
      new Date(),
    )[0];
    return jsonResponse(200, {
      ok: true, readOnly: true, project: { name: targetName, root: targetRoot }, usage: unavailable,
    });
  }
  let usageValue = null;
  try {
    usageValue = await usageService.getUsage(projects, index);
  } catch (error) {
    usageValue = unavailableProjectUsages(
      [projects[index]],
      `用量与费用统计不可用：${error instanceof Error ? error.message : String(error)}`,
      new Date(),
    )[0];
  }
  if (usageValue === null || usageValue === undefined) {
    usageValue = unavailableProjectUsages(
      [projects[index]],
      '用量与费用统计不可用：聚合结果缺失',
      new Date(),
    )[0];
  }
  return jsonResponse(200, {
    ok: true, readOnly: true, project: { name: targetName, root: targetRoot }, usage: usageValue,
  });
}

function buildPanoramaSnapshot(input) {
  const state = input.state;
  const model = input.model;
  const registryFile = input.registryFile;
  const idleEventFile = input.idleEventFile;
  const runningEventFile = input.runningEventFile;
  const cache = input.cache !== null && typeof input.cache === 'object' ? input.cache : null;
  const now = input.now instanceof Date ? input.now : new Date();
  const queueSnapshot = readWindowQueueSnapshot();
  const registryRead = cachedReadJson(cache, registryFile);
  const registryValue = registryRead.done && registryRead.value !== null
    && typeof registryRead.value === 'object' && !Array.isArray(registryRead.value)
    ? registryRead.value
    : null;
  const entries = projectEntries(registryValue);
  const currentLedgerKey = normalizeCwd(state.ledgerFile);
  const currentName = nonEmpty(state.project?.名) || nonEmpty(model.project);
  const sessionId = nonEmpty(state.sessionId);
  const currentController = nonEmpty(model.controllerSessionId);
  const currentWritable = sessionId !== '' && currentController !== '' && sessionId === currentController;
  const projects = [];
  const modelsByName = new Map();
  const modelsByKey = new Map();
  const projectKeys = new Set();
  let currentProject = null;
  const uniqueProjectKey = (base) => {
    const seed = nonEmpty(base) || 'project';
    let key = seed;
    let suffix = 1;
    while (projectKeys.has(key)) {
      suffix += 1;
      key = `${seed}#${suffix}`;
    }
    projectKeys.add(key);
    return key;
  };
  let currentAdded = false;
  const goalTreeOfModel = (modelValue, file) => {
    const key = goalTreePathForLedger(file);
    if (cache !== null && cache.goalTrees instanceof Map && cache.goalTrees.has(key)) {
      return cache.goalTrees.get(key);
    }
    return undefined;
  };
  const addCurrent = () => {
    if (currentAdded) return;
    const built = buildProjectBundle({
      model,
      project: state.project ?? { 名: currentName, 根: '', 账本: state.ledgerFile },
      generatedAt: model.generatedAt,
      canSaveRequirements: currentWritable,
      queueSnapshot,
      goalTree: goalTreeOfModel(model, nonEmpty(model.ledgerFile) || nonEmpty(state.ledgerFile)),
    });
    projects.push(built);
    modelsByName.set(built.name, model);
    built.projectKey = uniqueProjectKey(normalizeCwd(nonEmpty(model.ledgerFile) || nonEmpty(state.ledgerFile)) || `name:${built.name}`);
    built.current = true;
    modelsByKey.set(built.projectKey, model);
    currentProject = built;
    currentAdded = true;
  };
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const item = entries[entryIndex];
    const label = nonEmpty(item['名']) || nonEmpty(item['根']) || '（未命名）';
    const entryLedger = nonEmpty(item['账本']);
    const entryRoot = nonEmpty(item['根']);
    const entryKeyBase = normalizeCwd(entryLedger) || (entryRoot === '' ? '' : `root:${normalizeCwd(entryRoot)}`) || `entry:${entryIndex}:${label}`;
    if (!currentAdded && entryLedger !== '' && normalizeCwd(entryLedger) === currentLedgerKey) {
      const built = buildProjectBundle({
        model,
        project: { 名: label, 根: entryRoot, 账本: entryLedger },
        generatedAt: model.generatedAt,
        canSaveRequirements: currentWritable,
        queueSnapshot,
        goalTree: goalTreeOfModel(model, nonEmpty(model.ledgerFile) || entryLedger),
      });
      projects.push(built);
      modelsByName.set(built.name, model);
      built.projectKey = uniqueProjectKey(entryKeyBase);
      built.current = true;
      modelsByKey.set(built.projectKey, model);
      currentProject = built;
      currentAdded = true;
      continue;
    }
    if (entryLedger === '' || entryRoot === '') {
      const built = buildUnavailableProject(label, '登记表里缺少根或账本', now);
      built.projectKey = uniqueProjectKey(entryKeyBase);
      projects.push(built);
      continue;
    }
    // 其它项目：只读请求命中任一登记工程后，所有登记项目都按真实账本只读构建；写位仍逐项目只认各自总控。
    const other = buildModel(entryLedger, {
      // 全景读取新鲜现状或底层账本；不在页面请求里同步运行 Python。
      idleEventFile, runningEventFile, cache, registryFile, projectRoot: entryRoot, allowStateRefresh: false,
    });
    if (other.ok !== true) {
      const built = buildUnavailableProject(label, STATE.noLedger, now);
      built.projectKey = uniqueProjectKey(entryKeyBase);
      projects.push(built);
      continue;
    }
    const otherProject = { 名: label, 根: entryRoot, 账本: entryLedger };
    const built = buildProjectBundle({
      model: other,
      project: otherProject,
      generatedAt: other.generatedAt,
      canSaveRequirements: sessionId !== '' && sessionId === nonEmpty(other.controllerSessionId),
      queueSnapshot,
      goalTree: goalTreeOfModel(other, entryLedger),
    });
    built.projectKey = uniqueProjectKey(entryKeyBase);
    modelsByKey.set(built.projectKey, other);
    projects.push(built);
    modelsByName.set(built.name, other);
  }
  addCurrent();
  return attachRequirementShortFieldsToBundle({
    schemaVersion: 1,
    readOnly: true,
    writable: true,
    defaultProject: currentName,
    defaultProjectKey: currentProject?.projectKey ?? '',
    viewerSessionId: sessionId,
    generatedAt: model.generatedAt.toISOString(),
    projects,
  }, modelsByName, modelsByKey);
}

/** P199：找到当前查看的登记项目；只按登记根或登记名精确匹配，不把请求值当文件路径。 */
function registeredEvidenceProject(entries, selector) {
  const target = nonEmpty(selector);
  if (target === '') return null;
  const byRoot = entries.filter(item => nonEmpty(item['根']) !== '' && normalizeCwd(item['根']) === normalizeCwd(target));
  if (byRoot.length === 1) return byRoot[0];
  if (byRoot.length > 1) return null;
  const byName = entries.filter(item => nonEmpty(item['名']) === target);
  return byName.length === 1 ? byName[0] : null;
}

/**
 * P199/P227：凭据只读与全景只读同口径。
 * - 请求会话的 cwd 命中任一已登记工程（由 sessionCwd 从宿主会话服务取得）：可读任一所选登记项目的凭据；
 * - 或请求会话是登记表里任一项目账本的总控：可读所选登记项目（含自己项目，不要求会话带 cwd）；
 * - 无会话、会话查不到 cwd 且不是任何项目总控：拒绝且不返回正文。这里从不授予写权限。
 */
function canReadRegisteredEvidence(entries, targetEntry, sessionId, cwd = '') {
  const sid = nonEmpty(sessionId);
  if (sid === '') return { ok: false, error: '读取凭据需要已登记的会话身份（缺少 sessionId）' };
  const targetRead = readJson(targetEntry['账本']);
  if (!targetRead.done) return { ok: false, status: 404, error: `读不到项目账本：${targetRead.reason}` };
  // 保留既有口径：目标项目自己的总控/登记员工窗不依赖实时 cwd 也能读本项目凭据。
  if (switchGate(targetRead, sid).on) return { ok: true };
  if (nonEmpty(cwd) !== '' && matchProject(entries, cwd) !== null) return { ok: true };
  const registryEntries = { 项目: entries };
  for (const entry of entries) {
    const root = nonEmpty(entry?.['根']);
    if (root === '') continue;
    if (resolveWindowIdentity({ registry: registryEntries, cwd: root, sessionId: sid }).role === 'orchestrator') {
      return { ok: true };
    }
  }
  return { ok: false, status: 403, error: '当前会话无权读取这个项目的验收凭据' };
}

/** P199：按硬上限读文件；先 open 真实解析后的路径，fstat 确认是常规文件，正文绝不越过上限。 */
function readEvidenceFileBounded(file, maxBytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('目标不是常规文件');
    const wanted = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(wanted);
    let offset = 0;
    while (offset < wanted) {
      const count = fs.readSync(fd, buffer, offset, wanted - offset, offset);
      if (!(count > 0)) break;
      offset += count;
    }
    const content = new TextDecoder('utf-8', { fatal: false }).decode(buffer.subarray(0, offset));
    return {
      content,
      truncated: stat.size > offset,
      fileSize: stat.size,
      bytesRead: offset,
      maxBytes,
    };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * P199：受控只读文档接口。只接受当前查看项目 + 环节号 + 三个凭据字段之一，
 * 每次从磁盘账本重新核对登记值；路径/决策号由客户端提交的一律不使用。
 */
async function handleEvidenceDocument(params, config, registryFile, ctx) {
  const allowed = new Set(['op', 'view', 'sessionId', 'project', 'id', 'field']);
  const extras = [...new Set([...params.keys()].filter(key => !allowed.has(key)))];
  if (extras.length > 0) {
    return jsonResponse(400, {
      ok: false,
      error: `凭据读取不接受参数：${extras.join('、')}；只按当前查看项目、环节编号与凭据字段读取账本已登记的文件`,
    });
  }
  const sessionId = nonEmpty(params.get('sessionId'));
  const projectSelector = nonEmpty(params.get('project'));
  const id = nonEmpty(params.get('id'));
  const field = nonEmpty(params.get('field'));
  if (sessionId === '') {
    return jsonResponse(403, { ok: false, error: '读取凭据需要已登记的会话身份（缺少 sessionId）' });
  }
  if (projectSelector === '' || id === '') {
    return jsonResponse(400, { ok: false, error: '读取凭据需要当前查看项目 project 与环节编号 id' });
  }
  if (!EVIDENCE_FIELDS.includes(field)) {
    return jsonResponse(400, { ok: false, error: '凭据字段只接受 发单 / 回执 / 验收判定' });
  }
  const registryRead = readJson(registryFile);
  if (!registryRead.done) return jsonResponse(500, { ok: false, error: `读不到工程登记表：${registryRead.reason}` });
  const entries = projectEntries(registryRead.value);
  const entry = registeredEvidenceProject(entries, projectSelector);
  if (entry === null) {
    return jsonResponse(404, { ok: false, error: '当前查看项目不在登记表内或无法唯一定位' });
  }
  const ledgerFile = nonEmpty(entry['账本']);
  const rootPath = nonEmpty(entry['根']);
  if (ledgerFile === '' || rootPath === '') {
    return jsonResponse(404, { ok: false, error: '登记表里这个项目缺少根或账本，不能读取凭据' });
  }
  const cwd = await sessionCwd(ctx, sessionId);
  const allowedRead = canReadRegisteredEvidence(entries, entry, sessionId, cwd);
  if (!allowedRead.ok) return jsonResponse(allowedRead.status ?? 403, { ok: false, error: allowedRead.error });
  const ledgerRead = readJson(ledgerFile);
  if (!ledgerRead.done) return jsonResponse(404, { ok: false, error: `读不到项目账本：${ledgerRead.reason}` });
  const stages = Array.isArray(ledgerRead.value?.['环节']) ? ledgerRead.value['环节'] : [];
  const stage = stages.find(item => item !== null && typeof item === 'object' && !Array.isArray(item) && nonEmpty(item.id) === id);
  if (stage === undefined) return jsonResponse(404, { ok: false, error: '这个项目账本里没有该环节' });
  const rawRef = stage[field];
  if (rawRef === undefined || rawRef === null || (typeof rawRef === 'string' && rawRef.trim() === '')) {
    return jsonResponse(404, { ok: false, error: '该项凭据未登记' });
  }
  if (typeof rawRef !== 'string' || rawRef !== rawRef.trim()) {
    return jsonResponse(403, { ok: false, error: '该项凭据的登记值不可用，拒绝打开' });
  }
  if (field === '验收判定') {
    const decisionMatch = /^决策:(D[0-9]+)$/u.exec(rawRef);
    if (decisionMatch !== null) {
      const decisionFile = path.join(path.dirname(ledgerFile), '决策.json');
      const decisionsRead = readJson(decisionFile);
      if (!decisionsRead.done || !Array.isArray(decisionsRead.value)) {
        return jsonResponse(404, { ok: false, error: '读不到决策记录，无法打开验收判定' });
      }
      const decision = decisionsRead.value.find(item => item !== null && typeof item === 'object' && !Array.isArray(item) && nonEmpty(item.id) === decisionMatch[1]);
      if (decision === undefined) return jsonResponse(404, { ok: false, error: '验收判定引用的决策记录不存在' });
      return jsonResponse(200, {
        ok: true,
        readOnly: true,
        kind: 'decision',
        id,
        field,
        ref: rawRef,
        decisionId: decisionMatch[1],
        decision: {
          id: nonEmpty(decision.id),
          text: typeof decision['结论'] === 'string' ? decision['结论'] : '',
          impact: typeof decision['影响面'] === 'string' ? decision['影响面'] : '',
          date: nonEmpty(decision['日期']),
          batch: nonEmpty(decision['批次']),
        },
      });
    }
    if (rawRef.startsWith('决策:')) {
      return jsonResponse(403, { ok: false, error: '验收判定的决策引用格式不合法，拒绝打开' });
    }
  }
  const inspected = inspectEvidenceFile(rootPath, rawRef);
  if (!inspected.ok) {
    if (inspected.state === 'missing') return jsonResponse(404, { ok: false, error: '凭据文件不存在，无法打开' });
    if (inspected.state === 'forbidden') return jsonResponse(403, { ok: false, error: '凭据登记路径越出本项目工程根，拒绝打开' });
    return jsonResponse(403, { ok: false, error: `凭据登记路径不合法，拒绝打开：${inspected.reason}` });
  }
  const configuredMax = Number(config?.evidenceMaxBytes);
  const maxBytes = Number.isFinite(configuredMax) && configuredMax > 0
    ? Math.min(Math.trunc(configuredMax), EVIDENCE_DOC_MAX_BYTES)
    : EVIDENCE_DOC_MAX_BYTES;
  let doc = null;
  try {
    doc = readEvidenceFileBounded(inspected.realPath, maxBytes);
  } catch (error) {
    return jsonResponse(404, {
      ok: false,
      error: `凭据文件读不到：${error instanceof Error ? error.message : String(error)}`,
    });
  }
  const extension = path.extname(inspected.name).toLowerCase();
  return jsonResponse(200, {
    ok: true,
    readOnly: true,
    kind: 'file',
    id,
    field,
    ref: rawRef,
    name: inspected.name,
    format: extension === '.md' || extension === '.markdown' ? 'markdown' : 'text',
    content: doc.content,
    truncated: doc.truncated,
    fileSize: doc.fileSize,
    bytesRead: doc.bytesRead,
    maxBytes,
  });
}

/**
 * P183：正式全景页保存要求的授权关 —— 只允许本项目 总控.sessionId === 本会话 的会话。
 *
 * judgeState 放行总控窗与登记过的员工窗；写要求再收紧一层：员工窗、无会话（只带 cwd）、
 * 普通窗、未登记、坏账本一律拒绝且零写盘。返回 `{ok:true}` 或 `{ok:false, error, detail}`。
 */
function authorizePanoramaSave(state) {
  const sid = nonEmpty(state?.sessionId);
  if (sid === '') {
    return { ok: false, error: '保存要求需要总控会话身份：请求没有可用的 sessionId，不能写入' };
  }
  const ledgerFile = nonEmpty(state?.ledgerFile);
  if (ledgerFile === '') return { ok: false, error: '没有定位到账本，保存不了要求' };
  const ledgerRead = readJson(ledgerFile);
  if (!ledgerRead.done) return { ok: false, error: `账本读不到，不能保存要求：${ledgerRead.reason}` };
  const ledger = ledgerRead.value;
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) {
    return { ok: false, error: '账本结构不对，不能保存要求' };
  }
  const controller = orchestratorIdOfLedger(ledger);
  const resolved = resolveWindowIdentity({ ledger, sessionId: sid });
  if (controller === '' || resolved.role !== 'orchestrator' || resolved.identity.orchestrator !== sid) {
    return {
      ok: false,
      error: '只有本项目总控会话可以修改要求；当前会话不是总控',
      detail: `账本 总控.sessionId=${controller === '' ? '（空）' : controller}，本会话=${sid}`,
    };
  }
  return { ok: true };
}

/** P183：解析保存要求的请求体（JSON 对象，或 application/x-www-form-urlencoded 表单）。 */
async function parseRequirementSaveBody(request) {
  const contentType = String(request.headers.get('content-type') ?? '').toLowerCase();
  let text = '';
  try {
    text = await request.text();
  } catch (error) {
    throw new Error(`读不到请求体：${error instanceof Error ? error.message : String(error)}`);
  }
  if (text.trim() === '') throw new Error('请求体为空：需要 JSON 对象（要求 / 强度 / 状态 / 补充说明 / 关联目标 / 短规则 / 受众）');
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(text);
    const out = {};
    for (const key of ['id', '要求', '强度', '状态', '补充说明', '适用类型', '短规则', '用户原话', '出处', '原因']) {
      if (form.has(key)) out[key] = form.get(key) ?? '';
    }
    for (const key of ['关联目标', '关联环节', '受众']) {
      if (!form.has(key)) continue;
      const raws = form.getAll(key);
      if (raws.length === 1 && raws[0].trim().startsWith('[')) {
        try {
          out[key] = JSON.parse(raws[0]);
        } catch {
          throw new Error(`${key} 不是合法 JSON 数组`);
        }
      } else {
        out[key] = raws;
      }
    }
    return out;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('请求体应为 JSON 对象');
  }
  return value;
}

/**
 * P183：看板保存一条长期要求（宿主侧那一半）。
 *
 * 只起 python 子进程调账本目录里的 `记账.py save-requirement`（参数数组，不拼 shell），
 * 让脚本自己做校验、状态机、备份、原子替换与流水；看板不直接读写 要求.json。
 * 解释器取 config.pythonExe → config.python → DSH_PYTHON → python；脚本默认
 * `<账本目录>\记账.py`，可用 config.ledgerScript 覆盖（影子副本同名即可）。
 * @returns {{ok:true,id:string,output:string}|{ok:false,error:string}}
 */
export function runSaveRequirement(state, config, fields, by) {
  const ledgerFile = nonEmpty(state?.ledgerFile);
  if (ledgerFile === '') return { ok: false, error: '没有定位到账本，保存不了要求' };
  const folder = path.dirname(ledgerFile);
  const script = nonEmpty(config?.ledgerScript) || path.join(folder, '记账.py');
  if (!fs.existsSync(script)) {
    return { ok: false, error: `账本目录里没有 记账.py：${script}` };
  }
  const python = nonEmpty(config?.pythonExe) || nonEmpty(config?.python) || nonEmpty(process.env.DSH_PYTHON) || 'python';
  const input = fields !== null && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const args = [script, 'save-requirement'];
  const rawId = typeof input.id === 'string' ? input.id.trim() : '';
  if (rawId !== '') args.push('--id', rawId);
  for (const key of ['要求', '强度', '状态', '补充说明', '适用类型', '短规则']) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (value === null || value === undefined) continue;
    if (typeof value !== 'string') return { ok: false, error: `字段 ${key} 应为字符串` };
    args.push(`--${key}`, value);
  }
  if (Object.hasOwn(input, '受众')) {
    const audiences = input['受众'];
    if (!Array.isArray(audiences) || audiences.some(item => typeof item !== 'string')) {
      return { ok: false, error: '字段 受众 应为字符串数组（总控 / 员工 / 商讨窗，至少一个）' };
    }
    args.push('--受众', JSON.stringify(audiences));
  }
  if (Object.hasOwn(input, '关联目标')) {
    const links = input['关联目标'];
    if (!Array.isArray(links) || links.some(item => typeof item !== 'string')) {
      return { ok: false, error: '字段 关联目标 应为字符串数组（目标稳定内部 id）' };
    }
    args.push('--关联目标', JSON.stringify(links));
  }
  if (Object.hasOwn(input, '关联环节')) {
    const links = input['关联环节'];
    if (!Array.isArray(links) || links.some(item => typeof item !== 'string')) {
      return { ok: false, error: '字段 关联环节 应为字符串数组（正式账本 P 号）' };
    }
    args.push('--关联环节', JSON.stringify(links));
  }
  const who = nonEmpty(by);
  if (who !== '') args.push('--by', who);
  let run = null;
  try {
    run = spawnSync(python, args, {
      cwd: folder,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8',
      timeout: REQUIREMENT_TIMEOUT,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    return { ok: false, error: `起不了 ${python}：${error instanceof Error ? error.message : String(error)}` };
  }
  if (run.error) return { ok: false, error: `保存要求失败：${run.error.message}` };
  const stdout = nonEmpty(run.stdout);
  const stderr = nonEmpty(run.stderr);
  const flat = [stderr, stdout].filter(text => text !== '').join('\n').split(/\r?\n/u)
    .map(line => line.trim()).filter(line => line !== '').join(' ');
  if (run.status !== 0) {
    return { ok: false, error: `保存要求失败（退出码 ${String(run.status)}）：${flat || '记账.py 没有输出'}` };
  }
  let savedId = rawId;
  if (savedId === '') {
    const hit = /^(?:记要求|改要求)：(R\d+)/mu.exec(stdout);
    savedId = hit === null ? '' : hit[1];
  }
  // P298：成功写入后主动失效该账本目录的要求读缓存，下一轮注入/下一次读取立即用新值。
  invalidatePromptContext([path.join(folder, REQUIREMENTS_NAME)]);
  return { ok: true, id: savedId, output: flat };
}

/**
 * P186：记录用户明确指示，恢复因关联对象结束自动停用的要求（仅总控，宿主已验身份）。
 * 只调账本目录 记账.py restore-requirement，由脚本校验停用来源、原话/出处并原子落盘。
 */
export function runRestoreRequirement(state, config, fields, by) {
  const ledgerFile = nonEmpty(state?.ledgerFile);
  if (ledgerFile === '') return { ok: false, error: '没有定位到账本，恢复不了要求' };
  const folder = path.dirname(ledgerFile);
  const script = nonEmpty(config?.ledgerScript) || path.join(folder, '记账.py');
  if (!fs.existsSync(script)) return { ok: false, error: `账本目录里没有 记账.py：${script}` };
  const python = nonEmpty(config?.pythonExe) || nonEmpty(config?.python) || nonEmpty(process.env.DSH_PYTHON) || 'python';
  const input = fields !== null && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const quote = typeof input['用户原话'] === 'string' ? input['用户原话'].trim() : '';
  const ref = typeof input['出处'] === 'string' ? input['出处'].trim() : '';
  const reason = typeof input['原因'] === 'string' ? input['原因'].trim() : '';
  if (id === '') return { ok: false, error: '恢复要求必须给要求编号 id' };
  if (quote === '' || ref === '') {
    return { ok: false, error: '恢复自动停用的要求必须同时给 用户原话 与 出处（记录用户明确指示）' };
  }
  const args = [script, 'restore-requirement', '--id', id, '--用户原话', quote, '--出处', ref];
  if (reason !== '') args.push('--原因', reason);
  const who = nonEmpty(by);
  if (who !== '') args.push('--by', who);
  let run = null;
  try {
    run = spawnSync(python, args, {
      cwd: folder,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8',
      timeout: REQUIREMENT_TIMEOUT,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    return { ok: false, error: `起不了 ${python}：${error instanceof Error ? error.message : String(error)}` };
  }
  if (run.error) return { ok: false, error: `恢复要求失败：${run.error.message}` };
  const stdout = nonEmpty(run.stdout);
  const stderr = nonEmpty(run.stderr);
  const flat = [stderr, stdout].filter(text => text !== '').join('\n').split(/\r?\n/u)
    .map(line => line.trim()).filter(line => line !== '').join(' ');
  if (run.status !== 0) {
    return { ok: false, error: `恢复要求失败（退出码 ${String(run.status)}）：${flat || '记账.py 没有输出'}` };
  }
  invalidatePromptContext([path.join(folder, REQUIREMENTS_NAME)]);
  return { ok: true, id, output: flat };
}

/**
 * P161：看板上停用/生效一条要求（宿主侧那一半）。
 *
 * 只做一件事：起一个 python 子进程调账本目录里的 `记账.py set-requirement`，
 * 让 记账.py 自己走状态机、留底、写流水；看板不直接读写 要求.json。
 * 脚本路径默认 `<账本目录>\记账.py`（影子副本里也放一份同名脚本即可验），
 * 可用 config.ledgerScript 覆盖；解释器取 config.python → DSH_PYTHON → `python`。
 * 只接受 生效 ↔ 停用 的切换（状态机允许的边），「已被取代」由 记账.py 拒绝并原样带回原因。
 * @returns {{ok:true,id:string,to:string,output:string}|{ok:false,error:string}}
 */
export function runSetRequirement(state, config, rawId, rawTo, by) {
  const id = nonEmpty(rawId).toUpperCase();
  const to = nonEmpty(rawTo);
  if (!/^R\d+$/u.test(id)) {
    return { ok: false, error: `要求编号要形如 R1（收到 ${nonEmpty(rawId) || '空'}）` };
  }
  if (to !== '生效' && to !== '停用') {
    return { ok: false, error: `看板只能把要求改为 停用 或 生效（收到 ${to || '空'}）` };
  }
  const ledgerFile = nonEmpty(state?.ledgerFile);
  if (ledgerFile === '') return { ok: false, error: '没有定位到账本，改不了要求' };
  const folder = path.dirname(ledgerFile);
  const script = nonEmpty(config?.ledgerScript) || path.join(folder, '记账.py');
  if (!fs.existsSync(script)) {
    return { ok: false, error: `账本目录里没有 记账.py：${script}` };
  }
  const python = nonEmpty(config?.python) || nonEmpty(process.env.DSH_PYTHON) || 'python';
  const args = [script, 'set-requirement', '--id', id, '--状态', to];
  const who = nonEmpty(by);
  if (who !== '') args.push('--by', who);
  let run = null;
  try {
    run = spawnSync(python, args, {
      cwd: folder,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      encoding: 'utf8',
      timeout: REQUIREMENT_TIMEOUT,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch (error) {
    return { ok: false, error: `起不了 ${python}：${error instanceof Error ? error.message : String(error)}` };
  }
  if (run.error) return { ok: false, error: `改要求失败：${run.error.message}` };
  const stdout = nonEmpty(run.stdout);
  const stderr = nonEmpty(run.stderr);
  const flat = [stderr, stdout].filter(text => text !== '').join('\n').split(/\r?\n/u)
    .map(line => line.trim()).filter(line => line !== '').join(' ');
  if (run.status !== 0) {
    return { ok: false, error: `改要求失败（退出码 ${String(run.status)}）：${flat || '记账.py 没有输出'}` };
  }
  invalidatePromptContext([path.join(folder, REQUIREMENTS_NAME)]);
  return { ok: true, id, to, output: flat };
}

/**
 * 诊断日志落在哪：`DSH_HOME` 优先，缺省 `~/.dsh-new`。
 * 每次现取环境变量，不改模块加载时的值（单测要能把 `DSH_HOME` 指到临时目录）。
 */
function dshHomeOf() {
  return dshHome();
}

/**
 * 注册只读路由。
 * @param ctx 宿主上下文（需要 connection 服务）
 * @param config patch 行里的 config，取 registryFile
 */
export function apply(ctx, config) {
  const registryFile = registryFileOf(config?.registryFile);
  // P153：收工事件落点；缺省 `<DSH_HOME>\logs\收工事件.jsonl`，与派活半侧同一个名字。
  const idleEventFile = nonEmpty(config?.idleEventFile);
  const runningEventFile = nonEmpty(config?.runningEventFile);
  const gitSettingsFile = nonEmpty(config?.gitSettingsFile);
  const gitRunner = typeof config?.gitRunner === 'function' ? config.gitRunner : undefined;
  // 普通启动和全景首屏不装载计价代码或内嵌价表。
  let usageApi;
  const loadUsageApi = () => usageApi ??= import('./panorama/usage-request.js')
    .then(module => ({
      service: module.createUsageService(ctx),
      unavailableProjectUsages: module.unavailableProjectUsages,
    }))
    .catch(error => { usageApi = undefined; throw error; });

  const resolve = async (request, options = {}) => {
    const cache = options.cache !== null && typeof options.cache === 'object' ? options.cache : null;
    const url = new URL(request.url);
    const params = url.searchParams;
    const format = nonEmpty(params.get('format')).toLowerCase();
    const view = nonEmpty(params.get('view')).toLowerCase();
    const op = nonEmpty(params.get('op')).toLowerCase();
    const sessionId = nonEmpty(params.get('sessionId'));
    const explicitCwd = nonEmpty(params.get('cwd'));
    const ledgerOverride = nonEmpty(params.get('ledger'));

    const read = cachedReadJson(cache, registryFile);
    if (!read.done) {
      return { format, view, op, error: '读不到工程登记表', detail: read.reason };
    }
    const registry = read.value;
    if (registry === null || typeof registry !== 'object' || Array.isArray(registry)) {
      return { format, view, op, error: '读不到工程登记表', detail: `${registryFile} 不是对象：应形如 {"项目":[{"名","根","账本"}]}` };
    }
    const entries = projectEntries(registry);

    // 诊断口：只认登记表里出现过的账本路径。
    if (ledgerOverride !== '') {
      const target = normalizeCwd(ledgerOverride);
      const found = entries.find(item => target !== '' && normalizeCwd(nonEmpty(item['账本'])) === target);
      if (found === undefined) {
        return {
          format,
          view,
          op,
          error: '账本不在登记表内',
          detail: `${ledgerOverride} 不在 ${registryFile} 的「项目[].账本」里；看板只读登记表里列出的账本路径。`,
        };
      }
      const label = nonEmpty(found['名']) || nonEmpty(found['根']) || '（未命名）';
      return {
        format,
        view,
        op,
        state: {
          ok: true,
          project: { 名: label, 根: nonEmpty(found['根']), 账本: nonEmpty(found['账本']) },
          ledgerFile: nonEmpty(found['账本']),
          how: `请求参数 ledger（登记表内「${label}」）`,
          cwd: explicitCwd,
          sessionId,
        },
        allHref: queryOf(params, { view: 'all' }),
        currentHref: queryOf(params, { view: null }),
      };
    }

    // 已绑定的总控/员工可用账本定位，不必等待重放会话日志。
    let cwd = explicitCwd;
    if (cwd === '' && view === 'panorama' && options.readOnly === true && op !== 'review' && sessionId !== '') {
      try { cwd = nonEmpty(ctx.get('sessions')?.get?.(sessionId)?.header?.cwd); } catch { /* cold session */ }
      if (cwd === '') {
        const matches = entries.filter(item => nonEmpty(item['根']) !== '' && nonEmpty(item['账本']) !== ''
          && switchGate(cachedReadJson(cache, item['账本']), sessionId).on);
        if (matches.length === 1) cwd = nonEmpty(matches[0]['根']);
      }
    }
    if (cwd === '') cwd = await sessionCwd(ctx, sessionId);
    // P227：GET 只读视图用宽松读门；POST 写路径与 op=review 仍走旧 judgeState/switchGate。
    const cachedProjectRead = file => cachedReadJson(cache, file);
    const state = options.readOnly === true && op !== 'review'
      ? judgeReadState({ registry, cwd, sessionId, read: cachedProjectRead })
      : judgeState({ registry, cwd, sessionId });
    const allHref = queryOf(params, { view: 'all' });
    const currentHref = queryOf(params, { view: null });

    if (view === 'all') {
      return {
        format, view, op,
        blocks: collectProjects(entries, { idleEventFile, runningEventFile, cache, registryFile, allowStateRefresh: false }),
        state, allHref, currentHref,
      };
    }
    return { format, view, op, state, allHref, currentHref };
  };

  const dispose = ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
    requestBody: 'buffered',
    fetch: async request => {
      const method = String(request.method ?? 'GET').toUpperCase();
      // P300：请求内共享读取与 state 快照缓存（只活这一次请求，绝不跨请求复用授权或账本）。
      const cache = createRequestCache();
      // P161：看板上停用/生效要求。唯一的写入口：只调账本目录里的 记账.py set-requirement，
      // P227：写 op 仍用旧 resolve/judgeState，并在下面逐个重验本项目总控身份；其余 POST 仍 405。
      // P183：新增 op=requirement-save（正式全景页保存长期要求）：只允许本项目总控会话，
      // 只调同目录 记账.py save-requirement，成功后同一次请求回读磁盘返回完整 bundle。
      if (method === 'POST') {
        const url = new URL(request.url);
        const params = url.searchParams;
        const postOp = nonEmpty(params.get('op')).toLowerCase();
        if (postOp !== 'requirement-set' && postOp !== 'requirement-save' && postOp !== 'requirement-restore') {
          return new Response('method not allowed', {
            status: 405,
            headers: { allow: 'GET', 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        if (nonEmpty(params.get('ledger')) !== '') {
          return jsonResponse(400, {
            ok: false,
            error: '写操作不接受 ledger 诊断参数；请用 sessionId 或 cwd 打开看板再操作',
          });
        }
        const target = await resolve(request, { cache });
        if (target.error !== undefined) {
          return jsonResponse(200, { ok: false, error: target.error, detail: target.detail });
        }
        const state = target.state;
        if (state === undefined || state === null || state.ok !== true) {
          return jsonResponse(403, {
            ok: false,
            error: (state !== null && state !== undefined && nonEmpty(state.reason) !== '')
              ? state.reason
              : '没有定位到账本，改不了要求',
            detail: nonEmpty(state?.detail),
          });
        }
        const who = nonEmpty(params.get('sessionId')) || nonEmpty(state.sessionId);
        if (postOp === 'requirement-save' || postOp === 'requirement-restore') {
          const auth = authorizePanoramaSave(state);
          if (auth.ok !== true) {
            return jsonResponse(403, { ok: false, error: auth.error, detail: nonEmpty(auth.detail) });
          }
          let fields = null;
          try {
            fields = await parseRequirementSaveBody(request);
          } catch (error) {
            return jsonResponse(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          const saved = postOp === 'requirement-restore'
            ? runRestoreRequirement(state, config, fields, state.sessionId)
            : runSaveRequirement(state, config, fields, state.sessionId);
          // 业务校验/脚本拒绝：回 200 + {ok:false,error}，页面按 ok 判定、就地显示原因；
          // 不返回 4xx，避免浏览器把可预期的校验失败记成网络控制台错误（授权拒绝仍 403）。
          if (saved.ok !== true) return jsonResponse(200, { ok: false, error: saved.error });
          // 同一次请求回读磁盘：不拿内存拼假，返回重新 buildModel 后的完整真实 bundle。
          // P298：先失效要求缓存并同请求重读一次；仍失败则返回已得 id 与阶段 written_readback_failed
          //（不返回假成功，页面提示「可能已写入，先重载核对，勿重复新增」）。
          invalidatePromptContext([path.join(path.dirname(state.ledgerFile), REQUIREMENTS_NAME)]);
          // 写后回读必须拿磁盘新状态：清掉本次请求已缓存的读取/state，再用内存 --json 快照核验新鲜。
          if (cache.states instanceof Map) cache.states.clear();
          if (cache.json instanceof Map) cache.json.clear();
          if (cache.goalTrees instanceof Map) cache.goalTrees.clear();
          let fresh = buildModel(state.ledgerFile, {
            idleEventFile, runningEventFile, cache, registryFile, projectRoot: nonEmpty(state.project?.根), allowStateRefresh: true,
          });
          if (fresh.ok !== true) {
            invalidatePromptContext([path.join(path.dirname(state.ledgerFile), REQUIREMENTS_NAME)]);
            if (cache.states instanceof Map) cache.states.clear();
            if (cache.json instanceof Map) cache.json.clear();
            if (cache.goalTrees instanceof Map) cache.goalTrees.clear();
            fresh = buildModel(state.ledgerFile, {
              idleEventFile, runningEventFile, cache, registryFile, projectRoot: nonEmpty(state.project?.根), allowStateRefresh: true,
            });
          }
          if (fresh.ok !== true) {
            return jsonResponse(500, {
              ok: false,
              error: `已写入账本，但回读失败：${fresh.reason}`,
              id: saved.id,
              stage: 'written_readback_failed',
              written: true,
            });
          }
          const bundle = buildPanoramaSnapshot({
            state, model: fresh, registryFile, idleEventFile, runningEventFile, now: new Date(), cache,
          });
          return jsonResponse(200, { ok: true, id: saved.id, output: saved.output, ...bundle });
        }
        // P227：旧 requirement-set 写口同样只认本项目总控；看板/全景只读放宽不授予开关权限。
        const setAuth = authorizePanoramaSave(state);
        if (setAuth.ok !== true) {
          return jsonResponse(403, { ok: false, error: setAuth.error, detail: nonEmpty(setAuth.detail) });
        }
        const result = runSetRequirement(state, config, params.get('id') ?? '', params.get('to') ?? '', who);
        return jsonResponse(result.ok === true ? 200 : 400, result);
      }
      if (method !== 'GET') {
        return new Response('method not allowed', {
          status: 405,
          headers: { allow: 'GET, POST', 'content-type': 'text/plain; charset=utf-8' },
        });
      }
      const requestedUrl = new URL(request.url);
      if (nonEmpty(requestedUrl.searchParams.get('op')).toLowerCase() === 'evidence-document') {
        return handleEvidenceDocument(requestedUrl.searchParams, config, registryFile, ctx);
      }
      if (nonEmpty(requestedUrl.searchParams.get('op')).toLowerCase() === 'usage') {
        return handleUsageRequest(requestedUrl.searchParams, registryFile, ctx, loadUsageApi, cache);
      }
      const target = await resolve(request, { readOnly: true, cache });
      if (target.error !== undefined) {
        if (target.format === 'json') return jsonResponse(200, { ok: false, reason: target.error, detail: target.detail });
        return htmlResponse(errorPage(target.error, target.detail));
      }

      // P137：看板标题行那颗「生成复盘」按钮走这里。本机单用户，允许用 GET 触发一次
      // 服务端脚本；服务端只回一行 JSON，页面负责显示路径或原因。
      if (target.op === 'review') {
        const reviewState = target.state;
        if (reviewState === undefined || reviewState === null || reviewState.ok !== true) {
          return jsonResponse(200, {
            ok: false,
            error: (reviewState !== null && reviewState !== undefined && nonEmpty(reviewState.reason) !== '')
              ? reviewState.reason
              : '没有定位到账本，生成不了复盘',
          });
        }
        return jsonResponse(200, runReview(reviewState, config));
      }

      if (target.view === 'all') {
        if (target.format === 'json') {
          return jsonResponse(200, {
            ok: true,
            projects: target.blocks.map(block => (nonEmpty(block['读不到']) !== ''
              ? { 名: block['名'], 账本: block['账本'], 读不到: block['读不到'] }
              : {
                名: block['名'],
                账本: block['账本'],
                环节数: block['环节数'],
                未清挂账: block['未清挂账'],
                读不到件: block['读不到件'],
                当前阶段: block['当前阶段'],
              })),
            how: '按 登记表顺序',
          });
        }
        return htmlResponse(overviewHtml(target.blocks, target.state, target.currentHref));
      }

      const state = target.state;
      if (state.ok !== true) {
        if (target.format === 'json') {
          return jsonResponse(200, {
            ok: false,
            reason: state.reason,
            detail: state.detail,
            cwd: nonEmpty(state.cwd),
            sessionId: nonEmpty(state.sessionId),
          });
        }
        return htmlResponse(statePage(state, target.allHref));
      }

      const model = buildModel(state.ledgerFile, {
        idleEventFile,
        runningEventFile,
        cache,
        registryFile,
        allowStateRefresh: false,
        projectRoot: nonEmpty(state.project?.根),
        collectGit: target.view !== 'panorama' && target.op !== 'hud',
        gitSettingsFile,
        gitRunner,
      });
      if (model.ok !== true) {
        if (target.format === 'json') return jsonResponse(200, { ok: false, reason: STATE.noLedger, detail: model.reason });
        return htmlResponse(statePage({ ...state, ok: false, reason: STATE.noLedger, detail: model.reason }, target.allHref));
      }
      if (target.view === 'panorama') {
        const bundle = buildPanoramaSnapshot({
          state, model, registryFile, idleEventFile, runningEventFile, now: new Date(), cache,
        });
        if (target.format === 'json') return jsonResponse(200, bundle);
        return htmlResponse(renderPanoramaHtml(bundle));
      }
      if (target.format === 'json') {
        return jsonResponse(200, summaryOf(model, state.how, state.project));
      }
      return htmlResponse(boardHtml(model, target.allHref, state.project?.名, reviewHrefOf(request, state.ledgerFile), nonEmpty(state.sessionId)));
    },
  });
  ctx.effect(() => dispose, 'dsh-board: /api/p2-board route');
}
