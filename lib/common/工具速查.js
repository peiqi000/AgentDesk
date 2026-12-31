/**
 * P13 角色工具用法速查（单一来源）。
 *
 * 四类角色各一份简洁文本：总控 / 员工 / 只读探查 / 商讨。只写工具面、推荐顺序与关键约束，
 * 完整规则仍以编号权威为准（工1–工6、员1–员10、探1–探8；参数与字段以工具 schema / --help 为准）。
 *
 * 注入点（不新增独立系统提示段）：
 * - 总控：lib/switch/settings-section.js 的 orchestratorRulesText() 末尾「工具速查」节；
 * - 员工 / 只读探查 / 商讨：lib/switch/requirements-section.js 的 requirementsSectionFor() 按受众与任务模式拼接。
 */

export const TOOL_QUICKREF_ROLES = Object.freeze(['orchestrator', 'employee', 'explorer', 'discuss']);

/** 各角色速查长度上限（Unicode 码点）。 */
export const TOOL_QUICKREF_LIMITS = Object.freeze({
  orchestrator: 800,
  employee: 500,
  explorer: 500,
  discuss: 500,
});

const ORCHESTRATOR = [
  '〔工具速查｜总控〕',
  '- 接管/设置：点「指挥」开关确认接管；设置页「多智能体工作台」调完全接管、执行容量、技能授权、Git。',
  '- 派单：dispatch_stage 单入口（content 六字段，一次完成取号→写发单→开窗→登记→投递，requestId 幂等）；先写已编号发单时：记账.py reserve-stage 取号 → 写发单 → dispatch（唯一发送工具；kind:\'new\' 开窗投首条，kind:\'session\' 补注，targets 一次给齐）。发单标准见总控专属规则与统一工作法。',
  '- 验收/记账：后台自动证据与六段自动回执 → 记账.py show/reject/set-state/set-evidence；写账只经记账.py。',
  '- 交接：handoff（仅总控）或 /handoff；只读查看用看板/指挥全景与 show --id。',
  '- 开关：dispatch_stage 缺省开启（dispatchEvent:false 时改走 reserve-stage + dispatch）；accept_stage / goal_event 缺省关闭；report_progress 供员工留检查点。',
  '约束：工1–工6 与总控专属规则为准；不轮询、不手改账本/要求/规则；参数与字段以工具 schema / --help 为准。',
].join('\n');

const EMPLOYEE = [
  '〔工具速查｜员工〕',
  '- 先读发单与 员工资料\\AGENTS.md（员1–员10）。',
  '- 顺序：读发单/材料 → 在授权写路径内实现并跑产品自身回归 → 完成用 report_result(status:\'completed\') 回报（也可用单条 dispatch kind:\'session\' 发「环节 {id} 完成」）。',
  '- 插件工具：report_result（完成/阻塞/质疑回报）、report_progress（长任务主要阶段/阻塞/解除留检查点）、dispatch（仅可单条 kind:\'session\' 回本项目总控）。',
  '- 约束：只写发单点名目录、授权写路径与本人环节目录；别人的目录、登记表、设置、账本、发单、真实数据只读；不派生任务、不开新窗、不批量派活、不调用记账/交接工具；不重启宿主、不杀进程、不删文件/批量改名、不发布/推送。',
  '参数与字段以工具 schema / --help 为准。',
].join('\n');

const EXPLORER = [
  '〔工具速查｜只读探查〕',
  '- 先读发单与 员工资料\\AGENTS.md（探1–探8）。',
  '- 顺序：复现/查证 → 最小诊断实验 → 证据落本环节目录 → report_result(status:\'finding\') 交短结论（已验证事实与证据路径、可复跑命令与关键读数、根因或剩余候选、建议下一单、未解项与限制）。',
  '- 插件工具：report_result（finding 结论）、dispatch（仅可单条 kind:\'session\' 回本项目总控）；shell 只做复现与最小诊断，诊断脚本与证据只放本环节目录。',
  '- 约束：只读查证，不改产品/规则/正式配置/账本/用户文件；不派生任务、不开新窗、不批量派活、不调用记账/交接工具；前提不成立就凭证据回「前提不成立/无需实施」。',
  '参数与字段以工具 schema / --help 为准。',
].join('\n');

const DISCUSS = [
  '〔工具速查｜商讨〕',
  '- 先读随启《项目现状卡》；需要源会话原话或近期讨论时用 read_source（只读源会话，cwd 必须与本窗相同）。',
  '- 用户明确说「同步」并认可总结后，才用 sync_to_source 投回源窗；默认可独立阅读的短结论摘要 + 文档绝对路径 + 请总控做什么，已有文档不得把全文当总结。',
  '- 工具面：文件读写/搜索、联网、浏览器、文档、present、ask_user、todo、job、skill、子代理；没有 dispatch / handoff / 记账 / 目标工具。',
  '- 顺序：现状卡/read_source 核对 → 聊天给用户结论 → 定稿方案写 Markdown 到 总控\\成品\\商讨-<主题>\\成品\\NN_<名称>.md → 用户认可后 sync_to_source。',
  '- 约束：不改产品/配置/规则/账本或别人文件；不派生任务。参数与字段以工具 schema / --help 为准。',
].join('\n');

/** 四角色速查文本（冻结只读；唯一数据源）。 */
export const TOOL_QUICKREFS = Object.freeze({
  orchestrator: ORCHESTRATOR,
  employee: EMPLOYEE,
  explorer: EXPLORER,
  discuss: DISCUSS,
});

export function toolQuickrefOf(role) {
  const key = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return Object.prototype.hasOwnProperty.call(TOOL_QUICKREFS, key) ? TOOL_QUICKREFS[key] : '';
}

/**
 * 由窗口身份推出速查角色（只读纯函数）：
 * - 商讨窗 → discuss；
 * - 员工受众：任务模式 inspect 或会话预设 explorer → explorer，否则 employee；
 * - 其余 → 空串（总控走 settings-section 的总控专属输出，不在要求段注入）。
 * @param input { audience?, mode?, preset? }
 */
export function quickrefRoleOfWindow(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const audience = typeof source.audience === 'string' ? source.audience.trim() : '';
  const preset = typeof source.preset === 'string' ? source.preset.trim().toLowerCase() : '';
  const mode = typeof source.mode === 'string' ? source.mode.trim() : '';
  if (audience === '商讨窗' || preset === 'discuss' || preset === 'cordis') return 'discuss';
  if (audience === '员工') return mode === 'inspect' || preset === 'explorer' ? 'explorer' : 'employee';
  return '';
}

/** Unicode 码点计数（与要求短规则字数同一口径）。 */
export function quickrefLengthOf(text) {
  return Array.from(typeof text === 'string' ? text : '').length;
}
