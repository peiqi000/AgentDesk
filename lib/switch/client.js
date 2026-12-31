/**
 * @local/dsh-input-switch — 浏览器半侧（指挥开关 + 接管/交出确认）。
 *
 * 在 `conversation.composer.dock`（输入框卡片下方那一行）挂一个开关，显示只看**角色**，
 * 不看 `指挥开关.json` 里那个布尔位（`enabled` 只用来给员工窗算「汇报」）：
 * - 总控窗（本会话 == 账本.总控.sessionId，role=orchestrator）→ 开关「开」，点一下只弹**交出确认框**
 *   （标题「交出总控？」、一句后果、底部「取消」「交出总控」两颗按钮，没有任何设置项）；点「交出总控」才走 release；
 * - 普通窗（role=normal）→ 开关「关」，点一下先弹**接管确认框**（标题「接管此工程？」、一句后果、取消 / 接管此工程）；
 *   点「接管此工程」才由 Host 半侧登记项目 → 写账本 总控.sessionId → 打开开关；确认框里没有任何设置项；
 * - 未登记目录（role=unregistered）→ 同样显示「关」，确认后由 Host 半侧建档再接管；
 * - 员工窗（role=employee）→ 只读「汇报：开/关」：灰色胶囊、`cursor: not-allowed`、没有按钮态，
 *   元素树里没有 onClick，点下去不进任何回调（不发请求、不弹设置面板、不写文件）；
 * - 读取中 / 读取失败 / 请求处理中 → 开关也不可点（读失败态以前是可点的，会弹接管确认，这条已封掉）。
 *
 * 这里的「开/关」表示「本窗是不是总控」，不是「指挥开关.json 里这个会话的布尔位」：
 * 以前拿 `enabled` 当身份显示，历史写成 true 的窗就一律假显示「开」，这一版改成看角色。
 *
 * 输入框下面不再有「已接管：…下一动作：…」那一行长文字：动作说明与上一次结果都拼进开关的
 * `title`（悬停才显示）；`state.notice` 仍在状态里，只是不再单独占一行。
 *
 * 读取按 500ms / 1s / 2s / 4s / 8s 退避重试（共 6 次尝试，最长约 15.5 秒）。宿主刚重启时路由与会话头
 * 都可能还没就位，第一次几乎必然失败——重试期间一直显示「读取中…」，不先刷红；真失败（重试用尽）才
 * 变红，并把错误原文直接摆在开关旁边（一行、省略号截断，悬停看全文），不再只藏在 title 里。
 *
 * P116：开关不再不定时变灰。两处根因一起收掉——
 * ① 重读不再走「loading」那条路：`phase` 已是 `ready` 时不置 loading、不改透明度（首载才显示「读取中…」），
 *    重读失败也只挂错误、不把已显示的「开/关」打回加载态；
 * ② dock 槽只注册一次、组件只建一次（记录在 window 的 `__dshInputSwitchDock` 上），重复 apply 不再
 *    新建 DispatchSwitch 函数、不再 register 一遍，宿主那边就不会因为组件引用变了而重挂；
 *    最近一次读到结果也记在那份记录里，组件真被重挂时首帧直接铺上，不再先闪一下「读取中」。
 * P202 起另有两个明确的设置刷新触发点：设置页保存后的 window 事件，以及每 5 秒一次的设置轮询 / 页面重新可见；
 * 它们只更新设置相关显示，不因宿主普通重渲染或悬停发请求。
 *
 * P202：设置页不再从接管流程打开，而是始终注册在 DSH 原生 `settings.section`（id=command-deck），
 * 用原生 SettingsForm / Switch 等组件与 CSS 变量；root-scope 的 useSessions 找当前会话，op=get 读、op=settings 写。
 * 本项目内总控窗与普通窗可写，员工窗与未登记目录只读。保存后当前窗口立即收到设置事件，其它窗口靠 storage 事件与
 * 5 秒轮询同步。确认框仍 portal 到 document.body（composer.dock 会兜住 fixed 定位）；react-dom 拿不到时就地渲染兜底。
 *
 * 状态只有一个来源：本会话 cwd 命中的那条项目的 `账本\指挥开关.json`（经宿主路由 /api/p9-switch 读写）。
 * 角色与项目名也由宿主半侧判定（它读登记表与账本），客户端不自己猜。
 *
 * P81 起两项设置（hideWorkerRows / fullAutopilot）也只认 op=get 回包里的 `settings`：
 * 前端不再读 cordis.patch.yml 的 hideWorkerRows，读不到就按内建默认（隐藏开、完全接管关）。
 * P84 起第四项 handoffAtContextPercent（0 = 关，P86 起认 30/40/50/60/70/80 六档）同样只认 `settings`：
 * 面板第四项是「上下文到 X% 自动交接」勾选框 + 六档下拉（关闭 / 30% / 40% / 50%（推荐）/ 60% / 70% / 80%，
 * P167 起 50% 那条的「推荐」是小号弱色标记、属于该选项文案；40% 仍合法可选，只是不再带推荐标记），
 * 勾上 = 开启并沿用上次选的档，取消勾选 = 写回 0（关闭）。
 *
 * P301：执行容量合并为一个「执行容量（1–8；1=串行）」控件；旧 allowParallelDispatch 只作镜像/兼容。
 * 开关本身只存不判——哪些单互不影响、能不能同时跑，判断归总控；关着时一律排队。
 * 同时总控窗点「指挥」也走这块面板：先弹面板，面板里点「交出总控」才真的交出去（普通窗仍是「接管」面板）。
 *
 * P122：交出与设置拆成两张卡——总控窗点「指挥」只弹**交出确认框**（两颗按钮、没有任何设置项，也不写设置文件）；
 * 设置面板只在接管侧（普通窗 / 未登记目录）出现。根因是 P120 让「确认」和「配置」共用同一张弹层，
 * 交出这一下被一堆设置项拖住。面板里拿不到当前占用时也不再摆那句说不清的兜底话，改成「拿不到当前占用」。
 *
 * P125：设置面板在容量控件下面加两行——「员工默认模型」（下拉，按 provider 分组，首项「跟宿主默认」）
 * 与「思考程度」（下拉，首项「跟模型默认」，其余用该模型自带的档位，没有档位信息就给 off/low/medium/high）。
 * 选定的值写进设置文件的 defaultProvider / defaultModel / defaultReasoningEffort（空串 = 跟宿主默认）；
 * 模型目录来自 op=get 回包的 `models`（宿主 llm 服务），目录读不到就两个下拉禁用并写一句「读不到模型列表」。
 *
 * P117/P118 的溢出按钮口径从 P157 起改为「按还没渲染出来的非员工会话数算、被藏员工窗让位」：
 * 那颗按钮是宿主 WorkspaceBrowser 画的 `button[data-row-key="overflow:<分组键>"]`，文案来自
 * `sessions.expand`（「展开其余 {n} 个会话」）——宿主给的 N 是「这一组还没渲染的总行数」，
 * 里面混着还没露出来的员工窗。本模块把 N 换成「还没渲染出来的非员工会话数」= N − 该组尚未渲染的
 * 员工窗数（`groups` 是服务端按工作区统计的整组被藏员工窗数，减去页面上已经渲染并被藏的行数）；
 * 除第一段数字外一个字都不动，开关一关就写回宿主原文。数字 > 0 时按钮绝不隐藏，数字为 0 才收起来。
 *
 * 旧口径（P117 在宿主 hiddenCount 上减页面已渲染的被藏行、P118 改减整组 groups）错在宿主的水位线
 * 名额仍被被藏的员工窗占着：例如「展开其余 30 个会话」减整组 26 得 4，点一次后 hiddenCount 25 再减 26
 * 归零，按钮被藏；而前 5 个名额里 3 个是员工窗，可见的非员工只剩 2 条。P157 同时把水位数补回来：
 * 该组已渲染的非员工行数不到 min(5, 该组非员工总数) 且还有非员工没渲染时，替用户点宿主按钮推进水位，
 * 直到露出默认一屏；每次点击都按当时的宿主原文与已渲染行数做签名，同一状态只点一次，刷新不来回点。
 *
 * P177（Git G-1；P202 起迁入常驻设置页直接展开）：「Git 管理」分组：
 * 开关「启用 Git 管理」、多行输入「受管目录（相对工程根，每行一条）」、只读的「模式：验收点提交（当前）」与
 * 「自动推送：关（第一版不提供开启）」、一行只读 Git 状态。点保存/失焦时就地校验路径（绝对路径、..、工程根本身、
 * 受保护目录、启用时至少一条），非法输入只显示错误、不发接管或写设置请求；取消一个请求都不发。
 * 只有「启用」且「分组已展开」时才发 op=git-status 探测只读状态；关闭时本地显示「未启用」、零请求零 git 进程。
 * 面板主体可纵向滚动（maxHeight + overflowY:auto），长路径与状态文字可换行，不遮住已有各项。
 *
 * P155：名单只装真正的员工窗（宿主按会话自己的 agentPreset 过滤，总控窗与商讨窗不再被藏）。
 * 回包多一份 `sources: { 账本, 读不到身份, 非员工 }`，本模块原样收进 `state.sources`，
 * 随每轮自报写进 侧栏隐藏.jsonl 的诊断行——「这一轮有几条因读不到身份被放行」在日志里直接看得到。
 *
 * P135：侧栏会话行多一个状态点——蓝＝有环节在跑（已发 / 进行中 / 待验收）、红＝有打回、绿＝已通过（含 P317 有条件通过），
 * 作废不画。数据来自看板插件那条只读回包 `GET /api/p2-board?format=json` 的 `sessions[]`
 * （同一本账、同一个 /api 通道，不新开路由）；定位照旧是 `data-row-key="session:<会话 id>"`
 * （与藏员工窗同一套），点用行上的 `::before` 画，不往 React 的行节点里加子节点。
 * 拉不到就沿用上一轮的点（不让网络一抖把整列点清空），失败原因进 `window.__dshHideWorkers.dots.error`。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-input-switch',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    let ReactDOM = null;
    try {
      ReactDOM = require('react-dom');
    } catch (error) {
      console.warn('[dsh-input-switch] react-dom 不可用，确认框就地渲染:', error);
    }
    // P202：原生设置组件（DSH 第一方 primitives）。测试注入的 require 没有这个模块时回落到同形轻量组件，
    // 真机宿主始终使用原生 SettingsForm / Switch / Button / Tag。
    let NativePrimitives = null;
    try {
      NativePrimitives = require('@deepseek-ai/dsh-client-ui-primitives/client');
    } catch (error) {
      NativePrimitives = null;
    }

    /** 与 Host 半侧约定的通道：共享 /api 通道下的精确路由 /api/p9-switch。 */
    const CHANNEL = '/api';
    const ENDPOINT = 'p9-switch';

    /**
     * P72：员工窗名单的只读路由（GET，和 /api/p9-switch 同一条 /api 通道）。
     * 名单由 Host 半侧从账本 `环节[].员工窗口` 现读，客户端不自己猜。
     */
    const WORKER_ENDPOINT = 'p9-worker-sessions';

    /** 注入的隐藏样式表 id；开关关掉时这张表被清空，不删元素（便于再打开）。 */
    const HIDE_STYLE_ID = 'dsh-hide-worker-rows';

    /**
     * 侧栏会话行的键前缀。行键不是裸会话 id：宿主 Rows.tsx:659 写的是
     * `data-row-key={`session:${node.id}`}`，工作区行是 `workspace:<id>`、溢出组是 `overflow:<id>`。
     * 所以隐藏规则要带这个前缀（P72 属性探针实测：`session:session-6977ca59-…`）。
     */
    const ROW_KEY_SESSION_PREFIX = 'session:';

    /**
     * P135：侧栏会话行上的状态点。
     *
     * 数据来自看板那条只读回包 `GET /api/p2-board?format=json`（同一个 /api 通道、同一本账），
     * 不新开路由、不另读文件：回包里的 `sessions[]` 就是「会话 id → 环节状态」。
     * 点画在行上（`::before` 一个 7px 圆点），不往 React 的行节点里塞子节点——宿主重渲染不会把它抹掉，
     * 我们只管一个属性、一张样式表，卸载时两样都撤干净。
     * 定位照旧用 `data-row-key="session:<会话 id>"`（与藏员工窗同一套，见 `ROW_KEY_SESSION_PREFIX`）。
     */
    const DOT_ATTR = 'data-dsh-state-dot';
    /** 状态点那张样式表的 id（与藏员工窗那张分开：开关关了要还原行显示，但不该把点也带走）。 */
    const DOT_STYLE_ID = 'dsh-state-dots';
    /** 点色的接口：看板插件的只读回包，`format=json` 那一份。 */
    const DOT_ENDPOINT = 'p2-board';

    /**
     * P117：侧栏「展开其余 N 个会话」那颗按钮的行键前缀。宿主 WorkspaceBrowser.tsx 写的是
     * `data-row-key={`overflow:${group.key}`}`（同处还有 `aria-expanded` 与文案 key `sessions.expand`）。
     * 这颗按钮是宿主唯一的「还有多少行没展开」的出口，也是本环节唯一要改数的地方。
     */
    const ROW_KEY_OVERFLOW_PREFIX = 'overflow:';

    /**
     * P157：宿主侧栏每组默认渲染的水位线（`SESSION_WATERMARK_BASE=5`，打包在 app.asar 里，只读镜像）。
     * 插件不改宿主，只按这个数判断「默认一屏该露出几条非员工会话」，不够就替用户点宿主自己的溢出按钮。
     */
    const HOST_WATERMARK_BASE = 5;

    /** 名单轮询间隔（毫秒）：页面加载后先拉一次，之后每 5 秒一次，新开的员工窗随后也会被藏起来。 */
    const HIDE_POLL_MS = 5000;

    /**
     * P74：隐藏体检自报。POST 到同一 /api 通道下的精确路由 /api/p9-hide-report，
     * 由 Host 半侧 append 到 %DSH_HOME%\logs\侧栏隐藏.jsonl；总控直接读日志就能定性，不用用户开控制台。
     * 只在「首次 / 名单变了 / 满 60 秒」上报；上报失败静默，绝不影响页面。
     */
    const REPORT_ENDPOINT = 'p9-hide-report';
    const REPORT_MS = 60000;

    /**
     * P82：员工收工提醒的只读路由（GET，与 /api/p9-worker-sessions 同一条 /api 通道）。
     * Host 半侧只回 { seq, items }（内存环形缓冲，最多 50 条），客户端不自己猜谁收工了。
     */
    const IDLE_ENDPOINT = 'p9-worker-idle';
    /** 拉取间隔（毫秒）：页面可见时每 3 秒一次。 */
    const IDLE_POLL_MS = 3000;
    /**
     * 一条提醒停留多久开始淡出（毫秒）。
     * P112：4 秒 → 10 秒（卡片上加了「关闭」「打开对话」两颗按钮，4 秒来不及看完再点）；
     * P113：10 秒 → 20 秒（真机反馈点按钮前就淡出了）。
     * 到点照样自己收掉（自动消失保留），点「关闭」只是提前收这一条。
     */
    const IDLE_TOAST_MS = 20000;
    /** 淡出时长（毫秒）；结束后把节点摘掉。 */
    const IDLE_FADE_MS = 240;
    /** P128：入场时长（毫秒）—— 照参照卡 .cm-peak-alert 的 0.22s 缩放淡入。 */
    const IDLE_ENTER_MS = 220;
    /** P128：窄屏分档阈值（px）。视口宽度 ≤ 这个值时容器左右各 12px、卡片宽度自适应。 */
    const NARROW_MAX_WIDTH = 640;
    /** 同时最多显示几条，多的排队。 */
    const IDLE_MAX_VISIBLE = 3;
    /** 提醒容器的元素 id（页面里只留一个）。 */
    const IDLE_STACK_ID = 'dsh-worker-idle-toasts';
    /**
     * P87：刷新页面后第一轮只补弹「这么久之内」发生的收工（毫秒）。超时或缺 at 的照旧只对齐游标，
     * 免得刷新页面把一屏旧提醒炸出来。
     */
    const IDLE_PRIME_WINDOW_MS = 5 * 60 * 1000;

    /**
     * P89：收工提醒的诊断自报口。上报走指挥开关那侧已经验证在真机活着的通道
     * （同 P74 自报的做法：POST 到 /api 下这条精确路由，Host 半侧 append 一行到
     * %DSH_HOME%\logs\收工提醒.jsonl）。正文含 enabled / fetchStatus / lastSeq / items / primed /
     * 已弹条数（shownCount）/ visible / queued / dropped / err / url。
     * 写盘节奏照 P74：首次、值变了、或满 60 秒各写一行——不按 3 秒一次刷，日志才留得住。
     */
    const IDLE_DIAG_ENDPOINT = 'p9-idle-diag';
    const IDLE_DIAG_MS = 60000;

    /** P202：常驻 DSH 设置页的槽定义、跨窗口同步事件与轮询间隔。 */
    const SETTINGS_SECTION_ID = 'command-deck';
    const SETTINGS_SECTION_ORDER = 1000;
    const SETTINGS_SLOT_KEY = '__dshCommandDeckSettingsSection';
    const SETTINGS_EVENT = 'dsh-command-deck:settings-changed';
    const SETTINGS_SYNC_KEY = 'dsh-command-deck:settings-revision';
    const SETTINGS_SYNC_MS = 5000;
    const SETTINGS_WRITE_ROLES = Object.freeze(['orchestrator', 'normal']);
    const SETTINGS_CONTEXT_REASON_KEYS = Object.freeze({
      'no-token-meter': 'reason_no_token_meter',
      'inject-callback-empty': 'reason_no_token_meter',
      'context-pressure-threw': 'reason_no_token_meter',
      'no-pressure-tokens': 'reason_no_usage',
      'no-usage': 'reason_no_usage',
      'no-context-window': 'reason_no_window',
      'no-session': 'reason_no_session',
      'no-sessions-service': 'reason_no_session',
      'sessions-threw': 'reason_no_session',
      'session-get-threw': 'reason_no_session',
      'no-events': 'reason_no_events',
      'bad-value': 'reason_bad_value',
    });

    /** 接管结果留在状态里多久（毫秒）；只影响悬停提示，不占行。 */
    const NOTICE_MS = 15000;

    /**
     * P113：本模块「全页唯一一份实例」在 window 上的键。
     *
     * 宿主可能在同一页里多次调用 apply()：以前每调一次就多装一份隐藏器与收工提醒，各自带一个
     * 定时器和一个容器，旧的不回收也不去重——于是同一页有三份 3 秒轮询、两张卡叠在右下角。
     * 口径：一份实例 = { 隐藏器, 收工提醒, 容器节点, stop() }；apply 每次先读这里记着的上一份，
     * 调它的 stop（停定时器、摘容器），再装新的一份并把新的一份记回这里。全页因此只有一份在跑。
     */
    const INSTANCE_KEY = '__dshInputSwitchInstance';

    /**
     * P115（G128）：收工提醒「记到哪了」的槽——和实例槽一起挂在 window 上，但**独立于实例对象**。
     *
     * 为什么另立一个键、不塞进实例对象：实例槽会被回收（`stopSwitchInstance` 把它清成 null），
     * 而自测与重装路径还可能直接调 `installWorkerIdleToasts`（那会儿压根没有实例）。记在实例里
     * 就活不过一次回收，等于没记。挂在 window 上的一份 `{lastSeq, seen, closed}` 才跟页面同寿命：
     * 新一份实例装机时照旧接上旧的游标与「已经弹过 / 刚被点关闭」的 seq，
     * 不会把用户刚关掉的那一条当成新收工再画一遍。
     * 页面一刷新（window 换了）这份记录自然归零，仍按 P87 的「5 分钟内补弹」走。
     */
    const IDLE_MEMORY_KEY = `${INSTANCE_KEY}:idle`;
    /** P115：这份记录最多留多少个 seq（一个页面开一天会攒下几千个，得封顶）。 */
    const IDLE_MEMORY_MAX = 200;

    /**
     * P116：dock 槽的注册记录在 window 上的键。
     *
     * 宿主可能在同一页里多次调用 apply()（P113 已证：启动时三份实例）。以前每次 apply 都在末尾
     * `ctx.slots.inject(..., () => ctx.slots.register(..., DispatchSwitch))` 并且每次新建一个
     * DispatchSwitch 函数——组件引用一变，宿主那边就是一次重挂；重挂又会跑一遍读状态的 effect，
     * effect 一开手就 `phase: 'loading'`（开关透明度 0.55），于是界面上不定时闪一次灰。
     *
     * 口径：这份记录 { 组件, 注册过没有, 最新 ctx 与文案, 最近一次结果 } 跟页面同寿命。
     * apply 第几次进来都只认这一份——槽只注册一次、组件只建一次；最近一次结果也记在这里，
     * 组件真被宿主重挂时首帧直接铺上，不再先显示「读取中」。
     *
     * P118：这份记录还带一个「模块实例令牌」。宿主热重载 = 本模块重新求值，令牌随之变；记录里的令牌
     * 不是本份的就说明槽已被宿主回收，那时必须重新 inject + register（否则开关整颗消失），
     * 同一份模块内多次 apply 令牌不变，仍然只注册一次。
     */
    const DOCK_KEY = '__dshInputSwitchDock';

    /**
     * P118：本份模块求值的身份令牌。宿主会热重载客户端模块——每次重载都是一次新的求值，
     * 令牌跟着变；同一份模块里 apply 被调几次，令牌都是同一个。dock 记录靠它对账：
     * 记录里的令牌不是本份的，说明上面那份模块实例注册的槽已经被宿主回收，必须重新注册。
     */
    const MODULE_TOKEN = Symbol('p9-switch-module');

    /* @generated 容量设置 begin —— 勿手改；改 lib/common/容量设置.js 后运行 node lib/common/生成容量常量.mjs */
    const CAPACITY_VERSION_KEY = "capacityVersion";
    const CAPACITY_VERSION = 2;
    const CAPACITY_KEY = "maxRunningWindows";
    const LEGACY_SWITCH_KEY = "allowParallelDispatch";
    const CAPACITY_MIN = 1;
    const CAPACITY_MAX = 8;
    const NEW_INSTALL_CAPACITY = 1;
    const LEGACY_ENABLED_MISSING_LIMIT = 6;
    const RUNNING_WINDOWS_CHOICES = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);
    const RUNNING_WINDOWS_DEFAULT = NEW_INSTALL_CAPACITY;
/* @generated 容量设置 end */

    /** 开关状态里设置项的缺省值（容量由共享生成块给出；旧开关只作为兼容镜像）。 */
    const DEFAULT_SWITCH_SETTINGS = Object.freeze({
      hideWorkerRows: true,
      fullAutopilot: false,
      notifyOnWorkerIdle: true,
      handoffAtContextPercent: 0,
      allowParallelDispatch: false,
      allowWorkerSkills: false,
      maxRunningWindows: NEW_INSTALL_CAPACITY,
      // P177：Git 管理四键（缺省关、无受管路径、只接受验收点提交、永不自动推送——与服务端同一口径）。
      gitEnabled: false,
      gitManagedPaths: [],
      gitMode: 'acceptance',
      gitAutoPush: false,
    });

    /** P301：队列现状的缺省（还没读到时就是 0 / 0，上限按新安装容量 1、超时 600 秒）。 */
    const DEFAULT_QUEUE_INFO = Object.freeze({ running: 0, queued: 0, limit: RUNNING_WINDOWS_DEFAULT, timeout: 600, tickets: [] });

    /**
     * P125：员工默认模型三项的缺省。空串 = 跟宿主默认（派活时不写模型，交给宿主），
     * 与设置文件里的 defaultProvider / defaultModel / defaultReasoningEffort 一一对应。
     */
    const DEFAULT_MODEL_DEFAULTS = Object.freeze({ provider: '', model: '', reasoningEffort: '' });

    /** P125：这个模型没带档位信息时，思考程度下拉给的四个保底档。 */
    const MODEL_EFFORT_FALLBACK = Object.freeze(['off', 'low', 'medium', 'high']);

    /**
     * P125：模型下拉的选项值 = provider + 分隔符 + model。分隔符用控制字符 U+0001：
     * provider id 与模型 id 里都不会出现它，所以能无歧义地拆回两段（斜杠、冒号都不保险）。
     */
    const MODEL_VALUE_SEP = '\u0001';

    /** 首载（还没有任何结果）时的状态：开关画待定态，显示「读取中…」。 */
    function loadingSwitchState() {
      return {
        phase: 'loading',
        enabled: false,
        role: 'normal',
        target: null,
        busy: false,
        error: null,
        notice: null,
        settings: { ...DEFAULT_SWITCH_SETTINGS },
        // P125：模型目录与员工默认模型三项（op=get 回包带；旧宿主没有就是空目录 + 全空串）。
        models: [],
        defaults: { ...DEFAULT_MODEL_DEFAULTS },
        // P138：队列现状（op=get 回包的 queue；还没读到就是 0 / 0，上限按缺省）。
        queueInfo: { ...DEFAULT_QUEUE_INFO },
        contextPercent: null,
        contextPercentReason: null,
        // P177：Git 只读状态（还没探测就是 null；面板折叠或未启用时不会发请求）。
        gitStatus: null,
        panel: null,
      };
    }

    /** 取（没有就建）本页的 dock 记录。没有 window（服务端/自测没铺全局）时给一份一次性的。 */
    function dockSwitchHolder(win) {
      const make = () => ({
        /** 建这份记录的模块实例令牌（P118）；对不上就说明是上一份模块留下的。 */
        token: MODULE_TOKEN,
        /** 槽有没有已经交给宿主（inject 过没有）。 */
        slotRequested: false,
        /** 宿主的注册函数返回过没有（成功注册过）。 */
        registered: false,
        component: null,
        ctx: null,
        text: null,
        /** 最近一次读到的结果 { sessionId, state }：重挂时首帧铺它，不再回到加载态。 */
        remember: null,
      });
      if (win === null || win === undefined) return make();
      let found = null;
      try {
        found = win[DOCK_KEY];
      } catch {
        found = null;
      }
      if (found !== null && typeof found === 'object') {
        // P118：宿主热重载会重新求值本模块，而本页的 dock 记录还挂在 window 上——那份记录里的
        // slotRequested/registered 属于上一份模块实例，旧模块注册的槽已经被宿主回收。
        // 照旧沿用这两个 true 就会跳过 inject + register，开关整颗从页面上消失（用户看到的就是「开关不见了」）。
        // 令牌一变就把这两个标记归零、换上本份令牌，再走一次注册；同一份模块内多次 apply 令牌不变，
        // 仍然只注册一次。上一份记下的最近结果（remember）留着，重挂首帧不回到「读取中」。
        if (found.token !== MODULE_TOKEN) {
          found.token = MODULE_TOKEN;
          found.slotRequested = false;
          found.registered = false;
          // 组件也换成本份模块的：注册要挂的是新模块里的那个函数。
          found.component = null;
        }
        return found;
      }
      const holder = make();
      try {
        win[DOCK_KEY] = holder;
      } catch (error) {
        console.warn('[p9-input-switch] dock 记录写不进 window，槽可能与宿主重复注册:', error);
      }
      return holder;
    }

    /** P116：把这份结果记在页面上（只记 ready 的结果；失败态不记，重挂时照旧重读一次）。 */
    function rememberSwitchState(holder, sessionId, state) {
      if (holder === null || typeof holder !== 'object') return;
      holder.remember = { sessionId, state };
    }

    /**
     * P116：组件首帧用哪个状态。
     * 同一会话已经读到过结果 → 直接铺那一份（ready），不再先画「读取中」；
     * 没有（首载 / 换了会话）→ 加载态。
     */
    function initialSwitchState(holder, sessionId) {
      const remembered = holder !== null && typeof holder === 'object' ? holder.remember : null;
      if (remembered !== null && remembered !== undefined
        && remembered.sessionId === sessionId
        && remembered.state !== null && typeof remembered.state === 'object'
        && remembered.state.phase === 'ready') {
        return { ...remembered.state, busy: false, panel: null };
      }
      return loadingSwitchState();
    }

    /**
     * P116：重读失败时往状态里写什么。
     * - 已经有结果（ready）：只挂错误（悬停可见），开/关不动、不清空——重读失败不该把开关打回
     *   「读取中」，更不该把已显示的「开」变成「关」（那会让人以为总控被交出去了）；
     * - 还没有结果：照旧进 error 态（红胶囊 + 错误原文），这是首载就失败。
     */
    function failedSwitchState(current, message) {
      if (current !== null && typeof current === 'object' && current.phase === 'ready') {
        return { ...current, busy: false, error: message };
      }
      return {
        ...loadingSwitchState(),
        phase: 'error',
        error: message,
      };
    }

    /** 文案表：中文缺省，英文兜底；locale 服务不可用时直接用这一份。 */
    const TEXT = {
      zh: {
        label: '指挥',
        report: '汇报',
        on: '开',
        off: '关',
        loading: '读取中…',
        reading_failed: '读取失败',
        writing_failed: '写入失败',
        settings_failed: '设置没写成',
        switch_on: '接管：把本窗设为 {name} 的总控（点一下先确认）',
        switch_release: '交出总控：本窗现在是总控，点一下先确认，点「交出总控」才交出去',
        switch_capacity: '执行容量：{n}（1=串行；同文件/同目录或拿不准排队）',
        takeover_title: '接管此工程？',
        takeover_body: '确认后本窗会成为该项目的总控，并把接管结果写进项目账本。',
        settings_nav: 'AgentDesk',
        settings_title: 'AgentDesk',
        settings_subtitle: '这些设置保存在本机，并立即作用于 AgentDesk（多智能体工作台）的全部窗口。',
        settings_loading: '正在读取设置…',
        settings_load_failed: '读取设置失败：{reason}',
        settings_unavailable: '设置暂时不可用。',
        settings_readonly: '当前窗口只读，设置不能修改。',
        settings_readonly_employee: '员工窗只读：设置只能查看，不能修改。',
        settings_readonly_unregistered: '当前目录未登记，设置只读；请先确认工程归属。',
        settings_readonly_no_session: '没有取到当前会话，设置暂时只读。',
        settings_saved: '设置已保存，并已立即生效。',
        settings_corrupt_confirm: '设置文件损坏，保存将重建为默认设置。点击「确认重建并保存」继续。',
        confirm_rebuild_save: '确认重建并保存',
        save_settings: '保存设置',
        saving_settings: '保存中…',
        retry: '重试',
        group_command: '指挥与提醒',
        group_model: '员工默认模型',
        group_git: 'Git 管理（验收点提交）',
        setting_provider: '模型提供方',
        setting_provider_desc: '派活时使用哪个 provider；选「跟宿主默认」交给宿主决定。',
        setting_running_error: '执行容量要选 1–8 的整数（1=串行）。',
        setting_handoff_error: '只能选关闭或 30/40/50/60/70/80。',
        setting_model_pair_error: '模型和提供方必须成对选择。',
        setting_model_invalid: '模型 {provider} / {model} 不在当前可用模型目录中。',
        setting_effort_invalid: '思考程度 {effort} 不适用于当前模型。',
        setting_effort_requires_model: '没选模型时，思考程度只能跟模型默认。',
        settings_git_baseline_need_orchestrator: '首次基线需要在总控窗确认。',
        readonly: '员工窗只读：汇报状态由总控决定',
        panel_title: '指挥设置 · {name}',
        panel_hint: '这几项会记住；取消则一个请求都不发，什么都不改。',
        setting_hide: '员工窗侧栏隐藏',
        setting_hide_desc: '把账本里记下的员工窗从侧栏藏起来；关掉就全部显示。',
        setting_auto: '完全接管',
        setting_auto_desc: '开了就不问、自己定方案往下走；发布、删除、覆盖用户文件仍停一次。',
        setting_idle: '员工收工提醒',
        setting_idle_desc: '员工窗收工时在页面右下角弹一条，卡片里有「关闭」「打开对话」两颗按钮；关掉就一条都不弹。',
        setting_worker_skills: '允许总控按需给员工授权技能',
        setting_worker_skills_desc: '默认关；打开后总控可在本次发单按名称授权已安装技能，只对本次有效。',
        setting_running: '执行容量（1–8；1=串行）',
        setting_running_desc: '1–8；1=串行；同文件/同目录或拿不准排队。普通派发与事件派发共用同一容量池；排太久（{timeout} 秒）标 skipped 并写原因。',
        queue_line: '在跑 {running} / 排队 {queued}（上限 {limit}）',
        queue_ticket: '第 {position} 位：{title}',
        setting_model: '员工默认模型',
        setting_model_desc: '派活时员工窗用这个模型；选「跟宿主默认」就不指定，交给宿主。',
        setting_effort: '思考程度',
        setting_effort_desc: '员工窗的思考档；选「跟模型默认」就用模型自己的默认。',
        model_follow_host: '跟宿主默认',
        effort_follow_model: '跟模型默认',
        model_not_in_catalog: '（不在目录里）',
        models_unreadable: '读不到模型列表',
        setting_handoff: '上下文到 X% 自动交接',
        setting_handoff_desc: '到点自动换新总控窗，旧窗收到停单',
        handoff_off: '关闭',
        handoff_recommended: '（推荐）',
        handoff_hint_now: '下次收尾会立刻交接（当前约 {percent}%）',
        handoff_now: '当前约 {percent}%',
        handoff_unreadable: '读不到：{reason}',
        reason_no_token_meter: '拿不到 tokenMeter 服务',
        reason_no_usage: '会话里还没有带用量的回复',
        reason_no_window: '模型没报上下文上限',
        reason_no_session: '会话不在服务里',
        reason_no_events: '会话事件读不出来',
        reason_bad_value: '取到的数不合理',
        reason_unavailable: '拿不到当前占用',
        release_title: '交出总控？',
        release_body: '交出去之后本窗不再是总控，指挥开关变回「关」；再点一次就是重新接管。',
        toast_stage: '{stage} 收工',
        toast_stage_project: '项目：{project}',
        toast_receipt: '员工窗已回执',
        toast_close: '关闭',
        toast_open: '打开对话',
        takeover: '接管此工程',
        release: '交出总控',
        cancel: '取消',
        busy: '处理中',
        error: '出错',
        last: '上一次',
        git_group: 'Git 管理',
        git_group_on: '已启用',
        git_group_off: '未启用',
        git_enable: '启用 Git 管理',
        git_enable_desc: '默认关。关着时不执行任何 Git 操作；开启时至少填一条受管目录，只纳入代码与成品。',
        git_paths_label: '受管目录（相对工程根，每行一条）',
        git_paths_desc: '只填工程根下已存在的目录，例如 成品/agentdesk；不能填 账本、总控、员工资料、归档、.git，也不能用绝对路径或 ..。',
        git_paths_placeholder: '成品/agentdesk',
        git_scan_title: '检测到的候选目录',
        git_scan_desc: '从工程根自动检测（只读，有界扫描）；勾选要纳管的目录即可保存，不需要手输路径。',
        git_scan_loading: '正在检测可纳管的目录…',
        git_scan_disabled: '开启 Git 管理后会自动检测可纳管的目录。',
        git_scan_found: '检测到 {count} 个候选目录，勾选要纳管的目录：',
        git_scan_empty: '没有检测到可纳管的目录：工程根下未找到含 package.json 等工程标记或 .git 的目录。可在「手动填写」里填相对工程根的目录。',
        git_scan_failed: '检测候选目录失败：{reason}',
        git_scan_refresh: '重新检测',
        git_scan_truncated: '候选目录较多或层级较深，结果已截断；请用「手动填写」补充未显示的目录。',
        git_scan_multi_hint: '检测到多个候选目录：首次只选一个，记录基线后可在同一仓库里再加其它目录。',
        git_scan_evidence: '命中：{items}',
        git_scan_repo_yes: '已在 Git 仓库：{name}',
        git_scan_repo_no: '不在 Git 仓库（首次基线时在该目录初始化）',
        git_scan_repo_bare: '检测到裸仓库（第一版不支持）',
        git_scan_repo_unreadable: '仓库无法读取（可能已损坏或没有权限）',
        git_scan_repo_git_failed: 'Git 不可用',
        git_scan_manual_show: '手动填写（高级）',
        git_scan_manual_hide: '收起手动填写',
        git_mode_label: '模式',
        git_mode_value: '验收点提交（当前）',
        git_autopush_label: '自动推送',
        git_autopush_value: '关（第一版不提供开启）',
        git_status_label: 'Git 状态（只读）',
        git_status_loading: '正在读取 Git 状态…',
        git_status_failed: '读取 Git 状态失败：{reason}',
        git_status_disabled: '未启用',
        git_err_paths_required: '启用 Git 管理时，受管目录至少填一条（相对工程根，每行一条）。',
        git_err_absolute: '受管目录必须是相对工程根目录的路径，不能是绝对路径：{path}',
        git_err_escape: '受管目录不能包含 .. 跳出工程根：{path}',
        git_err_root: '受管目录不能是工程根本身（.）：{path}',
        git_err_invalid: '受管目录写法不合法（含非法字符）：{path}',
        git_err_protected: '受管目录不能指向受保护目录「{root}」：{path}',
        git_err_server: '{message}',
        git_baseline_ask_new: '创建仓库并记录基线…',
        git_baseline_ask_existing: '记录首次基线…',
        git_baseline_ask_empty: '创建首次基线提交…',
        git_baseline_title_new: '初始化仓库并记录首次基线？',
        git_baseline_title_existing: '记录首次基线？',
        git_baseline_dir: '将初始化的目录：{dir}',
        git_baseline_count: '将纳入基线的文件数：{count}',
        git_baseline_exclusions: '明确不纳管：账本、员工资料（证据、回执、待删除/备份）、总控、归档、.git、Git记录.json 以及未列入受管目录的内容。',
        git_baseline_dirty: '把这些受管改动一起记作基线（{count} 个）',
        git_baseline_dirty_hint: '受管路径内有未提交改动。必须明确勾选上面这项才会提交；受管外脏文件与已有无关暂存都不进入提交。',
        git_baseline_clean: '已有仓库且受管路径干净：只记当前 HEAD，不新建提交，不改暂存区。',
        git_baseline_cancel: '取消',
        git_baseline_confirm_new: '确认初始化并记录基线',
        git_baseline_confirm_existing: '确认记录当前 HEAD 为基线',
        git_baseline_confirm_dirty: '确认把这些受管改动记作基线',
        git_baseline_loading: '正在读取初始化/基线清单…',
        git_baseline_failed: '首次基线失败：{reason}',
      },
      en: {
        label: 'Command',
        report: 'Report',
        on: 'On',
        off: 'Off',
        loading: 'Reading…',
        reading_failed: 'Read failed',
        writing_failed: 'Write failed',
        settings_failed: 'Settings not saved',
        switch_on: 'Take over: make this window the orchestrator of {name} (asks for confirmation first)',
        switch_release: 'Hand over: this window is the orchestrator; click to confirm, then press “Hand over command”',
        switch_capacity: 'Execution capacity: {n} (1=serial; same file/folder or uncertain cases queue)',
        takeover_title: 'Take over this project?',
        takeover_body: 'This window will become the project orchestrator and the result will be written to the project ledger.',
        settings_nav: 'AgentDesk',
        settings_title: 'AgentDesk',
        settings_subtitle: 'These settings are stored locally and apply to every AgentDesk (multi-agent workbench) window immediately.',
        settings_loading: 'Loading settings…',
        settings_load_failed: 'Failed to load settings: {reason}',
        settings_unavailable: 'Settings are unavailable.',
        settings_readonly: 'This window is read-only; settings cannot be changed.',
        settings_readonly_employee: 'Worker windows are read-only: settings can be viewed but not changed.',
        settings_readonly_unregistered: 'This directory is not registered; settings are read-only.',
        settings_readonly_no_session: 'No active session was found; settings are read-only.',
        settings_saved: 'Settings saved and applied immediately.',
        settings_corrupt_confirm: 'The settings file is corrupt; saving will rebuild it from defaults. Click “Confirm rebuild and save” to continue.',
        confirm_rebuild_save: 'Confirm rebuild and save',
        save_settings: 'Save settings',
        saving_settings: 'Saving…',
        retry: 'Retry',
        group_command: 'Command and notifications',
        group_model: 'Default worker model',
        group_git: 'Git management (acceptance-point commits)',
        setting_provider: 'Model provider',
        setting_provider_desc: 'Provider used when dispatching workers; pick “Follow host default” to let the host decide.',
        setting_running_error: 'Choose a whole number from 1 to 8 for execution capacity (1=serial).',
        setting_handoff_error: 'Choose Off or one of 30/40/50/60/70/80.',
        setting_model_pair_error: 'Choose the model and its provider together.',
        setting_model_invalid: 'Model {provider} / {model} is not in the available model catalog.',
        setting_effort_invalid: 'Reasoning effort {effort} does not apply to the current model.',
        setting_effort_requires_model: 'Choose a model before setting a reasoning effort.',
        settings_git_baseline_need_orchestrator: 'The first baseline must be confirmed in an orchestrator window.',
        readonly: 'Worker window is read-only; the orchestrator sets it',
        panel_title: 'Command settings · {name}',
        panel_hint: 'These switches are remembered; Cancel sends nothing and changes nothing.',
        setting_hide: 'Hide worker windows in the sidebar',
        setting_hide_desc: 'Hide the worker windows recorded in the ledger; turn off to show them all.',
        setting_auto: 'Full autopilot',
        setting_auto_desc: 'Stop asking and pick a plan yourself; publish, delete and overwrite user files still stop once.',
        setting_idle: 'Notify when a worker finishes',
        setting_idle_desc: 'Pops a toast at the bottom-right when a worker window finishes; it has "Close" and "Open chat" buttons. Off means no toasts at all.',
        setting_worker_skills: 'Allow the orchestrator to grant worker skills on demand',
        setting_worker_skills_desc: 'Off by default; when on, the orchestrator can grant installed skills by name for a single dispatch, valid for that dispatch only.',
        setting_running: 'Execution capacity (1–8; 1=serial)',
        setting_running_desc: '1–8; 1=serial; same file/folder or uncertain cases queue. Normal dispatch and event dispatch share one capacity pool; waiting longer than {timeout} seconds is marked skipped with a reason.',
        queue_line: 'Running {running} / queued {queued} (limit {limit})',
        queue_ticket: '#{position}: {title}',
        setting_model: 'Default worker model',
        setting_model_desc: 'Worker windows dispatch with this model; pick "Follow host default" to leave it to the host.',
        setting_effort: 'Reasoning effort',
        setting_effort_desc: 'Reasoning level for worker windows; pick "Follow model default" to use the model’s own default.',
        model_follow_host: 'Follow host default',
        effort_follow_model: 'Follow model default',
        model_not_in_catalog: '(not in the catalog)',
        models_unreadable: 'Model list unavailable',
        setting_handoff: 'Auto handoff at X% context',
        setting_handoff_desc: 'Opens a fresh orchestrator window at the threshold; this one gets the stop notice',
        handoff_off: 'Off',
        handoff_recommended: '(recommended)',
        handoff_hint_now: 'Next turn end hands off right away (currently about {percent}%)',
        handoff_now: 'Currently about {percent}%',
        handoff_unreadable: 'Unreadable: {reason}',
        reason_no_token_meter: 'the tokenMeter service is unavailable',
        reason_no_usage: 'no reply with usage yet in this session',
        reason_no_window: 'the model reported no context window',
        reason_no_session: 'the session is not in the store',
        reason_no_events: 'the session events cannot be read',
        reason_bad_value: 'the read value makes no sense',
        reason_unavailable: 'cannot read the current usage',
        release_title: 'Hand over command?',
        release_body: 'After handing over, this window is no longer the orchestrator and the switch turns back to Off; click again to take over.',
        toast_stage: '{stage} finished',
        toast_stage_project: 'Project: {project}',
        toast_receipt: 'Worker window reported back',
        toast_close: 'Close',
        toast_open: 'Open chat',
        takeover: 'Take over this project',
        release: 'Hand over command',
        cancel: 'Cancel',
        busy: 'Working',
        error: 'Error',
        last: 'Last',
        git_group: 'Git management',
        git_group_on: 'Enabled',
        git_group_off: 'Disabled',
        git_enable: 'Enable Git management',
        git_enable_desc: 'Off by default. While off no Git operation runs; when enabled, list at least one managed directory (code and deliverables only).',
        git_paths_label: 'Managed directories (relative to the project root, one per line)',
        git_paths_desc: 'Existing directories under the project root only, e.g. 成品/agentdesk; 账本, 总控, 员工资料, 归档 and .git are not allowed, nor absolute paths or ..',
        git_paths_placeholder: '成品/agentdesk',
        git_scan_title: 'Detected candidate directories',
        git_scan_desc: 'Detected automatically from the project root (read-only, bounded scan). Tick directories to manage; no path input is required.',
        git_scan_loading: 'Detecting manageable directories…',
        git_scan_disabled: 'Turn on Git management to detect manageable directories automatically.',
        git_scan_found: 'Found {count} candidate director(ies); tick the ones to manage:',
        git_scan_empty: 'No manageable directory found: no directory under the project root contains a project marker such as package.json or .git. You can use “Manual input” to enter a directory relative to the project root.',
        git_scan_failed: 'Failed to detect candidate directories: {reason}',
        git_scan_refresh: 'Detect again',
        git_scan_truncated: 'Too many or too deep candidate directories; the list was truncated. Use “Manual input” to add directories that are not shown.',
        git_scan_multi_hint: 'Multiple candidates found: select only one at first; after recording the baseline you can add more directories in the same repository.',
        git_scan_evidence: 'Matched: {items}',
        git_scan_repo_yes: 'Already in Git repository: {name}',
        git_scan_repo_no: 'Not in a Git repository (initialized in this directory on first baseline)',
        git_scan_repo_bare: 'Bare repository detected (not supported by the first version)',
        git_scan_repo_unreadable: 'Repository unreadable (corrupted or no permission)',
        git_scan_repo_git_failed: 'Git is unavailable',
        git_scan_manual_show: 'Manual input (advanced)',
        git_scan_manual_hide: 'Hide manual input',
        git_mode_label: 'Mode',
        git_mode_value: 'Acceptance-point commits (current)',
        git_autopush_label: 'Auto push',
        git_autopush_value: 'Off (not available in the first version)',
        git_status_label: 'Git status (read-only)',
        git_status_loading: 'Reading Git status…',
        git_status_failed: 'Failed to read Git status: {reason}',
        git_status_disabled: 'Not enabled',
        git_err_paths_required: 'When Git management is enabled, list at least one managed directory (relative to the project root, one per line).',
        git_err_absolute: 'A managed directory must be relative to the project root, not absolute: {path}',
        git_err_escape: 'A managed directory must not contain .. to leave the project root: {path}',
        git_err_root: 'A managed directory cannot be the project root itself (.): {path}',
        git_err_invalid: 'Invalid managed directory (illegal characters): {path}',
        git_err_protected: 'A managed directory cannot point to the protected directory "{root}": {path}',
        git_err_server: '{message}',
        git_baseline_ask_new: 'Create repository and record baseline…',
        git_baseline_ask_existing: 'Record first baseline…',
        git_baseline_ask_empty: 'Create initial baseline commit…',
        git_baseline_title_new: 'Initialize repository and record the first baseline?',
        git_baseline_title_existing: 'Record the first baseline?',
        git_baseline_dir: 'Directory to initialize: {dir}',
        git_baseline_count: 'Files included in the baseline: {count}',
        git_baseline_exclusions: 'Never managed: ledger, employee materials (evidence, receipts, pending-delete/backups), orchestrator, archive, .git, Git记录.json and anything outside managed directories.',
        git_baseline_dirty: 'Include these managed changes in the baseline ({count})',
        git_baseline_dirty_hint: 'The managed paths contain uncommitted changes. You must explicitly tick the option above; dirty files outside managed paths and unrelated staged entries never enter this commit.',
        git_baseline_clean: 'Existing repository with clean managed paths: only record current HEAD; no new commit and no index changes.',
        git_baseline_cancel: 'Cancel',
        git_baseline_confirm_new: 'Confirm initialization and baseline',
        git_baseline_confirm_existing: 'Confirm current HEAD as baseline',
        git_baseline_confirm_dirty: 'Confirm these managed changes as baseline',
        git_baseline_loading: 'Reading initialization/baseline plan…',
        git_baseline_failed: 'First baseline failed: {reason}',
      },
    };

    const NS = 'p9-input-switch';

    /**
     * 角色 → 显示（纯函数，自查脚本直接调；`enabled` 只在员工窗用得上）：
     * orchestrator → { kind:'switch', on:true }  → 「开」
     * normal / unregistered → { kind:'switch', on:false } → 「关」（哪怕 enabled 是 true）
     * employee → { kind:'readonly', on:enabled } → 「汇报：开/关」
     */
    function displayOf(role, enabled) {
      const employee = role === 'employee';
      const on = employee ? enabled === true : role === 'orchestrator';
      return { kind: employee ? 'readonly' : 'switch', on, stateKey: on ? 'on' : 'off' };
    }

    /** 角色 → 一行文字（纯函数）：开 / 关 / 汇报：开 / 汇报：关。 */
    function displayText(role, enabled, t) {
      const shown = displayOf(role, enabled);
      return shown.kind === 'readonly'
        ? `${t('report')}：${t(shown.stateKey)}`
        : t(shown.stateKey);
    }

    /**
     * 点击该做什么（纯函数，自查脚本直接调）：
     * - 员工窗 → 'none'：一个请求都不发、不弹确认、不写任何文件（不看 enabled，也不看是不是在 继承 里）；
     * - 还没读出来 / 读失败 / 正在处理 → 'none'：失败态以前是可点的，点了会弹接管确认，这条已经封掉；
     * - 总控 → 'confirm'：只弹交出确认框（两颗按钮、没有任何设置项），点「交出总控」才真的交出去（P122）；
       * - 普通窗 / 未登记目录 → 'takeover'：先弹接管确认框，点「接管此工程」才发 takeover，取消零请求。
     * @param role orchestrator / employee / normal / unregistered
     * @param phase loading / ready / error
     * @param busy 正在发请求
     * @param on 当前显示是「开」还是「关」（只在 ready 且非员工时用得上）
       * @returns 'none' | 'confirm' | 'takeover'
     */
    function clickAction(role, phase, busy, on) {
      if (role === 'employee') return 'none';
      if (phase !== 'ready' || busy === true) return 'none';
      if (role === 'orchestrator') return 'confirm';
      return on === true ? 'none' : 'takeover';
    }

    /** CSS 双引号字符串里的转义：反斜杠、引号、控制字符（走十六进制转义，CSS 语法只认这种）。 */
    function cssStringEscape(value) {
      const text = typeof value === 'string' ? value : String(value);
      let out = '';
      for (const char of text) {
        const code = char.codePointAt(0);
        if (char === '\\') out += '\\\\';
        else if (char === '"') out += '\\"';
        else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(16)} `;
        else out += char;
      }
      return out;
    }

    /**
     * 名单 → CSS 文本（纯函数，自查脚本直接调）：
     * - 开关不是 `true`（含缺省/false）→ 空串；
     * - 名单为空 / 不是数组 → 空串；
     * - 每条 id 生成一条 `[data-row-key="session:<转义后的 id>"]{display:none!important}`，id 去重、空值跳过；
     * - 规则之间用换行分隔，条数 = 换行分隔后的行数（诊断口 `applied` 就数这个）。
     * @param ids 员工窗会话 id 数组（账本 `环节[].员工窗口`）
     * @param enabled 开关（op=get 回包 settings.hideWorkerRows；缺省即开）
     * @returns CSS 文本
     */
    function workerRowCss(ids, enabled) {
      if (enabled !== true) return '';
      const list = Array.isArray(ids) ? ids : [];
      const seen = new Set();
      const rules = [];
      for (const raw of list) {
        const id = typeof raw === 'string' ? raw.trim() : '';
        if (id === '' || seen.has(id)) continue;
        seen.add(id);
        rules.push(`[data-row-key="${ROW_KEY_SESSION_PREFIX}${cssStringEscape(id)}"]{display:none!important}`);
      }
      return rules.join('\n');
    }

    /**
     * P81：隐藏员工窗只认设置（op=get 回包的 settings.hideWorkerRows），不再读 cordis.patch.yml；
     * 读不到就按默认 true。「有这个键且为 false 才算关」与 P74 同一口径：
     * config 可能是 undefined（宿主没把 config 交给客户端），这时也必须开。
     * @param settings { hideWorkerRows?: boolean }
     * @returns 隐藏是否开启
     */
    function hideEnabled(settings) {
      return settings?.['hideWorkerRows'] !== false;
    }

    /**
     * P135：一条环节状态 → 侧栏该亮哪种点。
     * 绿＝已结束并通过（pass / conditional，P317 起有条件通过也算已通过）；
     * 红＝打回（reject）；蓝＝还没落成终态（已发 / 进行中 / 待验收 / 未发）；
     * 作废与空值不画点。与看板插件 `index.js` 的 `dotOfState()` 同一口径（两边各留一份，独立装载）。
     */
    function dotOfState(state) {
      const text = typeof state === 'string' ? state.trim() : '';
      if (text === 'pass' || text === 'conditional') return 'pass';
      if (text === 'reject') return 'reject';
      if (text === '' || text === '作废') return '';
      return 'run';
    }

    /**
     * P135：状态点那张样式表（纯函数，自查脚本直接调）。
     * 只认 `data-row-key="session:…"` 且带 `data-dsh-state-dot` 的行；三种颜色按属性值分。
     */
    function stateDotCss() {
      const row = `[data-row-key^="${ROW_KEY_SESSION_PREFIX}"]`;
      return [
        `${row}[${DOT_ATTR}]::before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:6px;vertical-align:middle;background:#6b7280}`,
        `${row}[${DOT_ATTR}="run"]::before{background:#2563eb}`,
        `${row}[${DOT_ATTR}="reject"]::before{background:#dc2626}`,
        `${row}[${DOT_ATTR}="pass"]::before{background:#1f9d55}`,
      ].join('\n');
    }

    /**
     * P135：把「会话 id → 点色」落到侧栏会话行上（与藏员工窗同一套定位）。
     * 只写属性、不碰行里的节点；点色为空（作废 / 不在账本里）就把属性去掉。
     * @param doc 真 document 或自查用的假 document
     * @param dots { [sessionId: string]: 'run'|'reject'|'pass' }
     * @returns {{ marked: number, rows: number }} 标了几行、找到几行
     */
    function applyStateDots(doc, dots) {
      const marks = dots !== null && typeof dots === 'object' ? dots : {};
      let marked = 0;
      if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return { marked, rows: 0 };
      let rows;
      try {
        rows = Array.from(doc.querySelectorAll(`[data-row-key^="${ROW_KEY_SESSION_PREFIX}"]`) ?? []);
      } catch {
        return { marked, rows: 0 };
      }
      for (const row of rows) {
        const key = attrOf(row, 'data-row-key');
        if (typeof key !== 'string') continue;
        const sessionId = key.slice(ROW_KEY_SESSION_PREFIX.length);
        const dot = typeof marks[sessionId] === 'string' ? marks[sessionId] : '';
        try {
          if (dot === '') {
            if (typeof row.removeAttribute === 'function') row.removeAttribute(DOT_ATTR);
          } else if (typeof row.setAttribute === 'function') {
            row.setAttribute(DOT_ATTR, dot);
            marked += 1;
          }
        } catch {
          // 行已经离开文档：这一行跳过
        }
      }
      return { marked, rows: rows.length };
    }

    /**
     * P135：看板回包 → `{ 会话 id: 点色 }`。只认 `sessions[]` 里的 sessionId 与状态，结构不对回空表（不抛）。
     * @param body `GET /api/p2-board?format=json` 的回包
     */
    function dotsFromBoard(body) {
      const out = {};
      const list = Array.isArray(body?.sessions) ? body.sessions : [];
      for (const item of list) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
        const id = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
        if (id === '') continue;
        const dot = dotOfState(item['状态']);
        if (dot !== '') out[id] = dot;
      }
      return out;
    }

    /**
     * P82：员工收工提醒只认设置里的 notifyOnWorkerIdle，缺省开（只有显式 false 才关，与隐藏同一口径）。
     * config 可能是 undefined（宿主没把 config 交给客户端），这时也必须开。
     * @param settings { notifyOnWorkerIdle?: boolean }
     * @returns 收工提醒是否开启
     */
    function notifyEnabled(settings) {
      return settings?.['notifyOnWorkerIdle'] !== false;
    }

    /** P84：自动交接阈值的允许值（0 = 关闭；P86 起六档 30/40/50/60/70/80）；面板下拉与归整共用这一份。 */
    const HANDOFF_PERCENT_CHOICES = [0, 30, 40, 50, 60, 70, 80];
    /** P86：面板里带「推荐」标记的那一档（只是文案，不参与判定）；P167：推荐档 40% → 50%，40% 仍合法可选但不带推荐标记。 */
    const HANDOFF_PERCENT_RECOMMENDED = 50;

    /**
     * P84：阈值归整，与服务端 handoffPercentOf 同一口径（客户端不能 import 宿主半侧，故各留一份）。
     * 数字或纯数字字符串里只有 0/30/40/50/60/70/80 合法；其余（35、55、90、"abc"、缺字段）一律 0。
     * @param value op=get 回包 settings.handoffAtContextPercent 或面板里选的值
     * @returns 0 | 30 | 40 | 50 | 60 | 70 | 80
     */
    function handoffPercentOf(value) {
      const number = typeof value === 'number'
        ? value
        : (typeof value === 'string' && /^-?\d+$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN);
      return HANDOFF_PERCENT_CHOICES.includes(number) ? number : 0;
    }

    /**
     * P81/P301：op=get 回包 → 设置值。缺一个就补内建默认（隐藏开、完全接管关、收工提醒开、自动交接关、容量 1）；
     * 回包里没有 settings（旧宿主 / 读失败）也回默认，界面不会因此空转。
     * @param value /api/p9-switch 的 get 回包
     * @returns {{ hideWorkerRows: boolean, fullAutopilot: boolean, notifyOnWorkerIdle: boolean, handoffAtContextPercent: number, allowParallelDispatch: boolean }}
     */
    function settingsOf(value) {
      const source = value !== null && typeof value === 'object'
        && value.settings !== null && typeof value.settings === 'object'
        ? value.settings
        : {};
      const capacity = capacityOfReply(value);
      return {
        hideWorkerRows: hideEnabled(source),
        fullAutopilot: source['fullAutopilot'] === true,
        notifyOnWorkerIdle: notifyEnabled(source),
        handoffAtContextPercent: handoffPercentOf(source['handoffAtContextPercent']),
        allowParallelDispatch: capacity.effective > 1,
        allowWorkerSkills: source['allowWorkerSkills'] === true,
        maxRunningWindows: capacity.effective,
        capacity,
        // P177：Git 四键只读这一处；gitAutoPush 永远按 false，界面也不给开启控件。
        gitEnabled: source['gitEnabled'] === true,
        gitManagedPaths: gitManagedPathsOf(source['gitManagedPaths']),
        gitMode: 'acceptance',
        gitAutoPush: false,
      };
    }

    /**
     * P301：客户端容量的兜底口径。优先用服务端回包 capacity（唯一有效容量），
     * 只有旧回包没有 capacity 时才按旧开关/上限镜像推断（生成常量块提供范围与缺省）。
     */
    function capacityOfReply(value) {
      const direct = value !== null && typeof value === 'object'
        ? (value.capacity !== null && typeof value.capacity === 'object'
          ? value.capacity
          : (value.settings !== null && typeof value.settings === 'object'
            && value.settings.capacity !== null && typeof value.settings.capacity === 'object'
            ? value.settings.capacity : null))
        : null;
      if (direct !== null && Number.isInteger(direct.effective)
        && direct.effective >= CAPACITY_MIN && direct.effective <= CAPACITY_MAX) {
        return {
          effective: direct.effective,
          source: typeof direct.source === 'string' ? direct.source : 'server',
          version: direct.version ?? null,
          rawCapacity: direct.rawCapacity,
          legacySwitch: direct.legacySwitch,
          notice: typeof direct.notice === 'string' && direct.notice !== '' ? direct.notice : null,
        };
      }
      const source = value !== null && typeof value === 'object' && value.settings !== null
        && typeof value.settings === 'object' ? value.settings : (value !== null && typeof value === 'object' ? value : {});
      let effective = NEW_INSTALL_CAPACITY;
      if (source.allowParallelDispatch === true) {
        effective = source.maxRunningWindows === undefined
          ? LEGACY_ENABLED_MISSING_LIMIT
          : runningLimitOf(source.maxRunningWindows);
      }
      return {
        effective,
        source: 'client-fallback',
        version: null,
        rawCapacity: source.maxRunningWindows,
        legacySwitch: source.allowParallelDispatch,
        notice: null,
      };
    }

    /**
     * P301：容量展示归整；整数 1–8 原样，其余回落新安装缺省 1。
     * @param value 服务端回包或面板里的容量值
     * @returns 1–8 的整数
     */
    function runningLimitOf(value) {
      const number = typeof value === 'number'
        ? value
        : (typeof value === 'string' && /^-?\d+$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN);
      return Number.isInteger(number) && number >= CAPACITY_MIN && number <= CAPACITY_MAX
        ? number : RUNNING_WINDOWS_DEFAULT;
    }

    /**
     * P177：Git 受管路径的受保护根（与服务端 git-settings.js 的 GIT_PROTECTED_ROOTS 同一口径）。
     * 客户端只管字面校验（与服务端 canonicalManagedPath 同一套规则），目录是否存在与仓库归属由服务端判定。
     */
    const GIT_PROTECTED_ROOTS = ['账本', '总控', '员工资料', '归档', '.git'];
    const gitSegmentKey = segment => String(segment).replace(/[. ]+$/u, '').normalize('NFC').toLowerCase();

    /**
     * P177：一条受管路径的字面校验 + 规范化（纯函数）。
     * @returns {{ ok:true, path:string } | { ok:false, code:string, path:string, root?:string }}
     */
    function checkGitPathLine(raw) {
      const text = String(raw ?? '').trim();
      if (text === '') return { ok: false, code: 'git_err_invalid', path: text };
      if (/^[A-Za-z]:/u.test(text) || text.startsWith('/') || text.startsWith('\\')) {
        return { ok: false, code: 'git_err_absolute', path: text };
      }
      if (text.includes('\0')) return { ok: false, code: 'git_err_invalid', path: text };
      const parts = text.replace(/\\/gu, '/').split('/');
      if (parts.some(part => part === '..')) return { ok: false, code: 'git_err_escape', path: text };
      const segments = parts.filter(part => part !== '' && part !== '.');
      if (segments.length === 0) return { ok: false, code: 'git_err_root', path: text };
      if (segments.some(segment => segment.includes(':'))) return { ok: false, code: 'git_err_invalid', path: text };
      const protectedKey = root => GIT_PROTECTED_ROOTS.map(gitSegmentKey).includes(gitSegmentKey(root));
      if (protectedKey(segments[0])) return { ok: false, code: 'git_err_protected', path: text, root: segments[0] };
      if (segments.some(segment => gitSegmentKey(segment) === '.git')) return { ok: false, code: 'git_err_protected', path: text, root: '.git' };
      return { ok: true, path: segments.join('/') };
    }

    /** P177：受管路径输入（每行一条）→ 规范化后的数组；空行忽略，相同路径去重保序。 */
    function gitPathsOfText(text) {
      const lines = String(typeof text === 'string' ? text : '').split(/\r?\n/u);
      const paths = [];
      for (const line of lines) {
        if (line.trim() === '') continue;
        const checked = checkGitPathLine(line);
        if (!checked.ok) return { ok: false, code: checked.code, path: checked.path, root: checked.root ?? '', paths: [] };
        if (!paths.includes(checked.path)) paths.push(checked.path);
      }
      return { ok: true, code: null, path: '', root: '', paths };
    }

    /** P177：读回包/文件里的 gitManagedPaths 归整（同服务端 managedPathsOf 口径）。 */
    function gitManagedPathsOf(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      for (const item of value) {
        if (typeof item !== 'string') continue;
        const text = item.trim().replace(/\\/gu, '/');
        if (text === '' || out.includes(text)) continue;
        out.push(text);
      }
      return out;
    }

    /** 受管路径文本 → 已选路径（只做空白与反斜杠归一，不做安全校验；用于候选勾选状态）。 */
    function gitSelectedPathsOf(text) {
      const lines = String(typeof text === 'string' ? text : '').split(/\r?\n/u);
      const out = [];
      for (const line of lines) {
        const item = line.trim().replace(/\\/gu, '/');
        if (item === '' || out.includes(item)) continue;
        out.push(item);
      }
      return out;
    }

    /**
     * 勾选/取消一个候选目录后的受管路径文本（纯函数）。
     * 候选顺序优先，其它手工路径按原顺序保留，最后以换行拼接。
     */
    function toggleGitCandidateSelection(text, candidatePath, checked, order) {
      const target = String(candidatePath ?? '').trim().replace(/\\/gu, '/');
      if (target === '') return String(typeof text === 'string' ? text : '');
      const lines = gitSelectedPathsOf(text);
      const selected = new Set(lines);
      if (checked === true) selected.add(target);
      else selected.delete(target);
      const result = [];
      for (const item of Array.isArray(order) ? order : []) {
        if (selected.has(item)) {
          result.push(item);
          selected.delete(item);
        }
      }
      for (const item of lines) {
        if (selected.has(item)) {
          result.push(item);
          selected.delete(item);
        }
      }
      for (const item of selected) result.push(item);
      return result.join('\n');
    }

    /** git-scan 回包的候选归整：只留结构完整的项，结构不对不抛。 */
    function gitScanCandidatesOf(value) {
      const source = value !== null && typeof value === 'object' ? value : {};
      const list = Array.isArray(source.candidates) ? source.candidates : [];
      const out = [];
      for (const item of list) {
        if (item === null || typeof item !== 'object') continue;
        const rel = typeof item.path === 'string' ? item.path.trim().replace(/\\/gu, '/') : '';
        if (rel === '') continue;
        out.push({
          path: rel,
          markers: Array.isArray(item.markers) ? item.markers.filter(entry => typeof entry === 'string' && entry !== '') : [],
          hasGit: item.hasGit === true,
          inGitRepo: item.inGitRepo === true,
          repoRoot: typeof item.repoRoot === 'string' ? item.repoRoot : null,
          repoName: typeof item.repoName === 'string' ? item.repoName : '',
          repoStatus: typeof item.repoStatus === 'string' ? item.repoStatus : (item.inGitRepo === true ? 'repo' : 'none'),
        });
      }
      return {
        candidates: out,
        truncated: source.truncated === true,
        message: typeof source.message === 'string' ? source.message : '',
        limits: source.limits !== null && typeof source.limits === 'object' ? source.limits : null,
      };
    }

    /**
     * P177：保存/确认/失焦时的面板校验（纯函数）。
     * 启用时至少一条；任何一行不合法都不通过 —— 调用方据此就地报错、不发接管或写设置请求。
     * @returns {{ ok:boolean, code:string|null, path:string, root:string, paths:string[] }}
     */
    function validateGitPanelInput(picked) {
      const enabled = picked?.['gitEnabled'] === true;
      const text = typeof picked?.['_gitPaths'] === 'string'
        ? picked['_gitPaths']
        : gitManagedPathsOf(picked?.['gitManagedPaths']).join('\n');
      const parsed = gitPathsOfText(text);
      if (!parsed.ok) return parsed;
      if (enabled && parsed.paths.length === 0) {
        return { ok: false, code: 'git_err_paths_required', path: '', root: '', paths: [] };
      }
      return parsed;
    }

    /** P177：校验错误对象 → 面板里的一句人话（文案取自 TEXT，{path}/{root} 替换实际内容）。 */
    function gitErrorText(t, error) {
      if (error === null || error === undefined) return '';
      const code = typeof error.code === 'string' ? error.code : 'git_err_invalid';
      return String(t(code))
        .replace('{path}', String(error.path ?? ''))
        .replace('{root}', String(error.root ?? ''))
        .replace('{message}', String(error.message ?? ''));
    }

    /**
     * P138：op=get / op=queue 回包 → 面板顶部那行「在跑 N / 排队 M（上限 L）」的数据。
     * 回包里没有 queue（旧宿主 / 读失败）就回 0 / 0 与缺省上限，面板照样画得出来。
     * @param value /api/p9-switch 的回包（op=get 的 value，或 op=queue 的整包）
     * @returns {{ running: number, queued: number, limit: number, timeout: number, tickets: Array }}
     */
    function queueInfoOf(value) {
      const source = value !== null && typeof value === 'object'
        && value.queue !== null && typeof value.queue === 'object'
        ? value.queue
        : (value !== null && typeof value === 'object' && Array.isArray(value.tickets) ? value : {});
      const count = (input) => (typeof input === 'number' && Number.isFinite(input) && input >= 0 ? Math.floor(input) : 0);
      const tickets = Array.isArray(source.tickets) ? source.tickets.filter(item => item !== null && typeof item === 'object') : [];
      return {
        running: count(source.running),
        queued: typeof source.queued === 'number' ? count(source.queued) : tickets.length,
        limit: runningLimitOf(source.limit),
        timeout: typeof source.timeout === 'number' && Number.isFinite(source.timeout) && source.timeout >= 0
          ? Math.floor(source.timeout)
          : DEFAULT_QUEUE_INFO.timeout,
        tickets,
      };
    }

    /** 设置对象里到底有没有 hideWorkerRows 这个键；体检自报用它证明设置有没有到手。 */
    function configSeenHideKey(settings) {
      return settings !== null && typeof settings === 'object'
        && Object.prototype.hasOwnProperty.call(settings, 'hideWorkerRows');
    }

    /** P125：模型下拉一个选项的值（provider + U+0001 + model）。 */
    function modelValueOf(provider, model) {
      return `${typeof provider === 'string' ? provider : ''}${MODEL_VALUE_SEP}${typeof model === 'string' ? model : ''}`;
    }

    /**
     * P125：把选项值拆回 {provider, model}。空串（「跟宿主默认」）→ 两段都空；
     * 没有分隔符的旧值按「整串是 model、provider 空」处理，不抛。
     * @param value 模型下拉的 value
     * @returns {{ provider: string, model: string }}
     */
    function parseModelValue(value) {
      const text = typeof value === 'string' ? value : '';
      const at = text.indexOf(MODEL_VALUE_SEP);
      if (at < 0) return { provider: '', model: text.trim() === '' ? '' : text };
      return { provider: text.slice(0, at), model: text.slice(at + 1) };
    }

    /**
     * P125：op=get 回包 → 员工默认模型三项。缺 defaults（旧宿主 / 读失败）或字段不是字符串一律空串，
     * 与宿主侧 modelDefaultsOf 同一口径（空串 = 跟宿主默认）。
     * @param value /api/p9-switch 的 get 回包
     * @returns {{ provider: string, model: string, reasoningEffort: string }}
     */
    function modelDefaultsOf(value) {
      const source = value !== null && typeof value === 'object'
        && value.defaults !== null && typeof value.defaults === 'object'
        ? value.defaults
        : {};
      const pick = key => (typeof source[key] === 'string' ? source[key].trim() : '');
      return { provider: pick('provider'), model: pick('model'), reasoningEffort: pick('reasoningEffort') };
    }

    /**
     * P125：op=get 回包 → 模型目录。每项归整成 {provider, model, reasoningEfforts}：
     * provider / model 是空串的丢掉，reasoningEfforts 不是数组就丢掉（面板按「没有档位信息」处理）。
     * 回包里没有 models（旧宿主 / 宿主读不到模型服务）→ 空数组，界面据此禁用两个下拉。
     * @param value /api/p9-switch 的 get 回包
     * @returns {Array<{provider: string, model: string, reasoningEfforts?: string[]}>}
     */
    function modelsOf(value) {
      const list = value !== null && typeof value === 'object' && Array.isArray(value.models) ? value.models : [];
      const catalog = [];
      for (const item of list) {
        if (item === null || typeof item !== 'object') continue;
        const provider = typeof item.provider === 'string' ? item.provider.trim() : '';
        const model = typeof item.model === 'string' ? item.model.trim() : '';
        if (provider === '' || model === '') continue;
        const efforts = Array.isArray(item.reasoningEfforts)
          ? item.reasoningEfforts.filter(effort => typeof effort === 'string' && effort.trim() !== '').map(effort => effort.trim())
          : [];
        catalog.push(efforts.length === 0 ? { provider, model } : { provider, model, reasoningEfforts: efforts });
      }
      return catalog;
    }

    /**
     * P125：模型目录 → 按 provider 分组的下拉选项（组顺序、组内顺序都照宿主给的顺序）。
     * @param models modelsOf 的结果
     * @returns {Array<{provider: string, models: string[]}>}
     */
    function modelGroupsOf(models) {
      const list = Array.isArray(models) ? models : [];
      const groups = [];
      const index = new Map();
      for (const item of list) {
        if (item === null || typeof item !== 'object') continue;
        const provider = typeof item.provider === 'string' ? item.provider : '';
        const model = typeof item.model === 'string' ? item.model : '';
        if (provider === '' || model === '') continue;
        let group = index.get(provider);
        if (group === undefined) {
          group = { provider, models: [] };
          index.set(provider, group);
          groups.push(group);
        }
        if (!group.models.includes(model)) group.models.push(model);
      }
      return groups;
    }

    /**
     * P125：某个模型能选的思考档。模型带了档位就用它自带的（顺序照宿主），
     * 没有档位信息就退回 off/low/medium/high 四档；没选模型（跟宿主默认）→ 空数组（下拉只剩「跟模型默认」）。
     * @param models modelsOf 的结果
     * @param provider 选中的 provider（空 = 没选模型）
     * @param model 选中的模型（空 = 没选模型）
     * @returns {string[]}
     */
    function effortsOfModel(models, provider, model) {
      if (typeof model !== 'string' || model === '') return [];
      const list = Array.isArray(models) ? models : [];
      const hit = list.find(item => item?.provider === provider && item?.model === model);
      const efforts = hit !== undefined && Array.isArray(hit.reasoningEfforts) ? hit.reasoningEfforts : [];
      return efforts.length === 0 ? [...MODEL_EFFORT_FALLBACK] : efforts;
    }

    /** 行键选择器：与 workerRowCss 生成的规则共用同一套转义，免得「写进规则的」与「量命中的」两套口径。 */
    function rowKeySelector(id) {
      return `[data-row-key="${ROW_KEY_SESSION_PREFIX}${cssStringEscape(id)}"]`;
    }

    /** 数一个选择器命中几行；假 document（自查桩）没有 querySelectorAll 时返回 0，不抛。 */
    function countSelector(doc, selector) {
      if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return 0;
      try {
        const nodes = doc.querySelectorAll(selector);
        return typeof nodes?.length === 'number' ? nodes.length : 0;
      } catch {
        return 0;
      }
    }

    /**
     * P157：把「展开其余 N 个会话」里的 N 换成「还没渲染出来的非员工会话数」。
     *
     * 宿主的 N 是「这一组还没渲染的总行数」（员工窗 + 非员工窗）；要减的是其中**尚未渲染的员工窗数**
     * （由 `unrenderedWorkersOfGroup` 从服务端整组 groups 数减去已渲染被藏行得到）。已经渲染出来的
     * 员工窗早已不在宿主的 hiddenCount 里，不能再减一次；整组 groups 更不能直接减 hiddenCount。
     *
     * 纯函数，只认文案里的第一段数字（宿主文案是 `sessions.expand` 的「展开其余 {n} 个会话」，
     * 英文 / 日文的数字位置不同，所以不写死位置，也不写死整句）；除数字外一个字都不动。
     * 算出来是 0 表示这一组没渲染的行全是员工窗、点开也看不到新的非员工 → zero:true，由调用方
     * 把按钮收起来，不留一句「展开其余 0 个会话」；只要还有非员工没渲染（next > 0）就绝不收起。
     * @param hostText 宿主原文（未被我们改过的那份）
     * @param unrenderedWorkers 这一组还没渲染出来的员工窗数
     * @returns {{ text: string, zero: boolean, matched: boolean }}
     */
    function adjustExpandText(hostText, unrenderedWorkers) {
      const text = typeof hostText === 'string' ? hostText : '';
      const match = /\d+/u.exec(text);
      if (match === null) return { text, zero: false, matched: false };
      const total = Number(match[0]);
      const skipped = Math.max(0, Math.floor(Number(unrenderedWorkers) || 0));
      const next = Math.max(0, total - skipped);
      if (!Number.isFinite(next) || next === total) return { text, zero: next === 0, matched: true };
      return {
        text: `${text.slice(0, match.index)}${next}${text.slice(match.index + match[0].length)}`,
        zero: next === 0,
        matched: true,
      };
    }

    /**
     * P118：服务端给的分组计数 —— `groups: { "<工作区 id>": 该组被藏的员工窗数 }`。
     * 只收「键非空、值是正整数」的条目；不是对象 / 值不是正数的一律丢掉。
     * 读不到（老服务端、工作区文件缺失、坏 JSON）就是空对象，客户端按「这一组没数」退回 P117 口径。
     */
    function normalizeGroups(groups) {
      const out = {};
      if (groups === null || groups === undefined || typeof groups !== 'object' || Array.isArray(groups)) return out;
      for (const [key, value] of Object.entries(groups)) {
        if (typeof key !== 'string' || key === '') continue;
        const count = Math.floor(Number(value));
        if (!Number.isFinite(count) || count <= 0) continue;
        out[key] = count;
      }
      return out;
    }

    /**
     * P155：服务端给的名单来源计数 —— `sources: { 账本, 读不到身份, 非员工 }`。
     * 老服务端只给 `账本`，其余两项按 0 落；非数字 / 负数按 0。这份计数随自报进 侧栏隐藏.jsonl，
     * 「这一轮有几条因读不到身份被放行」在日志里看得见。
     */
    function normalizeSources(sources) {
      const src = sources !== null && sources !== undefined && typeof sources === 'object' && !Array.isArray(sources)
        ? sources
        : {};
      const count = value => {
        const next = Math.floor(Number(value));
        return Number.isFinite(next) && next > 0 ? next : 0;
      };
      return {
        账本: count(src['账本']),
        读不到身份: count(src['读不到身份']),
        非员工: count(src['非员工']),
      };
    }

    /** P118：一颗溢出按钮的组键（`overflow:<工作区 id>` → `<工作区 id>`）；不是溢出按钮回 ''。 */
    function overflowGroupKey(button) {
      const key = attrOf(button, 'data-row-key');
      if (typeof key !== 'string' || !key.startsWith(ROW_KEY_OVERFLOW_PREFIX)) return '';
      return key.slice(ROW_KEY_OVERFLOW_PREFIX.length);
    }

    /**
     * P157（前身 P118 的 hiddenRowsOfGroup）：这一组**还没渲染出来**的员工窗有几扇——也就是该从宿主
     * hiddenCount 里减掉的数。
     *
     * `groups[key]` 是服务端按 workspace.json 数出来的整组被藏员工窗数（已渲染的、没渲染的都在内）；
     * `renderedHidden` 是页面上已经渲染、且命中隐藏名单的行数。两者相减就是还藏在宿主水位线后面的
     * 员工窗数：折叠时 renderedHidden=0 → 整组数；全展开后 renderedHidden≥groups → 0。
     * 已渲染的那批早就被宿主从 hiddenCount 里排除了，不再减；groups 缺失时记 0，文案保持宿主原数。
     */
    function unrenderedWorkersOfGroup(groups, button, renderedHidden) {
      const rendered = Math.max(0, Math.floor(Number(renderedHidden) || 0));
      const key = overflowGroupKey(button);
      const counted = key === '' ? 0 : Math.floor(Number(groups?.[key]) || 0);
      return Math.max(0, (counted > 0 ? counted : 0) - rendered);
    }

    /**
     * P157：一颗溢出按钮当前的数字口径与水位数（纯函数）。
     * - hostHidden：宿主原文里的 N（这一组还没渲染的总行数）；
     * - remainingNonworkers：还没渲染的非员工数 = N − 尚未渲染的员工窗数，按钮上写的就是它；
     * - totalNonworkers：整组非员工总数 = 已渲染可见的非员工 + remainingNonworkers；
     * - target：默认一屏该露出的非员工数 = min(HOST_WATERMARK_BASE, totalNonworkers)；
     * - shouldExpand：可见非员工不到 target、且还有非员工没渲染 → 该替用户点一次宿主按钮。
     * 文案没有数字（宿主已全部展开写「收起」）时 matched=false，什么都不该做。
     * @param hostText 宿主原文
     * @param visibleNonworkers 已渲染且没被我们藏掉的会话行数
     * @param unrenderedWorkers 尚未渲染的员工窗数（unrenderedWorkersOfGroup 的结果）
     */
    function overflowNumbersOf(hostText, visibleNonworkers, unrenderedWorkers) {
      const text = typeof hostText === 'string' ? hostText : '';
      const match = /\d+/u.exec(text);
      const visible = Math.max(0, Math.floor(Number(visibleNonworkers) || 0));
      const unrendered = Math.max(0, Math.floor(Number(unrenderedWorkers) || 0));
      if (match === null) {
        const total = visible;
        return {
          matched: false,
          hostHidden: 0,
          unrenderedWorkers: unrendered,
          visibleNonworkers: visible,
          remainingNonworkers: 0,
          totalNonworkers: total,
          target: Math.min(HOST_WATERMARK_BASE, total),
          shouldExpand: false,
        };
      }
      const hostHidden = Number(match[0]);
      const remaining = Math.max(0, hostHidden - unrendered);
      const total = visible + remaining;
      const target = Math.min(HOST_WATERMARK_BASE, total);
      return {
        matched: true,
        hostHidden,
        unrenderedWorkers: unrendered,
        visibleNonworkers: visible,
        remainingNonworkers: remaining,
        totalNonworkers: total,
        target,
        shouldExpand: hostHidden > 0 && remaining > 0 && visible < target,
      };
    }

    /** 读一个属性：优先 getAttribute，退回 attributes 表（两种节点都能读）。 */
    function attrOf(node, name) {
      if (node === null || node === undefined) return null;
      if (typeof node.getAttribute === 'function') {
        const value = node.getAttribute(name);
        return typeof value === 'string' ? value : null;
      }
      const attrs = node.attributes;
      const raw = attrs !== null && attrs !== undefined && typeof attrs === 'object' ? attrs[name] : undefined;
      return typeof raw === 'string' ? raw : null;
    }

    /** 读节点文字：只认 textContent 字符串（按钮里只有一句文案）。 */
    function textOfNode(node) {
      if (node === null || node === undefined) return '';
      return typeof node.textContent === 'string' ? node.textContent : '';
    }

    /**
     * P117：一行会话属于哪颗「展开其余 N 个会话」按钮——从行往上找，最近的、直接子节点里有
     * `data-row-key="overflow:…"` 的那个祖先就是它所在的分组（子工作区自己的分组先命中，
     * 所以嵌套分组不会把子组的行算到父组头上）。
     * @param row 会话行（`data-row-key="session:…"`）
     * @returns 那颗按钮节点；这一组没有溢出按钮就 null
     */
    function owningOverflowButton(row) {
      let node = row?.parentNode ?? null;
      for (let depth = 0; node !== null && node !== undefined && depth < 80; depth += 1) {
        const children = node.children;
        if (children !== null && children !== undefined && typeof children.length === 'number') {
          for (let index = 0; index < children.length; index += 1) {
            const key = attrOf(children[index], 'data-row-key');
            if (typeof key === 'string' && key.startsWith(ROW_KEY_OVERFLOW_PREFIX)) return children[index];
          }
        }
        node = node.parentNode ?? null;
      }
      return null;
    }

    /**
     * P157：按溢出按钮分组数页面上**已经渲染**的会话行——按钮 → { rendered, hidden }。
     * rendered = 这一组当前渲染出来的会话行总数（宿主水位线内的行）；hidden = 其中命中隐藏名单的行数。
     * 还没被宿主渲染的行不在页面上，数不到；它们的员工窗数由服务端 groups 补足（见 unrenderedWorkersOfGroup）。
     * @param doc 假 document 或真 document
     * @param hiddenKeys 被藏的行键集合（`session:<会话 id>`）；可为空集合
     * @returns Map<按钮节点, { rendered: number, hidden: number }>
     */
    function countRowsByOverflow(doc, hiddenKeys) {
      const counts = new Map();
      if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return counts;
      const canHide = hiddenKeys !== null && hiddenKeys !== undefined && typeof hiddenKeys.has === 'function';
      let rows;
      try {
        rows = Array.from(doc.querySelectorAll(`[data-row-key^="${ROW_KEY_SESSION_PREFIX}"]`) ?? []);
      } catch {
        return counts;
      }
      for (const row of rows) {
        const key = attrOf(row, 'data-row-key');
        if (typeof key !== 'string' || !key.startsWith(ROW_KEY_SESSION_PREFIX)) continue;
        const button = owningOverflowButton(row);
        if (button === null) continue;
        const entry = counts.get(button) ?? { rendered: 0, hidden: 0 };
        entry.rendered += 1;
        if (canHide && hiddenKeys.has(key) === true) entry.hidden += 1;
        counts.set(button, entry);
      }
      return counts;
    }

    /**
     * P117/P157：只回「每组渲染出来又被我们藏掉的会话行数」——按钮 → 行数（countRowsByOverflow 的切片）。
     * @param doc 假 document 或真 document
     * @param hiddenKeys 被藏的行键集合（`session:<会话 id>`）
     * @returns Map<按钮节点, 行数>
     */
    function countHiddenRowsByOverflow(doc, hiddenKeys) {
      const counts = new Map();
      if (hiddenKeys === null || hiddenKeys === undefined || typeof hiddenKeys.has !== 'function') return counts;
      if (hiddenKeys.size === 0) return counts;
      for (const [button, entry] of countRowsByOverflow(doc, hiddenKeys)) {
        if (entry.hidden > 0) counts.set(button, entry.hidden);
      }
      return counts;
    }

    /** P117：收起 / 放开一颗按钮（只动 inline display，记下宿主原来的那个值）。 */
    function setButtonVisible(button, record, visible) {
      const style = button?.style;
      if (style === null || style === undefined || typeof style !== 'object') return;
      if (record.display === null || record.display === undefined) {
        record.display = typeof style.display === 'string' ? style.display : '';
      }
      const want = visible === true ? (record.display === 'none' ? '' : record.display) : 'none';
      if (style.display !== want) style.display = want;
    }

    /**
     * P117/P157：给一颗按钮算一次文案并落到页面上。
     *
     * 原文备份：`record.hostText` 只存宿主写的那份文案。宿主每次重渲染都会把 textContent 改回自己的句子，
     * 所以每轮先比对「上次写进去的」与「现在页面上的」——不一样就说明宿主刚重写过，重新取原文，
     * 不把数字写死，也不会在宿主原文上叠着改。P157 再补一条凭据：宿主点一次会同时改渲染行数，
     * 若渲染行数变了，即使新原文碰巧和上次改写的文案同字，也认定是宿主刚重写过、以当前文字为原文。
     * 数字（remainingNonworkers）> 0 时只改文案、按钮保持可见；只有算出来是 0 才收起按钮。
     * @param unrenderedWorkers 尚未渲染的员工窗数（要减的数）
     * @param renderedRows 这一组当前渲染出来的会话行数（判断宿主是否刚重渲染）
     * @returns {{ patched: boolean, hiddenButton: boolean, hostText: string, collapsed: boolean }}
     */
    function applyOverflowCount(button, record, unrenderedWorkers, active, renderedRows) {
      const current = textOfNode(button);
      const renderedNow = Number.isFinite(Number(renderedRows)) ? Math.max(0, Math.floor(Number(renderedRows))) : null;
      const rowsChanged = renderedNow !== null && record.patchedRendered !== null && record.patchedRendered !== undefined
        && record.patchedRendered !== renderedNow;
      if (record.patched !== null && (current !== record.patched || rowsChanged === true)) record.patched = null;
      if (record.patched === null) {
        record.hostText = current;
        record.hostRendered = renderedNow;
      }
      const hostText = typeof record.hostText === 'string' ? record.hostText : current;
      const collapsed = attrOf(button, 'aria-expanded') === 'true';
      const plan = active === true && collapsed !== true
        ? adjustExpandText(hostText, unrenderedWorkers)
        : { text: hostText, zero: false, matched: false };
      const hiddenButton = plan.matched === true && plan.zero === true;
      setButtonVisible(button, record, hiddenButton !== true);
      // 收起按钮时把文案还原成宿主原文（不把「0 个会话」留在页面上），放回来时再算。
      const nextText = hiddenButton === true ? hostText : plan.text;
      if (nextText !== current) {
        try {
          button.textContent = nextText;
        } catch {
          // 文案写不进去（节点已离开文档）就算这轮没改，下一轮重新取原文
        }
      }
      record.patched = nextText !== hostText ? nextText : null;
      record.patchedRendered = record.patched !== null ? renderedNow : null;
      return { patched: record.patched !== null, hiddenButton, hostText, collapsed };
    }

    /** P117：把一颗按钮还原成宿主原样（原文案 + 原来的 display）。 */
    function restoreOverflowButton(button, record) {
      if (button === null || button === undefined || record === null || record === undefined) return;
      const hostText = typeof record.hostText === 'string' ? record.hostText : null;
      if (hostText !== null && textOfNode(button) !== hostText) {
        try {
          button.textContent = hostText;
        } catch {
          // 节点已经不在页面上，不用还原
        }
      }
      setButtonVisible(button, record, true);
      record.patched = null;
      record.patchedRendered = null;
      record.autoClickSignature = null;
    }

    /**
     * 体检：名单前 limit 个 id 各命中几行，再给全量合计数（同一套选择器）。
     * @returns { total:number, sample:[{id, hits}] }
     */
    function measureHits(doc, ids, limit = 3) {
      const list = Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id !== '') : [];
      const sample = list.slice(0, Math.max(0, limit)).map(id => ({ id, hits: countSelector(doc, rowKeySelector(id)) }));
      const total = list.reduce((sum, id) => sum + countSelector(doc, rowKeySelector(id)), 0);
      return { total, sample };
    }

    /** 页面上前几个 [data-row-key] 的实际值（诊断「行到底渲染成什么键」）。 */
    function sampleRowKeys(doc, limit = 3) {
      if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return [];
      let nodes;
      try {
        nodes = doc.querySelectorAll('[data-row-key]');
      } catch {
        return [];
      }
      const out = [];
      const size = typeof nodes?.length === 'number' ? nodes.length : 0;
      for (let index = 0; index < size && out.length < limit; index += 1) {
        const node = nodes[index];
        const value = node !== null && node !== undefined && typeof node.getAttribute === 'function'
          ? node.getAttribute('data-row-key')
          : null;
        if (typeof value === 'string' && value !== '') out.push(value);
      }
      return out;
    }

    /**
     * 自报正文（纯函数）：发单点名的键一个不少，缺省值都填好，日志行不会缺字段。
     * matched = 全量命中行数；matchedSample = 名单前 3 个 id 各自命中数（发单要求「各算 + 合计」两样都有）。
     * P155：sources 原样带上服务端的名单来源计数（含「读不到身份」），count 与名单条数一致。
     */
    function buildHideReport(input) {
      const src = input !== null && typeof input === 'object' ? input : {};
      const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
      return {
        at: typeof src.at === 'string' && src.at !== '' ? src.at : new Date().toISOString(),
        url: typeof src.url === 'string' ? src.url : '',
        builtAt: typeof src.builtAt === 'string' ? src.builtAt : '',
        enabled: src.enabled === true,
        configSeen: src.configSeen === true,
        fetchStatus: number(src.fetchStatus),
        count: number(src.count),
        applied: number(src.applied),
        matched: number(src.matched),
        matchedSample: Array.isArray(src.matchedSample)
          ? src.matchedSample.slice(0, 3).map(item => ({ id: typeof item?.id === 'string' ? item.id : '', hits: number(item?.hits) }))
          : [],
        styleInjected: src.styleInjected === true,
        rowKeysSample: Array.isArray(src.rowKeysSample)
          ? src.rowKeysSample.slice(0, 3).filter(value => typeof value === 'string')
          : [],
        /** P155：服务端名单来源计数（账本 / 读不到身份 / 非员工），老服务端没给就全 0。 */
        sources: normalizeSources(src.sources),
        err: src.err === null || src.err === undefined || src.err === '' ? null : String(src.err),
      };
    }

    /**
     * 上报一次；任何失败（网络、HTTP 非 2xx、fetch 被环境删掉）都收成 {ok:false, err}，
     * 绝不 throw、绝不 reject：页面不能因为一次体检把界面弄崩。
     * @param body buildHideReport() 的结果
     * @param options 自查可注入 { fetch }；缺省用全局 fetch
     */
    async function sendHideReport(body, options) {
      const settings = options !== null && typeof options === 'object' ? options : {};
      const send = typeof settings.fetch === 'function'
        ? settings.fetch
        : (typeof fetch === 'function' ? fetch : null);
      if (send === null) return { ok: false, status: 0, err: 'fetch 不可用' };
      try {
        const response = await send(`${CHANNEL}/${REPORT_ENDPOINT}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          cache: 'no-store',
          credentials: 'same-origin',
          keepalive: true,
        });
        const status = typeof response?.status === 'number' ? response.status : 0;
        if (response === null || response === undefined || response.ok !== true) {
          return { ok: false, status, err: `HTTP ${status}` };
        }
        return { ok: true, status, err: null };
      } catch (error) {
        return { ok: false, status: 0, err: error instanceof Error ? error.message : String(error) };
      }
    }

    /** 通道调用：统一成 { ok, value } / { ok:false, message }。 */
    async function call(ctx, op, payload) {
      try {
        const result = await ctx.connection.rpc.call(CHANNEL, ENDPOINT, { op, ...payload });
        if (result.ok === true) return { ok: true, value: result.value };
        return { ok: false, code: typeof result?.error?.code === 'string' ? result.error.code : null, message: `${result.error.code}: ${result.error.message}` };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    }

    /** 读取重试间隔（毫秒）：第一次失败后等 500，再 1s、2s、4s、8s；共 6 次尝试，最长约 15.5 秒。 */
    const READ_RETRY_DELAYS = [500, 1000, 2000, 4000, 8000];

    /**
     * 读一次；失败就按 READ_RETRY_DELAYS 退避重试，期间调用方一直停在 `loading`（显示「读取中…」）。
     * 宿主刚起来时路由与会话头都可能还没就位，第一次几乎必然失败——所以别在第一次失败就刷红。
     * `options.call` / `options.sleep` / `options.delays` 只给自查脚本注入假实现用，界面走缺省。
     * @returns {Promise<{ok:true, value:any, attempts:number}|{ok:false, message:string, attempts:number}>}
     */
    async function readWithRetry(ctx, sessionId, options) {
      const settings = options !== null && typeof options === 'object' ? options : {};
      const invoke = typeof settings.call === 'function'
        ? settings.call
        : (op, payload) => call(ctx, op, payload);
      const sleep = typeof settings.sleep === 'function'
        ? settings.sleep
        : ms => new Promise(resolve => setTimeout(resolve, ms));
      const delays = Array.isArray(settings.delays) ? settings.delays : READ_RETRY_DELAYS;
      let attempts = 0;
      let last = null;
      for (let index = 0; index <= delays.length; index += 1) {
        if (index > 0) await sleep(delays[index - 1]);
        attempts += 1;
        last = await invoke('get', { sessionId });
        if (last !== null && last !== undefined && last.ok === true) {
          return { ok: true, value: last.value, attempts };
        }
      }
      const message = last !== null && last !== undefined && typeof last.message === 'string' && last.message !== ''
        ? last.message
        : '读取请求没有回包（原因未给出）';
      return { ok: false, message, attempts };
    }

    /**
     * P122：交出总控确认框——一个问题、一句后果、两颗按钮（「取消」「交出总控」）。
     * 与设置面板是两张卡：这里一个设置项都不放（复选框、下拉、说明文字都不出现），确认也不写设置文件。
     * 「取消」只关卡片（onCancel 由调用方实现），一个请求都不发；「交出总控」才走 release。
     * 与设置面板一样 portal 到 document.body（理由见文件头：composer.dock 会兜住 fixed 定位）。
     * @param title 「交出总控？」
     * @param body 一句后果
     * @param busy 正在发请求（两颗按钮一起禁用，文案换成「处理中」）
     * @param onCancel 关掉卡片
     * @param onConfirm 真的交出去
     */
    function ReleaseConfirm({
      title, body, busy, onCancel, onConfirm, t, confirmText, mode,
    }) {
      const takeoverMode = mode === 'takeover';
      const overlay = h('div', {
        'data-p9-takeover-ask': '',
        ...(takeoverMode ? { 'data-p9-takeover-confirm': '' } : { 'data-p9-release-confirm': '' }),
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(17,24,39,0.42)',
        },
      },
      h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        style: {
          width: 'min(360px, 92vw)',
          padding: '18px 18px 14px',
          borderRadius: '12px',
          background: '#ffffff',
          boxShadow: '0 24px 70px rgba(0,0,0,0.38)',
          color: '#111827',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        },
      },
      h('b', { style: { fontSize: '14px' } }, title),
      h('div', {
        'data-p9-release-body': '',
        style: { fontSize: '12px', lineHeight: '1.6', color: '#6b7280' },
      }, body),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' } },
      h('button', {
        type: 'button',
        'data-p9-ask-cancel': '',
        disabled: busy,
        onClick: onCancel,
        style: {
          height: '30px',
          padding: '0 14px',
          border: '1px solid #d1d5db',
          borderRadius: '8px',
          background: '#fff',
          color: '#111827',
          fontSize: '13px',
          cursor: busy ? 'default' : 'pointer',
        },
      }, t('cancel')),
      h('button', {
        type: 'button',
        'data-p9-ask-confirm': '',
        disabled: busy,
        onClick: onConfirm,
        style: {
          height: '30px',
          padding: '0 14px',
          border: 'none',
          borderRadius: '8px',
          background: busy ? 'rgba(47,124,246,0.6)' : '#2f7cf6',
          color: '#fff',
          fontSize: '13px',
          cursor: busy ? 'default' : 'pointer',
        },
      }, busy ? t('busy') : (typeof confirmText === 'string' && confirmText !== '' ? confirmText : t('release'))))));

      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') {
        return ReactDOM.createPortal(overlay, document.body);
      }
      return overlay;
    }

    // =====================================================================================
    // P202：常驻 DSH 设置页（settings.section）+ 写设置校验 + 即时同步
    // =====================================================================================

    /** 从 root-scope 的 useSessions 选择器取当前主视图会话 id（与原生 SettingsRoot 同口径）。 */
    function selectCurrentSessionId(state) {
      const byId = state !== null && typeof state === 'object' ? state.byId : null;
      if (byId === null || typeof byId !== 'object') return '';
      const main = Object.values(byId).find(item => (item?.retainedBy?.mainView ?? 0) > 0);
      return typeof main?.id === 'string' ? main.id : '';
    }

    /** op=get / op=settings 回包 → 设置页草稿（所有项都带当前值，缺省与服务端同一口径）。 */
    function settingsDraftOf(value) {
      const source = value !== null && typeof value === 'object'
        && value.settings !== null && typeof value.settings === 'object' ? value.settings : {};
      const defaults = value !== null && typeof value === 'object'
        && value.defaults !== null && typeof value.defaults === 'object' ? value.defaults : {};
      const pick = key => (typeof defaults[key] === 'string' ? defaults[key].trim() : '');
      const paths = gitManagedPathsOf(source.gitManagedPaths);
      const capacity = capacityOfReply(value);
      return {
        hideWorkerRows: source.hideWorkerRows !== false,
        fullAutopilot: source.fullAutopilot === true,
        notifyOnWorkerIdle: source.notifyOnWorkerIdle !== false,
        handoffAtContextPercent: String(handoffPercentOf(source.handoffAtContextPercent)),
        allowParallelDispatch: capacity.effective > 1,
        allowWorkerSkills: source.allowWorkerSkills === true,
        maxRunningWindows: String(capacity.effective),
        defaultProvider: pick('provider'),
        defaultModel: pick('model'),
        defaultReasoningEffort: pick('reasoningEffort'),
        gitEnabled: source.gitEnabled === true,
        gitManagedPaths: paths,
        _gitPaths: typeof source._gitPaths === 'string' ? source._gitPaths : paths.join('\n'),
        _gitAsk: null,
        _gitConfirmed: false,
        _gitIncludeDirty: false,
        _gitScan: null,
        _gitManualOpen: false,
        _capacityTouched: false,
        _corruptConfirmed: false,
      };
    }

    /** 已保存值 → 完整写入载荷（全部 13 个键；固定项也明确带上）。仅用于比较“有没有改动”和初始化基线。 */
    function settingsPayloadOfValue(value) {
      const draft = settingsDraftOf(value);
      return {
        hideWorkerRows: draft.hideWorkerRows === true,
        fullAutopilot: draft.fullAutopilot === true,
        notifyOnWorkerIdle: draft.notifyOnWorkerIdle === true,
        handoffAtContextPercent: handoffPercentOf(draft.handoffAtContextPercent),
        allowParallelDispatch: runningLimitOf(draft.maxRunningWindows) > 1,
        allowWorkerSkills: draft.allowWorkerSkills === true,
        maxRunningWindows: runningLimitOf(draft.maxRunningWindows),
        defaultProvider: draft.defaultProvider,
        defaultModel: draft.defaultModel,
        defaultReasoningEffort: draft.defaultReasoningEffort,
        gitEnabled: draft.gitEnabled === true,
        gitManagedPaths: gitManagedPathsOf(draft.gitManagedPaths),
        gitMode: 'acceptance',
        gitAutoPush: false,
      };
    }

    /**
     * 设置页草稿校验（纯函数，保存与就地提示共用）：非法值不归整成默认、不静默丢。
     * @returns {{ ok:boolean, errors:Object<string,string>, gitError:object|null, settings:object }}
     */
    function validateSettingsDraft(draft, models, translate) {
      const source = draft !== null && typeof draft === 'object' ? draft : {};
      const tr = typeof translate === 'function' ? translate : key => TEXT.zh[key] ?? key;
      const errors = {};
      const runningText = typeof source.maxRunningWindows === 'number'
        ? String(source.maxRunningWindows) : String(source.maxRunningWindows ?? '').trim();
      const runningNumber = /^\d+$/u.test(runningText) ? Number(runningText) : Number.NaN;
      const runningOk = Number.isInteger(runningNumber) && RUNNING_WINDOWS_CHOICES.includes(runningNumber);
      if (!runningOk) errors.maxRunningWindows = String(tr('setting_running_error'));
      const percentText = typeof source.handoffAtContextPercent === 'number'
        ? String(source.handoffAtContextPercent) : String(source.handoffAtContextPercent ?? '').trim();
      const percentNumber = /^-?\d+$/u.test(percentText) ? Number(percentText) : Number.NaN;
      const percentOk = HANDOFF_PERCENT_CHOICES.includes(percentNumber);
      if (!percentOk) errors.handoffAtContextPercent = String(tr('setting_handoff_error'));
      const provider = typeof source.defaultProvider === 'string' ? source.defaultProvider.trim() : '';
      const model = typeof source.defaultModel === 'string' ? source.defaultModel.trim() : '';
      const effort = typeof source.defaultReasoningEffort === 'string' ? source.defaultReasoningEffort.trim() : '';
      const catalog = Array.isArray(models) ? models : [];
      if ((provider === '') !== (model === '')) {
        errors.defaultModel = String(tr('setting_model_pair_error'));
      } else if (model !== '') {
        if (catalog.length > 0) {
          const hit = catalog.find(item => item?.provider === provider && item?.model === model);
          if (hit === undefined) {
            errors.defaultModel = String(tr('setting_model_invalid')).replace('{provider}', provider).replace('{model}', model);
          } else {
            const efforts = Array.isArray(hit.reasoningEfforts) && hit.reasoningEfforts.length > 0
              ? hit.reasoningEfforts : [...MODEL_EFFORT_FALLBACK];
            if (effort !== '' && !efforts.includes(effort)) {
              errors.defaultReasoningEffort = String(tr('setting_effort_invalid')).replace('{effort}', effort);
            }
          }
        }
      } else if (effort !== '') {
        errors.defaultReasoningEffort = String(tr('setting_effort_requires_model'));
      }
      const gitCheck = validateGitPanelInput(source);
      if (!gitCheck.ok) errors.gitManagedPaths = gitErrorText(tr, gitCheck);
      const settings = {
        hideWorkerRows: source.hideWorkerRows !== false,
        fullAutopilot: source.fullAutopilot === true,
        notifyOnWorkerIdle: source.notifyOnWorkerIdle !== false,
        handoffAtContextPercent: percentOk ? percentNumber : handoffPercentOf(source.handoffAtContextPercent),
        allowParallelDispatch: runningOk ? runningNumber > 1 : false,
        allowWorkerSkills: source.allowWorkerSkills === true,
        maxRunningWindows: runningOk ? runningNumber : runningLimitOf(source.maxRunningWindows),
        defaultProvider: provider,
        defaultModel: model,
        defaultReasoningEffort: effort,
        gitEnabled: source.gitEnabled === true,
        gitManagedPaths: gitCheck.ok ? gitCheck.paths : gitManagedPathsOf(source.gitManagedPaths),
        gitMode: 'acceptance',
        gitAutoPush: false,
      };
      return { ok: Object.keys(errors).length === 0, errors, gitError: gitCheck.ok ? null : gitCheck, settings };
    }

    function emitWindowEvent(win, type, detail) {
      if (win === null || win === undefined || typeof win.dispatchEvent !== 'function') return;
      let event = null;
      try {
        const Ctor = typeof win.CustomEvent === 'function' ? win.CustomEvent : (typeof CustomEvent === 'function' ? CustomEvent : null);
        event = Ctor !== null ? new Ctor(type, { detail }) : { type, detail };
      } catch {
        event = { type, detail };
      }
      try { win.dispatchEvent(event); } catch { /* 事件只是加速刷新，失败仍有轮询兜底 */ }
    }

    /** 设置值推给当前页面的显示层（侧栏隐藏 / 收工提醒）；员工窗只拿显示所需值，不写文件。 */
    function applySettingsToWindow(win, settings, capacity = null) {
      if (win === null || win === undefined) return null;
      const ui = settingsOf(capacity === null ? { settings } : { settings, capacity });
      try { win.__dshHideWorkers?.setSettings?.(ui); } catch { /* 显示层不可用不影响设置保存 */ }
      try { win.__dshWorkerIdleToasts?.setSettings?.(ui); } catch { /* 同上 */ }
      return ui;
    }

    /** 保存成功后的广播：当前窗口立即更新，其它窗口收 storage 事件；收不到的由 5 秒轮询兜底。 */
    function publishSettingsChanged(win, settings, capacity = null) {
      const ui = applySettingsToWindow(win, settings, capacity);
      if (ui === null) return null;
      emitWindowEvent(win, SETTINGS_EVENT, { settings: ui });
      try {
        win.localStorage?.setItem(SETTINGS_SYNC_KEY, JSON.stringify({ at: Date.now(), settings: ui }));
      } catch { /* 隐身模式 / 存储禁用时仍有同源窗口轮询 */ }
      return ui;
    }

    /** window 事件或 storage 事件 → 规整后的界面设置；不是设置同步事件回 null。 */
    function settingsFromSyncEvent(event) {
      if (event === null || typeof event !== 'object') return null;
      if (event.type === 'storage') {
        if (event.key !== SETTINGS_SYNC_KEY || typeof event.newValue !== 'string') return null;
        try {
          const parsed = JSON.parse(event.newValue);
          return parsed?.settings !== null && typeof parsed?.settings === 'object' ? settingsOf({ settings: parsed.settings }) : null;
        } catch {
          return null;
        }
      }
      const detail = event.detail;
      const source = detail !== null && typeof detail === 'object'
        ? (detail.settings !== null && typeof detail.settings === 'object' ? detail.settings : detail)
        : null;
      return source !== null && typeof source === 'object' ? settingsOf({ settings: source }) : null;
    }

    /** 设置分区的页面实例记录（与 dock 记录分开；热重载换令牌后重新注册）。 */
    function settingsSectionHolder(win) {
      const make = () => ({
        token: MODULE_TOKEN,
        slotRequested: false,
        registered: false,
        component: null,
        ctx: null,
        text: null,
      });
      if (win === null || win === undefined) return make();
      let found = null;
      try { found = win[SETTINGS_SLOT_KEY]; } catch { found = null; }
      if (found !== null && typeof found === 'object') {
        if (found.token !== MODULE_TOKEN) {
          found.token = MODULE_TOKEN;
          found.slotRequested = false;
          found.registered = false;
          found.component = null;
        }
        return found;
      }
      const holder = make();
      try { win[SETTINGS_SLOT_KEY] = holder; } catch { /* 没 window 时只用本次 apply 的记录 */ }
      return holder;
    }

    const NativeSettingsForm = typeof NativePrimitives?.SettingsForm === 'function' ? NativePrimitives.SettingsForm : null;
    const NativeSwitch = typeof NativePrimitives?.Switch === 'function' ? NativePrimitives.Switch : null;
    const NativeButton = typeof NativePrimitives?.Button === 'function' ? NativePrimitives.Button : null;
    const NativeTag = typeof NativePrimitives?.Tag === 'function' ? NativePrimitives.Tag : null;

    /** 无原生 primitives 的测试环境用的同形组件：真机不会走这里。 */
    function FallbackSettingsForm({ labels, state, onSave, children }) {
      if (state.available !== true) return h('p', { role: 'status' }, labels.unavailable);
      const blocked = !state.dirty || state.invalid || state.saving;
      return h('div', { 'data-p9-fallback-settings-form': '', style: { display: 'flex', flexDirection: 'column' } },
        !state.writable ? h('p', { role: 'status', style: { margin: '0 0 12px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' } }, labels.readOnly) : null,
        children,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', paddingTop: '16px' } },
          state.failed ? h('p', { role: 'status', style: { flex: 1, margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-error)' } }, labels.saveFailed) : null,
          h('button', {
            type: 'button', disabled: blocked, onClick: onSave,
            style: {
              border: '1px solid transparent', borderRadius: 'var(--dsw-radius-md)', padding: '5px 14px',
              font: 'inherit', fontSize: '13px', lineHeight: 1.5, cursor: blocked ? 'default' : 'pointer',
              background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-layer-3)', opacity: blocked ? 0.4 : 1,
            },
          }, state.saving ? labels.saving : labels.save)));
    }

    function FallbackSwitch({ checked, onChange, label, disabled, describedBy }) {
      return h('button', {
        type: 'button', role: 'switch', 'aria-checked': checked === true, 'aria-label': label,
        'aria-describedby': describedBy, disabled: disabled === true,
        onClick: () => { if (disabled !== true) onChange(checked !== true); },
        style: {
          position: 'relative', width: '36px', height: '20px', padding: '2px', border: 0, borderRadius: '999px',
          background: checked === true ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l3)',
          opacity: disabled === true ? 0.5 : 1, cursor: disabled === true ? 'default' : 'pointer',
        },
      }, h('span', {
        'aria-hidden': true,
        style: {
          display: 'block', width: '16px', height: '16px', borderRadius: '50%',
          background: checked === true ? 'var(--dsw-alias-label-primary-foreground)' : 'var(--dsw-alias-switch-thumb)',
          transform: checked === true ? 'translateX(16px)' : 'none', transition: 'transform 120ms ease',
        },
      }));
    }

    function FallbackTag({ tone = 'neutral', children }) {
      return h('span', {
        'data-tone': tone,
        style: {
          display: 'inline-flex', alignItems: 'center', padding: '1px 8px', borderRadius: '999px',
          fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)',
          background: 'var(--dsw-alias-bg-layer-4)',
        },
      }, children);
    }

    /** 候选目录的仓库状态文案（设置页与接管面板共用）。 */
    function gitCandidateRepoText(item, t) {
      const status = typeof item?.repoStatus === 'string' ? item.repoStatus : (item?.inGitRepo === true ? 'repo' : 'none');
      if (status === 'repo') {
        const name = typeof item.repoName === 'string' && item.repoName !== '' ? item.repoName : String(item.repoRoot ?? '');
        return String(t('git_scan_repo_yes')).replace('{name}', name);
      }
      if (status === 'bare') return String(t('git_scan_repo_bare'));
      if (status === 'unreadable') return String(t('git_scan_repo_unreadable'));
      if (status === 'git-failed') return String(t('git_scan_repo_git_failed'));
      return String(t('git_scan_repo_no'));
    }

    /**
     * Git 受管目录候选选择器（设置页与接管面板共用同一套结构、状态与文案）。
     * 主路径是勾选候选目录；手动填写收在折叠区（默认不展开），校验与错误展示仍走原路径。
     */
    function renderGitCandidatePicker({
      draft, gitOn, locked, t, variant, onRefresh, onToggleCandidate, onManualToggle, onManualChange, errorText,
    }) {
      const settingsVariant = variant !== 'panel';
      const colors = settingsVariant
        ? {
          border: 'var(--dsw-alias-border-l3)', bg: 'var(--dsw-alias-bg-layer-3)',
          text: 'var(--dsw-alias-label-primary)', muted: 'var(--dsw-alias-label-tertiary)',
          error: 'var(--dsw-alias-state-error-primary)', buttonBorder: 'var(--dsw-alias-border-l4)',
        }
        : {
          border: '#d1d5db', bg: '#fff', text: '#111827', muted: '#6b7280',
          error: '#b91c1c', buttonBorder: '#d1d5db',
        };
      const source = draft !== null && typeof draft === 'object' ? draft : {};
      const scan = source._gitScan !== null && typeof source._gitScan === 'object' ? source._gitScan : null;
      const manualOpen = source._gitManualOpen === true;
      const rawText = typeof source._gitPaths === 'string'
        ? source._gitPaths
        : gitManagedPathsOf(source.gitManagedPaths).join('\n');
      const selected = new Set(gitSelectedPathsOf(rawText));
      let scanState = 'disabled';
      let scanText = String(t('git_scan_disabled'));
      let scanValue = { candidates: [], truncated: false, message: '', limits: null };
      if (gitOn === true) {
        if (scan === null || scan.phase === 'loading') {
          scanState = 'loading';
          scanText = String(t('git_scan_loading'));
        } else if (scan.phase === 'error') {
          scanState = 'error';
          scanText = String(t('git_scan_failed')).replace('{reason}', typeof scan.message === 'string' && scan.message !== '' ? scan.message : '未知错误');
        } else {
          scanValue = gitScanCandidatesOf(scan.value);
          if (scanValue.candidates.length === 0) {
            scanState = 'empty';
            scanText = scanValue.message !== '' ? scanValue.message : String(t('git_scan_empty'));
          } else {
            scanState = 'ready';
            scanText = String(t('git_scan_found')).replace('{count}', String(scanValue.candidates.length));
          }
        }
      }
      const candidateNodes = scanValue.candidates.map(item => {
        const evidence = item.markers.slice();
        if (item.hasGit === true && !evidence.includes('.git')) evidence.push('.git');
        const evidenceText = evidence.length > 0
          ? String(t('git_scan_evidence')).replace('{items}', evidence.join('、'))
          : '';
        return h('label', {
          'data-p9-git-candidate': item.path,
          key: item.path,
          style: {
            display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '6px 8px',
            border: `0.5px solid ${colors.border}`, borderRadius: 'var(--dsw-radius-md)',
            background: colors.bg, cursor: locked === true ? 'default' : 'pointer', minWidth: 0,
          },
        },
        h('input', {
          type: 'checkbox',
          'data-p9-git-candidate-check': item.path,
          'aria-label': item.path,
          checked: selected.has(item.path),
          disabled: locked === true,
          onChange: event => {
            if (typeof onToggleCandidate === 'function') onToggleCandidate(item.path, event?.target?.checked === true);
          },
          style: { marginTop: '2px', flex: '0 0 auto' },
        }),
        h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
          h('span', {
            'data-p9-git-candidate-path': '',
            style: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '12px', lineHeight: '1.5', color: colors.text, overflowWrap: 'anywhere' },
          }, item.path),
          evidenceText !== '' ? h('span', {
            'data-p9-git-candidate-evidence': '',
            style: { fontSize: '12px', lineHeight: '1.5', color: colors.muted, overflowWrap: 'anywhere' },
          }, evidenceText) : null,
          h('span', {
            'data-p9-git-candidate-repo': '',
            'data-in-repo': item.inGitRepo === true ? 'true' : 'false',
            style: { fontSize: '12px', lineHeight: '1.5', color: colors.muted, overflowWrap: 'anywhere' },
          }, gitCandidateRepoText(item, t))));
      });
      const buttonStyle = {
        height: '30px', padding: '0 10px', fontSize: '12px', borderRadius: 'var(--dsw-radius-md)',
        border: `0.5px solid ${colors.buttonBorder}`, background: settingsVariant ? 'var(--dsw-alias-bg-layer-3)' : '#fff',
        color: colors.text, cursor: locked === true ? 'default' : 'pointer',
      };
      const refreshDisabled = locked === true || gitOn !== true || scanState === 'loading';
      const refreshButton = NativeButton !== null
        ? h(NativeButton, {
          variant: 'outline', size: 'sm', 'data-p9-git-scan-refresh': '', disabled: refreshDisabled,
          onClick: () => { if (refreshDisabled !== true && typeof onRefresh === 'function') onRefresh(); },
        }, t('git_scan_refresh'))
        : h('button', {
          type: 'button', 'data-p9-git-scan-refresh': '', disabled: refreshDisabled,
          onClick: () => { if (refreshDisabled !== true && typeof onRefresh === 'function') onRefresh(); },
          style: buttonStyle,
        }, t('git_scan_refresh'));
      const manualButton = h('button', {
        type: 'button', 'data-p9-git-manual-toggle': '', disabled: locked === true,
        onClick: () => { if (locked !== true && typeof onManualToggle === 'function') onManualToggle(); },
        style: {
          ...buttonStyle, border: 'none', background: 'transparent', color: colors.muted,
          textDecoration: 'underline', padding: '0 2px', cursor: locked === true ? 'default' : 'pointer',
        },
      }, manualOpen ? t('git_scan_manual_hide') : t('git_scan_manual_show'));
      return h('div', {
        'data-p9-git-path-picker': '',
        style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 },
      },
      h('div', { style: { fontSize: '13px', lineHeight: 1.5, fontWeight: 500, color: colors.text } }, t('git_scan_title')),
      h('div', { style: { fontSize: '12px', lineHeight: 1.5, color: colors.muted } }, t('git_scan_desc')),
      h('div', {
        'data-p9-git-scan-status': '', 'data-state': scanState, role: 'status', 'aria-live': 'polite',
        style: {
          fontSize: '12px', lineHeight: 1.5, overflowWrap: 'anywhere',
          color: scanState === 'error' ? colors.error : colors.muted,
        },
      }, scanText),
      candidateNodes.length > 0
        ? h('div', { 'data-p9-git-scan-list': '', style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } }, candidateNodes)
        : null,
      scanValue.truncated === true ? h('div', {
        'data-p9-git-scan-truncated': '', role: 'note',
        style: { fontSize: '12px', lineHeight: 1.5, color: colors.muted, overflowWrap: 'anywhere' },
      }, t('git_scan_truncated')) : null,
      scanValue.candidates.length > 1 ? h('div', {
        'data-p9-git-scan-multi-hint': '', role: 'note',
        style: { fontSize: '12px', lineHeight: 1.5, color: colors.muted, overflowWrap: 'anywhere' },
      }, t('git_scan_multi_hint')) : null,
      h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
        refreshButton, manualButton),
      h('div', {
        'data-p9-git-manual': '',
        style: { display: manualOpen ? 'flex' : 'none', flexDirection: 'column', gap: '6px', minWidth: 0 },
      },
      h('div', { style: { fontSize: '12px', lineHeight: 1.5, fontWeight: 500, color: colors.text } }, t('git_paths_label')),
      h('div', { style: { fontSize: '12px', lineHeight: 1.5, color: colors.muted } }, t('git_paths_desc')),
      h('textarea', {
        'data-p9-setting-textarea': 'gitManagedPaths', 'aria-label': t('git_paths_label'), value: rawText,
        rows: 3, disabled: locked === true, spellCheck: false, placeholder: t('git_paths_placeholder'),
        onChange: event => { if (typeof onManualChange === 'function') onManualChange(event?.target?.value ?? ''); },
        style: {
          width: '100%', boxSizing: 'border-box', minHeight: '72px', resize: 'vertical',
          fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: '12px', lineHeight: 1.5,
          padding: '8px 10px', borderRadius: 'var(--dsw-radius-md)',
          border: `0.5px solid ${errorText !== '' && errorText !== undefined && errorText !== null ? colors.error : colors.buttonBorder}`,
          background: settingsVariant ? 'var(--dsw-alias-bg-layer-3)' : '#fff', color: colors.text, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        },
      })),
      typeof errorText === 'string' && errorText !== '' ? h('div', {
        'data-p9-git-error': '', 'data-p9-field-error': 'gitManagedPaths', role: 'alert',
        style: { fontSize: '12px', lineHeight: 1.5, color: colors.error, overflowWrap: 'anywhere' },
      }, errorText) : null);
    }

    /**
     * P202 常驻设置页：不依赖指挥开关/总控身份，root-scope 的 useSessions 找当前会话，
     * op=get 读当前值与模型目录，保存只走 op=settings；员工/未登记只读。
     */
    function CommandDeckSettings(props) {
      const holder = settingsSectionHolder(typeof window === 'undefined' ? null : window);
      const ctx = holder.ctx;
      const t = typeof holder.text === 'function' ? holder.text : key => TEXT.zh[key] ?? key;
      const win = typeof window === 'undefined' ? null : window;
      const useSessions = props !== null && typeof props === 'object' && typeof props.useSessions === 'function' ? props.useSessions : null;
      const sessionId = useSessions === null ? '' : useSessions(selectCurrentSessionId);
      const [state, setState] = React.useState(() => ({
        phase: 'loading', role: '', notRegistered: false, writable: false, sessionId: '',
        draft: null, initialPayload: null, models: [], queueInfo: { ...DEFAULT_QUEUE_INFO },
        capacity: null, corrupt: false,
        contextPercent: null, contextPercentReason: null, gitStatus: null, gitProbeSeq: 0, gitScanSeq: 0,
        saving: false, feedback: null, loadError: null,
      }));
      const [reloadSeq, setReloadSeq] = React.useState(0);
      const alive = React.useRef(true);

      React.useEffect(() => {
        alive.current = true;
        return () => { alive.current = false; };
      }, []);

      // 每次进入设置页 / 切会话 / 点重试都现读，保证再次打开读到最新值。
      React.useEffect(() => {
        let cancelled = false;
        if (sessionId === '') {
          setState(current => ({
            ...current, phase: 'ready', role: '', notRegistered: false, writable: false, sessionId: '',
            draft: null, initialPayload: null, models: [], capacity: null, corrupt: false,
            feedback: null, loadError: null, saving: false,
          }));
          return undefined;
        }
        setState(current => ({ ...current, phase: 'loading', loadError: null, feedback: null, saving: false, sessionId }));
        call(ctx, 'get', { sessionId }).then(result => {
          if (cancelled || !alive.current) return;
          if (result === null || typeof result !== 'object' || result.ok !== true) {
            const reason = typeof result?.message === 'string' && result.message !== '' ? result.message : '未知错误';
            setState(current => ({ ...current, phase: 'error', loadError: String(t('settings_load_failed')).replace('{reason}', reason) }));
            return;
          }
          const value = result.value !== null && typeof result.value === 'object' ? result.value : {};
          const role = typeof value.role === 'string' ? value.role : 'unregistered';
          const notRegistered = value.notRegistered === true || role === 'unregistered';
          const writable = !notRegistered && SETTINGS_WRITE_ROLES.includes(role);
          setState({
            phase: 'ready', role, notRegistered, writable, sessionId,
            draft: settingsDraftOf(value),
            initialPayload: settingsPayloadOfValue(value),
            models: modelsOf(value),
            queueInfo: queueInfoOf(value),
            capacity: capacityOfReply(value),
            corrupt: value.corrupt === true || capacityOfReply(value).source === 'corrupt',
            contextPercent: typeof value.contextPercent === 'number' && Number.isFinite(value.contextPercent) ? value.contextPercent : null,
            contextPercentReason: typeof value.contextPercentReason === 'string' ? value.contextPercentReason : null,
            gitStatus: null, gitProbeSeq: 0, gitScanSeq: 0, saving: false, feedback: null, loadError: null,
          });
        });
        return () => { cancelled = true; };
      }, [sessionId, reloadSeq]);

      const gitEnabled = state.phase === 'ready' && state.writable && state.draft?.gitEnabled === true;
      // Git 状态只读探测：仅已启用且可写时探测；未启用零请求、零 git 进程。
      React.useEffect(() => {
        if (gitEnabled !== true || sessionId === '') return undefined;
        let cancelled = false;
        setState(current => ({ ...current, gitStatus: { phase: 'loading' } }));
        call(ctx, 'git-status', { sessionId }).then(result => {
          if (cancelled || !alive.current) return;
          if (result !== null && typeof result === 'object' && result.ok === true) {
            setState(current => ({ ...current, gitStatus: { phase: 'ready', value: result.value ?? {} } }));
          } else {
            setState(current => ({
              ...current,
              gitStatus: { phase: 'error', message: typeof result?.message === 'string' && result.message !== '' ? result.message : '未知错误' },
            }));
          }
        });
        return () => { cancelled = true; };
      }, [gitEnabled, sessionId, state.phase, state.gitProbeSeq]);

      // 候选目录只读检测：同样只在 Git 已启用且设置页可写时发；未启用零请求，开启后自动检测。
      React.useEffect(() => {
        if (gitEnabled !== true || sessionId === '') return undefined;
        let cancelled = false;
        setState(current => (current.draft === null
          ? current
          : { ...current, draft: { ...current.draft, _gitScan: { phase: 'loading' } } }));
        call(ctx, 'git-scan', { sessionId }).then(result => {
          if (cancelled || !alive.current) return;
          if (result !== null && typeof result === 'object' && result.ok === true) {
            const value = result.value !== null && typeof result.value === 'object' ? result.value : {};
            const candidates = gitScanCandidatesOf(value).candidates;
            setState(current => {
              if (current.draft === null) return current;
              const nextDraft = { ...current.draft, _gitScan: { phase: 'ready', value } };
              if (candidates.length === 1 && gitSelectedPathsOf(current.draft._gitPaths).length === 0) {
                nextDraft._gitPaths = candidates[0].path;
              }
              return { ...current, draft: nextDraft };
            });
            return;
          }
          const reason = typeof result?.message === 'string' && result.message !== '' ? result.message : '未知错误';
          setState(current => (current.draft === null
            ? current
            : { ...current, draft: { ...current.draft, _gitScan: { phase: 'error', message: reason } } }));
        });
        return () => { cancelled = true; };
      }, [gitEnabled, sessionId, state.phase, state.gitScanSeq, state.writable]);

      const heading = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        h('h2', { style: { margin: 0, fontSize: '18px', lineHeight: '28px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, t('settings_title')),
        h('p', { style: { margin: 0, fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' } }, t('settings_subtitle')));
      const pageStyle = { display: 'flex', flexDirection: 'column', gap: '24px', width: '100%', minWidth: 0, padding: '8px 0', color: 'var(--dsw-alias-label-primary)' };

      if (state.phase === 'loading') {
        return h('div', { 'data-p9-settings-panel': '', 'data-p9-settings-page': '', 'data-phase': 'loading', style: pageStyle },
          heading, h('p', { role: 'status', style: { margin: 0, fontSize: '13px', color: 'var(--dsw-alias-label-tertiary)' } }, t('settings_loading')));
      }
      if (state.phase === 'error') {
        return h('div', { 'data-p9-settings-panel': '', 'data-p9-settings-page': '', 'data-phase': 'error', style: pageStyle },
          heading,
          h('div', { role: 'alert', style: { fontSize: '13px', lineHeight: 1.5, color: 'var(--dsw-alias-label-error)' } }, state.loadError ?? t('settings_unavailable')),
          h('div', null, NativeButton !== null
            ? h(NativeButton, { variant: 'outline', size: 'sm', 'data-p9-settings-retry': '', onClick: () => setReloadSeq(n => n + 1) }, t('retry'))
            : h('button', { type: 'button', 'data-p9-settings-retry': '', onClick: () => setReloadSeq(n => n + 1) }, t('retry'))));
      }
      if (state.draft === null) {
        const reason = !state.writable ? t('settings_readonly_no_session') : '';
        return h('div', {
          'data-p9-settings-panel': '', 'data-p9-settings-page': '', 'data-phase': 'ready',
          'data-role': state.role || 'unregistered', 'data-writable': 'false', style: pageStyle,
        },
          heading,
          h('p', { role: 'status', style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, reason || t('settings_unavailable')));
      }

      const draft = state.draft;
      const checked = validateSettingsDraft(draft, state.models, t);
      const errors = checked.errors;
      const dirty = state.initialPayload === null || !checked.ok
        || JSON.stringify(checked.settings) !== JSON.stringify(state.initialPayload);
      const locked = state.writable !== true || state.saving === true;
      const readOnlyNotice = state.writable === true ? ''
        : (state.role === 'employee' ? t('settings_readonly_employee')
          : (state.notRegistered || state.role === 'unregistered') ? t('settings_readonly_unregistered')
            : t('settings_readonly'));

      const patchDraft = changes => {
        setState(current => {
          if (current.draft === null || current.writable !== true || current.saving === true) return current;
          const nextDraft = { ...current.draft, ...(changes ?? {}) };
          if (Object.prototype.hasOwnProperty.call(changes ?? {}, 'maxRunningWindows')) {
            nextDraft._capacityTouched = true;
          }
          const nextCheck = validateSettingsDraft(nextDraft, current.models, t);
          if (!nextCheck.ok && nextCheck.gitError !== null && Object.keys(changes ?? {}).some(key => key === '_gitPaths' || key === 'gitEnabled')) {
            nextDraft._gitAsk = null;
            nextDraft._gitConfirmed = false;
          }
          return { ...current, draft: nextDraft, feedback: null };
        });
      };

      const refreshGitScan = () => {
        if (locked || draft.gitEnabled !== true) return;
        setState(current => ({ ...current, gitScanSeq: (Number.isInteger(current.gitScanSeq) ? current.gitScanSeq : 0) + 1 }));
      };

      const toggleGitCandidate = (candidatePath, checked) => {
        if (locked || draft.gitEnabled !== true) return;
        const scan = draft._gitScan !== null && typeof draft._gitScan === 'object' ? draft._gitScan : null;
        const order = gitScanCandidatesOf(scan?.value).candidates.map(item => item.path);
        patchDraft({ _gitPaths: toggleGitCandidateSelection(draft._gitPaths, candidatePath, checked, order) });
      };

      const askGitBaseline = () => {
        if (locked || state.role !== 'orchestrator' || draft.gitEnabled !== true) return;
        const preset = validateSettingsDraft(draft, state.models, t);
        if (!preset.ok) {
          setState(current => ({ ...current, feedback: { kind: 'error', text: Object.values(preset.errors)[0] } }));
          return;
        }
        setState(current => {
          if (current.draft === null) return current;
          return { ...current, saving: true, feedback: null, draft: { ...current.draft, _gitAsk: { phase: 'loading', includeDirty: false } } };
        });
        call(ctx, 'git-baseline-preview', { sessionId }).then(result => {
          if (!alive.current) return;
          if (result !== null && typeof result === 'object' && result.ok === true && result.value !== null && typeof result.value === 'object') {
            setState(current => {
              if (current.draft === null) return { ...current, saving: false };
              return { ...current, saving: false, draft: { ...current.draft, _gitAsk: { ...result.value, phase: 'ready', includeDirty: false } } };
            });
            return;
          }
          const reason = typeof result?.message === 'string' && result.message !== '' ? result.message : '读取清单失败';
          setState(current => ({
            ...current, saving: false, feedback: { kind: 'error', text: String(t('git_baseline_failed')).replace('{reason}', reason) },
            draft: current.draft === null ? null : { ...current.draft, _gitAsk: null },
          }));
        });
      };

      const saveDraft = candidate => {
        if (state.writable !== true || state.saving === true || candidate === null || typeof candidate !== 'object') return;
        if (state.corrupt === true && candidate._corruptConfirmed !== true) {
          setState(current => ({
            ...current,
            feedback: { kind: 'error', text: t('settings_corrupt_confirm'), confirm: 'corrupt' },
          }));
          return;
        }
        const preset = validateSettingsDraft(candidate, state.models, t);
        if (!preset.ok) {
          setState(current => ({ ...current, draft: current.draft === null ? current.draft : { ...current.draft, ...candidate }, feedback: null }));
          return;
        }
        const confirmedBaseline = candidate._gitConfirmed === true;
        const baselineIncludeDirty = candidate._gitIncludeDirty === true;
        const capacityTouched = candidate._capacityTouched === true;
        const confirmCorrupt = candidate._corruptConfirmed === true;
        const presetDraft = settingsDraftOf({ settings: preset.settings, defaults: { provider: preset.settings.defaultProvider, model: preset.settings.defaultModel, reasoningEffort: preset.settings.defaultReasoningEffort } });
        presetDraft._capacityTouched = capacityTouched;
        presetDraft._corruptConfirmed = confirmCorrupt;
        const keepOpen = candidate._gitOpen === true;
        setState(current => ({
          ...current, saving: true, feedback: null,
          draft: {
            ...presetDraft,
            _gitOpen: keepOpen,
            _gitScan: current.draft !== null && typeof current.draft === 'object' ? (current.draft._gitScan ?? null) : null,
            _gitManualOpen: current.draft !== null && typeof current.draft === 'object' && current.draft._gitManualOpen === true,
          },
        }));
        const payload = { sessionId, settings: preset.settings, capacityTouched };
        if (confirmCorrupt) payload.confirmCorrupt = true;
        call(ctx, 'settings', payload).then(result => {
          if (!alive.current) return;
          if (result === null || typeof result !== 'object' || result.ok !== true) {
            const isCorrupt = result?.code === 'p9/settings-corrupt';
            const raw = typeof result?.message === 'string' && result.message !== '' ? result.message : '未知错误';
            const message = raw.replace(/^[a-z0-9/_-]+:\s*/iu, '');
            setState(current => ({
              ...current, saving: false,
              corrupt: current.corrupt === true || isCorrupt,
              draft: current.draft === null ? current.draft : { ...current.draft, _gitConfirmed: false },
              feedback: isCorrupt
                ? { kind: 'error', text: t('settings_corrupt_confirm'), confirm: 'corrupt' }
                : { kind: 'error', text: `${t('settings_failed')}：${message}` },
            }));
            return;
          }
          const value = result.value !== null && typeof result.value === 'object' ? result.value : {};
          const savedSettings = value.settings !== null && typeof value.settings === 'object' ? value.settings : preset.settings;
          const savedDefaults = value.defaults !== null && typeof value.defaults === 'object'
            ? value.defaults : { provider: preset.settings.defaultProvider, model: preset.settings.defaultModel, reasoningEffort: preset.settings.defaultReasoningEffort };
          const savedValue = { ...value, settings: savedSettings, defaults: savedDefaults };
          const savedCapacity = capacityOfReply(savedValue);
          const nextDraft = settingsDraftOf(savedValue);
          nextDraft._gitOpen = keepOpen;
          const nextInitial = settingsPayloadOfValue(savedValue);
          publishSettingsChanged(win, savedSettings, value.capacity ?? savedCapacity);
          setState(current => {
            const role = typeof value.role === 'string' ? value.role : current.role;
            const notRegistered = value.notRegistered === true || role === 'unregistered';
            return {
              ...current, phase: 'ready', role, notRegistered,
              writable: !notRegistered && SETTINGS_WRITE_ROLES.includes(role),
              draft: {
                ...nextDraft,
                _gitScan: current.draft !== null && typeof current.draft === 'object' ? (current.draft._gitScan ?? null) : null,
                _gitManualOpen: current.draft !== null && typeof current.draft === 'object' && current.draft._gitManualOpen === true,
              },
              initialPayload: nextInitial,
              models: Array.isArray(value.models) ? modelsOf(value) : current.models,
              capacity: savedCapacity,
              corrupt: value.corrupt === true || savedCapacity.source === 'corrupt',
              queueInfo: value.queue !== undefined
                ? queueInfoOf(value)
                : { ...current.queueInfo, limit: savedCapacity.effective, timeout: typeof current.queueInfo.timeout === 'number' ? current.queueInfo.timeout : DEFAULT_QUEUE_INFO.timeout },
              gitProbeSeq: (Number.isInteger(current.gitProbeSeq) ? current.gitProbeSeq : 0) + 1,
              gitScanSeq: (Number.isInteger(current.gitScanSeq) ? current.gitScanSeq : 0) + 1,
              saving: confirmedBaseline === true,
              feedback: { kind: 'ok', text: t('settings_saved') },
            };
          });
          if (confirmedBaseline !== true) return;
          // P182：保存成功后，用户已在内层确认框再次确认 → 才执行初始化/首次基线（服务端仍要求总控）。
          call(ctx, 'git-baseline', { sessionId, confirm: true, includeDirty: baselineIncludeDirty }).then(baselineResult => {
            if (!alive.current) return;
            if (baselineResult !== null && typeof baselineResult === 'object'
              && baselineResult.ok === true && baselineResult.value?.ok === true) {
              const text = typeof baselineResult.value.message === 'string' && baselineResult.value.message !== ''
                ? baselineResult.value.message : '首次基线已记录。';
              setState(current => ({ ...current, saving: false, feedback: { kind: 'ok', text: `${t('settings_saved')} ${text}` } }));
            } else {
              const reason = typeof baselineResult?.message === 'string' && baselineResult.message !== '' ? baselineResult.message : '未知错误';
              setState(current => ({
                ...current, saving: false,
                feedback: { kind: 'error', text: String(t('git_baseline_failed')).replace('{reason}', reason) },
              }));
            }
          });
        });
      };

      const inputStyle = {
        height: '34px', padding: '0 12px', boxSizing: 'border-box', border: '0.5px solid var(--dsw-alias-border-l4)',
        borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-bg-layer-3)',
        font: 'inherit', fontSize: '13px', lineHeight: 1.5, color: 'var(--dsw-alias-label-primary)',
      };
      const selectStyle = { ...inputStyle, minWidth: '120px', maxWidth: '240px' };
      const row = (key, label, hint, control, error, first) => h('div', {
        'data-p9-setting-row': key,
        style: {
          display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px',
          padding: '12px 0', borderTop: first === true ? 'none' : '0.5px solid var(--dsw-alias-border-l2)',
        },
      },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: '1 1 auto' } },
        h('div', { style: { fontSize: '13px', lineHeight: 1.5, fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, label),
        h('div', { style: { fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' } }, hint),
        typeof error === 'string' && error !== '' ? h('div', {
          'data-p9-field-error': key, role: 'alert',
          style: { marginTop: '2px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-state-error-primary)' },
        }, error) : null),
      h('div', { style: { flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minWidth: 0, maxWidth: 'min(260px, 48%)' } }, control));

      const toggle = (key, label) => h(NativeSwitch ?? FallbackSwitch, {
        checked: draft[key] === true, label, disabled: locked,
        onChange: next => patchDraft({ [key]: next === true }),
      });
      const textFieldErrorStyle = error => error ? { ...inputStyle, borderColor: 'var(--dsw-alias-state-error-primary)' } : inputStyle;
      const queue = state.queueInfo !== null && typeof state.queueInfo === 'object' ? state.queueInfo : DEFAULT_QUEUE_INFO;
      const queueLimit = /^\d+$/u.test(String(draft.maxRunningWindows)) && RUNNING_WINDOWS_CHOICES.includes(Number(draft.maxRunningWindows))
        ? Number(draft.maxRunningWindows) : runningLimitOf(draft.maxRunningWindows);
      const queueLine = h('div', {
        'data-p9-queue-line': '',
        style: { fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)', padding: '2px 0 6px' },
      }, String(t('queue_line')).replace('{running}', String(queue.running)).replace('{queued}', String(queue.queued)).replace('{limit}', String(queueLimit)));
      // P105 保留：设置页也显示本窗当前上下文占用；读不到时把原因码翻成人话，不写「原因未知」。
      const contextNow = typeof state.contextPercent === 'number' && Number.isFinite(state.contextPercent) ? state.contextPercent : null;
      const contextReasonKey = typeof state.contextPercentReason === 'string'
        ? SETTINGS_CONTEXT_REASON_KEYS[state.contextPercentReason] : undefined;
      const contextLine = contextNow !== null
        ? h('span', { 'data-p9-context-now': '' }, String(t('handoff_now')).replace('{percent}', String(contextNow)))
        : h('span', { 'data-p9-context-unreadable': '', role: 'note' },
          String(t('handoff_unreadable')).replace('{reason}', String(t(contextReasonKey !== undefined ? contextReasonKey : 'reason_unavailable'))));
      const handoffNow = /^\d+$/u.test(String(draft.handoffAtContextPercent))
        && HANDOFF_PERCENT_CHOICES.includes(Number(draft.handoffAtContextPercent))
        && Number(draft.handoffAtContextPercent) > 0 && contextNow !== null && Number(draft.handoffAtContextPercent) < contextNow;

      const percentChoices = h('select', {
        'data-p9-setting-select': 'handoffAtContextPercent', 'aria-label': t('setting_handoff'),
        value: String(draft.handoffAtContextPercent), disabled: locked,
        onChange: event => patchDraft({ handoffAtContextPercent: String(event?.target?.value ?? '') }),
        style: selectStyle,
      }, HANDOFF_PERCENT_CHOICES.map(choice => h('option', { value: String(choice), key: String(choice) },
        choice === 0 ? t('handoff_off') : (choice === HANDOFF_PERCENT_RECOMMENDED ? `${choice}%${t('handoff_recommended')}` : `${choice}%`))));

      const catalog = Array.isArray(state.models) ? state.models : [];
      const modelsUnreadable = catalog.length === 0;
      const providers = [];
      for (const item of catalog) if (item?.provider && !providers.includes(item.provider)) providers.push(item.provider);
      const provider = draft.defaultProvider ?? '';
      const model = draft.defaultModel ?? '';
      const effort = draft.defaultReasoningEffort ?? '';
      const providerMissing = provider !== '' && !providers.includes(provider);
      const providerOptions = [
        h('option', { value: '', key: '__host' }, t('model_follow_host')),
        ...providers.map(name => h('option', { value: name, key: name }, name)),
        ...(providerMissing ? [h('option', { value: provider, key: '__saved_provider' }, `${provider}${t('model_not_in_catalog')}`)] : []),
      ];
      const providerSelect = h('select', {
        'data-p9-setting-select': 'defaultProvider', 'aria-label': t('setting_provider'),
        value: provider, disabled: locked || modelsUnreadable,
        onChange: event => patchDraft({ defaultProvider: String(event?.target?.value ?? ''), defaultModel: '', defaultReasoningEffort: '' }),
        style: selectStyle,
      }, providerOptions);
      const providerModels = provider === '' ? [] : catalog.filter(item => item?.provider === provider).map(item => item.model);
      const modelMissing = model !== '' && !providerModels.includes(model);
      const modelOptions = [
        h('option', { value: '', key: '__empty' }, provider === '' ? t('model_follow_host') : '—'),
        ...providerModels.map(name => h('option', { value: name, key: name }, name)),
        ...(modelMissing ? [h('option', { value: model, key: '__saved_model' }, `${model}${t('model_not_in_catalog')}`)] : []),
      ];
      const modelSelect = h('select', {
        'data-p9-setting-select': 'defaultModel', 'aria-label': t('setting_model'),
        value: model, disabled: locked || modelsUnreadable || provider === '',
        onChange: event => patchDraft({ defaultModel: String(event?.target?.value ?? ''), defaultReasoningEffort: '' }),
        style: selectStyle,
      }, modelOptions);
      const availableEfforts = model === '' ? [] : effortsOfModel(catalog, provider, model);
      const effortOptions = [
        h('option', { value: '', key: '__empty' }, t('effort_follow_model')),
        ...availableEfforts.map(name => h('option', { value: name, key: name }, name)),
        ...(effort !== '' && !availableEfforts.includes(effort) ? [h('option', { value: effort, key: '__saved_effort' }, effort)] : []),
      ];
      const effortSelect = h('select', {
        'data-p9-setting-select': 'defaultReasoningEffort', 'aria-label': t('setting_effort'),
        value: effort, disabled: locked || modelsUnreadable || model === '',
        onChange: event => patchDraft({ defaultReasoningEffort: String(event?.target?.value ?? '') }),
        style: selectStyle,
      }, effortOptions);

      const gitOn = draft.gitEnabled === true;
      const probe = state.gitStatus;
      let gitStatusView = { state: 'disabled', text: t('git_status_disabled') };
      let gitBaselineLabel = null;
      if (gitOn) {
        if (probe === null || probe === undefined || probe.phase === 'loading') {
          gitStatusView = { state: 'loading', text: t('git_status_loading') };
        } else if (probe.phase === 'error') {
          gitStatusView = { state: 'error', text: String(t('git_status_failed')).replace('{reason}', typeof probe.message === 'string' ? probe.message : '') };
        } else {
          const value = probe.value !== null && typeof probe.value === 'object' ? probe.value : {};
          const lines = [typeof value.text === 'string' && value.text !== '' ? value.text
            : String(t('git_status_failed')).replace('{reason}', '没有回包内容')];
          if (typeof value.worktreeText === 'string' && value.worktreeText !== '') lines.push(value.worktreeText);
          if (typeof value.hint === 'string' && value.hint !== '') lines.push(value.hint);
          if (state.role === 'orchestrator') {
            if (value.state === 'no-repo') gitBaselineLabel = String(t('git_baseline_ask_new'));
            else if (value.state === 'ready' && value.initialized !== true) {
              gitBaselineLabel = value.repo?.hasCommit === true ? String(t('git_baseline_ask_existing')) : String(t('git_baseline_ask_empty'));
            }
          }
          gitStatusView = { state: typeof value.state === 'string' ? value.state : 'ready', text: lines.join('\n') };
        }
      }
      const gitAsk = draft._gitAsk !== null && typeof draft._gitAsk === 'object' ? draft._gitAsk : null;
      const gitPathError = typeof errors.gitManagedPaths === 'string' ? errors.gitManagedPaths : '';
      const gitCard = h('section', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('h3', { style: { margin: 0, fontSize: '13px', lineHeight: '22px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, t('group_git')),
        h('div', { 'data-p9-git-group': '', style: { padding: '0 16px', border: '0.5px solid var(--dsw-alias-settings-card-stroke)', borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)' } },
          row('gitEnabled', t('git_enable'), t('git_enable_desc'), toggle('gitEnabled', t('git_enable')), '', true),
          h('div', { 'data-p9-setting-row': 'gitManagedPaths', style: { display: 'flex', flexDirection: 'column', gap: '6px', padding: '12px 0', borderTop: '0.5px solid var(--dsw-alias-border-l2)' } },
            renderGitCandidatePicker({
              draft, gitOn, locked, t, variant: 'settings',
              onRefresh: refreshGitScan,
              onToggleCandidate: toggleGitCandidate,
              onManualToggle: () => patchDraft({ _gitManualOpen: draft._gitManualOpen !== true }),
              onManualChange: value => patchDraft({ _gitPaths: value }),
              errorText: gitPathError,
            })),
          row('gitMode', t('git_mode_label'), t('git_mode_value'), h(NativeTag ?? FallbackTag, { tone: 'neutral' }, t('git_mode_value')), ''),
          row('gitAutoPush', t('git_autopush_label'), t('git_autopush_value'), h(NativeTag ?? FallbackTag, { tone: 'neutral' }, t('git_autopush_value')), ''),
          h('div', { 'data-p9-git-status-row': '', style: { display: 'flex', flexDirection: 'column', gap: '4px', padding: '12px 0', borderTop: '0.5px solid var(--dsw-alias-border-l2)', fontSize: '12px', lineHeight: 1.5 } },
            h('div', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, t('git_status_label')),
            h('div', {
              'data-p9-git-status': '', 'data-state': gitStatusView.state, role: 'status', 'aria-live': 'polite',
              style: {
                color: gitStatusView.state === 'error' || gitStatusView.state === 'invalid' ? 'var(--dsw-alias-label-error)' : 'var(--dsw-alias-label-primary)',
                whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
              },
            }, gitStatusView.text),
            gitBaselineLabel !== null ? h(NativeButton ?? 'button', NativeButton !== null
              ? { variant: 'outline', size: 'sm', 'data-p9-git-baseline-ask': '', disabled: locked, onClick: askGitBaseline }
              : { type: 'button', 'data-p9-git-baseline-ask': '', disabled: locked, onClick: askGitBaseline }, gitBaselineLabel) : null,
            gitOn && state.role === 'normal' && probe?.phase === 'ready' ? h('div', {
              'data-p9-git-baseline-note': '', style: { color: 'var(--dsw-alias-label-tertiary)' },
            }, t('settings_git_baseline_need_orchestrator')) : null,
            gitAsk !== null ? (() => {
              const askLoading = gitAsk.phase !== 'ready';
              const plan = askLoading ? {} : gitAsk;
              const dirtyCount = Array.isArray(plan.dirtyPaths) ? plan.dirtyPaths.length : 0;
              const needsDirty = plan.needsDirtyConfirm === true;
              const askTitle = plan.needsInit === true ? String(t('git_baseline_title_new')) : String(t('git_baseline_title_existing'));
              const confirmLabel = needsDirty
                ? String(t('git_baseline_confirm_dirty'))
                : (plan.needsInit === true || plan.hasHead !== true ? String(t('git_baseline_confirm_new')) : String(t('git_baseline_confirm_existing')));
              const canConfirm = locked !== true && askLoading !== true && (needsDirty !== true || gitAsk.includeDirty === true);
              return h('div', {
                'data-p9-git-confirm': '', 'data-state': askLoading ? 'loading' : 'ready', role: 'alertdialog', 'aria-modal': 'false',
                'aria-label': askLoading ? String(t('git_baseline_loading')) : askTitle,
                style: {
                  border: '0.5px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-md)',
                  background: 'var(--dsw-alias-bg-layer-3)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px',
                  fontSize: '12px', lineHeight: 1.55, color: 'var(--dsw-alias-label-primary)',
                },
              }, askLoading ? h('div', null, t('git_baseline_loading')) : [
                h('b', { style: { fontSize: '13px' } }, askTitle),
                typeof plan.message === 'string' && plan.message !== '' ? h('div', { 'data-p9-git-confirm-message': '' }, plan.message) : null,
                plan.needsInit === true ? h('div', { 'data-p9-git-confirm-dir': '', style: { overflowWrap: 'anywhere', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace' } },
                  String(t('git_baseline_dir')).replace('{dir}', String(plan.repoRoot ?? ''))) : null,
                h('div', { 'data-p9-git-confirm-count': '' }, String(t('git_baseline_count')).replace('{count}', String(plan.fileCount ?? 0))),
                h('div', { 'data-p9-git-confirm-exclusions': '' }, t('git_baseline_exclusions')),
                needsDirty ? h('label', { 'data-p9-git-dirty-row': '', style: { display: 'flex', alignItems: 'flex-start', gap: '6px' } },
                  h('input', {
                    type: 'checkbox', 'data-p9-git-include-dirty': '', checked: gitAsk.includeDirty === true, disabled: locked,
                    onChange: event => patchDraft({ _gitAsk: { ...gitAsk, includeDirty: event?.target?.checked === true } }),
                  }),
                  h('span', { style: { overflowWrap: 'anywhere' } }, String(t('git_baseline_dirty')).replace('{count}', String(dirtyCount)))) : null,
                needsDirty ? h('div', { 'data-p9-git-dirty-hint': '', style: { color: 'var(--dsw-alias-label-secondary)' } }, t('git_baseline_dirty_hint')) : null,
                needsDirty !== true && plan.needsInit !== true && plan.hasHead === true
                  ? h('div', { 'data-p9-git-clean-hint': '' }, t('git_baseline_clean')) : null,
                h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '6px', marginTop: '2px' } },
                  h('button', {
                    type: 'button', 'data-p9-git-baseline-cancel': '', disabled: locked,
                    onClick: () => patchDraft({ _gitAsk: null }),
                    style: { ...inputStyle, height: '30px', padding: '0 10px', fontSize: '12px' },
                  }, t('git_baseline_cancel')),
                  h('button', {
                    type: 'button', 'data-p9-git-baseline-confirm': '', disabled: canConfirm !== true,
                    onClick: () => {
                      if (canConfirm !== true) return;
                      saveDraft({ ...draft, _gitAsk: null, _gitConfirmed: true, _gitIncludeDirty: gitAsk.includeDirty === true });
                    },
                    style: {
                      ...inputStyle, height: '30px', padding: '0 10px', fontSize: '12px', border: '1px solid transparent',
                      background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-layer-3)', opacity: canConfirm ? 1 : 0.4,
                    },
                  }, locked ? t('busy') : confirmLabel))]);
            })() : null)));

      const formLabels = {
        unavailable: t('settings_unavailable'),
        readOnly: readOnlyNotice,
        saveFailed: state.feedback?.kind === 'error' ? state.feedback.text : t('settings_failed'),
        save: t('save_settings'),
        saving: t('saving_settings'),
      };
      const formState = { available: true, writable: state.writable === true, dirty, invalid: !checked.ok, saving: state.saving === true, failed: false };
      const Form = NativeSettingsForm ?? FallbackSettingsForm;
      const capacityNotice = state.capacity !== null && typeof state.capacity === 'object'
        && typeof state.capacity.notice === 'string' ? state.capacity.notice.trim() : '';
      return h('div', { 'data-p9-settings-panel': '', 'data-p9-settings-page': '', 'data-phase': 'ready', 'data-role': state.role || 'unregistered', 'data-writable': state.writable ? 'true' : 'false', style: pageStyle },
        heading,
        state.feedback !== null ? h('div', {
          'data-p9-settings-feedback': '', 'data-kind': state.feedback.kind,
          role: state.feedback.kind === 'error' ? 'alert' : 'status',
          style: {
            fontSize: '13px', lineHeight: 1.5,
            color: state.feedback.kind === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
          },
        }, state.feedback.text) : null,
        state.feedback?.confirm === 'corrupt' ? h('button', {
          type: 'button', 'data-p9-corrupt-confirm': '', disabled: state.saving === true,
          onClick: () => saveDraft({ ...draft, _corruptConfirmed: true }),
          style: { ...inputStyle, alignSelf: 'flex-start', height: '30px', padding: '0 12px', fontSize: '12px' },
        }, t('confirm_rebuild_save')) : null,
        queueLine,
        capacityNotice !== '' ? h('div', {
          'data-p9-capacity-notice': '', role: 'note',
          style: { fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' },
        }, capacityNotice) : null,
        h('div', { 'data-p9-settings-form-host': '', 'data-native-form': NativeSettingsForm !== null ? 'true' : 'false' },
          h(Form, {
            labels: formLabels, state: formState, onSave: () => saveDraft(draft), onDiscard: () => {},
          },
          h('div', { 'data-p9-settings-scroll': '', style: { display: 'flex', flexDirection: 'column', gap: '28px', minWidth: 0 } },
            h('section', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('h3', { style: { margin: 0, fontSize: '13px', lineHeight: '22px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, t('group_command')),
              h('div', { style: { padding: '0 16px', border: '0.5px solid var(--dsw-alias-settings-card-stroke)', borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)' } },
                row('hideWorkerRows', t('setting_hide'), t('setting_hide_desc'), toggle('hideWorkerRows', t('setting_hide')), '', true),
                row('fullAutopilot', t('setting_auto'), t('setting_auto_desc'), toggle('fullAutopilot', t('setting_auto')), ''),
                row('notifyOnWorkerIdle', t('setting_idle'), t('setting_idle_desc'), toggle('notifyOnWorkerIdle', t('setting_idle')), ''),
                row('handoffAtContextPercent', t('setting_handoff'), [
                  h('div', { key: 'desc' }, t('setting_handoff_desc')),
                  h('div', { key: 'now', style: { marginTop: '2px' } }, contextLine),
                  handoffNow ? h('div', { key: 'warn', 'data-p9-handoff-hint': '', role: 'note', style: { marginTop: '2px', color: 'var(--dsw-alias-label-secondary)' } },
                    String(t('handoff_hint_now')).replace('{percent}', String(contextNow))) : null,
                ], percentChoices, errors.handoffAtContextPercent, ''),
                row('allowWorkerSkills', t('setting_worker_skills'), String(t('setting_worker_skills_desc')), toggle('allowWorkerSkills', t('setting_worker_skills')), ''),
                row('maxRunningWindows', t('setting_running'), String(t('setting_running_desc')).replace('{timeout}', String(queue.timeout)), h('select', {
                  'data-p9-setting-select': 'maxRunningWindows', 'aria-label': t('setting_running'),
                  'aria-invalid': errors.maxRunningWindows ? 'true' : 'false', value: String(draft.maxRunningWindows ?? ''), disabled: locked,
                  onChange: event => patchDraft({ maxRunningWindows: String(event?.target?.value ?? '') }),
                  style: { ...selectStyle, ...(errors.maxRunningWindows ? { borderColor: 'var(--dsw-alias-state-error-primary)' } : {}) },
                }, RUNNING_WINDOWS_CHOICES.map(choice => h('option', { value: String(choice), key: String(choice) }, String(choice)))), errors.maxRunningWindows))),
            h('section', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
              h('h3', { style: { margin: 0, fontSize: '13px', lineHeight: '22px', fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, t('group_model')),
              h('div', { style: { padding: '0 16px', border: '0.5px solid var(--dsw-alias-settings-card-stroke)', borderRadius: 'var(--dsw-radius-xl)', background: 'var(--dsw-alias-settings-card-fill)' } },
                row('defaultProvider', t('setting_provider'), t('setting_provider_desc'), providerSelect, errors.defaultProvider, true),
                row('defaultModel', t('setting_model'), t('setting_model_desc'), modelSelect, errors.defaultModel, ''),
                row('defaultReasoningEffort', t('setting_effort'), t('setting_effort_desc'), effortSelect, errors.defaultReasoningEffort, ''),
                modelsUnreadable ? h('div', { 'data-p9-models-unreadable': '', role: 'note', style: { padding: '0 0 12px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, t('models_unreadable')) : null)),
            gitCard))));
    }

    /** 接管确认框：与交出确认框同一张卡（两颗按钮、没有任何设置项）；确认才 takeover，取消零请求。 */
    function TakeoverConfirm({ title, body, busy, onCancel, onConfirm, t }) {
      return h(ReleaseConfirm, {
        title, body, busy, onCancel, onConfirm, t,
        confirmText: t('takeover'), mode: 'takeover',
      });
    }

    /**
     * P81：接管 / 指挥设置面板——标题「指挥设置 · <项目>」，五道设置各带勾选与一行说明，
     * 底部「取消」与一颗确认按钮（普通窗是「接管此工程」，总控是「交出总控」；P120）。
     * 自绘（宿主没有 dialog 服务），遮罩铺满窗口、内容 flex 居中。
     * 必须 portal 到 document.body：挂在 composer.dock 里时，祖先只要带 transform/filter/contain，
     * position:fixed 就会以那个祖先为参照，弹窗会歪到一侧。
     * 「取消」只关面板（onCancel 由调用方实现），一个请求都不发；各项的值由确认按钮那一侧写进设置文件。
     * @param title 已是「指挥设置 · <项目名>」的整句（调用方替换好 {name}）
     * @param settings 面板当前各项 { hideWorkerRows, fullAutopilot, notifyOnWorkerIdle, handoffAtContextPercent, allowParallelDispatch, maxRunningWindows }
     * @param queueInfo P138：队列现状（op=get 回包的 queue），面板顶部那行「在跑 / 排队 / 上限」用它
     * @param contextPercent P87：本窗当前占用（op=get 回的整数百分比；读不到时是 null）
     * @param contextPercentReason P105：读不到时的原因码（op=get 回的 contextPercentReason），面板翻成「读不到：<原因>」
     * @param confirmText 确认按钮的文案（「接管此工程」/「交出总控」）
     */
    function TakeoverPanel({
      title, settings, models, contextPercent, contextPercentReason, queueInfo, busy, confirmText,
      onToggle, onPercent, onPercentToggle, onModel, onEffort, onRunning, onCancel, onConfirm, t,
      gitStatus, onGitExpand, onGitPaths, onGitPathsBlur, onGitCandidateToggle, onGitScanRefresh, onGitManualToggle,
      onGitAsk, onGitBaselineCancel, onGitBaselineConfirm, onGitIncludeDirty,
    }) {
      /**
       * P138：面板顶部那一行「在跑 3 / 排队 0（上限 6）」。
       * 在跑 / 排队是队列现况（op=get 回包的 queue；没读到就是 0 / 0），上限取面板里正在选的值——
       * 点「接管此工程」才写文件，所以换下拉时这一行的上限立刻跟着变，不用先保存。
       */
      const queueNow = queueInfo !== null && typeof queueInfo === 'object' ? queueInfo : DEFAULT_QUEUE_INFO;
      const queueLimit = runningLimitOf(settings['maxRunningWindows']);
      const queueLine = h('div', {
        'data-p9-queue-line': '',
        style: { fontSize: '12px', lineHeight: '1.5', color: '#374151' },
      }, String(t('queue_line'))
        .replace('{running}', String(queueNow.running))
        .replace('{queued}', String(queueNow.queued))
        .replace('{limit}', String(queueLimit)));

      const row = (key, label, description) => h('label', {
        'data-p9-setting-row': key,
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          cursor: busy ? 'default' : 'pointer',
        },
      },
      h('input', {
        type: 'checkbox',
        'data-p9-setting': key,
        checked: settings[key] === true,
        disabled: busy,
        onChange: event => onToggle(key, event?.target?.checked === true),
        style: { marginTop: '3px', flex: '0 0 auto' },
      }),
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
      h('b', { style: { fontSize: '13px', fontWeight: 600 } }, label),
      h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, description)));

      // P86：第四项 = 勾选框（开/关）+ 六档下拉（30/40/50/60/70/80，0 那一档显示「关闭」）。
      // 勾选框只管开关：勾上沿用上次选的档（缺省 70），取消勾选写回 0；下拉直接选档就等于开启。
      // P167：50% 那条的「推荐」是选项文案的一部分：小号弱色，不另占一行，也不影响任何判定；40% 不带推荐标记。
      const percent = handoffPercentOf(settings['handoffAtContextPercent']);
      // P87：选的档位低于本窗当前占用时，就在下拉下面当场说一句「下次收尾会立刻交接（当前约 N%）」——
      // 让人知道点下去马上换窗。没选（0）/ 没有当前数 / 选得比当前高，一律不出这一行，连空行都不留。
      const contextNow = typeof contextPercent === 'number' && Number.isFinite(contextPercent) ? contextPercent : null;
      const willHandoffNow = percent > 0 && contextNow !== null && percent < contextNow;
      // P105：面板里固定显示「当前约 N%」；读不到就把原因摆出来（「读不到：<原因>」），不留空。
      // 原因码由 Host 回包的 contextPercentReason 给，界面只负责翻成一句人话。
      const CONTEXT_REASON_KEYS = {
        'no-token-meter': 'reason_no_token_meter',
        'inject-callback-empty': 'reason_no_token_meter',
        'context-pressure-threw': 'reason_no_token_meter',
        'no-pressure-tokens': 'reason_no_usage',
        'no-usage': 'reason_no_usage',
        'no-context-window': 'reason_no_window',
        'no-session': 'reason_no_session',
        'no-sessions-service': 'reason_no_session',
        'sessions-threw': 'reason_no_session',
        'session-get-threw': 'reason_no_session',
        'no-events': 'reason_no_events',
        'bad-value': 'reason_bad_value',
      };
      const unreadableText = () => {
        const code = typeof contextPercentReason === 'string' ? contextPercentReason : '';
        const reasonKey = code !== '' ? CONTEXT_REASON_KEYS[code] : undefined;
        // P122：没有原因码（或码不在表里）就说「拿不到当前占用」，不再留一句说不清的兜底文案。
        const reason = t(reasonKey !== undefined ? reasonKey : 'reason_unavailable');
        return String(t('handoff_unreadable')).replace('{reason}', reason);
      };
      const contextLine = contextNow !== null
        ? h('span', {
          'data-p9-context-now': '',
          style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' },
        }, String(t('handoff_now')).replace('{percent}', String(contextNow)))
        : h('span', {
          'data-p9-context-unreadable': '',
          role: 'note',
          style: { fontSize: '12px', lineHeight: '1.5', color: '#9ca3af' },
        }, unreadableText());
      const percentOptionChildren = choice => {
        if (choice === 0) return [t('handoff_off')];
        if (choice === HANDOFF_PERCENT_RECOMMENDED) {
          return [
            `${choice}%`,
            h('span', {
              'data-p9-handoff-badge': 'recommended',
              style: { fontSize: '11px', color: '#9ca3af', marginLeft: '2px' },
            }, t('handoff_recommended')),
          ];
        }
        return [`${choice}%`];
      };
      const percentRow = () => h('label', {
        'data-p9-setting-row': 'handoffAtContextPercent',
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          cursor: busy ? 'default' : 'pointer',
        },
      },
      h('input', {
        type: 'checkbox',
        'data-p9-setting': 'handoffAtContextPercent',
        'data-p9-setting-kind': 'switch',
        checked: percent > 0,
        disabled: busy,
        onChange: event => onPercentToggle(event?.target?.checked === true),
        style: { marginTop: '3px', flex: '0 0 auto' },
      }),
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
      h('b', { style: { fontSize: '13px', fontWeight: 600 } }, t('setting_handoff')),
      h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, t('setting_handoff_desc')),
      h('select', {
        'data-p9-setting-select': 'handoffAtContextPercent',
        value: String(percent),
        disabled: busy,
        onChange: event => onPercent(Number(event?.target?.value ?? 0)),
        style: {
          marginTop: '4px',
          height: '26px',
          maxWidth: '120px',
          fontSize: '12px',
          borderRadius: '6px',
          border: '1px solid #d1d5db',
          background: '#fff',
          color: '#111827',
          cursor: busy ? 'default' : 'pointer',
        },
      }, HANDOFF_PERCENT_CHOICES.map(choice => h('option', {
        value: String(choice),
      }, ...percentOptionChildren(choice)))),
      // P105：先摆这一窗现在的占用（或「读不到：<原因>」），再按需加「下次收尾会立刻交接」那句。
      contextLine,
      willHandoffNow ? h('span', {
        'data-p9-handoff-hint': '',
        role: 'note',
        style: { fontSize: '12px', lineHeight: '1.5', color: '#b45309' },
      }, String(t('handoff_hint_now')).replace('{percent}', String(contextNow))) : null));

      // P125：员工默认模型（按 provider 分组）+ 思考程度（按模型自带的档位）。
      // 目录读不到（models 为空：宿主没有 llm 服务、调不通、返回空）时两个下拉都禁用，下面写一句「读不到模型列表」。
      // 没选模型（跟宿主默认）时思考程度也禁用——派活要求 provider 与 model 成对，只给档位没有意义。
      const catalog = Array.isArray(models) ? models : [];
      const modelsUnreadable = catalog.length === 0;
      const pickedProvider = typeof settings._provider === 'string' ? settings._provider : '';
      const pickedModel = typeof settings._model === 'string' ? settings._model : '';
      const pickedEffort = typeof settings._effort === 'string' ? settings._effort : '';
      const groups = modelGroupsOf(catalog);
      const efforts = effortsOfModel(catalog, pickedProvider, pickedModel);
      const selectStyle = {
        marginTop: '4px',
        height: '26px',
        maxWidth: '240px',
        fontSize: '12px',
        borderRadius: '6px',
        border: '1px solid #d1d5db',
        background: '#fff',
        color: '#111827',
        cursor: busy ? 'default' : 'pointer',
      };
      const modelRow = () => {
        // 设置里存的模型若不在目录里（换了 provider、目录暂时读不到），仍照实摆出来，不悄悄跳回「跟宿主默认」。
        const savedMissing = pickedModel !== ''
          && !catalog.some(item => item.provider === pickedProvider && item.model === pickedModel);
        return h('label', {
          'data-p9-setting-row': 'defaultModel',
          style: {
            display: 'flex',
            alignItems: 'flex-start',
            gap: '8px',
            cursor: busy ? 'default' : 'pointer',
          },
        },
        h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
        h('b', { style: { fontSize: '13px', fontWeight: 600 } }, t('setting_model')),
        h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, t('setting_model_desc')),
        h('select', {
          'data-p9-setting-select': 'defaultModel',
          value: pickedModel === '' ? '' : modelValueOf(pickedProvider, pickedModel),
          disabled: busy || modelsUnreadable,
          onChange: event => onModel(String(event?.target?.value ?? '')),
          style: selectStyle,
        },
        h('option', { value: '' }, t('model_follow_host')),
        savedMissing ? h('option', {
          value: modelValueOf(pickedProvider, pickedModel),
        }, `${pickedProvider} / ${pickedModel}${t('model_not_in_catalog')}`) : null,
        ...groups.map(group => h('optgroup', { label: group.provider },
          ...group.models.map(model => h('option', {
            value: modelValueOf(group.provider, model),
          }, model)))),
        ),
        modelsUnreadable ? h('span', {
          'data-p9-models-unreadable': '',
          role: 'note',
          style: { fontSize: '12px', lineHeight: '1.5', color: '#9ca3af' },
        }, t('models_unreadable')) : null));
      };
      const effortRow = () => h('label', {
        'data-p9-setting-row': 'defaultReasoningEffort',
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          cursor: busy ? 'default' : 'pointer',
        },
      },
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
      h('b', { style: { fontSize: '13px', fontWeight: 600 } }, t('setting_effort')),
      h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, t('setting_effort_desc')),
      h('select', {
        'data-p9-setting-select': 'defaultReasoningEffort',
        value: pickedEffort,
        disabled: busy || modelsUnreadable || pickedModel === '',
        onChange: event => onEffort(String(event?.target?.value ?? '')),
        style: selectStyle,
      },
      h('option', { value: '' }, t('effort_follow_model')),
      ...efforts.map(effort => h('option', { value: effort }, effort)),
      )));

      /**
        * P301：唯一「执行容量（1–8；1=串行）」下拉；不再有独立并行开关行。
       * 值来自设置文件里的 maxRunningWindows（op=get 回包 settings）；写回走确认按钮那一侧（settingsFromPanel）。
       */
      const runningRow = () => h('label', {
        'data-p9-setting-row': 'maxRunningWindows',
        style: {
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          cursor: busy ? 'default' : 'pointer',
        },
      },
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
      h('b', { style: { fontSize: '13px', fontWeight: 600 } }, t('setting_running')),
      h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } },
        String(t('setting_running_desc')).replace('{timeout}', String(queueNow.timeout))),
      h('select', {
        'data-p9-setting-select': 'maxRunningWindows',
        value: String(runningLimitOf(settings['maxRunningWindows'])),
        disabled: busy,
        onChange: event => onRunning(Number(event?.target?.value ?? RUNNING_WINDOWS_DEFAULT)),
        style: selectStyle,
      }, RUNNING_WINDOWS_CHOICES.map(choice => h('option', {
        value: String(choice),
      }, String(choice)))),
      ));

      /**
       * P177：Git 管理分组（默认折叠；键盘可达：组头是原生 button，带 aria-expanded / aria-controls）。
       * - 启用 Git 管理：复选框（onToggle('gitEnabled', checked)）；
       * - 受管目录：自动检测候选目录并勾选（与常驻设置页同一选择器）；手动填写收在折叠区；
       * - 错误写在选择器下方；
       * - 模式 / 自动推送：只读文字，不摆下拉、勾选框等可用控件；
       * - 状态行：只在启用且展开时由 DispatchSwitch 发 op=git-status；未启用时本地显示「未启用」、零请求。
       */
      const gitOn = settings['gitEnabled'] === true;
      const gitExpanded = settings['_gitOpen'] === true;
      const gitError = settings['_gitError'] ?? null;
      const gitAsk = settings['_gitAsk'] !== null && typeof settings['_gitAsk'] === 'object' ? settings['_gitAsk'] : null;
      let gitBaselineLabel = null;
      const gitStatusView = (() => {
        if (!gitOn) return { state: 'disabled', text: String(t('git_status_disabled')) };
        if (!gitExpanded) return null;
        const probe = gitStatus;
        if (probe === null || probe === undefined || probe.phase === 'loading') {
          return { state: 'loading', text: String(t('git_status_loading')) };
        }
        if (probe.phase === 'error') {
          return { state: 'error', text: String(t('git_status_failed')).replace('{reason}', typeof probe.message === 'string' ? probe.message : '') };
        }
        const value = probe.value !== null && typeof probe.value === 'object' ? probe.value : {};
        const lines = [typeof value.text === 'string' && value.text !== ''
          ? value.text
          : String(t('git_status_failed')).replace('{reason}', '没有回包内容')];
        if (typeof value.worktreeText === 'string' && value.worktreeText !== '') lines.push(value.worktreeText);
        if (typeof value.hint === 'string' && value.hint !== '') lines.push(value.hint);
        if (value.state === 'no-repo') gitBaselineLabel = String(t('git_baseline_ask_new'));
        else if (value.state === 'ready' && value.initialized !== true) {
          gitBaselineLabel = value.repo?.hasCommit === true
            ? String(t('git_baseline_ask_existing'))
            : String(t('git_baseline_ask_empty'));
        }
        return { state: typeof value.state === 'string' ? value.state : 'ready', text: lines.join('\n') };
      })();
      const gitGroup = h('div', {
        'data-p9-git-group': '',
        style: {
          border: '1px solid #e5e7eb',
          borderRadius: '8px',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          minWidth: 0,
          overflowWrap: 'anywhere',
          flex: '0 0 auto',
        },
      },
      h('div', {
        role: 'button',
        tabIndex: 0,
        'data-p9-git-toggle': '',
        'aria-expanded': gitExpanded ? 'true' : 'false',
        'aria-controls': 'p9-git-group-body',
        onClick: () => { if (typeof onGitExpand === 'function') onGitExpand(!gitExpanded); },
        onKeyDown: event => {
          if (event?.key !== 'Enter' && event?.key !== ' ') return;
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (typeof onGitExpand === 'function') onGitExpand(!gitExpanded);
        },
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          width: '100%',
          padding: '2px 0',
          border: 'none',
          background: 'transparent',
          color: '#111827',
          fontSize: '13px',
          textAlign: 'left',
          cursor: 'pointer',
        },
      },
      h('span', { style: { fontWeight: 600 } }, t('git_group')),
      h('span', {
        'data-p9-git-summary': '',
        style: { fontSize: '12px', color: '#6b7280', fontWeight: 400 },
      }, gitOn ? t('git_group_on') : t('git_group_off')),
      h('span', { 'aria-hidden': true, style: { marginLeft: 'auto', fontSize: '11px', color: '#6b7280' } }, gitExpanded ? '▾' : '▸')),
      gitExpanded ? h('div', {
        id: 'p9-git-group-body',
        role: 'group',
        'aria-label': t('git_group'),
        style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 },
      },
      h('label', {
        'data-p9-git-row': 'gitEnabled',
        style: { display: 'flex', alignItems: 'flex-start', gap: '8px', cursor: busy ? 'default' : 'pointer' },
      },
      h('input', {
        type: 'checkbox',
        'data-p9-setting': 'gitEnabled',
        checked: gitOn,
        disabled: busy,
        onChange: event => onToggle('gitEnabled', event?.target?.checked === true),
        style: { marginTop: '3px', flex: '0 0 auto' },
      }),
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 } },
      h('b', { style: { fontSize: '13px', fontWeight: 600 } }, t('git_enable')),
      h('span', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, t('git_enable_desc')))),
      h('div', {
        'data-p9-git-row': 'gitManagedPaths',
        style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 },
      },
      renderGitCandidatePicker({
        draft: settings, gitOn, locked: busy === true, t, variant: 'panel',
        onRefresh: () => { if (typeof onGitScanRefresh === 'function') onGitScanRefresh(); },
        onToggleCandidate: (pathValue, checked) => { if (typeof onGitCandidateToggle === 'function') onGitCandidateToggle(pathValue, checked); },
        onManualToggle: () => { if (typeof onGitManualToggle === 'function') onGitManualToggle(); },
        onManualChange: value => { if (typeof onGitPaths === 'function') onGitPaths(value); },
        errorText: gitError !== null ? gitErrorText(t, gitError) : '',
      })),
      h('div', {
        'data-p9-git-row': 'gitMode',
        style: { display: 'flex', flexWrap: 'wrap', gap: '4px', fontSize: '12px', lineHeight: '1.5' },
      },
      h('span', { style: { color: '#6b7280' } }, `${t('git_mode_label')}：`),
      h('span', { 'data-p9-git-mode': '', style: { color: '#111827' } }, t('git_mode_value'))),
      h('div', {
        'data-p9-git-row': 'gitAutoPush',
        style: { display: 'flex', flexWrap: 'wrap', gap: '4px', fontSize: '12px', lineHeight: '1.5' },
      },
      h('span', { style: { color: '#6b7280' } }, `${t('git_autopush_label')}：`),
      h('span', { 'data-p9-git-autopush': '', style: { color: '#111827' } }, t('git_autopush_value'))),
      h('div', {
        'data-p9-git-status-row': '',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '2px',
          minWidth: 0,
          fontSize: '12px',
          lineHeight: '1.5',
          paddingTop: '6px',
          borderTop: '1px solid #f3f4f6',
        },
      },
      h('span', { style: { color: '#6b7280' } }, t('git_status_label')),
      h('div', {
        'data-p9-git-status': '',
        'data-state': gitStatusView === null ? 'idle' : gitStatusView.state,
        role: 'status',
        'aria-live': 'polite',
        style: {
          color: gitStatusView !== null && (gitStatusView.state === 'error' || gitStatusView.state === 'invalid') ? '#b91c1c' : '#111827',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        },
      }, gitStatusView === null ? '' : gitStatusView.text)),
      gitBaselineLabel !== null ? h('button', {
        type: 'button',
        'data-p9-git-baseline-ask': '',
        disabled: busy,
        onClick: () => { if (typeof onGitAsk === 'function') onGitAsk(); },
        style: {
          height: '30px',
          padding: '0 12px',
          border: '1px solid #2f7cf6',
          borderRadius: '8px',
          background: '#fff',
          color: '#1d4ed8',
          fontSize: '12px',
          cursor: busy ? 'default' : 'pointer',
          alignSelf: 'flex-start',
          maxWidth: '100%',
          whiteSpace: 'normal',
        },
      }, gitBaselineLabel) : null,
      gitAsk !== null ? (() => {
        const loading = gitAsk.phase !== 'ready';
        const plan = loading ? {} : gitAsk;
        const dirtyCount = Array.isArray(plan.dirtyPaths) ? plan.dirtyPaths.length : 0;
        const needsDirty = plan.needsDirtyConfirm === true;
        const title = plan.needsInit === true
          ? String(t('git_baseline_title_new'))
          : String(t('git_baseline_title_existing'));
        const confirmLabel = needsDirty
          ? String(t('git_baseline_confirm_dirty'))
          : (plan.needsInit === true || plan.hasHead !== true
            ? String(t('git_baseline_confirm_new'))
            : String(t('git_baseline_confirm_existing')));
        const canConfirm = busy !== true && loading !== true && (needsDirty !== true || gitAsk.includeDirty === true);
        return h('div', {
          'data-p9-git-confirm': '',
          'data-state': loading ? 'loading' : 'ready',
          role: 'alertdialog',
          'aria-modal': 'false',
          'aria-label': loading ? String(t('git_baseline_loading')) : title,
          style: {
            border: '1px solid #93c5fd',
            borderRadius: '8px',
            background: '#eff6ff',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            minWidth: 0,
            fontSize: '12px',
            lineHeight: 1.55,
          },
        },
        loading ? h('div', { style: { color: '#1e3a8a' } }, t('git_baseline_loading')) : [
          h('b', { style: { fontSize: '13px', color: '#1e3a8a' } }, title),
          typeof plan.message === 'string' && plan.message !== '' ? h('div', { 'data-p9-git-confirm-message': '', style: { color: '#1f2937' } }, plan.message) : null,
          plan.needsInit === true ? h('div', {
            'data-p9-git-confirm-dir': '',
            style: { color: '#1f2937', fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', overflowWrap: 'anywhere' },
          }, String(t('git_baseline_dir')).replace('{dir}', String(plan.repoRoot ?? ''))) : null,
          h('div', { 'data-p9-git-confirm-count': '', style: { color: '#1f2937' } },
            String(t('git_baseline_count')).replace('{count}', String(plan.fileCount ?? 0))),
          h('div', { 'data-p9-git-confirm-exclusions': '', style: { color: '#374151' } }, t('git_baseline_exclusions')),
          needsDirty ? h('label', {
            'data-p9-git-dirty-row': '',
            style: { display: 'flex', alignItems: 'flex-start', gap: '6px', color: '#1f2937', cursor: busy ? 'default' : 'pointer' },
          },
          h('input', {
            type: 'checkbox',
            'data-p9-git-include-dirty': '',
            checked: gitAsk.includeDirty === true,
            disabled: busy,
            onChange: event => { if (typeof onGitIncludeDirty === 'function') onGitIncludeDirty(event?.target?.checked === true); },
            style: { marginTop: '3px', flex: '0 0 auto' },
          }),
          h('span', { style: { overflowWrap: 'anywhere' } },
            String(t('git_baseline_dirty')).replace('{count}', String(dirtyCount)))) : null,
          needsDirty ? h('div', { 'data-p9-git-dirty-hint': '', style: { color: '#92400e' } }, t('git_baseline_dirty_hint')) : null,
          needsDirty !== true && plan.needsInit !== true && plan.hasHead === true
            ? h('div', { 'data-p9-git-clean-hint': '', style: { color: '#374151' } }, t('git_baseline_clean')) : null,
          h('div', { style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '6px', marginTop: '2px' } },
          h('button', {
            type: 'button',
            'data-p9-git-baseline-cancel': '',
            disabled: busy,
            onClick: () => { if (typeof onGitBaselineCancel === 'function') onGitBaselineCancel(); },
            style: {
              height: '28px', padding: '0 10px', border: '1px solid #d1d5db', borderRadius: '7px',
              background: '#fff', color: '#111827', fontSize: '12px', cursor: busy ? 'default' : 'pointer',
            },
          }, t('git_baseline_cancel')),
          h('button', {
            type: 'button',
            'data-p9-git-baseline-confirm': '',
            disabled: canConfirm !== true,
            onClick: () => { if (typeof onGitBaselineConfirm === 'function') onGitBaselineConfirm(); },
            style: {
              minHeight: '28px', padding: '2px 10px', border: 'none', borderRadius: '7px',
              background: canConfirm ? '#2f7cf6' : 'rgba(47,124,246,0.45)', color: '#fff', fontSize: '12px',
              cursor: canConfirm ? 'pointer' : 'default', whiteSpace: 'normal', maxWidth: '100%',
            },
          }, busy ? t('busy') : confirmLabel))]);
      })() : null) : null);

      const overlay = h('div', {
        'data-p9-takeover-ask': '',
        'data-p9-settings-panel': '',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(17,24,39,0.42)',
        },
      },
      h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        style: {
          width: 'min(440px, 92vw)',
          maxHeight: '92vh',
          padding: '18px 18px 14px',
          boxSizing: 'border-box',
          borderRadius: '12px',
          background: '#ffffff',
          boxShadow: '0 24px 70px rgba(0,0,0,0.38)',
          color: '#111827',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          overflow: 'hidden',
        },
      },
      h('b', { style: { fontSize: '14px' } }, title),
      queueLine,
      h('div', {
        'data-p9-settings-scroll': '',
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          flex: '1 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          paddingRight: '4px',
        },
      },
      row('hideWorkerRows', t('setting_hide'), t('setting_hide_desc')),
      row('fullAutopilot', t('setting_auto'), t('setting_auto_desc')),
      row('notifyOnWorkerIdle', t('setting_idle'), t('setting_idle_desc')),
      modelRow(),
      effortRow(),
      percentRow(),
      runningRow(),
      gitGroup),
      h('div', { style: { fontSize: '12px', lineHeight: '1.5', color: '#6b7280' } }, t('panel_hint')),
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' } },
      h('button', {
        type: 'button',
        'data-p9-ask-cancel': '',
        disabled: busy,
        onClick: onCancel,
        style: {
          height: '30px',
          padding: '0 14px',
          border: '1px solid #d1d5db',
          borderRadius: '8px',
          background: '#fff',
          color: '#111827',
          fontSize: '13px',
          cursor: busy ? 'default' : 'pointer',
        },
      }, t('cancel')),
      h('button', {
        type: 'button',
        'data-p9-ask-confirm': '',
        disabled: busy,
        onClick: onConfirm,
        style: {
          height: '30px',
          padding: '0 14px',
          border: 'none',
          borderRadius: '8px',
          background: busy ? 'rgba(47,124,246,0.6)' : '#2f7cf6',
          color: '#fff',
          fontSize: '13px',
          cursor: busy ? 'default' : 'pointer',
        },
      }, busy ? t('busy') : confirmText))));

      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') {
        return ReactDOM.createPortal(overlay, document.body);
      }
      return overlay;
    }

    /**
     * P72：把员工窗行从侧栏藏起来（只做显示层）。
     *
     * - 页面加载后立刻拉一次名单，之后每 5 秒一次（新开的员工窗也会随后藏起来）；
     * - 名单来自 Host 半侧 GET /api/p9-worker-sessions（它现读账本，不写任何文件）；
     * - 规则写进 <style id="dsh-hide-worker-rows">，行键形状是 `session:<会话 id>`；
     * - 诊断口 window.__dshHideWorkers = { builtAt, count, applied, sample, … }：
     *   count = 名单条数，applied = 实际写进 style 的规则条数；
     * - P74 体检自报：首次 / 名单变了 / 满 60 秒 POST 一份 { at, url, builtAt, enabled, configSeen,
     *   fetchStatus, count, applied, matched, matchedSample, styleInjected, rowKeysSample, err }
     *   到 /api/p9-hide-report，由 Host 落进 %DSH_HOME%\logs\侧栏隐藏.jsonl；上报失败静默。
     * - 临时看回来：window.__dshHideWorkers.showAll() / hideAll()（只影响本次页面，不改配置）。
     *
     * P81：开关改由 `setSettings(settings)` 推：值来自 op=get 回包的 `settings.hideWorkerRows`。
     * 页面挂起来到第一次 get 回包之间按缺省（config 里的值，缺省就是开）。
     *
     * P117/P157：「展开其余 N 个会话」这颗按钮上的 N = 还没渲染出来的非员工会话数。
     * - 只认宿主自己给的 `data-row-key="overflow:<分组键>"`（WorkspaceBrowser.tsx 里那颗按钮），
     *   文案里的第一段数字换掉，句子其余部分一个字不动；
     * - 每次名单到手（applyCss 一跑就跟一次）+ 侧栏结构一变（MutationObserver 观察 `[role="tree"]`，
     *   0 毫秒合并一次）都重算，所以展开 / 折叠 / 换视图后跟着更新；
     * - 被藏员工窗占掉的水位线名额自动补回：可见非员工不到 min(5, 整组非员工总数) 时替用户点宿主按钮，
     *   同一状态只点一次；开关关掉时一个都不点；
     * - 数字 > 0 绝不收起按钮；数字为 0（剩下的全是员工窗）才收起来（inline display:none）；
     * - 原文案存在每个按钮的 record 里，开关一关（或实例 stop）就写回宿主原句、放开按钮。
     *
     * 没有 document 的场合（Node 里挂 client.js 自查）直接跳过：这段只管浏览器界面。
     * @param ctx 客户端上下文（本段只用同源 fetch，走浏览器自己的登录 cookie）
     * @param config cordis.patch.yml 里 switch 模块的 config（hideWorkerRows 现在只是缺省值）
     * @param options 自查注入：{ doc, fetch, timers, win, MutationObserver }（缺省用全局）
     * @returns 诊断口对象（含 stop：停轮询、摘样式表、还原溢出文案）；不是浏览器返回 null
     */
    function installWorkerHider(ctx, config, options) {
      const opts = options !== null && typeof options === 'object' ? options : {};
      const doc = opts.doc ?? (typeof document === 'undefined' ? null : document);
      if (doc === null || doc === undefined
        || typeof doc.createElement !== 'function' || doc.documentElement === null) {
        return null;
      }
      const win = opts.win ?? (typeof window === 'undefined' ? null : window);
      const fetchFn = typeof opts.fetch === 'function'
        ? opts.fetch
        : (typeof fetch === 'function' ? fetch : null);
      const timers = opts.timers !== null && typeof opts.timers === 'object'
        ? opts.timers
        : {
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: id => clearInterval(id),
          // P117：页面结构变了要尽快重算一次「展开其余 N 个会话」，用 0 毫秒的 timeout 把连着的几次变更并成一次。
          ...(typeof setTimeout === 'function' ? { setTimeout: (fn, ms) => setTimeout(fn, ms) } : {}),
          ...(typeof clearTimeout === 'function' ? { clearTimeout: id => clearTimeout(id) } : {}),
        };
      const state = {
        // P81：设置还没到手时按缺省（缺省即开，只有显式 false 才关）；configSeen 记设置有没有到手。
        enabled: hideEnabled(config),
        configSeen: configSeenHideKey(config),
        ids: [],
        /** P118/P157：服务端给的分组计数（工作区 id → 整组被藏的员工窗数）；空对象 = 不知道未渲染员工窗数，文案保持宿主原数。 */
        groups: {},
        /** P155：服务端给的名单来源计数（账本 / 读不到身份 / 非员工），随自报进诊断日志。 */
        sources: { 账本: 0, 读不到身份: 0, 非员工: 0 },
        /** P135：会话 id → 状态点（来自看板回包的 sessions）；这一轮拉不到就沿用上一轮，不让点闪。 */
        dotMap: {},
        dotError: null,
        applied: 0,
        builtAt: new Date().toISOString(),
        suspended: false,
        sessionId: '',
        fetchStatus: 0,
        fetchError: null,
        styleError: null,
        reportError: null,
        styleInjected: false,
        lastReportAt: 0,
        reportedOnce: false,
        /** P113：本份实例是否已停；停了之后在飞的请求不再写样式、不再自报。 */
        stopped: false,
      };

      /** P113：本份实例写进 head 的那张样式表；stop 时要把它从页面上摘掉。 */
      let styleNode = null;
      /** P135：状态点那张样式表（与藏员工窗那张分开保管），以及「一次只飞一个」的点数请求。 */
      let dotStyleNode = null;
      let dotsBusy = false;

      /**
       * 样式表：等 document.head 可用再插；同一 id 只留一张（整段替换，历史残留的重复表清掉）。
       * 失败把原因写进 state.styleError，随体检自报进日志，不抛给页面。
       */
      const applyCss = () => {
        // P113：本份已停就不再往页面上写样式（在飞的那次请求回来也不许复活）。
        if (state.stopped === true) return;
        const css = state.suspended || !state.enabled ? '' : workerRowCss(state.ids, true);
        try {
          const head = doc.head ?? null;
          if (head === null || typeof head.appendChild !== 'function') {
            throw new Error('document.head 还没就绪，样式暂未注入');
          }
          let style = typeof doc.getElementById === 'function' ? doc.getElementById(HIDE_STYLE_ID) : null;
          if (style !== null && String(style.tagName ?? '').toLowerCase() !== 'style') style = null;
          if (style === null) {
            style = doc.createElement('style');
            style.id = HIDE_STYLE_ID;
          }
          if (style.parentNode !== head) head.appendChild(style);
          if (typeof doc.querySelectorAll === 'function') {
            const twins = doc.querySelectorAll(`style[id="${HIDE_STYLE_ID}"]`);
            for (let index = 1; index < (twins?.length ?? 0); index += 1) {
              if (twins[index] !== style && typeof twins[index].remove === 'function') twins[index].remove();
            }
          }
          styleNode = style;
          // 整段替换：textContent 一赋值就是全量换掉，不是往旧文本后面接。
          if (style.textContent !== css) {
            style.textContent = css;
            state.builtAt = new Date().toISOString();
          }
          state.applied = css === '' ? 0 : css.split('\n').length;
          state.styleInjected = style.parentNode === head;
          state.styleError = null;
        } catch (error) {
          state.applied = 0;
          state.styleInjected = false;
          state.styleError = error instanceof Error ? error.message : String(error);
        }
        diag.builtAt = state.builtAt;
        diag.applied = state.applied;
        diag.count = state.enabled ? state.ids.length : 0;
        diag.sample = state.ids.slice(0, 3);
        diag.suspended = state.suspended;
        // P117：样式一改就跟一次「展开其余 N 个会话」的账，别等下一轮轮询。
        syncOverflowCounts();
      };

      /**
       * P135：状态点那张样式表——只在 head 里留一张（同一 id），stop 时摘掉。
       * 与藏员工窗的样式表分开：隐藏开关关掉要还原行显示，但状态点与隐藏无关，照旧在。
       */
      const applyDotCss = () => {
        if (state.stopped === true) return;
        const css = stateDotCss();
        try {
          const head = doc.head ?? null;
          if (head === null || typeof head.appendChild !== 'function') return;
          let style = typeof doc.getElementById === 'function' ? doc.getElementById(DOT_STYLE_ID) : null;
          if (style !== null && String(style.tagName ?? '').toLowerCase() !== 'style') style = null;
          if (style === null) {
            style = doc.createElement('style');
            style.id = DOT_STYLE_ID;
          }
          if (style.parentNode !== head) head.appendChild(style);
          if (style.textContent !== css) style.textContent = css;
          dotStyleNode = style;
        } catch {
          // 写不进去就只少了几个点，不影响藏员工窗
        }
      };

      /**
       * P135：拉一次看板回包的 `sessions`，把状态点落到侧栏会话行上。
       * - 失败不清空上一轮的点（网络一抖不该让整列点消失），只把原因记进诊断口；
       * - 与藏员工窗的名单各自拉：筛的是同一本账，但一边是「要不要藏」，一边是「现在什么状态」。
       * @returns {Promise<{count:number, marked:number, rows:number, error:string|null}>}
       */
      const refreshDots = async () => {
        if (state.stopped === true || fetchFn === null || dotsBusy === true) {
          return diag.dots;
        }
        dotsBusy = true;
        try {
          const params = ['format=json'];
          if (state.sessionId !== '') params.push(`sessionId=${encodeURIComponent(state.sessionId)}`);
          const response = await fetchFn(`${CHANNEL}/${DOT_ENDPOINT}?${params.join('&')}`, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (state.stopped === true) return diag.dots;
          if (response === null || response === undefined || response.ok !== true) {
            throw new Error(`HTTP ${response === null || response === undefined ? 0 : response.status}`);
          }
          const body = await response.json();
          state.dotMap = dotsFromBoard(body);
          state.dotError = null;
        } catch (error) {
          state.dotError = error instanceof Error ? error.message : String(error);
        } finally {
          dotsBusy = false;
        }
        const result = applyStateDots(doc, state.dotMap);
        diag.dots = {
          count: Object.keys(state.dotMap).length,
          marked: result.marked,
          rows: result.rows,
          error: state.dotError,
        };
        return diag.dots;
      };

      /**
       * P117：每颗「展开其余 N 个会话」按钮上一次的原文案与显示态。
       * 按节点存；节点被 React 换掉后旧记录在下一轮清掉（不按 id 存，避免键猜错）。
       */
      const overflowRecords = new Map();      /** P117：观察侧栏树结构用的观察器（页面没有 MutationObserver 时就只靠轮询与 applyCss）。 */
      let overflowObserver = null;
      let overflowObserverRoot = null;
      /** P117：合并连着的几次结构变化，0 毫秒后再算。 */
      let overflowSyncTimer = null;

      /**
       * P117/P118/P157：把「展开其余 N 个会话」的 N 重算成「还没渲染出来的非员工会话数」并落到页面上；
       * 被藏员工窗占掉的水位线名额由这里替用户点宿主自己的按钮补回来。
       *
       * 每轮按按钮分组读两样东西：已渲染的会话行（rendered）与其中命中隐藏名单的行（hidden）。
       * 尚未渲染的员工窗数 = 服务端 groups[组] − hidden（不小于 0）；按钮数字 = 宿主原文 N − 尚未渲染的员工窗数。
       * 自动补位条件：开关生效、已注入隐藏样式、这一组确实藏了已渲染员工窗（hidden > 0）、
       * 可见非员工 < min(5, 整组非员工总数)、且还有非员工没渲染。点宿主按钮一次（由宿主自己推进水位），
       * 同一轮最多点一颗；宿主重渲染后由观察器 / 下一轮轮询再算。幂等靠 record.autoClickSignature：
       * 「宿主原文 + 已渲染行数 + 已藏行数」没变就不再点，所以刷新、重渲染、观察器抖动都不会来回点。
       */
      const syncOverflowCounts = () => {
        if (state.stopped === true) return;
        if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return;
        let buttons;
        try {
          buttons = Array.from(doc.querySelectorAll(`[data-row-key^="${ROW_KEY_OVERFLOW_PREFIX}"]`) ?? []);
        } catch {
          return;
        }
        // 只有样式真的注进去了、行真的被藏起来了，减这个数才有意义。
        const active = state.enabled === true && state.suspended !== true && state.styleInjected === true;
        const hiddenKeys = active
          ? new Set(state.ids.map(id => `${ROW_KEY_SESSION_PREFIX}${id}`))
          : new Set();
        const rowStats = countRowsByOverflow(doc, hiddenKeys);
        const next = new Map();
        let patched = 0;
        let hiddenButtons = 0;
        let autoClicks = 0;
        let clickedThisPass = false;
        for (const button of buttons) {
          if (button === null || button === undefined) continue;
          const record = overflowRecords.get(button)
            ?? { hostText: null, patched: null, patchedRendered: null, hostRendered: null, display: null, autoClickSignature: null };
          next.set(button, record);
          const stats = rowStats.get(button) ?? { rendered: 0, hidden: 0 };
          // P157：只减「还没渲染出来的员工窗」；已渲染被藏的行早已不在宿主 hiddenCount 里，不能再减。
          const unrenderedWorkers = active === true
            ? unrenderedWorkersOfGroup(state.groups, button, stats.hidden)
            : 0;
          const result = applyOverflowCount(button, record, unrenderedWorkers, active, stats.rendered);
          if (result.patched === true) patched += 1;
          if (result.hiddenButton === true) hiddenButtons += 1;
          if (active !== true || result.collapsed === true) {
            record.autoClickSignature = null;
            continue;
          }
          const visibleNonworkers = Math.max(0, stats.rendered - stats.hidden);
          const numbers = overflowNumbersOf(result.hostText, visibleNonworkers, unrenderedWorkers);
          // 只有真的藏掉了已渲染员工窗、并且还差一屏非员工时，才替用户补位；不凭空点。
          const shouldAuto = stats.hidden > 0 && numbers.matched === true && numbers.shouldExpand === true;
          if (shouldAuto !== true) {
            record.autoClickSignature = null;
            continue;
          }
          const signature = `${result.hostText}\u0000${stats.rendered}\u0000${stats.hidden}`;
          if (record.autoClickSignature === signature) continue;
          if (clickedThisPass === true || typeof button.click !== 'function') continue;
          record.autoClickSignature = signature;
          autoClicks += 1;
          clickedThisPass = true;
          try {
            button.click();
          } catch {
            // 宿主按钮点不动（节点已离开文档）：这一轮到此为止，签名留着不重试同一状态
          }
        }
        overflowRecords.clear();
        for (const [button, record] of next) overflowRecords.set(button, record);
        diag.overflow = { buttons: next.size, patched, hidden: hiddenButtons, groups: Object.keys(state.groups).length, autoClicks };
        attachOverflowObserver();
      };

      /** P117：连着几次结构变动并成一次重算（没有 setTimeout 就直接算）。 */
      const scheduleOverflowSync = () => {
        if (state.stopped === true || overflowSyncTimer !== null) return;
        const run = () => {
          overflowSyncTimer = null;
          syncOverflowCounts();
        };
        if (typeof timers.setTimeout !== 'function') {
          run();
          return;
        }
        try {
          overflowSyncTimer = timers.setTimeout(run, 0);
        } catch {
          overflowSyncTimer = null;
          run();
        }
      };

      /** P117：找侧栏树根（宿主给的是 role="tree"，比类名稳）；找不到就退回 body。 */
      const overflowObserverTarget = () => {
        let buttons = [];
        try {
          buttons = Array.from(doc.querySelectorAll(`[data-row-key^="${ROW_KEY_OVERFLOW_PREFIX}"]`) ?? []);
        } catch {
          return null;
        }
        let node = buttons[0] ?? null;
        for (let depth = 0; node !== null && node !== undefined && depth < 80; depth += 1) {
          if (attrOf(node, 'role') === 'tree') return node;
          node = node.parentNode ?? null;
        }
        // 找不到树根就不盯整页（消息流每来一个字都会触发，代价太大）：只靠名单轮询与 applyCss 兜。
        return null;
      };

      /**
       * P117：盯住侧栏树。宿主展开 / 折叠、换视图、行重排之后 React 会改这棵树，
       * 这里 0 毫秒后重算一次数字，用户点完就能看到对得上的数。
       */
      const attachOverflowObserver = () => {
        if (state.stopped === true) return;
        const Observer = typeof opts.MutationObserver === 'function'
          ? opts.MutationObserver
          : (typeof win?.MutationObserver === 'function'
            ? win.MutationObserver
            : (typeof MutationObserver === 'function' ? MutationObserver : null));
        if (Observer === null) return;
        const target = overflowObserverTarget();
        if (target === null) return;
        if (overflowObserver !== null && overflowObserverRoot === target) return;
        detachOverflowObserver();
        try {
          const observer = new Observer(() => { scheduleOverflowSync(); });
          observer.observe(target, { childList: true, subtree: true, characterData: true });
          overflowObserver = observer;
          overflowObserverRoot = target;
        } catch {
          overflowObserver = null;
          overflowObserverRoot = null;
        }
      };

      /** P117：摘掉观察器与还没跑的重算。 */
      const detachOverflowObserver = () => {
        if (overflowObserver !== null && typeof overflowObserver.disconnect === 'function') {
          try {
            overflowObserver.disconnect();
          } catch {
            // 观察器已经断开
          }
        }
        overflowObserver = null;
        overflowObserverRoot = null;
        if (overflowSyncTimer !== null && typeof timers.clearTimeout === 'function') {
          try {
            timers.clearTimeout(overflowSyncTimer);
          } catch {
            // 定时器已经跑过
          }
        }
        overflowSyncTimer = null;
      };

      /** 组一份体检正文：名单条数、样式有没有注入、实际命中几行、行键样本、fetch 状态都在里面。 */
      const makeReport = () => {
        let matched = { total: 0, sample: [] };
        let rowKeysSample = [];
        try {
          matched = measureHits(doc, state.ids, 3);
          rowKeysSample = sampleRowKeys(doc, 3);
        } catch (error) {
          state.styleError = error instanceof Error ? error.message : String(error);
        }
        const errors = [state.styleError, state.fetchError, state.reportError]
          .filter(message => typeof message === 'string' && message !== '');
        return buildHideReport({
          url: typeof location !== 'undefined' && location !== null ? String(location.href ?? '') : '',
          builtAt: state.builtAt,
          enabled: state.enabled,
          configSeen: state.configSeen,
          fetchStatus: state.fetchStatus,
          count: state.ids.length,
          applied: state.applied,
          matched: matched.total,
          matchedSample: matched.sample,
          styleInjected: state.styleInjected,
          rowKeysSample,
          /** P155：名单来源计数原样带出去（含「读不到身份」），日志行里能直接看到这一轮放行了几条。 */
          sources: state.sources,
          err: errors.length === 0 ? null : errors.join('；'),
        });
      };

      /** 立刻上报一次；不 await——页面不等日志落地。失败只记一笔，下一份自报带出去。 */
      const reportNow = () => {
        const body = makeReport();
        state.lastReportAt = Date.now();
        state.reportedOnce = true;
        void sendHideReport(body, { fetch: fetchFn }).then(result => {
          state.reportError = result.ok === true ? null : (result.err ?? '上报失败');
        }).catch(() => {});
        return body;
      };

      /** 首次 / 名单变了 / 满 60 秒才报；其余轮次只更新页面。 */
      const maybeReport = reason => {
        if (state.stopped === true) return null;
        if (state.reportedOnce === true && reason !== 'changed' && Date.now() - state.lastReportAt < REPORT_MS) return null;
        return reportNow();
      };

      /** 拉一次名单；失败保留上一轮规则（不把该藏的窗又露出来），错误只进诊断口与自报。 */
      const refresh = async () => {
        // P113：停掉的实例不再拉名单、不再写样式（在飞的那次回来也到此为止）。
        if (state.stopped === true) return diag;
        if (!state.enabled || fetchFn === null) {
          applyCss();
          return diag;
        }
        const query = state.sessionId === '' ? '' : `?sessionId=${encodeURIComponent(state.sessionId)}`;
        try {
          const response = await fetchFn(`${CHANNEL}/${WORKER_ENDPOINT}${query}`, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (state.stopped === true) return diag;
          state.fetchStatus = typeof response?.status === 'number' ? response.status : 0;
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json();
          const ids = Array.isArray(body?.ids) ? body.ids : [];
          const next = [...new Set(ids.filter(id => typeof id === 'string' && id.trim() !== ''))];
          const changed = next.length !== state.ids.length || next.some((id, index) => id !== state.ids[index]);
          state.ids = next;
          // P118：分组计数随名单一起来；服务端没给 / 给的是空对象就退回 P117 的已渲染行口径。
          state.groups = normalizeGroups(body?.groups);
          diag.groups = state.groups;
          // P155：名单来源计数（账本 / 读不到身份 / 非员工）随名单一起来，自报原样带进诊断日志。
          state.sources = normalizeSources(body?.sources);
          diag.sources = state.sources;
          state.fetchError = null;
          diag.lastError = null;
          diag.lastFetchAt = new Date().toISOString();
          applyCss();
          maybeReport(changed ? 'changed' : 'tick');
          return diag;
        } catch (error) {
          state.fetchError = error instanceof Error ? error.message : String(error);
          diag.lastError = state.fetchError;
          applyCss();
          maybeReport('tick');
        }
        return diag;
      };

      /** 临时看全部行（只影响本次页面，不改配置）。 */
      const showAll = () => {
        state.suspended = true;
        applyCss();
        return { count: diag.count, applied: diag.applied, suspended: state.suspended };
      };

      /** 恢复隐藏（只影响本次页面，不改配置）。 */
      const hideAll = () => {
        state.suspended = false;
        applyCss();
        return { count: diag.count, applied: diag.applied, suspended: state.suspended };
      };

      /** 当前会话换了就带上它的 id 再拉：Host 按它的 cwd 找对应项目的账本。 */
      const setSession = sessionId => {
        const id = typeof sessionId === 'string' ? sessionId.trim() : '';
        if (id === '' || id === state.sessionId) return diag;
        state.sessionId = id;
        refresh();
        void refreshDots();
        return diag;
      };

      /**
       * P81：设置到了就换开关。值来自 op=get 回包的 settings（前端唯一真相源）；
       * 传进来的不是对象（读不到设置）也按缺省 true 处理，不把员工窗露出来。
       * 值没变就只同步诊断口，不重写样式、不重拉名单。
       */
      const setSettings = settings => {
        const next = hideEnabled(settings);
        state.configSeen = configSeenHideKey(settings);
        diag.configSeen = state.configSeen;
        if (next === state.enabled) return diag;
        state.enabled = next;
        diag.enabled = next;
        applyCss();
        if (next) refresh();
        return diag;
      };

      const diag = {
        builtAt: state.builtAt,
        count: 0,
        applied: 0,
        sample: [],
        enabled: state.enabled,
        configSeen: state.configSeen,
        suspended: false,
        lastError: null,
        lastFetchAt: null,
        /** P117/P157：侧栏「展开其余 N 个会话」的现状：找到几颗按钮、改了几颗、收起了几颗、这一轮替用户补位点了几次。 */
        overflow: { buttons: 0, patched: 0, hidden: 0, groups: 0, autoClicks: 0 },
        /** P118：服务端给的分组计数原样留一份（工作区 id → 该组被藏的员工窗数），自查与诊断都看它。 */
        groups: {},
        /** P155：服务端给的名单来源计数原样留一份（账本 / 读不到身份 / 非员工），自查与诊断都看它。 */
        sources: { 账本: 0, 读不到身份: 0, 非员工: 0 },
        /** P135：侧栏状态点的现状（账上有几个会话、标了几行、这一轮为什么没拉到）。 */
        dots: { count: 0, marked: 0, rows: 0, error: null },
        refresh,
        showAll,
        hideAll,
        setSession,
        setSettings,
        /** P135：手动重拉一次状态点（真机自查用；平时跟着名单轮询走）。 */
        syncDots: () => refreshDots(),
        /** P117：手动重算一次「展开其余 N 个会话」（真机自查 / 观察用；平时由名单刷新与结构观察自动触发）。 */
        syncOverflow: () => {
          syncOverflowCounts();
          return diag.overflow;
        },
        /** P113：停掉本份（清轮询、摘样式表、还原溢出文案、清诊断口）。重复调用无副作用。 */
        stop: () => {
          if (state.stopped === true) return;
          state.stopped = true;
          timers.clearInterval(timer);
          // P117：先停观察器与待跑的重算，再把改过的按钮还原成宿主原样。
          detachOverflowObserver();
          for (const [button, record] of overflowRecords) restoreOverflowButton(button, record);
          overflowRecords.clear();
          diag.overflow = { buttons: 0, patched: 0, hidden: 0, groups: 0, autoClicks: 0 };
          diag.groups = {};
          diag.sources = { 账本: 0, 读不到身份: 0, 非员工: 0 };
          // P135：状态点一撤到底（行上的属性 + 那张样式表），别把点色留在页面上。
          applyStateDots(doc, {});
          diag.dots = { count: 0, marked: 0, rows: 0, error: null };
          try {
            if (dotStyleNode !== null && typeof dotStyleNode.remove === 'function') dotStyleNode.remove();
          } catch {
            // 样式表已经不在 head 上
          }
          dotStyleNode = null;
          try {
            if (styleNode !== null && typeof styleNode.remove === 'function') styleNode.remove();
          } catch {
            // 样式表已经不在 head 上
          }
          styleNode = null;
          state.applied = 0;
          state.styleInjected = false;
          diag.applied = 0;
          diag.count = 0;
          diag.sample = [];
          if (win !== null && win !== undefined && win.__dshHideWorkers === diag) win.__dshHideWorkers = null;
        },
      };
      if (win !== null && win !== undefined) win.__dshHideWorkers = diag;
      applyCss();
      applyDotCss();
      refresh();
      void refreshDots();
      const timer = timers.setInterval(() => { refresh(); void refreshDots(); }, HIDE_POLL_MS);
      return diag;
    }

    /** 取一个客户端服务：优先 ctx.get，退回直接属性（与看板跳会话同一套）。 */
    function serviceOf(ctx, name) {
      try {
        if (typeof ctx.get === 'function') {
          const found = ctx.get(name);
          if (found !== undefined && found !== null) return found;
        }
      } catch {
        // 服务不存在就当没有
      }
      return ctx?.[name];
    }

    /**
     * P82：按 sessionId 跳到那个员工窗（宿主 uiWorkspace.openSession）。
     * 侧栏把员工窗行藏起来只是样式，会话本身还在，所以这里与看板点环节框同一条接口。
     * 不抛错：会话没了 / 宿主没这个服务都收成一句话，点击提醒不会把页面弄崩。
     * @returns {{ ok: boolean, reason: string, message?: string }}
     */
    function openSessionById(ctx, sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (id === '') return { ok: false, reason: 'empty', message: '没有会话 id' };
      const uiWorkspace = serviceOf(ctx, 'uiWorkspace');
      if (uiWorkspace === null || uiWorkspace === undefined || typeof uiWorkspace.openSession !== 'function') {
        return { ok: false, reason: 'no-api', message: '宿主的会话导航不可用（缺 uiWorkspace 服务）' };
      }
      try {
        uiWorkspace.openSession(id);
        return { ok: true, reason: 'ok' };
      } catch (error) {
        return { ok: false, reason: 'threw', message: error instanceof Error ? error.message : String(error) };
      }
    }

    /**
     * P115（G128）：取页面上的那份「收工提醒记到哪了」。
     *
     * 没有就现造一份写回 window；写坏了（不是对象、缺集合）也丢掉重建——这份记录只是防重复弹，
     * 宁可从零开始，也不许它把提醒整个卡住。没有 window（Node 里自查）或写不进去时返回 null，
     * 那就退化成 P113 的老行为：本实例自己记自己。
     * @param win 页面窗口（可能是 null）
     * @returns {{ lastSeq: number, seen: Set<number>, closed: Set<number> } | null}
     */
    function idleMemoryOf(win) {
      if (win === null || win === undefined) return null;
      const usable = (value) => value !== null && typeof value === 'object'
        && typeof value.seen?.has === 'function' && typeof value.seen?.add === 'function'
        && typeof value.closed?.has === 'function' && typeof value.closed?.add === 'function';
      let found = null;
      try {
        found = win[IDLE_MEMORY_KEY];
      } catch {
        return null;
      }
      if (usable(found)) {
        if (typeof found.lastSeq !== 'number' || Number.isFinite(found.lastSeq) !== true) found.lastSeq = 0;
        return found;
      }
      const fresh = { lastSeq: 0, seen: new Set(), closed: new Set() };
      try {
        win[IDLE_MEMORY_KEY] = fresh;
      } catch {
        return null;
      }
      return fresh;
    }

    /** P115：这份记录封顶——只留 seq 最大的 IDLE_MEMORY_MAX 个，防它无限长。 */
    function pruneIdleMemory(memory) {
      if (memory === null || memory === undefined) return;
      for (const set of [memory.seen, memory.closed]) {
        if (set.size <= IDLE_MEMORY_MAX) continue;
        const kept = [...set].sort((a, b) => a - b).slice(-IDLE_MEMORY_MAX);
        set.clear();
        for (const one of kept) set.add(one);
      }
    }

    /**
     * P128：这个视口宽度算不算窄屏。
     *
     * 只用一条口径：给定宽度是有限正数且 ≤ NARROW_MAX_WIDTH 才算窄屏。取不到宽度
     * （undefined / null / NaN / ≤0 / 不是数字）一律按宽屏——宁可照旧靠右 340px，也不在
     * 读不到 innerWidth 的环境里把卡挤成一条。
     * @param width 视口宽度（px）
     * @returns 窄屏返回 true
     */
    function narrowViewport(width) {
      const value = Number(width);
      if (!Number.isFinite(value) || value <= 0) return false;
      return value <= NARROW_MAX_WIDTH;
    }

    /**
     * P128：提醒容器（右下角堆叠盒）的两档取值。
     *
     * - 宽屏（>640px）：照 P112 的参照卡 `.cm-peak-alert-corner`，right 20px / bottom 20px、靠右堆叠；
     * - 窄屏（≤640px）：左右各 12px、`alignItems:stretch`，让卡片撑满两条边之间，
     *   不再「固定 340px 靠右、右边只剩 20px 的缝」。
     *
     * 两档都不写 `left` 以外的定位键；宽档刻意不带 `left`（容器靠 right 定位）。
     * @param width 视口宽度（px）
     * @returns 容器内联样式
     */
    function stackStyle(width) {
      if (!narrowViewport(width)) {
        return {
          position: 'fixed',
          right: '20px',
          bottom: '20px',
          zIndex: '2147482000',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: '8px',
          maxWidth: 'calc(100vw - 32px)',
          pointerEvents: 'none',
        };
      }
      return {
        position: 'fixed',
        left: '12px',
        right: '12px',
        bottom: '20px',
        zIndex: '2147482000',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '8px',
        pointerEvents: 'none',
      };
    }

    /**
     * P128：把某一档容器样式写到节点上。
     *
     * 宽档没有 `left`，从窄档切回来时必须把上一次写的 `left:12px` 清掉，否则 left 与 right
     * 同时生效，容器会被挤成另一条宽度。清成 `auto`（不是删键）——CSSStyleDeclaration 上删键
     * 不生效，写 `auto` 才真的恢复「只靠 right 定位」。
     * @param node 容器节点
     * @param width 视口宽度（px）
     */
    function applyStackStyle(node, width) {
      if (node === null || node === undefined) return;
      const style = node.style ?? (node.style = {});
      Object.assign(style, stackStyle(width));
      if (!narrowViewport(width) && style.left !== undefined) style.left = 'auto';
    }

    /**
     * P128：提醒卡的两档取值（含入场初值）。
     *
     * 除了宽度，其余取值都照 P112/P114 定死的那套（内边距 16px、圆角 14px、字号 12px、
     * 浅阴影、不绑整卡点击）。两档只差宽度：
     * - 宽屏：`width:340px`、`maxWidth:calc(100vw - 32px)`；
     * - 窄屏：`width:auto`、`maxWidth:100%`（容器已经左右各留 12px，卡片撑满中间）。
     *
     * 入场初值也写在这里：`opacity:0` + `transform:scale(0.96)`，挂上容器后下一帧再推到终值，
     * 过渡 220ms ease-out（opacity 与 transform 各一条）。样式只在这一处定义，不再逐条内联写死。
     * @param width 视口宽度（px）
     * @returns 卡片内联样式
     */
    function cardStyle(width) {
      const narrow = narrowViewport(width);
      return {
        pointerEvents: 'auto',
        cursor: 'default',
        boxSizing: 'border-box',
        width: narrow ? 'auto' : '340px',
        maxWidth: narrow ? '100%' : 'calc(100vw - 32px)',
        padding: '16px',
        borderRadius: '14px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(17,24,39,0.10))',
        background: 'var(--dsw-alias-bg-layer-2, #ffffff)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.10)',
        color: 'var(--dsw-alias-label-primary, #111827)',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        fontSize: '12px',
        opacity: '0',
        transform: 'scale(0.96)',
        transition: `opacity ${IDLE_ENTER_MS}ms ease-out, transform ${IDLE_ENTER_MS}ms ease-out`,
      };
    }

    /**
     * P82：员工收工提醒（只做显示层）。
     *
     * - 页面可见时每 3 秒 GET /api/p9-worker-idle?after=<上次 seq>（Host 半侧只读内存缓冲）；
     * - 第一轮只对齐游标、不补弹历史：刷新页面不会把缓冲里旧的「收工」全弹一遍；
     * - 同一条 seq 只弹一次（seen 去重）；最多同时 3 条，多的排队，前一条淡出后再顶上；
     * - P112 起卡片三行：标题行「<环节名> 收工」、副行「员工窗已回执」、按钮行「关闭」「打开对话」；
     *   20 秒后淡出（240ms）。点「关闭」只提前收这一条；点「打开对话」先收再 uiWorkspace.openSession
     *   跳到该员工窗（被侧栏隐藏的窗也照跳）。卡片正文与空白处一个监听都不挂，点哪儿都无动作；
     * - 开关（设置文件 notifyOnWorkerIdle）关掉时走「一个请求都不发」这一支，已经弹出的也一并收掉；
     * - 容器 fixed、pointer-events:none，位置与卡面照费用计量进峰谷那张卡（`.cm-peak-alert` /
     *   `.cm-peak-alert-corner`：right 20px、bottom 20px、宽 340px、内边距 16px、圆角 14px、
     *   卡内字号 12px）；按 Esc/输入不受影响；
     * - P128：入场照参照卡做 0.22 秒缩放淡入——挂上容器时先给 opacity:0 / scale(0.96)，下一帧
     *   （requestAnimationFrame，没有就 setTimeout 0）推到 opacity:1 / scale(1)，两条过渡各 220ms
     *   ease-out；淡出照旧（IDLE_FADE_MS、原来那条 transition）。窄屏（≤640px）容器左右各 12px、
     *   alignItems:stretch，卡片 width:auto / maxWidth:100%，不再固定 340px 靠右；宽度取
     *   win.innerWidth，取不到按宽屏，每次弹卡时按当时宽度选一档（不跟随拖动）；
     * - P114：阴影比参照卡轻一档（参照卡是 y14 blur36 56/255 黑，本卡是 y6 blur20 26/255 黑），
     *   用户口径「周围黑影太重，浅一点就行」；
     * - 任何失败（网络、HTTP 非 2xx、JSON 坏、渲染抛错）只 console.warn 与诊断口，不影响会话；
     * - P113：全页只有一份——装的时候先把页面上还挂着的同 id 容器全摘掉（那是没回收的旧实例），
     *   stop() 停轮询、摘监听、把容器从 DOM 上删掉（只清空会留空壳）。旧实例在飞的请求回来也不再建容器。
     * - P115（G128）：游标与去重表不长在本份实例里，而是记在 window 的 `IDLE_MEMORY_KEY` 槽上
     *   （`{lastSeq, seen, closed}`）：新一份装机时接上旧那份，已经弹过的、刚被点「关闭」的 seq 照旧认，
     *   宿主再 apply 一次也不会把那条再画一遍。宿主重启后 seq 从头计时（`seq < lastSeq`）整份作废，
     *   不拿旧编号去挡新收工。
     *
     * 没有 document 的场合（Node 里挂 client.js 自查）直接跳过：这段只管浏览器界面。
     * @param ctx 客户端上下文（只用 uiWorkspace 服务跳会话）
     * @param config cordis.patch.yml 里 switch 模块的 config（notifyOnWorkerIdle 现在只是缺省值）
     * @param options 自查注入：{ doc, fetch, timers, text, openSession, win }
     * @returns 诊断口对象（含 stop / container）；不是浏览器返回 null
     */
    function installWorkerIdleToasts(ctx, config, options) {
      const opts = options !== null && typeof options === 'object' ? options : {};
      const doc = opts.doc ?? (typeof document === 'undefined' ? null : document);
      if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return null;
      const body = doc.body ?? null;
      if (body === null || typeof body.appendChild !== 'function') return null;
      const win = opts.win ?? (typeof window === 'undefined' ? null : window);
      const fetchFn = typeof opts.fetch === 'function'
        ? opts.fetch
        : (typeof fetch === 'function' ? fetch : null);
      const timers = opts.timers !== null && typeof opts.timers === 'object'
        ? opts.timers
        : {
          setTimeout: (fn, ms) => setTimeout(fn, ms),
          clearTimeout: id => clearTimeout(id),
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: id => clearInterval(id),
        };
      const text = typeof opts.text === 'function'
        ? opts.text
        : key => TEXT.zh[key] ?? key;
      const jump = typeof opts.openSession === 'function'
        ? opts.openSession
        : id => openSessionById(ctx, id);
      /** P87：「现在」几毫秒（自测注入假时钟用）；正式运行走 Date.now。 */
      const now = typeof opts.now === 'function'
        ? () => Number(opts.now())
        : () => Date.now();
      /**
       * P128：此刻的视口宽度（px）。取 win.innerWidth；没有 window、字段缺失、不是有限正数
       * 一律返回 null，由 narrowViewport 判成宽屏——读不到宽度时不抛错、也不猜。
       */
      const viewportWidth = () => {
        const raw = win !== null && win !== undefined ? win.innerWidth : undefined;
        const value = Number(raw);
        return Number.isFinite(value) && value > 0 ? value : null;
      };
      /**
       * P87：这条收工是不是「IDLE_PRIME_WINDOW_MS 之内」发生的。
       * 缺 at、at 不是字符串、时间解析不出来（含空串）一律 false——按「超过 5 分钟」处理，只对齐游标不弹。
       * @param raw 收工条目 { seq, at, sessionId, stage }
       * @param at 当前毫秒
       */
      const recentIdle = (raw, at) => {
        const stamp = typeof raw?.at === 'string' && raw.at.trim() !== '' ? Date.parse(raw.at.trim()) : Number.NaN;
        if (!Number.isFinite(stamp)) return false;
        return at - stamp <= IDLE_PRIME_WINDOW_MS;
      };

      // P115（G128）：这一份不从 0 起——同一页里上一份记下的游标、弹过的 seq、刚关掉的 seq 照旧接上。
      // memory 为 null（没有 window 或写不进去）时退回 P113 老行为：本实例自己记自己。
      const memory = idleMemoryOf(win);
      const state = {
        // 设置还没到手时按缺省（缺省即开，只有显式 false 才关）；configSeen 记设置有没有到手。
        enabled: notifyEnabled(config),
        configSeen: config !== null && typeof config === 'object'
          && Object.prototype.hasOwnProperty.call(config, 'notifyOnWorkerIdle'),
        lastSeq: memory === null ? 0 : memory.lastSeq,
        primed: false,
        // 直接共用 memory 里的两个集合：本份弹过的、关掉的，下一份立刻看得见。
        seen: memory === null ? new Set() : memory.seen,
        closed: memory === null ? new Set() : memory.closed,
        visible: [],
        queue: [],
        polling: false,
        stopped: false,
        fetchStatus: 0,
        lastError: null,
        lastFetchAt: null,
        /** P89：最近一次拉取回的条目数（诊断行里的 items）。 */
        lastItems: 0,
        /** P89：累计画出来的提醒条数（诊断行里的「已弹条数」）。 */
        shownCount: 0,
        /** P89：首轮因超出 IDLE_PRIME_WINDOW_MS 被丢掉的条数。 */
        droppedCount: 0,
        /** P89：上一次写诊断行的时刻与内容指纹（首次 / 变了 / 满 60 秒才写）。 */
        lastDiagAt: 0,
        lastDiagKey: '',
      };

      /**
       * P89：写一行诊断到 Host（fire-and-forget，绝不 throw、绝不 reject）。
       * 写盘节奏照 P74：首次、指纹变了、或满 IDLE_DIAG_MS 各写一行。
       * @param force true 时无条件写（设置开关变了、停止时用）
       */
      const reportDiag = (force) => {
        if (fetchFn === null) return;
        const body = {
          at: new Date().toISOString(),
          enabled: state.enabled,
          fetchStatus: state.fetchStatus,
          lastSeq: state.lastSeq,
          items: state.lastItems,
          primed: state.primed,
          shownCount: state.shownCount,
          visible: state.visible.length,
          queued: state.queue.length,
          dropped: state.droppedCount,
          err: state.lastError,
          url: typeof location !== 'undefined' && location !== null ? String(location.href) : '',
        };
        const key = JSON.stringify([body.enabled, body.fetchStatus, body.lastSeq, body.items, body.primed,
          body.shownCount, body.visible, body.queued, body.dropped, body.err]);
        const nowMs = Date.now();
        if (force !== true && key === state.lastDiagKey && nowMs - state.lastDiagAt < IDLE_DIAG_MS) return;
        state.lastDiagKey = key;
        state.lastDiagAt = nowMs;
        try {
          Promise.resolve(fetchFn(`${CHANNEL}/${IDLE_DIAG_ENDPOINT}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(body),
            cache: 'no-store',
            credentials: 'same-origin',
            keepalive: true,
          })).catch(() => {});
        } catch {
          // fetch 被环境删掉 / 同步抛：诊断不该影响界面
        }
      };

      const warn = (where, error) => {
        state.lastError = `${where}：${error instanceof Error ? error.message : String(error)}`;
        try {
          console.warn(`[p9-input-switch] ${state.lastError}`);
        } catch {
          // 控制台都没有就算了
        }
      };

      /**
       * P113：全页只留一份容器。本实例还没装，页面上已经挂着这个 id 的节点一定是没回收的旧实例
       * （模块热替换，或上一份的 stop 没跑到），先摘掉再装，免得新旧两张卡叠在右下角。
       * @returns 摘掉几个
       */
      const sweepStrayStacks = () => {
        if (typeof doc.querySelectorAll !== 'function') return 0;
        let nodes;
        try {
          nodes = doc.querySelectorAll(`#${IDLE_STACK_ID}`);
        } catch {
          return 0;
        }
        let removed = 0;
        const size = typeof nodes?.length === 'number' ? nodes.length : 0;
        for (let index = 0; index < size; index += 1) {
          const node = nodes[index];
          try {
            if (node !== null && node !== undefined && typeof node.remove === 'function') {
              node.remove();
              removed += 1;
            }
          } catch {
            // 摘不掉的交给本份 stop
          }
        }
        return removed;
      };
      const removedStrays = sweepStrayStacks();

      let container = null;
      const stack = () => {
        // P113：本份已停就不再建容器（在飞的轮询回来也不许复活旧实例）。
        if (state.stopped === true) return null;
        if (container !== null) return container;
        container = doc.createElement('div');
        container.id = IDLE_STACK_ID;
        if (typeof container.setAttribute === 'function') container.setAttribute('data-p9-worker-idle-stack', '');
        // P112：位置与间距照参照卡的 .cm-peak-alert-corner（right:20px; bottom:20px）。
        // zIndex 保持 P82 的 2147482000（参照卡自己是 9999），按发单要求不低于 2147482000，
        // 免得被宿主弹层盖住。宽度交给卡片自己，容器只管堆叠与间距。
        // P128：两档取值收进 stackStyle(width)——窄屏（≤640px）改左右各 12px、撑满。
        applyStackStyle(container, viewportWidth());
        try {
          body.appendChild(container);
        } catch (error) {
          warn('挂提醒容器失败', error);
          container = null;
        }
        return container;
      };

      const drop = (node) => {
        try {
          if (container !== null && typeof container.removeChild === 'function' && node?.parentNode === container) {
            container.removeChild(node);
          } else if (typeof node?.remove === 'function') {
            node.remove();
          }
        } catch {
          // 已经不在树上就算了
        }
      };

      /**
       * P113：把本实例的容器从 DOM 上摘掉（只清空会留一个空壳，下一份实例就叠出第二个容器）。
       * @returns 摘掉了返回 true
       */
      const removeStack = () => {
        const node = container;
        container = null;
        if (node === null || node === undefined) return false;
        try {
          if (typeof node.remove === 'function') node.remove();
          else if (node.parentNode !== null && node.parentNode !== undefined
            && typeof node.parentNode.removeChild === 'function') node.parentNode.removeChild(node);
        } catch {
          // 已经不在树上
        }
        return true;
      };

      /** 把一条提醒画出来（调用前已计入 visible）。画不出来就从 visible 摘掉，别把队列卡死。 */
      const render = (item) => {
        const dropFromVisible = () => {
          state.visible = state.visible.filter(x => x !== item);
          syncDiag();
        };
        const parent = stack();
        if (parent === null) {
          dropFromVisible();
          return;
        }
        // P128：每次弹卡时按当时视口宽度选一档（不跟随拖动）。容器可能早就建好了，
        // 这里按当前宽度把它重写一遍，免得宽屏建的容器一直留着 flex-end。
        const width = viewportWidth();
        applyStackStyle(parent, width);
        const node = doc.createElement('div');
        if (typeof node.setAttribute === 'function') {
          node.setAttribute('data-p9-worker-idle-toast', '');
          node.setAttribute('data-seq', String(item.seq));
          node.setAttribute('data-session-id', item.sessionId);
        }
        // P112：卡面照 dsh-cost-meter 进峰谷那张卡（类名 `.cm-peak-alert`）取值：内边距 16px、
        // 圆角 14px、卡内字号 12px、行距 8px；宽度两档由 cardStyle(width) 给（P128）。
        // P114：阴影不再照抄参照卡（那张是 y14 blur36 的 56/255 黑，压边重），换成 y6 blur20 的 26/255 黑。
        // 整卡不再绑点击，所以 cursor 是 default。
        // P128：入场初值也在这份样式里（opacity 0 / scale(.96)），挂上容器后下一帧再推到终值。
        Object.assign(node.style ?? (node.style = {}), cardStyle(width));
        // P149：项目单独一行，在标题之上（12px、次要色）：取不到项目名就整行不画，卡片高度与以前一样。
        const project = typeof item.project === 'string' ? item.project.trim() : '';
        const projectRow = project === '' ? null : doc.createElement('div');
        if (projectRow !== null) {
          projectRow.textContent = String(text('toast_stage_project')).replace('{project}', project);
          Object.assign(projectRow.style ?? (projectRow.style = {}), {
            fontSize: '12px', lineHeight: '1.55', color: 'var(--dsw-alias-label-secondary, #6b7280)',
            whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          });
          if (typeof projectRow.setAttribute === 'function') {
            projectRow.setAttribute('data-p9-idle-project', project);
          }
        }
        // 标题行：照 .cm-peak-alert-title（14px / 600）。
        const title = doc.createElement('div');
        title.textContent = String(text('toast_stage')).replace('{stage}', item.stage);
        Object.assign(title.style ?? (title.style = {}), {
          fontSize: '14px', fontWeight: '600', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        });
        // 副行：照 .cm-peak-alert-body（12px、label-secondary、行距 1.55）。
        const note = doc.createElement('div');
        note.textContent = String(text('toast_receipt'));
        Object.assign(note.style ?? (note.style = {}), {
          fontSize: '12px', lineHeight: '1.55', color: 'var(--dsw-alias-label-secondary, #6b7280)',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        });
        // 按钮行：照 .cm-peak-alert-actions（右对齐、间距 8px、上边 2px）；按钮本体照 .cm-btn。
        const actions = doc.createElement('div');
        Object.assign(actions.style ?? (actions.style = {}), {
          display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '2px',
        });
        const makeButton = (labelKey, primary) => {
          const button = doc.createElement('button');
          button.textContent = String(text(labelKey));
          if (typeof button.setAttribute === 'function') {
            button.setAttribute('type', 'button');
            button.setAttribute('data-p9-idle-action', primary === true ? 'open' : 'close');
          }
          Object.assign(button.style ?? (button.style = {}), {
            font: 'inherit',
            fontSize: '13px',
            borderRadius: '8px',
            padding: '6px 14px',
            minHeight: '36px',
            cursor: 'pointer',
            ...(primary === true
              ? {
                border: '1px solid transparent',
                background: 'var(--dsw-alias-state-business-primary, #2f7cf6)',
                color: 'var(--dsw-alias-label-primary-inverted, #ffffff)',
              }
              : {
                border: '1px solid var(--dsw-alias-border-l1, rgba(17,24,39,0.12))',
                background: 'var(--dsw-alias-button-elevated-fill, #ffffff)',
                color: 'var(--dsw-alias-label-primary, #111827)',
              }),
          });
          return button;
        };
        const closeButton = makeButton('toast_close', false);
        const jumpButton = makeButton('toast_open', true);
        try {
          actions.appendChild(closeButton);
          actions.appendChild(jumpButton);
          if (projectRow !== null) node.appendChild(projectRow);
          node.appendChild(title);
          node.appendChild(note);
          node.appendChild(actions);
          parent.appendChild(node);
        } catch (error) {
          warn('画提醒失败', error);
          dropFromVisible();
          return;
        }
        item.node = node;
        item.closed = false;
        // P89：真画出来了才算「弹过一条」，诊断行的 shownCount 用这个数
        state.shownCount += 1;
        // P128：入场。样式里已经是 opacity:0 / scale(.96)，下一帧推到 opacity:1 / scale(1)，
        // 由 220ms ease-out 的两条过渡跑出缩放淡入。没有 requestAnimationFrame 的环境
        // （老宿主 / 自测的假窗口）退回 setTimeout 0；推帧时这条已经关了或被停掉就不再改样式。
        const enter = () => {
          if (item.closed === true || state.stopped === true) return;
          try {
            node.style.opacity = '1';
            node.style.transform = 'scale(1)';
          } catch {
            // 节点已经没了
          }
        };
        const raf = win !== null && win !== undefined && typeof win.requestAnimationFrame === 'function'
          ? win.requestAnimationFrame.bind(win)
          : null;
        if (raf === null) {
          timers.setTimeout(enter, 0);
        } else {
          try {
            raf(enter);
          } catch {
            timers.setTimeout(enter, 0);
          }
        }

        /** 收起这一条：先淡出，240ms 后摘节点并让排队的顶上。重复调用无副作用。 */
        const close = () => {
          if (item.closed === true) return;
          item.closed = true;
          // P115（G128）：「关掉的那条」记进页面级记录——下一份实例首轮补弹前先比对，
          // 不许把用户刚关掉的同一条再画一遍（自动到点收起的也记，反正它已经弹过了）。
          state.closed.add(item.seq);
          pruneIdleMemory(memory);
          timers.clearTimeout(item.timer);
          try {
            // P128：淡出照旧——入场那 220ms 的两条过渡只管入场，这里换回原来那条
            // `opacity IDLE_FADE_MS ms ease`，淡出时长与节奏都不变。
            node.style.transition = `opacity ${IDLE_FADE_MS}ms ease`;
            node.style.opacity = '0';
          } catch {
            // 节点已经没了
          }
          timers.setTimeout(() => {
            drop(node);
            state.visible = state.visible.filter(x => x !== item);
            syncDiag();
            pump();
          }, IDLE_FADE_MS);
        };
        item.close = close;
        item.timer = timers.setTimeout(close, IDLE_TOAST_MS);
        // P112：点击只挂在这两颗按钮上。卡片正文与空白处一个监听都不挂——
        // 以前整张卡绑了 click（点哪儿都跳窗），那处已删。
        if (typeof closeButton.addEventListener === 'function') {
          closeButton.addEventListener('click', (event) => {
            if (typeof event?.stopPropagation === 'function') event.stopPropagation();
            close();
          });
        }
        if (typeof jumpButton.addEventListener === 'function') {
          jumpButton.addEventListener('click', (event) => {
            if (typeof event?.stopPropagation === 'function') event.stopPropagation();
            close();
            jump(item.sessionId);
          });
        }
      };

      /** 排队 → 显示：同时最多 IDLE_MAX_VISIBLE 条。 */
      const pump = () => {
        while (state.visible.length < IDLE_MAX_VISIBLE && state.queue.length > 0) {
          const item = state.queue.shift();
          if (item === null || item === undefined) continue;
          state.visible.push(item);
          render(item);
        }
        syncDiag();
      };

      /** 收掉所有已经弹出的与排队的（关开关时用）。 */
      const clearAll = () => {
        for (const item of [...state.visible]) {
          timers.clearTimeout(item?.timer);
          drop(item?.node);
        }
        state.visible = [];
        state.queue = [];
        syncDiag();
      };

      /** 一条新收工：同 seq 只认一次；刚被关掉的那条也不再认。 */
      const enqueue = (item) => {
        if (state.seen.has(item.seq) || state.closed.has(item.seq)) return;
        state.seen.add(item.seq);
        state.queue.push(item);
        pump();
      };

      let diag = null;
      const syncDiag = () => {
        if (diag === null) return;
        diag.enabled = state.enabled;
        diag.lastSeq = state.lastSeq;
        diag.visible = state.visible.length;
        diag.queued = state.queue.length;
        // P149：shown 里带上项目名与画出来的标题原文，排障时一眼看出这条卡属哪个项目。
        diag.shown = state.visible.map(item => ({
          seq: item.seq,
          stage: item.stage,
          sessionId: item.sessionId,
          project: typeof item.project === 'string' ? item.project : '',
          title: String(text('toast_stage')).replace('{stage}', item.stage),
          projectLine: typeof item.project === 'string' && item.project !== ''
            ? String(text('toast_stage_project')).replace('{project}', item.project)
            : '',
        }));
        diag.fetchStatus = state.fetchStatus;
        diag.lastError = state.lastError;
        diag.lastFetchAt = state.lastFetchAt;
        diag.configSeen = state.configSeen;
        // P89：诊断口补齐——只看这几个数就能判断卡在哪一环
        diag.items = state.lastItems;
        diag.primed = state.primed;
        diag.shownCount = state.shownCount;
        diag.dropped = state.droppedCount;
      };

      /** 拉一次；失败只记录，绝不 throw。 */
      const poll = async () => {
        if (state.enabled !== true || state.stopped === true || fetchFn === null) return diag;
        if (doc.visibilityState === 'hidden') return diag;
        if (state.polling === true) return diag;
        state.polling = true;
        try {
          const response = await fetchFn(`${CHANNEL}/${IDLE_ENDPOINT}?after=${state.lastSeq}`, {
            headers: { accept: 'application/json' },
            cache: 'no-store',
            credentials: 'same-origin',
          });
          state.fetchStatus = typeof response?.status === 'number' ? response.status : 0;
          if (response === null || response === undefined || response.ok !== true) {
            throw new Error(`HTTP ${state.fetchStatus}`);
          }
          const payload = await response.json();
          // P113：等回包的路上被停掉了（旧实例被新实例回收），这一轮结果丢掉，不许再画卡、不许再建容器。
          if (state.stopped === true) return diag;
          const seq = typeof payload?.seq === 'number' && Number.isFinite(payload.seq) ? payload.seq : state.lastSeq;
          if (seq < state.lastSeq) {
            // 宿主重启后缓冲从头计：旧游标作废，重新对齐一轮，不把中间攒的条目一次弹出来。
            state.lastSeq = seq;
            state.primed = false;
            // P115：编号已经换了一套，页面级那份「弹过 / 关过」的记录跟着作废——
            // 留着只会拿旧编号去挡新收工（新 seq 1 和旧的 seq 1 根本不是同一条）。
            state.seen.clear();
            state.closed.clear();
          }
          if (seq > state.lastSeq) state.lastSeq = seq;
          // P115：游标同步到页面级记录，下一份实例接着用。
          if (memory !== null) memory.lastSeq = state.lastSeq;
          const items = Array.isArray(payload?.items) ? payload.items : [];
          // P89：诊断行里的 items = 这一拉实际回来的条数
          state.lastItems = items.length;
          // P87：首轮（刚打开页面 / 宿主重启后第一轮）不再整批丢弃——IDLE_PRIME_WINDOW_MS 内发生的、
          // 还没弹过的照样弹（刷新页面 5 分钟内能看到刚才那条收工）；超过窗口的、缺 at 的、at 解析不出来的
          // 照旧只对齐游标，宁可不弹，也不许把一屏旧提醒炸出来。
          const firstRound = state.primed !== true;
          if (firstRound) state.primed = true;
          for (const raw of items) {
            if (raw === null || typeof raw !== 'object') continue;
            const seqNo = typeof raw.seq === 'number' && Number.isFinite(raw.seq) ? raw.seq : null;
            const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
            if (seqNo === null || sessionId === '') continue;
            // P115（G128）：这条路比 enqueue 更早一步——首轮补弹（5 分钟窗口）也要先看「是不是刚被关掉的」，
            // 否则用户关掉的那条会在新一份实例的首轮里当成新条目再画一次。
            if (state.closed.has(seqNo) || state.seen.has(seqNo)) continue;
            if (firstRound && !recentIdle(raw, now())) {
              // P89：首轮按时间窗丢掉的条数记进诊断，免得「明明有 items 却没弹」看不出原因
              state.droppedCount += 1;
              continue;
            }
            const stage = typeof raw.stage === 'string' && raw.stage.trim() !== '' ? raw.stage.trim() : '（未命名环节）';
            // P149：项目名由服务端在记「收工」那一刻写进条目；老宿主不发这个字段，取不到就是 ''。
            const project = typeof raw.project === 'string' ? raw.project.trim() : '';
            enqueue({ seq: seqNo, sessionId, stage, project });
          }
          state.lastError = null;
          state.lastFetchAt = new Date().toISOString();
        } catch (error) {
          warn('拉收工条目失败', error);
        } finally {
          state.polling = false;
          syncDiag();
          // P89：每拉一次就有机会写一行诊断（首次 / 变了 / 满 60 秒），页面侧与 Host 侧各一行同文件
          // P113：已停的实例不再自报（stop 自己会写最后一行）。
          if (state.stopped !== true) reportDiag(state.lastDiagAt === 0);
        }
        return diag;
      };

      /**
       * P82：设置到了就换开关。关掉＝一个请求都不发（poll 直接返回），并把已经弹出的收掉。
       * 再打开就立刻拉一次，不用等下一个 3 秒。
       */
      const setSettings = (settings) => {
        // P113：停掉的实例不再跟着设置走（新实例已接管 window 上的那一份）。
        if (state.stopped === true) return diag;
        const next = notifyEnabled(settings);
        state.configSeen = settings !== null && typeof settings === 'object'
          && Object.prototype.hasOwnProperty.call(settings, 'notifyOnWorkerIdle');
        const was = state.enabled;
        state.enabled = next;
        if (was === true && next === false) clearAll();
        if (was === false && next === true) void poll();
        syncDiag();
        // P89：开关一变就写一行（关掉时没有轮询，这一行是唯一证据）
        reportDiag(true);
        return diag;
      };

      /** 页面重新可见就补拉一次（P113：stop 时把这条监听一起摘掉，旧实例不再被唤醒）。 */
      const onVisibility = () => {
        if (state.stopped === true) return;
        if (doc.visibilityState !== 'hidden' && state.enabled === true) void poll();
      };

      diag = {
        enabled: state.enabled,
        configSeen: state.configSeen,
        lastSeq: 0,
        visible: 0,
        queued: 0,
        shown: [],
        fetchStatus: 0,
        lastError: null,
        lastFetchAt: null,
        // P89：诊断口新增四项（与写进 %DSH_HOME%\logs\收工提醒.jsonl 的那一行同源）
        items: 0,
        primed: false,
        shownCount: 0,
        dropped: 0,
        /** P113：装的时候摘掉几个没回收的旧容器（正常 0；不是 0 说明有实例没走 stop）。 */
        removedStrays,
        /** P113：本份的提醒容器节点（没建过返回 null）；回收旧实例时用来确认它真的从 DOM 上摘掉。 */
        container: () => container,
        /** P115：页面级那份「记到哪了」（{lastSeq, seen, closed}）；没有 window 时为 null。 */
        memory,
        /** P89：手动写一行诊断（真机排障用；不传 force 时按首次 / 变了 / 满 60 秒） */
        reportDiag,
        poll,
        setSettings,
        stop: () => {
          if (state.stopped === true) return;
          state.stopped = true;
          timers.clearInterval(timer);
          clearAll();
          removeStack();
          if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility);
          if (win !== null && win !== undefined && win.__dshWorkerIdleToasts === diag) win.__dshWorkerIdleToasts = null;
          reportDiag(true);
        },
      };
      if (win !== null && win !== undefined) win.__dshWorkerIdleToasts = diag;

      const timer = timers.setInterval(() => { void poll(); }, IDLE_POLL_MS);
      // opts.autostart 只为自查：关掉它，测试可以显式 await 第一次 poll（否则安装时那一次还在飞，断言会抢跑）
      if (state.enabled === true && opts.autostart !== false) void poll();
      if (typeof doc.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility);
      return diag;
    }

    /**
     * P113：把「一份实例」收成有主的对象——隐藏器 + 收工提醒 + 它们的容器。
     *
     * 口径只有一条：全页任何时刻只有一份在跑。做法是 window 上记一个槽（INSTANCE_KEY）：
     * - installSwitchInstance 开头先读槽里那一份，调它的 stop（停两个定时器、摘容器、摘监听），
     *   再把槽清空，然后才装新的一份并写回槽里；
     * - 槽为空也不代表页面干净（模块热替换、旧版本代码留的节点都没有主），所以收工提醒装的时候
     *   还会把页面上同 id 的残留容器一并摘掉，并在诊断口 removedStrays 里记下摘了几个。
     *
     * @param ctx 客户端上下文
     * @param config switch 模块的 config（只是缺省值）
     * @param options 自查注入：{ doc, fetch, timers, text, openSession, now, autostart, win }
     * @returns {{ at: string, hider: object, idle: object, containers: object[], stop: Function, removedStrays: number }}
     */
    function installSwitchInstance(ctx, config, options) {
      const opts = options !== null && typeof options === 'object' ? options : {};
      const win = opts.win ?? (typeof window === 'undefined' ? null : window);
      stopSwitchInstance(win);
      const hider = installWorkerHider(ctx, config, opts);
      const idle = installWorkerIdleToasts(ctx, config, opts);
      const instance = {
        at: new Date().toISOString(),
        hider,
        idle,
        removedStrays: typeof idle?.removedStrays === 'number' ? idle.removedStrays : 0,
        /** 本实例的容器节点（收工提醒的堆叠容器；容器是第一次画卡时才建的，所以现场取）。 */
        get containers() {
          const node = typeof idle?.container === 'function' ? idle.container() : null;
          return node === null || node === undefined ? [] : [node];
        },
        /** 回收本实例：停隐藏器、停收工提醒（含摘容器），再把槽清掉。重复调用无副作用。 */
        stop: () => {
          if (instance.stopped === true) return;
          instance.stopped = true;
          for (const part of [hider, idle]) {
            try {
              if (part !== null && part !== undefined && typeof part.stop === 'function') part.stop();
            } catch (error) {
              console.warn('[p9-input-switch] 停实例失败:', error);
            }
          }
          if (win !== null && win !== undefined && win[INSTANCE_KEY] === instance) win[INSTANCE_KEY] = null;
        },
        stopped: false,
      };
      if (win !== null && win !== undefined) {
        try {
          win[INSTANCE_KEY] = instance;
        } catch (error) {
          console.warn('[p9-input-switch] 实例槽写不进去，本页可能叠出第二份:', error);
        }
      }
      return instance;
    }

    /** 读 window 上记着的那一份实例（没有就返回 null）。 */
    function currentSwitchInstance(win) {
      if (win === null || win === undefined) return null;
      let found = null;
      try {
        found = win[INSTANCE_KEY];
      } catch {
        return null;
      }
      return found !== null && typeof found === 'object' ? found : null;
    }

    /**
     * P113：回收上一份实例——调它的 stop，把槽清空。不是浏览器（没有 window）时什么也不做。
     * @returns 回收了返回 true；本来就没有返回 false
     */
    function stopSwitchInstance(win) {
      const previous = currentSwitchInstance(win);
      if (previous === null) return false;
      try {
        if (typeof previous.stop === 'function') previous.stop();
      } catch (error) {
        console.warn('[p9-input-switch] 回收上一份实例失败:', error);
      }
      try {
        win[INSTANCE_KEY] = null;
      } catch {
        // 写不进去也没关系：下面的 install 会覆盖
      }
      return true;
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      /** 自查用：宿主不读这几个键，只为判据 2、3 的自查脚本能直接调纯函数、文案表与重试序列。 */
      displayOf,
      displayText,
      clickAction,
      /** P72 自查用：名单 → CSS 的纯函数、转义、行键前缀与样式表 id。 */
      workerRowCss,
      cssStringEscape,
      ROW_KEY_SESSION_PREFIX,
      HIDE_STYLE_ID,
      /** P135 自查用：侧栏状态点的口径与落位（点键、样式表、回包解析、按行写属性，都是本文件真函数）。 */
      DOT_ATTR,
      DOT_STYLE_ID,
      DOT_ENDPOINT,
      dotOfState,
      stateDotCss,
      applyStateDots,
      dotsFromBoard,
      installWorkerHider,
      /** P117 自查用：溢出按钮的行键前缀、「展开其余 N 个会话」改数、按组数被藏的行（都是本文件真函数）。 */
      ROW_KEY_OVERFLOW_PREFIX,
      adjustExpandText,
      countHiddenRowsByOverflow,
      owningOverflowButton,
      /** P118/P157 自查用：服务端 groups 的收口、按钮组键、按组数「尚未渲染的员工窗」与水位数口径（都是本文件真函数）。 */
      normalizeGroups,
      normalizeSources,
      overflowGroupKey,
      unrenderedWorkersOfGroup,
      overflowNumbersOf,
      countRowsByOverflow,
      HOST_WATERMARK_BASE,
      /** P74 自查用：开关口径、体检正文、命中测量与上报（都是本文件真函数，不是另写一份）。 */
      hideEnabled,
      /** P81 自查用：get 回包 → 四项设置（缺省回落也走这个函数）。 */
      settingsOf,
      /** P177 自查用：Git 受管路径的字面校验/规范化、面板输入校验与错误文案（面板与保存共用这一份）。 */
      GIT_PROTECTED_ROOTS,
      checkGitPathLine,
      gitPathsOfText,
      gitManagedPathsOf,
      gitSelectedPathsOf,
      toggleGitCandidateSelection,
      gitScanCandidatesOf,
      gitCandidateRepoText,
      validateGitPanelInput,
      gitErrorText,
      TakeoverPanel,
      /** P84 自查用：自动交接阈值口径与允许值（面板第四项与 get 回包共用这一份）。 */
      handoffPercentOf,
      HANDOFF_PERCENT_CHOICES,
      /** P138 自查用：同时在跑的窗上限口径、允许值、缺省，以及队列现状的归整（面板第八项与顶部那行共用）。 */
      runningLimitOf,
      RUNNING_WINDOWS_CHOICES,
      RUNNING_WINDOWS_DEFAULT,
      queueInfoOf,
      DEFAULT_QUEUE_INFO,
      configSeenHideKey,
      /** P82 自查用：收工提醒开关口径、右上角提醒（真函数），以及点提醒跳窗的接口。 */
      notifyEnabled,
      installWorkerIdleToasts,
      /** P128 自查用：卡片与容器的两档样式（纯函数，入参是视口宽度）、入场时长、窄屏阈值。 */
      cardStyle,
      stackStyle,
      IDLE_ENTER_MS,
      NARROW_MAX_WIDTH,
      /** P113 自查用：一份实例的装载与回收（apply 走的就是这两个），以及实例槽在 window 上的键。 */
      installSwitchInstance,
      stopSwitchInstance,
      currentSwitchInstance,
      INSTANCE_KEY,
      /** P116 自查用：dock 记录的键与读写（槽只注册一次的凭据），以及首帧 / 失败态的两个纯函数。 */
      DOCK_KEY,
      dockSwitchHolder,
      rememberSwitchState,
      initialSwitchState,
      failedSwitchState,
      loadingSwitchState,
      DEFAULT_SWITCH_SETTINGS,
      /** P202 自查用：常驻设置页的槽/同步常量与纯函数（注册、草稿、校验、广播都走真函数）。 */
      SETTINGS_SECTION_ID,
      SETTINGS_SECTION_ORDER,
      SETTINGS_SLOT_KEY,
      SETTINGS_EVENT,
      SETTINGS_SYNC_KEY,
      SETTINGS_SYNC_MS,
      SETTINGS_WRITE_ROLES,
      selectCurrentSessionId,
      settingsDraftOf,
      settingsPayloadOfValue,
      validateSettingsDraft,
      emitWindowEvent,
      applySettingsToWindow,
      publishSettingsChanged,
      settingsFromSyncEvent,
      settingsSectionHolder,
      /** P115 自查用：收工提醒「记到哪了」在 window 上的键，以及读写它的两个函数。 */
      IDLE_MEMORY_KEY,
      idleMemoryOf,
      pruneIdleMemory,
      openSessionById,
      IDLE_ENDPOINT,
      IDLE_POLL_MS,
      IDLE_TOAST_MS,
      IDLE_FADE_MS,
      IDLE_MAX_VISIBLE,
      IDLE_STACK_ID,
      measureHits,
      sampleRowKeys,
      buildHideReport,
      sendHideReport,
      REPORT_ENDPOINT,
      REPORT_MS,
      TEXT,
      READ_RETRY_DELAYS,
      readWithRetry,
      apply(ctx, config) {
        let translate;
        try {
          ctx.locale.register(NS, TEXT);
          translate = ctx.locale.bind(NS);
        } catch (error) {
          console.warn('[p9-input-switch] locale dictionary not registered:', error);
          translate = key => TEXT.zh[key] ?? key;
        }
        const t = key => {
          try {
            const value = translate(key);
            return typeof value === 'string' && value !== '' ? value : (TEXT.zh[key] ?? key);
          } catch {
            return TEXT.zh[key] ?? key;
          }
        };

        /**
         * P116：dock 槽只挂一次。记录收在 window 的 DOCK_KEY 里，apply 进来几次都认这一份：
         * 组件只建一次（引用稳定 → 宿主重装时 React 认得出是同一个组件，不重挂），槽也只注册一次。
         */
        const dock = dockSwitchHolder(typeof window === 'undefined' ? null : window);
        // 每次 apply 把最新的 ctx 与文案函数换进去：组件渲染/发请求时现取，不把上一份闭包留在里面。
        dock.ctx = ctx;
        dock.text = t;

        /** 输入框下方的指挥开关。 */
        function DispatchSwitch({ sessionId }) {
          // P116：这个组件只建一次（存在 dock.component 里），ctx 与文案在每次 apply 时换进 dock。
          const ctx = dock.ctx;
          const t = typeof dock.text === 'function' ? dock.text : key => TEXT.zh[key] ?? key;
          // P116：同一会话读到过结果就直接铺上（重挂不再先闪「读取中」）；首载才从加载态起步。
          const [state, setState] = React.useState(() => initialSwitchState(dock, sessionId));
          const alive = React.useRef(true);

          React.useEffect(() => {
            alive.current = true;
            // P72：会话换了就让侧栏隐藏器带上本会话 id 重拉名单（Host 按它的 cwd 找对应项目的账本）。
            if (typeof window !== 'undefined') window.__dshHideWorkers?.setSession?.(sessionId);
            return () => { alive.current = false; };
          }, [sessionId]);

          /** 把 Host 回包铺进状态；keepNotice 为真时保留上一句结果。 */
          const applyValue = (value, keepNotice) => {
            const target = value?.target !== null && typeof value?.target === 'object' ? value.target : null;
            const settings = settingsOf(value);
            // P81：设置只认 get 回包；隐藏器收到就换开关（值为 false 时侧栏的行恢复）。
            if (typeof window !== 'undefined') window.__dshHideWorkers?.setSettings?.(settings);
            // P82：收工提醒同样只认这一处；关掉时它一个请求都不发，已弹出的也收掉。
            if (typeof window !== 'undefined') window.__dshWorkerIdleToasts?.setSettings?.(settings);
            setState(current => {
              const nextNotice = typeof value?.line === 'string'
                ? value.line
                : (keepNotice
                  ? current.notice
                  : (typeof value?.notice === 'string' ? value.notice : null));
              const next = {
                phase: 'ready',
                enabled: value?.enabled === true,
                role: typeof value?.role === 'string' ? value.role : 'normal',
                target,
                busy: false,
                error: null,
                notice: nextNotice,
                settings,
                // P125：模型目录只在 op=get 的回包里；写设置的回包不带 models，那时沿用上一次读到的目录。
                models: Array.isArray(value?.models) ? modelsOf(value) : current.models,
                defaults: modelDefaultsOf(value),
                // P138：队列现状只从带 queue 的回包里换（op=settings 的回包不带，那时沿用上一次读到的，不清零）。
                queueInfo: value !== null && typeof value === 'object'
                  && (value.queue !== undefined || value.tickets !== undefined)
                  ? queueInfoOf(value)
                  : current.queueInfo,
                contextPercent: typeof value?.contextPercent === 'number' && Number.isFinite(value.contextPercent)
                  ? value.contextPercent
                  : null,
                contextPercentReason: typeof value?.contextPercentReason === 'string' ? value.contextPercentReason : null,
                // P177：读到新回包（接管/写设置/重读）就收起旧面板与旧的 Git 探测结果，下次展开重新探测。
                gitStatus: null,
                panel: null,
              };
              // P116：这份结果记在页面上——组件被宿主重挂时首帧直接铺它，不再先画「读取中」。
              rememberSwitchState(dock, sessionId, next);
              return next;
            });
          };

          /**
           * P202：只更新设置相关显示，不动面板/角色/队列（轮询或其它窗口保存时用）。
           * 同一份设置推给侧栏隐藏器与收工提醒；记住最新状态，重挂首帧也带新值。
           */
          const applyIncomingSettings = incoming => {
            const nextSettings = settingsOf({ settings: incoming !== null && typeof incoming === 'object' && incoming.settings !== null && typeof incoming.settings === 'object' ? incoming.settings : incoming });
            if (typeof window !== 'undefined') {
              const ui = applySettingsToWindow(window, nextSettings);
              if (ui !== null) nextSettings.gitManagedPaths = ui.gitManagedPaths;
            }
            setState(current => {
              if (current.phase !== 'ready') return current;
              const next = { ...current, settings: nextSettings };
              rememberSwitchState(dock, sessionId, next);
              return next;
            });
          };

          // P116：读状态。依赖只有 sessionId —— 宿主重渲染、悬停、点输入框都不会重跑（别的事件不许发请求）。
          // 静默重读：已经就绪就保持原样（连 state 对象都不换，不触发重渲染，opacity 仍 0.82）；
          // 只有还没有任何结果时才置 loading。失败走 failedSwitchState：有结果就只挂错误，不动开/关。
          React.useEffect(() => {
            let cancelled = false;
            setState(current => (current.phase === 'ready'
              ? current
              : { ...current, phase: 'loading', error: null }));
            readWithRetry(ctx, sessionId).then(result => {
              if (cancelled || !alive.current) return;
              if (result.ok) {
                applyValue(result.value, false);
              } else {
                setState(current => failedSwitchState(current, `${t('reading_failed')}：${result.message}`));
              }
            });
            return () => { cancelled = true; };
          }, [sessionId]);

          // P202：及时同步。设置页保存后当前窗口立即收到自定义事件；其它窗口收 storage 事件；
          // 收不到的（隐身模式/禁用存储/后台标签）由 5 秒轮询和页面重新可见时补拉 op=get，最多 10 秒内一致。
          React.useEffect(() => {
            const win = typeof window === 'undefined' ? null : window;
            const doc = typeof document === 'undefined' ? null : document;
            const onSync = event => {
              if (!alive.current) return;
              const incoming = settingsFromSyncEvent(event);
              if (incoming !== null) applyIncomingSettings(incoming);
            };
            const refreshFromHost = () => {
              if (!alive.current) return;
              if (doc !== null && doc.visibilityState === 'hidden') return;
              call(ctx, 'get', { sessionId }).then(result => {
                if (!alive.current || result === null || typeof result !== 'object' || result.ok !== true) return;
                const value = result.value !== null && typeof result.value === 'object' ? result.value : {};
                if (value.settings !== null && typeof value.settings === 'object') applyIncomingSettings(settingsOf(value));
              });
            };
            const onVisibility = () => {
              if (doc !== null && doc.visibilityState !== 'hidden') refreshFromHost();
            };
            try { win?.addEventListener?.(SETTINGS_EVENT, onSync); } catch { /* 老环境没有事件 API */ }
            try { win?.addEventListener?.('storage', onSync); } catch { /* 同上 */ }
            try { doc?.addEventListener?.('visibilitychange', onVisibility); } catch { /* 同上 */ }
            let timer = null;
            try {
              if (win !== null && typeof win.setInterval === 'function') timer = win.setInterval(refreshFromHost, SETTINGS_SYNC_MS);
            } catch { timer = null; }
            return () => {
              try { win?.removeEventListener?.(SETTINGS_EVENT, onSync); } catch { /* ignore */ }
              try { win?.removeEventListener?.('storage', onSync); } catch { /* ignore */ }
              try { doc?.removeEventListener?.('visibilitychange', onVisibility); } catch { /* ignore */ }
              if (timer !== null) {
                try {
                  if (win !== null && typeof win.clearInterval === 'function') win.clearInterval(timer);
                  else if (typeof clearInterval === 'function') clearInterval(timer);
                } catch { /* ignore */ }
              }
            };
          }, [sessionId]);

          // 结果只留在状态里（悬停时看），过一会儿清掉，不再占输入框下面一行。
          React.useEffect(() => {
            if (state.notice === null) return undefined;
            const timer = setTimeout(() => {
              if (!alive.current) return;
              setState(current => ({ ...current, notice: null }));
            }, NOTICE_MS);
            return () => clearTimeout(timer);
          }, [state.notice]);

          // 面板开着时按 Esc = 取消：只关面板，一个请求都不发、一个字节都不写。
          React.useEffect(() => {
            if (state.panel === null) return undefined;
            if (typeof document === 'undefined' || document === null
              || typeof document.addEventListener !== 'function') return undefined;
            const onKeyDown = event => {
              if (event?.key !== 'Escape' || state.busy === true) return;
              if (typeof event.preventDefault === 'function') event.preventDefault();
              setState(current => ({ ...current, panel: null, gitStatus: null }));
            };
            document.addEventListener('keydown', onKeyDown);
            return () => {
              if (typeof document.removeEventListener === 'function') document.removeEventListener('keydown', onKeyDown);
            };
          }, [state.panel, state.busy]);

          /**
           * P177：只读 Git 状态探测。触发条件只有「接管设置面板开着 + Git 分组已展开 + 启用勾着」三项同时成立；
           * 折起分组、没勾启用、面板关着、总控交出确认框都不发请求（关闭时零请求、零 git 进程）。
           * 探测结果只影响这一行只读文案，不改设置文件、不改仓库。
           */
          const gitProbeOpen = state.panel !== null
            && state.panel._action !== 'confirm'
            && state.panel._gitOpen === true
            && state.panel.gitEnabled === true;
          React.useEffect(() => {
            if (gitProbeOpen !== true) return undefined;
            let cancelled = false;
            setState(current => ({ ...current, gitStatus: { phase: 'loading' } }));
            call(ctx, 'git-status', { sessionId }).then(result => {
              if (cancelled || !alive.current) return;
              if (result !== null && typeof result === 'object' && result.ok === true) {
                setState(current => ({ ...current, gitStatus: { phase: 'ready', value: result.value ?? {} } }));
              } else {
                setState(current => ({
                  ...current,
                  gitStatus: {
                    phase: 'error',
                    message: typeof result?.message === 'string' && result.message !== '' ? result.message : '未知错误',
                  },
                }));
              }
            });
            return () => { cancelled = true; };
          }, [gitProbeOpen, sessionId]);

          /**
           * 面板里的五项 → 要写进设置文件的那份（缺省与面板勾选同一口径：只有显式 false 才算关）。
           * P125：另带三个模型键。选了模型就写 provider + model；没选模型（跟宿主默认）三个键都写空串，
           * 档位只跟着模型走——派活要求 provider 与 model 成对，只给档位没有意义。
           * P177：另带 Git 四键——受管路径取自已校验过的多行输入（规范化成 `/` 分隔、去重），
           * 模式固定 acceptance，自动推送固定 false（界面没有开启控件）。
           */
          const settingsFromPanel = picked => {
            const model = typeof picked?._model === 'string' ? picked._model : '';
            const provider = typeof picked?._provider === 'string' ? picked._provider : '';
            const effort = typeof picked?._effort === 'string' ? picked._effort : '';
            const gitCheck = validateGitPanelInput(picked);
            return {
              hideWorkerRows: picked.hideWorkerRows !== false,
              fullAutopilot: picked.fullAutopilot === true,
              notifyOnWorkerIdle: picked.notifyOnWorkerIdle !== false,
              maxRunningWindows: runningLimitOf(picked.maxRunningWindows),
              allowParallelDispatch: runningLimitOf(picked.maxRunningWindows) > 1,
              handoffAtContextPercent: handoffPercentOf(picked.handoffAtContextPercent),
              defaultProvider: model === '' ? '' : provider,
              defaultModel: model,
              defaultReasoningEffort: model === '' ? '' : effort,
              gitEnabled: picked.gitEnabled === true,
              gitManagedPaths: gitCheck.ok ? gitCheck.paths : [],
              gitMode: 'acceptance',
              gitAutoPush: false,
            };
          };

          /**
           * P122：确认框里点「交出总控」：只发 release，不写设置文件。
           * 交出之前/之后本窗都不是「配置的入口」——设置只在接管侧写（takeOver）。
           * 失败就把错误原文摆出来并关掉卡片（开关仍是「开」）；成功走 applyValue 铺回新状态。
           */
          const releaseNow = () => {
            if (state.phase !== 'ready' || state.role !== 'orchestrator') return;
            setState(current => ({ ...current, busy: true, error: null }));
            call(ctx, 'release', { sessionId, confirm: true }).then(result => {
              if (!alive.current) return;
              if (!result.ok) {
                setState(current => ({ ...current, panel: null, busy: false, error: `${t('writing_failed')}：${result.message}` }));
                return;
              }
              applyValue(result.value, false);
            });
          };

          /**
           * P202：接管确认框里点「接管此工程」只发 takeover（confirm:true），成功后铺回新状态；
           * 一个字节的设置文件都不写，设置由常驻设置页单独保存。失败把错误原文摆出来并关掉卡片。
           */
          const takeOver = () => {
            if (state.role === 'employee' || state.phase !== 'ready' || state.busy === true) return;
            setState(current => ({ ...current, busy: true, error: null }));
            call(ctx, 'takeover', { sessionId, confirm: true }).then(result => {
              if (!alive.current) return;
              if (!result.ok) {
                setState(current => ({ ...current, panel: null, busy: false, error: `${t('writing_failed')}：${result.message}` }));
                return;
              }
              applyValue(result.value, false);
            });
          };

          /** P182：打开初始化/基线确认框前先取只读清单；取消、关闭只关内层确认，不发写请求。 */
          const askGitBaseline = () => {
            if (state.panel === null || state.busy === true) return;
            setState(current => {
              if (current.panel === null) return current;
              return { ...current, busy: true, panel: { ...current.panel, _gitError: null, _gitAsk: { phase: 'loading', includeDirty: false } } };
            });
            call(ctx, 'git-baseline-preview', { sessionId }).then(result => {
              if (!alive.current) return;
              if (result !== null && typeof result === 'object' && result.ok === true
                && result.value !== null && typeof result.value === 'object') {
                setState(current => {
                  if (current.panel === null) return { ...current, busy: false };
                  return { ...current, busy: false, panel: { ...current.panel, _gitAsk: { ...result.value, phase: 'ready', includeDirty: false } } };
                });
                return;
              }
              const reason = typeof result?.message === 'string' && result.message !== '' ? result.message : '读取清单失败';
              setState(current => {
                if (current.panel === null) return { ...current, busy: false, error: String(t('git_baseline_failed')).replace('{reason}', reason) };
                return {
                  ...current, busy: false,
                  panel: { ...current.panel, _gitAsk: null, _gitError: { code: 'git_err_server', path: '', root: '', message: reason } },
                };
              });
            });
          };

          /** P182：确认框第二次确认后，带着 _gitConfirmed 走“接管 → 写设置 → 执行基线”的同一条链。 */
          const confirmGitBaseline = () => {
            if (state.panel === null || state.busy === true) return;
            const ask = state.panel._gitAsk;
            if (ask === null || typeof ask !== 'object' || ask.phase !== 'ready') return;
            if (ask.needsDirtyConfirm === true && ask.includeDirty !== true) return;
            const picked = {
              ...state.panel,
              _gitAsk: null,
              _gitConfirmed: true,
              _gitIncludeDirty: ask.includeDirty === true,
            };
            setState(current => ({ ...current, panel: picked }));
            takeOver(picked);
          };

          const toggle = () => {
            const action = clickAction(state.role, state.phase, state.busy, displayOf(state.role, state.enabled).on);
            if (action === 'confirm') {
              // P122：总控点「开」→ 只开交出确认框：一颗问题、两颗按钮，一个设置项都不带。
              setState(current => ({ ...current, panel: { _action: 'confirm' }, error: null }));
            } else if (action === 'takeover') {
              // P202：普通窗 / 未登记目录 → 只开接管确认框（标题/一句后果/取消/接管此工程），不带任何设置项。
              // 取消由 onCancel 只关卡片，零请求；确认才 takeover，成功后不再顺带写设置。
              setState(current => ({ ...current, panel: { _action: 'takeover' }, error: null }));
            }
            // action === 'none'（员工窗 / 读取中 / 读失败 / 处理中）：一个请求都不发、不弹面板、不写文件
          };

          const loading = state.phase === 'loading';
          const failed = state.phase === 'error';
          const busy = state.busy === true;
          const enabled = state.enabled === true;
          const shown = displayOf(state.role, enabled);
          const employee = shown.kind === 'readonly';
          const projectName = typeof state.target?.name === 'string' && state.target.name !== '' ? state.target.name : '本项目';

          // P202：指挥开关只画确认框——总控交出确认、普通窗/未登记接管确认；设置已迁到常驻 DSH 设置页。
          let panelNode = null;
          if (state.panel !== null && state.panel._action === 'confirm') {
            panelNode = h(ReleaseConfirm, {
              title: t('release_title'),
              body: t('release_body'),
              busy,
              t,
              onCancel: () => setState(current => ({ ...current, panel: null })),
              onConfirm: releaseNow,
            });
          } else if (state.panel !== null && state.panel._action === 'takeover') {
            panelNode = h(TakeoverConfirm, {
              title: t('takeover_title'),
              body: t('takeover_body'),
              busy,
              t,
              onCancel: () => setState(current => ({ ...current, panel: null })),
              onConfirm: takeOver,
            });
          }

          // 真失败（重试用尽）时把错误原文直接摆到开关旁边：一行、放不下省略号截断，悬停看全文。
          // 不再只留一个「！」把原文藏在 title 里——用户看不清写什么就等于没提示。
          const errorSpan = state.error === null ? null : h('span', {
            'data-p9-error': '',
            title: state.error,
            style: {
              color: '#c0392b',
              fontSize: '12px',
              lineHeight: '20px',
              cursor: 'help',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 'min(52vw, 460px)',
              display: 'inline-block',
              verticalAlign: 'bottom',
            },
          }, state.error);

          // 员工窗：灰色只读一句「汇报：开/关」——没有按钮、没有 onClick、没有 hover 高亮，
          // 光标是 not-allowed；点下去不会进任何处理函数，也就不发请求、不弹设置面板、不写文件。
          if (employee) {
            const text = loading ? t('loading') : failed ? t('reading_failed') : displayText(state.role, enabled, t);
            return h('div', {
              'data-p9-dispatch-switch': '',
              'data-role': 'employee',
              'data-readonly': 'true',
              'data-enabled': enabled ? 'true' : 'false',
              'aria-disabled': 'true',
              title: state.error === null ? t('readonly') : `${t('readonly')}\n${state.error}`,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                height: '24px',
                padding: '0 8px',
                border: '1px solid rgba(128,128,128,0.28)',
                borderRadius: '999px',
                background: 'rgba(128,128,128,0.10)',
                fontSize: '12px',
                lineHeight: '22px',
                color: '#9ca3af',
                opacity: 0.9,
                userSelect: 'none',
                cursor: 'not-allowed',
              },
            }, h('span', {
              'data-p9-dispatch-state': '',
              style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
            }, text), errorSpan);
          }

          // 动作说明 + 上一次结果拼进 title：悬停才显示，平时不占行。
          const action = shown.on
            ? t('switch_release')
            : t('switch_on').replace('{name}', projectName);
          const parts = [action];
          // P301：开关提示同步显示唯一有效执行容量；员工窗不注入这份设置摘要。
          if (state.phase === 'ready' && state.role !== 'employee') {
            const capacity = capacityOfReply({ settings: state.settings, capacity: state.settings.capacity });
            parts.push(String(t('switch_capacity')).replace('{n}', String(capacity.effective)));
          }
          if (state.notice !== null) parts.push(`${t('last')}：${state.notice}`);
          if (state.error !== null) parts.push(`${t('error')}：${state.error}`);
          const title = parts.join('\n');

          // P89：读到回包之前不画「关」。以前挂载即按初值 role:'normal' 画成关，值到手再跳成开，
          // 每次挂载都闪一下（真机反馈的「瞬间关闭又瞬间开启」）。没读到就画待定态：
          // 圆点居中、灰、不可点，也不做 120ms 位移——「不知道」不等于「关」。
          const pending = loading === true;
          return h('div', {
            style: { display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 },
          },
          h('div', {
            'data-p9-dispatch-switch': '',
            'data-role': state.role,
            'data-enabled': enabled ? 'true' : 'false',
            'data-p9-dispatch-pending': pending ? '' : null,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              height: '24px',
              padding: '0 2px',
              fontSize: '12px',
              lineHeight: '24px',
              color: 'inherit',
              opacity: loading ? 0.55 : 0.82,
              userSelect: 'none',
            },
          },
          h('span', { style: { whiteSpace: 'nowrap' } }, t('label')),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': pending ? 'mixed' : (shown.on ? 'true' : 'false'),
            'aria-label': `${t('label')}：${displayText(state.role, enabled, t)}`,
            title,
            disabled: busy || loading || failed,
            onClick: toggle,
            style: {
              position: 'relative',
              width: '34px',
              height: '20px',
              padding: 0,
              border: 'none',
              borderRadius: '999px',
              cursor: busy || loading || failed ? 'default' : 'pointer',
              background: pending
                ? 'rgba(128,128,128,0.22)'
                : failed
                  ? 'rgba(190,60,60,0.55)'
                  : shown.on ? '#2f7cf6' : 'rgba(128,128,128,0.42)',
              transition: pending ? 'none' : 'background 120ms ease',
              flex: '0 0 auto',
            },
          },
          h('span', {
            'aria-hidden': true,
            style: {
              position: 'absolute',
              top: '2px',
              left: pending ? '9px' : shown.on ? '16px' : '2px',
              width: '16px',
              height: '16px',
              borderRadius: '999px',
              background: '#fff',
              opacity: pending ? 0.55 : 1,
              boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
              transition: pending ? 'none' : 'left 120ms ease',
            },
          })),
          h('span', {
            'data-p9-dispatch-state': '',
            style: { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
          }, loading ? t('loading') : failed ? t('reading_failed') : displayText(state.role, enabled, t)),
          errorSpan),
          panelNode);
        }

        // P116：槽只注册一次（记录在 dock 上）。以前每次 apply 都 inject + register 一遍、还新建一个
        // DispatchSwitch 函数——组件引用一变就是重挂，重挂跑一遍读状态的 effect（先置 loading），开关闪一次灰。
        // 注入失败或宿主 register 抛错时把标记退回来，下一次 apply 再试，别把槽永久留空。
        if (dock.component === null || typeof dock.component !== 'function') dock.component = DispatchSwitch;
        if (dock.slotRequested !== true) {
          dock.slotRequested = true;
          const registerOnce = () => {
            try {
              const dispose = ctx.slots.register({
                name: 'conversation.composer.dock',
                id: 'p9-dispatch',
                order: 10,
                locale: NS,
              }, dock.component);
              dock.registered = true;
              return dispose;
            } catch (error) {
              dock.slotRequested = false;
              dock.registered = false;
              console.warn('[p9-input-switch] dock 槽注册失败，下一次 apply 再试:', error);
              return undefined;
            }
          };
          try {
            ctx.slots.inject('conversation.composer.dock', registerOnce);
          } catch (error) {
            dock.slotRequested = false;
            dock.registered = false;
            console.warn('[p9-input-switch] dock 槽注入失败，下一次 apply 再试:', error);
          }
        }

        // P202：常驻 DSH 原生设置页分区。无条件注册，不看指挥开关、角色、是否总控；
        // 与 dock 一样每份模块实例只注册一次，热重载换令牌后重新注册。
        const settingsHolder = settingsSectionHolder(typeof window === 'undefined' ? null : window);
        settingsHolder.ctx = ctx;
        settingsHolder.text = t;
        if (settingsHolder.component === null || typeof settingsHolder.component !== 'function') settingsHolder.component = CommandDeckSettings;
        if (settingsHolder.slotRequested !== true && ctx.slots !== null && typeof ctx.slots === 'object' && typeof ctx.slots.inject === 'function') {
          settingsHolder.slotRequested = true;
          const registerSettingsSectionOnce = () => {
            try {
              const dispose = ctx.slots.register({
                name: 'settings.section',
                id: SETTINGS_SECTION_ID,
                order: SETTINGS_SECTION_ORDER,
                label: () => (typeof settingsHolder.text === 'function' ? settingsHolder.text('settings_nav') : TEXT.zh.settings_nav),
                locale: NS,
              }, settingsHolder.component);
              settingsHolder.registered = true;
              return dispose;
            } catch (error) {
              settingsHolder.slotRequested = false;
              settingsHolder.registered = false;
              console.warn('[p9-input-switch] settings.section 槽注册失败，下一次 apply 再试:', error);
              return undefined;
            }
          };
          try {
            ctx.slots.inject('settings.section', registerSettingsSectionOnce);
          } catch (error) {
            settingsHolder.slotRequested = false;
            settingsHolder.registered = false;
            console.warn('[p9-input-switch] settings.section 槽注入失败，下一次 apply 再试:', error);
          }
        }

        // P72：侧栏隐藏员工窗（只做显示层；开关 P81 起由设置文件接手，op=get 的 settings.hideWorkerRows）。
        // P82：员工收工提醒（只做显示层；开关看设置文件的 notifyOnWorkerIdle，点提醒走 uiWorkspace.openSession）。
        // P113：两样必须同生同死——installSwitchInstance 先把上一份停掉（定时器、容器、监听），再装新的这一份，
        // 全页只有一份在跑；以前这里直接调两个 install，apply 被多次调用就叠出多份轮询与多张卡。
        // 装好的这一份记在 window.__dshInputSwitchInstance，apply 的返回值仍是原来的 undefined（不扩宿主契约）。
        installSwitchInstance(ctx, config, { text: t });
      },
    };
  },
});
