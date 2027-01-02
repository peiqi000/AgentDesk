# @local/dsh-dispatch（指挥）

Host 插件。向模型注册**唯一发送工具** `dispatch`（`targets` 同轮一次给齐，`kind:'new'` 开新窗并投首条，`kind:'session'` 给已有会话发消息；走 Host 的 `schedule` 服务：建任务 → 立即送达 → 删任务）与员工中途留检查点用的 `report_progress`。
总控可用全部能力；在册员工与只读探查只能通过同一个 `dispatch` 发恰好一条 `kind:'session'` 给本项目总控（回执），不能开新窗、批量或发给别人。P212 起，员工传入的 `sessionId` 只校验调用形状；实际收件人每次按当前账本解析为项目总控，发单里旧总控 id 不会造成错投或拒投。总控点名任意会话的投递语义不变。
投递正文统一加前缀 `〔系统投递｜来自 总控〕` 与换行；任务标题（新建/改名会话、`taskRequest` schedule、收件箱通知、`dispatch_stage`）P317 起不再加 `〔dispatch〕` 前缀；解析端 `parseStageTitle` / `idleStageOf` 仍兼容旧标题的 `〔dispatch〕` 前缀并剥掉；失败原样返回宿主错误，不抛异常、不改写。

「指挥」是对人显示的名字（总控那侧叫「指挥」，员工那侧叫「汇报」）；机器层与插件目录仍叫 `dispatch` / `dsh-bridge`。

> **权威分工（P13 收口）：** 发单判断标准（六字段写法、判据、一单一窗与环境边界、工1–工6）唯一权威是总控每轮系统提示（`lib\switch\settings-section.js`）；本文件与工具 description/schema 只写机械字段、校验、返回与实现细节。员工/只读探查规则见员工窗 cwd 下 `员工资料\AGENTS.md`（员1–员10、探1–探8）；长期要求见 `账本\要求.json`；工具用法见 `lib\common\工具速查.js` 注入的角色速查。

## P22：发单原料与派发前 dsh-checks 预检

- **发单原料（只读）**：在工程根运行 `node 01_开发工作区\成品\dsh-command-deck\lib\common\发单原料.mjs --目标 goal-…`（开发工作区根可写 `node 成品\dsh-command-deck\lib\common\发单原料.mjs --目标 goal-…`），stdout 只输出 ≤1500 字符的原料文本：目标 id/标题/验收口径/状态/父目标或进行中子目标约束、按 `requirements-section.js` 适用性筛出的总控生效要求（R# + 短规则）、相关事实（同目标已发/进行中/待验收环节 P#、未清待处理 G#、相关决策 D#、最近证据或回执路径）、执行约束来源（六字段/发单规则 `lib\switch\settings-section.js`、`lib\dispatch\flow.js`、`AGENTS.md`；只读探查模板 `lib\dispatch\只读探查发单模板.md`；预检入口与 v2 字段 `lib\acceptance\v2\validate.mjs`）。相关决策按完整文本做 token 边界匹配，只认目标稳定 id（`goal-…`）与关联环节编号（`P#`）；目标 G 编号与旧待处理 G# 同名，不作匹配 token。数据来自 `lib\common\project-state.js` 的统一现状（`ensureState` + `现状生成.py`），带快照时间（现状数据里的最大时间值）与输入哈希（`inputs.hash`），同输入逐字节一致；不写账本/不占号/不调模型。目标缺失、未知或现状不可读时退出非 0 并在 stderr 给出明确错误，stdout 不输出半截文本。超 1500 字符时按「目标口径 > 适用要求 > 相关事实 > 执行约束」保留优先级确定性裁剪，各组保留总数与来源指针。
- **派发前预检**：`dispatch` 的 `kind:'new'` 在开窗、占号/预留、登记、投递之前，用 `lib\acceptance\shadow-engine.mjs` 导出的 `precheckDispatchOrder` / `precheckDshChecks` 对发单文件执行 v2 解析与完整性预检；`dispatch_stage` 在容量占槽、占号、写发单、开窗、登记、投递之前，对即将写入的发单文本调用同一个 `precheckDshChecks`；封存（`beforeDeliver`）也调用同一个函数，规则只有一套。无 `dsh-checks` 块放行（行为不变）；块存在但不合法（非 v2、坏 JSON/schema、数据文件进 protect、protect 与 deliverables 重叠、exclude 遮住 protect、protect 无命中）时整项/整单 `ok:false`，`error.code='DSH_CHECKS_PRECHECK_FAILED'`，带 `name:'DispatchChecksPrecheckError'`、`field`、`mode`（`not-v2-checks`/`invalid-v2-checks`/`integrity`）、`reason`、`fix` 与可读 `message`（写明字段与修法、自动验收不会运行），`dispatch` 不开窗、不占号、不登记、不置「已发」、不投递，原发单文件保留可编辑；`dispatch_stage` 不占号、不写发单、不开窗、不写账本、不建目录、不投递；发单定位失败、读不出、快照基础设施异常按降级放行（不阻断派发）。

## P16：派发单入口默认启用（`dispatch_stage`）

- **默认标准入口**：根 `cordis.patch.yml` 的 `dsh-dispatch.config.dispatchEvent` 默认 `true`，总控派新单走 `dispatch_stage`：`requestId`、`name`、`taskType`、`content`（六字段）、`goalId` 必填，可选 `part`/`prefix`/`orderPath`/`writePaths`/`newChildGoal`/`requireMostSpecific`/`allowParallel`。一次调用完成自动分配编号（系统分配，不自行算最大号+1）、按请求生成发单文件、开窗、登记、投递；`requestId` 重放幂等，中途失败按事件流水续跑。
- **启动消息结构**：`briefOf()` 生成「〔系统投递｜来自 总控〕→ 派发行（含「发单文件：<路径>」）→ 固定提示「发单全文已附在下面，无需再读该文件；它仅供留档与验收引用。」→ 任务类型与边界 → 完整发单全文」；实施与只读探查一致，完整发单只附一次，发单文件的留档与封存链路不变。
- **兼容/低层路径**：需要先写已编号发单、或沿用旧流程时仍用 `记账.py reserve-stage` 取号（写进发单/标题/目录）+ `dispatch`（带同一 `requestId` 与 `itemKey`）。旧单（标题带号、无 `requestId`）继续兼容，只拒已存在/已预留号。示例：

  ```powershell
  python 账本\记账.py reserve-stage --requestId req-20261230-01 --itemKey 0 --名称 编号样例 --任务类型 实施 --部分 P0 --目标 goal-xxxxxxxxxxxx --入口 dispatch --by <总控sessionId>
  ```

  然后写发单并用 `dispatch` 的 `kind:'new'` 带同一 `requestId`/`itemKey`/`stageId`/`orderPath` 派发；`dispatch` 的 `kind:'session'` 补注、`report_progress`、`handoff` 与 `记账.py` 照旧。
- **配置与回退**：`dispatchEvent: true` 时注册 `dispatch_stage`；改成 `false` 并重启宿主即一键回退旧两步。`acceptEvent` / `goalEvent` 仍默认 `false`（`accept_stage` / `goal_event` 不注册）。`preset-worker`、`preset-explorer`、`preset-discuss` 的 deny 列表仍摘除 `dispatch_stage`/`accept_stage`，执行时仍只允许本项目总控；总控预设白名单 9 个精确名字不变（含 `dispatch_stage`）。
- **自测**：`lib\dispatch\tests\P16_派发单入口默认.test.mjs` 在临时影子工程与临时配置 `dispatchEvent:true` 下验证端到端、幂等、失败续跑、目标告警/严格开关、旧两步与旧单兼容、根配置默认与预设边界；不写真实账本/发单/宿主。真机首单压后由总控在安装批次实测。

## P301：执行容量单源与共用容量池

- **唯一来源**：设置键、范围 1–8、新安装缺省 1、旧开关兼容与全部读取优先级只在 `lib/common/容量设置.js`（`SETTINGS_SPEC` + `resolveCapacity`）维护；`switch/index.js` 与 `dispatch/index.js` 不再各写一份默认值。读取优先级：文件不存在=1；损坏/不可解析=1+提示；有 `capacityVersion` 只按新格式（`2` 且 `maxRunningWindows` 为 1–8 整数=该值；缺失/非法=1+提示；其他版本=1+提示，不回退旧键）；无版本旧文件：`allowParallelDispatch===true` 且缺上限=6、合法上限=该值、上限存在但非法=1+提示；旧开关 `false`/缺失=1；旧开关非布尔=1+提示。读取不写盘、不迁移。
- **写入**：仅显式容量写入生成 `capacityVersion:2`、`maxRunningWindows:N` 与镜像 `allowParallelDispatch:N>1`；非法值（0/9/小数/布尔/字符串）拒绝且原文件不变；非容量保存保留旧文件容量键和格式；写后回读校验版本、有效容量与镜像，不一致报错并回滚；损坏文件保存别键先确认再重建。`maxRunningWindows` 仍为 1–8；`maxConcurrent`（1–8，缺省 4，>8 按 8）与 `receiptBatchSize`（1–4，缺省 2）是内部调优，归整口径同源。
- **同一容量池**：普通 `dispatch kind:'new'` 保持「开窗操作并发」边界（拿到槽后开窗/投递，操作结束释放）；`dispatch_stage` 按活跃环节长期持有（事件 `pending`/`partial`，或 `done` 且账本环节仍为 `已发`/`进行中`/`待验收`）。两者共用同一进程池与同一有效上限，跨入口合计不超限。`allowParallel:false` 也占池，不再绕过容量；事件满槽仍在开窗、写发单、占号、写账本之前即时返回 `code:"parallel_full"`，不进普通 FIFO。调低上限不终止已在跑/已持有的占用，新请求按新上限等待或拒绝；普通队列出队时重新读取当前上限；重启、每次容量入口与普通队列出队前都按各工程 `流程事件.json` 与账本恢复/清理活跃事件持有。
- **快照与隔离**：普通 `dispatch` 的 FIFO、票据、超时、`queue-done` 日志与 `op=queue` 快照字段保持；`snapshot()` 另给总占用 `occupied` 与 `eventHolds`（可选字段，不改变旧字段语义）。

## P299：dispatch 说明压缩与速查

模型每轮只看工具定义里的 `description` 与参数 JSON；P299 把内部流程、返回项全表、重复前置条件与实现历史移到本 README 和错误文案。改前 `description.length + JSON.stringify(parameters).length` = 2,860 + 3,192 = 6,052，改后 = 683 + 1,315 = **1,998**（门槛 ≤2,000）。测量脚本：`员工资料\P299_派发说明压缩与调用矩阵\过程稿\测量说明字符.mjs`。执行逻辑、schema 键名、`required`、`additionalProperties` 与错误码均未改。

### 完整字段表

顶层参数：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `targets` | array（1–50 项） | 是 | 一次给齐这一批；每项是 `new` 或 `session` 目标对象，顺序与 `results` 一致。空数组或超过 50 项整批 `ok:false`、一条都不投。 |
| `maxConcurrent` | integer（1–8，缺省 4，>8 按 8） | 否 | 只限制总控本批同时进行的投递，不改变全局执行容量 `maxRunningWindows`（有效容量由共享解析器给出，1–8；新安装缺省 1）。 |

`targets[]` 对象字段（`kind` 必填；其余按 `kind` 适用；对象 `additionalProperties:false`）：

| 字段 | 适用 | 必填 | 说明 |
|---|---|---|---|
| `kind` | 全部 | 是 | `"new"` 开新窗并投首条；`"session"` 向已有会话投消息。 |
| `title` | `new` | 是 | 新会话标题；旧路径（无 `requestId`）按标题里的环节编号兼容登记。 |
| `brief` | `new` | 是 | 投递正文，不要自己加系统前缀（总控前缀由插件加）。 |
| `cwd` | `new` | 否 | 新窗工作目录绝对路径。省略时开进 `<调用方 cwd 命中工程根>\<employeeDir>`（缺省 `员工资料`）；显式给出必须在已登记工程根下，否则 `not_registered`。 |
| `preset` | `new` | 否 | agentPreset 名称；省略按任务类型选默认（`只读探查`→`explorer`，否则 `config.defaultPreset`，缺省 `worker`）。权限边界预设缺失不摘预设重开，返回 `preset_unavailable`；仅白名单偏好预设允许摘掉重开一次。 |
| `provider` / `model` | `new` | 否 | 必须成对出现；显式给出则用调用方三元组，否则回落设置默认再回落宿主默认。只传其一会 `invalid_input`。 |
| `reasoningEffort` | `new` | 否 | 思考档；需要同时有 `model`（成对规则同属模型三元组）。 |
| `goalId` | `new` | 是 | 目标稳定内部 id（形如 `goal-0123456789ab`，不是 `G1`/`G5.4`）；须属于新窗 `cwd` 对应工程 `目标树.json`，`source=confirmed`、`status=active`，同一环节只能属于一个目标。缺失/非字符串/格式错/不存在/候选/非进行中/已挂别的目标均在开窗前整批或该项拒绝且零副作用；目标下已有进行中子目标（非最具体）默认放行并在结果 `warnings` 告警，`requireMostSpecific:true` 才严格拒绝（`goal_not_specific`）。`kind:"session"` 禁带，带非空值返回 `goal_not_applicable`。 |
| `requireMostSpecific` | `new` | 否 | 默认 `false`：目标下有进行中子目标时只告警放行；`true` 时严格拒绝（`goal_not_specific`）。`session` 禁带。 |
| `newChildGoal` | `new` | 否 | 仅总控同笔拆解：`{ title, acceptance, basis }` 三项必填非空；`goalId` 为进行中父目标；同笔建子目标并把新环节挂到它下面（来源=总控拆解，记依据/创建者/创建时间）；从用户目标起最多拆解 2 层（默认 2，可配 1–3），超限或单独拆解被拒。 |
| `requestId` | `new`（新路径） | 否 | 稳定请求标识；与 `itemKey` 一起幂等。同请求同项同内容重放返回原结果（`replayed:true`），不重复开窗/投递/写账本；同键异内容返回 `request_conflict` 零副作用。编号由 `记账.py reserve-stage` 在项目锁内预留（可先取号再写发单），成功/失败项带 `stageId`、`requestId`，失败保留号位与恢复点。 |
| `itemKey` | `new`（新路径） | 否 | 同一 `requestId` 的项键；省略按本批下标。 |
| `stageId` | `new`（新路径） | 否 | 调用方已 `reserve-stage` 预留下的环节编号；与预留记录不一致时以预留号为准并在结果 `warnings` 写明（忽略传入值），不拒绝。 |
| `orderPath` | `new`（新路径） | 否 | 发单文件相对工程根路径，随预留记录传给登记与封存。 |
| `name` | `new`（新路径） | 否 | 环节短名称（目录/登记用）；省略时从 `title` 的「<编号> <名称>」解析。 |
| `part` | `new`（新路径） | 否 | 部分 id，缺省 `P0`。 |
| `taskType` | `new`（新路径） | 否 | `实施` / `只读探查`，缺省 `实施`；登记写入账本 `环节[].任务模式`。 |
| `writePaths` | `new`（新路径） | 否 | 结构化授权写路径：相对工程根的文件或目录前缀数组；空数组=仅本环节目录。登记时与每次写前按规范化/工程归属/受保护路径/符号链接校验；`只读探查` 必须为空；旧无 `requestId` 入口不授予结构化写权限（未知模式按最严=只读处理）。 |
| `sessionId` | `session` | 是 | 以 `session-` 开头的会话 id。总控调用时是点名目标，原样投递；员工回执时只作调用形状校验，实际收件人按当前账本实时解析为项目总控（见 P212）。 |
| `text` | `session` | 是 | 投递正文，非空，不要自己加系统前缀。 |
| `skills` | `new` / `session` | 否 | 仅本项目总控且设置 `allowWorkerSkills === true` 时生效：包内已安装技能名的字符串数组（现扫 `lib\presets\技能\<名字>\SKILL.md`，当前仅 `word-doc`）。非法类型 `skills_invalid_type`、未知名字 `skills_unknown`、开关关 `skills_disabled`、非总控带字段 `skills_forbidden`，均整批结构化拒绝且零副作用。不传时行为逐字不变；`skills: []` 视为不授权。 |

### 返回形状与错误码

- 成功或部分成功：`{ ok, total, succeeded, failed, queued, results }`；`ok` 仅在 `failed === 0` 时为 `true`。`results` 顺序与 `targets` 一致，每项为 `{ index, kind, ok, sessionId?, messageId?, taskId?, goalId?, parentGoalId?, warnings?, error?, queued?, ticketId?, position?, cleanupFailed?, receipt?, replayed?, ... }`。`warnings` 是可见告警数组（非最具体目标、预留号与传入 stageId 不一致、`记账.py` 输出的「警告：」等），告警不算失败。
- P293 起 `kind:"new"` 每项另有可选子结果 `outcome / window / registration / seal / delivery / queue`；旧字段、顶层 `queued` 与旧 `ok` 语义不变。`kind:"session"` 成功项含 `sessionId`（实际目标会话）、`messageId`、`taskId`；员工回执送给总控自动加员工回执前缀，其他外发加系统前缀，送不到带 `error` 且 `message` 保持宿主原文。
- 整批拒绝：`targets` 为空、超过 50 项或入参/skills 校验不合法时直接返回 `ok:false`，`results:[]`，`error:{ name, code, message }`，零副作用；主要错误码：`invalid_input`、`batch_too_large`、`goal_invalid`、`goal_not_active`、`goal_conflict`、`goal_not_applicable`、`session_fields_not_allowed`、`skills_disabled`、`skills_invalid_type`、`skills_unknown`、`skills_forbidden`、`request_conflict`、`preset_unavailable`。`goal_not_specific` 只在 `requireMostSpecific:true`（或 `记账.py --要求最具体`）时出现。
- 单项非法只令该项 `ok:false` 并带 `error`，其它项照常执行；不建会话、不占槽、不投递、不写账本。
- 满槽排队：普通开窗操作与活跃事件合计占用达到有效容量时，`kind:"new"` 不报失败，该项返回 `{ ok:true, queued:true, ticketId, position }`，槽一空按先进先出自动执行，权威结果写投递日志（`queue-done`）；排队超过 `queueTimeoutSeconds`（缺省 600，`0` 不超时）标 skipped 并移出队列，不丢单。
- 清理失败：删除投递任务失败时成功项或失败项额外带 `cleanupFailed:true`，该任务最迟 1 小时后会再投一次；收到 `cleanupFailed:true` 先核对实际结果，勿盲目重投。送达回执缺必要字段时另带 `receipt`。
- 实现细节（不属于模型必读）：每项先建会话 → 定模型 → 命名 → 投递，再走投递任务 create → run → delete；定模型失败不投递并保留空窗 `sessionId`；一条失败不拖垮其他项，不重试、不回滚。

### 示例

```js
// 总控：新路径新窗 + 已有会话补注，一次给齐
dispatch({
  targets: [
    { kind: 'new', title: 'P300 样例', brief: '按发单执行', requestId: 'req-1', itemKey: '0', name: '样例' },
    { kind: 'session', sessionId: 'session-xxx', text: '补注' },
  ],
})

// 员工/只读探查：只发单条 kind:"session" 给本项目总控；sessionId 仅校验形状
dispatch({ targets: [{ kind: 'session', sessionId: 'session-xxx', text: 'P300 完成' }] })
```

旧路径（不带 `requestId`，标题带环节编号）继续可用，但只做标题带号兼容、不授予 P284 结构化任务模式与写范围；完整行为以本 README 各 P-series 小节与错误消息为准。

## 工具

| 工具 | 用法 |
|---|---|
| `dispatch_stage({ requestId, name, taskType, content, goalId, ... })` | **总控派发默认单入口**（`dispatchEvent:true`）：一次完成编号→发单→开窗→登记→投递；`content` 六字段（验收目标/已知事实/要做的事/判据/边界/回报格式）；可选 `part`/`prefix`/`orderPath`/`writePaths`/`newChildGoal`/`requireMostSpecific`/`allowParallel`。`requestId` 幂等、失败可续跑；仅本项目总控可用，员工/商讨/探查预设拿不到。 |
| `dispatch({ targets, maxConcurrent? })` | **唯一发送入口**。`targets` 一次给齐这一批，同轮给多个对象派单或补注放在同一次调用里，不要分多次；每项二选一：`{ kind:'new', title, cwd?, preset?, provider?, model?, reasoningEffort?, goalId, newChildGoal?, skills?, brief }` 或 `{ kind:'session', sessionId, text, skills? }`。`skills` 只认本项目总控且设置 `allowWorkerSkills=true`（P207），详见下文与「P207」节。 |
| `report_progress({ summary, next?, phase?, blocker?, evidence? })` | 员工在中途留检查点；长任务每完成一个主要阶段、遇到阻塞、阻塞解除时调用，短任务不必调用。只记进度，不改状态、不代表验收。成功返回 `{ ok:true, id, at, round }`。详见下文「进度检查点 report_progress」。 |

`handoff` 在 `@local/dsh-handoff` 里；它那份 `guard.js` 只是本文件的薄壳（`export *`），判据只有这一份。

### dispatch 的两种目标

- **`kind:'new'`（总控）**：开新窗并投首条指令。`title`、`brief` 必填；`cwd` 可选，省略时开进 `<调用方 cwd 命中工程根>\<employeeDir>`（缺省 `员工资料`，`config.employeeDir` 可改；不在工程根内就拒）；显式给 `cwd` 就按原样用，且必须在已登记的工程根下。`preset` 省略时按任务类型选默认（P296）：`taskType:'只读探查'` → `explorer`，`taskType:'实施'` 或缺省 → `config.defaultPreset`（缺省 `worker`）；显式 `preset` 原样优先。**P284/P296 预设缺失安全阻断**：只有 `FALLBACK_ALLOWED_PRESETS` 显式白名单内的偏好预设才摘预设重开一次（`preset-fallback`/`fallbackAllowed:true`）；`worker*`/`explorer`/`discuss`/`cordis`/`chat`/`minimal`/`ptc` 等权限边界预设与未知预设一律不重试、不建窗，返回 `preset_unavailable`（不写继承/不 attach/不建目录）。`provider` 与 `model` 必须成对，`reasoningEffort` 需要模型；调用方没传的模型字段先用设置文件的 `defaultProvider/defaultModel/defaultReasoningEffort`，再回落宿主默认。`goalId` **必填**（P255/P9）：目标稳定内部 id（形如 `goal-0123456789ab`，不是 G1/G5.4），须属于该新窗 cwd 对应工程的 `目标树.json`，`source=confirmed`、`status=active`；同一环节只能属于一个目标。缺目标/非字符串/格式错/不存在/候选或非正式/非进行中/已挂别的目标一律在建会话、占槽、写发单与记账之前拒绝且零副作用，不再允许不挂目标。目标下已有进行中的子目标（非最具体）默认放行并在结果 `warnings` 写明“不是最具体目标”；显式 `requireMostSpecific:true` 才严格拒绝（`goal_not_specific`）。自动登记时经 `记账.py attach --目标` 把新环节挂到该目标。`newChildGoal` 可选（总控拆解，只在建环节同笔发生）：`{ title, acceptance, basis }` 三项必填，`goalId` 为父目标（须进行中）；同一次提交建子目标（`来源=总控拆解`、依据/创建者/创建时间）并把新环节挂到它下面；从用户目标起最多拆解 2 层（默认 2，可配 1–3），超限/单独拆解被拒；带 `newChildGoal` 时即使 `autoStage:false` 也自动完成该次登记。新路径 `stageId` 与预留号不一致时以预留号为准，不拒绝，差异写进结果 `warnings`。每项依次建会话 → 定模型 → 命名 → 投递，并补工作区归属；成功后写「会话/继承」并自动登记。单窗/批量都只走这一条路径与这一套槽位队列。成功项含 `sessionId`、`messageId`、`taskId`、`goalId`（同笔拆解时为子目标 id，并带 `parentGoalId`）。**P284 结构化任务/写范围**：带 `requestId` 的新路径可带 `taskType`（`实施`/`只读探查`，缺省 `实施`）与 `writePaths`（相对工程根的文件或目录前缀数组；只读探查必须为空）；登记时经 `记账.py reserve-stage/attach` 校验并写入账本 `环节[].任务模式/授权写路径`。旧无 `requestId` 入口不授予结构化写权限（不写任务模式→未知按最严，等同只读探查）。写路径规范化/受保护/跨工程/符号链接校验与错误码见 `总控\契约\账本-v1.md` 第 10.6 节。
- **`kind:'session'`（总控或在册员工）**：向已有会话投一条消息，可唤醒不活跃会话；正文前缀按收件人方向自动加，不要自己加。`sessionId` 必须以 `session-` 开头，`text` 不能为空；不接受 `title/cwd/preset/provider/model/reasoningEffort/brief/newChildGoal` 等新窗字段；带非空 `goalId` 或 `newChildGoal` 返回 `goal_not_applicable`，带其它新窗字段返回 `session_fields_not_allowed`，均不投递。总控点名投任意会话，原目标不重写，成功项 `sessionId` 是实际目标。员工/只读探查只可单条发本项目总控：其 `sessionId` **只作调用形状**，实际收件人由当前账本解析（见下节 P212），返回与日志里的 `sessionId`/目标也是实际总控，而不是员工传入的字面值。成功项含 `sessionId`（实际目标会话）、`messageId`、`taskId`。
- **整批语义**：最多 50 项；`maxConcurrent` 默认 4、范围 1–8（大于 8 按 8），只限制总控这一批并发，不改变全局执行容量 `maxRunningWindows`（由共享解析器给出 effective，范围 1–8；新安装缺省 1）。`results` 顺序与 `targets` 一致，一项失败不拖垮其它项；`ok` 仅在 `failed === 0` 时为 true。返回 `{ ok, total, succeeded, failed, queued, results }`；`results[i]` 形如 `{ index, kind, ok, sessionId?, messageId?, taskId?, goalId?, parentGoalId?, warnings?, queued?, ticketId?, position?, error? }`。P293 起 `kind:'new'` 每项另有可选子结果 `outcome / window / registration / seal / delivery / queue`（旧字段、顶层 `queued` 口径与旧 `ok` 语义不变；见下方 P293 节）。`kind:'new'` 超出有效容量时**不计失败**，该项回 `{ ok:true, queued:true, ticketId, position }`，槽一空按先进先出自动执行并写日志；排队超过 `queueTimeoutSeconds`（缺省 600）标 skipped、写原因、移出队列且不开窗（设为 0 表示不超时）。空数组或超 50 项整批 `ok:false`，一条都不投。非法/缺 `goalId`、`requireMostSpecific:true` 时的非最具体目标或拆解声明非法只令该项失败（不建会话、不占槽），其它项照常；非最具体默认成功并带 `warnings`。
- **可选 `skills`（P207，只认总控且开关开）**：两种目标都可带 `skills: string[]`，值是包内已安装技能名（现扫 `lib\presets\技能\<名字>\SKILL.md`，当前仅 `word-doc`）。只有本项目总控调用方且设置文件 `allowWorkerSkills === true` 才生效；通过后只在该目标本次投递正文末尾追加一段 `〔技能授权｜本次有效〕允许使用：<名字>；入口：<SKILL.md 绝对路径>；用已有读文件工具读`，不预装 SKILL.md 内容、不注册技能工具、不改权限。非总控带字段返回 `skills_forbidden`，开关关返回 `skills_disabled`，非法类型返回 `skills_invalid_type`，未知名字返回 `skills_unknown`；四者都是整批结构化失败（`total` 为原目标数、`results:[]`、`error:{name:'DispatchInputError',code,message}`），在任何建会话、占槽、建任务、投递、写日志之前返回，零副作用。不传 `skills` 时行为逐字不变；`skills: []` 视为无授权、不追加段。

## 进度检查点 report_progress（P164）

员工工具：给总控和后续看板留一条「现在到哪、下一步、卡在哪」。它**不走** `evaluateGuard` 的总控身份关，也不改 `ORCHESTRATOR_TOOLS`；`guard.js` 只提供两个纯函数 `normalizeProgressInput` 与 `progressCandidateStages`。

**入参**（与 `记账.py checkpoint` 同一套 trim 与限长，工具先验，脚本再验）：

| 参数 | 类型 | 约束 | 写入 |
|---|---|---|---|
| `summary` | 必填字符串 | 去首尾空白后 1–200 字 | 进展摘要 |
| `next` | 可选字符串 | 去首尾空白后 0–200 字 | 下一步 |
| `phase` | 可选字符串 | 去首尾空白后 0–200 字 | 当前阶段（按任务实际，不设固定阶段） |
| `blocker` | 可选字符串 | 去首尾空白后 0–200 字 | 当前卡点 |
| `evidence` | 可选字符串数组 | 最多 3 条，每条去首尾空白后 1–300 字 | 证据路径列表 |

缺省可选项写 `""` / `[]`；字符串一律去首尾空白后写入。

**身份与状态**：从 `exec.agent.session.id` 取调用会话，在登记表里每个已登记项目的账本 `环节[]` 中找 `员工窗口 === 调用会话` 且 `状态` 为 `已发` 或 `进行中` 的环节：

- 恰好 1 条 → 写；写入的 `id` 就是该环节，`window` 是调用方会话，`round` 是写下时该环节的 `退回次数`。
- 0 条（没登记、普通窗、总控窗、环节已 `待验收` / 终态）→ `{ ok:false, error:{ name:'ProgressGuard', code:'not_registered', message } }`。
- 超过 1 条（同一窗口登记了多个在办环节，分不清）→ `{ ok:false, error:{ name:'ProgressGuard', code:'ambiguous_window', message } }`。
- 参数不合法 → `name:'ProgressInputError'`，`code` 为 `invalid_summary` / `invalid_phase` / `invalid_next` / `invalid_blocker` / `invalid_evidence`。

被拒时不抛异常、不起脚本、不写任何文件。

**落盘**：只经该项目账本同目录的 `记账.py checkpoint --id … --window … --summary … [--phase …] [--next …] [--blocker …] [--evidence …]` 追加到 `<账本目录>\进度检查点.jsonl`。解释器口径 `config.python` → 环境变量 `DSH_PYTHON` → `python`。本插件不直接写 `进度检查点.jsonl`，也不写账本 JSON。

**返回**：

- 成功 `{ ok:true, id, at, round }`；`at` 取自脚本输出，就是写进文件那行的带时区偏移 ISO 时间。
- 脚本非零退出 → `{ ok:false, error:{ name:'ProgressError', code:'script_failed', message } }`，`message` 是脚本 stdout / stderr 原文（没输出时写明退出码）。
- 脚本起不来或抛异常 → `{ ok:false, error:{ name:'ProgressError', code:'spawn_failed', message } }`；其它意外 → `code:'unexpected'`。一律不抛异常、不改其它文件。

字段与契约见 `总控\契约\账本-v1.md` 第九节。

## 守卫

发送调用执行前都过 `guard.js`，次序固定：

```text
⓪ 项目登记表 <DSH_HOME>\storages\指挥项目.json 不存在 / 坏掉 / 空  → not_registered（全拒）
① 总开关：账本\指挥总开关.json（兼容旧的 账本\桥接开关.json）写着 enabled:false → 全拒
② 调用方 cwd 不命中任何已登记工程根（按最长前缀）                → not_registered
③ handoff 的调用方 != 账本.总控.sessionId；账本没有总控或调用方不是它 → not_orchestrator
④ dispatch 的调用方不是总控：
   在册员工/只读探查（唯一身份解析：账本 环节[].员工窗口，或未登记但在途且会话头预设为 worker* 或 explorer）
   只可发恰好 1 条 kind:'session'，只传 kind/sessionId/text（以及既有 skills 校验）；
   员工的 sessionId 只校验形状，实际收件人由 resolveReceiptRoute() 按当前账本实时解析；
   员工 kind:'new'/多条/混合/夹带新窗字段 → dispatch_employee_scope；
   账本定不出当前总控（含总控为空）→ target_not_orchestrator 且零投递；
   普通窗/商讨窗/未登记非 worker 会话 → not_orchestrator
⑤ 总控的 dispatch kind:'new' 显式 cwd 不在已登记工程根下 → not_registered
⑥ 总控的 dispatch kind:'session' 可投任意会话，原目标不改；员工回执已按当前总控改写实际投递目标
⑦ handoff 的 confirm 不是逐字「交接」                            → need_confirm / confirm_mismatch
```

- 总控身份只看账本：`账本.总控.sessionId` 等于调用方才有全部能力；`handoff` 始终只给总控。接管只有一个入口——输入框上的「指挥」开关（`@local/dsh-input-switch` 的 `/api/p9-switch`），任何窗口都不能靠调一次工具把自己登记成总控。
- 员工回执身份与收件人见下节 P212：登记在账本 `环节[].员工窗口` 的窗优先认派活项目，没登记但在途的 worker*/explorer 才按 cwd 归属；项目归属与此刻总控由 `resolveReceiptRoute()` 一处解析，员工主动回执与收工自动回执共用。普通窗、商讨窗、拿不到会话 id 的调用全拒。P284 起全部调用方共用 `lib\common\window-identity.js` 的 `resolveWindowIdentity`；`指挥开关.json` 的「继承」只留 UI/兼容读取，不再是角色/权限来源。
- 守卫拒绝只写一行 rejected 日志，不开窗、不投递、不写账本、不建员工目录；只有账本总控本人可调 `handoff`，也只有总控能开新窗或批量派活。
- 指挥开关形状 `{ "默认": false, "会话": { "session-…": true }, "继承": ["session-…"], "note": "…" }`；文件不存在 = 全关；某会话有值用它、没值用「默认」。它只留 UI 状态与「继承」记录，不参与准入。
- `dispatch` 的 new 目标成功，会把拿到的 sessionId 同时写进「会话」与「继承」（自动继承）；写失败只记一行 `switch-write-failed`。客户端靠「在不在 `继承` 里」认出员工窗。
- 被拒只追加一行日志，不投递、不开窗、不动账本。
- `dispatch` 的 `kind:'new'` 不传 `cwd` 时，新窗目录按调用方 cwd 命中的工程根算成 `<工程根>\<employeeDir>`（缺省 `员工资料`，不存在就建）；算出来的目录不在工程根下就拒，不把窗开出去。

## 命令

本插件不注册任何斜杠命令。接管的入口只有输入框上的「指挥」开关（`@local/dsh-input-switch` 的 `/api/p9-switch`，`op=takeover`）：点开 → 二次确认 → 登记项目、写账本 `总控.sessionId`、打开本会话的开关，只回一行结果。

## P284 统一写范围守卫（含原 G20/P101）

全局 `AGENTS.md` 的「任务与记忆」是硬注入，员工窗会照着建 `任务记录.md`。本插件在 `tools/pre-execute` 上挂一条拦截：

- 挂在 `tools/pre-execute`，每次执行按 `resolveWindowIdentity` 现算身份/任务模式：覆盖 `write`、`edit`、`apply_patch`（解析 Add/Update/Delete/Move to 全部目标，任一处越界整单拒，解析失败拒）、`str_replace_editor`（`view` 只读放行）、`document_convert`/`document_recalculate`、`report_progress` 与 shell（`pwsh`/`bash` 等）。
- 实施模式只可写本环节目录（账本 `环节[].目录`）与 `授权写路径` 清单内路径；清单外产品/规则/配置/账本/受保护路径/跨工程/`..`/绝对路径/UNC/符号链接逃逸全拒并返回稳定错误码。
- 只读探查与未知模式只可写本环节目录；`document_*`、`report_progress` 一律拒绝（`employee_action_not_allowed`）。shell 对实施、只读探查与商讨模式（role=normal + mode=discuss）放行，属已知残余（写入无法按路径清单约束，规则禁止借它越权写）；未知模式关闭 shell。**实施模式的 shell 保留为已知残余**（员工需跑测试），不算已被路径清单覆盖；宿主层收紧建议见过程稿/未解项。
- 员工窗任何写工具目标文件名 `任务记录.md` 都拒绝（`employee_no_memory_file`）；账本数据/生成脚本仍拒（`employee_no_ledger_write`）；其他环节目录仍拒（`employee_no_other_stage`）。总控与普通（非商讨）窗放行；商讨模式不获得项目写权限，写工具只额外放行商讨方案文档，shell 只做查证与最小诊断，不得借它写产品、规则、配置、账本、别人目录或越出商讨方案文档范围。

## 日志

每次投递向 `%DSH_HOME%\logs\指挥-投递.jsonl` 追加一行（`config.logFile` 给绝对路径时以它为准）：
`{ at, tool, step, via, batch, index, fromSessionId, taskId, targetSessionId, messageId, ok, error }`，
`step` 取 `created` / `ran` / `deleted` / `fallback` / `flush` / `retract` / `steer-unconfirmed` / `error` / `rejected` / `switch-write-failed` / `probe`；
`via` 取 `followup` / `steer`：目标正在跑一轮就走 steer（当前这轮下一步可见），其余一律 followup；
`fromSessionId` 是发起调用的窗口 id（`exec.agent.session.id`），成功行与拒绝行都写；
`batch` 是 dispatch 本次调用的 uuid，`index` 是该目标在 targets 里的下标（自动回执旁路为 `null` / `0`）；单条 dispatch 也是正常的一批。
`rejected` 行额外带 `code`、`sessionId`、`cwd` 与 `execKeys/agentKeys/sessionKeys/headerKeys`（探测 exec 用）。
日志写失败不影响投递。删除不撤回已排队消息，故任务兜底时间设为 1 小时后触发。

## 收工事件（P153）与开工事件（P32）

员工窗 turn/end 走完收工那条路（`handleAgentStatus` 认 `idle`）时，除了进内存环形缓冲给提醒弹卡用，还向
`<DSH_HOME>\logs\收工事件.jsonl` 追加一行 JSON：`{ at, sessionId, stage, project }`，UTF-8、一行一条、只追加。
员工窗进入 running（`handleAgentStatus` 认 `running`，含总控或用户新消息唤醒）时向同目录 `开工事件.jsonl` 追加同形一行；
员工窗判识与收工同口径（预设 `worker*`/`explorer` 或账本 `环节[].员工窗口`），总控、普通、商讨与子代理窗不记。

- 落点是 `idleEventFile()` / `runningEventFile()`：`DSH_HOME` 运行期现算（缺省 `~/.dsh-new`）；
- 目录不存在就建；写失败只在 stderr 告警一行，收工、开工与自动回执照旧，不中断、不抛；
- 收工两样同源：没接缓冲的调用方两边都不写，不会只落盘一半；开工事件不依赖缓冲；
- 看板插件读这两份文件判「已发 / 进行中，但员工窗其实已经收工了」或「再次开工按在跑」，口径见
  `lib\board\docs\DETAIL.md` 的「已收工」一节。账本一个字节都不动。
- 单测把 `DSH_HOME` 指到临时目录（`tests\收工事件落盘.test.mjs` 与本目录另两个会走到收工的用例），
  绝不写开发机那份真 HOME。

## 装卸

装：用宿主 `plugin_manager(action="install_bundle", target="<本包目录>")`（指向解压后的 `dsh-command-deck` 目录）；已装过需先 `remove_bundle` 再装。
卸：`plugin_manager(action="remove_bundle", target="@local/dsh-dispatch")`。

装完按「运行态生效」三件套判，不要求 `application: applied`：

1. **行为是新版**：调工具，返回的文案、参数面、拒绝码与磁盘源码逐字一致。
2. **`fiberPhase:"active"`**：`plugin_manager(action="list_plugins")` 里 `include:dsh-dispatch` 条目 `enabled:true`、`fiberPhase:"active"`。
3. **配置一改行为就变**：改 `cordis.patch.yml` 的 config（`logFile` / `employeeDir` / `registryFile`）或项目登记表，行为与落点立刻不同，无需重启。

`application` 只作旁证：本地 `link:` 包可能回 `restart-required`（`restartReason:"unmanaged-plugin"`），不是装包失败；三件套全过就不必重启，任一条不过才重启。

profile 用 `link:` 指到本目录，改完源码重新装一次，新开窗口即见 `dispatch` 与 `report_progress`（默认关闭的事件工具不出现）。

## P185：总控合成事件（默认关闭）与短回执

- `flow.js` 新增 `dispatch_stage`（一次完成编号/发单/开窗/登记/投递）与 `accept_stage`（提交总控已给出的裁决、结论、点名挂账与要求变更，写后刷新派生）。P16 起根 `cordis.patch.yml` 的 `dsh-dispatch.config.dispatchEvent` 默认 `true`（`dispatchEvent:false` 可回退旧两步）；`acceptEvent` 仍默认 `false`。两者仍只在配置显式 `true` 时注册。员工、商讨、探查预设的 deny 列表都摘除它们，执行时再按本项目账本 `总控.sessionId` 判定身份；只读 `op:"event"` 与写路径同闸，非本项目总控或关闭时拒绝且不返回事件数据。
- `requestId` 幂等：同一请求同载荷重放返回原结果或从事件流水续跑，不重复开窗/占号/加 D/G/R/退回次数；校验失败零副作用；部分失败返回已完成/待完成清单，不报已发成功；派生刷新失败返回「账本已落、待刷新」，重放只重刷派生。事件记录在影子工程 `账本\流程事件.json`（追加流水 `流程事件.jsonl`）；只在显式启用后的工程写，本单不碰真实账本。`accept_stage` 的 `rejectionReason` 以 `退回说明` 原话留存，`evidence` 校验后按 `证据`（规范化路径、给出哈希、实测哈希、哈希一致）留存进事件记录、追加流水首行与返回结果，重放内容一致。明细用工具入参 `op:"event"` + `requestId` 只读查（仅本项目总控）。
- `accept_stage` 不接受目标完成/自动停用类字段，回执固定写「目标未改动（不自动确认目标达成）」。04 方案的适用类型/关联环节/自动停用/恢复守卫不在 P185 这单。
- P255 起 `dispatch_stage` 的 `goalId` 必填（见下节 P191/P255）；唯一发送工具 `dispatch` 的 `kind:'new'` 同步必挂目标。
- 详细输入输出与模板见 `派发事件与短回执.md`、`只读探查发单模板.md`；隔离单测见 `tests\流程事件.test.mjs`（注入假后端与临时账本，不真开窗、不写真实设置/账本）。

## P186：目标事件工具 `goal_event`（默认关闭）

- `flow.js` 新增 `runGoalEvent(args, env)`；`index.js` 仅在 `cordis.patch.yml` 的 `dsh-dispatch.config.goalEvent === true` 时注册工具 `goal_event`，默认 `goalEvent: false`。员工与商讨预设 `deny` 列表都加入 `goal_event`，执行时再用 `identityError` 验本项目账本 `总控.sessionId`；关闭、员工、普通窗、其他项目总控一律拒绝且零写盘。
- 入参 `requestId`（稳定幂等键）、`action`（`create/adjust/abandon/achieve/candidate/confirmCandidate/decompose/configureDepth`），按动作带 `id/title/parentId/acceptance/quote/ref/basis/source/newTitle/layer`；工具只机械调用账本目录 `记账.py goal-event`，返回短回执 `{ok,requestId,action,goalId,summary,next}`。`decompose` 单独调用被拒（拆解只在建环节同笔发生）；`candidate` 建顶层候选（不生效）；`confirmCandidate` 依用户原话+出处转正式用户目标；`configureDepth` 配置拆解层数上限 1–3（默认 2）。
- 创建/调整/放弃只记录用户明确指示：必须带 `quote` 原话与 `ref` 出处；`achieve` 可由总控判定记录（`source:"总控"` 且带 `basis`）或记录用户确认（`source:"用户"` 且带原话/出处）。程序不按进度到顶或任务全 pass 推断完成。
- 同一 `requestId` 同内容重放返回原结果；同 `requestId` 不同内容冲突拒绝；目标树与关联要求自动停用同一逻辑事件落盘，日志为 `<账本目录>\目标事件.jsonl`。`accept_stage` 新增 `requirements[]` 透传 `适用类型/关联环节`，任务终态经 `记账.py set-state` 自动停用任务型要求；`accept_stage` 仍不自动确认目标达成。

## P191/P255：目标必挂、最具体、总控拆解与候选（`goalId` / `newChildGoal` / `attach --目标` / `link-stages`）

- **唯一真相源**：读侧仍只认 `<账本目录>\目标树.json` 的 `goals[].stageIds`（`lib/board/panorama/contract.js` → `bundle.js` → 全景原有「展开 N → 总控拆解 · 员工环节 → 点环节 → 打开员工会话」）；`要求.json 关联目标`、`目标树.json requirementIds` 不混用，也不新增第二套关联字段。
- **必挂目标（四个建环节入口统一）**：`dispatch` 的 `kind:'new'`、`dispatch_stage`、`记账.py attach`、`记账.py add-stage` 一律要求目标稳定内部 id（`goal-<12位十六进制>`，可带 `-序号`）。缺目标、非字符串/格式错、目标不存在、非正式确认（`source!=='confirmed'`，候选不生效）、非进行中（`status!=='active'`）、同一环节挂第二个目标，全部在写发单、占号、建会话、写窗口与改任何账本之前拒绝且零副作用；已删除「不挂目标也能开窗/登记」的旧兼容路径。
- **最具体与唯一目标（P9：默认告警、可选严格）**：目标下已有进行中的子目标（含更深层后代）时，默认仍放行并把「不是最具体目标」写进 warnings / 输出「警告：」行（建议优先挂最具体子目标）；显式 `dispatch`/`dispatch_stage` 的 `requireMostSpecific:true` 或 `记账.py reserve-stage`/`attach`/`add-stage` 的 `--要求最具体` 才严格拒绝。`link-stages` 仍只收进行中且最具体的目标；同一环节只能属于一个目标。`link-stages --by <本项目总控会话id> --目标 <稳定id> --环节 <P1> [--环节 <P2> …]` 为总控专用回填/改挂：`--环节` 也可给 JSON 字符串数组（`'[]'` 清空），每个编号必须在 `账本.json` 存在，同一环节已在别的目标下时拒绝；只写 `目标树.json`，写前写后留底、写后回读，失败零改动，同集合重放不写盘。
- **拆解只在建环节同笔发生**：`attach`/`add-stage` 带 `--新子目标 <标题> --新子目标验收口径 <口径> --新子目标依据 <依据>`（可选 `--新子目标id`），或 `dispatch`/`dispatch_stage` 带 `newChildGoal:{title,acceptance,basis}` 时，在同一原子提交里建子目标并把新环节挂到它下面；父目标须进行中，标题/验收口径/依据必填，子目标节点带 `来源:"总控拆解"`、`依据`、`创建者`、`createdAt` 与历史。单独拆解（`goal-event --动作 拆解`）被拒；从用户目标起向下最多连续拆解 2 层（用户目标→子目标→孙目标），默认 2、可配置 1–3：目标树顶层字段 `拆解层数上限`，用 `goal-event --动作 拆解配置 [--层数 N]` 可读可改（越界拒绝），拆解失败零副作用。
- **顶层候选与用户权限**：`goal-event --动作 顶层候选` 建 `source:"candidate"` 的顶层候选——不生效（不算进行中、不能挂环节/派任务、不进进行中目标与完成提醒）；用户明确确认（`--原话 --出处`）后用 `goal-event --动作 确认候选 --id <稳定id>` 转正式用户目标（`source:"confirmed"`、`来源:"用户"`）。创建正式顶层目标、调整/放弃用户目标、改验收口径仍只认用户明确指示（`--原话 --出处`）。总控可调整/放弃/完成自己拆解的子目标（记 `--依据`，不动父目标）。用户目标登记完成前，其下进行中的子目标须先逐个收口；仍有进行中子目标时拒绝完成。
- **显示**：全景目标节点显示来源（用户 / 总控拆解）与依据；旧节点缺新字段时按用户来源显示；`source:"confirmed"` 的旧正式目标仍被所有读侧认作正式目标，旧节点与旧环节保持原样可读、不自动回填。
- **派活工具**：`dispatch` / `dispatch_stage` 的 `goalId` 必填；先核对存在、`source=confirmed`、`status=active` 与同环节唯一目标，失败码 `goal_invalid`（缺/格式/不存在/非 confirmed/无效节点）、`goal_tree_invalid`（缺树/坏树/坏 stageIds）、`goal_not_active`、`goal_conflict`、`goal_depth_exceeded`（拆解层数超限）；`goal_not_specific` 只在 `requireMostSpecific:true` 时出现，默认非最具体目标成功并带 `warnings`。`dispatch` 在申请槽位、建会话之前逐项校验，非法只令该项失败、不建空会话不占槽；`kind:"session"` 带非空 `goalId` 或 `newChildGoal` 返回 `goal_not_applicable`。`dispatch_stage` 在写发单、占号、开窗之前整单校验拒绝；默认后端登记时追加 `--目标` 及（同笔拆解时）`--新子目标…`，回读 `目标树.json` 确认链接后才算登记成功；事件重放/续跑不重复开窗、不重复链接；结果带 `warnings`（非最具体、`记账.py` 警告等）。
- **隔离自检**：`node --test 成品/dsh-command-deck/lib/dispatch/tests/*.test.mjs`（含 `任务挂目标.test.mjs` 与 `P255_目标必挂与总控拆解.test.mjs`：必挂/最具体/唯一目标/同笔拆解/层数 1–3/候选与用户权限/完成门禁/幂等/显示与 help/文档）。

## P256：待处理新口径与同笔收销

- **待处理新字段与校验**（`账本\挂账.json`）：新条目为 `编号 / 关联目标 / 类型 / 来源环节（可选）/ 标题 / 影响 / 下一步 / 细节（可选）/ 状态`。`标题`、`影响`、`下一步`、`类型`、`关联目标` 必填非空（不设字数上限）；`类型` 只收 `验证 / 用户要求 / 后续事项`；`关联目标` 必须是 `目标树.json` 中 `source=confirmed` 且 `status=active` 的目标稳定内部 id。同一目标下已有未清且 `标题`（去首尾空白后）相同的条目时拒绝新增并给出已有编号。旧条目（只有 `编号/内容/清偿批次/状态`）保持可读，新写入不依赖 `清偿批次`。
- **独立写入口**：`记账.py add-debt --by <本项目总控sessionId> --编号 G# --目标 goal-… --类型 验证|用户要求|后续事项 --标题 … --影响 … --下一步 … [--细节 …] [--来源环节 P#]` 只用于非验收来源的后续事项；只本项目总控可写（`--by` 显式且去空白后等于账本 `总控.sessionId`，不读环境变量兜底），失败零改动。`clear-debt --by <本项目总控sessionId> --编号 G# --原因 … --结果 …` 只本项目总控可写，`--原因` 与 `--结果` 必填非空（结果为可核对结果/证据引用：路径、`决策:D#`、回执或具体核对结论；不要求是文件路径、不设长度上限），条目不存在或已清拒绝且零改动；核销写入条目 `清偿原因` 与 `清偿结果` 并记入流水，写后回读不一致则回滚。旧已清条目缺 `清偿结果` 保持可读（不迁移、不补写、不复活）。`show --id G#` 可回读新旧字段。
- **`accept_stage` 同笔收销**：`addDebts` / `conditionalGaps` 每项只给 `{类型, 标题, 影响, 下一步, 细节?}`（总控只给内容与类型，不填 `关联目标`/`来源环节`）；`clearDebts` 每项 `{编号, 原因, 结果}`（原因与结果必填非空；结果=可核对结果/证据引用）。`verdict=pass|conditional` 时，`记账.py set-state --by <总控sessionId> --id P# --to pass|conditional --新增待处理 '<JSON>' --清偿待处理 '<JSON>'` 在同一 `commit` 里完成状态迁移与待处理新增/核销（连同承接计划、任务终态要求自动停用）：`关联目标` 自动取该环节唯一挂的 confirmed+active 目标，`来源环节` 自动写该环节编号；环节没有目标/挂多个目标/目标不合法、同目标重复未清标题、字段或类型不合法、清偿条目不存在或已清、清偿条目与本次环节无同笔关系（既不是 `关联目标`=本环节在目标树里唯一挂的 confirmed+active 目标，也不是 `来源环节`=本环节编号）、原因或结果空、新增与核销编号冲突等任一不合法整笔拒绝且零改动；落盘写 `清偿原因` 与 `清偿结果` 并回读校验。`verdict=reject` 仍走既有 `reject` 计数，不接受新增待处理，清偿按 `clear-debt --原因 --结果` 单独核销（同笔关系校验同样适用于 `clearDebts`）。没有遗留项时只执行通过，旧行为不变；同一 `requestId` 重放返回原结果，不重复新增/核销/记账。自动验收 `runAutoAccept` 不碰清欠/挂账/要求/目标，保持不变。
- **债务写入口身份边界（P304）**：`add-debt`、`clear-debt` 与带 `--新增待处理`/`--清偿待处理` 的 `set-state` 仅本项目总控可通过：必须显式给 `--by` 且等于账本 `总控.sessionId`，不读 `DSH_SESSION_ID` 兜底；缺失/不匹配/无总控一律拒绝且零写盘，错误文案指出需显式 `--by` 与当前账本总控会话。不带债务选项的 `set-state`（`completion-gate` / `idle-auto-pending` / `acceptance-engine` 等自动待验收）保持原行为；`rewrite-debt` 原有 `require_controller` 保持。总控核对后手工清历史留存走 `clear-debt`（显式总控 `--by` + `--原因` + `--结果`），不受验收同笔关系限制。
- **存量改写入口**：`记账.py rewrite-debt --by <本项目总控sessionId> --编号 G# --目标 goal-… --类型 … --标题 … --影响 … --下一步 … [--细节 …]` 逐条把未清旧条目补齐新字段，保留 `编号`、`状态`，原 `内容` 自动进入 `细节`（与本次 `--细节` 以空行相连）；单条原子写、写后回读、失败零改动；非本项目总控、已清条目、重复标题均拒绝。真实数据由总控验收后自行调用。
- **显示与统计回退**：全景待处理先显示 `标题`、`影响`、`下一步`，`G编号` 与 `类型` 作小标签，`细节` 折叠；按 `关联目标` 归属/筛选，旧条目沿 `来源环节`/关联环节/编号前缀/`清偿批次` 归属并用 `内容` 回退显示。`requirements-section.js` 的「待清理」行按 `类型` 统计（验证 / 用户要求 / 后续事项），未迁移旧条目按原 `清偿批次` 兜底归类，不报错、不丢计数。
- **帮助与自测**：`记账.py --help`、`add-debt --help`、`clear-debt --help`、`set-state --help`、`rewrite-debt --help` 同步字段与口径；隔离测试见 `lib\dispatch\tests\P256_待处理新口径与同笔收销.test.mjs` 与 `P277_清偿权限与结果.test.mjs`（夹具只写临时工程、复制当前 `账本\记账.py`，不读不写真实 `账本\挂账.json`）。

## P207：按需技能授权（`targets[].skills`）

- **白名单唯一来源**：每次调用现扫包内 `lib\presets\技能` 下带 `SKILL.md` 文件的子目录，名字即目录名；当前只有 `word-doc`（`SKILL.md` 绝对路径由本文件位置推导）。扫描不到或坏目录按空白名单处理，不回落固定名单；`../` 等路径穿越名字自然不在白名单。
- **三道闸（先整批校验，再动任何东西）**：①调用方必须是当前生效账本 `总控.sessionId` 对应的本项目总控（员工、只读探查、worker 预设窗、普通窗、商讨窗、别的项目总控都不行）；②设置文件 `%DSH_HOME%\storages\超级智能体-设置.json` 的 `allowWorkerSkills` 必须逐字为 `true`，缺键/缺文件/坏文件/字符串 `"true"` 等一律按关；③`skills` 必须是字符串数组、每项为非空字符串且命中白名单。任一项不成立整批拒绝、零副作用。
- **通过后的文字只加在带 `skills` 的目标**：`kind:'new'` 的 `brief` 与 `kind:'session'` 的 `text` 末尾追加 `\n\n` 与授权段（每项一行，多个按给出顺序去重；`skills: []` 不追加）。授权段含技能名与入口绝对路径，明确「用已有读文件工具读」；插件**不读取、不内嵌 SKILL.md 内容**，不注册 `skill` 类工具，不改预设、守卫或员工权限。同批未带 `skills` 的目标正文不受影响；`dispatch_stage` 与自动回执不走该字段，行为不变。
- **与权限守卫的关系**：员工调用带 `skills` 时，既有 `guard.js` 仍先做员工分向校验；通过分向（单条 `session` 给本项目总控）后由本插件返回 `skills_forbidden`，拿不到任何授权。普通窗等被守卫按原错误码拒绝。拒绝不建会话、不占槽、不建任务、不投递；本字段校验自己也不写投递日志或任何文件。
- **设置侧**：同一开关 `allowWorkerSkills` 由 `lib\switch` 存储、校验并在常驻设置页显示（员工窗只读）；总控每轮注入的〔多智能体工作台｜本机设置〕关闭时完全不含 `skill`/`技能` 字样，打开时只多一条「员工技能授权」要求。本插件只读这份设置、不写设置文件。
- **自测**：`lib\dispatch\tests\P207_技能授权.test.mjs`（6 条，临时影子工程 + 假宿主）：白名单路径与不传不变、new/session 授权段与不预装内容、关闭/坏类型/缺文件 `skills_disabled`、未知名字与非法类型整批拒绝、员工与 worker 带字段 `skills_forbidden` 且正常回执不受影响、非本项目总控被拒。真机工具表变化与重启后生效由总控挂账。

## P212：员工回执收件人按账本实时解析

- **唯一真相源**：`guard.js` 的 `resolveReceiptRoute({ registry|registryFile, sessionId, cwd, headerPreset })` 同时负责员工窗的项目归属与当前收件人；员工主动调用 `dispatch` 的守卫/执行和收工自动回执 `createAutoReceipt` 都调用它。每次调用现读账本，不缓存、不读发单文字、不接受员工传入的 `sessionId` 当收件人。
- **归属顺序**：先看登记表各项目账本的 `环节[].员工窗口`。跨项目时 cwd 所在项目的账本先跳过，优先认登记本窗的派活项目（多个候选取登记表顺序里第一个有总控的，否则第一个）；派活项目当前总控为空就空，不回落到 cwd 项目。只有所有派活项目账本都没登记、且会话头 `agentPreset === 'worker'` 的在途窗，才按 cwd 命中项目的账本取当前总控。普通窗、商讨窗、未登记非 worker 不因 cwd 命中就变成员工。
- **员工主动回执**：原入参形状照旧校验：恰好一条 `kind:'session'`，只传 `kind/sessionId/text`（`skills` 仍由 P207 拒绝），`sessionId` 仍须非空且以 `session-` 开头、`text` 非空；`kind:'new'`、多条、混合、非空 `goalId`、新窗字段仍整批拒绝且零投递。校验通过后，执行层把实际投递目标改写为解析出的当前总控：旧发单写旧总控 id 仍可送达新总控；账本总控为空/读不出时返回 `target_not_orchestrator`，零建任务、零投递；返回项 `sessionId`、`schedule` 目标、投递日志 `created/ran/deleted` 的 `targetSessionId` 都是新总控。正文仍以 `〔员工回执｜来自 <调用方会话>〕` 开头，原文不丢。
- **总控不变**：当前总控本人调用 `dispatch` 仍走总控分支：`kind:'new'`、`kind:'session'`、混合批与任意目标都按点名目标投递，不经过员工回执改写，也不会被重写到自己。
- **交接与手动接管**：不依赖 `handoff` 或 `switch` 的通知；`handoff`、连续再换总控、手动交出/接管造成的空窗与恢复，下一次调用按当时账本生效。自动回执在总控为空/读不出时只记 `receipt-skipped`，不投递。
- **自测**：`lib\dispatch\tests\P212_回执收件人实时解析.test.mjs`（独立临时夹具；含旧 id 修复前后复现、身份变化矩阵、无回落、权限兼容、总控点名、注入计数包装证明主动与自动两路径调用同一函数且结果一致）。

## P247：自动回执免自检口径（G216）

- **只在末条助手消息有 `回执.md` 路径时发。** `createAutoReceipt` 在员工窗 running → idle 且身份、节流、总开关都通过后，照旧先记收工提醒（内存环形缓冲）与收工事件落盘（`<DSH_HOME>\logs\收工事件.jsonl`），再检查末条助手消息里的 `回执.md` 绝对路径。
- **有路径照旧发**：正文仍是〔自动回执·无需回复〕的环节 / 会话 / 来源 / 回执路径 / 摘要五行，投递通道、前缀、失败日志与收件人解析（P212）不变。
- **没有路径不发**：免自检新口径下员工只发短完成讯息、不写 `回执.md`，这时不再向总控投递“回执：未识别，请到该环节工作目录取 回执.md”，只写一行 `receipt-skipped` 日志：`reason=no-receipt-file`，`detail` 写明无回执文件/免自检新口径，且不建任务、不投递。节流时间戳仍在本次记录，同一窗 10 分钟内后续 idle 继续按 `reason=throttled` 跳过。
- **不变项**：员工窗判识（预设 worker 或账本 `环节[].员工窗口`）、总控为空/账本读不出时只记跳过、总开关关闭 `reason=master-switch`、收件人实时解析、收工提醒与收工事件落盘全部不变。
- **自测**：`lib\dispatch\tests\P247_自动回执免自检口径.test.mjs`（有路径照发、无路径不发但收工记录照记、跳过日志字段、节流与总开关不变）；旧 `自动回执.test.mjs` 同步新口径。

## P248：总控回执收件箱与分批验收

- **只收回执类**：员工/只读探查短回执（`dispatch` 的 `kind:'session'` 由守卫判定来源是员工/探查窗并改写到本项目总控；返回项 `{index,kind:'session',ok:true,queued:true,inbox:true,sessionId:<总控>,receiptId}`）、自动验收通知/影子诊断（`acceptance_auto` / `acceptance_shadow`）、带 `回执.md` 路径的旧自动回执（`auto_receipt`；无路径仍按 P247/G216 记 `receipt-skipped` 不发）。总控派单、总控→员工补注、`dispatch_stage`、`handoff`、用户消息等原样直投，不进队列。P292 起完成类员工回报先登记完成信号并 `held:'run-end'`，运行结束确认/等价记录/异常结束释放后再按本批规则投递。
- **队列与持久化**：按项目总控会话分开存于 `<DSH_HOME>\storages\总控回执收件箱.json`（同目录临时文件 + rename 原子写；每条含原文 `prompt`、通道、来源会话、环节、尝试次数；P292 起另带可选 `round/stageId/complete/held/turnBoundary/status`，旧条目缺省兼容）；宿主重启 `apply` 时恢复并对每个非空队列按去抖排投（`tool=receipt_inbox`、`step=inbox-restored`）。
- **分批与合并消息**：每批最多 `receiptBatchSize` 条（设置键，缺省 2，认 1–4，非法/缺失回落 2；与 `maxRunningWindows` 同一份设置文件）；合成一条消息投给总控：批次头 `〔总控回执收件箱｜第 X 批｜本批 N 条｜队列余 M 条〕` 与「本批验完即可收工；剩余回执由插件在总控空闲时自动投下一批并唤起（总控不轮询、不等待、不自己开自动续轮）。」；每条一段 `〔i/N｜来源：员工回执/自动回执/自动验收通知/自动验收影子诊断｜来自 <会话>｜环节：<环节>｜通道：<通道>〕` 后保留原 `prompt` 逐字与到达顺序。
- **时机与续投**：首条入队后去抖 `receiptDebounceMs`（缺省 2000ms，≤5 秒）合批；总控 `agent/status` 为 `running` 时不投并清掉待投定时器，回到 `idle` 自动投下一批；投成功且队列仍有剩余时进入「等下一次 idle」状态，同一次空闲不连投，总控下一次回到空闲自动投下一批；队列清空不残留空队列。
- **不丢不重与健壮性**：投递成功后才从队列移除本批并落盘；失败给本批每条 `attempts+1`、留在队列、逐次记 `inbox-delivery-failed`，按 `receiptRetryDelayMs`（缺省 30000ms）重试，最多 3 次，到顶记 `inbox-retry-exhausted` 且留在队列不再自动重试（不挡后续新回执）；入队/冲刷前查账本环节状态，`pass` / `conditional` / `reject` / `作废` 的过期回执/通知丢弃并记 `inbox-dropped reason=stage_terminal`。日志步骤：`inbox-enqueued` / `inbox-batch-start` / `inbox-batch-delivered` / `inbox-delivery-failed` / `inbox-retry-exhausted` / `inbox-dropped` / `inbox-restored` / `inbox-persist-failed`。
- **工作法块工4**：口径以总控提示的统一工作法工4为准（本文件不复制）；收件箱分批、缺省与续投实现见上。
- **自测**：`lib\dispatch\tests\P248_总控回执收件箱.test.mjs`（归整 / 合批格式与顺序 / 运行时不投与 idle 续投 / 只收回执类 / 项目隔离与重启恢复 / 失败重试与上限 / 终态丢弃 / 工4 文案）；`P212`、`P207`、`即时送达`、`自动回执` 随新行为同步断言。

## P249：封存失败可见与保护项预检（G222）

- **封存前预检**：`acceptance.mode` 为 `shadow`/`enforce` 时，投递前封存钩子在 `sealV2` 之前先校验 `dsh-checks` 的 `integrity.protect` 与 `integrity.deliverables`：
  - `protect` 中被 `exclude` 排除的模式/路径、工程里不存在或没有进入封存基线的字面量、未命中任何基线文件的通配模式 → 预检失败，**不尝试封存**；原因写明 `integrity.protect[i]=模式`、被哪条 `integrity.exclude[j]=模式` 排除（或基线缺文件），并给出修法：删掉该 protect 项，或把该路径移出 exclude / 收窄 exclude 模式；缺文件则改正路径或补上文件。
  - `deliverables` 允许是尚未创建的新文件，但被 `exclude` 排除的模式/路径会在验收时观察不到改动 → 预检失败，写明 `integrity.deliverables[i]=模式` 与对应的 `integrity.exclude[j]=模式`，修法是把该路径移出 exclude 或从 deliverables 删掉该项。
  - 完整性预检失败记 journal `phase:"seal-failed"`（`reason` 以 `V2_VALIDATION_FAILED: dsh-checks 预检失败` 开头），规格解析/校验失败记 `phase:"seal-skipped"`（`reason` 为 `not-v2-checks`/`invalid-v2-checks` 等），都不写封存记录、不启动自动验收。
- **失败可见**：任何封存失败（预检失败、`sealV2` 抛错如 `STORE_INSIDE_ROOT`、发单不可读等）都让总控在派单当轮看到：
  - 投递日志 `<DSH_HOME>\logs\指挥-投递.jsonl` 写一行 `step:"seal-failed"`、`ok:false`、`reason`（预检为 `DSH_CHECKS_PRECHECK_FAILED`）、`detail`（具体原因与修法）、`tool`（`dispatch` 或 `dispatch_stage`）；
  - 返回结果新增**可选**字段 `warnings: string[]`：`dispatch` 的目标项带 `warnings`，整批顶层带汇总 `warnings`（含 `目标 i（kind）` 前缀）；`dispatch_stage` 结果顶层带 `warnings`。每条以 `〔封存告警〕` 开头，含具体原因、修法提示与「自动验收不会运行，也不会生成自动验收回执」；存在 `dsh-checks` 但封存被跳过（`not-v2-checks`/`invalid-v2-checks`/`seal-spec-invalid`/`seal-identity-mismatch`/`seal-spec-mismatch`）时同样产生可见告警，并写投递日志 `step:"seal-skipped"`。
  - 开窗、登记、投递与 `ok/succeeded/failed/queued` 语义不变（告警不算失败）；成功封存、无 `dsh-checks`、找不到唯一发单/无环节编号、`mode:"off"` 或未启用自动验收时不产生 `warnings`，结果形状与旧口径一致。
  - `kind:'session'` 补注路径不触发投递前封存，不产生封存告警。
- **总控怎么改**：看到 `warnings` 或日志里的 `seal-failed` 后，按 `detail`/`reason` 定位发单的 `dsh-checks`：① `protect`/`deliverables` 写了被 `exclude` 排除的路径 → 删掉该项，或把该路径移出 `exclude`；② `protect` 字面量在工程里不存在 → 删掉该项或改正路径；③ 其他封存失败（如 store 配到工程内）→ 修配置。修好后重新派单。
- **自测**：`lib\dispatch\tests\P249_封存失败可见与保护项预检.test.mjs`（protect/exclude 与 deliverables/exclude 冲突的原因与修法、基线缺文件、其他封存失败可见、成功封存无告警、无 dsh-checks/off 无告警、旧结果形状不变、dispatch_stage 非法 protect 含账本数据零副作用拒绝、合法规格封存与重放幂等、封存跳过告警可见、kind:'session' 路径）。

## P250：保护项与交付范围重叠预检

- **编写口径**：`integrity.protect` 只写不改的规则、脚本与运行时代码（如 `AGENTS.md`、`账本/记账.py`、`lib/switch/*.js`），不要写准备改的交付文件；准备改的文件只列进 `integrity.deliverables`。
- **封存前预检补一条**：`acceptance.mode` 为 `shadow`/`enforce` 时，投递前封存钩子在 `sealV2` 之前，除 P249 的 protect/deliverables 与 exclude/基线校验外，再判 `protect` 与 `deliverables` 重叠：
  - `protect[i]` 与 `deliverables[j]` 字面量同一路径；或 `protect[i]` 是通配模式（含 `*`/`?`）且其匹配集合与 `deliverables[j]`（字面量或通配模式）相交（例如 `lib/acceptance/**` 与 `lib/acceptance/v2/runner.mjs`，或 `lib/**/*.js` 与 `lib/acceptance/**`）。
  - 命中即预检失败，**不尝试封存**；原因写明 `integrity.protect[i]=模式` 与 `integrity.deliverables[j]=模式`、是「同一路径」还是「模式相交」、会触发 `PROTECT_MODIFIED`，修法是把该 `protect` 项删掉（protect 只写不改的规则/脚本/运行时代码）或把该路径移出 `deliverables`。
  - 判定只按模式集合做，不依赖排序与文件是否已在磁盘；`deliverables` 里尚未创建的新文件不被误判。字面量 `protect` 与通配 `deliverables`（如 protect `产品/受保护.txt`、deliverables `产品/**`）按本口径不做反向展开、不判重叠；这类清单若改到被保护文件，仍由验收末尾的完整性检查以 `PROTECT_MODIFIED` 兜底。
  - 无 `dsh-checks`、未启用自动验收（`mode:"off"`）或 protect/deliverables 无上述重叠时行为不变。
- **失败可见**：走 P249 同一条链路——journal 记 `seal-failed`（`reason` 以 `V2_VALIDATION_FAILED: dsh-checks 预检失败` 开头），投递日志写 `step:"seal-failed"`、`reason:"DSH_CHECKS_PRECHECK_FAILED"`、`detail` 含两项与修法；`dispatch` 目标项/整批顶层与 `dispatch_stage` 结果带可选 `warnings`，派活仍成功、结果旧字段语义不变。
- **自测**：`lib\acceptance\tests\P250_保护项与交付范围重叠预检.test.mjs`（字面量重叠、通配符重叠、不重叠与新交付文件不误报、无 dsh-checks/off 不报、dispatch 封存钩子可见告警、正常封存无 warnings 且旧形状不变）。

## P251：自动验收通知搭车与过期丢弃

### 自动投给总控的消息清单（收件箱只收这四类，其余直投不进收件箱）

| 类别 | 通道 | 来源 | 内容与作用 |
|---|---|---|---|
| 触发类 | `dispatch`（员工/只读探查短回执） | 在册员工或只读探查窗用唯一发送工具 `dispatch` 发单条 `kind:'session'`，守卫按当前账本实时改写到项目总控 | 正文以〔员工回执｜来自 \<会话\>〕开头，内容如「P251 完成」；是总控验收该环节的起点 |
| 触发类 | `auto_receipt`（旧自动回执） | 员工窗 running → idle 且末条助手消息带 `回执.md` 路径时由 `createAutoReceipt` 自动发 | 五行：环节 / 会话 id / 来源 / 回执路径 / 摘要；无 `回执.md` 路径按 P247/G216 不发（`receipt-skipped`） |
| 触发类（P312/G279 起） | `acceptance_auto`（自动验收执行通知） | 验收引擎 enforce 每次 run 的 `notify` | 环节、runId、模式、阶段、账本状态、机器判读、实际自动动作、规则版本、D 条、回执/证据路径与哈希、待人工项；P21 起正文内嵌同一份验收摘要文本（过期/失败时写未采用原因并退回原回执与证据行）；验收证据入口，总控空闲/重启恢复时也能自动唤醒投递 |
| 通知类 | `acceptance_shadow`（自动验收影子诊断） | 验收引擎 shadow 每次 run 的 `notify` | runId、阶段、机器建议、回执/证据路径与哈希、待人工项；P21 起正文内嵌同一份验收摘要文本（过期/失败时退回原回执与证据行）；只记录不改账本 |

总控→员工派单、总控点名补注、`dispatch_stage`、`handoff`、用户消息等不进收件箱，原样直投。

### 触发类 / 通知类与搭车

- 条目录入队列时记录类别 `kind`：`trigger`（员工/只读探查短回执、旧自动回执、P312/G279 起的 enforce `acceptance_auto`）或 `notice`（仅 `acceptance_shadow`）；旧队列没写类别时按通道回推。
- **G279 行为变更（P312）**：enforce 的 `acceptance_auto` 从通知类改为触发类——总控已空闲时入队即按去抖排投递；总控 `running` 时排队、回到 `idle` 自动投；宿主重启恢复时按当前通道重算 `kind`，旧持久 `acceptance_auto/notice` 升级为 `trigger` 后自动投出或按当前账本判过期丢弃。`acceptance_shadow` 仍是通知类，不单独成批、不唤起总控。
- **通知类不单独成批（仅影子诊断）**：`flush` 只有在本批可投条目里至少含一条触发类时才投出；队列里只有影子诊断时保持排队，不安排投递定时器、不唤起总控。
- **搭车顺序**：批内先放触发类（含验收通知，按到达顺序），空位再由影子诊断顺延补满到 `receiptBatchSize`；触发类占满本批时影子诊断顺延到下一批。投完一批后剩余里还有可投触发类的才等总控下一次 idle 自动续投；只剩影子诊断就留在队列，等下一条触发类到达再并入。
- 触发类到达时若队列里已有排队的影子诊断，二者并成同一批投出（影子诊断随触发类的车）；只有影子诊断时总控 `idle` 也不投。

### 过期通知丢弃

- 回执/通知在入队与每次投递前都复查对应环节的账本状态；环节已是终态（`pass` / `conditional` / `reject` / `作废`）就丢弃并记 `tool=receipt_inbox`、`step=inbox-dropped`、`reason=stage_terminal`（带 `channel`、`kind`、`stageId`、`stageStatus`）。
- **去掉了对 `acceptance_auto` 的无条件终态豁免**：`stageTerminalExempt` 只在验收引擎本轮真的把环节改到终态时成立（`enforce` 且 `actualAction` 本身就是 `pass`/`conditional`/`reject`/`作废`）；`autoVerdict` 关闭时 `actualAction` 是「待验收」/`None`，总控之后手动判的终态不算引擎本轮写入，通知照样丢弃。验收通知作为触发类记 `terminalExempt:true`（影子通知记 `engineTerminal:true`）；旧持久 `engineTerminal:true` 保留，旧队列里通知类遗留的无条件 `terminalExempt` 不恢复。
- 员工/旧自动回执的既有终态丢弃规则保持（同样在入队与每次投递前复查）。
- 其余不变：员工短回执仍按批（≤ `receiptBatchSize`）在去抖后投出；旧自动回执仍能触发一批；队列持久化、失败重试（3 次）、批次头/余量/条目内容不变；无通知、无回执时完全不投。

### 自测

`lib\dispatch\tests\P251_自动验收通知搭车与过期丢弃.test.mjs`（分类、影子通知只有自身时不投不唤起、影子+员工回执同批触发类在前、总控 running 排队与 idle 续投、批满时影子顺延到下一批且只剩影子不续投、过期通知丢弃记日志、`autoVerdict` 关闭时 enforce 通知不带无条件终态豁免）；P312 新行为见 `P312_验收通知自动唤醒.test.mjs`。

## P259：排队票据带目标归属 `goalId`

- `createWindowQueue` 的 `enqueue(job)` 把 `job.goalId` 存入票据（`nonEmpty`，缺省空串）；`snapshot()` 每张 ticket 增加 `goalId`（缺省空串），原有 `ticketId / position / kind / title / waitedMs` 与排队语义（FIFO、槽位、超时、日志、队列上限）不变。
- `dispatch` 的 `kind:'new'` 在进队列时把预检通过的 `prepared.goalId`（目标稳定内部 id）传入 `enqueue`，因此排队中的任务带目标归属；`lib/switch` 的 `op=queue` 同份快照原样透传 `goalId`（见 `lib/switch/docs/DETAIL.md` P259 节），全景 `planTree.queue` 据此按项目正式目标过滤（见 `lib/board/docs/PANORAMA.md` P259 节）。
- 自测：`lib/dispatch/tests/队列与上限.test.mjs` 的 ⑥/⑧ 断言 `op=queue` 与 dispatch 排队票据的 `goalId`（含无目标空串兜底）；`lib/board/tests/P259_计划树数据与队列归属.test.mjs` 覆盖队列票据与快照字段。

## P274：派发编号由 记账.py 预留（唯一分配器，可恢复）

### 唯一分配器与持久文件

- 新文件 `账本\派发预留.json`（`{"版本":1,"预留":[...]}`，由 `记账.py` 在项目锁 `账本\.记账.lock` 内读写，纳入 `PROTECTED_NAMES` 的写前/写后备份、原子替换、写后回读；不触发派生刷新）。
- 取号口径：`max(账本 环节[] 已有该前缀最大号, 全部预留记录该前缀最大号) + 1`；同工程同前缀、编号唯一、不重用，预留后失败也保留号位、不释放、不复用。旧入口 `attach`/`add-stage` 只拒绝账本已存在或已被预留占用的编号；未使用但小于当前最大号的编号放行（P9/L11）。
- 每条记录含 `requestId`（稳定请求键）、`项键`、`载荷指纹`、`载荷哈希`、`入口`、`名称`、`任务类型`、`部分`、`目标id`、`父目标id`、`新子目标`、`标题`（只作展示）、`编号`、`前缀`、`序号`、`发单路径`、`工作目录`、`窗口`、`状态`、`步骤`、`结果`、`错误`、`创建时间`、`更新时间`、`历史`。
- 新子命令：
  - `记账.py reserve-stage --requestId <R> --itemKey <K> --名称 <名> --部分 P0 --目标 <goalId> [--要求最具体] [--任务类型 实施|只读探查] [--新子目标 ...] [--指纹 <hash>] [--载荷 <hash>] [--标题 ...] [--发单 ...] [--工作目录 ...] [--入口 cli|dispatch|dispatch_stage] [--前缀 <P>] [--by <会话>]`：同 `requestId+项键+指纹` 重放返回原记录、不改号；同键异内容返回退出码 2 且写前拒绝（`request_conflict`）；目标/部分/拆解/前缀任一非法都零写入；非最具体目标默认只输出「警告：」并放行，`--要求最具体` 才严格拒绝。
  - `记账.py stage-status [--requestId R] [--itemKey K] [--编号 P#] [--json]`：只读查询预留记录（`--json` 输出原始记录）。
  - `记账.py stage-step --requestId R --itemKey K --步骤 <reserved|queued|order_written|opening|window_opened|registered|sealed|delivered|done|failed|blocked> [--状态 ...] [--窗口 <id>] [--发单 ...] [--工作目录 ...] [--标题 ...] [--结果 <JSON或文本>] [--错误 <原因>] [--by <会话>]`：推进步骤/状态并保存恢复点；同号异窗、指纹/编号不符返回退出码 2 零写入。
  - `记账.py attach --requestId R --itemKey K --window <会话> [--order ...]` / `add-stage --requestId R --itemKey K`：按预留记录推进 `registered`，不再重复占号；`--id/--name/--部分/--目标` 可省略；`--id` 与预留号不一致不拒绝，以预留号为准并输出「警告：以预留号 X 为准，忽略传入的 stageId Y」（P9/T19/T29）。旧的无 `--requestId` 调用保持原行为但只按「编号唯一、不重用」校验（标 legacy）。

### 普通 dispatch 新路径（带 requestId）

- `dispatch` 的 `kind:"new"` 目标可带：`requestId`（稳定请求键）、`itemKey`（项键，缺省取本批下标）、`stageId`（可选；外部已预留时带上，和记录不符不拒绝、以预留号为准并写入 `warnings`）、`orderPath`（发单相对路径，透传登记/封存）、`name`（目录/登记用短名；缺省从标题 `<编号> <名称>` 解析）、`part`（缺省 `P0`）、`taskType`（缺省 `实施`）、`requireMostSpecific`（可选布尔，默认 false；true 时目标非最具体严格拒绝）。旧调用不传 `requestId` 走 legacy 标题带号路径，行为不变。
- 新路径顺序：校验授权/参数/目标 → `reserve-stage`（可在成文前先由总控调用取得 `stageId`，再写带编号的发单/标题/目录并带同一 `requestId` 调用）→ 开窗 → `attach --requestId` 登记 → 封存 → 投递。返回项保留旧字段并新增 `stageId`、`requestId`（重放带 `replayed:true`）。
- 同请求重放：已完成直接返回 `结果`（`replayed:true`），不重复占号/开窗/登记/封存/投递；同请求同键异内容（含载荷哈希不同）返回 `request_conflict` 零副作用；标题只作展示，识别与封存均用预留记录里的 `stageId`，标题改名不脱钩。
- 失败恢复矩阵：开窗明确失败记 `failed`（无窗，可同请求重开窗）；开窗结果未知停在 `opening`，禁止盲目重开，先对账宿主窗口再用 `stage-step --步骤 window_opened --窗口 <id>` 续跑（确认无窗则 `--步骤 opening --状态 failed --错误 <原因>` 后重放）；登记失败保留窗口与号，只重试登记；封存失败不发首条，修好 `dsh-checks` 后只重试封存/投递；投递失败只重试投递；成功写 `done`+结果。
- 队列：满槽时先预留并进队列，票据带 `requestId/itemKey/stageId`；出队占用槽位前重验调用方仍是本项目总控/授权有效、目标仍 active 且正式（`requireMostSpecific:true` 时仍要求最具体）、部分仍存在；失效记 `queue-blocked`（`reason`/`error` 可读）并置预留 `blocked`，不开窗不投递。插件/进程重启后同一 `requestId` 重放读取持久预留记录，不重复开窗或投递。

### 事件派发共用

- `flow.js` 的 `dispatch_stage` 不再用本地 JS 计算下一号：校验通过后调用同一个 `reserve-stage`（同项目锁、同预留文件），随后把 `stageId` 显式传给登记、封存与流程事件；`流程事件.json` 的读改写加跨进程目录锁，同 `requestId` 另有请求锁串行。两进程并发派发不同请求时编号唯一、发单不重号、流程事件不丢。
- 失败与重放口径保持：`open_failed` 可重试；`open_unknown` 禁止盲目重开，对账后 `stage-step` 续跑；`register_failed` 只补登记；`deliver_failed` 只重试投递；同 `requestId` 同内容返回原结果，异内容 `request_conflict`。
- `accept_stage` 的 G/D/R 编号与并发落账由 P294 收口到 `记账.py accept-commit` 项目锁内（见文末 P294 节）。

### 用法示例（总控）

```powershell
# 1. 先取号（编号由程序分配；可写进发单/标题/目录）
python 账本\记账.py reserve-stage --requestId req-20261226-01 --itemKey 0 --名称 编号样例 --部分 P0 --目标 goal-xxxxxxxxxxxx --入口 dispatch --by <总控sessionId>
# 2. 用返回的编号写发单（如 总控\发单\P275-编号样例-第1轮.md）后调用 dispatch：
dispatch { "targets": [{ "kind": "new", "requestId": "req-20261226-01", "itemKey": "0", "stageId": "P275", "name": "编号样例", "title": "P275 编号样例", "orderPath": "总控\\发单\\P275-编号样例-第1轮.md", "goalId": "goal-xxxxxxxxxxxx", "brief": "..." }] }
# 3. 同请求失败续跑：原样重发同一条 dispatch（同 requestId/itemKey）；查询进度：
python 账本\记账.py stage-status --requestId req-20261226-01 --itemKey 0 --json
```

自测：`lib/dispatch/tests/P274_派发编号预留与失败恢复.test.mjs`（并发预留、重放/冲突、失败矩阵、队列重验、重启恢复、flow 跨进程并发、封存显式 stageId/旧标题兼容）。

## P284：统一角色任务模式、结构化写授权与预设缺失阻断

- 唯一解析：`lib/common/window-identity.js` 的 `resolveWindowIdentity`（角色 orchestrator/employee/normal/unregistered、模式 implement/inspect/discuss/unknown、受众总控/员工/商讨窗、项目/账本/环节/授权写路径）；`classifyPreset` / `FALLBACK_ALLOWED_PRESETS`（缺省空）/ `validateWritePaths` / `protectedPathReason` 同模块导出。P296 起 `explorer` 也是权限预设、映射员工受众并在途按员工识别。
- `dispatch`：`targets[]` 新增可选 `writePaths: string[]`；带 `requestId` 的新路径可带 `taskType`（缺省 实施）并随 `reserve-stage`/`attach` 透传。旧无 `requestId` 入口不授额外写权限：旧 `attach`/`add-stage` 不写 `任务模式`，解析为未知最严（只可写本环节目录，shell/document/report_progress 拒）。迁移方式：需要产品写权限的派发改用带 `requestId` 的新路径并显式给 `taskType`/`writePaths`；已派在办环节由总控用 `记账.py backfill-stage-scope --id P# --任务模式 实施 --授权写路径 ...` 回填（幂等，未变化不写盘）。
- `dispatch_stage`：新增可选 `writePaths`，`taskType`/`writePaths` 经 `reserve-stage` 写入预留并随 `attach` 写入账本；预设缺失同样返回 `preset_unavailable`（不 attach、不建目录、不写继承）。
- 预设缺失：`createSession` 仅对白名单内偏好预设摘预设重开一次；权限边界（含 `explorer`）/未知预设返回 `preset_unavailable`（含原预设、宿主原文、修法），已带出窗口 id 的异常返回 `session_pending_cleanup` 且不重开第二窗；批量其它项照常。
- 自测：`lib/common/tests/P284_统一角色任务模式与写范围授权.test.mjs`（身份切换/跨工程/写范围矩阵/全写渠道/预设缺失/回填与旧入口）；模型链路与统一派活入口测试同步新字段与新预设断言。

## P292：统一收工与完成判定（唯一待验收入口）

- **运行结束与引擎开关解耦**：新增纯函数 `lib\common\run-end.js`（`classifyTurnEnd`、`createRunEndTracker`）与 `lib\common\completion-gate.js`（`deliveryRoundKey`、`runKey`、`sameDeliveryRound`、`isTerminalStatus`、`decideCompletion`）。`off/shadow/enforce` 都装配轻量运行结束跟踪（`agent/status` + `session/event` 各一条监听）；`off` 不 observe 验收引擎、不写 `%DSH_HOME%\acceptance` store/journal、不起引擎定时器或 `acceptance` 通知；`shadow/enforce` 的引擎观察由同一条监听转交。`off` 监听数从「0 条 session/event」改为「1 条 session/event（运行结束跟踪）」，`shadow/enforce` 仍各 1 条。
- **唯一写入口**：新增 `lib\dispatch\completion-gate.js`（`createCompletionGate`，操作者 `completion-gate`）。`createAutoReceipt` 的 idle 分支与 P266 的 `promoteIdleStageNow` 退化为薄壳，不再直接 `set-state`；`tryAdvance` 现读账本核对窗口/状态/同轮 → 正常结束（completed+idle+inbox 空+无待答/待审批+无 postEnd 活动）且本轮有完成回报或经验证等价记录 → `记账.py set-state --id <P#> --to 待验收 --by completion-gate` → 回读账本与 `环节事件.jsonl` 确认恰好一条本入口 `已发/进行中→待验收` 记录；同一 `stageId|windowId|round` 只推进一次；失败只写日志并同命令重试一次，不改状态。
- **完成判定**：只有 `completed` 是候选；等待用户/审批、inbox 未清、postEnd 活动、error/aborted/blocked/max-tokens/interrupted/forked/unknown 都不判成功并留诊断日志（`tool=completion_gate`、`step=completion-gate-diagnostic/completion-gate-noop`，带 `endCode/stageId/windowId/round`）。无封存/证据不足时经完成回报仍收拢到待验收但标 `review=manual` + 原因码（`no_sealed_spec`/`evidence_missing` 等）；证据齐全标 `review=auto`。人工已先置待验收（非自动操作者）时让位 `manual_pending`、不改状态；终态/退回轮次变化 `stage_terminal`/`round_changed` 零写入。同一窗口多个在办环节不推进，留 `ambiguous_employee_window`。
- **等价交付记录最小集合**：只收引擎 `evidence_ready` + `integrity.ok` + 同窗口/同轮/同 `runId`/封存一致（`specSha`/`baselineSha` 合法）的记录；旧 `回执.md` 文件、账本 `回执` 字段不算。`shadow` 的等价记录经注入的 `advancePending` 交统一入口推进；`enforce autoPending` 的 pending 分支改调 `advancePending`，不再自行写待验收；确定性失败（如 `PROTECT_MODIFIED`）时 `autoPending` 显式授权把 sealed-evidence 当引擎完成信号收拢（`review=manual, evidence_missing`），既有 `autoVerdict` 退回状态机不变。
- **收件箱 held/round**：收件箱条目新增 `round/stageId/complete/held/turnBoundary/status` 字段（旧条目缺省兼容）。旧员工 `dispatch kind:'session'` 文本含「完成」（且非「未完成」）兼容为 `completed` 并先登记信号；状态未确认前入队 `held:'run-end'`、不排定时器、不唤起总控；正常结束/等价记录确认后释放并按 P251 现有 trigger 批次规则投递；异常结束时释放但正文前置 `〔结束状态：<endCode>；未推进待验收〕` 诊断标记，不推进。`turn/start` 丢弃旧轮信号并释放旧 held 为 `turn_changed`；`flush` 前按当前账本轮次/终态校验，丢弃 `round_changed`/`stage_terminal`。只暂存完成类员工回报；G238 已于 P312 修复（enforce `acceptance_auto` 改为触发类，`acceptance_shadow` 仍只搭触发类批次）。
- **操作者与旧记录兼容**：`flow.js` 新增 `COMPLETION_GATE_ACTOR='completion-gate'`；`autoOwnStageEvent` 同时认旧 `idle-auto-pending`/`acceptance-engine` 与新入口；`validateAutoRecord` 的 `pending` 记录允许旧 `acceptance-engine` 与新入口 actor（裁决记录仍只认 `acceptance-engine`）；`shadow-engine.mjs` 的 `idlePendingOwned` 认 `completion-gate` 与旧操作者；`auto-verdict.mjs` 认新入口已落的 `待验收` 只认领不重写。历史 `by` 值不改写。
- **持久与恢复**：优先复用收件箱 `held` 条目作为持久载体；插件启动 `replayHeld` 回放 held 完成信号（不新增状态文件）；入口另提供 `snapshot()/load()` 供测试/将来扩展。`P270-6` 只同步 `lib/dispatch/index.js` 本单后哈希。
- **自测**：`lib/common/tests/P292_运行结束与完成判定.test.mjs`（A1–A4）、`lib/dispatch/tests/P292_统一收工与完成判定.test.mjs`（B/C/D/E 矩阵）、`P266_自动待验收与记账收口.test.mjs`（按新口径更新）、`验收v2影子接入派发.test.mjs`/`验收v2自动验收状态机.test.mjs`（off 监听、影子等价、pending actor 同步）。

## P293：派发结果分项、队列票据追踪与终态回写（方案 #01）

### 结果子对象与 `outcome`

- 顶层 `{ ok, total, succeeded, failed, queued, results, warnings? }` 与每项旧字段的值/形状不变；`kind:'new'` 每项另带子结果 `outcome / window / registration / seal / delivery / queue`，全部为普通可枚举自有属性（无不可枚举包装、无自定义 `toJSON`，`JSON.parse(JSON.stringify(项))` 与普通对象等价；满足 DSH 44 工具输出 lossless JSON 契约）：

| 字段 | 取值 |
|---|---|
| `outcome` | `'queued'｜'dispatched'｜'awaiting_registration'｜'opened_undelivered'｜'failed'｜'blocked'` |
| `window` | `{status:'opened'｜'failed'｜'unknown'｜'not_attempted', sessionId?, reason?}` |
| `registration` | `{status:'registered'｜'pending'｜'skipped'｜'disabled'｜'failed', reason?, stageId?}` |
| `seal` | `{status:'sealed'｜'skipped'｜'disabled'｜'failed', reason?}` |
| `delivery` | `{status:'delivered'｜'inbox_queued'｜'failed'｜'not_attempted', messageId?, taskId?, receiptId?, cleanupFailed?}` |
| `queue` | `{state:'none'｜'queued'｜'started'｜'skipped'｜'blocked'｜'done', ticketId?, position?, reason?, error?}` |
| `error` | 仅失败/阻塞时，与旧 `error` 同一对象，不改写 |
| `warnings` | 旧值保留作兼容；新逻辑按子结果判断，不解析文本 |

- `outcome` 固定优先级：`failed > blocked > queued > awaiting_registration > opened_undelivered > dispatched`。`failed` 是开窗/模型/新路径登记/新路径封存/开窗未知等未投递失败；`blocked` 是出队重验/授权/目标失效；`queued` 是满槽排队或 `kind:'session'` 进收件箱；`awaiting_registration` 是已开窗已投递但登记失败/待补登；`opened_undelivered` 是已开窗、投递失败；其余成功投递为 `dispatched`。
- **旧路径与 `requestId` 新路径的旧 `ok` 语义不变**：旧路径开窗成功即 `ok:true`，登记失败/封存失败/跳过只进 `warnings` 仍投递；新路径 `registration_failed` / `seal_failed` 仍 `ok:false` 且不投递。`awaiting_registration` 保持 `ok:true`，`registration.status:'failed'/'pending'` + `reason` 与 `delivery.status:'delivered'` 标明已送达、待补登、禁止重投；补登走 `记账.py attach`，不要重发票单。
- `open_result_unknown` 标 `window.status:'unknown'`、`window.reason:'opening_result_unknown'` 并带对账指引；不盲目重开。`registration_failed` 新路径 `registration.status:'failed'` + `reason:'registration_failed'` + `delivery:'not_attempted'`，重放只补登记后投递一次；已送达的历史预留重放只补登记、不重投。
- `seal` 四态与 `registration` 五态按实际分支给出：未启用自动验收 → `seal:{status:'disabled',reason:'acceptance-off'}`；启用但无编号/无发单 → `skipped` + `reason`（如 `no_stage_id` / `order_not_found`）；预检/封存失败 → `failed` + 原因码；成功 → `sealed`。登记跳过/禁用带 `reason`（`no_stage_id` / `project_not_registered` / `disabled`），新路径登记成功带 `stageId`；预检失败等未进入阶段用 `window.status:'not_attempted'`、`registration/seal.status:'skipped'` 带原因、`delivery.status:'not_attempted'`、`queue.state:'none'`。
- `kind:'session'` 至少给 `outcome / delivery / queue`：直投成功 `outcome:'dispatched'`、`delivery:{status:'delivered',messageId,taskId}`、`queue:{state:'none'}`；员工回执进收件箱 `outcome:'queued'`、`delivery:{status:'inbox_queued',receiptId}`、`queue:{state:'queued',reason:'receipt_inbox'}`；被丢弃 `outcome:'failed'`、`delivery:{status:'not_attempted',receiptId}`、`queue:{state:'skipped',reason:'inbox_dropped'}`；拒绝/失败 `outcome:'failed'`、`delivery:{status:'not_attempted'|'failed'}`。

### 票据、日志与队列终态

- 票据格式 `t-<yyyyMMddHHmmss>-<pid>-<seq>`：14 位本机时间 + 进程 PID + 进程内只增不减序号（`reset` 不回退），跨进程/重启唯一且不与旧 `ticket-N` 日志相撞；票据同时记入队列快照（`op=queue` 透传 `requestId/stageId`）。插件实际使用的 `sharedWindowQueue()` 以唯一票据模式创建；直接调用 `createWindowQueue()` 的旧夹具默认仍回旧 `ticket-N`（传 `ticketIds:'unique'` 可启用新格式），避免旧精确断言与环境隔离夹具回退。
- 队列日志六类：`queue-add`（入队）、`queue-start`（出队开始）、`queue-skip`（排队超时移出）、`queue-blocked`（出队重验失败）、`queue-fail`（作业执行抛错）、`queue-done`（作业终态）。每行带 `ticketId`、`batchId`（与 `batch` 同值）、`index`、`requestId/stageId`（有则），并带 `queue` 状态值；`queue-done` 取代旧 `queue-ran`，顶层带 `outcome/sessionId/messageId/taskId/cleanupFailed/warnings/goalId/requestId/stageId`，`result` 为完整归一化项（含全部子结果）。
- `queueTimeoutSeconds=0` 是「不超时」：`sweep()` 在 `timeoutMs <= 0` 时直接返回，排队项一直等到有空槽，不标 skipped。

### 预留回写与只读查询

- `账本\派发预留.json` 记录新增可选字段 `票据`（字符串）与 `队列:{票据,状态,原因?,错误?,结果?,更新时间?}`，`队列.状态` 取 `queued|started|skipped|blocked|failed|done`。带 `requestId` 新路径入队时写 `queued` + 票据；出队超时写 `状态:'failed'`、`队列.状态:'skipped'` + `原因/错误`；出队重验阻塞写 `状态:'blocked'`、`队列.状态:'blocked'` + 原因；执行抛错写 `failed` + 原因；完成写 `状态:'done'`（若业务项 `ok:false` 则保留其 failed/partial 状态并仍存完整结果）与 `结果`/`队列.结果` 完整 JSON。票据同号异票按 `request_conflict` 拒绝。
- `记账.py stage-step` 新增可选参数 `--票据 <id>`、`--队列状态 <queued|started|skipped|blocked|failed|done>`、`--原因 <文本>`；既有参数、输出形状、步骤/状态枚举语义不变。`记账.py stage-status [--requestId R] [--itemKey K] [--编号 P#] [--json]` 仍只读，`--json` 可直接查看 `票据`、`队列`、`结果`。
- **重启诊断**：进程内队列不落盘；插件启动时只读扫描登记工程的 `派发预留.json`，对仍为 `queued` 且除 `reserved/queued` 外无后续步骤的记录写一行投递日志 `step:'queue-lost'`（`tool:'dispatch'`、`reason:'queue_lost_after_restart'`，带 `ticketId/requestId/stageId/goalId` 与 `error` 恢复提示），不改预留、不自动重投。恢复：核对后用同一 `requestId+itemKey` 重放（占窗失败/阻塞不产生新号、新窗），或按票据在投递日志查对账；旧路径无预留，只能按票据查 `queue-*` 日志。
- 自测：`lib/dispatch/tests/P293_派发结果分项.test.mjs`（旧/新路径、开窗失败/未知、登记失败、封存四态、投递失败、`cleanupFailed`、`kind:'session'`、旧字段兼容与预检失败）、`P293_队列票据追踪.test.mjs`（满槽排队、超时、0 值不超时、出队阻塞、执行抛错、重启 queue-lost、跨进程票据唯一、预留/日志/stage-status 终态）；旧测试同步：`队列与上限.test.mjs` 票据格式断言按新口径更新，P309 起各结果项键断言包含全部可枚举子结果字段。

## P291：派生刷新事务化（方案 #02）

- `账本\记账.py` 的 `commit()` 只登记脏任务；最外层写命令成功后（仍在本项目文件锁内）统一走 `ensure_derived()`，同一输入摘要（sha256 stamp）成功过就跳过，每个命令至多 1 轮。普通写命令不再自动生成 `规则模板*.md`（规则模板只由显式 `refresh-derived --only 规则模板` 或 `生成规则模板.py` 生成）。
- 依赖映射：`账本.json`/`挂账.json`/`决策.json` → 简报+交接包+摘要索引；`要求.json` → 交接包+摘要索引；`目标树.json` → 简报+交接包；`计划.json` → 无；`进度检查点.jsonl` → 只记交接包懒脏（`派生待刷新.json`，交接前或显式 refresh 才跑）；`AGENTS.md`/`员工资料\AGENTS.md` → 仅显式规则模板。
- 状态文件：`账本\派生状态.json`（每任务输入摘要与成功时间）、`账本\派生待刷新.json`（失败/懒脏项；成功即移除）。失败只向 stderr 告警 `警告：派生文件待刷新：…`，保留业务写入、退出码与 stdout 形状；后续命令或 `refresh-derived`/`retry-event` 只补未成功项。`--no-brief` 真不生成简报也不记简报待刷新；`attach` 简报失败仍整体回滚且不留下按回滚前状态生成的派生/待刷新。
- 新命令：`记账.py refresh-derived [--json] [--check] [--only 简报|交接包|摘要索引|规则模板] [--force]`。`--check` 只读报告（不写任何文件、不建锁）；`--json` 输出 `{ok, refreshed, skipped, pending, missing}`；必需脚本缺失记 `required_missing` 进 pending，可选/显式脚本缺失记 skipped+missing 不算 pending。
- `lib\dispatch\index.js` 的 JS 后端 `refreshDerived` 改调 `记账.py refresh-derived --json`（沿用 `runLedger` 同一工程根/账本目录），返回 `{ok, refreshed, pending, skipped, missing}`；删除 JS 侧 4 任务表。`flow.js` 的中间落账步骤统一带 `--defer-derived` 只记待刷新，流程末尾只调一次 `refreshDerived`；自动验收同口径；partial 保留，重放只补未成功项。自测：`lib/dispatch/tests/P291_派生刷新事务化.test.mjs`。

## P294：三事件工具修复与共用闸门/事务（方案 #16）

### 共用主开关与身份闸

- `dispatch_stage` / `accept_stage` / `goal_event`（含 `op:'event'` 只读明细）在 `identityError` 里接入与 `dispatch`/`guard.js` 相同的主开关口径：读 `账本\指挥总开关.json`，兼容旧 `账本\桥接开关.json`，任一 `enabled:false` 即拒。关闭时返回 `ok:false, code:'dispatch_disabled', error:{name:'DispatchGuard', code:'dispatch_disabled', message}`，message 含开关文件路径与「把 enabled 改成 true」的修法；零开窗、零写盘、不返回事件数据。
- 该闸先于身份判断：主开关关闭时三工具写调用与 `op:'event'` 读一律 `dispatch_disabled`；主开关打开后保留原拒绝矩阵——员工/商讨/普通窗/其他项目总控 `not_orchestrator`、未登记 cwd/坏账本 `not_registered`，均零写入。未在 `cordis.patch.yml` 显式开启对应键时不注册；根配置三个键缺省与正式值为 `false`。
- `identityError` 仍先判 `env.enabled`（`event_disabled`），这是直接调 flow 的兜底；正常注册路径由配置开关决定是否出现工具。

### `goal_event`（`runGoalEvent`）

- argv 契约统一：`argv` 只含子命令与参数（`['goal-event', '--requestId', ...]`），脚本路径由执行方只拼一次——注入的 `backend.runLedger` 自己拼 `记账.py`，默认回退分支用已导入的 `spawnSync` 拼一次 `path.join(ledgerDir, '记账.py')`。两条路径都由 `P294_事件工具修复与共用闸门.test.mjs` 实测。
- 结果：`{ok:true, requestId, action, goalId, status, stoppedRequirements, derived, summary, next}`。`goalId` 取 `记账.py` 事件日志里的真实值（`create` 返回新目标 id），`action` 为中文动作名（创建/完成/拆解配置…），`status` 为 `done|partial`，`stoppedRequirements` 为被自动停用的要求编号数组，`derived` 为派生刷新状态对象（保留 `derived.ok/refreshed/pending`）。
- 幂等重放/异内容拒绝沿用 `记账.py goal-event` 的 `requestId` 契约：同请求同内容返回原结果，异内容返回 `ok:false, code:'rejected'`（含「冲突」说明）。

### `dispatch_stage` 结果与 schema

- `runDispatchStage` 成功结果按后端 `deliver` 实际返回透传：`cleanupFailed:true` 仅在后端确实给出时出现，`receipt` 后端给出时原样透传（不丢、不伪造）；失败结果（如 `deliver_failed`）同样透传后端给出的这两个字段；重放返回原结果中保留。
- 工具 schema 的 `required` 补 `goalId`：`dispatch_stage` 必填为 `['requestId','name','taskType','content','goalId']`；缺 `goalId` 在写发单、占号、开窗前整单拒绝（`validation_failed`，errors 含 goalId 说明）。

### `accept_stage` 并发安全与编号唯一

- 新增 `记账.py accept-commit --requestId <R> --payload <JSON> [--by <会话>] [--defer-derived]`：在**同一项目锁**内编排一次验收的完整落账序列——状态迁移（pass/conditional 连同新增/核销待处理同笔，reject 走退回计数）→ 决策 D → reject 清偿待处理 → 要求变更 → 验收凭据（验收判定/回执/发单）。步骤按账本回读幂等续跑，失败时返回已落/待落步骤，同 `requestId` 重放只补未完成步骤或返回原结果。
- D/G/R 编号由 `记账.py` 在项目锁内分配并预留（复用现有 `账本\派发预留.json` 的 `编号预留` 列表，不新增磁盘文件）：验收计划先保存 `{requestId, 指纹, 计划:{决策, 清偿, 新增挂账, 要求}, 步骤, 状态}`，再逐步落账。`accept-commit` 成功返回 `plan/changes/steps/stageStatus/round`；同 `requestId` 异内容返回 `request_conflict`，同阶段换 `requestId` 由 `flow.js` 在流程事件闸返回 `stage_already_accepted`。
- 既有写入口补充可选参数：`add-decision --预留编号 D#`、`save-requirement --预留编号 R#`（仅新增时生效）；`add-decision`、`save-requirement`、`add-requirement` 与同笔新增待处理的缺省分配会避开验收计划已预留、尚未落账的 D/G/R 号。旧参数、输出与退出码保持兼容。
- `flow.js` 移除 JS 端号段预算（不再有 `nextDecisionId`/`nextNumericId`/`nextRequirementId`）；`runAccept` 按环节取跨进程目录锁（同环节串行、不同环节互不阻塞），流程事件读改写统一持 `.流程事件.lock`，不再整文件覆盖丢事件。派生刷新仍是账本落定后单独一次 `refreshDerived`，失败返回 `ok:true, status:'partial'` 并只重试派生，不重复记账。
- 封存失败语义保持既有承诺：普通 `dispatch` 新路径失败不发首条；事件工具/旧路径封存失败仍告警且不阻断投递（G237 不在本单统一）。`accept_stage` 的既有 `reject` 退回计数、同笔新增/核销、要求变更、证据留痕、`op:'event'` 明细与 `流程事件.jsonl` 流水形状不变。
- 自测：`lib/dispatch/tests/P294_事件工具修复与共用闸门.test.mjs`、`lib/dispatch/tests/P294_验收并发与事务.test.mjs`；并发用例用两进程同时提交同一/不同阶段，失败续跑用例覆盖进程级失败与中途凭据失败。

## P295：员工专用回报工具 report_result 与共享回执投递（方案 #05）

- **共享投递**：新增 `lib/dispatch/receipt.js`（`createReceiptService` / `setReceiptService` / `getReceiptService` / `normalizeReportInput` / `employeeCompletionOf` / `receiptPrefixOf`）。`report_result`、旧 `dispatch` 员工 `kind:'session'` 分支与收件箱链路共用同一套：
  - `resolveReceiptRoute()` 每次现读登记表/账本解析当前项目总控（`dispatch` 预检的结果随 `decision.employeeReceiptRoute` 交给共享层，`report_result` 在服务内现读）；
  - 同工程（派活项目=收件项目）、单条、不自投、在册员工/只读探查窗、普通/商讨/未登记/总控拒绝；
  - 账本 `环节[].员工窗口 = sessionId` 的唯一在办环节（`已发`/`进行中`/`待验收`）；多环节或无环节返回结构化错误，不猜；
  - `round = 环节.退回次数`、`stageId = 环节.id`；
  - 完成类登记 `completionGate.recordCompletionSignal({windowId,stageId,round,status:'completed',turnBoundary})`，未确认前 `held:'run-end'`；正常结束/等价记录后按既有收件箱规则释放投递；
  - 收件箱条目带 `stageId/round/status/complete/held/turnBoundary/priority`；flush 前按既有轮次/终态校验丢弃 `round_changed`/`stage_terminal`。
- **`report_result`（只在 worker/explorer 预设作用域）**：`lib/presets/lib/report-tools.js`，在根 `cordis.patch.yml` 的 `preset-worker.plugins` 与 `preset-explorer.plugins` 各挂子行 `@peiqi000/agentdesk/lib/presets/lib/report-tools.js`（explorer 子行为 P296 增补）。总控（standard）、普通窗、商讨窗不加载该预设子行，看不到 `report_result`；执行时共享服务仍逐次校验身份/任务模式/账本，伪造或越权调用拒绝且零写入。
  - 参数：`status:'completed'|'blocked'|'question'|'finding'`（必填）、`text`（必填，去首尾空白后 1–2000 字）、`reason`（`blocked`/`question` 必填非空；其余可空）、`evidence`（可选 `string[]`，≤3 条，每条非空）。只认这四个键，`sessionId/batch/targets/goalId/newChildGoal/skills/preset/requestId` 等未知参数返回 `ReportResultInputError/unknown_field` 且零副作用。
  - 返回：`{ok:true, status, stageId, round, receiptId?, queued?, duplicate?, held?, next?}`；失败 `{ok:false, error:{name, code, message}}`。错误码：`invalid_input`、`unknown_field`、`invalid_status`、`invalid_text`、`invalid_reason`、`reason_required`、`invalid_evidence`、`not_employee_window`、`not_registered`、`orchestrator_empty`、`dispatch_disabled`、`stage_missing`、`stage_terminal`、`ambiguous_employee_window`、`status_not_allowed_for_mode`、`self_delivery_forbidden`、`receipt_service_unavailable`。
  - `completed`=实施单完成（实施/只读探查均可用）；`finding`=只读探查结论，仅 `环节.任务模式=只读探查` 允许，否则 `status_not_allowed_for_mode`。两者都是完成类，统一入口同轮只推进待验收一次；`blocked`/`question` 不登记完成信号、不推进待验收、环节状态不变。
- **完成类与阻塞/质疑的收件箱语义**：
  - `completed`/`finding` 入触发类队列，按既有 `receiptBatchSize` 合批、总控 running 不投、idle 续投、失败重试、终态丢弃；`held` 释放前不排定时器。类型在前缀/收件箱条目/批次头可区分：`〔员工完成回报｜来自 <会话>〕`、`〔探查结论｜来自 <会话>〕`、`来源：员工完成回报/探查结论`。
  - `blocked`/`question` 不入完成信号，条目 `priority:true`；入队即清去抖/armed 并以 0 延迟排投递，flush 只把 priority 触发类组成优先批（不合普通批次、不等通知类），总控 running 时仍等其 idle 后立刻投。前缀为 `〔员工阻塞回报｜来自 <会话>〕`/`〔员工质疑回报｜来自 <会话>〕`，批次头来源同步区分。这是复用既有收件箱触发能力的最小等价实现，未改收件箱存储结构（只在同一文件新增 `dedupe` 字段与条目 `priority`）。
- **去重键、轮次与退回**：
  - 完成类（`report_result`）：`report|<windowId>|<stageId>|<round>|<status>`（不依赖正文；`completed` 与 `finding` 各自成键）。
  - `blocked`/`question`：`report|<windowId>|<stageId>|<round>|<status>|<sha256(text)>`（同文重复挡、异文/新进展仍可发；不看 `reason`）。
  - 旧 `dispatch` 员工兼容：文本判定为完成类时 `legacy|<windowId>|<stageId>|<round>|completed|<sha256(text)>`；同文重发挡、不同文本（澄清/质疑）仍可发；非完成文本不去重。
  - 重复调用返回 `{ok:true, duplicate:true, receiptId?, …}`，不再入队、不再登记完成信号、不再推进待验收。去重记录持久化在收件箱文件 `<DSH_HOME>\storages\总控回执收件箱.json` 的顶层 `dedupe` 字段（与队列同一份原子写，`version:2`），不新增工程内磁盘文件；重启恢复、并发同键由同步 claim 挡第二次。`记账.py reject` 使 `退回次数+1` 后新 round 生成新键自然放行；退回前旧轮 held/排队条目由收件箱按 `round_changed` 丢弃。
- **旧 `dispatch` 兼容期**：`dispatch({targets:[{kind:'session',sessionId,text}]})` 员工分支继续可用，旧返回字段/行为不变（成功项仍 `queued/inbox/sessionId/receiptId`），但内部改调共享 `deliverLegacyEmployeeReceipt`，共用同一守卫/路由结果/收件箱/完成信号/去重存储；重复时旧结果多一个可选 `duplicate:true` 且不再入队。总控 `dispatch` 全能力不变。
- **守卫矩阵（速查）**：

| 调用方 | `report_result` | 旧 `dispatch` 员工分支 |
|---|---|---|
| 在册实施员工 | `completed`/`blocked`/`question` 可；`finding` 拒 | 单条 `kind:'session'` 至总控，文本完成类进完成信号 |
| 在册只读探查窗 | `completed`/`finding`/`blocked`/`question` 可 | 同上 |
| 总控（standard） | 无工具；伪造调用 `not_employee_window` | 全能力（new/session/混合批） |
| 普通窗 / 商讨窗 | 无工具；伪造调用 `not_employee_window` | `not_orchestrator` |
| 未登记 worker/explorer 在途窗 | `not_registered` | 按 cwd 项目当前总控投（P212 兼容语义） |
| 同窗多环节 / 终态 | `ambiguous_employee_window` / `stage_terminal` | 旧行为：无唯一环节仍可投普通文本 |
| 总控为空 / 主开关关 | `orchestrator_empty` / `dispatch_disabled` | `target_not_orchestrator` / `dispatch_disabled` |

- **自测**：`lib/dispatch/tests/P295_员工回报工具.test.mjs`、`lib/dispatch/tests/P295_回执去重与轮次.test.mjs`；既有 P292 重复回报断言、P207/P240/P243/P258/P270 与 `顶层合并包防漂移` 旧口径计数同步，见 `员工资料\P295_员工专用回报工具与共享回执投递\过程稿\01_员工专用回报工具与共享回执投递说明.md`。

## P296：角色工具面与探查预设（方案 #26）

- **新增 `preset-explorer`（id `explorer`，显示名 探查，order 30）**：根 `cordis.patch.yml` 的 insert 新增一行，位于 `preset-worker` 之后；`plugins` 与 `preset-worker` 基础插件行同集合同序（含 persona、agent-instructions、文件/命令/检索/job/planning/compaction/todo/web/document 与禁用的 goal/plugin 行），另挂 `report-tools`；`deny-host-tools` 在 worker 的 13 项上追加 `report_progress`（共 14 项），不 deny `report_result`。`preset-worker` 保持原样（13 项 deny，`report_progress` 与 `report_result` 均可用）。
- **角色工具面矩阵**：

| 角色/预设 | report_result | report_progress | dispatch/总控工具 |
|---|---|---|---|
| worker（员工） | 有（report-tools 子行） | 有（不被 deny） | dispatch 仅守卫限制单条回执；handoff/事件/Git/timeline 被 deny |
| explorer（只读探查） | 有（report-tools 子行） | 无（deny 追加 report_progress） | 同 worker，另不加载任何总控工具行 |
| standard / 总控 | 无（不加载 report-tools，也不全局注册） | 有（全局） | dispatch 全能力；总控事件/Git 工具按现有配置 |
| 商讨（discuss/cordis） | 无 | 无 | 无 dispatch；handoff/事件/Git 被 deny；白名单摘除仍在 |

- **window-identity**：`PERMISSION_PRESETS` 增 `explorer`，`classifyPreset('explorer')='permission'`（缺失阻断、不摘预设降级；`FALLBACK_ALLOWED_PRESETS` 仍为空，不含 explorer）；`audienceOfPresetName('explorer')='员工'`，未登记/在途 explorer 按员工侧识别（`byWorkerPreset` 为 true 的员工侧标记），worker/worker-* 旧行为不变；`resolveWindowIdentity` 对 explorer 窗口仍按账本 `任务模式` 校验写范围，只读探查模式不获得额外写权限。
- **默认预设按 taskType**：`dispatch` 的 `kind:'new'`（含带 `requestId` 的预留路径）在调用方未显式给 `preset` 时，`taskType:'只读探查'` → `explorer`，`taskType:'实施'` 或缺省 → `config.defaultPreset`（缺省 `worker`）；显式 `preset` 永远优先（含显式 worker/standard/偏好预设），偏好白名单降级规则与缺失阻断不变。`dispatch_stage` 经同一后端 `openWindow` 接收 `taskType`，走同一选择；事件工具入参/返回、主开关闸与 `report_result` 契约不变。
- **商讨静态兜底**：根 `cordis.patch.yml` 与 `lib/discuss/cordis.patch.yml` 的 `preset-discuss` deny 各补 `report_result`（10→11）；商讨窗本来不加载 worker/explorer 子行，白名单摘除行为不变。
- **真机可见性待验**：本单未重启宿主、未改正式配置/设置/发布物；真实宿主当前只加载旧预设，explorer 与按 taskType 默认切预设只在隔离测试（假 ctx/临时影子工程）验证，真机工具表待后续重启后核对。
- **自测**：`lib/dispatch/tests/P296_角色工具面与探查预设.test.mjs`（静态结构/矩阵/身份/默认预设/预留路径/dispatch_stage 与 report_result 回归）；同步 P207/P240/P295 的商讨 deny 与可见性断言、交接预设 8→9 insert 断言、P270-6 中 `cordis.patch.yml` 与 `dispatch/index.js` 哈希，旧断言逐条说明见 `员工资料\P296_角色工具面与探查预设\过程稿\01_角色工具面与探查预设说明.md`。

## P297：要求评估基线与关键授权守卫（方案 #18–#20 前置 A）

- **要求字段协议（`账本\记账.py`）**：每条要求可选新增 `关键授权`（布尔，缺省 `false`，不显式给不写字段）与 `守卫动作`（字符串数组，元素属于受控枚举 `dispatch` / `handoff` / `requirement-write` / `release` / `rule-write`，去重保序，缺省 `[]`）。`add-requirement`、`save-requirement`（新增/编辑）、`set-requirement` 接受 `--关键授权 true|false` 与可重复/JSON 数组的 `--守卫动作`；编辑时只显式给才改，不传行为不变、旧数据按缺省读。非布尔、非枚举、非数组、空串一律拒绝且零写入；显式 `--守卫动作 '[]'` 清空为 `[]`。
- **统一只读评估（`lib\switch\requirements-section.js`）**：导出纯函数 `evaluateRequirements({ requirements, fileStatus?, audience?, context? })` 与文件读取 `requirementsFileOf(file)`；`fileStatus` 区分 `ok | missing | unreadable | broken`（缺失/空数组=可读空表，坏 JSON/顶层非数组=`broken`，读失败=`unreadable`，不再静默当空表）。仅 `状态=生效` 条目参与、逐条独立判定：`active[]` 给出 id/强度/受众来源/适用范围/linkage/短规则/`status:'inject'|'gap'`/`reasons`/`critical`/`guardedActions`/`visibleTo`；`gaps[]` 报生效缺口（`missing-short` / `short-empty` / `short-over-40` / `audience-missing` / `audience-invalid` / `scope-invalid` / `duplicate-conflict` / `scope-unconfirmed` 等），`criticalGaps[]` 只收关键授权条目的阻断性缺口；`rendered` 与 `budget` 给三受众可注入行数/字符数与要求列表 1500 字/超出读数；`legacySemantics.missingScopeAsGlobal=true`。旧条缺 `适用类型` 按全局读并标 `legacy-global`；同 id 等价去重、同 id 冲突报 `duplicate-conflict` 且不注入；受众无效不向任何窗口输出；范围上下文 `{goalIds, stageIds}` 可靠命中注入一次、可靠不命中排除、未知保守保留并标 `scope-unconfirmed`。**本单不改现有渲染输出**：`requirementsSectionText` / `requirementsSectionFor` 对现有合法数据逐字不变（P270-7 字符基线不变）。
- **守卫动作映射与拒绝**：`dispatch` 工具与 `dispatch_stage` → `dispatch`；`handoff` → `handoff`；`accept_stage` 写要求/状态前与 `记账.py` 的受守卫要求写命令 → `requirement-write`；`release` / `rule-write` 只留枚举，当前无对应入口。`evaluateGuard`（在既有身份/主开关/参数/写范围校验之后）与 `flow.js` 校验后写盘前、`记账.py` 的 `add-requirement`/`set-requirement`/`classify-requirement`/`accept-commit` 写前均调用同源评估：
  - 仅当某条 `关键授权===true` 且 `守卫动作` 包含当前动作、且该条存在阻断性缺口（短规则/受众问题、范围非法、同 id 冲突）→ 拒绝，返回 `{ok:false, code:'requirement_guard_gap', error:{name, code, message}}`，message 给缺口编号、原因与修复入口（如 `记账.py save-requirement --id <R#> --短规则 … --受众 …`、`记账.py list-requirements`）；零开窗、零占号、零写账本/事件/备份/流水。
  - 要求文件 `broken` / `unreadable` → 失败关闭 `requirement_guard_file`（含文件状态与修法）；文件 `missing` / 空数组 = 可读空表，不阻断；普通（非关键）缺口只报不拦。
  - 修复与只读路径放行：`save-requirement`、`restore-requirement`、`list-requirements` / `show` / 全景 GET 等只读查询不被守卫拦截；修复后可正常写。无硬编码 R 号/关键词/条数，合成新编号同样生效；`dispatch` 的入参 schema 与 `DISPATCH_DESCRIPTION` 不变。
- **`list-requirements` 评估摘要**：人读输出追加 `评估摘要`（文件状态、生效/可注入/缺口数、关键缺口数、逐条生效缺口编号+原因、关键缺口、预算读数 `要求列表 N/1500 字（超出 M 字），K 条`）；`--json` 仍输出原始数组（可按受众过滤），不夹带派生字段；坏文件时人读明示 `broken`，`--json` 拒绝输出假空数组。
- **自测**：`lib/switch/tests/P281_要求评估与关键授权协议.test.mjs`（评估器/文件状态/预算/真实要求只读动态校验与字段协议）与 `lib/dispatch/tests/P281_关键授权守卫.test.mjs`（dispatch/handoff/dispatch_stage/accept_stage/`记账.py` 写入口守卫、修复放行、旧错误优先与文件失败关闭）；同步 `P270-6` 中 `requirements-section.js` 与 `记账.py` 哈希（`要求.json` 50 条/26 生效不变；本单未改真实要求/账本/设置/发布物）。R49 对照与未解项见 `员工资料\P297_要求评估基线与关键授权守卫\过程稿\01_要求评估基线与关键授权守卫说明.md`。

## P7：发布完整性检查、字符基线与工具上限单源（F3/F9）

- **发布完整性门禁**：受保护文件清单在 `lib\switch\tests\发布完整性清单.json`（相对工程根路径 + SHA-256）。`P270-6` 的源文件哈希断言已从普通单元测试移到这里，由发布流程/发布门禁运行（开发工作区根）：
  - 校验当前树：`node 成品/dsh-command-deck/lib/switch/tests/发布完整性检查.mjs --check`；全部一致退出 0，缺失/哈希不符/清单非法退出 1 并逐项打印路径与期望/实际。
  - 授权改动受保护文件后更新清单：`node 成品/dsh-command-deck/lib/switch/tests/发布完整性检查.mjs --write`。
  - 自测或临时工程可加 `--project <工程根> --manifest <清单路径>`；`lib\switch\tests\P323_发布完整性门禁.test.mjs` 用临时目录验证“原样通过、改文件/删文件/越界路径失败”。
- **提示字符基线**：`lib\switch\tests\P270_提示字符基线.json` 由脚本生成，普通单元测试（`P270-7`）只校验测量可复跑、键集一致、各项不高于基线上限（只减不增）以及合计结构自洽，不再手写 12 个数字。授权改动提示文本后在开发工作区根更新基线：
  `node 成品/dsh-command-deck/lib/switch/tests/P270_基线更新.mjs --plugin 成品/dsh-command-deck --project . --data 员工资料/P270_插件精简第1轮提示规则与基线/过程稿/基线数据`
- **工具上限与枚举单源（F9）**：`lib\common\工具契约.js` 导出 `DISPATCH_MAX_BATCH_TARGETS=50`、`DISPATCH_ROUTE_PAIR_FIELDS`/`DISPATCH_REASONING_FIELD`、`REPORT_TEXT_MIN_CHARS`/`REPORT_TEXT_MAX_CHARS=2000`、`REPORT_EVIDENCE_MAX_ITEMS=3`、`REPORT_STATUSES`/`COMPLETION_REPORT_STATUSES`/`REPORT_STATUSES_REQUIRING_REASON`、`REPORT_FIELDS`。`lib\dispatch\index.js` 的 `DISPATCH_DESCRIPTION` 与 `dispatch` 参数 schema/校验、`lib\dispatch\receipt.js` 的 `normalizeReportInput` 校验、`lib\presets\lib\report-tools.js` 的 `REPORT_RESULT_DESCRIPTION` 与 `report_result` 参数 schema 都从该模块引用；调整上限或枚举只改这一处。`lib\dispatch\tests\P323_上限契约.test.mjs` 断言说明/schema/校验同源与 50/2000/3 边界行为。

## P9：门禁减负与最具体改告警

- **判据门禁降为告警（L16）**：`记账.py attach --order` 仍硬拒发单不存在/不可读、缺 `## 判据` 小节、空小节；每条判据缺命令/证据落点/〔主观〕只打「警告：」并继续登记/保留登记成功。`dispatch` 新路径与旧路径都从 `记账.py` 输出提取「警告：」行进结果 `warnings`（可见、不静默）；`dispatch_stage` 结果同样带 `warnings`。`--order` 帮助与规则文本同步。
- **编号唯一不重用（L11）**：旧入口 `attach`/`add-stage` 只拒已存在或已预留的编号；未使用但小于当前最大号的编号放行。新派发仍由 `reserve-stage` 按最大号+1 分配，不重用已用号；规则/文档措辞改为“编号唯一、不重用”。
- **最具体默认告警 + 严格开关（T20/L06）**：目标合法但非最具体时默认放行并返回 `warnings`（`goal.js`、`check_link_goal`、`dispatch`、`dispatch_stage` 一致）；`dispatch` 目标可选 `requireMostSpecific`（默认 false），`dispatch_stage` 参数与 `记账.py reserve-stage`/`attach`/`add-stage` 的 `--要求最具体` 为严格开关。目标不存在/非 confirmed/非 active/同环节挂多目标仍硬拒；`link-stages` 仍要求最具体。
- **流程耦合清理（T22/T25/T19/T29/L18）**：带 `newChildGoal` 时即使 `autoStage:false` 也自动完成本次登记；移除 `prepareNewTarget` 里 `project_not_found` 的二次工程检查（`guard.js` 的 cwd/工程命中校验与 `reserve-stage` 兜底仍在）；带 `requestId` 的新路径 `stageId` 与预留号不一致时以预留号为准并写 `warnings`（不拒绝）；`attach --计划`/`add-stage --计划` 的历史计划异常（不存在/非待办/已排别的环节等）只打「警告：」并继续登记，合法待办仍按原逻辑承接。
- **自测**：`lib\dispatch\tests\P9_门禁减负与最具体告警.test.mjs`（覆盖上述各分支，临时影子工程 + 当前 `记账.py`），并同步 P255/P306/P321 等因行为变化而调整的旧期望。

## P11：目标校验单一策略收口（F2）

- **JS 唯一策略**：`lib\dispatch\goal.js` 是 JS 侧唯一的目标校验实现与错误/警告构造器。导出 `validateGoalForDispatch()`（统一入口）、`goalValidationError()`（统一错误 `{name:"GoalValidation",code,message}`）与 `goalMostSpecificWarning()`（唯一告警文案）；`validateGoal()` / `validateNewChildGoal()` 仍作为同一策略的底层函数供直接调用，错误码与文案同源。`index.js` 的 `checkGoalForCwd` / `prepareNewTarget`（`dispatch` `kind:"new"`）与 `flow.js` 的 `validateDispatch`（`dispatch_stage`）不再自行判断目标存在/状态/最具体/重复挂载/子目标，只调用 `validateGoalForDispatch()`；同一情形在两条入口得到同一 `code` 与同一 `message`（`dispatch_stage` 校验失败结果另带 `goalError`，保留原外层 `code:"validation_failed"`）。
- **两层门禁都保留**：JS 预检在开窗、占号、写发单、写账本之前快速失败；`账本\记账.py` 的 `check_link_goal`、`check_new_child_args`、`prepare_new_child_goal` 等仍是写盘前的最终门禁（`reserve-stage`/`attach`/`add-stage`/`link-stages`/`goal-event`），不删除、不放松。`dispatch_stage` 在 `记账.py` 最终拒绝时把 `拒绝：goal_*：…` 解析为同形状 `goalError` 返回。
- **错误码对齐**：`记账.py` 的目标拒绝信息统一为 `拒绝：<错误码>：<原因>`，错误码与 JS 共用同一组：`goal_invalid`、`goal_not_active`、`goal_not_specific`、`goal_conflict`、`goal_depth_exceeded`、`goal_tree_invalid`。非最具体告警两侧逐字一致（`警告：目标 … 下已有进行中的子目标（…），不是最具体目标；默认仅告警放行…`），同一派发结果里经 `warnings` 去重后只出现一次。
- **共享一致性夹具**：`lib\common\目标校验一致性夹具.json` 定义同一批合法/非法输入（缺失 goalId、形状错、不存在、候选/非 confirmed、非 active、已挂其他目标、同环节重复挂载、非最具体默认/严格、newChildGoal 三项缺失、父目标非 active、拆解层数超限、坏目标树等）及期望；`lib\dispatch\tests\P11_目标校验单一策略.test.mjs` 用同一夹具分别跑 JS 单一策略与真实 `记账.py`，断言两侧接受/拒绝、错误码、目标字段与告警一致，并断言 `index.js`/`flow.js` 不再包含独立目标策略。一致性矩阵与 P9 回归读数见 `员工资料\P11_目标校验单一策略收口\成品\01_目标校验收口说明.md`。
- **P9 行为不变**：默认非最具体只告警放行（`warnings` 恰一条）；`requireMostSpecific:true` 继续透传 `记账.py --要求最具体` 并严格拒绝（`goal_not_specific`）；`link-stages` 仍严格要求最具体；非法目标仍硬拒。`settings-section.js` 提示正文、`completion-gate.js`、计划树、看板与工具速查未改。
- **自测**：`node --test "成品/dsh-command-deck/lib/dispatch/tests/*.test.mjs"`（含 `P11_目标校验单一策略.test.mjs`）；`记账.py` 的 `reserve-stage --目标` 改为由 `check_link_goal` 报 `goal_invalid`（缺必填不再由 argparse 直接退出），与 JS 缺失 goalId 错误码一致。

## P14：总控预设裁剪与商讨方案文档写权限

- **新增 `preset-orchestrator`（config id `orchestrator`、显示名「总控」、order 40）**：根 `cordis.patch.yml` 的 insert 在 `preset-explorer` 之后新增一行。`plugins` 按宿主 standard 删行后保留 `persona`、`agent-instructions`、`time-context`、`tool-bash`、`tool-pwsh`、`tool-fs`（read/readImage/write/edit/applyPatch 全开）、`tool-fs-search`、`tool-jobs`、`compaction` 组、`tool-ask-user`、`tool-todo`、`tool-web`，另挂 `orchestrator-tools` 白名单闸；删掉 planning 组、command-goal/tool-goal、skill-filesystem/tool-skill（技能目录注入随之消失）、tool-schedule、delegation 整组（子代理全套含 `subagent_codex`）、tool-cordis、present、tool-document、tool-plugin-manager/tool-plugin-market。宿主当前 standard 定义里没有 `progress-updates` 插件行，本预设未加不可解析的占位行；工具面仍是方案要求的常驻 17 + 按开关 7。
- **精确名字白名单闸（`lib\presets\lib\orchestrator-tools.js`）**：只放行 9 个精确名字：`dispatch`、`handoff`、`dispatch_stage`、`accept_stage`、`goal_event`、`git_status`、`git_begin`、`git_accept`、`git_rollback`；其余宿主全局工具（含 `dispatch_x`/`git_status_x` 等近似名、浏览器、时间线、`report_progress`/`report_result`、子代理、排期、目标、present、skill、document、cordis、plugin_manager、MCP、`load_workspace_dependencies` 与未知新工具）逐个 `ctx.tools.restrict({ deny: [name] })` 摘除。预设自带插件工具（read/write/edit/apply_patch/glob/grep/pwsh/read_image/job_*/todo_write/web_*/ask_user_question）不在摘除范围。fail-closed：`getAll` 缺失/抛错/非数组时对已知宿主全局工具静态名单逐个 deny 并写告警，表恢复后经 `tools/change` 按全量补齐；`tools/change` 合并到下一轮微任务重算，已摘不重复 restrict；诊断写 `<DSH_HOME>\logs\orchestrator-tools.log`（config.logFile 可覆盖，写失败不崩）；非法配置不崩也不能放宽白名单；不做前缀匹配。
- **handoff 预设**：`dsh-handoff.config.preset` 由空串改为 `orchestrator`；已有会话、手动选 standard、指挥开关接管流程不变。`交接预设.test.mjs` 断言 10 条 insert 与 `preset` 配置，并保留空串分支对照。
- **商讨窗方案文档写权限（G6）**：`lib\common\window-identity.js` 新增 `isDiscussPlanDocumentPath`（只认 `总控\成品\商讨-<主题>\成品\*.md` 五段、直接 `.md` 文件）；`lib\dispatch\guard.js` 只对商讨窗（role=normal、mode=discuss）的 `write`/`edit`/`apply_patch` 放行该路径；商讨模式同时放行 `pwsh`/`bash` 等 shell 做查证与最小诊断（属已知残余，不得借它越权写），document_*/report_progress 与其他受保护路径、越界、非 `.md`、子目录仍拒；未知模式关闭 shell，员工/只读探查/总控/普通窗角色不变。测试见 `lib\discuss\tests\P14_商讨方案文档写权限.test.mjs`。
- **自测**：`lib\presets\tests\P14_总控预设与白名单闸.test.mjs`（静态结构 + 白名单/fail-closed/tools-change/日志/非法配置 8 条）、`lib\discuss\tests\P14_商讨方案文档写权限.test.mjs`（路径矩阵 4 条）；`P270` 提示基线未改。真机总控窗工具集合、`<available_skills>` 消失与 `contextBreakdown.toolsTokens` 对比押后到宿主重启后核对。
