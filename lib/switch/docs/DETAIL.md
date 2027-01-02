# 输入框指挥开关

输入框卡片下方多一个开关，只管当前会话，按角色分三种显示。

## 三种角色

| 本会话是谁 | 显示 | 能不能点 |
|---|---|---|
| `账本\账本.json` 的 `总控.sessionId` | 「指挥 开/关」 | 能点 |
| 在 `账本\指挥开关.json` 的「继承」里 | 「汇报：开/关」 | 只读，点不动 |
| 其它 | 「指挥 开/关」 | 能点 |

「继承」是总控开窗时写进去的：`dispatch` 的 `kind:'new'` 目标 / `handoff` 开出的新窗，写「会话」的同时写进「继承」。宿主半侧读账本判角色，客户端不自己猜。

## 做什么

- 打开：把 `账本\指挥开关.json` 里**本会话**的键写成 `true`，界面显示「指挥 开」。P43 起身份只看账本与守卫，这个键只留 UI 状态与「继承」记录，不再作为工具准入开关。唯一发送入口 `dispatch` 对总控开放全部能力，对账本在册员工/只读探查仅开放单条 `kind:'session'` 回本项目总控；`handoff` 仍只给总控。
- 关闭：同一个键写成 `false`，调用被判 `dispatch_disabled`。
- 不改「默认」、不改「继承」、不写别的会话；`账本.json` / `挂账.json` / `决策.json` 一律不碰。
- 员工窗的写请求由宿主半侧拒掉（`p9/read-only`），界面也不给按钮。

## 状态从哪来

唯一的来源是 `账本\指挥开关.json`。文件不存在、没有本会话的键、或文件损坏，都显示「关」。点一下即可重新建出文件。

## 怎么走

浏览器半侧装在 `conversation.composer.dock` 槽位（输入框卡片下方那一行）。点击时经 Host 的 Connection 频道 `/api/p9-switch` 读写文件，宿主半侧保留 `默认`、`继承` 与 `note`，只替换本会话的键。

## 限制

- 只影响本会话；别的窗口要各自打开。
- 页面刷新后按文件重读，界面与文件一致；开关身份本身不另做轮询，界面不保留第二份身份状态。
- P202 起设置值有独立的同步通道：保存后当前窗口立即收到 `SETTINGS_EVENT` 事件，其它窗口收 `storage` 事件，收不到的由 5 秒轮询与页面重新可见时补拉 `op=get`；设置不影响员工窗的身份与只读边界。

## P202：多智能体工作台设置迁入 DSH 原生设置页

### 常驻设置分区

- `client.js` 无条件注册 DSH 原生 `settings.section` 槽：`id: 'command-deck'`、`order: 1000`（排在原生 general 0 / models 10 之后）、`label` 为本地化 thunk（中英文均为「AgentDesk」）、`locale: 'p9-input-switch'`。不依赖指挥开关开没开、本窗是否总控，也不要求先接管。
- 设置页是 root-scope 组件，用标准 props 的 `useSessions` 选择器取 `retainedBy.mainView > 0` 的当前会话 id，再经 `ctx.connection.rpc.call('/api','p9-switch',{op:'get',sessionId})` 现读设置、模型目录、队列和上下文占用；每次进入页面或重试都会重新读取，所以再次打开就是最新值。
- 接管流程不再打开旧设置面板：普通窗/未登记目录点开关只弹**接管确认框**（标题「接管此工程？」、一句后果、`取消 / 接管此工程`），取消零请求，确认才发 `takeover(confirm:true)`；总控窗点开关仍只弹**交出确认框**（`取消 / 交出总控`）。两个确认框都不含任何设置行、复选框、下拉或文本输入。
- 接管成功与保存设置的结果行只报当前状态：工程（账本路径）、四项设置摘要，再从 `简报.md` 读在跑 / 待验收 / 未清待处理 / 进行中目标摘要；简报不存在或读不到时写「无」，不给行动议程。

### 原生风格与全部设置项

- 页面用 `@deepseek-ai/dsh-client-ui-primitives/client` 的 `SettingsForm`、`Switch`、`Button`、`Tag`（测试环境无原生模块时用同形轻量回落），样式只用原生 CSS 变量（`--dsw-alias-label-primary/tertiary`、`--dsw-alias-border-l4`、`--dsw-alias-bg-layer-3`、`--dsw-radius-md` 等）；标签 13px、提示 12px、分组卡片，保存按钮由原生 `SettingsForm` 给禁用态。
- 分组展示 13 个设置行：`hideWorkerRows`、`fullAutopilot`、`notifyOnWorkerIdle`、`handoffAtContextPercent`（0 / 30 / 40 / 50（推荐） / 60 / 70 / 80）、`allowWorkerSkills`（P207：原生开关「允许总控按需给员工授权技能」，说明「默认关；打开后总控可在本次发单按名称授权已安装技能，只对本次有效。」）、`maxRunningWindows`（唯一「执行容量（1–8；1=串行）」下拉）、`defaultProvider` / `defaultModel` / `defaultReasoningEffort`、`gitEnabled` / `gitManagedPaths` / `gitMode`（固定 `"acceptance"` 只读 Tag）/ `gitAutoPush`（固定 `false` 只读 Tag）。旧的 `allowParallelDispatch` 只作为容量镜像/旧格式兼容键随整包保存，设置页不再有单独开关行。
- 保存一次发 `op=settings`，载荷带齐全部 14 个兼容键，并带 `capacityTouched` 标记是否触碰容量控件；成功后清脏、就地显示「设置已保存，并已立即生效。」、按钮回禁用，并把回读后的新值推给当前窗口显示层与跨窗口同步通道；再次打开页面用 `op=get` 的 `capacity.effective` 与设置兼容字段读回最新值。
- 就地校验：`maxRunningWindows` 只接受 1–8 的整数（0 / 9 / 布尔 / 字符串 / 小数都红字提示且保存禁用）；模型三项空串表示跟宿主默认，非空时 provider 与 model 成对且必须在当前 `models` 目录中，思考档须适用于该模型；Git 路径做与服务端同一套字面/受保护/逃逸校验。字段错误就地 `role=alert` 显示，非法状态不发 `op=settings`、不假成功。服务端拒绝（参数、模型目录、Git 仓库资格等）时保留草稿，在页面就地显示「设置没写成：<原因>」，不广播、可重试。读取 `capacity.notice` 有值时页面显示提示行；损坏文件先提示「设置文件损坏，保存将重建为默认设置」，点确认后才带 `confirmCorrupt:true` 重建。

### 写入权限与及时同步

- `op=settings` 写入口按「本项目内非员工窗」判定：cwd 命中登记项目后，用与 `describe` 同一套 `roleOf`（账本 `总控.sessionId`、`环节[].员工窗口`、有效继承）算出角色；`orchestrator` 与 `normal` 可保存，`employee` 回 `p9/read-only`，未登记目录回 `p9/not_registered`。拒绝路径在建档/写盘之前，设置文件 SHA256 一个字节不变；`op=get` 仍如实回角色，员工窗得到只读界面提示。后端同时校验 `maxRunningWindows` 范围与模型（provider+model 成对、在模型目录内、思考档适用；模型目录读不到时只允许原样带回已保存的那组），不放松原子写与写后复核。
- 保存成功调用 `publishSettingsChanged`：推给侧栏隐藏器/收工提醒的 `setSettings`，派发 `dsh-command-deck:settings-changed` 窗口事件，并写 `localStorage` 的 `dsh-command-deck:settings-revision` 供同源其它窗口收 `storage` 事件。指挥开关的 `DispatchSwitch` 监听两类事件即时更新提示、隐藏器与提醒；其它窗口收不到事件时每 5 秒 `op=get` 一次（页面隐藏时暂停，重新可见立即补拉）。因此当前窗口 0ms 生效、其它窗口最迟 5 秒内一致；测试用假定时器/假事件证明。
- P302 服务端工具可见性联动：`op=settings` 在 `writeSettings` 成功并回读成功后，调用 `publishServerSettingsChanged({file, settings, capacity, corrupt})`（`lib/common/容量设置.js` 的进程内订阅注册表，挂在 `globalThis` 的 `Symbol.for('dsh.superagent.server-settings-changed')`）；拒绝/失败路径不发布。`lib/git/index.js` 启动按有效 `gitEnabled` 决定是否注册四工具并保存 disposer，订阅该事件后重读设置幂等注册/注销，另以 `agent/created` 兜底（覆盖直接改设置文件）；设置缺失/损坏隐藏且 apply 不抛，清理/卸载释放 disposer 与监听。会话/浏览器侧的 `SETTINGS_EVENT` 同步口径不变。

### 执行容量唯一口径（P301）

- `lib/common/容量设置.js` 是唯一来源：`SETTINGS_SPEC`（`allowParallelDispatch` 旧兼容、`maxRunningWindows`、`maxConcurrent`、`receiptBatchSize` 的类型/范围/缺省/公开/内部调优）、常量（版本键、范围 1–8、新安装缺省 1、旧开缺上限 6）、`resolveCapacity`、`isCapacityValue`、`capacityWritePatch`、`parseReceiptBatchSize`/`parseMaxConcurrent`，以及普通/事件共用容量池；纯 ESM，不 import `node:` 或宿主服务。
- 读取优先级：文件不存在=1；损坏/不可解析=1+提示；有 `capacityVersion` 时只按新格式（版本 2 且有效 1–8 整数=该值，缺失/非法=1+提示，其他版本=1+提示，不回退旧键）；无版本旧文件：旧开关 `true` 且缺上限=6、合法上限=该值、上限字段存在但非法=1+提示；旧开关 `false`/缺失=1；旧开关非布尔=1+提示。读取只读，不写盘、不迁移、不补键。
- 写入：只在显式容量写入（`capacityTouched:true` 或未带该标记时直接给 `maxRunningWindows`）生成 `capacityVersion:2`、`maxRunningWindows:N` 与镜像 `allowParallelDispatch:N>1`；容量值只认 1–8 的整数，`capacityVersion` 由服务端生成；非容量保存保留旧文件原有容量键与格式，不补默认键。写后按共享解析器回读校验版本/有效容量/镜像，不一致返回错误并回滚原配置；损坏文件保存先确认再重建。
- `switch/index.js` 的 `readSettings` 返回 `capacity`；`op=get`/`op=settings`/`op=queue` 都带 `capacity` 与 `notice`；`settings` 兼容字段的 `maxRunningWindows`/`allowParallelDispatch` 从 `capacity.effective` 镜像，`queueSnapshotNow.limit` 用 effective。`settings-section.js` 只消费 `capacity.effective/notice`；系统提示只保留一行 `执行容量：N（1=串行；同文件/同目录或拿不准排队）`，有提示时附在同一行。
- `lib/dispatch/index.js` 的 `runningWindowsLimit()` 直接从共享解析器取 effective（缺失/损坏=1，不再回落旧默认 6）；`receiptBatchSizeNow`/`maxConcurrent` 用共享归整；`flow.js` 不再导出本地并行上限常量（旧 6 兜底已移除）。普通 `dispatch kind:'new'` 保持「开窗操作并发」边界（出队后开窗/投递结束释放）；`dispatch_stage` 按活跃环节持有；两者共用同一进程池与同一上限。`allowParallel:false` 也占池；事件满槽即时 `parallel_full`，不进 FIFO；调低容量不终止已占用，新请求等待/拒绝，出队重新读取当前上限；重启、每次容量入口与普通队列出队前都按账本/事件日志恢复或清理活跃事件持有（`done` 且环节仍为已发/进行中/待验收才算活跃）。
- 设置页只有一个「执行容量（1–8；1=串行）」控件；前端常量块用 `/* @generated 容量设置 begin/end */` 标记，由 `lib/common/生成容量常量.mjs` 从共享模块生成，测试逐字比对「生成块与共享模块一致」。`op=get` 的 `capacity` 为首屏真值，生成常量只作兜底。
- 自测：`P273_容量设置兼容.test.mjs`（spec/读取矩阵/写入迁移与回读/非法值/损坏确认/整包不误升级/生成块一致/提示文案）、`P273_共用容量池.test.mjs`（普通+事件共用上限/跨入口/`allowParallel:false`/满槽 `parallel_full`/调低容量/出队重读/重启恢复）；旧 `设置页前端`、`设置写权限`、`队列与上限`、`并行派单开关`、`并行上限动态`、`统一派活入口`、`流程事件`、`及时同步`、`设置注入系统提示`、`P270` 同步更新且未删弱。

### P202 自测

`设置进DSH设置页.test.mjs`（常驻注册/会话读取）、`设置页前端.test.mjs`（13 个设置行/单容量控件/原生组件/CSS 变量/全键保存/校验/失败/损坏确认/只读）、`P207_员工技能开关与注入.test.mjs`（`allowWorkerSkills` 默认 false 与读写校验、注入关闭零 skill/技能 字样、打开只多一条、设置页原生开关保存/失败重试/员工只读）、`设置写权限.test.mjs`（总控与普通窗成功、员工/未登记/非法参数零写盘、后端模型校验）、`及时同步.test.mjs`（当前窗口 0ms、其它窗口 5 秒轮询与 storage 事件、重开读最新、settings-section 下一轮新值）、`P273_容量设置兼容.test.mjs` 与 `P273_共用容量池.test.mjs`（P301）、`开关双向确认.test.mjs` 与更新后的 `交出确认.test.mjs`（双向确认无设置项）、`lib\dispatch\tests\并行上限动态.test.mjs`（dispatch_stage 槽位现读 1→2→4）。旧界面用例（面板选模型、统一工作法渲染、Git 设置面板、并行派单开关、员工窗只读等）已迁到常驻设置页口径，真实设置文件仍只读不改。

## 本机设置进系统提示（P151，P167 起含统一工作法，P168 起含要求入账，P171 起验收直接读结果，P204 起含凭据登记）

总控窗每轮系统提示由两段组成，均由 `lib\switch\settings-section.js` 注册（同一身份判定）：

- `command-deck:settings`（order 9000）：〔多智能体工作台｜本机设置，每轮重算〕，含本窗身份 / 完全接管 / 执行容量行与统一工作法块（工1–工6，唯一完整规范，正文以 `settingsSectionText()` 源码为准）；`fullAutopilot` 同时决定接管行、工4轮次规则与总控专属规则的授权/停手口径（开：派完或验收完当前批后账本里还有可办事项就在同轮继续处理下一件，并写清可办白名单与停止点；关：派完或验收完当前批即停，两态都保留停止点）；`allowWorkerSkills` 开时在容量行后多一行「员工技能授权」。
- `command-deck:orchestrator-rules`（order 9003）：〔多智能体工作台｜总控专属规则，按总控身份注入〕（取舍原则、授权、一轮怎么走、怎么说），授权范围与停手/停止点随 `fullAutopilot` 切换，末尾「工具速查」节来自 `lib\common\工具速查.js` 的总控文本。

本文件不再复写提示全文与规则正文；判据、字段与速查以源码和各自测试为准。

**从哪来。** `lib\switch\settings-section.js` 在 `agent/created` 里对每扇窗注册一段系统提示（`name: command-deck:settings`、`order: 9000`、`interpolate: false`）。注册落在 `agent.ctx` 上，跟着这扇窗销毁，不作用到别的窗。段里的身份直接复用 `index.js` 的 `projectOf`（cwd 命中哪条工程）、账本 `总控.sessionId` 与 `roleOf`，设置直接复用 `settingsIn`，路径还是 `apply()` 算好的那一份，没有第二套判定口径。

**为什么每轮重算。** 段的 `text` 是函数，宿主每次装配系统提示都会重新调它；P305 起三个提示段共享同一份装配内只读 `PromptContext`（`lib/common/prompt-context.js`）：同一同步装配内每个文件最多读/stat 各 1 次，身份只解析一次，各段只渲染；同步调用链结束即丢弃，不跨轮复用、不保留跨装配文件缓存（每次装配从磁盘现读当前版本，同大小同 mtime 替换也可见）。写成功后的统一失效入口是 `invalidatePromptContext`。所以改设置不用重启宿主，模型也不用自己去读设置 JSON。有效容量变化时，整段里的执行容量行与统一工作法块随设置即时切换。

**为什么只给总控。** 员工窗、商讨窗、子代理的会话 id 不是任何工程的 `总控.sessionId`，`roleOf` 判不出 `orchestrator`，段文本返回空串——宿主把空段丢掉，它们一个字符都看不到（P167 的统一工作法块也不出字）。这几项设置与工作法是给总控做决定用的，员工窗看到反而会误以为自己也该「我已定」或自己派单。

**拿不到怎么办。** 宿主没有 `systemPrompt` 服务、没有 `ctx.inject` / `ctx.on`，或设置文件、账本、登记表读不到：这一段整段不出，不抛、不阻断装配，开关、看板、派单照常。

## P167：多智能体工作台统一工作法（总控每轮注入 + 50% 推荐档）

本轮改动落在多智能体工作台插件本体（`lib\switch\settings-section.js`、`lib\switch\client.js`、根 `cordis.patch.yml` 的员工预设与文档、测试），不逐工程改 `AGENTS.md`：所有工程的总控窗下一轮装配起自动带同一套统一工作法块，正文只在 `lib\switch\settings-section.js` 维护。

**自动交接推荐档 40% → 50%。** 客户端 `HANDOFF_PERCENT_RECOMMENDED` 从 40 改为 50。面板下拉只有 `50` 那一项带 `data-p9-handoff-badge="recommended"` 标记；`40` 不再带标记，仍是合法可选值。合法档位 `HANDOFF_PERCENT_CHOICES` 保持 `[0, 30, 40, 50, 60, 70, 80]`（0 = 关闭；P86 起六档 30/40/50/60/70/80）。服务端 `handoffPercentOf`、交接判定、日志、5 分钟节流与默认关（0）都不变；推荐档只是选项文案，不参与判定。

统一工作法（工1分级验收与风险裁决、工1凭据登记、工2快速分诊与只读探查、工3检查点、工4轮次与派发、工5要求入账、工6短回执）与总控专属规则的正文只在 `lib\switch\settings-section.js` 维护；本文件只记录实现与历史，不再复写。行数、锚点与语义由 `提示结构断言.mjs` 及 P270/P262/P211 等测试校验。

**执行容量与冲突边界（P301 单源）。** 有效容量 N 只由 `lib/common/容量设置.js` 的 `resolveCapacity` 给出（1–8；1=串行；读取优先级见上）；同文件/同目录或拿不准排队，口径以设置段与共建容量解析为准。

**员工预设同步（P185 收口，P240 按交付与完成口径，P243 按角色拆分）。** 根 `cordis.patch.yml` 的 `preset-worker` 段引本窗 cwd 下 `AGENTS.md`（员工窗即 `员工资料\AGENTS.md`）的 员1–员10、探1–探8 作为权威规则，只提醒入口、边界、交付与完成短讯息与检查点；`agent-instructions` 配 `projectRootMarkers: ['.dsh-root', '.git']` 把指令根定到员工的规则文件；提示只提醒入口，不重复整套验收长文。其它预设与工具权限不放宽，`dispatch_stage` / `accept_stage` 同时列进员工与商讨预设的 deny 列表。

**真机生效。** 本轮交付代码、预设、文档与可复跑测试，测试全部只用临时影子工程，不读写真实账本或真实设置。插件由宿主启动时装载，磁盘文件改完后要等下一次重启宿主才在真机生效；真机表现尚未验证。

## P168：要求入账上游化

要求入账规则的唯一权威是总控每轮提示中的统一工作法工5（`lib\switch\settings-section.js` 的 `settingsSectionText()` 与 `REQUIREMENT_ENTRY_RULE`）；写入口字段、校验与命令用法以 `记账.py add-requirement --help`、`save-requirement --help` 为准。`settings-section.js` 只输出提示文字，不读写 `要求.json` 或任何账本数据。历史测试见 `统一工作法.test.mjs` 与 `设置注入系统提示.test.mjs`。

## P171：验收直接读结果（历史口径，已由 P240 取代）

P171 曾把分级验收第④步定为直接读取员工回执里的检验结果与证据、不要求总控原样复跑同一脚本，并相应调整风险触发。P240 起员工不再手写验收自检/留证脚本或六段回执：检查按发单封存清单由后台自动运行、外部存证并生成六段自动回执，总控读取后台自动证据与自动回执后核对高风险与软判断，最终裁决仍由总控人工做出。P171 节保留为历史记录，现行口径以 P240 节与上方系统提示样例为准。

## P240：自动验收转正（员工免自检与自动收拢启用）

开发工程根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance` 为 `mode:'enforce'`、`autoPending:true`、`notify:true`、`autoVerdict:false`、`rulesRevision:''`（非发布包默认；发布包默认 `mode:'off'`、`notify:false`、`autoPending:false`、`autoVerdict:false`）；配置需重启宿主后生效。启用后新员工任务只交产品代码与产品自身回归测试，不再写验收自检脚本、证据/哈希表、破坏性自证或六段回执；完成只向总控发一句「环节 <编号> 完成」。后台按发单封存清单自动运行 v2 检查、外部存证、生成六段自动回执，并在门槛满足时把环节自动迁到待验收；最终 pass/reject 仍由总控按自动证据人工裁决（`autoVerdict:false` 保持关闭）。升级与人工裁决口径以总控提示工1为准（仅人工项或软判断导致的 needs_human 不算升级；证据缺失、哈希/封存不符、检查失败/超限与高风险仍升级），不在此复写。工具 deny/allow、账本写入口、自动清欠/改要求/确认目标仍全部关闭或保持原边界。相关文档：`lib\acceptance\README-自动验收.md`、`README-影子接入.md`、`README-v2.md`、`lib\dispatch\派发事件与短回执.md`、根 `README.md`。

## P247：插件提示自洽与适配提醒可执行化

- **适配提醒带行动指令。** `lib\switch\plugin-contract.js` 的 `adapterPromptText()` 保留关键字段（插件/当前契约/最低支持/项目契约、是否需要适配、适配记录、更新指南入口），并加一段「行动」：未登记时写明「未登记≠无需适配；按契约1只是现在能跑，仍需按指南适配并登记」与最短步骤（备份 → 对齐账本脚本 → 补规则文件与标记 → 验证 → `记账.py set-adapter` 登记），并写明需改规则/脚本时当场列将改文件与命令给用户确认；低于最低支持、项目契约高于插件、兼容模式各给对应动作与后果。`needsAdaptation` 与 `showPrompt` 同口径（越界或未登记为「是」）。员工窗、商讨窗、普通窗仍不出现，已登记到当前契约仍无提示。
- **统一工作法固定条（P270 移除）。** P247 曾在 `lib\switch\settings-section.js` 的工1–工6之后加一条不编号的「插件适配提醒即待办」固定条，缺省 14 行、技能开关打开 15 行。P270 起该固定条移出常驻提示：正常契约下整段不出现；需要适配或契约越界时，仍由 `lib\switch\adapter-section.js` 按需输出完整提醒、最短步骤与用户确认边界，处理要求不丢失；块头仍称工1–工6，缺省 13 行、技能开关打开 14 行。
- **自动回执免自检口径（G216）。** `lib\dispatch\index.js` 的员工窗收工自动回执先记收工提醒与收工事件；末条助手消息识别到 `回执.md` 路径才按原格式投递，识别不到时不发「回执：未识别」，只落一行 `receipt-skipped`（`reason=no-receipt-file`，写明无回执文件/免自检新口径）。员工窗判识、节流、总开关、收件人解析与有回执路径时的正文不变；详见 `lib\dispatch\README.md` 与 `lib\dispatch\派发事件与短回执.md`。

## P185：流程减负 A（规则去重、短回执、快速分诊与只读探查、派发/验收合成事件）

- **规则一处权威（P13 收口）。** 发单判断标准与工1–工6 只写在 `lib\switch\settings-section.js` 的总控提示（`settingsSectionText()` 与 `orchestratorRulesText()`）；根 `AGENTS.md` 只留共用规则与指针；员工/探查规则（员1–员10、探1–探8）只在员工窗 cwd 下的 `员工资料\AGENTS.md`；工具速查唯一来源 `lib\common\工具速查.js`；探查发单摘要唯一来源 `lib\common\探查摘要.js`。`lib\dispatch` 的说明/schema、`记账.py` 门禁与 README 只写机械约束与引用，不再复制判断标准。`账本\规则模板.md`、`账本\规则模板-员工.md` 与发布源两份模板由生成脚本按源文件生成。
- **快速分诊与只读探查。** 工2 只消费 `lib\common\探查摘要.js`（探3八项 + 权限/回执摘要）；完整探查规则见 `员工资料\AGENTS.md` 探1–探8。示例模板见 `lib\dispatch\只读探查发单模板.md`，实现与故障排查见 `lib\dispatch\派发事件与短回执.md`。
- **写工具短回执。** 候选 `记账.py` 的常用写命令成功输出压成单行变化摘要（保留 `记要求：R#`、`改要求：R#`、`已迁：`、`退回：`、`记窗：`、`登记：` 等首行可解析前缀），带改了哪些 ID 与下一步；失败由 `refuse()` 补修法一行；写命令加 `--json` 输出 `{ok, command, ids, summary}`，退出码不变。`show --id`、`list-requirements`（含 `--json`）等只读查询保持完整输出。P194 起唯一发送工具 `dispatch` 用 `targets` 同轮一次给齐 new/session/混合批，`report_progress` 返回形状不变；员工只可发单条 `kind:'session'` 回本项目总控。
- **合成事件（仅总控）。** `lib\dispatch\flow.js` 实现 `dispatch_stage` 与 `accept_stage`，只在根 `cordis.patch.yml` 的 `dsh-dispatch.config.dispatchEvent/acceptEvent` 显式为 `true` 时注册；`dispatchEvent` 默认 `true`（`dispatch_stage` 标准单入口），`acceptEvent` 默认 `false`，`dispatchEvent:false` 时关闭 `dispatch_stage`，走 `记账.py reserve-stage` + `dispatch` 两步。派发事件：全量校验身份/字段/部分/编号/并行槽后，写发单→占号（事件流水）→开窗→`记账.py attach` 登记→投递启动指令；同 `requestId` 同载荷重放返回原结果或从未完成步骤续跑，不重复开窗/占号；任一步失败返回已完成/待完成清单且不报已发；目标账本未上线时按兼容口径处理、不编造目标 id。验收事件：全量校验身份/待验收状态/裁决/回执 SHA256/挂账与要求引用/状态机，失败整组零写；通过后经 `记账.py` 依次写状态（reject 只经既有 `reject`）、结论 D 条、点名挂账与要求变更，再调生成器刷新派生；`rejectionReason` 以 `退回说明` 原话、`evidence` 以 `证据`（规范化路径、给出哈希、实测哈希、哈希一致）留存进该验收事件记录、流水首行与返回结果；同 `requestId` 重放不重复记账；同环节已落账换请求或改内容拒绝为冲突；派生失败返回「账本已落、待刷新」，重放只重刷派生；不自动清未点名欠账、不自动确认目标、不实施 04 方案的目标完成/自动停用/恢复守卫。明细可用 `op:"event"` + `requestId` 只读查 `账本\流程事件.json`，同样只允许本项目当前总控，关闭或非总控返回结构化拒绝且不返回事件数据。
- **测试与影子验收。** `lib\dispatch\tests\流程事件.test.mjs` 用临时工程、临时登记表与注入的假后端覆盖成功/幂等/校验零副作用/部分失败续跑/权限/配置开关；`P16_派发单入口默认.test.mjs` 在临时影子工程与临时配置下覆盖默认单入口、失败续跑、`dispatchEvent:false` 两步与标题带号入口。真实设置、真实账本与员工工具面未改；真机启用与重启验证留待总控验收后。

## P16：派发单入口默认启用（`dispatch_stage`）

- **入口与开关。** 根 `cordis.patch.yml` 的 `dsh-dispatch.config.dispatchEvent` 默认 `true`；`acceptEvent`/`goalEvent` 仍 `false`。总控派新单的入口是 `dispatch_stage`（`content` 六字段，一次完成自动分配编号→写发单→开窗→登记→投递；`requestId` 幂等、失败按事件流水续跑）；`记账.py reserve-stage` + `dispatch` 与标题带号入口可用；`dispatchEvent:false` 时走两步路径。`P270_提示字符基线.json` 由 `P270_基线更新.mjs` 重生成。
- **提示与速查同步。** `lib\switch\settings-section.js` 的“环节编号”与“开窗与派发”两行、`lib\common\工具速查.js` 总控块把 `dispatch_stage` 写成单入口，并写清 `dispatchEvent:false` 时走 `reserve-stage` + `dispatch` 两步、`accept_stage`/`goal_event` 缺省关闭。
- **权限边界不变。** `preset-worker`/`preset-explorer`/`preset-discuss` 的 deny 仍摘除 `dispatch_stage`/`accept_stage`；总控预设 9 个白名单精确名字不变；执行时仍只允许本项目总控。未改 `记账.py`、白名单集合、发布源、根账本、AGENTS 或模板。
- **隔离验证先行。** `lib\dispatch\tests\P16_派发单入口默认.test.mjs` 先在临时影子工程、临时配置 `dispatchEvent:true` 与假宿主下验证端到端、幂等、失败续跑、目标告警/严格开关、`dispatchEvent:false` 两步与标题带号入口；通过后才翻根配置默认并复跑全量。真机首单由总控在安装批次实测。
- **文档同步。** `lib\dispatch\README.md`、`派发事件与短回执.md`、`只读探查发单模板.md`、根 `README.md`/`README.en.md` 写明单入口、两步入口、配置开关；`发布完整性清单.json` 由发布完整性检查脚本 `--write` 更新后 `--check`。

## 要求与口径核心块进系统提示（P160）

> **已被 R27（P211）替代的历史口径，保留备查：** 下面 P160（以及 P186/P195 节里的要求清单部分）的「只给总控 / 读 `要求` 全文与展示字段 / 1500 字预算截断 / 还有 N 条未列入」自 P211 起只在**迁移门控未通过时**作为旧总控路径整体保留；全部生效要求补齐合法 `短规则` 与 `受众` 后自动改走按窗口受众只读短规则的新路径，见本文末尾「P211：要求注入按受众与短规则（R27）」。目标块口径（P186/P195）仍按原样保留。

总控窗每一轮的系统提示多一段〔要求与口径｜核心块〕（`name: command-deck:requirements`、`order: 9001`、`interpolate: false`）。段名与顺序由 `lib\switch\requirements-section.js` 的 `REQUIREMENTS_SECTION_NAME` / `REQUIREMENTS_SECTION_ORDER` 固定，`lib\switch\index.js` 的 `apply()` 在 `agent/created` 里调用 `registerRequirementsSection(ctx, { registryFile })`；注册落在该 agent 自己的作用域，随窗销毁。

**数据从哪来。** 只读本工程账本同级的 `要求.json`（与 `记账.py list-requirements --json` 同一份数据）；不读旧 `决策.json` 的 D 条，不创建、不修改 `要求.json`。P305 起登记表、账本、`要求.json` 由装配内共享 `PromptContext` 懒加载、同装配复用；P298/P305 起 `要求.json` 缺失/损坏不再静默当空表：身份可确认时对受影响受众给一行中性缺口提示（总控可带路径与修复提示，员工/商讨不泄露总控原文与路径），空数组仍为可读空表。

**只给总控。** 身份沿用 `index.js` 的 `projectOf` 与 `roleOf`：只有账本 `总控.sessionId === 本会话` 的窗有文字；员工窗、商讨窗、普通窗、无项目、拿不到 systemPrompt 或 `ctx.inject` / `ctx.on` 一律空串，不留标题、提醒或空行。

**清单口径（D162 / D165）。**

- 筛选：只列 `状态=生效`；`停用`、`已被取代` 不列。筛选只看状态。`范围`、`到期` 这一版只原样展示在条目里，不做机器筛选。
- 排序：按强度 `必须` → `应当` → `可以`，同强度按 `R#` 的编号数字升序（R2 在 R10 前）。
- 条目：每条带 `R#`、`强度`、`要求` 正文原样（不改写、不摘要、不替用户收窄）；非空的 `代价`、`用在哪`、`范围`、`到期` 跟在所属条目后面，空值不写。格式形如：

```text
- [必须] R12｜要求：<正文原样>｜代价：…｜用在哪：…｜范围：…｜到期：…
```

**篇幅与截断。** 预算常量是 `REQUIREMENTS_SECTION_BUDGET = 1500` 字，只计标题与提醒句之间的清单正文（含条目前缀、分隔符；发生截断时也含末尾的未列入提示），标题与提醒句不计。按排序顺序逐条装入，装不下就从低强度尾部截断：先保 `必须`，再保 `应当`，最后 `可以`；截断时清单末尾（提醒句之前）写 `还有N条未列入，看全量`，N 是未列入的生效要求条数，这条提示本身也计入 1500 字预算。清单之后固定一行提醒：`收尾前判断一次，拿不准就记，记了说明编号`。测试夹具用 100 条长要求实测：正文合计 1426 字，列入 14 条（必须 3 / 应当 2 / 可以 9），未列入 86 条。

**对外可测。** 模块导出 `requirementsSectionText({ role, requirements })`（纯函数，非 `orchestrator` 或没有生效要求返回空串）、`requirementsSectionFor(context, sessionId, cwd)`（整链路）与 `registerRequirementsSection(ctx, context)`，以及上面的名字 / 顺序 / 标题 / 提醒 / 预算常量；单测在 `lib\switch\tests\要求口径注入.test.mjs`，全部用临时影子工程，不读写真实账本。

## 侧栏隐藏名单（P152：全机并集）

`GET /api/p9-worker-sessions` 回的名单口径是**全机一份**：登记表 `指挥项目.json` 里**每个**工程账本的 `环节[].员工窗口` 并集（去重，按首次出现顺序），再减去**所有**账本的 `总控.sessionId`——任何一本账里升成总控的会话都从名单里剔掉，那行照旧看得见。不是「当前会话所在那个工程」的一本账：设置 `hideWorkerRows` 本身就是全机一份，「员工窗在侧栏隐藏」没有「只在本工程隐藏」的说法，换工作区、换会话都不该让名单缩小。

- 单本账读不到（不存在 / 坏 JSON）只跳过它，其余工程照常出名单；登记表整体读不到才回空名单 + `notice`。
- 每本账按「账本路径 + mtime + size」缓存，文件没变不重读（客户端 5 秒拉一轮，最长的那本账 70 KB）。
- `?sessionId=` 照旧收下，但不参与取数；回包字段不变（`ids` / `count` / `groups` / `sources` / `generatedAt`），其中 `sources.账本` 是这一轮读到几本账。

## 名单只装真正的员工窗（P155：按身份过滤）

账本里登记的 `环节[].员工窗口` 不全是员工窗：总控窗（`standard`）和商讨窗（`discuss` / `cordis`）也会被登记进去。名单多装一条，那扇窗在侧栏里就整行消失，用户打不开。所以候选先过一道身份闸。P317 起口径接到共享 `lib\common\window-identity.js` 的 `isEmployeePreset`：`worker` / `worker-builder` / `worker-analyst` / `worker-auditor` 等 `worker*` 与只读探查窗 `explorer` 都算员工窗进隐藏名单；`standard` / `discuss` / `cordis` / 未知预设 / 空值一律不进名单。

- **身份从哪读。** 先问宿主会话服务：`ctx.get('sessions')` 的 `get(id)` 回活会话对象，取 `header.agentPreset`（正在跑的窗，最新值）。问不到再读落盘会话头：`<DSH_HOME>\sessions\<组>\<id>\session.v4.jsonl.zstd` 的第一帧（zstd 只解头部这一帧，`finishFlush: ZSTD_e_flush`），取第一行 JSON 的 `agentPreset`。两级都按「路径 + mtime + size」缓存，客户端 5 秒拉一轮不会反复解压。
- **读不到身份就不藏。** 会话目录还没落盘、只写了一部分、文件坏了，一律当「不是员工窗」放行——宁可让一行露在侧栏，也不误藏用户要用的窗。`sources.读不到身份` 报这一轮有几条候选因此放行，`sources.非员工` 报有几条有身份但不是员工预设（`isEmployeePreset` 之外）。
- **groups 跟过滤后的名单走。** `groups` 是各工作区被藏的窗数，只在过滤后的 `ids` 上统计，所以「组头写 12 条、实际只藏 10 条」这种对不上不会出现。
- **口径来源。** 身份只认 `agentPreset`，不认环节名、不认会话标题后缀——环节名是派单时写的，总控窗也常常带环节名。

## 侧栏溢出按钮：数字按还没渲染的非员工会话算（P157 更新 P117/P118 口径）

宿主侧栏每组默认只渲染前 5 条会话（`SESSION_WATERMARK_BASE=5`），其余藏在宿主自己画的 `button[data-row-key="overflow:<分组键>"]` 后面，文案是「展开其余 {n} 个会话」，其中的 n 是这一组还没渲染的总行数（含员工窗）。点一次宿主按钮水位加 5；当剩余行数不超过 5 时一次展开到全部，按钮变成「收起」、`aria-expanded="true"`。

- **按钮上的数字 = 该组还没渲染出来的非员工会话数。** 算法：宿主原文的 n − 该组尚未渲染的员工窗数；尚未渲染的员工窗数 = 服务端随名单回来的 `groups[组]`（整组被藏员工窗数）− 页面上已经渲染且被隐藏名单藏掉的行数（不小于 0）。除第一段数字外，宿主句子一个字不动。
- **按钮不因藏了员工窗而消失。** 只要算出来的数字大于 0，按钮保持可见；数字为 0（剩下的没渲染行全是员工窗，点开也看不到新的非员工）才把按钮收起来，并把文案还原成宿主原文，不留「0 个会话」。
- **被藏员工窗占掉的水位线名额要补回来。** 插件按组数当前已渲染且可见的非员工行数，目标是 `min(5, 该组非员工总数)`；不够、且确实藏掉了已渲染员工窗、还有非员工没渲染时，自动替用户点宿主自己的按钮（一次同步最多点一颗，由宿主自己推进水位）。宿主重渲染后观察器再算，直到露出默认一屏或全部露完。同一按钮同一状态（宿主原文 + 已渲染行数 + 已藏行数）只点一次，所以反复刷新、宿主同态重渲染、观察器重触发都不会来回点。
- **开关关掉就什么都不做。** `hideWorkerRows=false` 时不改任何文案、不点按钮、不动任何行，隐藏样式清空，宿主原样。
- **旧口径为什么错。** P117/P118 在宿主算好的 hiddenCount 上直接减被藏行数（先是页面已渲染的被藏行，后是整组 `groups` 数），减到 0 就把按钮藏掉；但宿主的水位线名额仍被那些 `display:none` 的员工窗占着——前 5 个名额里 3 个是员工窗时，可见的非员工只剩 2 条，按钮又被算没，用户再也展不开。例如「展开其余 30 个会话」减整组 26 得 4，点一次后 hiddenCount 25 再减 26 归零，按钮消失。根因是拿「整组被藏数」去减「尚未渲染总数」，把已经渲染和还没渲染的员工窗混为一谈；新口径只减尚未渲染的员工窗，并按可见非员工数补位。
- **诊断口。** `window.__dshHideWorkers.overflow` 给出 `{ buttons, patched, hidden, groups, autoClicks }`：找到几颗溢出按钮、这一轮改写了几颗、收起了几颗、服务端分组数有几组、这一轮替用户补位点了几次宿主按钮。

## 收工提醒卡片

员工窗收工时右下角弹一张卡，数据来自 `GET /api/p9-worker-idle`，条目形如 `{ seq, at, sessionId, stage, project }`。

- `stage` 是环节名（会话标题去掉旧版 `〔dispatch〕` 前缀；P317 起新标题不再带该前缀，解析端继续兼容旧标题）。
- `project` 是这扇窗的派活项目名：账本 `环节[].员工窗口` 登记它的那个项目优先，没登记才按会话 cwd 命中的项目；定不出来就是空串。
- 卡片从上到下：项目行（12px 次要色，「项目：<项目名>」）／标题行（14px 600，「<环节> 收工」）／副行（「员工窗已回执」）／按钮行（「关闭」「打开对话」）。
- 条目没有 `project` 或它是空串时，项目行整行不画，卡片与只有环节名时一样高。
- 文案在 `TEXT.zh` / `TEXT.en` 的 `toast_stage`（标题）与 `toast_stage_project`（项目行），代码里不拼中文。

## Git 管理设置与只读状态（P177 / G-1）

第一版 Git 管理的第一步，只做设置四键、校验、只读状态、受管目录只读候选检测与设置页里的「Git 管理」分组；不初始化仓库、不暂存、不提交、不推送、不切分支、不改 hooks、不写 `Git记录.json`。仓库初始化与验收点提交留给后续环节。

### 设置四键（与其它设置同文件）

| 键 | 缺省 | 读侧归整 | 写侧约束 |
| --- | --- | --- | --- |
| `gitEnabled` | `false` | 非布尔按 `false` | 只认布尔；启用时至少一条受管路径并全部通过校验 |
| `gitManagedPaths` | `[]` | 只留非空字符串、反斜杠换 `/`、去重 | 只认字符串数组；规范成 `/` 分隔的相对目录写回 |
| `gitMode` | `"acceptance"` | 一律读成 `"acceptance"` | 只接受 `"acceptance"`；`"worktree"` 等一律拒绝写入 |
| `gitAutoPush` | `false` | 一律读成 `false`（文件里手写 `true` 也不生效） | 写入 `true` 明确拒绝；任何一次写回磁盘都是 `false`，界面只显示「关（第一版不提供开启）」 |

- 其它已知设置、模型三项与文件里的未知键原样保留；坏文件/缺字段走安全默认；读设置不写文件。
- `gitEnabled=false` 时路径可不填；若仍传了非空路径，只做字面校验（空串、绝对路径、盘符/UNC、`..`、工程根本身、受保护目录一律拒绝），不跑 git。
- 写设置仍是读-改-写 + 原子替换 + 写后复核；校验失败或原子写失败时原文件一个字节都不变。
- P202 起 `op=settings` 允许本项目内总控窗与普通窗调用（员工窗只读、未登记目录拒绝）；Git 非法值分别返回 `p9/bad-request`（类型/模式/自动推送）或 `p9/git-invalid`（路径/仓库资格）或 `p9/git-unavailable`，设置不落盘。

### 受管路径与仓库资格（只读校验）

校验逻辑在同目录 `git-settings.js`（纯逻辑 + 只读探测），`index.js` 转出供自测与后续 G-2 共用同一口径。

1. 路径必须相对工程根、解析后仍在工程根内；规范成 `/` 分隔后保存。拒绝空串、绝对路径（盘符、UNC、前导 `/` 或 `\`）、含 `..`、工程根本身（`.`）、文件、不存在目录。
2. 拒绝把工程根下的 `账本`、`总控`、`员工资料`、`归档`、`.git` 及其内部路径列为受管目录；大小写、尾点/尾空格、`./` 前缀与联接点/符号链接真实落点都按归一后的名字比较。嵌套的同名普通目录（如 `plain/账本`）不是工程根受保护目录。
3. 真实路径经 `realpath` 复核：符号链接/联接点逃出工程根按 `symlink-escape` 拒绝；指向受保护目录同样拒绝。
4. 启用时先用 `git --version` 判可用与版本（最低 2.28.0）：不存在、启动失败、版本过旧都给中文原因并拒绝写设置。
5. 每条受管路径交给 `git rev-parse --show-toplevel` 查仓库归属：多条必须同根；不同仓库列出冲突路径（`multi-repo`）；有仓与无仓混用拒绝（`mixed-repo`）；全都无仓时只有恰好一条可保留给后续初始化（`needsInit=true`），多条无仓拒绝并提示「放进同一个仓库，或一次只启用一个目录」，不向父目录/家目录建仓。
6. 检测到子模块（真子模块工作树 superproject 非空、仓库或受管目录内 `.gitmodules`、index 里 `160000` gitlink）、Git LFS 指针文件、裸仓库、损坏/不可读仓库，一律拒绝并说明「第一版只管理普通文件仓库」，不静默降级。
7. 校验失败 `writeSettings` 抛带 `code` 的中文错误，原设置文件字节不变；成功才把规范路径写回。

### 只读状态 `op=git-status`

- 协议：`POST /api/p9-switch`，`payload = { op: 'git-status', sessionId }`；回 `{ ok:true, value }`。总控（按账本认，cwd 缺失也认）与已登记项目的普通窗/未登记目录的普通窗可读；员工窗一律 `p9/read-only`，既不是总控也没有 cwd 的会话 `p9/no-cwd`。P202 设置页只在可写且 `gitEnabled` 开着时自动探测一次，保存成功后再探一次。
- 总开关关闭：`value.state='disabled'`、`text='未启用'`、`repo=null`，**不启动任何 git 进程**；`op=get` / `op=queue` / `op=settings` 的关闭保存也都不跑 git。
- 启用：只调用只读子命令 `--version`、`rev-parse`、`ls-files`、`status`，参数数组经 `spawnSync(gitBin, args, { shell:false })`，带 `--no-optional-locks` 与 `GIT_OPTIONAL_LOCKS=0`（`git status` 不刷新 `.git/index`），不拼 shell、不改全局配置。
- `value.state`：`disabled`（未启用）/ `git-unavailable`（Git 不可用或过旧）/ `no-repo`（未找到仓库，带 `hint` 说明可在唯一受管目录内新建仓库，只读不创建）/ `invalid`（手改配置非法、损坏仓库等，`text` 给出原因）/ `ready`（`text` 形如 `仓库：<目录名> · 分支：<branch> · HEAD：<短哈希>`，`worktreeText` 为 `工作区：干净` 或 `工作区：有未提交改动`，`repo` 含 `name/root/branch/head/hasCommit/dirty`）。无提交的新仓库分支取 HEAD 文件、短哈希显示「尚无提交」；分离头指针标「（分离头指针）」。
- 状态只读：不初始化、不切分支、不暂存、不提交、不改 hooks、不写 `Git记录.json` 或任何设置；探测前后临时仓库（含 `.git/index` 与工作区）哈希一致。

### 受管目录只读候选检测（`op=git-scan` 与 `scanGitCandidates`）

- 检测逻辑在 `git-settings.js` 的 `scanGitCandidates`（纯函数式参数 + 只读文件系统扫描，`index.js` 转出供自测）。从工程根向下最多 5 层找“可纳管目录”：目录内含工程标记文件（`package.json`、`pyproject.toml`、`Cargo.toml`、`go.mod`、`pom.xml`、`build.gradle`、`build.gradle.kts`、`settings.gradle`、`settings.gradle.kts`、`composer.json`、`Gemfile`、`mix.exs`、`pubspec.yaml`），或目录自身是 Git 工作树根（含 `.git` 文件/目录）。命中候选后不再向内部找，只保留最外层；结果按相对路径字典序稳定排序。
- 跳过：工程根自身、隐藏目录、`node_modules`、任意路径段为 `账本/总控/员工资料/归档/.git` 的目录、符号链接/联接点（不跟随）、权限读不到的目录；路径经 `canonicalManagedPath` 与 `validateManagedPaths` 同口径复核，工程外路径与受保护目录不会成为候选。深度/候选数/扫描目录数均有上限（缺省 `5 / 50 / 2000`），超限返回 `truncated=true` 与 `truncatedReasons`（`depth` / `candidates` / `directories`），不抛异常。
- 每个候选返回 `path`（相对工程根、`/` 分隔）、`markers`、`hasGit`、`evidence`、`inGitRepo`、`repoRoot`、`repoName`、`repoStatus`（`repo` / `none` / `bare` / `unreadable` / `git-failed`）；仓库归属沿用 `classifyEntry` 的只读 `git rev-parse`。无候选时给 `message` 中文提示。
- 协议：`POST /api/p9-switch`，`payload = { op:'git-scan', sessionId }`；回 `{ ok:true, value:{ ok, candidates, truncated, truncatedReasons, scannedDirs, limits, message } }`。身份与错误口径同 `op=git-status`：总控（cwd 缺失凭账本）与普通窗/未登记目录可读，员工窗 `p9/read-only`，无 cwd 且非总控 `p9/no-cwd`。`op=git-scan` 只读：不写设置/账本/登记表/仓库，只跑 `git rev-parse`，不执行任何 Git 写子命令。

### 常驻设置页的「Git 管理」分组（P202 更新）

- 在常驻 DSH 设置页里作为独立分组直接可见；接管确认框/交出确认框只保留按钮与一句后果，不再出现任何 Git 控件或设置行。
- 分组内依次是：`启用 Git 管理`（原生 `Switch`，`role=switch`）；`检测到的候选目录` 列表（每项显示相对路径、命中标记/`.git` 证据与仓库状态，可勾选）；`重新检测` 按钮；检测中/无候选/失败的中文状态提示；多候选时提示「首次只选一个，记录基线后可在同一仓库里再加」；错误就地显示（`role=alert`）；`模式：验收点提交（当前）` 与 `自动推送：关（第一版不提供开启）`（只读原生 `Tag`，无可用输入控件）；只读状态行（`role=status`，`data-state` 同服务端状态）。
- 预选规则：已有保存的 `gitManagedPaths` 时按保存值勾选；否则恰有一个候选时自动勾选；多个候选时不猜、不自动全选。主路径不需要手输路径；`手动填写（高级）` 收在默认不展开的折叠区，保留原来的 `受管目录（相对工程根，每行一条）` 多行输入与全部校验提示。接管面板的 Git 分组共用同一套选择器、预选与文案。
- 页面边改边做客户端字面校验（与服务端同一套规则）；启用但没选/没填路径、绝对路径、`..`、工程根本身、受保护目录都会就地报错、保存按钮禁用，点保存也不发 `settings` / `takeover`。服务端校验失败（路径不存在、多仓、子模块、Git 不可用、多条无仓路径等）时页面保留草稿（含已勾选状态）并就地显示「设置没写成：<原因>」，设置文件一个字节不变。
- 保存只发 `op=settings`，载荷的 `gitMode` 固定 `acceptance`、`gitAutoPush` 固定 `false`，旧设置与未知键原样保留；普通窗可直接保存 Git 设置，不需要先接管。首次基线仍只允许总控确认：只有总控窗在 Git 已保存启用且探测提示可初始化时显示基线按钮，内层确认后按 `settings → git-baseline(confirm:true)` 执行；普通窗只显示「首次基线需要在总控窗确认」的提示。
- 只读探测与候选检测时机：页面加载且已保存 `gitEnabled=true` 时各发 1 次 `op=git-status` 与 `op=git-scan`；本地勾掉启用立刻显示「未启用」且不再探测/检测；重新勾上再各发一次；保存成功后按新设置再探；点「重新检测」只多发一次 `op=git-scan`。未启用、加载中、只读窗、只读 `op=get` / `op=queue` 都不发 `git-status` / `git-scan`，也不跑 git 进程。

### 自测

`lib\switch\tests\` 下新增隔离测试（全部只用系统临时目录与新建临时 git 仓库）：

- `Git设置四键.test.mjs`：缺省/老文件/坏文件、读侧归整、写回与未知键保留、原子写失败不坏原文件、类型/模式/自动推送强约束、启用至少一条、关闭零 git 进程、op=get/op=settings 协议（普通窗写入权限由 `设置写权限.test.mjs` 覆盖）。
- `Git受管路径与仓库校验.test.mjs`：路径矩阵逐项期望与实际原因、符号链接/联接点逃逸、受保护前缀与大小写/尾点/尾空格绕过、同仓/多仓/无仓/混合、子模块三种形态、LFS 指针、裸仓库、损坏仓库、Git 不存在/过旧、只读命令日志、仓库哈希对照、非法路径不写设置。
- `Git只读状态.test.mjs`：关闭零进程、干净/脏/无提交/另分支/分离头指针、无仓与提示、Git 不可用/过旧、员工拒绝与普通窗可读、损坏仓库、全链路只读与快照对照。
- `Git设置面板.test.mjs`（P202 更新）：常驻设置页 Git 分组控件与只读 Tag、未启用零探测、已启用探测一次、勾掉零新增/重开再探、未保存离页零写入、各类非法输入就地报错不提交、合法保存规范化写盘且旧设置保留、服务端校验失败就地显示、交出确认框无设置项。
- `Git候选目录检测.test.mjs`：候选识别（单/多/嵌套去重/本工程样例结构）、受保护目录与隐藏目录/`node_modules`、深度/数量/目录数上限与截断标记、符号链接/联接点逃逸、无候选与非法工程根、`op=git-scan` 身份（员工拒绝/普通窗与总控可读/未登记 cwd/无关会话 no-cwd）与只读（不写设置、账本、仓库，git 日志仅 rev-parse）。
- `Git候选目录界面.test.mjs`：未启用零 `git-scan` 请求、开启后自动检测、候选列表/证据/仓库状态、保存值预选、单候选自动勾选并直接保存写入 `gitManagedPaths`、多候选不猜并提示、重新检测按钮、折叠手动填写仍走原校验、多选无仓被服务端拒绝且不写设置、接管面板同一选择器。
- 工具 `git测试工具.mjs`：临时目录/隔离 Git 全局配置的夹具、命令日志记录器与只读白名单断言、目录树哈希。

### P182 / G-2 接入（只做 Git 相关最小改动）

- `op=git-status` 在原有只读探测上补 `initialized`（是否存在 `账本/Git记录.json`）、`baseline` 与环节摘要；不创建记录。
- 新增只读 `op=git-baseline-preview`：本项目非员工窗在设置页可看将初始化目录、将纳入文件数、受管脏清单与不纳管内容；不写仓库/记录。
- 新增 `op=git-baseline`：只允许账本当前总控、cwd 命中登记项目、Git 已启用且 `confirm===true`；已有受管脏改动还必须 `includeDirty===true`。由 `lib/git/engine.js` 的同一 `initializeBaseline` 执行，取消/未确认无 init/commit/记录。
- 常驻设置页在 Git 已启用且状态为 `no-repo` 或未记首次基线时，总控窗显示「创建仓库并记录基线…」/「记录首次基线…」；点击先取只读清单，出现内层确认框（`data-p9-git-confirm`）。取消只关确认框；再次点确认才保存设置并执行 `settings → git-baseline(confirm:true)`（P202 起不经过 takeover）。已有受管脏改动时确认按钮默认禁用，必须勾选「把这些受管改动一起记作基线」。
- `lib/switch/package.json` 的 `files` 补 `"git-settings.js"`（G177 发布清单）；其它既有设置语义不变。详见 `lib/git/README.md`。

## P186：常驻要求与目标注入

> P211 起：迁移门控通过后要求清单改为按窗口受众只读短规则（见文末 P211 节）；本节是 P186 时的口径，保留历史。

- `lib/switch/requirements-section.js` 的 `requirementsSectionText(input)` 新增可选 `input.goals`（来自同目录 `目标树.json` 的已确认节点）；仍只给 `role=orchestrator` 文字，其余为空串。不传 `goals` 时输出与 P160 口径逐字一致。
- 生效目标块：只列 `status=active` 的目标，按派生层级编号；最多 5 条，每条给层级编号、短标题、短验收口径（`验收口径` 字段，截短）与最多一句 30 字原话锚点；整块预算 600 字（`GOALS_SECTION_BUDGET`，约 500–600 汉字），超出或多于 5 条写明「另有N个生效目标，按目标ID查」。完成、放弃、调整、候选目标与长备注不默认注入。
- 要求仍只列 `状态=生效`：自动停用（停用来源=关联对象结束）、手工停用、已被取代均不出现；原文与既有预算（1500 字）不变，真实 R15 的 325 字正文不被单条截断。
- `requirementsSectionFor` 每装配经共享 `PromptContext` 读 `要求.json` 与（仅总控）`目标树.json`，落账后下一装配自动反映；读取不创建任何文件。

## P195：目标可完成提醒（只在有候选时注入）

> P211 起：迁移门控通过后，要求清单按窗口受众只读短规则、总控保留本节目标块、员工/商讨窗不注入目标块（见文末 P211 节）；本节「仍只给 role=orchestrator」等要求注入表述保留为 P195 时的历史口径。

- **口径（与全景 `awaitingCompletionRecord` 相同）。** 只算 `source=confirmed`、`status=active` 的目标；直接环节是 `stageIds` 中确实存在于同目录 `账本.json` 的 `环节` 数组的项（同 id 首个有效条目、去重、去空白，非对象条目跳过）。`total>0` 且所有直接环节状态为 `pass` 或 `作废` 才算 `allEnded` / 可完成待登记候选；只有 `pass` 计 `passed`，`已发`/`进行中` 计 `running`，`待验收` 计 `pendingAcceptance`，`pass`/`作废` 都计 `closed`。`achieved/abandoned/adjusted`、候选来源、空 `stageIds`、关联 id 全部不在账本都不提示。`goalCompletionProjection(goal, ledger)` 与 `goalCompletionCandidates(goals, ledger)` 是只读纯函数；定向测试用同一份 fixture 直接调用全景 `buildProjectBundle`，逐字段对照 `projection`，不改 `lib/board`。
- **只加条件式短提醒。** 无候选（含不传 `ledger`、账本 `环节` 缺失/坏形状）时 `goalsSectionText` / `requirementsSectionText` / `requirementsSectionFor` 与 P186 逐字一致，不新增常驻规则句，`settings-section.js` 不变。有候选时只在目标块最前加 `【目标可完成待登记】…`：固定指引说明直接环节结束只表示可核对，程序不自动达成；核对验收口径与交付物，达标后用 `记账.py goal-event --动作 完成 --id <稳定id> --来源 总控 --依据 <依据>` 登记完成，未达标不要登记，按规则调整或放弃。每个具名候选一行：显示编号、短标题、稳定内部 id（`goal-…`，不是显示编号）、`直接环节N，已结束N`。这里只生成文字，不调用 `goal-event`、不改目标状态或任何账本文件。
- **顺序、上限与预算。** 候选按目标树既有展示顺序排在普通生效目标行之前，最多具名 3 个；其余用一句「另有N个目标可完成待登记，按ID查」。`GOALS_SECTION_BUDGET` 仍为 600 字（含标题与提醒句的整个目标块，按 Unicode 字符数），没有新增预算。候选行只截短标题，不截稳定 id、统计或指引；若病态超长 id 放不下，就少具名并把余量计入省略句，绝不留下半句。具名候选不再重复写成普通行；其余 `active` 目标仍用 P186 的普通行格式与顺序（最多 5 行），预算不够时先从普通行尾部让位并如实报「另有M个生效目标，按目标ID查」，提醒整段不参与截断。要求清单仍独立按原排序与 1500 字预算。
- **身份、现算与降级。** 仍只给总控读者；员工、商讨、普通、未登记 cwd、空 session 全为空串。P305 起 `requirementsSectionFor` 复用装配内 `PromptContext.identity()` 与账本快照（同装配身份/账本只读一次，下一装配从磁盘现读），不保留跨装配缓存；员工/商讨窗只加载 `要求.json`（不加载目标树/计划/挂账/设置），目标/任务条在目标上下文未知时保守保留（`scope-unconfirmed`）。可读账本但 `环节` 缺失/非数组/条目坏时按无候选处理，要求与普通目标块照旧；账本文件缺失或坏 JSON 时无法确认身份，只给简短中性缺口说明（如 `账本.json 损坏`）并记入诊断，不输出任何规则原文、不抛、不创建文件；坏目标树同样不抛。

## P204：工1 凭据登记补入统一工作法

- **上游口径。** 按 D226，自 P199 起总控每次验收后要用 `记账.py set-evidence` 登记该环节的发单、回执、验收判定。P204 把这条写进 `lib\switch\settings-section.js` 的 `settingsSectionText()`，排在工1 分级验收四步、工1 风险触发之后，作为工1 的第三条子行；不靠总控记忆，也不改工2–工6 与并行行。P270 后位于工1分级验收与工1风险与裁决之后。
- **原句位置。** 工1凭据登记子行只在 `lib\switch\settings-section.js` 的 `settingsSectionText()` 维护（`EVIDENCE_REGISTRATION_RULE`），只在 `role=orchestrator` 时出字；P204 当时整段 13 行，P247 曾为 14 行，P270 移除固定条后回到 13 行。此处不复写原句。
- **测试与文档。** `lib\switch\tests\统一工作法.test.mjs` 保持 13 行与行序断言，覆盖完全接管开/关 × 并行开/关四种组合的凭据登记锚点，并覆盖员工、普通、未登记、空角色仍全空串；`设置注入系统提示.test.mjs` 同步断言。文档以当前提示为准（缺省 13 行）。

## P207：员工技能开关与工具静态裁剪

- **员工预设静态裁剪（只动 `preset-worker`）。** 根 `cordis.patch.yml` 的 `preset-worker` 从 24 项裁到 18 项：移除 `skill-filesystem`（员工窗不再收到 `skill-catalog` 注入）、`tool-skill`、`tool-schedule`、`delegation` 整组、`tool-ask-user`、`present`；persona 删掉过时的「技能目录全量注入（你只看得见本预设带的技能）」及「这些规则对你不适用」清单里的同一项。保留 18 项：`persona`、`agent-instructions`、`time-context`、`tool-bash`、`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`command-goal`（disabled）、`tool-goal`（disabled）、`planning`、`compaction`、`tool-todo`、`tool-web`、`tool-document`、`tool-plugin-manager`（disabled）、`tool-plugin-market`（disabled）、`deny-host-tools`。文件读写/检索、命令、job、web、browser、cua、图片、todo、planning、compaction、document、dispatch、report_progress 保留；`preset-discuss` 仍为原 22 项，一条不放宽。
- **deny 名单与代理通信工具来源。** `deny-host-tools.deny` 原 8 项（`handoff`、`dispatch_stage`、`accept_stage`、`goal_event`、`git_status`、`git_begin`、`git_accept`、`git_rollback`）后追加时间线五件：`timeline_pull`、`timeline_read`、`timeline_reply`、`timeline_tasks`、`timeline_tree`。宿主源码核对：`list_agents`、`send_message`、`wait_agent` 由 `@deepseek-ai/dsh-tool-subagent-control` 注册，`list_subagent_models`（连同 `subagent` / `subagent_fork`）由 `@deepseek-ai/dsh-tool-subagent` 注册，它们都是 `delegation` 组的子插件，整组移除后不再出现在员工工具表，故不另列 deny；时间线五件来自宿主全局装载的 `@deepseek-ai/dsh-timeline`，预设声明管不到，只能进 deny。`dispatch`、`report_progress`、`browser`、`cua`、`read_image`、`load_workspace_dependencies` 都不在 deny 名单里。
- **新设置 `allowWorkerSkills`。** `lib\switch\index.js` 的 `SETTINGS_DEFAULTS` 与 `SETTINGS_KEYS` 增 `allowWorkerSkills`（布尔，缺省 false，与其它设置同住 `%DSH_HOME%\storages\超级智能体-设置.json`）。读取只认布尔 `true`，缺键、坏文件、字符串/数字一律按 false；写入只认布尔，非布尔值抛带 `p9/bad-request` 的拒绝且设置文件一个字节都不写；`op=settings` 的载荷现在共 14 个键。设置页在「指挥与提醒」组执行容量控件之后加原生 `Switch` 行「允许总控按需给员工授权技能」，说明「默认关；打开后总控可在本次发单按名称授权已安装技能，只对本次有效。」；保存、失败就地红字保留草稿可重试、跨窗口同步与员工窗只读禁用都沿用 P202 设置页同一套路径。
- **总控注入随开关变。** `settings-section.js` 的 `settingsSectionFor` 每轮现读同一份设置并传入 `settingsSectionText`。关闭（含缺键/非布尔）时不出现 `skill` 或 `技能` 字样，也不留空标题（P204 时 13 行，P247 起 14 行，P270 起 13 行）；打开时只在「执行容量」行后多一条（P207 时 14 行，P247 起 15 行，P270 起 14 行）：`- 员工技能授权：员工默认无skill；任务确需某项已安装技能时，总控本次发单用dispatch的skills字段按名称授权，仅本次有效；不需要不授权，不得默认全开。` 非总控角色无论开关如何仍返回空串。
- **`dispatch` 的 `skills` 授权（只认总控 + 开关开 + 白名单）。** `targets` 每项（`kind:'new'` 与 `kind:'session'`）可带可选 `skills` 字符串数组，工具参数面新增该字段。后端在任何建会话、占槽、建任务、投递、写日志之前整批校验：调用方必须是当前生效账本登记的总控，设置 `allowWorkerSkills` 必须逐字为 `true`，值必须是数组且每项非空字符串，名字必须命中白名单——每次现扫包内 `lib\presets\技能\<名字>\SKILL.md`（当前只有 `word-doc`，返回其绝对路径）。不满足时整批返回 `{ ok:false, total, succeeded:0, failed:0, queued:0, results:[], error:{ name:'DispatchInputError', code, message } }`：非总控（员工、只读探查、worker 预设窗等）带字段为 `skills_forbidden`，开关关为 `skills_disabled`，类型不对为 `skills_invalid_type`，未知名字/路径穿越为 `skills_unknown`；零会话、零任务、零投递、零日志、零文件改动。通过后只在带 `skills` 的目标本次投递正文末尾追加空行与一段 `〔技能授权｜本次有效〕允许使用：<名字>；入口：<SKILL.md 绝对路径>；用已有读文件工具读`（多个技能各一行，按给出顺序去重；`skills: []` 不追加）；不读取或预装 SKILL.md 内容、不注册技能工具、不改员工权限、不写入任何持久配置。不传 `skills` 的调用（含 `dispatch_stage` 与自动回执）正文、返回形状与旧行为逐字一致。
- **自测与真机边界。** `lib\switch\tests\P207_员工技能开关与注入.test.mjs`（6 条：设置读写校验、注入开/关、逐轮现读、设置页原生开关保存/失败重试/员工只读）、`lib\switch\tests\P207_员工预设静态裁剪.test.mjs`（3 条：worker 18 项与保留清单、deny 13 项与代理通信来源、discuss 22 项不变）、`lib\dispatch\tests\P207_技能授权.test.mjs`（6 条：白名单与不传不变、授权段与不预装内容、关闭/未知/非法类型/非总控拒绝零副作用、员工正常回执不受影响）。受影响旧断言同步为 14 个设置键、worker 与 discuss 新差集。本单只做代码级与文件级验证；重启后员工请求头工具表实际减少、`skill-catalog` 不再注入、设置页新开关真机生效由总控挂账。

## P211：要求注入按受众与短规则（R27）

- **新口径（迁移门控通过后）。** `lib\switch\requirements-section.js` 的 `requirementsSectionText(input)` 先调用 `requirementsGateOf(requirements)`：只看 `状态=生效` 的要求；每条 `短规则` 去首尾空白后非空、按 Unicode 码点计（`Array.from(s).length`，中文、标点、代理对都算 1）≤40 并尽量短（`REQUIREMENT_SHORT_RULE_LIMIT = 40`，P218/R32 起；P217/R31 的 20 上限已被取代），`受众` 为非空数组且元素只可能是 `总控` / `员工` / `商讨窗`（`REQUIREMENT_AUDIENCE_NAMES`）。全部生效要求合法 → `mode='new'` 走新路径；任一生效要求缺字段或非法 → `mode='legacy'` 整体回退旧总控路径；停用 / 已被取代条目不参与门控，其缺字段不算缺口。门控每次求值现算，补齐最后一条或改坏一条后下一轮自动切换，不用重启或重新注册。
- **新路径输出。** 只列 `状态=生效` 且 `受众` 包含本窗受众的条目，每条恰好出现一次；排序沿用强度 `必须 → 应当 → 可以`、同强度按 `R#` 数字升序。每行只有编号、强度和短规则：`- [必须] R1｜<短规则>`。不取 `要求` 全文与 `代价`、`用在哪`、`范围`、`到期` 字段进注入文本；不设条数上限、不做长度截断、不出现「未列入」提示。无匹配项（总控窗还要没有目标块）返回空串，不注入只有标题或提醒的空段。总控窗仍保留 P186/P195 的目标块口径；员工窗 / 商讨窗不注入目标块。
- **窗口受众。** `requirementsAudienceOfWindow(role, preset)`：账本 `总控.sessionId` 命中（`roleOf` 回 `orchestrator`）→ `总控`，始终优先（总控窗即使带 `standard` 或其他预设也按总控）；其余窗口只认会话头 `agentPreset`——`/^worker/i`（`worker` / `worker-builder` / `worker-analyst` / `worker-auditor` / `worker-writer` 等）→ `员工`，`discuss` / `cordis` → `商讨窗`；`standard`、未知预设、空预设、无项目或未登记 cwd 一律空串。对外另导出 `audienceOfPreset(preset)` 与 `requirementsAudienceOfWindow(role, preset)` 映射读数；只沿用既有身份口径，不改 `roleOf` / `countsAsEmployee` / 授权 / 守卫。
- **注册链路。** 仍是 `apply()` 里的 `registerRequirementsSection(ctx, { registryFile, settingsPaths })` → `agent/created` → `command-deck:requirements`、`order=9001`、`interpolate=false`、`text` 为函数每轮现算。`requirementsSectionFor(context, sessionId, cwd, agentPreset?)` 的第 4 参是可缺的会话头预设；注册回调每轮经共享 `windowPresetOf` 读取同一预设（活会话服务优先，其次会话头），保证三个段命中同一 `PromptContext`。缺 `systemPrompt` / `agent.ctx.inject` / `ctx.on` 一律静默不抛。登记表、账本、要求文件、目标树均为装配内共享快照：同一文件每装配读/stat 最多 1 次，下一装配现读；读取不创建或修改任何文件。
- **旧路径与对照读数。** `legacyRequirementsSectionText(input)` 原样保留 P160/P186/P195 实现（仅总控、读 `要求` 全文与展示字段、1500 字预算、从低强度尾部截断并写「还有N条未列入，看全量」），只在门控 `legacy` 时给总控受众使用；此时员工窗与商讨窗一律空串，不把旧全文错注给新受众。`requirementsGateOf(requirements)` 返回 `{ mode, migrated, activeCount, migratedCount, gapCount, gaps }` 供读旧/新对照读数。门控未过时，旧数据输出与 P160/P186/P195 逐字一致。
- **测试。** `lib\switch\tests\P211_要求注入按受众与短规则.test.mjs`：判据 1 三受众过滤与短规则唯一文本；判据 2 窗口身份（总控 / worker / worker-builder / worker-analyst / discuss / cordis / standard / 未知 / 无项目）、`apply()` 注册与逐轮重算、注册容错；判据 3 的 240 条每条 40 码点短规则（整份远超 1500 字）不截断、40/41 码点（含 emoji 按码点）与缺字段/非法受众门控边界、旧 60 码点值也判超限、停用缺字段不算缺口、补齐自动切换、总控目标块保留与员工/商讨窗无目标块。旧 `要求口径注入.test.mjs` 与 `目标可完成提醒.test.mjs` 不放宽断言照旧通过（旧数据走旧路径）。全部用临时影子工程，不读写真实 `账本\`。

## P217：短规则上限改 20 字（R31，历史记录：已被 P218/R32 的 40 字上限取代）

- **已被取代**：本节保留 P217 落地时的 20 字口径作历史记录；现行 `REQUIREMENT_SHORT_RULE_LIMIT = 40`，以下 20/21 口径不再现行。
- `lib\switch\requirements-section.js` 的 `REQUIREMENT_SHORT_RULE_LIMIT = 20`（历史值，已被 P218/R32 的 40 取代；现行口径见下一节）。
- 新路径仍不截断、不设条数/总字数上限，不注入原文与展示字段；旧路径保留、受众映射与分类权限不变。
- 测试：`P211_要求注入按受众与短规则` 已按 20/21 门控并用大量 ≤20 字短规则（总正文字符远超 1500）验证全列不截断；`P217_短规则20字上限` 验跨层常量一致。

## P218：短规则上限改 40 字（R32）

- 现行上限 40 字（取代 P217/R31 的 20）；P13/F4 起唯一权威为 `账本\记账.py` 的 `REQ_SHORT_RULE_MAX`，经 `lib\common\生成要求短规则契约.mjs` 生成 `lib\common\要求短规则契约.json` 与全景 `script.js` 生成块；`requirements-section.js` 的 `REQUIREMENT_SHORT_RULE_LIMIT` 与 `board/index.js` 只消费契约，模板占位符由 `panorama/page.js` 用同一值替换，不再各自写字面量。`requirementsGateOf` 仍按 Unicode 码点（`Array.from(shortText).length`）逐条校验生效要求的短规则，去首尾空白后非空且 `shortChars > 40` 才记缺口（给出实测字数与上限）。任一生效要求 41 字（含 emoji 按码点）或旧的 60 字口径值判超限，整体 `mode='legacy'` 回退旧总控路径，员工/商讨窗空串；40 及以下全部合法走新路径。
- 新路径仍按受众只读短规则、排序与不截断，不设条数/总字数上限，不注入原文与展示字段；旧路径保留、受众映射与分类权限不变。门控每次求值现算，修复最后一条后同轮下一轮自动切回新路径。
- 测试：`lib\switch\tests\P211_要求注入按受众与短规则.test.mjs` 判据 3a 用 240 条每条 40 码点合法短规则验证三受众全列不截断；判据 3b 验 40 码点（含中文标点、emoji 按码点）通过、41 码点/旧 60 码点值整体回退；判据 3c 验回退后补齐自动切新。`P218_短规则40字上限.test.mjs` 验四层常量一致与文档现行口径。全部用临时影子工程，不读写真实 `账本\`；真实 `要求.json` 只读渲染走 new 路径全列由总控验收。

## P228：总控块待清理与计划注入

- **数据来源与读取边界。** `lib\switch\requirements-section.js` 的只读 `plansOf(file)` / `debtsOf(file)` 保留现读导出（读顶层数组；缺失/坏 JSON/非数组按空数组，不创建文件）。提示装配路径改由共享 `PromptContext` 懒加载：`requirementsSectionFor` 先由 `PromptContext.identity()` 定受众，只有 `audience === '总控'` 才加载 `计划.json` / `挂账.json` 并在 `requirementsSectionText` 入参里附 `plans` / `debts`；员工、商讨窗、普通窗不读也不传。`requirementsSectionText` 与 `legacyRequirementsSectionText` 接受可选 `plans` / `debts`，缺省或空数组时输出与 P211/P218 口径逐字一致；旧调用不传时零回归。
- **只给总控与出现条件。** 两段只追加在总控受众的正文末尾、固定提醒句之前，原有目标块与要求清单原样保留；新路径与 legacy 回退路径都生效。没有生效要求 / 目标但存在未结束计划或未清挂账时，仍返回〔要求与口径｜核心块〕、相应追加段与提醒句；既无要求 / 目标又无计划 / 未清挂账时保持返回空串。员工、商讨窗、普通窗无论数据里有什么都看不到这两段。总控没有匹配自己受众的短规则时，计划 / 待清理照样单独成块。
- **计划段格式。** `计划.json` 顶层按显示顺序存条目；只取 `状态` 为 `待办` 或 `已排单` 且 `编号`、`动作` 去首尾空白后非空的普通对象，`完成` / `放弃`、非对象、缺字段坏条目跳过；同一 `编号` 只取首个合法未结束条目，保持原数组顺序。段首固定 `计划：`，每条一行 `- <编号>｜<状态文本>｜<动作>`：`待办` 原样；`已排单` 且 `承接环节` 非空写 `已排单 <P号>`，为空写 `已排单`；`等` 非空时在行尾追加 `（等<等>）`。不读 `历史`、来源字段或更新时间。
- **计划段独立预算与溢出。** 计划段不挤占要求短规则（不触发旧 1500 字截断）与目标块（仍守原 600 字预算）。按顺序最多列 `PLANS_SECTION_MAX = 8` 条；列表行与溢出提示合计不超过 `PLANS_SECTION_BUDGET = 300` 个 Unicode 码点（`Array.from(...).length`，换行也计入，不含 `计划：` 标题）。从可列条数上限向下取预算内能装下的最大条数；装不下或第 9 条起的剩余未结束条数合并为 `- 另有N条看全景`（计入 300 预算）。连第一条都装不下（或第一条加上必需提示就超预算）时不列条目，只写 `- 另有全部未结束条数条看全景`。正常小量数据不出现提示。
- **待清理行格式与分组。** P303 起行格式改为 `- 待处理：未清<open>条｜在途候选<c>｜历史留存<h>｜关联待核<u>｜可办<a>｜<类别> <条数>｜…`（四类计数与可办来自共用投影 `lib\common\debt-projection.js`；其余分组规则不变）。仅当 `挂账.json` 中 `状态 === '未清'` 的记录数大于 0 时出现一行，只报数量与类别，不输出 `内容`、标题等原文；`已清` 等其它状态不计，未清数恒等于四类合计与类别分项之和，条数为 0 的类别不写。P256 起优先按新 `类型` 归类：`验证 / 用户要求 / 后续事项`（固定顺序 `DEBT_TYPE_ORDER`）；未迁移旧条目（`类型` 缺省或非法）按原 `清偿批次` 去首尾空白后兜底归类：`重启验证` → `重启验证`；以 `收口` 结尾（如 `P145收口`、`P149P150收口`）→ `收口待验`；`Git G-1收尾` → `打包前必补`；`试点开启后验证` → `试点前置`；`后续优化` → `后续优化`；其余保留原批次名，空或非字符串归 `未分类`。输出顺序：先新类型固定顺序，再旧兜底固定顺序 `重启验证 → 收口待验 → 打包前必补 → 试点前置 → 后续优化`（`DEBT_CATEGORY_ORDER`），其它类别按在未清记录中首次出现的顺序排在后面；与固定类别同名的未知分支并入对应固定类别；任何坏条目跳过且不丢其余计数。
- **测试与证据。** `lib\switch\tests\P228_总控块待清理与计划注入.test.mjs` 八组：总控新路径计划 / 待清理格式与顺序；只有挂账 / 只有计划 / 无未清 / legacy；8 条上限、300 码点独立预算与首条放不下；缺失 / 空 / 坏 JSON / 非数组 / 坏条目与不创建文件；纯函数与 `requirementsSectionFor` 两路受众隔离；旧调用不传新参数的改动前 SHA256；分组映射、未知类别顺序与合计；mtime / size 缓存更新与跨工程隔离。夹具全部在系统临时目录，不读写真实 `账本\`。只读投射检查脚本与输出在 `员工资料\P228_总控注入待清理与计划\成品\证据\`。

## P258：规则按角色注入与文档收口（R47）

- **共用与专属分工。** 工程根 `AGENTS.md`（与 `账本\规则模板.md`）只留各窗共用规则：角色识别（〇）、员工侧指针（四）、文件落点（五）、元规则（六）与规则权威入口；总控专属的授权、一轮怎么走、目标与任务授权、交接与待处理、对外汇报全部从根文件迁出，根文件不再含总控专属规则正文。`员工资料\AGENTS.md`（与 `账本\规则模板-员工.md`）只含员工与只读探查规则，指针改指共用规则与插件注入段；员1–员10、探1–探8 正文不动。
- **按身份注入。** `lib\switch\settings-section.js` 提供 `ORCHESTRATOR_RULES_SECTION_NAME = 'command-deck:orchestrator-rules'`、`ORCHESTRATOR_RULES_SECTION_ORDER = 9003`，导出纯函数 `orchestratorRulesText({ role, fullAutopilot })` 与整链路 `orchestratorRulesSectionFor(context, sessionId, cwd, headerPreset?)`；在 `registerSettingsSection` 的同一个 `agent/created` 回调、同一个 `agent.ctx.inject(['systemPrompt'])` 与同一个 `promptCtx.effect` 里、对同一扇窗的 `agent` 作用域注册第二段 `systemPrompt.section`（`interpolate: false`，`text` 为每轮现算函数）。P35 起 `orchestratorRulesSectionFor` 从同一份装配内共享设置取 `fullAutopilot`，与设置段同轮切换两态文案。P305 起身份判定不再由本模块直接读盘：`orchestratorWindowOf` 经 `contextOf` 取共享 `PromptContext`（同一 `contextOf` 也接设置段与适配段），调 `ctx.identity()` 一次并复用 `总控.接手轮次`；`settingsSectionFor` 与 `orchestratorRulesSectionFor` 共用它，不另写第二套。只有 `role=orchestrator`（本会话等于项目账本 `总控.sessionId`）出字；员工窗、商讨窗、普通窗、子代理窗、未登记 cwd、空会话一律返回空串；登记表/账本缺失或损坏时不输出角色规则/设置/适配，由要求段给简短中性缺口说明；拿不到 `systemPrompt` / `ctx.inject` / `ctx.on` 都静默回空串、不抛、不阻断装配。
- **不复制，语义自足（P270 后进一步收口）。** 总控专属规则段承接原根文件一/二/三节与方案新口径（完全接管开/关对应的四类范围、同轮续推与停手/停止点条件、交接/接班、目标与拆解、待处理、发单六字段、员工质疑、自动化边界、五段固定模板）；交接与待处理写完整通用语义（按本轮要求核心块与工具说明），目标与拆解写完整语义（校验见 dispatch 工具说明），不硬编码任何项目 R 号，避免跨项目同号不同义；工1–工6 的统一工作法块仍只在 `settingsSectionText`，长期要求仍只在 `账本\要求.json`；`要求.json` 与按受众注入行为不变。
- **模板与新建工程。** `账本\生成规则模板.py` 的根模板标题改为 `# 本工程的规则（共用）`，只抄共用根规则；员工模板不变。`记账.py init-project` 仅同步注释与帮助口径（共用规则复制到工程根、员工规则与 `.dsh-root` 到 `员工资料\`），行为与文件落点不变。两份活模板由不带 `--发布树` 的生成命令重生成；发布源、清单、zip、版本号与更新说明/指南/安装说明按 R42 保持不动。
- **真机生效。** 本单只做代码级与文件级验证；运行中的宿主仍加载旧插件与旧提示，四类窗口（总控 / 商讨 / 普通 / 员工）的真机注入需重启宿主后生效，由总控验收后记待处理，不在本单假装已验。

## P259：`op=queue` 票据透传目标归属 `goalId`

- `queueSnapshotNow()` 把同一份进程内队列快照投影给 `op=queue` 与 `op=get` 的面板行时，每张 ticket 在原有 `ticketId / position / kind / title / waitedMs` 之外增加 `goalId`（票据里的目标稳定内部 id；缺失或非字符串按空串 `''`）。`op=queue` 回包形状与其它字段（`running / queued / limit / timeout / tickets`）不变，既有消费者不回退；只读、不写盘、不跑 git 的口径不变。
- 队列票据来源见 `lib/dispatch/README.md` 的 P259 一节；全景计划树消费同一份快照的明细见 `lib/board/docs/PANORAMA.md` 的 P259 一节。

## P270：提示规则精简第 1 轮与基线

- **基线先行。** 改动前在隔离快照工程测得：总控常规四段合计 8,079 字符（根 `AGENTS.md` 1,368、本机设置及工1–工6 1,798、总控专属规则 3,670、要求核心块 1,243）；员工基础规则 2,067；`dispatch` 描述＋参数 4,644。退回修正后总控常规四段 7,254（分项 1,368 / 1,685 / 2,958 / 1,243），员工基础规则未改，`dispatch` 未改。逐项数字与复跑脚本见 `员工资料\P270_插件精简第1轮提示规则与基线\过程稿\00_基线.md`、`01_第1轮改动对照.md`。
- **提示收口。** 工1 合并重复验收步骤并保留全部风险升级、pass/conditional/reject 与第三次不过停手；工4 统一指令轮/回执轮/接班轮并删除 `receiptBatchSize` 等内部参数；工5 只留要求入账原则，命令细节交给 `--help`、错误提示与全景；工2 消费共享探查摘要（P13/F1 起）；总控正常路径不再要求手工 `touch`，保留警告核对、补登、`set-window` 与「缺失环节不能靠 touch 创建」边界；「怎么说」改为固定五段模板（加粗标题、空行、项目符号，④⑤无内容写「无」）。
- **适配提醒按需。** 统一工作法块尾的固定条已移除，正常契约下整段不出现；需要适配或契约越界时由 `lib\switch\adapter-section.js` 输出完整提醒与处理要求。
- **验证边界。** 新增 `lib\switch\tests\P270_提示规则精简与基线.test.mjs` 与只读测量脚本 `P270_基线测量.mjs`；真实 `要求.json`、`dispatch`、`board`、`记账.py`、发布包与版本号均未改。真机宿主仍加载旧提示，重启后生效，留待重启验证。

## P298：要求逐条降级、范围过滤与预算监测（方案 #18–#20 实施单 B）

- **渲染主路径切换。** `requirementsSectionText` / `requirementsSectionFor` 改走 `evaluateRequirements` 的逐条结果：只看 `状态=生效` 的条目（同项目同 id 去重后按 强度→编号 排序），不再有项目级 `legacy` 整体回退；`requirementsGateOf` 与 `legacyRequirementsSectionText` 保留为兼容/弃用导出（旧 1500 截断对照），不进入运行时主路径。
- **逐条规则。** 受众有效且 `短规则` 有效（trim 后 1–40 Unicode 码点）→ 按受众 + 范围输出 `- [强度] R#｜短规则`，完整不截断、不设条数上限。`短规则` 缺失/空白/非字符串/超 40、同 id 内容冲突（`duplicate-conflict`）→ 不拼旧正文；对该条已知受众输出固定一行 `- R#｜要求缺口：<原因>（请总控补全）`（原因：`短规则缺失` / `短规则空白` / `短规则超过 40 字` / `同编号内容冲突`），不泄露原文或超限值。`受众` 无效/缺失 → 不向任何窗口注入该条正文、短规则或缺口提示，只在总控诊断/全景/CLI 报 `audience-invalid` / `audience-missing`。停用/已被取代不参与渲染也不计缺口。
- **旧格式与范围非法。** 缺 `适用类型` 的旧生效条按全局读并在评估里标 `legacy-global`（不阻断注入）；范围字段非法/关联失效/与类型不符记 `scope-invalid`，不计入可靠排除，保守保留给该条受众并在总控诊断/全景/评估 `gaps` 报缺口。
- **文件状态。** `requirementsFileOf` 区分 `ok / missing / unreadable / broken`：缺失与空数组=可读空表（无要求时不出空标题段）；坏 JSON 或顶层非数组=`broken`、读不出=`unreadable`，属文件级错误——总控段输出 `〔要求诊断〕要求文件读不到或已损坏（fileStatus=…）：不注入任何要求正文…`，员工/商讨窗返回空串不泄露详情。
- **总控诊断区与预算监测。** 有阻断性缺口时总控段尾追加一行 `〔要求诊断〕生效要求缺口：R#（关键授权）：缺短规则（missing-short）、…（只报编号与原因，不向非受众泄露原文）`；`scope-unconfirmed`（上下文未知保守保留）与 `legacy-global` 不是异常，不进提示诊断，只在评估/全景/CLI 可见。要求列表（该受众实际渲染行正文，含 `- [强度] R#｜` 前缀与行间换行，不含标题/提醒句）按 Unicode 码点计数，1500 为监测线：超过时只在总控段尾追加 `〔预算监测〕要求列表 <chars>/1500 字，超出 <overBy> 字（来源：要求.json，适用 <N> 条）`，不截断、不省略任何适用规则；员工/商讨窗不追加预算行。`evaluateRequirements` 的 `budget` 保留 `requirements {chars,count,limit,overBy}`，并按调用方传入的 `goals / ledger / plans / debts` 计算可算项 `goals {chars,count,limit,overBy}`、`plans {chars,count,limit,overBy}`、`debts {chars,count}` 与 `sectionChars`（整段正文字数）；未传时保持旧读数。正常合法数据不追加诊断或预算行；P303 起总控待处理行按四类口径，真实数据/冻结快照读数随口径更新（测试期望同步）。
- **范围上下文（#18）。** `lib\common\project-context.js` 新增只读纯函数 `requirementScopeContextOf(ledger, goals, sessionId)`：`环节[].员工窗口` 命中本会话 → `stageIds`（窗口多环节取并集）；`目标树.json` 中 `source=confirmed` 且 `status=active` 的目标 `stageIds` 与这些环节有交集 → `goalIds`。`requirementsSectionFor` 把它作为 `evaluateRequirements` 的 `context={goalIds,stageIds}`；无可靠映射（不是任何环节员工窗口，含总控多目标未列明）不传 context=未知，只做受众与全局过滤、不排除目标/任务条并标 `scope-unconfirmed`；命中后 `goalIds=[]` 视为已确定为无关联。`全局` 不看上下文；`目标`/`任务` 与关联有交集注入一次、可靠无交集排除（`scope-excluded`，不是缺口）、未知/失效保守保留；不新增人工字段、不硬编码 R#/条数/关键词，不把禁区前移。
- **缓存与失效。** P305 起提示段不再维护模块级文件缓存（原 `mtimeMs:size:ctimeMs` 的 6 个 `Map` 已删除）；改为装配内共享只读上下文、同步链结束即丢弃。`invalidateRequirementsCache(要求.json 或账本目录)` 保留为兼容入口，转发统一失效入口 `invalidatePromptContext([要求.json])`；`lib\board\index.js` 三条要求写口成功后调 `invalidatePromptContext`，switch 设置保存、handoff set-orchestrator 回读确认、dispatch attach/状态写入成功后同样调用；失败路径不调用。当前装配快照不被热改，下一装配读新值。
- **测试。** 新增 `lib\switch\tests\P281_要求逐条降级与范围预算.test.mjs`（真实合法数据只读基线、逐条降级与受众不扩散、文件状态、范围过滤/并集/未知/失效、去重排序与跨项目、1500/1501 与 240 条全渲染/多来源预算、缓存同大小同 mtime 替换与显式失效、关键授权守卫不回退）；旧注入/口径/待清理/目标提醒/评估协议/P270 测试按新口径逐条同步（详见 `员工资料\P298_要求逐条降级范围过滤与全景诊断\过程稿\01_要求逐条降级范围过滤与全景诊断说明.md`）。未改 `账本\记账.py`、`lib\dispatch\**` 非测试、规则模板/正式配置/发布物/版本。

## P303：待处理四类投影与提示口径（G13 #07/#08 实施单 A）

- **共用纯函数投影。** 新增 `lib\common\debt-projection.js`：导出 `projectDebts({ debts, goals, authorization?, preconditions? })` 与四类标签常量（在途候选 / 历史留存 / 关联待核 / 可办，`DEBT_LABELS`）。纯函数不含 import/I/O/Date/随机，不改入参、不写文件、不调 `记账.py`，坏形状降级并记 `anomalies`、不抛。只统计 `状态 === '未清'` 为 open，`已清` 只进 closed，未知状态/非对象记 `anomalies` 且不计 open；分类只看显式 `关联目标` 与 `goals`（`id/status/source`）：confirmed+active → 在途候选；confirmed+achieved|abandoned → 历史留存；缺目标、目标不存在、非 confirmed、状态未知、目标树缺失/非数组/重复 id、同目标冲突 → 关联待核。可办仅在途候选且显式授权（`authorization.debtIds` 含编号且 `basis` 非空）+ 前置条件 `preconditions[编号].satisfied === true` + 无冲突（重复编号、同目标未清同标题、目标树重复 id）三者同时满足；否则 `blockers` 写原因。输出 `counts {total,open,closed,candidate,historical,unverified,actionable}`、`reconciled`、`items`（保留原字段，附 `分类/actionable/blockers`）、`anomalies`。
- **总控提示同源。** `lib\switch\requirements-section.js` 的待处理行改由同一投影产出，固定格式 `- 待处理：未清<open>条｜在途候选<c>｜历史留存<h>｜关联待核<u>｜可办<a>`，其后沿用 类型/旧 清偿批次 类别计数段；未清为 0 不出该行；仅总控受众读取/输出，员工/商讨/普通窗不读不传。P305 起挂账与目标树经装配内共享上下文懒加载，挂账或目标树任一变化后下一装配重算；授权/前置条件由调用方显式传入、不缓存、不回填，现有调用方不传时 可办 = 0。`evaluateRequirements` 的 `budget.debts` 保持 `{chars,count}`（按新行与 open 重算）。

## P305：每轮提示共享读取上下文与缓存失效（G13 #33 实施单）

- **共享只读上下文。** 新增 `lib/common/prompt-context.js`：导出 `promptContextForWindow(options)`（同 `sessionId` + 规范化 `cwd` + 会话头预设 + 登记表/设置路径的连续同步调用复用同一 `PromptContext`；`queueMicrotask` 在同步链结束后丢弃；不建进程级单例、不跨会话/项目/轮复用）与 `invalidatePromptContext(files?)`（写成功后的统一失效入口；只记失效序号，不篡改当前求值快照）。另导出 `createPromptContext`、`windowPresetOf` 与测试辅助 `promptInvalidationState` / `activePromptContextCount`。三个提示段与 `lib/switch/index.js` 的注册入口均经此共享上下文取值。
- **懒加载与数据形状。** `identity()` 只调一次 `resolveWindowIdentity`（传本上下文按需读取器 `loadLedger`），返回 P284 原结构；`registry()/ledger(file)/settings()/requirements()/goals()/plans()/debts()/pluginContract()/adapterRecord()` 返回 `{path,status,value,stamp,error}`（`status` 仅 `ok|missing|broken`；非 ok 时 `value:null`，坏 JSON/非数组/缺文件不伪装空表）；持久诊断进 `context.diagnostics`（`{path,segment,status,code,message}`）。普通/未登记（`audience===null`）不加载任何提示数据且四段空串；员工/商讨只加载 `要求.json`（与账本身份读取），不加载设置/目标/计划/挂账/适配；进总控才加载其余文件。8 项目夹具实测（`lib/common/tests/P288_每轮提示共享上下文.test.mjs`）：总控账本由 3 次读降为 1 次、设置/要求/目标/计划/挂账各 1 次；员工只读本工程账本与要求；普通窗四段空、8 本账本各 1 次（改前 27 次）。
- **新鲜度与守卫。** 不保留跨装配文件缓存，每次装配从磁盘读当前版本；同大小同 mtime 替换（含 `utimes` 恢复 mtime）在下一装配必拿到新内容（实测要求短规则与账本总控/接任轮次全切；旧总控失权、新总控完整）。同一同步装配内不热改，中途改账本时后续段仍用同一身份/账本快照（不再出现「设置旧总控、要求 0」混版本）。`resolveWindowIdentity` 增加可选 `options.loadLedger` 只读注入，默认无注入行为不变；`dispatch/guard.js`、`board.authorizePanoramaSave`、`handoff.orchestratorProjectOf`、`runReportProgress` / `employeeToolViolation` / `evaluateGuard` 仍每次 fresh 调 `resolveWindowIdentity`，不接收 `PromptContext`。
- **坏/缺文件口径。** 登记表或账本缺失/损坏 → 无法确认身份，设置/总控规则/适配段空，要求段只给简短中性缺口说明（含文件名与缺失/损坏，不含任何规则原文）；坏账本不再凭 `worker*` 预设给员工规则。身份可确认而 `要求.json` 缺失/损坏 → 不静默空表：受影响受众得一行中性缺口提示（总控可带路径与修复提示，员工/商讨不泄露总控原文/路径，不输出旧规则）；空数组仍为可读空表。设置/适配记录缺失按原默认/降级输出并记状态与诊断；目标/计划/挂账缺/坏保持原空表降级并可在快照状态/诊断查到。所有读取不抛、不写文件。
- **写后失效接入。** `lib/board/index.js` 的 `runSaveRequirement` / `runRestoreRequirement` / `runSetRequirement` 成功后、`lib/switch/index.js` 的 `writeSettings` 回读确认后、`lib/handoff/index.js` 的 `set-orchestrator` 回读确认后、`lib/dispatch/index.js` 的 `attach` / `stage-step` / `set-state` 等状态写入成功后调 `invalidatePromptContext`（失败路径不调用；不改各写入口返回值/回读/事务/守卫语义）。当前装配快照不被热改，下一装配读新值。
- **文本基线。** 正常数据下 `settingsSectionText` / `orchestratorRulesText` / `requirementsSectionText` / `adapterPromptText` 纯函数与三个段的整链路输出逐字不变；P270/P262/P281/P211/P245 基线不改；新增缺口提示只在坏/缺文件时出现。
- **测试与文档同步。** 新增 `lib/common/tests/P288_每轮提示共享上下文.test.mjs`（9 组：读取计数/生命周期/同源新鲜度/跨项目与受众隔离/坏缺文件与诊断/守卫 fresh/写后失效/文本基线与可移植）。受影响旧测试逐条同步（P211、要求口径注入、设置注入系统提示、统一工作法、P245、P262、P270、P281、P284、P183、P277、P228、P247、P258、及时同步、目标可完成提醒等），只把同步装配内写后立即复算改为等一个微任务（下一装配），并按新口径更新坏/缺文件期望，未删断言。过程稿、读数、哈希、R49 对照与未解项见 `员工资料\P305_每轮提示共享读取上下文与缓存失效\过程稿\01_每轮提示共享读取上下文与缓存失效说明.md`。
- **总控专属规则三句。** `lib\switch\settings-section.js` 的 `orchestratorRulesText`：停手句改看「无进行中用户目标、无在跑/待验收环节、无可办且无本轮明确授权工作」，历史留存/关联待核本身不构成继续干；记账句保留唯一记账入口并补「不得手改账本 JSON、不得伪造清偿」；待处理句补「终态目标下归历史留存、不自动核销/复活；核销须有可核对结果、编号和原因」。统一工作法块与员工规则不改。
- **生成器硬格式。** `账本\现状生成.py` 与 `账本\交接包生成.py` 删去「待清事项：…一次最多 3 条…清不清由用户选…回法」整段；保留 ④ 要你定、方向选择、⑤ 谁在跑的每条独占一行/行首 `- `。`账本\要求.json` 与 R34 未改。
- **测试。** 新增 `lib\common\tests\P277_待处理投影.test.mjs`（标签、分流、分类矩阵、坏目标树、可办矩阵、三类冲突、坏形状、纯函数静态边界）与 `lib\board\tests\P277_待处理分类展示.test.mjs`（提示/看板/全景三处同源计数、页面四类计数与标签、历史留存原目标、关联待核不兜底、前端分类筛选、只读边界）；同步 `P228`、`P262`、`P270`、`P281`、`P256`、`P176` 等受影响旧测试（只更新新口径期望，不删断言）。真实账本/目标树/要求/挂账/`记账.py`/发布包未改。

## P13：工具用法速查与发单要求归口

- **角色工具速查单一来源。** `lib\common\工具速查.js` 一份数据导出四角色文本（总控 / 员工 / 只读探查 / 商讨），只写工具面、推荐顺序与关键约束，并注明参数与字段以工具 schema / `--help` 为准；长度上限分别为 800 / 500 / 500 / 500 码点。总控速查挂在 `orchestratorRulesText()` 的「工具速查」节（不新增段）；员工 / 只读探查 / 商讨速查由 `requirementsSectionFor()` 按受众与任务模式追加到既有 `command-deck:requirements` 文本末尾（`requirementsSectionText` 纯函数仅在显式传 `quickrefRole` 时追加）。
- **发单要求收口。** 发单判断标准与工1–工6 唯一权威在 `settings-section.js` 的总控提示；`lib\dispatch` 的 schema/说明与 `记账.py` 门禁只保留机械约束；员工/只读探查规则保留在 `员工资料\AGENTS.md`；README、DISPATCH 文档、模板、DETAIL 只留示例、实现说明与引用。
- **F1 工2 去重。** 探查发单摘要（探3八项字段名 + 一行权限/回执摘要）定义在 `lib\common\探查摘要.js`；`settings-section.js` 工2 只消费摘要并注明完整规则见 `员工资料\AGENTS.md` 探1–探8。
- **F4 短规则上限单源。** `账本\记账.py` 的 `REQ_SHORT_RULE_MAX` 是唯一权威；`lib\common\生成要求短规则契约.mjs` 生成 `lib\common\要求短规则契约.json` 与 `script.js` 生成块；`requirements-section.js`、`board/index.js` 消费契约，`template.html` 使用 `__REQ_SHORT_RULE_LIMIT__` 占位符并由 `panorama/page.js` 替换。测试校验契约与权威一致、边界 40/41 与无第二处独立字面量。

## P14：总控预设与商讨方案文档写权限

- **新增 `preset-orchestrator`（config id `orchestrator`、name 总控、order 40）**：工具面为常驻 17 + 按开关 7，插件保留/删除清单见 `lib\dispatch\README.md` 的 P14 节；宿主全局工具由 `lib\presets\lib\orchestrator-tools.js` 精确名字白名单闸摘除（9 个放行名、fail-closed、tools/change、诊断日志）。
- **新总控窗用总控预设**：根 `cordis.patch.yml` 的 `dsh-handoff.config.preset` 改为 `orchestrator`；手动选 standard、已有会话、指挥开关接管行为不变，总控身份仍只看账本 `总控.sessionId` 与工程根 `AGENTS.md`。
- **商讨窗写方案文档**：守卫只额外放行 `总控\成品\商讨-<主题>\成品\*.md` 的 `write`/`edit`/`apply_patch`；商讨模式可用 `pwsh`/`bash` 做查证与最小诊断（属已知残余，不得借它越权写），`document_*`/`report_progress` 与其他受保护路径仍拒，未知模式关闭 shell，其他角色不变。总控提示、员工提示与 P270 基线未改。

## P330：工1验收人工项不计升级

- **口径拆分。** `lib\switch\settings-section.js` 的 `settingsSectionText()` 工1风险与裁决分「以下必须升级」与「不算升级」：仅人工项（manualChecks）或软判断导致的 needs_human 不算升级，总控读自动回执/证据、按风险抽查关键硬指标后人工裁决、不复跑；autoVerdict 关闭本身不算升级；自动验收还在跑时先等证据，证据未就绪不得 pass。自动证据缺失/未封存/自动验收未运行或失败、封存/哈希/受保护文件不符、候选变化、基线不可信、检查失败/error/timeout/cancelled/输出超限/完整性不确定、改动涉规则/角色权限/账本/迁移/不可逆数据/发布、抽查发现问题仍必须升级（复跑、独立复算或全套重算）。工1分级验收与 pass/conditional/reject 等既有语义不变；不改引擎、账本写入层与状态机。
- **测试同步。** 新增 `P330_工1人工项不计升级.test.mjs`；`提示结构断言.mjs`、`统一工作法.test.mjs`、`设置注入系统提示.test.mjs`、`P240_自动验收转正.test.mjs`、`P270_提示规则精简与基线.test.mjs` 的工1风险锚点同步；`P270_提示字符基线.json` 由基线脚本重新生成。

## P34：接管自动就绪与《总控接手卡》

- **工程就绪命令。** `记账.py readiness --root <工程根> [--ledger <账本路径>] [--name <项目名>] [--contract-source <契约基线>]` 幂等补齐缺失的 `账本.json`、`要求.json`（`[]`）、`目标树.json`（`{"version":1,"root":{"title":"","subtitle":"","ultimate":null},"goals":[]}`）、`挂账.json`、`决策.json`、`指挥开关.json`；已存在文件先做只读校验（UTF-8、合法 JSON、字段/枚举/容器类型），读不了或结构损坏的项记 `not-ready` 并给出原因，不覆盖、不自动修复。`计划.json` 与 `派发预留.json` 不预建。契约基线缺失时从 `--contract-source` 复制到 `<工程根>\总控\契约\账本-v1.md`，已有不覆盖。stdout 输出一行 JSON（`ok`、`root`、`ledger`、`items`）。
- **随包契约基线。** 基线固定在插件包 `lib\switch\契约\账本-v1.md`，随根 `package.json` 的 `lib` 进包与发布源；接管链路以插件内绝对路径传给 `readiness --contract-source`，装入工程后是 `<工程根>\总控\契约\账本-v1.md`。文档写当前 `记账.py` 的字段、枚举、状态机、命令与校验，不写历史沿革。
- **接管主流程。** `lib\switch\index.js` 的 `takeover()` 在写 `总控.sessionId` 成功后依次：执行 `readiness`（只补缺，不撤回身份；受损的 `指挥开关.json` 不覆盖且不打开该会话开关）→ 走既有生成器刷新 `简报.md`、`交接包.md`、`现状.json` 与 `索引\`（`交接包生成.py` 的 `--card-out` 指向临时文件，`接班卡.md` 留给交接换任、不被覆盖）→ 用 `buildHandoffCard()` 生成《总控接手卡》。会话由非总控变为总控的那次（写账本前 `总控.sessionId` 不等于本会话）才异步投递；同会话重复接管不重投；已是总控时跳过账本与开关重写以保留字节。就绪、刷新、投递任一步失败只记日志，不撤回总控身份，不循环重试。
- **readiness 脚本解析与失败口径。** `resolveReadinessScript()` 按 `context.readinessScript`（测试覆盖）→ 插件包根 `安装\账本\记账.py`（由 `lib\switch\index.js` 位置上推两级推导包根，不写死路径）→ `context.pythonScript`（登记表默认项目的 `记账.py`）选脚本；随包脚本与项目脚本都不存在时返回失败原因。`runReadiness()` 用所选脚本对工程根与账本执行 `readiness --root/--ledger/--name/--contract-source`，失败时在原因里区分：脚本不支持 `readiness` 子命令（保留 `invalid choice` 等关键结尾并提示更新或重装）、找不到可用 Python、找不到可用脚本、readiness 退出非零、输出不是 JSON、脚本返回 `ok:false`。`failedReadiness()` 结果带 `failed:true` 标记，原因由 `condenseReadinessReason()` 压成一行（去换行、折叠空白、限长 180 字并保留关键结尾）。
- **接手卡纯函数与投递。** `buildHandoffCard({ projectName, root, ledger, readiness })` 返回 `{ text, chars, truncated }`；固定首行 `〔总控接手卡｜自动生成〕`，按方案顺序给项目名、工程根、资料绝对路径（账本/要求/目标树/挂账/决策/契约/交接包）、写入入口与「本次初始化」摘要：就绪成功时写「新建 …；已存在 …；未就绪 …（原因）」，单项未就绪（如结构损坏的 JSON）逐项列名称与原因；整体就绪失败（`failed:true`）时只写一行「本次初始化：就绪失败：<一行原因>（七项未检查）」，不把同一段原始输出重复到七项。不含停点/在跑/待验收/下一步/最近验收结果；整卡按 Unicode 码点 ≤2000，超出依次裁「本次初始化」明细（保原因 → 只保名称 → 只保计数 → 省略）并保留身份、路径与写入入口。`handoffCardMessage()` 用独立 `randomUUID()`、`role:'user'`、`source.kind:'orchestrator-card'`（区别于商讨的 `discuss`）；`deliverHandoffCard()` 只调 `agent.inject()` 与 `sessions.flush(agent.session)`，不调 `wake/followup/steer`，失败一记一次日志（`<DSH_HOME>\logs\总控接手卡.jsonl`，`config.handoffCardLogFile` 可覆盖）。真机注入走宿主 `inject`（`send(...,'next-step', false)`，不唤醒）。
- **规则入口句。** `lib\switch\settings-section.js` 的 `orchestratorRulesText()` 入口行写明接管时自动收到《总控接手卡》，按卡上的资料路径和写入入口直接开始，无需读项目登记表或翻脚本帮助；仅当卡片缺失、未就绪或需要具体参数时再读现有资料或查 `--help`。`P270_提示字符基线.json` 同步重新测量。
- **测试。** `lib\switch\tests\P34_接管就绪与接手卡.test.mjs` 覆盖全新目录、已登记缺项补齐、完整数据工程字节不变、受损文件不覆盖、重复接管不重投、换会话投一次、就绪失败不撤回身份、投递失败只记一次日志、卡片纯函数（顺序/绝对路径/截短/缺结果/不写文件）、投递替身只调 inject+flush、`readiness` 命令幂等与契约基线复制、规则入口锚点；`lib\switch\tests\P37_接管随包就绪与失败单行.test.mjs` 覆盖随包/覆盖项/项目脚本解析优先级、旧项目脚本无 readiness 时随包脚本补齐缺项、缺脚本/缺 Python/非 JSON/非零退出的失败分类、整体失败卡片单行不重复原因、损坏项仍列未就绪与原因。
## P35：完全接管接入轮次规则

- **联动口径。** `lib\switch\settings-section.js` 的 `settingsSectionText()` 与 `orchestratorRulesText()` 共用同一组规则常量：`fullAutopilot=true` 时，工4与授权/停手条款写明派完或验收完当前批后，账本里还有可办事项就在同轮继续处理下一件——可办只认账本已有事实（`计划.json` 的待办计划、进行中目标验收口径里明确未完成的步骤、未清且能直接开工的后续事项），同一环节不重复派，不给自己派账本里没有依据的任务；停止点保留为需用户定方向或补事实、发布/删除/覆盖用户文件（仍停一次）、等回执、只剩真机待验、无可办事项。`fullAutopilot=false`（含缺省/非布尔）时维持现行轮次：指令轮一次批量派发后停、回执轮验收当前批后停、接班轮报现状后停；停手与停止点照旧写明。`orchestratorRulesSectionFor` 与设置段读同一份装配内共享设置的 `fullAutopilot`，两段同一轮一起切换。
- **范围收口。** 不新增持久化状态、事件、自动续轮机制或工具；不改验收/派发/收件箱实现；可办只取账本已有事实。`README.md` / `README.en.md` 同步两态说明。
- **测试与基线。** `统一工作法.test.mjs`、`设置注入系统提示.test.mjs`、`P262_规则精简落地.test.mjs`、`P258_规则按角色注入.test.mjs`、`P230_回执同轮逐张验收注入.test.mjs`、`P270_提示规则精简与基线.test.mjs`、`P248_总控回执收件箱.test.mjs` 与 `lib\common\tests\P288_每轮提示共享上下文.test.mjs` 覆盖开态同轮续推+可办白名单+停止点、关态现行停下与两态注入一致；`提示结构断言.mjs` 的工4公共锚点只留两态共有项；`P270_提示字符基线.json` 由 `P270_基线更新.mjs` 按开态重新生成。
- **真机生效。** 本单只做代码、文档与可复跑测试；宿主重启装载新版插件后，总控窗注入文本与真实续推行为需在真机确认，列为宿主生效项。

## P37：接管随包就绪与失败提示修正

- **随包 readiness 脚本。** `resolveReadinessScript()` 的优先级为 `context.readinessScript`（测试覆盖）→ 插件包根 `安装\账本\记账.py`（由本文件位置上推两级推导，不写绝对路径）→ `context.pythonScript`；`runReadiness()` 用随包脚本对工程根与账本执行 `readiness`，已有文件只读校验不改字节，缺项一次补齐。随包脚本不存在或运行时失败，原因里区分脚本不支持 `readiness`、找不到 Python、找不到脚本、退出非零、输出不是 JSON，并给出更新项目脚本、重装插件或配置 Python 的下一步。
- **整体失败单行摘要。** `failedReadiness()` 结果带 `failed:true`；`condenseReadinessReason()` 去换行、折叠空白、限长 180 字并保留 `invalid choice` 等关键结尾；`buildHandoffCard()` 在整体失败时只输出「本次初始化：就绪失败：<一行原因>（七项未检查）」，不逐项重复原始用法输出；单项未就绪仍逐项列名称与原因，整卡 2000 字上限与降级变体保留。
- **派发启动消息提示。** `lib\dispatch\flow.js` 的 `briefOf()` 在「发单文件：<路径>」行后固定加一行「发单全文已附在下面，无需再读该文件；它仅供留档与验收引用。」，实施与只读探查两种启动消息一致；下方完整发单全文、留档与封存结构不变。
- **测试。** `P37_接管随包就绪与失败单行.test.mjs` 覆盖解析优先级、旧项目脚本无 readiness 时随包脚本补齐缺项、整体失败单行不重复、损坏项未就绪原因与各失败分类；`P34_接管就绪与接手卡.test.mjs` 的失败卡片断言同步为单行摘要；`lib\dispatch\tests\流程事件.test.mjs` 断言新提示位于路径行之后、完整发单只附一次、两种任务类型一致。
