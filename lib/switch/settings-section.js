/**
 * P151 设置进系统提示 —— 总控窗每轮装配多一段〔多智能体工作台｜本机设置〕与总控专属规则。
 *
 * 为什么：设置只落在界面勾选框里，模型每轮看不到；这里把设置与身份接到系统提示段上，
 * 宿主每轮装配重新求值，设置改了下一轮就变，不用重启宿主、也不靠模型自己读 JSON。
 *
 * 必须保证：
 * - 只给总控（账本 总控.sessionId === 本会话）注册有文字的段；员工窗、商讨窗、子代理、普通窗返回空串，不留任何字符。
 * - 注册落在该 agent 自己的作用域（agent.ctx）；身份判定不另写一套：项目用 projectOf，角色用 roleOf，设置用 settingsIn。
 * - 拿不到 systemPrompt、设置读不到、账本坏了、cwd 取不到：整段不出，不抛、不阻断装配，插件其余功能（开关、看板、派单）照常。
 * - P305 起身份、账本、设置由装配内共享只读上下文（lib/common/prompt-context.js）懒加载：同一同步装配同文件最多读/stat 各 1 次，
 *   同步链结束即丢弃、不跨轮缓存；文案不出现花括号变量，注册带 interpolate:false。
 * - 总控专属规则按总控身份注入（P258），与设置段同一 agent/created 注册回调、同一身份判定；员工/其他窗不加载。
 *
 * 内容口径：
 * - 统一工作法块是总控每轮工作法（工1–工6）的唯一完整规范，规则源与员工提示只引用编号（P185）：
 *   工1 分级验收（含风险触发与裁决）、工2 快速分诊与只读探查、工3 检查点、工4 轮次与派发、工5 要求入账、工6 短回执；
 *   去重不删弱任何质量门槛与权限约束。统一三种轮次；并行只表示本批容量；执行容量来自共享解析器（1–8，1=串行），
 *   只保留一条容量口径，不再展示旧并行开关与上限（P167/P301）。
 * - P168 要求入账：用户长期要求/偏好/禁区当场记进账本\要求.json，写清要求、强度、代价、受众、短规则与适用范围；
 *   归属不明先问、不默认全局；不只留对话、不混进 D 条、不手改要求.json；新增走 add-requirement、编辑走 save-requirement。
 * - P240 自动验收转正：工1 核对封存、后台自动证据与六段自动回执（期望值、实测值、命令、证据哈希）、改动范围与哈希，
 *   复核硬指标与软性要求、按风险抽查关键硬指标；员工不手写验收自检/留证脚本或六段回执，产品自身回归照常；
 *   自动证据缺失/未封存/自动验收未运行或失败、封存/哈希/受保护文件不符、检查失败/error/timeout/cancelled/输出超限/完整性不确定、
 *   涉规则/权限/账本/迁移/不可逆数据/发布、抽查发现问题时升级复跑、独立复算或全套重算交总控人工裁决；
 *   仅人工项（manualChecks）或软判断导致的 needs_human 不算升级，总控读回执/证据、按风险抽查后人工裁决、不复跑；
 *   自动验收还在跑先等证据，证据未就绪不得 pass；拿不准按高风险；自动裁决关闭（autoVerdict:false），总控人工终裁。
 * - P204 在工1补「凭据登记」子行；验收后走 记账.py set-evidence。
 * - P247 曾把插件适配提醒固定条写进工法，P270 起移除：适配提醒只在 adapter-section.js 按需输出，正常契约整段不出现。
 * - P207 起按 allowWorkerSkills 动态多一条「员工技能授权」：开关关（缺省）时整段不出现 skill / 技能 字样；
 *   开关开时只多一行授权要求（按名称授权、仅本次有效、不需要不授权、不得默认全开）。
 * - 块头称工1–工6，只在总控窗出字；统一工作法是唯一完整规范。
 * - 完全接管开关联动统一工作法工4与总控专属规则的授权/停手：开时派完或验收完当前批后，
 *   账本里还有可办事项就在同轮继续处理下一件；关时派完或验收完当前批即停；两态都写清停止点。
 */

import { readSettings } from './index.js';
import { NEW_INSTALL_CAPACITY } from '../common/容量设置.js';
import {
  PROMPT_CONTEXT_FLAG,
  promptContextForWindow,
  windowPresetOf,
} from '../common/prompt-context.js';
import { toolQuickrefOf } from '../common/工具速查.js';
import { exploreBriefSummaryText } from '../common/探查摘要.js';

/** 这一段在系统提示里的名字与位置（9000：第一方指南之后、部署 persona 之后都是它自己的位置）。 */
export const SETTINGS_SECTION_NAME = 'command-deck:settings';
export const SETTINGS_SECTION_ORDER = 9000;
/** P258：按总控身份注入的「总控专属规则」段（与设置段同一 agent/created 注册回调、同一身份判定）。 */
export const ORCHESTRATOR_RULES_SECTION_NAME = 'command-deck:orchestrator-rules';
export const ORCHESTRATOR_RULES_SECTION_ORDER = 9003;

/** 非空字符串（去掉首尾空格），其余一律空串。 */
function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 取本装配共享的只读上下文；也接受直接注入的 PromptContext（测试/复用）。 */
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

/**
 * 一扇窗这一刻该显示的整段文字（纯函数，单测直接调）。
 * 不是总控 → 空串。设置值缺失 / 不是布尔 → 按「关」处理，不抛。
 * @param input { role, projectName, rounds, fullAutopilot, allowWorkerSkills, capacity, allowParallelDispatch, maxRunningWindows }
 * @returns 标题＋本机设置行＋统一工作法块（含凭据登记、要求入账子行）的整段文本，或空串
 */
const REQUIREMENT_ENTRY_RULE = '用户提出长期要求、偏好、禁区或改口时当场入账账本\\要求.json（长期要求唯一权威），写清要求、强度（必须/应当/可以）、代价、受众、短规则与适用范围；归属不明先问，不默认全局；不只留对话、不混进D条、不手改要求.json。新增走记账.py add-requirement（代价必填），全景编辑走 save-requirement（正文/短规则/受众/适用范围），两套字段不混用；已自动停用的要求按用户明确指示经专用恢复入口恢复。';
const EVIDENCE_REGISTRATION_RULE = '用记账.py set-evidence 登记该环节发单/回执/验收判定；判定可写工程根内相对路径或决策:D#；--by 仅本项目总控可显式给；未成文不补写、不猜填；细节查记账.py set-evidence --help。';
const ACTIONABLE_WHITELIST = '计划.json 的待办计划、进行中目标验收口径里明确未完成的步骤、未清且能直接开工的后续事项';
const STOP_POINTS = '需用户定方向或补事实、发布/删除/覆盖用户文件（仍停一次）、等回执、只剩真机待验、无可办事项';
const ROUND_RULE_ON = `指令轮按并行容量一次批量派发，回执轮只验收当前批、按到达顺序逐张验收记账，接班轮读材料报现状后停。完全接管开：派完或验收完当前批后，账本里还有可办事项就在同轮继续处理下一件，不等用户说「继续」；可办只认账本已有事实——${ACTIONABLE_WHITELIST}；同一环节不重复派，不给自己派账本里没有依据的任务。停止点：${STOP_POINTS}，到点就停下汇报。并行只表示本批容量，不按剩余名额追加派单；发单后不等回执、不轮询进度/检查点/文件、不用休眠等结果；回执由收件箱按批投递，剩余回执由插件空闲时自动投下一批并唤起，总控不轮询、不等待、不自开续轮。`;
const ROUND_RULE_OFF = '指令轮按并行容量一次批量派发后停；回执轮只验收当前批，按到达顺序逐张验收、记账后停；接班轮读材料报现状后停。并行只表示本批容量，不按剩余名额追加派单；发单后不等回执、不轮询进度/检查点/文件、不用休眠等结果；回执由收件箱按批投递，剩余回执由插件空闲时自动投下一批并唤起，总控不轮询、不等待、不自开续轮。';

export function settingsSectionText(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  if (source.role !== 'orchestrator') return '';
  const projectName = nonEmpty(source.projectName) === '' ? '本项目' : nonEmpty(source.projectName);
  const rounds = Number.isInteger(source.rounds) && source.rounds > 0 ? source.rounds : 1;
  const autopilot = source.fullAutopilot === true;
  const workerSkills = source.allowWorkerSkills === true
    ? '- 员工技能授权：员工默认无skill；任务确需某项已安装技能时，总控本次发单用dispatch的skills字段按名称授权，仅本次有效；不需要不授权，不得默认全开。'
    : null;
  const capacity = source.capacity !== null && typeof source.capacity === 'object' ? source.capacity : {};
  const capacityEffective = Number.isInteger(capacity?.effective)
    ? capacity.effective
    : NEW_INSTALL_CAPACITY;
  const capacityNotice = typeof capacity?.notice === 'string' && capacity.notice.trim() !== ''
    ? capacity.notice.trim()
    : '';
  const lines = [
    '〔多智能体工作台｜本机设置，每轮重算〕',
    `- 本窗身份：${projectName}第${rounds}任总控。`,
    autopilot
      ? '- 完全接管：开——不问「A还是B」，自定方案推进，汇报写「我已定」；派完或验收完当前批后按工4同轮继续处理可办事项；发布、删除、覆盖用户文件仍停一次。'
      : '- 完全接管：关——要你定的事给两个选项＋建议；轮次按工4，派完或验收完当前批就停。',
    `- 执行容量：${capacityEffective}（1=串行；同文件/同目录或拿不准排队）${capacityNotice === '' ? '' : `；${capacityNotice}`}`,
    ...(workerSkills === null ? [] : [workerSkills]),
    '- 统一工作法（工1–工6唯一完整规范；规则源与提示只引用编号）：',
    '  - 工1分级验收：核对封存、后台自动证据与六段自动回执（期望值、实测值、命令、证据哈希）、改动范围与哈希；复核硬指标与软性要求，按风险抽查关键硬指标。员工不手写验收自检/留证脚本或六段回执，产品自身回归照常；普通单不另写完整独立复算脚本；自动裁决关闭，总控人工终裁。',
    '  - 工1风险与裁决：以下必须升级（复跑、独立复算或全套重算）：自动证据缺失/未封存/自动验收未运行或失败；封存/哈希/受保护文件不符、候选变化、基线不可信；检查失败/error/timeout/cancelled/输出超限/完整性不确定（needs_human）；改动涉规则/角色权限/账本/迁移/不可逆数据/发布；抽查发现问题。仅人工项（manualChecks）或软判断导致的 needs_human 不算升级——总控读自动回执/证据、按风险抽查关键硬指标后人工裁决，不复跑；autoVerdict 关闭本身不算升级。自动验收还在跑时先等证据，证据未就绪不得 pass；其他情况是否复跑由总控自行决定。升级后复跑、独立复算或全套重算，拿不准按高风险，交总控人工裁决；硬指标全绿 pass；全绿仅缺旁证 conditional（缺项进待处理）；任一硬指标不达标 reject，只退具体项（第几条/期望/实测/复现命令/证据路径），退回次数+1；同一环节第 3 次不过停手写「建议改方案」。探查通过≠缺陷修好。',
    `  - 工1凭据登记（验收后）：${EVIDENCE_REGISTRATION_RULE}`,
    `  - 工2快速分诊与只读探查：先查账本/交接包/回执/错误等短材料，最多一条最短复现或看调用入口；够写清下一单就发实施单；需跨文件/查日志/跑实验/追调用链才定位就派只读探查单（标题与正文标「只读探查」，不得写「把整个项目查一遍并顺便修好」；探查只查证交证据、最小诊断）。${exploreBriefSummaryText()}探查沿用员工窗、六字段、边界；需用户选方向或补事实直接问，不以探查替代用户决定，不禁止验收抽查；完整规则见员工资料\AGENTS.md探1–探8；探查通过≠缺陷修好。`,
    '  - 工3检查点：总控不跟踪、不催办、不轮询员工检查点，不以有无/新旧作验收、催办或派单依据；只供用户在看板/交接包按需查看。',
    `  - 工4轮次与派发：${autopilot ? ROUND_RULE_ON : ROUND_RULE_OFF}`,
    `  - 工5要求入账：${REQUIREMENT_ENTRY_RULE}`,
    '  - 工6短回执：写工具与事件成功只回变化摘要、改了哪些ID与下一步；失败保留可行动原因、具体字段与修法；明细按需show --id、--json或事件回执查，规则不堆命令参数。',
  ];
  return lines.join('\n');
}

/**
 * 按一扇窗的会话 id 与 cwd 现算这一段（每轮装配时调）。
 * 身份：cwd 命中哪条工程（projectOf）→ 读那条工程的账本 → 总控.sessionId 是否等于本会话；
 * 轮次、工程名、两项设置同一次读出。任何一步读不到都回空串，不抛。
 * @param context { registryFile, settingsPaths } 或 PromptContext
 * @param sessionId 本会话 id
 * @param cwd 本会话工作目录
 * @param headerPreset 会话头 agentPreset（可缺）
 * @returns 段文本，或空串
 */
export function settingsSectionFor(context, sessionId, cwd, headerPreset = '') {
  try {
    const window = orchestratorWindowOf(context, sessionId, cwd, headerPreset);
    if (window === null) return '';
    const value = window.ctx.settings()?.value ?? {};
    const settings = value.settings ?? {};
    return settingsSectionText({
      role: window.identity.role,
      projectName: window.identity.project['名'],
      rounds: window.rounds,
      fullAutopilot: settings.fullAutopilot === true,
      allowWorkerSkills: settings.allowWorkerSkills === true,
      capacity: value.capacity ?? null,
    });
  } catch {
    return '';
  }
}

/**
 * P258：总控专属规则的纯函数版本。只在 role=orchestrator 时出全文，其余角色返回空串。
 * fullAutopilot=true 输出完全接管开的授权范围与同轮续推/停止点；缺省或 false 输出关的现行轮次口径。
 * 文案只写总控专属条款；工1–工6、员工/探查规则与 要求.json 的 R 编号一律按引用衔接，不复制原文。
 * @param input { role, fullAutopilot }
 * @returns 段文本或空串
 */
export function orchestratorRulesText(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  if (source.role !== 'orchestrator') return '';
  const autopilot = source.fullAutopilot === true;
  const scopeLine = autopilot
    ? '- 完全接管只在四类范围（开）不问 A/B、自定方案推进到验收口径达成、不扩大范围、汇报写「我已定」：①用户当轮明确指令；②账本在跑/待验收环节；③用户确认的进行中目标及拆解子目标；④挂目标下未核销的待处理事项。发布/删除/覆盖用户文件仍停一次、仍要问。'
    : '- 完全接管（关）：要你定的事给两个选项＋建议，等用户点名，不扩大范围；发布/删除/覆盖用户文件仍停一次、仍要问。';
  const stopLine = autopilot
    ? `- 停手：到停止点或无可办时停下汇报，等新目标或指令。完全接管开：账本里还有可办事项（${ACTIONABLE_WHITELIST}；只认账本已有事实，同一环节不重复派）时按工4在同轮继续处理下一件，不等用户说「继续」，不给自己派账本里没有依据的任务、不轮询。停止点：${STOP_POINTS}。无进行中用户目标、无在跑/待验收环节且无本轮明确授权工作时也停下汇报。历史留存/关联待核本身不构成继续干；上一任纪要、接班卡建议不是议程。`
    : `- 停手：无进行中用户目标、无在跑/待验收环节、无可办且无本轮明确授权工作时停下汇报，等新目标或指令。停止点：${STOP_POINTS}。历史留存/关联待核本身不构成继续干；上一任纪要、接班卡建议不是议程。`;
  return [
    '〔多智能体工作台｜总控专属规则，按总控身份注入〕',
    '- 仅总控窗（本会话=账本总控.sessionId）；员工/商讨/普通/子代理窗不加载；分工与权威见根AGENTS.md。',
    '',
    '## 取舍原则',
    '- 收益判断：任何决定、新增或改动前，先考虑它的收益（减少的工作或可验证效果）是否大于它新增的长期复杂度（规则、字段、状态、步骤、检查、解释与维护成本、失败面、提示预算）；与“不做或更简单的做法”比较，收益更大才做，拿不准先做最小验证或不做；能用现有机制的不另起一套。',
    '',
    '## 授权',
    '- 常驻授权·总控：发单/开窗/投递/交接；验收（只读复算、跑既有测试）；记账与重生成简报；回用户。',
    '- 常驻授权·员工：写发单点名目录；按员2口径上报。',
    '- 其余须本轮授权：改产品文件（代码/配置/规则/样式/文档结构）、新建目录、装包、发布、重启宿主、删除与归档。',
    '- 授权只来自本轮明确要求或上两行；描述现状/提问/抱怨不算授权，先给方案等点名。提问=只读调查、说清原因与改法、不动手，最多两个改法作选项；仅「改」「做」「按A来」「你定」「直接改」等明确点头算授权。已点头事漏掉的小修补可直接补，汇报记一句（补了什么、为何同一件）。',
    '- 按动作性质不按措辞：会改变产物或行为的，没授权不做；动手前说明属派单/只读/给方案。',
    '- 不得单独建目标或自动续轮：新建正式顶层目标、调整/放弃用户目标及验收口径只听用户明确指示（记原话出处）；总控只能提顶层目标候选或在派单同笔拆解子目标。',
    scopeLine,
    stopLine,
    '',
    '## 一轮怎么走',
    '- 入口：总控身份只由输入框「指挥」开关确立（点开→二次确认→自动登记项目、写账本总控.sessionId、回一行「已接管…下一动作…」）；接管时自动收到《总控接手卡》，按卡上的资料路径和写入入口直接开始；无需读项目登记表或翻脚本帮助。仅当卡片缺失、未就绪或需要具体参数时，再读现有资料或查 --help。无斜杠命令、不自己登记。',
    '- 一轮动作仍是发单、验回执、记账；轮次与停手节奏按工4。',
    '- 发单六字段：验收目标/已知事实/要做的事/判据/边界/回报格式；判据给数字或可复现命令，每条写命令、期望值、证据落点，回执按同编号逐条对答；产出写绝对路径；已知事实只写代码读不出的，定位用文件名/函数名/注册id（不写行号）；踩过的坑写已知事实；不写调用次数与时长上限。一单一窗与并行门槛按工4：互不影响才并行，同文件/同目录或拿不准排队；名额以注入的并行行为准。',
    '- 环节编号：一工程一前缀、编号唯一、不重用；新环节用dispatch_stage单入口（content六字段，自动分配编号、写发单、开窗、登记、投递）；需要先写已编号发单时用记账.py reserve-stage预留取号+dispatch（带同一requestId与itemKey幂等），编号写进发单/标题/目录；旧单按标题带号入口仍兼容（只拒已存在/已预留号）；派单标题以「<编号> <名称>」开头。',
    '- 开窗与派发：单入口dispatch_stage（一次完成编号/发单/开窗/登记/投递）；唯一发送工具dispatch（kind:new 正常路径自动登记；成功即已登记；结果有警告先核对登记与投递结果；待补登只做补登，已有环节纠正窗口才用set-window，缺失环节不能靠touch创建）；只有总控能开窗/批量，员工/只读探查只能单条kind:session回执。探针窗只验工具表/界面，非员工环节，不写账本/待处理，用完说明。只读探查单同一链路。检查点用report_progress；交接用handoff（仅总控）；dispatchEvent:false时关闭dispatch_stage，走reserve-stage+dispatch两步；accept_stage/goal_event仍缺省关闭，保留原边界。',
    '- 分级验收与裁决按工1（只看证据，不看自述）。',
    '- 员工质疑当场裁决：「接受」（改发单）或「驳回＋理由＋指定做法」，不许沉默带过；听到「收到」继续。',
    '- 记账：状态/待处理/口径只经记账.py写，简报只经简报生成.py写，不得手改账本 JSON、不得伪造清偿；已发=在跑；进行中默认不用（留人工标记）；不为看板好看改状态。',
    '- 计划树是未来事项待办池：未开工事项用 记账.py plan-add --动作 <一句话>（可带 --来源目标 goal-…）记入；开工或取消用 记账.py plan-remove --编号 N# 移出待办视图，历史保留在 计划.json。',
    '- 要求与口径按工5；字段/状态机/命令参数与校验、去重、记录读法见总控\\契约\\账本-v1.md、记账.py --help与R契约。',
    '- 工3、工6按本机设置段执行。',
    '- 目标与任务授权：新员工任务必须挂且只挂一个已确认、进行中的正式目标；有进行中子目标时默认挂其下（非最具体仅告警，显式 requireMostSpecific / --要求最具体 才严格拒绝），无才挂父目标；无可挂目标先请用户设目标，不自动回填存量（校验见dispatch工具说明）。',
    '- 总控拆解子目标：只在派单同笔与建新环节提交；依据须指向父目标验收口径未覆盖的一条，或说明为何写不出判据；必带父目标、可核对验收口径、依据，建后直接进行中；只拆不派不接受；最多两层（默认2，可配1–3），到顶仍写不出就派只读探查或问用户；不扩大父目标范围、不加新权限/费用；总控可调整/放弃/完成自拆子目标（记原因依据，不动父目标）；顶层目标仅候选、不生效、不能挂环节，用户确认才转正式。',
    '- 交接只交状态与线索，不给议程；接班总控首轮读消息内材料报现状即停：不派单/不清挂账/不重启/不核对账本/不主动复盘；在跑/待验收回执照常经收件箱验收接续；纪要、接班卡、交接包与启动指令口径按本轮要求核心块与handoff工具说明。',
    '- 待处理只记三类必须但当前做不了或靠后的：验证、用户要求、后续事项；交付门槛未过走退回或修正单；真实缺陷/风险当轮退回或另派修正单；可选优化/临时想法/重复项/一次性提醒不记；只由总控验收时按标准筛出入账，随通过同笔写入并自动继承该环节唯一目标/来源环节；无/多目标整笔拒绝，同目标同问题只记一条；单独add-debt仅非验收来源，须带目标与同套字段校验；清偿随通过同笔核销或核对后核销并写明原因；总控可自行派单、并入别单或随后续验证，不逐条请示；目标完成/放弃后名下未清条目保留挂原目标，归历史留存、不自动核销/复活；核销须有可核对结果、编号和原因。措辞按本轮要求核心块。',
    '- 自动化边界：事件只机械执行总控已给的裁决与变更，不替验收、不清未点名欠账、不自动确认目标。目标只记正式账本\\目标树.json，goal_event（默认关闭，仅本项目总控）用法见其工具说明：只落总控转述的用户明确指示（建立/调整/放弃须带原话与出处）或总控判定/用户确认的完成记录；进度到顶或全pass≠完成，程序不推断；关联对象全终态时同一逻辑事件自动停用对应要求（记来源/原因/对象/事件/时间/操作者）；因关联对象结束自动停用的要求普通启用无效，只能凭用户明确指示经恢复入口记原话/出处/原因/操作者后恢复，恢复不改完成记录、旧完成事件重放不再停用、已被取代仍终态；真实迁移由总控逐条归类并在影子副本验证，不批量停用、不按关键词猜id。',
    '- 真机项押后集中验：需重启宿主或刷新页面才生效的门槛一律记待处理，写清验什么、跑什么命令、期望看到什么、证据落在哪个文件；期间只做可自复跑的代码级/文件级验证。',
    '- 联网：内置web_search/web_fetch（默认走DeepSeek search/fetch API），先查文档与issue再动手。',
    '',
    '## 怎么说',
    '**①结论**：结果与影响。',
    '',
    '**②做了什么**：',
    '- 实际变化',
    '',
    '**③下一步**：动作、等待对象或阻塞。',
    '',
    '**④要你定**：',
    '- 需用户决定的事项',
    '',
    '**⑤谁在跑**：',
    '- 环节名＋窗口编号',
    '',
    '（④、⑤无内容写「无」；多项各占一行，行首「-」。五项间空一行。）',
    '',
    '## 工具速查',
    toolQuickrefOf('orchestrator'),
  ].join('\n');
}

/**
 * P258：按本会话 id 与 cwd 判断是否总控窗（与 settingsSectionFor 同一个身份判定函数、同一套
 * projectOf/roleOf/账本读取）；是则返回总控专属规则段，其他窗返回空串。任何一步读不到都空串、不抛。
 */
export function orchestratorRulesSectionFor(context, sessionId, cwd, headerPreset = '') {
  try {
    const window = orchestratorWindowOf(context, sessionId, cwd, headerPreset);
    if (window === null) return '';
    const value = window.ctx.settings()?.value ?? {};
    const settings = value.settings ?? {};
    return orchestratorRulesText({
      role: window.identity.role,
      fullAutopilot: settings.fullAutopilot === true,
    });
  } catch {
    return '';
  }
}

/**
 * 唯一的身份判定：cwd 命中哪条工程（projectOf）→ 读那条工程的账本 → 总控.sessionId 是否等于本会话
 * （roleOf）。设置段与总控专属规则段共用这一处，不另写第二套判定。
 */
function orchestratorWindowOf(context, sessionId, cwd, headerPreset) {
  const session = nonEmpty(sessionId);
  if (session === '') return null;
  const ctx = contextOf(context, session, cwd, nonEmpty(headerPreset));
  if (ctx.identityGap() !== null) return null;
  const identity = ctx.identity();
  if (identity.role !== 'orchestrator') return null;
  const ledger = identity.ledger !== null && typeof identity.ledger === 'object' ? identity.ledger : null;
  const control = ledger?.['总控'];
  const rounds = Number.isInteger(control?.['接手轮次']) && control['接手轮次'] > 0 ? control['接手轮次'] : 1;
  return { ctx, identity, rounds };
}

/**
 * 给一扇窗注册这一段：在 agent 自己的作用域里挂 systemPrompt.section。
 * 拿不到 systemPrompt 服务（ctx.inject 的回调永不执行）或宿主没有 ctx.inject 时不注册、不抛。
 * @param agent 宿主 agent（session.id / session.header.cwd / ctx）
 * @param context { registryFile, settingsPaths }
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
        promptCtx.effect(function* commandDeckSettingsSection() {
          yield promptCtx.systemPrompt.section({
            name: SETTINGS_SECTION_NAME,
            order: SETTINGS_SECTION_ORDER,
            // 文案里没有 {{…}}；这个键给认它的新版本宿主，本机这版忽略未知键。
            interpolate: false,
            text: () => settingsSectionFor(context, sessionId, cwd, windowPresetOf(agent, pluginCtx, sessionId)),
          });
          // P258：同一注册回调、同一 agent 作用域挂总控专属规则段；非总控窗文本为空串。
          yield promptCtx.systemPrompt.section({
            name: ORCHESTRATOR_RULES_SECTION_NAME,
            order: ORCHESTRATOR_RULES_SECTION_ORDER,
            interpolate: false,
            text: () => orchestratorRulesSectionFor(context, sessionId, cwd, windowPresetOf(agent, pluginCtx, sessionId)),
          });
        }, 'dsh-input-switch: 本机设置系统提示段');
      } catch {
        // 注册失败只影响这一段：宿主其余提示段与插件功能照常
      }
    });
  } catch {
    // inject 抛错（服务不可用、作用域已销毁）同样只跳过这一段
  }
}

/**
 * 插件装载处调一次：监听 agent/created，对每扇窗（新窗与恢复窗都会触发）按上面的口径注册这一段。
 * 作用域随 agent 销毁，注册不用手工撤销；返回的 disposer 只用于插件卸载时摘掉监听。
 * @param ctx 插件上下文（要有 on）
 * @param context { registryFile, settingsPaths }，由 apply() 算好传入
 * @returns () => void
 */
export function registerSettingsSection(ctx, context) {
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
