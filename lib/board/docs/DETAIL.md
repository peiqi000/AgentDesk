# 桌面端看板入口（@local/dsh-board）

会话标题行（`conversation.session.header.actions`，与 cost-meter 的「费用明细」同一个 slot）
加一个「看板」按钮：点一下在按钮右边展开一条**简略版**，再点一下（或点条上的「收起」）收起来。
P189 起简略条只保留「收起」，不再有「展开详细」按钮；P317 起整页浏览走简略条内「指挥全景」入口
（点会话标题行「看板」展开简略条后，在「收起」左侧出现；再点「看板」或「收起」后随简略条不在 DOM）。
旧 `requestPanelOpen` / `BoardOverlay`
实现保留为内部接口与回归对象，由 P227 复用并持久化开合，不再由 HUD 入口打开。

## 看板 → 简略版（P145；P189 去掉 HUD「展开详细」）

三处入口各管一件事，不要混：

| 位置 | 谁 | 干什么 |
|---|---|---|
| 会话标题行 order 2 | 「看板」按钮（`dsh-board`） | 只开合简略版；左侧那颗状态点跟账本走 |
| 会话标题行 order 3 | 简略版（`dsh-board-hud`） | 平时不渲染；两块：总控 / 员工；条尾（「收起」左侧）内嵌指挥全景入口 |
| 简略版条尾 | 「指挥全景」+「收起」 | P317 起「指挥全景」整页入口（`BoardPanoramaEntry`）直接渲染在条内「收起」左侧，只在看板展开时出现、收起后不在 DOM；用槽位原始 `sessionId` 打开全视口整页承载面加载 `/api/p2-board?view=panorama`，嵌入态顶栏右侧预留窗口按钮安全区、返回控件在顶部居中。「收起」收起简略版（P189 删除「展开详细」按钮与文案） |

- **开合（P227）**：简略条 `dsh-board:hud-open` 与详细面板 `dsh-board:panel-open` 各存一份全局
  `localStorage` 偏好（`'1'` 展开 / `'0'` 收起），不按会话分键。首次无偏好两者都收起、不主动弹开；
  展开或收起一次后，切会话、重挂载、刷新或重启沿用同一份偏好，只把取数换成当前会话。模块级订阅
  让按钮、条与已挂载的面板同步；存储不可用或读写抛错时默认仍收起、内存兜底且不抛错。
- **绑定**：会话 id 只认槽位 props（宿主 BUILTIN_SOURCE `props: ['sessionId']`），空串时退回
  `resolveSessionId('')` 的地址兜底链。不再去等 `sessions` 服务——上一版挂在 root 作用域的
  浮层上，那一层没有会话级服务、`inject` 也等不到，所以条上永远「未绑定」。
- **取数**：`GET /api/p2-board?format=json&sessionId=<id>`。简略版单独开着时 5 秒一轮；与「看板」按钮
  同会话时共用按钮那条 2.5 秒的摘要通道（见下面 P175 一节）。开着时挂上先取一次，窗口 `focus`、
  页面回到前台各补一次；关着不取数；已经拿到过正常摘要后偶尔失败留着上一份，不清空。
- **形态**：`display:flex; align-items:center; gap:10px; flex:1 1 auto; min-width:360px; height:26px`，
  不 `position: fixed`、没有阴影浮层，颜色走宿主主题变量（`--dsw-alias-*`）。
- **两块**：**总控**（`第 N 任 · 最近动作相对时间`，不写会话号）/ **员工**（在跑行：
  `[转圈] 环节号 已跑时长`，如 `P149 12分`——编号加粗、时长次要色，名称不进条面；最多 3 行，
  超出写「等 N 个」，没有写「无」）。小标题「总控」「员工」13px 加粗、内容 12px，两块之间一条竖线。
  点行跳对应会话（`uiWorkspace.openSession`，退路 `sessions.open`）；悬停员工行写
  `环节号 环节名 · 状态 · 已跑时长`（如 `P149 收工提醒带项目名 · 进行中 · 已跑 12 分钟`），不写窗口号。
- **转圈**：每条在跑行行首一个 8px 圆环，边框两色（`--dsw-alias-brand-primary` +
  `--dsw-alias-border-l2`），`@keyframes dsh-hud-spin` 1 秒一圈、常转；`prefers-reduced-motion: reduce`
  下 `animation: none`，圆环留着当静态圆点。空态与未绑定不画转圈。
- **状态点**：按钮左侧那颗点跟 `META_POLL_MS = 2500` 的共享摘要通道走（账本一变 3 秒内换色）；
  `document.hidden` 时停表并取消在途请求、回前台立刻补一次；已经有过正常摘要后失败保持上一份颜色，不清空。
  P317 起整本账的点把 `conditional`（有条件通过）按已通过计入：有打回判红，已通过 + 有条件通过 ≥ 总数 − 作废判绿，其余判蓝。

## 摘要数据流：按会话隔离、取消与短重试（P175）

页首的「看板」按钮（`BoardEntry`）和简略版（`BoardHud`）读的是同一份摘要
`GET /api/p2-board?format=json&sessionId=<id>`，但两边的状态、请求和重试都按 `sessionId` 分开管：

- **按 sid 共享的单飞源**：`startMetaPolling({ sid, readMeta, apply, intervalMs })` 进模块级 `metaHubs`，
  同一个 sid 的订阅者共用一条通道、一份在途请求和最后一份结果。按钮订阅时每 2.5 秒一轮；简略版
  开着时也订阅同一条，两者同时在线取更短的 `META_POLL_MS = 2500`，简略版单独开着按
  `HUD_POLL_MS = 5000`。一次轮询只发一个请求，回包同时交给按钮和条；后加入的订阅者先拿到通道里
  最后一份结果。通道只属于自己的 sid，不会把 A 的结果交给 B。
- **状态按 sid 分键**：`BoardHud` 的摘要存成 `{ sid, meta }`，只有 `metaBox.sid === 当前 sid` 才画；
  `BoardEntry` 同样只认当前 sid 的 `{ sid, meta }`。切会话当刻旧项目的数据直接下屏，简略版两块显示
  中性的 `HUD_LOADING_TEXT = '读取中…'`（`hudOf(meta).loading` 在 `phase !== 'ready'` 时为真）。
  只有成功回包（`phase:'ready'`）里对应块为空才写「无」；首个结果回来前、首轮短暂失败重试中都不算空。
  已经拿到过本会话正常摘要后偶尔失败，保留上一份，不把条清空。
- **切换即取**：切 `sid`（或简略版从关到开）会立刻订阅新 sid 的通道并马上取一次，不依赖下一次定时；
  新回包一到就显示，不等 5 秒轮询。没有会话 id（`sid === ''`）仍是一次取数都不发，条上写「会话未就绪」。
- **取消与隔离**：`requestWithTimeout(url, ms, read, signal)`、`readMeta(sid, { signal } | signal)`、
  `startMetaPolling({ signal, ... })` 都认外部 `AbortSignal`。每个 sid 通道的请求带自己的
  `AbortController`；切 `sid`、收起简略版、卸载、页面隐藏时退订，最后一个订阅者离开就停表并 abort
  在途请求（简略版与按钮共用同一请求时，只要还有一方需要就不打断它）。晚到的旧回包靠
  `hub.inflight === job` 与 `metaBox.sid` 两道检查丢弃，绝不写进新会话。
- **错误短退避**：心跳一轮失败（网络错、HTTP 非 2xx、回包 `ok:false` 如未绑定会话、10 秒超时）后
  按 `META_RETRY_BASE_MS = 400` 起步指数退避重试，最多 `META_RETRY_LIMIT = 3` 次
  （400 → 800 → 1600ms，单次不超过当前轮询间隔），全部落空后回到常规轮询节拍，不紧循环；
  一次成功后清零重试计数。主动取消（abort）不重试；abort / 超时的心跳错误不弹「取数失败」，
  面板详情刷新那条独立的 20 秒路径与 10 秒超时提示照旧（见「刷新：就地换内容，不换地址」）。

# 数据

宿主路由 `GET /api/p2-board` 每次请求现读「账本三件套」（`账本.json`、`挂账.json`、`决策.json`）
与可选的 `要求.json`，
用 JS 拼出与 `P2_看板v1\看板-流程版.html` 同款页面：

- 顶部：工程、第几批、总控第几任、`已通过 / 总环节`、未清待处理条数、总控会话（点一下跳到总控会话）、生成时间
- 流程：环节横排，按 id 数字排序，当前阶段（状态不是 pass 且最近动作最晚）黑框高亮
- 当前阶段卡片、环节明细表、未清待处理、「要求与口径」两子栏（要求全量 + 最近 5 条口径）

### 三件套的读数状态

模型里带 `reads = {账本, 挂账, 决策, 要求}`，每项都是 `{ok, reason}`：

- `挂账.json` / `决策.json` 不存在、坏 JSON、顶层不是数组，都算**读不到**，`reason` 写一句原因；
- 读不到的区块写「读不到：<原因>」，不显示 0 条，也不写「没有未清待处理」「还没有口径记录」；
- 三件套里任何一件读不到，顶部摘要下多一行橙框「读不到：…」；
- `要求.json` 缺失或为空数组算「读得到、空表」（`ok:true`，页面写「暂无要求」，不弹警告）；
  存在但坏 JSON / 顶层不是数组才算读不到，要求栏写「读不到要求：<原因>」；旧三件套与其余区块照常；
- JSON 接口（`format=json`）在待处理读不到时 `openDebts` 为 `null`，另给 `openDebtsReason`，不再报 0 条；
- 账本本身读不到时走「账本不存在」空状态页，detail 里带原因。

### 空环节

`账本.json` 读到了但 `环节` 为空（或没有数组）：当前阶段卡片写
「账本里没有环节（可能账本还没建或结构不对）」，不走「全部环节已通过」。
按钮悬停提示同样按 `counts.总数 === 0` 区分这两种状态。

## 要求与口径（P161）

原来的「最近定的口径」块改名「要求与口径」，里面分两个子栏：

- **要求**（`data-board-sub="要求"`）：全量列 `要求.json` 的 R 条，不限条数、不截断；按强度
  `必须 → 应当 → 可以`、同强度按 R 编号数字升序（R4 在 R10 前）。每条显示 `R#`、状态、强度、正文，
  非空的 `代价` / `用在哪` / `不适用` / `范围` / `到期` 跟在正文下面；`停用` 显示为「已停用」，
  `已被取代` 原样显示并标「终态」。模型里是 `requirements`（同序全量），JSON 摘要也带这份，
  另有 `requirementsReadable` / `requirementsReason`。
- **口径**（`data-board-sub="口径"`）：照旧取 `决策.json` 最新 5 条 D 条，新的在前，文案与原来一致。
- **停用 / 生效**：`生效` 行给「停用」按钮，`停用` 行给「生效」按钮；`已被取代` 是终态，不给按钮。
  P227 起只有请求会话就是这本账 `总控.sessionId` 时才给可用按钮；普通、商讨、员工等只读窗口仍能看到
  要求与状态，但按钮带 `disabled`，并在要求子栏显示「要求为只读：只有本项目总控会话可以停用或启用」。
  按钮不带任何 JSON 改写逻辑，只把 `op=requirement-set&id=R#&to=停用|生效` POST 回同一条看板路由。
  宿主侧的 `runSetRequirement` 起 python 子进程调用**账本目录里的** `记账.py set-requirement`，
  参数只有 `--id`、`--状态`（带上操作会话的 `--by`）；脚本路径默认 `<账本目录>\记账.py`、
  可用 `config.ledgerScript` 覆盖，解释器沿用 `config.python → DSH_PYTHON → python`。
  状态机、终态拒绝、留底与流水都由 `记账.py` 负责，看板不直接写 `要求.json`。
- **回包**：成功 `{ok:true, id, to, output}`；拒绝 `{ok:false, error}`，`error` 原样带 `记账.py` 的可读原因
  （如「已被取代，是终态」）。页内脚本成功后提示并重载当前 iframe 页，即显示新状态；失败把原因写在
  要求子栏下方。P227 起读侧放宽不再等于写侧：`requirement-set` 与 `requirement-save` /
  `requirement-restore` 一样，服务端另调 `authorizePanoramaSave` 只认本项目总控会话；只读窗口
  能 GET 看页面，但任何写 op 都 403 且零文件改动。写操作不接受 `ledger` 诊断参数。

## 界面文案口径

- 头部只留人话：批次号 `B1` 显示成「第 1 批」，接手轮次显示成「总控第 10 任」，不露分母；
- 顶部「当前项目：<名>」后面不再带括号解释（匹配方式属实现细节，界面不写）；
- 页脚不留说明段：本页怎么刷新、折叠状态记在哪，都由行为本身体现，不写脚注；
- 头部「总控会话」带 `data-jump-session="<总控 sessionId>"`，点一下走和环节框同一条跳转
  （页面发 `dsh-board:open-session` → 浏览器半侧 `jumpToSession`）；账本里没有总控时显示「无」且不可点。

## 看板上的筛选、进度与状态点（P135）

- **筛选条**（流程区块上方）：六颗状态按钮——全部 / 进行中 / 待验收 / 打回 / 已通过 / 作废；
  右边一个搜索框，按环节号、名称、会话 id（完整或去掉 `session-` 的短 id）做子串匹配，不分大小写、去首尾空白。
  两件事同时生效（与）。环节框与明细行都带 `data-dsh-board-row` + `data-stage-state` + `data-stage-search`，
  过滤是纯前端的：隐藏/显示已渲染的节点，不重新取数、不加路由。计数写「显示 n / N 个环节」，
  一个都没命中时露一句「没有匹配的环节」。选择存 `localStorage` 的 `dsh-board:filter`（`{state, q}`），重开沿用。
  状态归组：`pass` → 已通过；`待验收` → 待验收；`reject` → 打回；`作废` → 作废；其余（已发 / 进行中 / 未发 /
  有条件通过）→ 进行中。
- **进度条分三段**：绿＝已通过、黄＝待验收、红＝打回；分母是「非作废」的环节数。旁边写「待验收 n · 打回 m」。
- **明细行两颗小按钮**：「打开会话」复用 `data-jump-session`（与头部总控会话同一条消息）、
  「复制会话 id」用 `navigator.clipboard`，1 秒内按钮文字变「已复制」再换回；没登记员工窗的行两颗都禁用。
- **状态点**：P317 起绿＝已结束并通过（`pass` 或 `conditional` 有条件通过）、红＝打回（`reject`）、蓝＝还没落成终态（已发 / 进行中 / 待验收 / 未发），作废不画。
  整本账：有打回→红；已通过 + 有条件通过 不足「总数 − 作废」（还有待验收、在跑等）→蓝；非作废都结束并通过→绿；无环节不画。
  摘要 `counts` 带 `有条件通过`，按钮点与 `sessions[].dot` 在 board 与 switch 两侧同一口径（`dotOfState('conditional') === 'pass'`）。
  「看板」按钮上那颗点用 `format=json` 回包的 `dot` / `dotText`；侧栏会话行那颗点在 switch 插件里，
  读同一份回包的 `sessions[]`（`{sessionId, id, name, 状态, dot}`），按 `data-row-key="session:<会话 id>"`
  给行加 `data-dsh-state-dot`，点用 `::before` 画——不新增路由。
- 20 秒就地刷新只换 DOM、不重跑页面脚本，所以筛选状态与监听由 `__dshBoard.applyFilter()` 补一遍
  （`applyFold()` 收尾会调它）。

## 标题行的排队条（P139）

派单队列（P138）在 switch 插件上开了只读的 `op=queue`，回
`{ok, running, queued, limit, timeout, tickets:[{ticketId, position, kind, title, waitedMs}]}`。
看板把这份状态落到标题行：「生成复盘」按钮左侧一行 `在跑 3 / 排队 2（上限 6）`，
点开浮出一张小面板，一项一行 `第 1 位 · <标题或「未命名」> · 已等 2 分 10 秒`。

- **怎么取数**：页面同源直连 `POST /api/p9-switch`，正文是面板同一套 rpc 信封
  `{type:'client-request', rpcId, payload:{op:'queue', sessionId}}`，数字取回包的 `result`。
  这条路由只注册了 POST（`op=queue` 挂在 POST 的 handle 里），`GET ?op=queue` 拿不到；
  页面与宿主同源、带同一份登录 cookie，所以不用在看板服务端再中转一层。
- **会话 id**：先读页面地址的 `?sessionId=`（面板 iframe 的地址本来就带着），读不到再用页面里
  `data-queue-session` 那份（服务端按本次请求写进去的）。
- **刷新**：进场拉一次，之后 10 秒一次（与 20 秒整体刷新错开）；`document.hidden` 时停表，
  回到前台立刻补一次。20 秒就地刷新换掉节点后，`__dshBoard.applyQueue()` 用上一份快照立刻重画
  （`applyFold()` 收尾会调它，与 `applyFilter()` 同一个位置，各自兜错）。
- **写什么**：`queued` 为 0 时这一行只写前两段（上限跟着排队数走）；没有排队项时面板写
  「没有排队的活」；等待时长按「秒 → 分 秒 → 时 分」写。
- **读不到**：404 / 超时 / 抛错 / 回包形状不对，都只把这一行写成「排队信息读不到」（面板里带原因），
  不弹错、不动看板其余部分，下一轮自己恢复。

## 指挥开没开：只看账本

`switchGate(ledgerRead, sessionId)` 与 switch 插件同一口径：

- 本会话 == 账本 `总控.sessionId` → 开；
- 账本没有总控，或总控是别的会话 → 没开，原因写明两边的 id；
- 请求只给 cwd、没有会话上下文 → 没有「本会话」可判，这一关放行（看板照常显示这一本账）。

`指挥开关.json` 只留员工窗「汇报」那层界面语义，看板**不再读它**判开没开。
`judgeState` 的 `未开启指挥` 页也按账本解释，不再提开关文件里的布尔位。

## 「已收工」这一态（P153）与开工信号（P32）

账本里 `状态` 还是 `已发` / `进行中`，但员工窗其实已经收工了——这是第三种画法，不是第三种账本状态，账本一个字节都不动。

判定口径（`buildModel` 里逐条环节判，`idleSinceOf`）：

1. `状态` 属于 `已发` / `进行中`；
2. 这条环节登记了 `员工窗口`，且该会话在收工事件里有记录；
3. 该会话最后一次收工时刻**晚于**这条环节的 `最近动作`（按时间值比，不看字符串；混着 `...Z` 与 `...+08:00` 两种写法也对）。
4. 该会话最后一次开工不晚于最后一次收工（开工更晚 = 已再次进入 running，按在跑算）。

四条全中才算「已收工」；返工一次、`最近动作` 变晚、或员工窗再次进入 running 后，同一扇窗自动回到在跑。拿不到收工事件就维持原样，不编时间；拿不到开工事件按没有开工处理。

收工事件从哪来：派活插件在员工窗 turn/end 收工那条路上往 `<DSH_HOME>\logs\收工事件.jsonl` 追加一行
`{ at, sessionId, stage, project }`（口径见 `lib\dispatch\README.md`）。开工事件由派活插件在员工窗进入 running 时
往同目录 `开工事件.jsonl` 追加同形一行。看板两份都只读：

- `recentIdleMap(file)` / `recentRunningMap(file)` 只解析尾部 256KB 且 `at` 落在最近 24 小时内的行，坏行跳过，同窗多条取时间最新；
- 读取按「路径 + mtime + size」缓存，文件没变就不重读、不重解析；
- 开工文件缺省与收工事件同目录（`config.runningEventFile` 可显式覆盖）；文件不存在 / 读不到 → 空表，按没有开工处理；
- 会话最后一次开工晚于最后一次收工时，该会话从收工表里去掉（`effectiveIdleMap`），员工栏、环节行、侧栏计数与回看同一份数据按在跑显示。
- 同一口径已用于共享状态与商讨现状卡（P36）：`现状生成.py` 只读同样两份日志进 `state.idleEvents` / `state.runningEvents`，商讨现状卡按同一份有效收工表判「已收工待验收」；`config.idleEventFile` / `config.runningEventFile` 与商讨 `options` 同名覆盖可经 `--idle-event-file` / `--running-event-file` 透传。

页面上怎么表现（只改显示，状态与账本不动）：

- 环节行与 `sessions[]` 各带 `idleSince`（收工时刻，空串=没收工）与 `待验收`（布尔）；
- 摘要点文案：有环节已收工待验收时写「有环节待验收」，不再写「有环节在跑」（`summaryOf` 的 `dotText`，侧栏与按钮的悬停都读它）；
- 消息面那一行（总览「正在运行的员工」与页首简略版）：不画转圈，文案换成「待验收 · 已收工 N 分钟」，N 从收工时刻算。

## 账本怎么找

1. 读登记表 `指挥项目.json`（默认 `DSH_HOME\storages\指挥项目.json`，`DSH_HOME` 缺省 `~/.dsh-new`；`DSH_PROJECT_REGISTRY` 或 apply 的 `config.registryFile` 可覆盖）；
2. 按会话 cwd 最长前缀匹配 `项目[].根`（路径归一、大小写/斜杠差异、点路径与最大前缀匹配由 `lib\common\project-context.js` 与其它工具共用），取对应 `账本`；
3. 匹配不到显示「项目未登记」；拿不到 cwd 显示「未绑定会话」——不回落「默认」或第一条项目；
4. 匹配到但账本读不到，显示「账本不存在」。

代码与配置里没有工程根路径字面量；换工程只改 `指挥项目.json`。

## 路由参数与写入口

| 参数 | 作用 |
|---|---|
| `sessionId` | 宿主会话 id，用来查该会话的 cwd；读路只要求 cwd 命中已登记工程，写路另验是不是账本总控 |
| `cwd` | 直接指定 cwd（sessionId 查不到/未传时也可作为当前目录上下文；读路命中登记工程即可，写路不接受 `ledger` 的代偿） |
| `ledger` | 诊断用；只认登记表里出现过的账本路径 |
| `format=json` | 返回摘要 JSON（按钮悬停提示、命令行断言用）；缺省返回 HTML |
| `view=all` | 全部项目总览（登记表顺序，默认折叠） |
| 页面 URL `?boardLedger=` | 客户端诊断口：透传给路由的 `ledger`，按钮提示与面板都读这本账；缺省不生效 |
| `POST op=requirement-set&id=R#&to=停用\|生效` | 经 `记账.py set-requirement` 改一条要求的状态；P227 起只允许本项目 `总控.sessionId === 请求 sessionId`，只读窗口直调 403 |
| `POST ?view=panorama&op=requirement-save`（P183） | 正式全景页保存长期要求：JSON 体 `{id?,要求?,强度?,状态?,补充说明?,关联目标?}`；只允许本项目 `总控.sessionId === 本会话`，经 `记账.py save-requirement` 落盘，成功回 `{ok:true,id,...回读后的完整 bundle}`；校验失败回 `200 {ok:false,error}`，拒绝 `ledger` 诊断参数 |

`GET` 只读；其他方法返回 `405`（`Allow: GET, POST`），写路径只有上面的 `POST op=requirement-set`、
P183 `requirement-save` 与 P186 `requirement-restore`。P227 起 GET 的 `view=panorama`（HTML/JSON）、
默认看板详细页/摘要都走独立 `judgeReadState`：请求的 cwd（由显式参数或 `sessionCwd` 补出）命中
已登记且账本可读的工程即可只读，不再要求员工窗/总控身份；cwd 缺失、未登记或坏账本仍拒绝并给原因，
不返回任何账本内容。`op=review` 与 POST 写路径继续走旧 `judgeState` / `switchGate`，不因读门放宽。
三种写 op 都不接受 `ledger` 诊断参数，且都必须通过本项目总控会话重验（只认 `总控.sessionId`，
员工/普通/商讨/无会话/跨项目一律拒绝且零写盘）；旧口 `id` 必须是 `R#`、`to` 只能是 `停用` 或 `生效`；
新口只调账本目录 `记账.py save-requirement|restore-requirement`，成功/拒绝都以 JSON 回包，拒绝时 `error`
写可读原因。字段、校验、状态机与关联语义见 [PANORAMA.md](PANORAMA.md) 第 3 节。

会话 cwd 的查法（`sessionCwd`，P175）：优先 `sessions.get(sessionId)?.header.cwd`（活会话直接取）；
没命中时只对这一个会话做 `sessionQuery.observeSession(sessionId, { projectionMode: 'none' })`，
取 `.header.cwd` 并在 `finally` 里 `Symbol.dispose()` 释放租约；不再调 `sessionQuery.listSessions()`
全量列会话。显式 `cwd` 与 `ledger` 诊断参数先在 `resolve()` 里短路，优先级不变；会话服务缺失、
抛错、会话不存在或没有 cwd 都回空串，由上层按「未绑定会话」降级。

## 刷新：就地换内容，不换地址

面板每次展开重新取数；展开状态下每 20 秒一轮：

1. 取摘要（JSON）更新按钮提示与副标题；
2. 取同一地址的新 HTML（只换缓存戳），用 `swapBoardContent` 把 body 子节点搬进现有 iframe，
   再调 `window.__dshBoard.applyFold()` 落折叠状态、按高度稳定钳制滚动；
3. 总览页（`view=all`）也内联折叠脚本、同样带 `__dshBoard` 钩子，每个工程块带
   `data-board-fold="总览:<工程名>"` 与独立的 `data-board-project-key="p<16位哈希>"`，所以总览刷新
   也走就地换内容，展开状态按项目保持（P227）；
4. 真旧页面没有钩子时，`swapBoardBody` 只换正文体，仍然不换地址；
5. 取数带 `BOARD_TIMEOUT_MS = 10000` 超时，超时按失败处理：面板上方出现一句橙条提示
   「刷新没成功：…；20 秒后再试」；
6. 刷新锁 `patching` 在 `refreshOnce` 的 `finally` 里复位，超时或抛错都不会永久停刷，
   下一轮 20 秒照常再取。

## 回看：回来先看到现在到哪（P165）

单项目详细页在顶部提示（`readWarning`）之后、筛选条（`[data-board-filter]`）之前，最上面多一块
`<section class="recap" data-board-recap="">`。只在详细页（`boardHtml`）；标题行简略版 HUD 与
`view=all` 全部项目总览不动。样式沿用页面现有字体、配色与边框变量，用 `grid auto-fit` 窄屏自动换行，
不引外部资源。块里四部分，各带小标题：

| 部分 | 数据 | 写什么 |
|---|---|---|
| 现在（`data-recap-now`） | `recap.mainline`（就是 `model.current`） | 当前主线 id / 名称 / 状态；本轮最新检查点；或「还没有检查点…」；或「读不到检查点：<原因>」 |
| 该留意（`data-recap-watch`） | `recap.watch` | 只摆 30 分钟阈值上的三种事实；没有写「暂时没有要留意的」 |
| 最近动态（`data-recap-recent`） | `recap.recent` | 关键事件倒序最多 8 条；没有写「暂无关键动态」 |
| 自上次查看以来（`data-recap-since`） | 页面脚本 `recapScript()` | 按 `localStorage` 里的上次查看时间过滤 `recap.feed`，最多列 20 条，超出写「另有 N 条」 |

「该留意」只摆事实：不写「可能已阻塞」「需要你处理」「等你处理」「可验收」这类替总控下判断或把
总控的工作推给用户的话，也不显示工具调用信息。没有「需要你处理」栏。

### 读哪个文件、四种读态（`readCheckpoints`）

每次请求现读 `<账本目录>\进度检查点.jsonl`（与 `账本.json` 同目录；P164 的 `记账.py checkpoint`
只往它追加，每行一条 JSON，固定 9 键 `at,id,round,window,phase,summary,next,blocker,evidence`）。
看板只读、不写、不建这份文件；老账本没有它照常出页。读态 `{ok, reason, rows, badLines}`：

| 情形 | `ok` | `reason` | `rows` / `badLines` | 页面「现在」 |
|---|---|---|---|---|
| 文件不存在或 0 行（可读空表） | `true` | `''` | `[]` / 0 | 本轮无匹配检查点 → 「还没有检查点（派单于 X 前）」 |
| 读到了，但只有旧 round / 旧 window / 别的环节的行 | `true` | `''` | 合法行原样保留 | 仍按「本轮没有检查点」写「还没有检查点」，不拿旧摘要充数 |
| 有坏行（不是 JSON / 不是对象 / 是数组），但至少一行合法 | `true` | `''` | 合法行按文件顺序保留，`badLines` 如实计数 | 用合法行里匹配到的；`format=json` 的 `recap.checkpointsRead.badLines` 与 `recap.badLines` 都能看到计数 |
| 读失败（路径是目录、没权限等）或一行合法都没有而坏行 > 0 | `false` | 非空原因（全坏写明「没有一行能解析（N 行坏行）」） | `[]` / 坏行数 | 写「读不到检查点：<reason>」，**不写**「还没有检查点」 |

`reads` 旧四键（账本 / 挂账 / 决策 / 要求）不增不改；检查点读态只走 `recap.checkpointsRead`。
最近动态读失败时，环节流水里的状态迁移照常显示，只是没有检查点类条目。

### 某环节本轮最新检查点的唯一口径（`checkpointMatches` / `latestCheckpointFor`）

在合法 `rows` 里取同时满足三条的行，**按文件顺序最后一条**：

1. `row.id === stage.id`；
2. `Number(row.round) === Number(stage.退回次数 ?? 0)`——`round` 是写下时该环节退回次数的快照；
3. `row.window === nonEmpty(stage.员工窗口)`——`window` 是调用方员工窗口，空串不等于缺省。

旧 round、旧 window、别的环节一律不认。「现在」只对 `model.current`（现有口径：未通过且未作废里
`最近动作` 最晚）用这条口径取，命中后返回归一化的 **9 键对象**（`at` 保留原串、`round` 数字、
`evidence` 字符串数组），否则 `checkpoint: null`。`at` 用 `Date.parse` 与 `generatedAt` 算相对时间
（分钟粒度：N 分钟前 / N 小时前 / N 天前；不足一分钟写「不到 1 分钟前」）；解析不了就显示
`shortTime(at)` 原文，不编造时间。「还没有检查点（派单于 X 前）」的 X 取 `开窗时间`，没有就取
`最近动作`；两样都认不出时不写括号，但保留「还没有检查点」。

当前主线为空（全部已通过 / 作废，或账本里没有环节）→ 「现在没有在跑的环节」，不编造主线。

### 该留意：30 分钟阈值上的三种事实（`buildRecap` → `watch`）

只遍历 `状态` 是 `已发` 或 `进行中` 的环节；`生成时间 generatedAt` 与事件时刻按毫秒比，
阈值 `30 分钟`（`RECAP_WATCH_MS`）。每个环节至多一条，按①→②→③的优先级：

1. **已收工**（`idleSinceOf(stage, idleMap)` 有值：员工窗最后一次收工晚于最近动作，且不早于最后一次开工）→
   `Pxxx 名称：员工已收工 N 分钟，等总控处理`，`kind: 'idle'`。检查点读不到时这条仍照摆。
2. **未收工、有本轮最新检查点**，且 `generatedAt - Date.parse(at) ≥ 30 分钟` →
   `Pxxx 名称：距上次检查点 N 分钟`，`kind: 'checkpoint-age'`。不到 30 分钟不报；`at` 认不出也不报。
3. **未收工、没有本轮检查点**，`开窗时间` 可解析且距今 ≥ 30 分钟 →
   `Pxxx 名称：派单 N 分钟，还没有检查点`，`kind: 'no-checkpoint'`。不到阈值或没有开窗时间不报。
   检查点读失败时跳过②③（不知道有没有，就不能说「还没有」）。

每条是 `{kind, id, name, minutes, text}`；没有任何条目时页面写「暂时没有要留意的」，JSON 为空数组。

### 关键事件口径（`recap.recent` 与 `recap.feed`）

只收两类，别的流水一律不进：

- `环节事件.jsonl` 里 `kind === 'stage'` 且 `from`、`to` 都非空且 `from !== to` 的状态变化 →
  `text: "Pxxx 名称：<from 人话> → <to 人话>"`（`stateText` 翻人话）；`attach` 的同状态或空 from/to、
  `touch`、`set-window`、`decision`、`debt`、`requirement` 都不收。
- 每一条合法检查点行（不只是本轮匹配的；旧轮次也是真实写过的关键动作）→
  `text: "Pxxx 名称：进展：<summary>；下一步：<next>；卡点：<blocker>"`（非空的 `next` / `blocker` 才缀）。
  单条文字超过约 120 字截断加 `…`。

每条 `{at, kind, id, text}`，`kind` 为 `'stage'` 或 `'checkpoint'`；`at` 保留原串，按 `Date.parse`
倒序（认不出时间的排最后），同一时刻（含同秒）按来源出现次序稳定排列（先环节流水原顺序，后检查点文件顺序）。
`recent` 取前 8 条；`feed` 取同一份排序的前 **50** 条（`RECAP_FEED_LIMIT`），嵌在页面
`data-board-recap-feed` 属性里给浏览器过滤，范围是「最近 50 条关键事件」。`recap.badLines` 是坏行数。

### `format=json` 顶层 `recap`

`summaryOf` 的 JSON 保留全部旧顶层键（`ok/project/.../current/ledgerFile/how/generatedAt` 等），
只新增顶层 `recap`：

```json
{
  "checkpointsRead": { "ok": true, "reason": "", "badLines": 0 },
  "badLines": 0,
  "mainline": {
    "id": "P2", "name": "…", "state": "进行中", "window": "session-…",
    "checkpoint": { "at": "…", "id": "P2", "round": 0, "window": "session-…", "phase": "…", "summary": "…", "next": "…", "blocker": "…", "evidence": ["…"] },
    "sinceDispatchAt": "…", "openedAt": "…", "lastAction": "…"
  },
  "watch": [ { "kind": "idle|checkpoint-age|no-checkpoint", "id": "P31", "name": "…", "minutes": 42, "text": "…" } ],
  "recent": [ { "at": "…", "kind": "stage|checkpoint", "id": "P2", "text": "…" } ],
  "feed": [ { "at": "…", "kind": "stage|checkpoint", "id": "P2", "text": "…" } ]
}
```

`mainline` 在没有当前主线时为 `null`；`mainline.checkpoint` 没有匹配时为 `null`；
`sinceDispatchAt` = `开窗时间` 优先、空则 `最近动作`。`data-recap-feed-count` 写嵌入的 feed 条数。

### 自上次查看以来：`localStorage` 键与同页刷新基线（`recapScript`）

- **键**：`dsh-board:recap-seen:<账本绝对路径>`（`data-recap-key` 带账本绝对路径，按账本 / 工程分开；
  不同账本不串基线）。值是上一次新开页面时的毫秒时刻（数字字符串）。
- **第一次跑脚本（= 一次新开页）只算一次基线**：读已存时间 `t0`；有 → 只列 `at > t0`（严格大于）的
  feed 条目；没有 → 标题写「第一次看，以下为最近 24 小时」，只列 `at` 不早于打开时刻减 24 小时的关键事件。
  随后把已存时间推进到本次打开时刻 `openedAt = Date.now()`。`localStorage` 读、写抛错或整个拿不到 →
  标题写「记不住上次查看时间，以下是最近 24 小时」，按打开时刻减 24 小时列，不抛异常、不写基线。
- **同页 20 秒就地刷新**：`client.js` 的 `swapBoardContent` 只换 DOM 节点、不重跑内联脚本；`foldScript`
  的 `applyFold()` 收尾在 `applyFilter()` / `applyQueue()` 之后补调 `window.__dshBoard.applyRecap()`。
  脚本闭包里的 `openedAt` 与基线（`t0` 或打开时刻减 24 小时）只在脚本第一次执行时算，刷新时沿用原基线
  按新 DOM 的 `data-recap-feed` 重画：原清单还在、新到达的关键事件（晚于原基线）也会出现，基线不会被
  刷新时刻覆盖或清空。只有关掉后新开页面才用已保存的查看时间当新 `t0`。`client.js` 不需要改动。
- 列表倒序最多 20 条；命中更多时追加一条「另有 N 条」（N = 命中数 − 20）。条目文字为
  「MM-DD HH:mm <关键事件 text>」。
- 脚本用 `document.createElement` + `textContent` 搭列表，事件文字当纯文本处理，不拼 innerHTML。

### 回看读哪些已有文件

只读、不写：`指挥项目.json`（找账本，既有）、`账本.json`、`挂账.json`、`决策.json`、`要求.json`、
`环节事件.jsonl`、`进度检查点.jsonl`（新增读）、以及 P153 的 `<DSH_HOME>\logs\收工事件.jsonl`
（或缺省 `config.idleEventFile`）与 P32 的 `<DSH_HOME>\logs\开工事件.jsonl`（与收工事件同目录，`config.runningEventFile` 可覆盖）。不新建页面、路由、状态机或文件；`账本\交接包生成.py` 的块一
用同一套检查点读态与匹配口径，在「在跑 / 待验收 /（有条件放行）」与「未清待处理」状态行之后给活跃环节
补检查点行（读不到只写一行原因，不挡出包）。

## 指挥全景正式页（P176 只读基线 → P183 长期要求正式写入）

P227 起该接口对所有命中已登记工程的只读窗口开放（总控、员工、普通、商讨、旧员工窗一致），
为所有登记项目构建只读 bundle，默认落在请求命中的工程；每个项目带唯一 `projectKey`，当前项目带 `current:true`，
首屏按当前项目打开且忽略 `localStorage` 里的上次项目，页面内按 `projectKey` 切换；`canSaveRequirements` 仍只对各自总控为真。
`format=json` 返回最终前端脚本消费的
`{schemaVersion, readOnly:true, writable:true, defaultProject, defaultProjectKey, viewerSessionId, generatedAt, projects}`，
无 `format` 返回插件内自带的最终前端资产。P183 恢复长期要求的真实新增/编辑/停用/启用/补充说明/关联目标：
前端只经同源 `POST /api/p2-board?view=panorama&op=requirement-save` 提交，服务端仅允许本项目总控会话并只调
账本目录 `记账.py save-requirement`；成功才用同一次请求回读的真实 bundle 重画，失败保留原值与表单并就地显示原因；
不写业务 localStorage、不直接改 JSON、不恢复演示覆盖与「还原演示要求」。要求与目标的关联唯一正式字段是
`要求.json` 每条记录的 `关联目标`（目标稳定内部 id），`目标树.json` 的旧 `requirementIds` 忽略且不回写。
入口契约、字段校验、权限、失败回滚、目标树契约与 bundle 字段见 [PANORAMA.md](PANORAMA.md)。

## Git 只读呈现（P184 G-3）

默认流程详细页经 `lib/git/summary.js` 的 `readGitSummary` 消费设置与账本同目录 `Git记录.json`；只在
`gitEnabled=true`、记录有效、仓库存在且 Git 可读时显示只读内容。有效时页首多一条 `data-git-summary`
摘要（仓库名、分支、HEAD 短哈希、工作区脏净/未知、最近 3 个验收提交的环节号与短哈希、有基线未验收环节），
环节明细表只在已有验收提交的环节状态徽标下加 `data-git-badge` 短哈希。它们是纯文本 `div/span`，不加
按钮、表单、链接、脚本或路由；`format=json` 仅在可用时多一个 `git` 键。关闭、无记录、坏记录、坏设置、
仓库缺失、Git 不可用或探测抛错时整段不输出，页面按旧内容渲染，旧 JSON 不多键；`view=panorama` 与
`view=all` 不读取该摘要、不改变 P183 要求写入与既有全景字段。

## P186：要求三态与生命周期写入（正式全景页）

- `POST /api/p2-board?view=panorama&op=requirement-save` 透传字段扩展为 `要求 / 强度 / 状态 / 补充说明 / 适用类型 / 关联目标 / 关联环节`；`适用类型` 必填（`全局` / `目标` / `任务`），目标型只收稳定内部 id 数组，任务型只收账本 P 号数组。校验、去重、拒绝与原子落盘全在候选 `记账.py save-requirement`，看板不直接改 JSON。
- 新增 `POST /api/p2-board?view=panorama&op=requirement-restore`：只允许本项目 `总控.sessionId === 请求 sessionId`（与 requirement-save 同一授权关），请求体 `{id, 用户原话, 出处, 原因?}`；只调候选 `记账.py restore-requirement`，用于因关联对象结束自动停用的要求，普通停用仍走 `requirement-set`/`requirement-save`。
- 两个写口成功后都在同一次请求内重新 `buildModel` 并返回完整全景 bundle（`ok:true,id,output,projects,...`）；脚本拒绝回 `200 {ok:false,error}`，页面保留原输入、不 adopt 假数据、不写业务 localStorage。`requirement-set` 由 `记账.py set-requirement` 兜底拒绝自动停用项的普通启用。
- `runSaveRequirement` / `runRestoreRequirement` 可经 config `pythonExe/python/ledgerScript` 指向影子候选；员工窗只读，新增/编辑/状态/恢复按钮全部禁用。

## P187：嵌入 DSH 整页入口（指挥全景）

- **入口**（P317 更新）：不再在 `conversation.session.header.actions` 单独注册 order 4；`BoardPanoramaEntry` 改由 `BoardHud` 简略条尾部（「收起」左侧）直接渲染，只在看板展开时出现、收起后不在 DOM。
  文案「指挥全景」，原生 button + `title`/`aria-label`；`dsh-board`（order 2）与 `dsh-board-hud`（order 3）两条注册、顺序、行为不变。
- **身份**：只认会话标题行槽位原始 `props.sessionId`（`trim()`），不从地址栏/账本总控/本地存储/演示数据取身份（不借 `resolveSessionId` 的地址兜底）；空槽位仍显示只读入口，
  打开只读整页但不带伪造 `sessionId`。
- **承载面**：沿用插件 `ReactDOM.createPortal` 方式挂到 `document.body`（不注册 root 作用域 `shell.overlay`，因为会话身份
  只来自会话标题行槽位）；`position: fixed; inset: 0; width: 100vw; height: 100vh; z-index: 2147483500`；同源 iframe
  100% 宽高、`title="指挥全景"`、`src="/api/p2-board?view=panorama&sessionId=<真实会话号>"`；只叠一个可见可聚焦的「← 返回 DSH」
  按钮（`aria-label="返回 DSH"`）。打开后焦点进返回控件；返回控件/Enter/空格/Esc 可关闭（iframe 内 Esc 也生效；页内
  弹窗或项目菜单打开时 Esc 先交给页面）；关闭或卸载销毁 iframe/监听，焦点回入口，不新增定时器或轮询；同一会话重复点
  只保留一个承载面，切会话/卸载销毁旧承载面，下一次用新会话号新建。
- **权限**：服务端权限不分叉：整页 `canSaveRequirements` 仍只对本项目 `总控.sessionId === 请求 sessionId` 为 true；
  员工会话只读、普通/无会话安全拒绝；直调 `requirement-save|requirement-restore` 非总控/跨项目 403 零写盘。
  P189 起：当请求会话是**当前打开项目账本的总控**时，登记表里其它项目按各自真实账本**只读**展示
  （`canSaveRequirements` 逐项目仍只看该会话是否等于那个项目的 `总控.sessionId`）；员工/普通/无权会话
  不享受这条只读浏览，仍只见自己项目或安全拒绝。详见 [PANORAMA.md](PANORAMA.md) 的 P189 一节。
- **跳会话**：嵌入态点员工环节详情「打开员工会话」→ 同源 `postMessage({type:'dsh-board:open-session', sessionId:<该环节真实负责窗口号>})`
  → 父窗既有 `onOpenMessage`/`jumpToSession`（`uiWorkspace.openSession`，退路 `sessions.open`）→ 回 `dsh-board:open-session-result`
  并收起整页。独立打开全景页只 toast 明确说明，不假装跳转、不产生第二套身份。
- **文档/测试**：全景页自身契约、资产边界、已知限制（真机重启装载待验）与哈希见 [PANORAMA.md](PANORAMA.md)；测试
  `lib\board\tests\P187_嵌入整页.test.mjs`，真实无头 Chrome 自检
  `员工资料\P187_嵌入 DSH 与全量回归\成品\自检_嵌入与回归.py --入口|--权限|--全景回归|--性能无障碍|--边界自证`。

## P189：全景交互修正与跨项目只读

- **HUD 入口清理**：`BoardHud` 不再渲染 `data-dsh-board-hud-expand` 与「展开详细」文案，条尾只保留
  `data-dsh-board-hud-collapse`「收起」；「看板」按钮（order 2）仍只开合简略条，简略条两块内容不变。
  旧 `requestPanelOpen` / `BoardOverlay` 实现保留但不由 HUD 调用；旧「展开详细」入口已从 HUD 移除。
- **左侧导航去重**：`panorama/assets/template.html` 删除顶栏 logo 右侧 `#railToggle`（`aria-label="收起左侧导航"`），
  `script.js` 的 `applyRail` 只更新侧栏底部保留的 `#railBtn`（文案「收起导航/展开导航」，同步 `aria-expanded`
  与 `rail-collapsed`，偏好仍存 `dsh-deck:prefs:v1`）；`style.css` 清理只服务旧按钮的 `.icon-btn` 规则。
- **返回控件**：`PanoramaOverlay` 的「← 返回 DSH」从 `top:10px; right:12px` 改为 `top:10px; left:50%;
  transform:translateX(-50%)` 顶部居中，避开 DSH 桌面窗口右上角最小化/最大化/关闭按钮区；仍可见可点、
  键盘可激活、Esc（父文档或 iframe 内）可关、关闭后焦点回「指挥全景」入口、同一会话只一个承载面。
  无头 Chrome 实测：1440×900 按钮矩形 (672.77,10)→(767.23,40)，1920×1080 为 (912.77,10)→(1007.23,40)。
- **嵌入态顶栏安全区**：全景 `script.js` 在 `window.parent !== window` 时给 `<html>` 加
  `data-embedded="true"` 与 `is-embedded`；`style.css` 只对 `html[data-embedded="true"] .topbar` 增加
  `padding-right:184px`（右侧窗口按钮安全区按 150px×顶部 48px 计，预留 184px≥150px）。P189 实测当时账本快照/
  正式账本徽章/头像完整可见，最右头像右缘距视口右边 184px（1440 时 x=1256≤安全区左缘 1290；1920 时 x=1736≤1770；
  P196 已按用户要求删除正式账本徽章，仅保留账本快照与头像，安全区不变），
  html/body/.app/topbar 无横向溢出；独立打开无嵌入标记，默认内边距仍为 22px，不受影响。
- **跨项目只读**：`buildPanoramaSnapshot` 仅在 `currentWritable`（请求会话 === 当前项目账本 `总控.sessionId`）
  时对登记表里其它项目直接按各自真实账本构建只读 bundle；`canSaveRequirements` 仍逐项目等于
  「请求会话 === 该项目账本总控」。同一会话同为多个项目总控时这些项目都可写；非总控（员工/普通/无权会话）
  沿用 `judgeState`/`switchGate` 占位。坏账本/缺根或账本安全占位；空项目/无目标树项目如实只读展示。
- **只读写控件**：`script.js` 仅对真正可写的本项目总控（且非终态）输出 `data-req-edit`；只读浏览与终态
  改输出 `data-req-view` 打开只读查看弹窗（保存按钮禁用、输入禁用，文案「查看 · 只读/已终态」），
  `reqAddBtn`、启停按钮、恢复入口在只读项目全部不可用。保存仍由服务端 `authorizePanoramaSave` 验证，
  当前项目总控直调保存其它项目仍 403 且零写盘。
- **验证**：新增 `lib\board\tests\P189_全景交互修正.test.mjs`；更新 `P176`（railToggle 断言与总控跨项目只读）、
  `P183`（总控保存回读中他控项目改只读）、`常驻信息板`（HUD 无展开详细、旧接口仅内部直调）、
  `看板总览与状态点`（标题/注释口径）的最小期望。真实无头 Chrome 自检
  `员工资料\P189_全景交互修正与跨项目只读\成品\自检_全景修正.py --入口清理|--返回顶栏|--跨项目|--边界自证`。
- **真机待验**：不重启宿主、不打包发布；新 `client.js`/全景资产在真实 DSH 桌面窗口的重启装载、原生窗口按钮
  与顶部居中返回控件的实机复验由总控重启后完成，自动化证据来自无头 Chrome + 临时真实账本夹具。

## P199：指挥全景验收凭据与只读文档

- **账本三项字段**：环节的 `发单`（沿用）、`回执`（沿用，当前真实账本全空）、`验收判定`（P199 新增）都以本项目工程根为基准。`发单`/`回执`/文件形式的 `验收判定` 必须是工程根内已存在常规文件的相对路径；`验收判定` 另接受精确引用 `决策:D<数字>`，D 号必须在同目录 `决策.json` 存在。空值写 `null`；旧账本没有 `验收判定` 照常读取。
- **唯一受控登记入口**：候选 `成品\发布\源\dsh-command-deck\安装\账本\记账.py set-evidence --by <本项目总控> --id P# [--发单 …] [--回执 …] [--验收判定 …]`（可加 `--json` / `--no-backup`）。`--by` 必须显式等于本项目 `总控.sessionId`；至少给一项，省略保持，空串/纯空白清空；绝对路径、`..`、盘符、UNC、分隔符变体、目录、缺失文件、越界符号链接/junction、不存在的决策号均写前拒绝且零改动。只在全部校验通过后原子提交账本、写前/写后留底、写后回读；同值重放不写盘；失败原字节不变。真实 `账本\记账.py` 与真实账本本轮未改、未回填。
- **全景只带引用**：`panorama/bundle.js` 给每个 `tasks[id]` 增加 `evidence.{发单,回执,验收判定}`，每项只有 `registered/status/kind/ref/name/decisionId/openable/text` 等引用或状态，`buildProjectBundle` 只做路径与 `stat/realpath` 元数据检查，不读取凭据文件正文、不把全文放进 JSON/首屏。状态覆盖 `ready / decision / unregistered / unwritten / missing / forbidden / invalid / decision-missing`；缺失、坏值、越界只降级该项，旧账本、其它任务与目标/要求/待处理/决策/回看不变。
- **只读读取接口**：`GET /api/p2-board?view=panorama&op=evidence-document&sessionId=…&project=<登记项目根或唯一登记名>&id=P#&field=发单|回执|验收判定`，只认白名单参数，每次现读该项目账本重新核对环节登记值，拒绝额外 `path/file/ref/value/ledger` 参数。路径按与写侧相同规则解析并 `realpath` 确认真实在项目根内，响应不含文件正文于任何失败分支；`验收判定=决策:D#` 现查决策表返回精简记录。会话须为该项目的总控/登记员工；P189 既有「任一登记项目总控跨项目只读浏览」保留，但跨项目不能写、员工窗跨项目与普通/无会话拒绝。纯 GET 只读，不写任何文件；POST 仍 405。文件按需最多读 256 KiB 原始字节并返回 `truncated/fileSize/bytesRead/maxBytes`，不返回上限之后内容。
- **前端**：`panorama/assets/script.js` 的员工环节详情固定显示「验收凭据」三行 **发单 / 员工回执 / 验收判定**，可打开文件显示文件名按钮，`决策:D#` 显示决策号按钮并直接切到既有决策详情；`未登记`、`未单独成文（未登记）`、`文件不存在（<文件名>）`、路径越界/坏值都只显示明确文字、不生成 `<button>/<a>` 死链、不顶替。点击文件才发同源只读 GET，在新增的右侧只读抽屉 `#evidenceDialog`（`template.html` / `style.css`）展示：Markdown 先转义再安全识别标题/列表/引用/代码块/粗体/行内代码，纯文本保留多行缩进；大文件显示截断提示。`client.js` 未改，P196 `WebkitAppRegion:'no-drag'` 与删除顶栏「正式账本」徽章继续保留。
- **配合、回填与验证**：总控派单后可用 `set-evidence` 同步 `发单`，员工交付并核实真实回执后登记 `回执`，验收后登记验收判定文件或 `决策:D#`；未成文不补写、不猜。真实历史回填方案、完整字段/命令/安全口径与缺项文案见 [PANORAMA.md](PANORAMA.md) 的 P199 一节：总控验收并同步候选脚本后先在影子工程逐条核对实际文件，再正式逐条登记；无真实回执/未单独成文的历史环节保留空态。新增测试 `tests/P199_受控登记.test.mjs`、`tests/P199_全景凭据.test.mjs`；全量 `lib\board\tests\*.test.mjs`、语法检查与临时副本破坏性自证由本单证据和回执记录。真机需总控重启宿主后复验，本单不重启、不杀进程、不装包、不发布、不联网。

## P210：要求短规则与受众数据层

- **两个一等字段**：`要求.json` 每条要求新增 `短规则`（去首尾空白后非空，按 Unicode 码点计 ≤40 字，中文、标点、代理对都算 1 字，并尽量短；每轮注入的唯一文本；P210 起为一等字段，上限由 P218/R32 起统一为 40，P217/R31 的 20 上限已被取代）与 `受众`（非空数组，元素只能是 `总控` / `员工` / `商讨窗`，可多选、至少一个、去重保序）。原文 `要求` 全文、代价、范围等原文保留只读，不改写；旧无这两个字段的记录照常读取，不自动补写。
- **写入口（候选 `记账.py`）**：`add-requirement` / `save-requirement` 新增必填 `--短规则` 与 `--受众`（可重复给值或给 JSON 字符串数组）；`set-requirement` / `classify-requirement` 可显式设置/更新这两个字段，同一校验，不按关键词推断、不批量改，原文仍不可改；`classify-requirement` 同值重放幂等（不写盘、不留底、不记流水）。非法输入退出非 0、`要求.json` 字节不变、不留底、不记流水；成功回执带 `短规则 N/40 字：…　受众=…` 预览。帮助与相关报错写清 全局/目标/任务 定义、短规则与受众口径、长期有效不等于全局、拿不准问用户或先不写；旧「空数组=全局」口径已清除（全局型要求关联为空是校验，不由空数组反推类型）。
- **列表**：`list-requirements [--json] [--受众 总控|员工|商讨窗]` 人读输出每条带 `短规则 N/40 字`、`受众` 与原文；给 `迁移缺口：缺短规则/受众 N 条（缺短规则 A 条，缺受众 B 条）` 与 `生效 N 条，短规则共 M 字`。带 `--受众` 时只列受众含该值的条（缺受众旧条不命中），条目与生效总字数按筛选结果统计并注明全体口径；迁移缺口始终按全体统计。`--json` 仍原样输出数组（可同时按受众过滤）。
- **看板模型与全景数据（只加数据）**：`lib/board/index.js` 的 `buildModel` 要求条目带 `短规则`、`受众`、`短规则字数`（缺字段/坏形状安全回空串、空数组、0，不抛）；模型与 `format=json` 摘要带 `requirementShortTotal`（全部要求短规则总字数）、`requirementShortActiveTotal`（仅生效）、`requirementShortActiveCount`、`requirementShortMissing`、`requirementAudienceMissing`。`view=panorama&format=json` 的每个项目 `requirements[id]` 同样带这三个字段，项目带同名总字数与缺口读数；`requirements[id].raw` 仍是原始记录（逐项保真）。`panorama/assets/*` 前端渲染本单未改，由后续单接入。
- **HTTP 透传**：`POST ?view=panorama&op=requirement-save` 的 JSON 与表单体透传 `短规则` / `受众` 给 `记账.py save-requirement`（表单可重复 `受众`），非法值由脚本拒绝并回 `{ok:false,error}`、零写盘。真实 `账本\记账.py` 与真实 `要求.json` 本单未写，候选脚本由总控验收后同步。
- **验证**：新增 `tests/P210_要求短规则与受众.test.mjs`（6 项：add 校验与回执、save/set 显式更新与原文保留、classify 影子迁移与幂等、list 过滤与缺口、帮助与报错定义、全景数据与 HTTP 透传）；`P183_要求写入`、`P187_嵌入整页`、`P189_全景交互修正` 等旧用例按新必填字段补合法值，断言不放宽；全量 `lib\board\tests\*.test.mjs` 与破坏性自证见本单证据与回执。

## P217：短规则每条 20 字上限（R31，历史记录：已被 P218/R32 的 40 字上限取代）

- **已被取代**：本节保留 P217 落地时的 20 字口径作历史记录；现行上限是 P218/R32 的 40 个 Unicode 码点，下面提到的 20/21 不再是现行口径。
- **口径**：每条短规则去首尾空白后非空、按 Unicode 码点计 ≤20 字（中文、标点、emoji 代理对各算 1），并尽量短；超过 20 拒绝。不限制短规则总字数与要求总条数，不为压字数截断、删条或停止注入；原文、受众、分类与逐条授权迁移保持不变。
- **写入口（候选 `记账.py`）**：`REQ_SHORT_RULE_MAX = 20`，`add-requirement` / `save-requirement` / `set-requirement` / `classify-requirement` 共用 `validate_short_rule`；20 码点通过，21 拒绝且 `要求.json` 字节不变、不留备份、不记流水；报错给实测字数与上限 20；成功回执、`list-requirements` 与帮助统一 `N/20 字`。
- **Board 数据与前端**：`lib/board/index.js` 的 `REQUIREMENT_SHORT_RULE_MAX = 20` 与注入侧一致；`panorama/assets/script.js` 的 `REQ_SHORT_LIMIT = 20` 实时计数、迁移门控与提交前校验统一 20，21 拦截零 POST；`template.html` 初始计数 `0/20 字`、placeholder 与帮助均为 20，不设截断代理对的 HTML `maxlength`。要求页的短规则/受众/迁移读数与 P215 决策记录页功能保留。
- **验证**：`P210_要求短规则与受众`、`P211_要求注入按受众与短规则`、`P213_要求全景前端与迁移缺口` 已按 20/21 边界更新；`P217_短规则20字上限` 验四层常量一致与大量 ≤20 字规则（总量 >1500 字）全列不截断。全部在系统临时目录影子工程运行，不写真实账本。

## P218：短规则 40 字上限、要求页去读数栏与 R 引用定位（R32）

- **现行口径（取代 P217/R31 的 20）**：短规则去首尾空白后按 Unicode 码点计 1–40 字合法（中文、全角标点、emoji 代理对各算 1），40 通过、41 拒绝；不设短规则总字数上限、不设要求总条数上限、不截断；原文、受众、归属与只读性质不变。
- **四层统一 40**：候选 `记账.py` 的 `REQ_SHORT_RULE_MAX = 40`，`add-requirement` / `save-requirement` / `set-requirement` / `classify-requirement` 共用 `validate_short_rule`；成功回执、`list-requirements`、帮助与报错统一 `N/40 字` 并给实测字数；41 拒绝时 `要求.json` 字节不变、不留备份、不记流水。注入 `lib/switch/requirements-section.js` 的 `REQUIREMENT_SHORT_RULE_LIMIT = 40`，任一生效条 41 字整体回退旧总控路径，40 及以下走新路径、按受众完整列出不截断。Board 数据 `lib/board/index.js` 的 `REQUIREMENT_SHORT_RULE_MAX = 40`；全景前端 `REQ_SHORT_LIMIT = 40`，`template.html` 初始计数 `0/40 字`、placeholder `1–40`、帮助 `最多 40 字`，不设会截断代理对的 HTML `maxlength`。
- **删除要求页顶部迁移读数栏**：`template.html` 删除 `#reqMigration` 整块；`style.css` 删除 `.req-migration` / `.req-mig-*` 专属样式；`script.js` 删除 `reqMigrationGate`、`renderRequirementMigration` 及其专属辅助 `reqBundleMetric` 和调用。编辑弹窗的字段校验提示保留为 `#reqFormHint`（样式 `.rd-validate-hint`），只提示缺短规则/缺受众/超限，不再展示注入路径或迁移进度。统计条、四档筛选、要求卡片（短规则/受众/字数/原文）、写入口与既有只读权限不变；数据层 `requirementShort*` 与缺口计数字段保留。
- **决策记录 R 引用直接定位**：`activateDecRef('R', id)` 仍清空要求筛选、切到长期要求页并打开右侧要求详情；随后在 `#reqList` 找到 `[data-req-card="<R#>"]`，清除旧 `.is-jump-target` 后只给目标卡加该高亮类，`focus({preventScroll:true})` 再 `scrollIntoView({block:'center',inline:'nearest'})`。列表内 D 卡片与右侧详情区的 R 引用走同一路由；再跳别的 R 只保留新目标高亮，普通筛选/搜索/重画不残留高亮；引用不存在仍返回 false 并给既有 toast，不改状态不抛错。P/R/D/G 引用按钮与键盘可达行为保留。
- **验证与参考**：更新 `P210`、`P211`、`P213`、`P215` 的边界与断言，原 `P217_短规则20字上限` 专项改为 `P218_短规则40字上限.test.mjs`（四层常量一致、40/41 门控、文档口径、去读数栏、大量规则全列）；`P215-012` 验 R1 与停用/任务专属 R31 的卡片定位、聚焦滚动、单卡高亮与重画清理。全部在系统临时目录影子工程运行，真实账本只读；真机内嵌页刷新效果由总控验收。

## P227：只读全景、计划回看、开合记忆与全局入口

- **读门与写门分开**：`judgeState` / `switchGate` 保留给旧非目标视图与写身份；新增 `judgeReadState`
  供 GET 读路。只要 cwd（显式 `cwd` 或 `sessionId` 经 `sessionCwd` 取得）命中登记工程且账本可读，
  普通窗、商讨窗、旧员工窗、登记员工和总控都得到 `ok:true, readOnly:true`；`canSaveRequirements`
  只在本会话就是命中项目总控时为 true。无 cwd/查无会话给「未绑定会话」，cwd 不命中给「项目未登记」，
  坏账本给「账本不存在」，均不构建或返回任何项目 bundle。`ledger` 诊断参数仍只认登记表内账本。
- **三写 op 收紧**：`requirement-save`、`requirement-restore`、`requirement-set` 都经
  `authorizePanoramaSave` 重验 `总控.sessionId === sessionId`，只读窗口直调 POST 全拒且零改动；
  写参 `ledger` 仍 400。详细页的停用/生效按钮只对真总控可用，其它窗口禁用并显示只读说明；
  全景页 `canSaveRequirements:false` 继续禁用添加/编辑/启停/恢复。`op=review` 不借用读门。
- **全项目只读快照**：`buildPanoramaSnapshot` 对任何通过读门的请求都为登记表所有可读项目构建真实只读
  bundle，坏账本/缺根或缺账本仍给 `buildUnavailableProject` 占位；`canSaveRequirements` 逐项目只认
  各自总控。`evidence-document` 的只读身份同步放宽：会话 cwd 命中任一登记工程、或是任一登记项目总控、
  或仍是目标项目原总控/登记员工窗即可读；无会话、查无会话且非总控、未命中仍拒绝且无正文。字段/
  多参数/路径词法/真实路径防 junction、256 KiB 硬上限、常规文件校验与只读响应保持原样，绝不授予写。
- **计划只读投影**：`buildModel` 只读同目录 `计划.json`；缺失、坏 JSON、非数组按空计划不抛。
  每条保留 `编号 / 动作 / 状态 / 来源要求 / 来源目标（由确认目标树内部 id 映射 G#）/ 承接环节 / 等 /
  创建时间 / 更新时间 / 更新操作者 / 历史`。`recap` 增加 `plans`、`planGroups`、`nextPlan`，bundle
  顶层也带 `plans / planGroups / nextPlan`。分组按来源要求 → 来源目标 → 未归类，组间按首次出现，
  组内按 `计划.json` 数组顺序；`nextPlan` 只取数组顺序第一条 `状态=待办`，没有为 `null`。
- **回看与动态**：`buildRecap` 第七参接收归一计划，历史中每条合法 `建立/排单/完成/放弃` 成为
  `kind:"plan"` 事件（时间只取历史项 `时间`，文本按 `计划 N# ...` 生成，沿用倒序/120 字截断/recap
  最近 8 条与 feed 50 条上限）。旧 stage 状态迁移、检查点、watch、mainline 全部保留，旧调用不传计划
  时结果为空计划且旧字段不变。详细页 `recapScript` 的「自上次查看以来」沿用同一 feed，所以计划事件
  自动纳入原有基线过滤、最多 20 条与「另有 N 条」。
- **全景计划区**：`template.html` 的「回看与动态」新增 `#recapPlan` 只读区与 `现在` 卡里的
  `#recapNextPlan`；`script.js` 的 `renderRecap` 渲染分组、动作、状态（已排单带 P#）、来源 R/G、
  承接环节 P（不存在/为空只显示文字，不生成按钮）与更新时间；`现在` 卡显示「下一步：N# 动作」或
  「下一步：无」。R/G/P 跳转复用 `activateDecRef`；计划区只有引用按钮，无表单、编辑/启停/恢复或写 op。
  计划历史同时作为 `最近动态` 的 `计划` 条展示。
- **开合持久化**：`client.js` 的 `hudOpenOf/setHudOpen/toggleHudOpen/subscribeHudOpen` 改为全局
  `dsh-board:hud-open`；新增 `panelOpenOf/setPanelOpen/togglePanelOpen/subscribePanelOpen` 管理
  `BoardEntry` 详细面板的全局 `dsh-board:panel-open`。两者默认 false，首次打开不主动弹；偏好写入
  `'1'`/`'0'`，读写全部 try/catch，存储不可用时内存兜底且默认收起。`requestPanelOpen` 命中面板时走
  `setOpen(true)` 写展开；关闭按钮/Esc/收起写 false。切 `sid` 只重挂取数与 iframe 地址，不重置偏好。
- **折叠按项目**：单项目详细页 `<body data-board-project-key="p<16位哈希>">`，总览每个
  `<details>` 自带 `data-board-project-key`；键由账本路径与项目名哈希得到，不把机器路径放 DOM 或
  storage 键名。`foldScript()` 新键为 `dsh-board:fold:<项目键>:<区块名>`；本次先读新键，缺新键时
  若发现旧 `dsh-board:fold:<区块名>` 才迁移（写新成功再删旧），之后旧键不再覆盖。默认仍展开；
  `applyFold` 与就地刷新钩子不变。`dsh-board:filter`、`dsh-board:recap-seen:*`、环节展开等其它键没改。
- **全局入口**：P238 按用户决定移除了常驻设置页里原有的只读全景入口（连同其 helper、链接分区与
data 标记已整体删除），设置页只保留原有多智能体工作台设置内容。P317 起只读全景通过会话标题行「看板」展开的
  简略条内「指挥全景」进入（见本文件 P187 与 P317 节）；普通窗、商讨窗、员工只读态与总控的既有只读全景能力不变。
- **验证**：新增 `lib/board/tests/P227_全景只读计划与开合记忆.test.mjs`（①–⑦：多角色读/写分离、
  三写 op 回归、凭据边界、计划/回看/缺坏降级、开合持久化与异常、折叠隔离迁移、设置页不再提供全景入口）；
  旧 board 测试按新权限口径做最小预期更新，其余全量回归、破坏性自证与哈希见本单证据和回执。

## P256：待处理新口径与同笔收销（看板侧）

- **数据字段**：`挂账.json` 新条目可带 `关联目标/类型/来源环节/标题/影响/下一步/细节`；旧条目只有 `编号/内容/清偿批次/状态` 仍可读。模型 `openDebts` 只按 `状态 === '未清'` 计数，不因缺少新字段丢条目；P303 起另带 `debtProjection` 四类投影。
- **信息板显示**：待处理行优先显示 `标题`（缺省回退 `内容`）；新条目在提示里写 `（类型 验证/用户要求/后续事项）`，旧条目仍写 `（待 <清偿批次> 清）` 或 `（还没定谁清）`；读不到 `挂账.json`、零条、总览摘要等既有文案与计数口径不变。
- **全景渲染**：见 [PANORAMA.md](PANORAMA.md) 的 P256 一节；`bundle.js` 给未清待处理补齐新字段，卡片先展示标题/影响/下一步、细节折叠，旧条用 `内容` 回退显示，按 `关联目标` 分组筛选保持可用。

## P259：计划树后端只读投影（看板侧）

- **改动范围**：`lib/board/panorama/bundle.js` 的 `buildProjectBundle` 新增 `planTree` 字段（`{ ok, reason, snapshotAt, goals, stages, queue, counts }`），`buildUnavailableProject` 给出同形状空 `planTree`；`lib/board/index.js` 的 `buildPanoramaSnapshot` 读一次进程内队列快照（`globalThis[Symbol.for('dsh.superagent.window-queue')]` 的 `snapshot()`，读不到/坏形状按空）并传给全部项目 bundle。旧字段与渲染、前端资产不动。
- **口径**：详细字段与降级见 [PANORAMA.md](PANORAMA.md) 的 P259 一节。要点：`goals` 只含 `目标树.json` 的 confirmed 目标且按先序；`stages` 含账本全部环节并按 `阶段 phase` 分 `done/doing/accepting/other`，`shortWindow` 为员工窗去 `session-` 后前 8 位；`queue` 只收本项目正式目标票据并保留全局 `position`；`counts` 五项与计划树概览对应；计划条目继续用既有 `plans / planGroups / nextPlan`。
- **测试**：`lib/board/tests/P259_计划树数据与队列归属.test.mjs` 用系统临时目录影子工程覆盖三层目标先序、阶段口径与时刻、shortWindow、未归属与双挂、队列归属与顺位、五类计数、计划一致、候选排除、缺/坏目标树与坏账本/坏队列降级；`lib/dispatch/tests/队列与上限.test.mjs` 同步断言队列票据 `goalId` 透传到 `op=queue`。

## P260：计划树前端接入全景（看板侧）

- **视图与导航**：`lib/board/panorama/assets/template.html` 在左侧导航「回看与动态」同级新增「计划树」按钮（`data-nav="planTree"`）与只读视图 `#view-planTree`；原回看页计划面板（`.recap-plans`/`#recapPlan`/`#recapNextPlan`）移除，回看最近动态保留 `kind=plan` 计划事件。`script.js` 的 `VIEW_NAMES` 加入 `planTree`，`loadProject`/`setView` 调用本地 `renderPlanTree`。
- **演示稿原样并入**：计划树内容区结构、布局算法、分支线、固定栏、阶梯错位、五类节点、目标树、只读抽屉与交互脚本按计划树界面演示稿并入；CSS 以 `#view-planTree` 作用域隔离，图例 `#planLegend` 与地图 `#legend` 不冲突；不携带演示壳、演示说明或演示数据，运行期不读取演示文件/本机绝对路径，不改后端或发布物。
- **数据与只读**：只消费注入的 `DATA.planTree`（P259）与既有 `DATA.plans/planGroups`，切目标纯本地过滤，无网络请求、无 localStorage 写入、无写操作；`planTree` 缺/坏/空与空队列/坏计划各块独立降级。详细口径、数值锚点与测试见 [PANORAMA.md](PANORAMA.md) 的 P260 一节；P12 起计划条目卡改为未来事项待办池，仅渲染 状态=待办，数据层仍全量保留（见本文件 P12 一节）。
- **测试**：新增 `lib/board/tests/P260_计划树页面.test.mjs`（静态模板/样式/脚本锚点 + 影子 bundle/假 DOM/VM 运行）；`P227_全景只读计划与开合记忆.test.mjs` 同步适配计划条目卡位置；旧 view 测试与全量回归保持。

## P298：全景要求诊断同源、只改正文确认与回读失败（看板侧）

- **要求读取与文件状态**：`lib\board\index.js` 的 `readRequirements` 改与注入侧共用 `requirementsFileOf`：`missing`/空数组=可读空表（`requirementsReadable=true`）；`broken`/`unreadable`=`ok:false`，原因写明 `要求.json 读不到或已损坏（文件状态=…）`，不再当空表。模型与全景项目带 `requirementFileStatus` / `requirementFileReadable`。
- **统计同源（兼容字段保留、口径标注）**：`requirementEvaluationOf` 调 `evaluateRequirements`：`requirementShortTotal` 仍为全量档案短规则码点合计；`requirementShortActiveCount` / `requirementShortActiveTotal` 取评估器生效逐条结果（同 id 去重后）；`requirementShortMissing` 只数生效条的 `missing-short/short-empty/short-over-40`；`requirementAudienceMissing` 只数生效条的 `audience-missing/audience-invalid`；停用/已被取代缺字段不再计入缺口。新增 `requirementGaps`（编号/原因/已知受众/关键/守卫动作）、`requirementCriticalGaps`、`requirementBudget`（requirements/goals/plans/debts/sectionChars）与 `requirementForecast`：`byAudience`（三受众、无上下文，目标/任务条保守保留）与 `byWindow`（按账本 `环节[].员工窗口` 归并的窗上下文；员工窗按员工受众、总控窗按总控受众，窗口多环节并集），不把全量记录数或全局总数冒充某会话实际注入数。`format=json` 摘要与全景项目 bundle 同源输出这些字段（`attachRequirementShortFieldsToBundle` 处理，保留兼容字段与 `raw` 原文）。
- **写后回读与缓存**：`runSaveRequirement` / `runRestoreRequirement` / `runSetRequirement` 成功后调 `invalidateRequirementsCache` 失效该账本目录要求缓存；`POST requirement-save|requirement-restore` 成功后同请求失效并 `buildModel` 回读，失败时同请求再重试一次，仍失败返回 HTTP 500 `{ ok:false, error:'已写入账本，但回读失败：…', id, stage:'written_readback_failed', written:true }`（不返回假成功、不丢已得 id、不回滚已写文件）；三写口权限/身份校验、状态机、`ledger` 诊断参数拒绝与越权 403 零写盘保持原样。
- **编辑确认与失败提示**：见 `PANORAMA.md` 的 P298 一节；只改正文确认文案逐字为 `本次未修改短规则，下一轮要求块中的文字不变`，前端 `window.confirm` 取消零提交；回读失败页面提示 `可能已写入，先重载核对，勿重复新增` 并禁用保存/阻止重复提交，原输入保留。
- **测试**：新增 `lib\board\tests\P281_全景要求诊断与编辑确认.test.mjs`（同源统计/缺口/关键缺口/预算/预测、文件损坏明示与越权 403、冻结 stat 下的写后缓存失效、确认取消/确认/不弹条件、41 码点拒绝、回读失败页面与服务端两态）；同步 `P210/P213` 缺口口径断言。未改 `panorama/bundle.js`、`contract.js`、`page.js`、`template.html`、`style.css`、`client.js` 等非点名文件。

## P300：看板读路同源与请求内共享读取

- **共享状态读取器**：新增 `lib\common\project-state.js`（只读，不写盘）：`readState/validateState` 校验 `<账本目录>\现状.json` 的 `schemaVersion/generatorVersion/meta.project.rootHash/inputs.files/inputs.hash/meta.batch`，`ensureState` 先读已验证 state，缺失/过期且允许刷新时只调不写盘的 `交接包生成.py --json` 内存快照，`sliceStateForView` 按受众裁剪，`createRequestCache` 提供请求内 `raw/json/states/goalTrees` 缓存。
- **buildModel**：`lib\board\index.js` 的 `buildModel` 优先以 state 为事实源（`state.ledger`、`state.stages/debts/decisions/requirements/goalTree` 与读取状态），不再另读 8 类输入；没有状态生成器/状态的旧夹具自动回落原有直读路径（全部经 `cachedReadJson/cachedRawBytes` 同请求只读一次）。`openDebts` 与 bundle 待处理统一为 `状态 === '未清'`；目标树经 `contract.js` 的 `goalTreeFromState` 由 state 归一（不重复读文件）。模型新增只读 `stateFacts`（inputHash、目标投影、计数）供全景直接复用。
- **全景与请求内共享**：`buildPanoramaSnapshot` 复用请求 cache 的登记表读取，为当前项目直接复用当前 model、为其它项目每个只读 `buildModel` 一次（带同一 cache、registryFile、projectRoot 与 state 刷新参数）；`buildProjectBundle` 接收 `goalTree`（同请求每个账本只读一次）目标树与 `stateFacts` 目标投影；所有既有 bundle 字段与兼容层保留。`view=all` 的 `collectProjects` 透传同一 cache。POST `requirement-save/restore` 写后清掉该请求的 state/json/目标树缓存再回读新磁盘状态与 `--json` 新鲜快照，返回完整 bundle。
- **权限与只读边界不变**：`judgeReadState` 仍只用于 GET 只读路由并逐请求核验（`read` 改为走同请求 raw 缓存），写口继续逐请求 `authorizePanoramaSave` 并只委托 `记账.py`，越权 403 零写入；`get op=review` 仍为显式入口并保留既有副作用；`evidence-document` 边界不变。
- **测试**：新增 `lib\board\tests\P285_状态同源与共享读取.test.mjs`（state/摘要/全景同源、8 类输入与登记表每请求只读一次、未清分类与 bundle 一致、越权 403 零写入与只读放行、project-state 纯只读）；同步 `P189_全景交互修正.test.mjs` 的两条源码边界断言（其它项目带 cache 构建、只读门新增缓存 read 参数），判据不弱化。

## P303：待处理四类投影与看板展示（G13 #07/#08 实施单 A）

- **模型带投影**：`lib\board\index.js` 的 `buildModel` 调 `lib\common\debt-projection.js` 的 `projectDebts`，模型新增 `debtProjection`（`counts / reconciled / items / anomalies`），并在 `format=json` 摘要同键输出；旧字段 `openDebts`（未清条数）、`allDebts`（原始挂账数组）与总览 JSON 键 `未清挂账` 语义保留。挂账读不到时仍按 `reads.挂账` 写「读不到待处理」，不显示假 0 条。
- **信息板待处理区**：新增一行 `未清<open>条｜在途候选<c>｜历史留存<h>｜关联待核<u>｜可办<a>`（`data-debt-counts`），逐条渲染 `data-debt-category` 与 `data-debt-actionable`；历史留存/在途候选显示关联目标（历史留存标「原目标」），关联待核不兜底归到任何目标；原有标题/类型/批次人话提示与读不到/零条/总览摘要文案保持。
- **全景与前端**：`panorama/bundle.js` 直接消费模型 `debtProjection`（缺省回退同函数，不另算第二套），逐条 `debts[]` 附 `分类/actionable/blockers`，`meta.debtCounts` 与顶层 `debtProjection.counts/reconciled/anomalies` 同源；`assets\script.js` 待处理视图展示四类计数、分类标签、可办标记与分类筛选（在途候选/历史留存/关联待核/可办），历史留存保留原目标、关联待核归「关联待核」分组不归入任何目标。前端仍只读，无待处理写路由/按钮，POST 未知 op 仍 405。
- **测试**：新增 `lib\board\tests\P277_待处理分类展示.test.mjs`（提示/看板/全景同源计数、页面四类计数与标签、历史留存原目标、关联待核不兜底、前端筛选、缓存随挂账/目标树变化、只读边界）；同步 `P176`（无关联目标的旧条目归关联待核）、`P256`（待处理行与 bundle 分类期望）、`P285`（既有 state 同源断言保持）等旧测试，未删弱。

## P317：看板指示灯自动切换与指挥全景移入简略条

- **状态点口径**：`lib\board\index.js` 的 `dotOfState('conditional')` 与 `lib\switch\client.js` 的 `dotOfState('conditional')` 都回 `'pass'`（已结束即不亮蓝）；`buildModel` / `summaryOf` 的 `counts` 增加 `有条件通过`，`dotOf(counts)` 按「已通过 + 有条件通过 ≥ 总数 − 作废」判 `pass`（有打回仍 `reject`，其余 `run`）。2.5 秒轮询、切会话/回前台补拉与 `dotText` 文案不变。筛选分组口径不变（`conditional` 仍归「进行中」筛选组）。
- **指挥全景入口**：`lib\board\client.js` 的 `apply()` 删除 `id: PANORAMA_ENTRY_ID` 的独立 order 4 注册；`BoardHud` 尾部（「收起」左侧）直接渲染 `BoardPanoramaEntry`，传槽位原始 `sessionId`。按钮只在 `hudOpen` 时出现，点「看板」或「收起」后随简略条不在 DOM；整页承载面、返回按钮、Esc/焦点返回、关闭器注册与点环节框跳会话不变。
- **测试与文档**：`P187_嵌入整页.test.mjs`、`P196_全景顶栏修复.test.mjs`、`P189_全景交互修正.test.mjs`、`lib\switch\tests\P238_设置页不再提供全景入口.test.mjs` 已同步到新入口位置；本文件与 [PANORAMA.md](PANORAMA.md) 的入口、状态点说明同步更新。

## P318/P319/P320/P321：全景用量与费用（插件内嵌、快速扫描、总控与逐会话详情）

- **数据层（P320/P321 契约）**：只读聚合 `lib/board/panorama/usage.js` 调用宿主内置 `sessionQuery.listSessions()` 取会话目录；live 会话走 `sessionQuery.readSession(id)`（兼容 `listEvents`），冷会话（`live:false`）由 `lib/board/panorama/usage-scan.js` 优先扫描 `DSH_HOME/sessions` 下该会话最高代际日志（`session[.vN].jsonl[.zstd]`，同代际 `.zstd` 优先），文件缺失/不支持 zstd/扫描失败按上限回退旧读取路径。`board/index.js` 的 `loadUsageApi()` 按需动态导入 `usage-request.js`（普通启动与全景首屏不加载计价代码）；`sessionCwd()` 先读活会话内存，再读 `sessionPersistence.stat()` 元数据，最后才单会话 `observeSession`。P320 起不再出现或调用 `costMeter`/`getSessionListCosts`，也不读取任何 dsh-cost-meter 文件/配置或 `storages/session_projcache`。按 `header.cwd` 最长登记工程根、账本 `环节[].员工窗口`（无条件优先）、`总控.sessionId`（总控及其子代理链优先单列）与 `origin==='subagent'` 的 `parentSession` 链归属；不属于登记工程且不在窗口/总控表的不计并写 `notes`。
- **解析与计价**：只计 `assistant/message` 中带数值 usage 的已结算调用，忽略 `assistant/attempt` 流内 usage；同一 `turn/step` 多条结算保留最后一条，避免失败/重试/中断重复计数；缺少 source.provider/model 时回退最近 `request/header` 路由（兼容 `model/selection`）。`isSeeded:true` 会话按最后一个 `session/end-seed`（`data.inherited:true`）的 `seq` 跳过继承前缀，找不到切点时冷会话显式跳过并计数。`tokens = input+output+cacheRead+cacheWrite`、`reasoning` 单列、`lastAt` 为最后计入事件的 ISO 时间。价表与峰谷/历史规则内嵌在 `embedded-price-snapshot.js` + `embedded-pricing.js`（来源 dsh-cost-meter 1.9.134 MIT 公开价表快照，见 `THIRD_PARTY_NOTICES.md`），`EMBEDDED_PRICE_VERSION` 为价表快照 SHA-256 哈希；按事件时刻与 provider/model 解析，支持 `opencodego`/`opencode-go` 等别名与未知网关的模型名回退；USD 渠道按内嵌汇率折 CNY；未知模型只计 token/calls、费用 0；无套餐/plan 数据时 `cost` 与 `apiCost` 同源。单会话读取/解析/扫描失败只跳过并累计 `skippedSessions`/`notes`，不影响其它会话；目录 `sessionQuery` 缺失、`listSessions` 抛错或坏形状才整体 unavailable。
- **快速扫描安全边界**：`usage-scan.js` 只认 sessions 根内 `session-...` 目录与合法日志文件名；明文分块、zstd 按帧边界增量解压逐帧释放，只对 `session`/`session/end-seed`/`assistant/message` 做完整 JSON 解析，`request/header`/`model/selection` 只在开头 64KB 小窗口提取 `provider/model`，其它行轻量类型判断跳过。限额：单文件解压 2GB、单行 64MB、帧 64MB、文件数 4096、单会话 15s、整次扫描 30s；stat 每批最多 16，不并发读全部文件；旧路径回退冷会话上限 16。扫描在一次性 `node:worker_threads` worker（`usage-scan-worker.js`）执行、逐会话回传小行，同一时刻只允许一个扫描任务（进程内串行锁 + 项目 in-flight 去重），完成/超时/出错都 terminate；worker 不可用时显示未计入的历史会话及重试入口，扫描不在宿主线程执行；worker 报错/退出/超时/坏 zstd/坏首行/超限只跳过或降级，返回 `state:'ok'` 与 `skippedSessions`/可读 `notes`，不向宿主抛错。
- **插件自有磁盘缓存**：只在 `DSH_HOME/storages/dsh-command-deck/usage-session-cache.json` 保存 `{version, priceVersion, entries:{sessionId:{size,mtimeMs,row}}}`；schema 或价表版本不匹配、JSON 损坏、文件过大按无缓存处理并重建。冷会话先 `stat`，`size` 与 `mtimeMs` 一致直接复用缓存行（不读文件），live 会话不写缓存；文件删除清理对应条目；条目上限 4096、单文件上限 8MB。只在扫描完成后原子写（同目录临时文件 + rename），失败只告警/忽略，不影响 `op=usage` 结果；缓存可删除重建。
- **数据形状**：`usage` 增 `controller`（`id` 取自当前账本 `总控.sessionId`，与 stage 行同形）与每行 `sessions` 明细数组；`unassigned` 排除总控；`totals = stages + controller + unassigned`，`tokens/cost/apiCost/calls/sessionCount` 闭合且分组互斥；`skippedSessions` 与 `notes` 给出降级说明。每条 session 含 `{id,tokens,input,output,cacheRead,cacheWrite,reasoning,calls,cost,apiCost,found,lastAt,provider,model}`，按费用降序再 id 排序。`found=false` 不伪造有值。
- **缓存、并发与超时**：`usage-request.js` 的 `createUsageService()` 保留 45s 项目级 TTL 缓存与 in-flight Promise 去重（key 增加总控会话），只缓存 `state:'ok' && skippedSessions===0`，失败或部分完成可立即重试；逐会话解析结果内存缓存（`sessionCache`）对冷会话回退按 `sessionPersistence.stat().revision` 复用、live 会话用短 TTL，强制项目重算时仍可复用。逐会话 `readSession` 并发上限 2（`USAGE_SESSION_CONCURRENCY=2`，可配 1–8），`activeReads` 槽位只在真实读取结束归还（HTTP 超时不会释放仍在跑的槽位）；目录调用 60s、单会话 15s、总预算 120s 并按剩余预算收紧。
- **路由与只读边界**：`GET /api/p2-board?view=panorama&op=usage&format=json&project=<登记根或名>&sessionId=…` 返回 `{ok:true,readOnly:true,project,usage}`；鉴权沿用全景只读口径，参数白名单、未知参数 400、非登记项目 404、无身份且 cwd 不在登记工程 403、`POST op=usage` 405。全景页面与 `requirement-save` 写后回读不内联/不等待 usage。不写账本/设置/其它插件目录，只在插件自有 storages 子目录写扫描缓存，不发外网。
- **前端**：`assets/template.html` 删 `#usageFootnote`，`assets/script.js` 删底部脚注渲染，`assets/style.css` 清 `.usage-footnote*`；用量视图显示统计卡、Token 构成、总控会话独立卡片、可搜索/排序的环节表（占比、无记录）、未挂环节卡片。`skippedSessions>0` 时显示临时状态条（N 个会话未读完 + 重试按钮，复用 `loadUsage({force:true})`），无跳过时不显示任何说明文字。环节行支持鼠标/Enter/Space 打开既有 `#inspector`（复用 task 详情并追加用量汇总、逐会话明细与「打开员工会话」）；总控与未挂分别有详情；每条会话明细可「打开对话」。跳转统一复用 `openSessionFromPanorama(sessionId)` → `dsh-board:open-session` 的 parent.postMessage；嵌入态由宿主切会话并收起整页，独立打开只 toast 明确说明。加载/失败重试/切项目刷新/搜索排序均保留；所有输出转义；fetch 仍为三条同源只读 GET/POST（凭据 GET、要求保存 POST、用量 GET）。
- **测试与依据**：`P321_用量快速加载与安全扫描.test.mjs` 覆盖冷会话快速路径正确性（zstd 多帧/多代/坏行/去重/路由/seeded 切点）、冷会话不调 readSession 与 live 仍调、无文件/无 zstd 回退上限、坏 zstd/坏首行/超限只跳过、worker 失败与预算超时、单任务锁/in-flight/无残留句柄、插件自有缓存命中/失效/损坏/版本价表不匹配/不可写/删除清理/上限、请求形状鉴权白名单、前端部分跳过状态条与重试/无跳过无说明/无脚注/侧栏明细跳转、只读边界；`P320_用量费用内嵌与环节详情.test.mjs` 覆盖无 costMeter、原始事件与去重、总控闭合、20 组活跃价表/峰谷/历史价、单会话失败、缓存与只读边界、脚注删除、总控/侧栏/跳转/交互；`P318_全景用量与费用.test.mjs`、`P319_全景用量懒加载与性能.test.mjs` 按契约更新并保留路由、懒加载、缓存、前端与只读覆盖；`P270` 校验 `board/index.js` 最终哈希。真实宿主重启后的界面与数据由总控另行复验。

## P12：计划树未来事项待办池（看板侧）

- **待办池视图**：`panorama/assets/script.js` 的 `planEntriesHtml` 只渲染 `状态=待办` 的计划条目，`renderPlanEntries` 只计待办条数；`panorama/assets/template.html` 的卡片标题与 `aria-label` 改为「未来事项待办池」，空态文案为「暂无待办事项；开工或取消后移出，历史保留在回看」。已排单/完成/放弃条目不在待办视图显示。
- **数据与历史保留**：`lib/board/index.js` 的 `normalizePlanItems` / `groupPlanItems`、bundle 顶层 `plans` / `planGroups`、`recap.plans` 与最近动态里的计划历史事件（建立/排单/完成/放弃）仍全量输出，供回看与历史查询；不改 `buildPlanTree` 数据契约、不在数据层过滤、不新增共享投影抽象、不在 dispatch 自动挂接。
- **测试**：新增 `lib/board/tests/P12_计划待办池视图.test.mjs` 验证只显示待办、计数、标题/空态与全量历史保留；`P227`/`P260` 只按待办视图与文案新语义更新计划条目期望，权限、只读与历史断言不删弱。
