# 自动验收影子事件接点（P221；P230 影子试点与 P240 转正状态见文首）

> P222 更新：现行配置已支持 `mode:'enforce'`（产品缺省仍 `off`，新增 `autoPending:false`、`autoVerdict:false`、`rulesRevision:''`）；shadow 行为保持本文。enforce 的自动收拢/机械裁决、受限落账、恢复、通知与熔断门槛见 `README-自动验收.md`。下文写明“只实现 off/shadow”“enforce fail-closed”的句子是 P221 交付时点事实。
>
> P230 影子试点（2026-12-22，历史）：彼时开发工程根 `cordis.patch.yml` 设为 `mode:'shadow'`、`notify:true`，`autoPending/autoVerdict` 为 `false`、`rulesRevision:''`，只观察留证。**开发工程（2026-12-23 起）的根配置已转正（非发布包默认）**：根配置为 `mode:'enforce'`、`autoPending:true`、`notify:true`、`autoVerdict:false`、`rulesRevision:''`（需用户重启宿主后生效）；员工不再手写验收自检/留证脚本或六段回执，后台按发单封存清单自动运行检查、外部存证、生成六段自动回执并自动收拢到待验收，`autoVerdict` 保持关闭，最终裁决仍由总控按自动证据人工做出。发布包默认仍 off、非法配置 fail-closed 到 `off`。

`shadow-config.mjs`、`shadow-store.mjs`、`shadow-engine.mjs` 把 P220 的 v2 纯内核接进真实插件生命周期。**产品缺省仍 `off`（非法配置 fail-closed 为 `off`）**：影子模式只观察、封存、在隔离副本执行 v2、把证据与六段自动回执写到工程外 store，并记录 `wouldVerdict` 等机器建议；不改账本状态/决策/挂账/要求/目标，不自动裁决、不自动退回，也不改变员工权限、P73 自动回执、`accept_stage`、现有派活返回形状。P240 起现行 enforce+autoPending 状态机与规则切换见 `README-自动验收.md` 与本文件文首；下文“只实现 off/shadow”“未实现 enforce”“影子不写账”等均为 P221 交付时点的历史说明。

## 1. 配置（根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance`）

```yaml
acceptance:
  mode: 'off'       # 缺省 off（零监听/零定时器/零写盘）；off / shadow / enforce
  notify: false     # true 才在影子结果/不确定结果就绪后向实时解析的当前总控发一条诊断通知
  storeDir: ''      # 留空 → <DSH_HOME>\acceptance\store（必须在工程根外）
  stopFile: ''      # 留空 → <DSH_HOME>\storages\acceptance.stop
  debounceMs: 1200  # idle/完成事件后的短去抖，复核仍静止才生成候选
  maxAttempts: 2    # 同一 runId 基础设施失败最多尝试次数（1–5）；用尽转 inconclusive/needs_human
  stopPollMs: 100   # 运行中热读 stop 文件的间隔
  autoPending: false # P222：仅 enforce 且显式 true 才自动收拢到待验收
  autoVerdict: false # P222：仅 enforce + autoPending + 版本门槛满足才自动裁决
  rulesRevision: ''  # P222：非空规则版本标识；空永不允许自动裁决
```

- 配置非法、未知模式或未知字段一律 fail-closed 为 `off`：不装配验收引擎监听、不跑影子/正式流程，只向外部 `acceptance\journal.jsonl` 追加一行 `config-invalid`（带原因）。P292 起 `off` 仍有与引擎开关无关的运行结束跟踪监听（见文末 P292 节）。
- 缺省（无 `acceptance` 或合法 `mode:'off'`）不装配验收引擎、不产生引擎定时器/验收 store/journal 写入；P292 起保留一条轻量运行结束跟踪（`agent/status` + `session/event`）。
- `DSH_HOME` 运行期按 `process.env.DSH_HOME` 推导，缺省 `~/.dsh-new`；代码不写死盘符或用户名，测试可注入临时 `env.DSH_HOME` / `storeDir`。

## 2. 工程外布局（`<DSH_HOME>\acceptance\`）

| 路径 | 内容 |
| --- | --- |
| `store\sealed\<baselineSha>\{manifest.json,tree\}` | P220 `sealV2` 封存基线树与清单（内容寻址、只增不覆盖） |
| `store\runs\<runId>\attempt-<n>\` | P220 运行证据：`spec.json`、`result.json`、原始 stdout/stderr、`manifest.json` |
| `receipts\<runId>\自动回执.json` / `自动回执.md` | 六段自动回执（JSON + Markdown，含 `machineSuggestion`、`finalVerdict:null`） |
| `receipts\<runId>\验收摘要.md` | P21 确定性验收摘要（≤1500 字符，与六段回执同目录，含新鲜度标记与证据指针） |
| `seals\<stageId>__<windowId>.json` | 投递前封存记录：规范 spec、`specSha256`、`baselineManifestSha256`、`storeDir`、工程根、发单路径与哈希、封存时间 |
| `state\<runId>.json` | 每 run 原子状态快照（临时文件 + fsync + rename）：`runId/stageId/windowId/turnSeq/specSha/baselineSha/phase/prevPhase/attempt/attempts/timestamps/evidenceHash/error/cancelled/superseded/wouldVerdict/manualChecks/unresolved/receipt*/acceptanceSummary/notify` |
| `journal.jsonl` | 只追加 + fsync 的审计流水：`at/runId/stageId/windowId/turnSeq/specSha/baselineSha/phase/prevPhase/actor/reason/evidenceHash/error/cancelled/attempt` |
| `<DSH_HOME>\storages\acceptance.stop` | 热熔断文件：存在即停，可写 JSON `{actor, reason}` 或纯文本原因 |

`storeDir` 落在工程根内时 `sealV2` 拒绝（`STORE_INSIDE_ROOT`），适配层记 `seal-failed` 并安全跳过，不影响派活。

## 3. 真实派活接入（`lib\dispatch\index.js`、`lib\dispatch\flow.js`）

- `apply()` 构造影子适配器；`mode === 'shadow'/'enforce'` 启动引擎观察与 `recover()` 对账（先注册监听，再恢复）；P292 起 `agent/status` / `session/event` 各只有一条统一监听：先喂运行结束跟踪与唯一待验收入口，再按引擎是否装配转交 `observeAgentStatus`/`observeSessionEvent`。`off` 不装配引擎（不 observe、不写验收文件），但仍保留该运行结束跟踪。
- 普通 `dispatch` 的 `kind:'new'`：在 `openAgentSession` 建会话/定模型/命名之后、`deliver` 投递首条启动指令**之前**调用 `beforeDeliver` 封存。封存是同步的，任何跳过/失败只写外部 journal，绝不改变派活返回值、排队、并发或错误语义。
- `dispatch_stage`（默认关闭）：`flow.js` 把 `root` 与 `orderPath` 一并交给后端 `deliver`；后端在真正投递前调用同一个 `beforeDeliver`（注入的 `deps.flowBackend` 也经同一钩子包装，`off` 时为空操作）。
- 清单定位顺序：显式 `orderPath`（dispatch_stage 记录的 `发单文件`）→ brief 中出现的 `总控\发单\*.md` 路径 → 工程根 `总控\发单\` 下以 `^<环节编号>(分隔符|$)` 开头的唯一 `.md`。只用工程根内存在的普通文件；0 个或多个匹配都安全跳过（`order_not_found`/`order_ambiguous`/`order_ambiguous_in_brief`），不误封存别的文件。
- 标题解析沿用 `parseStageTitle` 同口径（P317 起新标题不带前缀，旧标题的 `〔dispatch〕` 前缀照旧剥掉，再去尾部时间戳）；解析不出编号记 `seal-skipped/no_stage_id`。
- 发单 markdown 用 P220 `parseV2Checks` 提取唯一 `dsh-checks` 围栏并严格校验 v2。无围栏（`no-dsh-checks`）、v1 格式（`not-v2-checks`）、v2 不合法（`invalid-v2-checks`）都安全跳过并记 journal；其中存在 `dsh-checks` 却跳过的规格问题带 `checksPresent/fix/detail` 交给派发结果 `warnings`，写明自动验收不会运行与修法。`dispatch_stage` 在占号/写发单/开窗前对即将写入的发单调用同一个 `precheckDshChecks`，不合法规格整单拒绝且零副作用。通过预检后 `sealV2({root, spec, storeDir})` 冻结封存树与清单，记录 `specSha256`/`baselineManifestSha256`。

## 4. 完成事件引擎（只记录）

- 同时监听 `agent/status`（`{agent,status}`）与 `session/event`（`(session,event)`：`turn/start`、`turn/end` 及问题/审批事件）。回调全程 `try/catch`，绝不把异常抛回宿主。
- 只有满足全部条件才经过去抖复核生成候选：
  1. 实时按登记表 + 各项目账本解析窗口：`员工窗口 === sessionId` 恰一条，且状态为 `已发` 或 `进行中`（终态/待验收/普通窗/多窗口歧义均跳过）；
  2. 最后持久 `turn/end` 的 `reason.kind === 'completed'`；
  3. 活 Agent（`ctx.get('agents').get(sessionId)`，缺失用事件携带对象）`status === 'idle'`；
  4. `agent.inbox.nextTurn` 与 `nextStep` 均为空数组（结构不可读按不确定跳过）；
  5. 无待答问题/未决审批（追踪 `approval/asked`→`approval/decided`、`tool/call` ask_user_question→`tool/result` pending→回复；也支持注入探针）；
  6. 去抖后无新 `running`/`turn/start`/`user/message` 等后续活动；
  7. 存在与 `stageId/windowId/root` 一致的有效投递前封存记录。
- 其余 `turn/end` 原因只记 `event` + `candidate-skipped`：`error:<CODE>`（RATE_LIMIT/TRANSPORT/INVALID_REQUEST/TIMEOUT/UNKNOWN 等）、`aborted:<user|parent|hook|disposed|legacy|unknown>`、`interrupted`、`blocked`、`max-tokens`、`forked`、`unknown:<kind>`；不启 run、不记退回次数。
- `runId = computeRunId({stageId, windowId, turnSeq: 最后 turn/end.seq, specSha256})`（P220 同一算法）。同 runId 重放/重复 idle/进程内重入只产生一次逻辑 run；不同后续 completed（新 `seq`）是新 run。
- 新 `running`/`turn/start`/新消息使旧候选作废：去抖中的直接取消；`queued` 标 `superseded`；运行中的传 `AbortSignal` 取消并标 `superseded`，不生成完成回执。已 `done` 的旧 run 保留审计，不重跑。

## 5. 影子执行、回执与通知

- 候选成立后写 `state\<runId>.json`（`phase:'queued'`）并进入进程内串行队列；执行阶段读封存记录，组装 `{spec, specSha256, baselineManifestSha256, storeDir, candidateRoot, stageId, windowId, turnSeq, attempt, mode:'shadow', signal}` 调用 P220 `runV2`（全部检查在隔离副本跑，原工作区只读）。
- `runV2` 成功后 `verifyV2Result`（核对清单/哈希/runId/attempt），再 `renderReceiptV2` 生成六段回执写入外部 `receipts\<runId>\`，状态转 `done` 并记录 `wouldVerdict`（`pass|reject|needs_human`）、`summary`、`manualChecks`、`unresolved`、`evidenceHash`（= manifest SHA256）、`resultSha256`、回执哈希。
- 影子结果只是机器建议：影子引擎自身不调用 `记账.py` 任何子命令、不直接写 `账本\`、`决策.json`、`挂账.json`、`要求.json`、`目标树.json`，不生成 pass/reject，不改变员工写回执要求。P292 起满足 `evidence_ready + integrity.ok + 同窗口/同轮/同 runId/封存一致` 的等价交付记录交统一入口 `completion-gate` 推进到待验收（唯一写入口；无封存/不合格时不推进或走完成回报 `review=manual`）。
- 基础设施失败（`runV2` 抛错/核验失败/`ATTEMPT_EXISTS` 复验失败）按 `maxAttempts` 有限重试，每次新 attempt 独立证据目录；用尽后 `phase:'inconclusive'`、`machineSuggestion:'needs_human'`、保存错误并记 journal，不生成回执也不假成功。
- `notify:true` 时每个 run 至多一次诊断通知：适配器把记录交给 `index.js` 回调，后者每次实时用 `resolveReceiptRoute`/当前账本解析**当前总控**，经既有 `deliver` 投一条标题「自动验收影子诊断」的消息，内容含 `runId`、阶段、模式、机器建议、回执路径与 SHA256、证据目录与 manifest SHA256、待人工项、未解项、错误（如有）；P21 起正文内嵌同一份 `验收摘要.md` 文本（新鲜时），不可用/过期时退回原始回执与证据行。投递失败只记 `notify-failed` 到 journal/state，不改变阶段或判读。`notify:false` 不调用投递。

## 6. 恢复对账与热熔断

- `apply` 在 `mode:'shadow'` 时先注册监听，再调用 `recover()` 扫描外部 `state\*.json`：
  - 终态（`done/inconclusive/cancelled/superseded`）跳过，不重复执行，不覆盖证据或回执；
  - `running`/`evidence_ready` 对应的 `attempt-<n>` 已有 `spec.json/result.json/manifest.json`：独立复验后收尾（必要时补生成回执）；复验失败按基础设施失败处理；
  - 未终态且无可用证据：下一次 attempt 序号 ≤ `maxAttempts` 则复用同一 `runId` 从新 attempt 有限重跑；否则标 `inconclusive/needs_human` 并告警；
  - 封存记录缺失或不一致 → `inconclusive`（`SEAL_MISSING`）；停止文件存在 → 标 `cancelled` 不启动；
  - 恢复期间监听已就位，后续新 completed（新 `seq`/新 runId）照常入队执行，不因旧记录阻塞或丢失。
- 热熔断 `%DSH_HOME%\storages\acceptance.stop`：在封存、候选评估、每个 attempt 前、运行中（按 `stopPollMs` 轮询）与恢复各阶段热读。存在即不启动新动作，并把在跑 v2 的 `AbortController.signal` 传给内核终止子进程树；状态标 `cancelled`，记 `cancelled:{actor,reason,at,where}`（actor/reason 取 stop 文件 JSON 或纯文本），不写假通过、不生成完成回执。
- 运行中的尝试记录（`attempts[]`）保留每次结果/错误；任何内核错误、取消、中断都不会被记为 `done`。

## 7. 自测

新增测试（全部临时工程/临时 DSH_HOME/假 ctx，不碰真实账本/设置/profile）：

- `tests\验收v2影子接入配置与封存.test.mjs`：配置合法/非法 fail-closed、off 零副作用、封存先于编辑且 store 在工程外、清单定位与安全跳过、封存阶段熔断。
- `tests\验收v2影子接入事件矩阵.test.mjs`：completed+idle+空 inbox 唯一候选；error/aborted 各因/interrupted/blocked/max-tokens/forked/未知、running/inbox 非空/待答问题/非员工/终态/无封存全部不启动；重复幂等、连续两次 completed 不同 runId、旧候选 superseded。
- `tests\验收v2影子接入影子执行与回执.test.mjs`：真实 P220 执行、受信任字节覆盖、保护/交付清单、外部证据与六段回执、wouldVerdict 建议、零账本写/零原目录改动、notify 成功与失败、基础设施有限重试与耗尽。
- `tests\验收v2影子接入恢复取消熔断.test.mjs`：done 不重跑、新 completed 不丢、中断 attempt 重跑、已有证据复验收尾、耗尽 inconclusive/needs_human、SEAL_MISSING、stop 在候选/排队/运行/恢复各阶段取消。
- `tests\验收v2影子接入派发.test.mjs`：真实 `dispatch kind:'new'` 投递前封存（投递回调当场断言封存已存在）、off 监听/写盘/返回形状不变、封存跳过/失败不阻断开窗、`dispatch_stage` 投递前封存、`notify:true` 实时解析当前总控。

```powershell
node --test "lib/acceptance/tests/*.test.mjs" "lib/dispatch/tests/*.test.mjs" "lib/switch/tests/*.test.mjs"
Get-ChildItem lib/acceptance -Recurse -Filter *.mjs | ForEach-Object { node --check $_.FullName }
```

## 8. 范围与未做（P221 交付时点历史；P222/P240 已扩展）

- 不改 `runner.mjs`/原 README/原 v1 三份测试；不改 `lib/switch`、`lib/board`、`lib/discuss`、`lib/handoff`、`lib/git`、`lib/presets` 产品逻辑；不改规则/提示/真实账本/设置/profile/发布包。
- 未实现 `enforce`/自动待验收/自动 pass/reject/自动清欠/自动挂账/要求操作/目标确认或停用；这些属后续 C/D。
- 未做 OS ACL/独立进程级隔离：store 默认在 DSH_HOME 工程外，内核提供哈希可发现篡改；同权限恶意进程的系统级防护留后续宿主适配评估。
- 本单未接真机事件注入或重启宿主验证；全部结论来自可复跑单测与临时夹具。
- 试点发单注意（P246 起）：`integrity.protect` 缺省为 `[]`，只保护规则/脚本/运行时代码；`protect` 模式命中账本数据文件（`账本/` 下除 `*.py` 脚本与 `规则模板*` 外的数据，如 `账本/账本.json`、`目标树.json`、`决策.json`）时在校验阶段显式拒绝并说明原因，因此普通 `dispatch` 的账本 `attach` 与总控合法记账不会再把 `PROTECT_MODIFIED` 变成假红。`integrity.exclude` 只决定观察范围，不裁剪检查实际运行的候选副本（只跳过 `**/待删除/**`、`**/临时文件/**`、`**/__pycache__/**`）；默认输出预算为 4 MiB / 报告 2 MiB。详见 `README-v2.md` 第 2、12、13、14 节。

## P274：投递前封存支持显式 `stageId`/`windowId`/`orderPath`

- `beforeDeliver({ title, stageId?, windowId?, sessionId?, cwd?, root?, orderPath?, brief? })`：传了合规显式 `stageId`（`1–2` 个大写字母 + `1–4` 位数字）就以它为准，`windowId` 等价于 `sessionId`；不再要求标题里带编号，标题改名不影响封存记录与后续按 `员工窗口` 关联的验收。显式 `orderPath`（相对工程根或绝对路径）优先用于定位发单。
- 未传显式 `stageId` 的旧路径继续按标题解析（`parseAcceptanceStageTitle`），旧调用兼容；封存记录文件名仍为 `seals\<stageId>__<windowId>.json`。
- 普通 `dispatch` 新路径（带 `requestId`）在登记成功后、投递首条前用记录里的 `stageId` 与 `orderPath` 调封存；封存失败不投首条，保留号位与恢复点，重放只重试封存/投递。`dispatch_stage` 既有封存失败告警不阻断投递的行为不变。

## P292：与引擎开关解耦的运行结束跟踪与统一入口

- **off 监听口径**：`off`/非法配置 fail-closed 仍不装配验收引擎（不 observe、不写 `%DSH_HOME%\acceptance` store/journal、不起引擎定时器、不产生 acceptance 通知）；但 `lib/dispatch/index.js` 的统一监听仍挂 `agent/status` 与 `session/event` 各一条喂 `lib/common/run-end.js` 跟踪器与 `completion-gate`。既有 off 断言改为「不装配验收引擎 ≠ 无运行结束跟踪」。
- **完成语义**：`classifyTurnEnd`/`createRunEndTracker` 移到 `lib/common/run-end.js`，`shadow-engine.mjs` 改成从此导入并喂同一跟踪语义；只有 `completed + idle + inbox 两队列空 + 无待答/待审批 + 无 postEnd 活动` 是正常结束候选，`error/aborted/blocked/max-tokens/interrupted/forked/unknown` 只记诊断。
- **等价记录**：`createAcceptanceShadow` 增加注入 `advancePending`；shadow 证据就绪且 `integrity.ok` 时按 `{stageId, round, windowId, source:'sealed-evidence', runId, integrityOk, candidateManifestSha256, phase:'evidence_ready', specSha, baselineSha, normalEnd:true}` 交统一入口（`notifyEquivalentRecord`）推进；未注入时不写账本。`autoPending` 的 pending 分支改调 `advancePending`，不自行 `set-state`；`idlePendingOwned` 认 `completion-gate` 与旧 `idle-auto-pending`/`acceptance-engine`。

## P21：验收摘要与通知内嵌

- **builder**：`acceptance-summary.mjs` 的 `buildAcceptanceSummary({result, metadata, snapshot})` 只读输入，不调模型、不联网、不读仓库文件；从 `result.json` 与同一次 run 元数据取源值，输出 ≤1500 字符文本与 SHA256，同一输入两次生成逐字节相同。
- **内容**：环节/轮次/runId/turnSeq/机器建议；检查汇总与逐项 id/名称/verdict/exitCode（非 pass 项带失败原因与证据指针）；完整性 ok/protectOk/candidateStable/findings（code+短消息）、specSha/baselineManifestSha/candidateManifestSha/evidenceHash；manualChecks 仅 id/name（每项都输出）；unresolved code/checkId/短消息（每项都输出）；交付改动总数、分类计数与前 20 项（每项路径与 sha256，超出预算或 20 项标截断并指向自动回执完整清单）；证据指针（证据目录与回执目录/文件名）；新鲜度（不一致列原因）。
- **预算优先级**：必需组（manualChecks 每项、unresolved 每项、findings、非 pass 检查项及其失败原因/证据指针）先预留并始终完整输出；剩余预算依次填通过检查项明细、交付改动明细，截断时保留检查总数/交付总数与自动回执完整清单指针；必需组本身超过 1500 字符返回 `SUMMARY_TOO_LONG` 走通知退回路径。
- **落盘**：`commitEvidence` 在六段回执写入后生成摘要，`shadow-store.mjs` 的 `writeSummary(runId, text)` 写到同目录 `验收摘要.md`；已有内容不同则 `SUMMARY_CONFLICT` 拒绝覆盖，相同内容复用。写摘要失败只记 state `acceptanceSummary.ok:false` 与 journal `summary-failed`，不阻断证据与回执落盘。
- **新鲜度与退回**：比对内容为 state（runId/环节/窗口/轮次/specSha/基线哈希/候选哈希）、封存记录（环节/窗口/specSha256/baselineManifestSha256）与当前账本环节（id/员工窗口/退回次数/状态须为 `已发`/`进行中`/`待验收`）；任一项不一致摘要标「过期」，通知复核 `resolveStoredSummaryNotice` 不返回过期文本，通知正文改为「验收摘要：未采用（原因），退回原始回执与证据行」，原回执/证据字段照常展示。摘要缺失/缺字段/超长/哈希不符同样退回。不写账本，不改验收判定、状态机或 autoVerdict/autoPending 默认。
- **通知**：enforce 与 shadow 的 `notify` 记录都带 `acceptanceSummary`（新鲜时含 `text`/`sha256`/`path`，否则只含 `ok:false/reason/detail`）；dispatch 通知正文在原有行后内嵌摘要文本（`验收摘要：` 后接完整摘要），首行标记、通道名、kind、收件人/收件箱与终态豁免语义不变。
