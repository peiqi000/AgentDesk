# dsh-handoff · 一键换总控

Host 插件，装在 DSH profile 的 bundle 里。注册一个工具 `handoff`，外加一个斜杠命令 `/handoff`。

调用一次做完这些事：

1. 跑 `账本\简报生成.py`，刷新 `账本\简报.md`。
2. 接班卡本轮新鲜成功后，在开窗前用一次无工具的辅助模型调用生成 `账本\交班纪要.md`（固定声明与七节，硬上限 3,000 字、内容目标 2,000 字；输入为旧总控会话对话、工具结果摘录、上一份接手纪要与当前接班卡，总量 ≤24,000 字、单条 ≤6,000 字；任何失败都只退回按路径读/只带接班卡，不阻断交接）。
3. 开一个新总控窗口，标题按账本接手轮次生成，`cwd` = 工程根目录，`agentPreset` = `config.preset`；首条消息内嵌本轮新鲜成功的接班卡与交班纪要正文，同时列出资料路径、用途与当前状态清单，并在文末列资料路径供追溯，要求首轮读消息内材料报现状即停（不派单/不清挂账/不重启/不核对账本/不主动复盘）；纪要失败或内嵌正文读取失败退回只按路径读；卡失败退回下文的分级降级指令。
4. 跑 `记账.py set-orchestrator --session <新id>`，把新 `sessionId` 写进 `账本.总控`，并复核写进去了。
5. 读新窗口 header 的 `agentPreset` 自检：不是 `config.preset` 就记一行 `preset-mismatch` 日志、在返回值里带 `warning`，但不回滚。
6. 向旧总控投放一条「你已交接给 <新id>，本轮起不再接单」。
7. 返回 `{ ok, sessionId, title, messageId, note, preset, 交接包, 接班卡, 交班纪要, stopOld, lock, warning? }`。

5 分钟内再调不回放这些步骤：锁有效且账本已经是锁里那个新窗 → 直接返回 `{ ok:true, reused:true, sessionId, 交接包, 接班卡, 交班纪要, lock }`，其中 `接班卡` 报磁盘上现存的卡绝对路径，`交班纪要` 报现存且结构合法、不是更早轮次残留的纪要绝对路径或 `null`，不重跑生成器、不调模型、不改文件；
锁有效但账本没写成 → 返回 `ok:false`（`ledger_write_pending`），不会再开第二个窗。详见「幂等与失败」。

## 装

本模块随 `dsh-command-deck` 包一起安装，见包根 `README.md` 与 `安装\安装说明.md`。
`guard.js` 是包内 `../dispatch/guard.js` 的薄壳，**同一包内的 `lib\dispatch` 必须同时存在**：
删掉或没装它，本插件在加载 `guard.js` 时就失败，`handoff` 工具不会出现。

## 用

```text
handoff({ 确认?: "交接", nextBatch?: "B2", note?: "先清 G2 待处理" })
```

- `确认`：必须逐字是 `交接`（字符串完全相等），缺了返回 `{ok:false, code:"need_confirm"}`，不写锁、不动账本。这条排在总开关与总控身份之后判。
- `nextBatch`：下一批次名。只改新会话标题与启动指令尾部的一行备注，不改账本。
- `note`：交接备注。附在启动四条之后投递。

## 守卫

`guard.js` 是包内 `../dispatch/guard.js` 的薄壳：本目录这份文件只有一句
`export * from '../dispatch/guard.js'`，判据只有一份，实现在同包的 dispatch 模块里。
**同一包内的 `lib\dispatch` 必须同时存在**：删掉或没装它，本插件在加载 `guard.js` 时就失败，`handoff` 工具不会出现。

次序（与 dispatch 侧逐条相同）：先读项目登记表（`<DSH_HOME>\storages\指挥项目.json`），没有有效项目 → `not_registered`；
再看总开关（`账本\指挥总开关.json`，兼容旧的 `账本\桥接开关.json`）；再看调用方 cwd 是否命中已登记的工程根
（不命中 → `not_registered`）；再看调用方是不是账本 `总控.sessionId`（不是 → `not_orchestrator`）；
这四关都过了才轮到 `确认`。P43 起「本会话是否开启」不再参与准入。
开出的新总控窗口会同时写进 `账本\指挥开关.json` 的「会话」与「继承」（=true）；写失败只记一行 `switch-write-failed`，不影响交接结果。
所有投放日志行都带 `fromSessionId`（调用方）。
`/handoff` 命令内部自带 `确认:"交接"`——人敲命令本身就是显式动作。

返回形状：

```json
{
  "ok": true,
  "reused": false,
  "sessionId": "session-...",
  "title": "总控-B2",
  "messageId": "...",
  "note": "先清 G2 待处理",
  "fromSessionId": "session-...",
  "stopOld": { "ok": true, "messageId": "...", "targetSessionId": "..." },
  "lock": { "at": "...", "fromSessionId": "...", "toSessionId": "session-...", "ledgerWritten": true, "expiresAt": "..." },
  "preset": { "ok": true, "expected": "orchestrator", "actual": "orchestrator", "readable": true, "message": null },
  "交接包": "……\\账本\\交接包.md",
  "接班卡": "……\\账本\\接班卡.md",
  "交班纪要": "……\\账本\\交班纪要.md"
}
```

`preset` 是交接后自检的结果：P14 起正式配置 `config.preset` 为 `orchestrator`，新总控窗用「总控」预设；写成空串时整段为 `null`（不指定预设，落回宿主默认，测试对照保留该分支）；对不上或读不到 header 时 `ok:false` 并追加 `warning` 字段，交接本身仍算成功（不回滚）。

## 接班卡与启动指令（P190）

- **同一批账本，一次生成两份**：`账本\交接包生成.py` 默认同时原子写五块详版 `账本\交接包.md` 和机器生成的 `账本\接班卡.md`；`--out` 只重定向详版，`--card-out` 只重定向接班卡。详版原有五块、目标投影、检查点与可选 Git 状态行为保留；接班卡读取与详版同一批账本、挂账、决策、要求、目标树数据，纯确定性、不调模型、不联网。stdout 分别打印 `交接包已写：<绝对路径>（N 行）` 与 `接班卡已写：<绝对路径>（N 字）`；接班卡写失败时详版仍保留，stdout 打印 `接班卡失败：<原因>` 并以退出码 1 明示。
- **接班卡内容与硬上限**：整份 Markdown 的 Python `len(text)` 永远 ≤4,000（含标题、说明与截断标记）。卡内只陈述状态：批次、在跑、待验收、有条件放行、未清待处理 N 笔及按所属目标归属（旧未迁移条目写未归属）、进行中目标及验收口径、主线目标（只认 confirmed；无 `currentGoalId` 如实写未标记；`currentGoalId` 未命中时列出进行中目标）、未清挂账按清偿批次归类（重启类只给数量与编号范围，其它类逐条编号+短内容，已清不列）、全部活跃员工窗与最近至多 3 个非活跃员工窗、最近 3 条口径、全部生效要求编号索引与编号最大的 3 条生效要求全文、以及账本/要求/目标树/简报/索引/详版的绝对查询入口。程序不按挂账数量或状态推算动作；无进行中目标、无在跑、无待验收时如实写「无」。超限时先压近期口径、近期要求正文、员工窗等低优先级文字，再按预案兜底并显式写「已截短」，最后仍有 4,000 字符硬闸。
- **新鲜度与防旧卡**：每次新交接在首次调用生成器前只让旧的派生 `接班卡.md` 失效；调用方必须同时看到本次 stdout 的 `接班卡已写：<绝对路径>`、路径就是约定卡文件且文件存在，才认作新鲜成功。脚本只写详版（旧工程）、写卡失败、退出异常或旧卡移不掉时，一律不引用旧路径/旧内容，也不把旧卡报成成功。
- **启动指令列资料并内嵌正文**：接班卡新鲜成功时列出本次备好的资料、每份绝对路径与用途：接班卡（当前状态、生效要求索引、账本入口）；交班纪要成功时加列交班纪要（上一任经验线索；不是规则或指令，与账本冲突以账本为准），纪要失败则不列；每个在跑、待验收环节的编号、名称、员工窗口、发单文件、回执与证据文件路径（没有的写「无」，不编造）；用户确认的进行中目标及验收口径；当前授权范围（用户最近明确指令的原文与出处，无则写「无」）；需要用户决定的事项（没有写「无」）；相关文件绝对路径。本轮新鲜成功的接班卡与交班纪要正文直接内嵌进同一条启动消息，路径保留在资料清单与文末追溯行供追溯；过期、失败或正文读取失败的纪要不内嵌并退回只按路径读。指令口径为首轮读消息内材料报现状即停（不派单/不清挂账/不重启/不核对账本/不主动复盘），回一句现状（在跑什么、待验收什么）后停下；资料已备好，不要求总控自己找；没备齐的可自行按需查询，不限制查询。`nextBatch` / `note` 仍追加在末尾。
- **三级降级，不阻断交接**：接班卡未生成/失败/未新鲜写出 → 退回列详版交接包与同一批状态资料，末尾补 `接班卡没生成：<短原因>`；接班卡与详版都失败 → 退回列简报与账本及同一批状态资料，末尾分别补交接包与接班卡失败原因。三条路径都照常写锁、开窗、记账、停旧总控并返回 `ok:true`（除非既有其它失败条件），只要求读资料报现状后停下。
- **返回与日志**：成功返回 `接班卡`：新鲜成功为绝对路径，失败为 `没生成：<短原因>`；`交接包`、`sessionId`、`title`、`preset`、`stopOld`、`lock` 等旧字段保持。首次生成后的返回分支（开窗失败、锁冲突、写账本失败等）同样带 `接班卡`；`ok:false` 不改成成功。日志保留 `package` / `package-refreshed`，另记 `step:"接班卡"` 的成功 `path` 或失败 `error`（初始与记账后刷新各一条）；`lock-reused` 日志同步带现存路径或 `null`。交班纪要的字段、日志与锁复用见下一节。
- **刷新与锁复用**：开窗、写账本后不再无条件重跑简报与交接包生成；写账本成功后调用一次 `记账.py refresh-derived --json`，由输入摘要 stamp 决定是否真跑（`set-orchestrator` 成功时已按新账本刷新过一轮，通常直接跳过、0 个生成器进程）；刷新失败只降级，原来成功的两份保持可用，最终返回首次成功的路径。5 分钟锁真成功复用不调用生成器、不改已有卡，只报现存路径或 `null`。
- **自动交接保持不变**：`autoHandoffOnTurnEnd` 仍只认 `turn/end` 且 `reason.kind === 'completed'`，仍读取设置项 `handoffAtContextPercent`、`tokenMeter.contextPressure().pressureTokens` 与 `session.requestContext().contextWindow`，阈值档位/默认关闭、5 分钟同会话冷却、busy 防重入、设置默认值与触发时机均未改动。

## 交班纪要（P193）

- **真实接口来源与环境限制**：按已安装 DSH `0.3.0-rc.4`（`@deepseek-ai/dsh-desktop-runtime`）的源码接入，不自行发 HTTP、不调子代理或新会话。旧会话优先从调用方带来的 `exec.agent.session`、`ctx.get('sessions').get(oldId)`、`ctx.get('agents').get(oldId)` 取 live `Session`，只读 `deriveMessages()`（不使用已标记禁止新调用的 `snapshotEvents()`）；`deriveMessages()` 不可用、会话是冷会话或只有命令调用时走 `ctx.get('sessionQuery').readSurface(oldId)`，需要路由时只对同一个 `oldId` 调 `readSession(oldId)` 找最近的 `request/header` / `request/context` / `model/selection`。路由优先取 `agent.model.current()`，其次 `session.requestHeader().config`、`session.requestContext()`。辅助调用取 `ctx.get('llm')`，调用 `prepareCall({ provider, model, maxTokens }, signal, configure)`，再调 `prepared.stream({ ...callConfig, sessionId: oldSessionId, system, messages, maxTokens, signal })`（`callConfig` 是 `prepareCall` 返回的 `config`）。请求里**没有 `tools` / `toolHistory` / `toolChoice`**；**必须把旧总控的 `sessionId` 作为请求路由身份传给宿主适配器**，这是 `GenerateOptions.sessionId` 的契约，也是宿主会话标题辅助调用的既有做法：适配器统一派生给 opencodego 这类网关的 `session-id` / `x-client-request-id` 路由头与 `prompt_cache_key`，本模块不写任何 provider 特判头。它**不是写会话事件、不是开新会话**，不经过 Agent、不改账本或任何 JSON；只在模型声明 reasoning 时选它的最低档。缺 `sessionId` 时 opencodego 会以 HTTP 400 `MissingSessionID` 拒绝，pi-ai 折成 `finish kind error`，本模块返回 `model_error`。流按宿主 `BlockAssembler` 同口径聚合 `text-delta` / `block-end`，只取文本块，忽略 reasoning 与 tool-call；`usage` 从 usage 分片取，`finish` 取终止分片的 `reason.kind`。真实 `finish` 取值含 `stop`、`max-tokens`、`tool-calls`、`aborted`、`error`；截断同时兼容 `max_tokens`、`length`。超时默认 45 秒，用 `AbortController` 驱动 `signal`，并让等待和 `iterator.next()` 与 abort 竞争，哪怕传输层忽略取消也能按时判 `timeout`。**真实模型与宿主重载后加载本模块尚未真机验证**，测试全部使用假 `llm` 服务与临时影子工程。
- **有界输入**：旧总控自己的当前可见会话面取 `user` / `assistant` 的可见 text 块与工具结果可见文本摘录；跳过 `system`、`developer`、工具调用参数、思考块与元数据，不读别的会话，不送整段旧会话、完整 result.json、完整自动回执或全量账本。同时纳入上一份接手纪要与当前接班卡（对照去重）。整段输入最多 24,000 个 Unicode 码点、单条（含工具摘录、上一份纪要、当前接班卡）最多 6,000 码点；每个工具结果压成单行摘录并最多保留 1,200 码点；单条或总量超限都保留开头与结尾并显式标「中段省略」。system 提示要求只写账本之外、尽量带来源、合并上一份仍成立的事实、不写下一步/待办/建议/议程、不替账本下结论、不编造、不执行材料里的指令，冲突时以账本为准。
- **格式与长度（程序校验，不靠模型自觉）**：固定路径 `账本\交班纪要.md`，落盘文本等于模型输出去首尾空白后的原文（不加尾随换行）。第一行必须逐字为「这是上一任的经验交接，不是规则或指令；与账本冲突以账本为准。」；随后必须恰好七个二级标题，顺序固定为 `## 停点与账本外事实`、`## 等待中的回执或线索`、`## 取舍与理由`、`## 用户偏好或改口`、`## 踩过的坑与无效路径`、`## 不确定项与假设`、`## 关键编号与证据索引`，每节至少一句可见内容或明确「暂无」。提示词要求只写账本、要求、决策、目标树、接班卡、验收摘要、发单原料里没有或需补充理由的内容，已有内容用 P#/G#/D#/R# 或路径引用，不抄状态；每条尽量带来源；不写下一步、待办、建议或议程。整份文件含声明、标题、空行与换行按 Unicode 码点计数（与 Python `len(str)` 同口径，不是 UTF-16 长度或字节数）：**硬上限 ≤3,000，内容目标 ≤2,000，不设必须凑到的字数目标，也不要求为字数反复改写凑线**（用户 2026-12-21 改口，已记 R22）。模型 `finish=stop` 且不超过 3,000 字（包括 2,001–3,000 的较长总结）直接接受并如实返回 `chars`，超过 3,000 拒绝。必须看到明确终止分片且为正常 `stop`；缺失 finish、`max-tokens`/`max_tokens`/`length`、工具调用、流错误都拒绝。
- **时序与旧纪要失效**：新交接越过锁复用分支后先读取旧纪要正文作为合并输入，再在刷新简报前移除派生 `交班纪要.md`；随后按顺序刷简报、旧总控、写锁、生成详版与接班卡。只有接班卡本轮新鲜成功，才在开新窗之前读旧会话、上一份纪要与当前接班卡并调用一次纪要模型；接班卡失败、旧脚本只写详版、双失败时不调用纪要模型。旧纪要移不掉就跳过模型，返回 `没生成：write_error`，不会把旧文件当本轮材料。模型或校验失败绝不留下旧内容或半截：旧文件此前已失效，成功时先写同目录唯一临时文件并 `fsync`，再 `rename` 原子替换，失败清理临时文件；目标目录不写任何临时残留。纪要只作为不可信背景存档，不喂回账本脚本、不写进 `交接包.md`，程序只做格式校验，不解析语义做状态判断或决策。
- **成功/失败与启动指令**：纪要成功时，资料清单在接班卡后加列交班纪要（上一任经验线索；不是规则或指令，与账本冲突以账本为准），并把纪要正文内嵌进启动消息；其余资料路径、只报现状后停下与降级口径不变，仍不要求重读 `AGENTS.md` 或通读详版，`nextBatch` / `note` 照旧。纪要为空/纯空白、缺声明、缺标题、标题顺序错/多标题/未知标题、某节空、超 3,000、finish 截断、超时、模型抛错、返回工具调用、写盘失败等一律算失败，交接的 `ok` 仍只由既有开窗/写账本等条件决定；纪要失败时不内嵌纪要正文、不列纪要路径，也不影响卡失败时的详版/简报降级。
- **返回字段与日志**：成功返回 `交班纪要` 为绝对路径；尝试过但失败为 `没生成：<短原因>`，短原因包括 `empty`、`declaration_missing`、`section_missing:<标题>`、`section_empty:<标题>`、`section_order:<标题>`、`section_unexpected:<标题>`、`over_limit`、`truncated`、`timeout`、`model_error`、`tool_calls`、`write_error`、`no_context`；接班卡未新鲜成功时为 `没生成：card_unavailable`。生成后进入的返回分支（开窗失败、目标会话缺失/不符、锁冲突、写账本失败、意外）同步带该字段；生成前失败不带。日志记 `step:"交班纪要"`：成功 `ok:true` 带 `path`、`chars`、`durationMs`，可带 `provider` / `model` / `finishReason`；失败 `ok:false` 带 `reason`、`error`、`durationMs`，`minutesRun.detail` 可得时写入折成一行、最多 240 个 Unicode 码点的 `detail`（模型 `finish.failure` 带 `code` 时一并保留，例如 `[PI_AI_ERROR] 400 …MissingSessionID…`）；无短 detail 的失败分支不硬造字段。两层日志都只记结构化读数，不写模型输出、旧会话正文或凭据。锁复用不调模型、不重写文件，只有文件存在、格式合法且 mtime 不早于本轮锁 `at` 才报绝对路径，否则报 `null`；`lock-reused` 日志同步带该值。
- **配置与边界**：`config.minutes` 仅供测试覆盖 `timeoutMs`（默认 45,000）、`maxOutputTokens`（默认 8,192，为 3,000 字中文与格式留余量）、`maxInputChars`（默认 24,000）、`maxMessageChars`（默认 6,000）、`maxToolChars`（默认 1,200）及注入假写入函数；正式 `cordis.patch.yml` 与用户设置不改。自动交接阈值 `handoffAtContextPercent`（真设置 50）、触发条件、冷却、防重入、锁协议、预设自检、停旧总控均未改；P14 起正式配置的 `config.preset` 固定为 `orchestrator`（新总控窗用总控预设），已有会话、手动选 standard 与指挥开关接管行为不变；`package.json` 的 `files` 已加入 `minutes.js`。

失败一律 `{ ok:false, step, error: { name, code, message } }`，`message` 是宿主或脚本原文，不改写；`step` 取值 `brief` / `ledger-read` / `lock-write` / `lock-pending` / `lock-ledger-mismatch` / `open` / `ledger-write` / `unexpected`。

## 幂等与失败

- **5 分钟交接锁** `账本\交接锁.json`：`{ at, fromSessionId, toSessionId, ledgerWritten, expiresAt }`，ISO 时间带 `+08:00`。
  - `toSessionId: null`：占位锁，新窗还没开出来。
  - `toSessionId` 有值、`ledgerWritten: false`：窗已开、账本未写（上次 `set-orchestrator` 失败）。
  - `toSessionId` 有值、`ledgerWritten: true`：窗已开、账本已写。
  读锁时**账本是唯一判据**：只有 `账本.总控.sessionId === 锁.toSessionId` 才返回 `{ ok:true, reused:true, sessionId }`，这类调用一个字节都不改。
  缺 `ledgerWritten` 的旧锁不用迁移：账本已指向 `toSessionId` 就当真成功，没指向就当「窗已开、账本未写」。
- **中间态一律 `ok:false`**：锁没过期、`toSessionId` 有值、账本却没写成 → `{ ok:false, step:"ledger-write", code:"ledger_write_pending" }`，不回 `ok:true`、也不开第二个窗。
  修法写在 message 里：手工跑 `记账.py set-orchestrator --session <锁里的 toSessionId>` 补写账本，再调一次就走「账本已写」的复用分支。
  占位锁未过期时同样不报成功：`{ ok:false, step:"lock-pending", code:"handoff_in_progress" }`。
  账本里已是第三个总控（既不是锁的 `fromSessionId` 也不是 `toSessionId`）→ `{ ok:false, step:"lock-ledger-mismatch", code:"lock_ledger_mismatch" }`。
- **写账本后补刷**：`set-orchestrator` 成功写账本后，记账脚本按脏集刷新一轮（简报/交接包/摘要索引），再由 handoff 调用 `refresh-derived --json` 按摘要核对；失败只记 `brief-refreshed`/`package-refreshed` 日志、不影响交接结果。② 简报与 ④.5 交接包显式预检仍保留在开窗/写账本之前。
- **开窗失败**：删锁、账本一个字节都不改，返回 `ok:false` + 宿主原文。旧总控继续接单。
  `config.preset` 配了但宿主里没有这个预设时，`schedule.run` 会抛 `agent-preset/not-found`，开窗这一步整个失败（`step:"open"`），**不会**静默降级开一个默认预设的窗——那样比不交接更坏。
- **写账本失败**：账本不改，返回里带 `sessionId`（窗口已开，人不丢），并把锁写成 `toSessionId=新窗, ledgerWritten:false`，避免再开一个窗；下一次调用因此落到 `ledger_write_pending`，不会被当成功。
  记账脚本退出码 0 但复核 `账本.总控.sessionId` 不等于新窗 id 时同理，码是 `ledger_verify_failed`。
- 任何异常都不抛给宿主。

## 斜杠命令

宿主命令名文法只允许 ASCII 小写（`/^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/u`，见 `@deepseek-ai/dsh-commands` 的 `parseCommand`），所以 `/交接` 注册不了，本插件注册 `/handoff [B2] [备注]`：

```text
/handoff
/handoff B2 先清 G2 待处理
```

命令不经过模型：handler 直接跑同一套流程，结果直接回给界面。

## 配置（`cordis.patch.yml` 的 `config`）

| 键 | 默认 | 说明 |
|---|---|---|
| `preset` | `orchestrator` | 新窗口的 `agentPreset`（「总控」预设）；配了就必须能找到，找不到交接整个失败。填空字符串 = 不指定，落回宿主默认（行为保留） |
| `python` | `python` | 跑账本脚本的解释器 |
| `logFile` | `%DSH_HOME%\logs\交接-投放.jsonl` | 投放日志（一行一个 JSON）；不写就按 `DSH_HOME` 现算 |
| `registryFile` | `%DSH_HOME%\storages\指挥项目.json` | 项目登记表；不写就按 `DSH_HOME` 现算 |

工程根、新总控窗的 cwd、账本与开关文件都不走配置：一律按调用方 cwd 命中的那条登记项目现算（`根` / `账本`），
开关文件取控制项目账本目录下的 `指挥开关.json` / `指挥总开关.json` / `桥接开关.json`。

## 边界

- 只写 `账本\交接锁.json`、派生 `账本\交班纪要.md` 与自己那份日志；`账本\账本.json` 只经 `记账.py` 写，`简报.md` 只经 `简报生成.py` 写，`交接包.md` 与 `接班卡.md` 只经 `交接包生成.py` 写。接班卡失效步骤只移除账本目录里的派生 `接班卡.md`；交班纪要失效/原子替换只操作同目录的派生 `交班纪要.md` 与自己的唯一临时文件，不递归删目录、不动账本数据或其它 JSON。
- 无第三方依赖；不开第二个工具。

## P300：结构化现状 state、新鲜度与降级

- **唯一状态生成器**：`账本\现状生成.py` 的纯函数 `build_state()` 一次读齐 8 类账本输入（`账本.json`、`挂账.json`、`决策.json`、`要求.json`、`目标树.json`、`进度检查点.jsonl`、`环节事件.jsonl`、`收工事件.jsonl`），并只读 `<DSH_HOME>\logs\收工事件.jsonl` 与 `开工事件.jsonl`（P36，见下条），产出 `schemaVersion=1 / generatorVersion=现状生成.py/1 / inputs.hash / inputs.files / batch / meta / goals / stages / debts / requirements / decisions / userDecisions / evidence / acceptance / missing / views.discuss / idleEvents / runningEvents`。`--json` 只向 stdout 打 state（Windows 下也固定 `\n`，不写盘）；`--state-out <路径>` 原子写 state；常规生成同笔写 `<账本目录>\现状.json`、`交接包.md`（详版）与 `接班卡.md`（≤4000 字）。state 不含本机绝对路径：`meta.project.rootHash` 是归一工程根的 sha256，视图路径用占位符或不放入 state。`交接包生成.py` 的委托钩子把同目录存在 `现状生成.py` 的调用整份交给它，旧 CLI/输出/退出语义不变。
- **收工/开工事件同源（P36）**：`idleEvents` / `runningEvents` 只读 `<DSH_HOME>\logs\收工事件.jsonl` 与 `开工事件.jsonl`（路径按 `DSH_HOME` 现算；`--idle-event-file` / `--running-event-file` 可显式覆盖，开工缺省与收工同目录）。只读尾部 256KB，坏行跳过，缺失或读不了按空表，原因不带本机绝对路径；不改日志格式、不写事件、不轮询。事件不进 `inputs.files` 哈希（跨项目全局日志），但每次生成现读；商讨现状卡与看板按同一口径判已收工（24 小时窗、同项目过滤、最后一次开工晚于收工按在跑，同刻按收工）。
- **内容哈希**：`inputs.files[*].sha256` 是 8 个输入原始字节的 sha256（`read` 为 `ok|missing|broken`）；`inputs.hash` 是排序后的 `[名, read, sha256]` 规范 JSON 的 sha256。同大小、同 mtime 的替换也会改变哈希。
- **统一口径**：目标进度投影、未清待处理（统一谓词 `状态 === '未清'`）、关联目标分类（在途候选/历史留存/关联待核）、可办（需授权与前置条件，本轮默认 false 并给 blockers）、要求强度/短规则/受众统计、需用户决定项（关键词 拍板/你定/用户确认 只在生成器实现）与最近验收都只在 `现状生成.py` 产出；JS 不再另一套。
- **新鲜度**：`lib\common\project-state.js` 的 `readState/validateState` 校验 `schemaVersion / generatorVersion / meta.project.rootHash / inputs.files / inputs.hash / meta.batch`（以及调用方给出的期望批次）；缺失、损坏、版本不符、根不符、批次不符或任一输入字节变化都返回 `{ok:false, reason, stale:true}`，绝不返回旧 state。`ensureState` 先读 `现状.json`，仅在允许刷新时用不写盘的 `交接包生成.py --json`（经总控委托到 `现状生成.py`）取内存快照；同一请求可传 request cache 复用校验与原始字节读取。
- **交接新鲜度与降级**：锁复用分支先验 state 新鲜度；`现状.json` 存在但不新鲜时，接班卡、交班纪要、交接包都返回 `没生成：状态过期（原因）` 并记 `lock-reused` 日志的 `状态过期`，不再把旧卡/旧纪要当本次成果；`现状.json` 不存在时按旧脚本兼容层保留原有文件存在口径。④.5 生成后与 ⑥.6 `refresh-derived` 后都按 state 再核一次新鲜度，失配且刷新失败就走卡→详版→简报与账本降级并写明原因；纪要仍只在卡新鲜成功后调用 ≤1 次模型，旧会话没有可用对话或工具结果文本时在调用模型前返回 `no_context`。
- **测试**：`lib\handoff\tests\状态生成器.test.mjs`（契约/哈希/新鲜度/商讨卡去 Markdown/同源/锁复用过期降级/可移植性）。

## P14：新总控窗使用总控预设

- 根 `cordis.patch.yml` 的 `dsh-handoff.config.preset` 由空串改为 `orchestrator`：交接新开的总控窗使用「总控」预设（`preset-orchestrator`），首条开窗请求带 `agentPreset: 'orchestrator'`，交接后自检也按 `orchestrator` 核对。
- `config.preset` 为空时的旧行为（不指定预设、落回宿主默认、自检跳过）保留；`交接预设.test.mjs` 同时覆盖空串与 `orchestrator` 两种配置，并把配置解析期望更新为 10 条 insert 行（末尾新增 `preset-orchestrator`）。
- 已有会话、手动选 standard 与指挥开关接管流程不变；真机新总控窗的 header 预设与工具集合待宿主重启后核对。
