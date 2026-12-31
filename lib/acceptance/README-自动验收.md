# 自动验收正式收拢与机械裁决（P222；开发工程根曾转正为 enforce+autoPending，发布包默认 off）

P222 在 P220 v2 内核、P221 影子封存/执行/回执与 P185 人工验收落账之上，增加 enforce 状态机：证据与六段自动回执就绪后，按显式配置把账本环节经 `记账.py` 合法收拢到「待验收」，并在全部资格满足时按封存机器判据自动落 `pass` 或确定性 `reject`。**发布包与产品缺省均 off、非法配置 fail-closed 到 `off`（发布包根 `cordis.patch.yml` 为 `mode:'off'`、`notify:false`、`autoPending:false`、`autoVerdict:false`、`rulesRevision:''`）。启用时在根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance` 显式设 `mode:'enforce'`、`autoPending:true`、`notify:true`、`autoVerdict:false`、`rulesRevision:''` 并重启宿主后生效（开发工程曾用此配置，不是发布包默认）：员工不再手写验收自检/留证脚本或六段回执，后台按发单封存清单自动运行检查、外部存证、生成六段自动回执并自动收拢到待验收；`autoVerdict` 保持关闭，最终 pass/reject 仍由总控按自动证据人工裁决。**软判断、高风险、超时、缺证据、哈希/封存不符、检查失败/未完成/输出超限、候选变化时复跑、独立复算或交总控人工处理；自动清欠/改要求规则/确认目标仍关闭。

## 1. 配置与生效门槛

根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance`：

| 键 | 缺省 | 说明 |
| --- | --- | --- |
| `mode` | `'off'` | `off` / `shadow` / `enforce`；缺省或非法一律 fail-closed 到 off |
| `notify` | `false` | true 时每条 enforce run 至多一条结构化通知；shadow 仍沿用 P221 诊断 |
| `storeDir` / `stopFile` | `''` | 留空按 `DSH_HOME` 推导；store 必须在工程根外 |
| `debounceMs` / `maxAttempts` / `stopPollMs` | `1200` / `2` / `100` | 与 P221 同范围同语义 |
| `autoPending` | `false` | 仅 enforce 且为 true 才允许把 `已发/进行中` 收拢到 `待验收` |
| `autoVerdict` | `false` | 仅 enforce + autoPending true + 规则版本门槛满足才可能自动 pass/reject |
| `rulesRevision` | `''` | 非空不透明版本标识（≤200 字符）；投递封存时记入 seal，裁决前必须与 seal、当前配置一致 |

`notify`、模式、整数范围、三个新键类型或未知字段任一非法：不装配监听/定时器，只向外部 `acceptance\journal.jsonl` 写 `config-invalid`，不抛回宿主。`mode:'enforce'` 本身合法，缺省关闭新开关时等价于只留证、不写账；`autoPending:false` 时即使 `autoVerdict:true` 也零账本写，通知原因写 `autoPending_disabled`。

规则版本是投递时封存的策略标识：P221 旧封存没有该字段，或 seal 与当前 `rulesRevision` 不同，只能到待验收并写 `rulesRevision_missing_in_seal` / `rulesRevision_mismatch`。空配置写 `rulesRevision_empty`。这不能替代改口流程；启用 enforce 时也应保持 `rulesRevision` 为空且 `autoVerdict:false`，不得擅自开启自动裁决。

## 2. 只允许的自动边界

| 条件 | 自动动作 |
| --- | --- |
| 证据有效 + `autoPending:true` + 当前 `已发/进行中` + 同窗口/退回次数 + 候选仍与清单一致 + 自动回执齐 | P292 起经统一入口 `completion-gate`：`记账.py set-state --to 待验收 --by completion-gate`（引擎 pending 分支只调注入的 `advancePending`，不自行写待验收） |
| 已待验收 + `autoVerdict:true` + 版本门槛一致 + `wouldVerdict:'pass'` + 无 manualChecks/unresolved + 所有硬检查 pass + 各计数一致 + integrity.ok/protectOk/baseline ok/candidateStable + 当前候选未变 + 无关联生效任务型要求 | `set-state --to pass`，再写一条自动 D 条并刷新派生 |
| 已待验收 + 同上开关/版本 + `wouldVerdict:'reject'` + 检查/完整性只含确定性失败（无 infra/timeout/cancelled/error、无待人工、候选稳定）+ 原退回次数 <2 | `reject` 一次（回 `已发`、退回次数 +1），再写一条只列机器事实的自动 D 条并刷新派生 |
| 其它：开关/版本挡住、manualChecks、needs_human、timeout/cancelled/spawn/error、verify/哈希/候选/封存/回执异常、退回次数已 2、人工先行、状态/窗口/次数变化 | 不自动 pass/reject；最多保留「待验收」自动动作，其余写 `awaiting_human` 并说明原因 |

强制不自动：conditional、清欠、新增挂账、要求增改停用、目标完成/报废/确认、跨环节操作。`记账.py set-state pass` 自带「任务终态停用关联任务型要求」的既有行为，因此自动入口在写前检查 `要求.json`：有生效任务型要求关联该环节时拒绝自动 pass，原因 `requirements_would_change`，交人工。自动流程不调用只有总控可用的 `set-evidence` 或人工 `accept_stage`，不冒充总控会话。

## 3. 受限记录与共享落账入口

`lib/dispatch/flow.js` 新增导出的 `runAutoAccept(record, env)`（以及只读模板构造函数 `buildAutoDecision`），与人工 `runAcceptStage` 完全分开：

- 只接受 `schema:'dsh-acceptance-auto-verdict/v1'`、`actor:'acceptance-engine'`、`mode:'enforce'` 的引擎意图记录；必须带 `action`（`pending|pass|reject`）、`runId`、`stageId`、`windowId`、`turnSeq`、`specSha`、`baselineSha`、`evidenceHash`（manifest）、`resultSha`、`receiptJsonSha`、`receiptMdSha`、证据/回执路径、`intentAt`、`beforeStatus`、`beforeRound` 与受限 `facts`。字段不合法整条零写入。
- 不读/写 `流程事件.json`，不接收自由文本、清偿/挂账/要求/目标字段；验收 D 条结论和影响面由 `buildAutoDecision(record)` 从机器事实生成。pass 模板写硬检查计数、`runId`、manifest SHA、回执 JSON/MD SHA；reject 模板只列失败检查 id、期望、实测、manifest 与回执 JSON SHA（总长 ≤500，超出只截断事实列表并注明见证据）。影响面固定仅本环节、不自动确认目标或改其他账本关系。
- 每次动作都重新读 `账本.json`：校验环节存在、员工窗口等于 run window、状态与退回次数符合意图。`pending` 只从 `已发/进行中`（按意图 `beforeStatus`）到 `待验收`（P292 起写入由统一入口 `completion-gate` 执行，`pending` 记录/恢复只调注入的 `advancePending`）；`pass/reject` 只从自动已收拢的 `待验收`。已裁决/作废/人工改状态/人工先到待验收且无本引擎证据事件 → 让位人工零覆盖。
- 所有账本/决策/事件流水只由注入的 `backend.runLedger` 调用候选/临时 `记账.py` 产生；正式接线在 `dispatch/index.js` 构造同一真实后端，不直接写任何账本 JSON。派生只经 `backend.refreshDerived`；失败时账本/D 保留，标 `derived_pending`。失败续跑按账本现状 + `环节事件.jsonl` 的本引擎 `by=acceptance-engine` 迁移事件 + 自动 D 条 `runId` 标记认领，不重复迁移、D 或退回计数。

人工 `accept_stage` 的校验、身份闸、流程事件格式、返回形状、点名清欠/挂账/要求能力与 P73 自动回执均未改。

## 4. enforce 状态与耐久防重

外部状态 `%DSH_HOME%\acceptance\state\<runId>.json` 的 `phase` / `auto.status` 主链：

`queued → running → evidence_ready → pending_intent → pending_landed → verdict_intent → verdict_landed`

旁支：`awaiting_human`（各道门槛、不确定、人工先行、封存/证据异常、退回次数已 2、部分事实待人工）、`cancelled`（尚未落账时 stop），以及原 P221 的 `inconclusive/cancelled/superseded/done`。shadow 仍以 `done` 结束；enforce 的 `verdict_landed` 可带 `auto.derived.ok:false`（事实已落，派生待刷新），重启恢复只重试派生，不重跑状态/D。

- 每次写账前先原子持久 intent（`auto.pending` / `auto.verdict` 带稳定 `requestId=accept-auto:<runId>`、意图时间、前态、记录）并 fsync journal，再调后端，再回读账本/事件/D 更新 landed。
- 账本已写、JS 状态尚未保存时崩溃：恢复在 pending 看到 `待验收` 且事件流有本引擎从意图前态到待验收的记录 → 补记 `pending_landed`；verdict 看到 `pass`/`已发(+1)` 且事件 `by=acceptance-engine` 吻合 → 认领已落状态，只补缺失 D 条与派生。
- 写后响应丢失/后端报错：以账本回读为准，已生效即继续，不把“命令报错”误当“没写”。D 写后回读按 `自动验收引擎（acceptance-engine）：…runId=<runId>` 唯一认领；出现重复自动 D 条则停止续跑交人工。
- 同一 runId 已终态且派生完成：`recover()` 跳过，零新脚本调用/零新通知。新 completed 新 turnSeq 才有新 runId；自动退回后回到已发，员工新完成才可产生新的独立 run。
- journal 每次动作记 `at/runId/stageId/windowId/turnSeq/requestId/phase/prevPhase/actor:'acceptance-engine'/reason/evidenceHash/ledgerBefore/ledgerAfter/dId/round/error/derived`。`账本\环节事件.jsonl` 的 `--by` 同为 `acceptance-engine`；不伪装为本项目总控或员工。

## 5. kill switch、取消与配置关闭

- `acceptance.stop` 在运行 v2 中沿用 P221：按 `stopPollMs` 中止子进程，不生成完成回执/不写账。
- 证据已齐但尚未写待验收：stop 存在时只标 `cancelled` 并记 actor/reason/where，不写账、不调脚本。
- 已收拢到待验收但未起裁决：stop 时保留待验收事实，标 `awaiting_human`（`stopped_after_pending`），actualAction 如实为「待验收」，不写 pass/reject。
- 裁决写入中途 stop：调用前 guard 热读 stop；若已写状态但未写 D/派生，保留已落事实并标待人工，绝不回滚或假称只读。已 `verdict_landed` 的事实不因后续 stop/关闭回滚，由人工更正。
- 运行期 `isEnabled()` 返回 false 或引擎 close：写前 guard 返回 `config_disabled` / `engine_closed`，不启动新写；正在写的事实以账本为准恢复。配置改成 `off/shadow` 仍需重启装配。

## 6. 通知（enforce，恰一条语义）

`notify:true` 时在证据就绪并完成自动动作或确定需要人工后，向**实时解析的当前总控**发一条结构化通知，标题「自动验收执行通知」。字段：环节/窗口/turnSeq、runId、模式 enforce、阶段与 autoStatus、当前账本状态与退回次数、机器判读、实际自动动作（`待验收`/`pass`/`reject`/`None`）、待人工/被挡原因、规则版本、D 编号与派生状态、回执 MD/JSON 路径与 SHA256、证据目录与 manifest SHA256、待人工/未解项、详情/错误。P21 起通知正文内嵌同一份 `验收摘要.md` 文本；摘要缺失、生成失败或与当前状态/封存/账本环节不一致（过期）时显示「验收摘要：未采用（原因），退回原始回执与证据行」，不展示矛盾摘要（实现与新鲜度口径见 `README-影子接入.md` 的 P21 节）。

- 先在 state 原子写 `sending` 再投递；成功写 `sent`，失败写 `failed` 只追加 journal，不改变任何已落账事实。
- 每 run 已有 `sending/sent/failed` 即不再投；崩溃可能丢这一条，但不会重复通知。`notify:false` 完全不调用投递。
- 通知不是账本真相源：自动写入后仍以账本/外部证据为准，不替用户确认目标或完成。

## 7. 测试与复现

新增 `tests\验收v2自动验收状态机.test.mjs`（18 项）、`tests\auto-helpers.mjs`，并更新/补充 P221 配置/派发测试（旧「enforce 一律非法」断言由 P222 新规格替代）。全部在 `os.tmpdir()` 临时工程/临时 DSH_HOME/临时候选 `记账.py` 副本中；`auto-helpers.mjs` 从项目根只读复制候选脚本，注入真实子进程后端与可故障的派生后端，不触碰真实账本。

```powershell
node --test "成品/dsh-command-deck/lib/acceptance/tests/*.test.mjs" "成品/dsh-command-deck/lib/dispatch/tests/*.test.mjs" "成品/dsh-command-deck/lib/switch/tests/*.test.mjs"
Get-ChildItem 成品/dsh-command-deck/lib/acceptance -Recurse -Filter *.mjs | ForEach-Object { node --check $_.FullName }
```

覆盖：配置/默认 off/非法 fail-closed；autoPending 收拢与关闭零写；autoVerdict 关、规则版本空/不匹配；pass 全链与 D/三项哈希/派生/重启防重；reject 检查失败与保护文件变化、三振保护；timeout/spawn/manualChecks/needs_human 不确定矩阵；证据/回执被改/缺失、封存缺失、候选中途变化；总控人工先行 pass/reject/作废（落账前与待验收后）；两阶段崩溃恢复；派生失败只重试派生；通知结构/失败/防重；运行中/待落账/待裁决 stop 与运行期禁用；真实插件接线及实时总控。破坏性自证与回执见 P222 环节证据目录。

## P292：autoPending 与统一收工入口

- 引擎 pending 分支不再调用 `runAutoAccept(action='pending')` 自行 `set-state`；改为调用 `createAcceptanceShadow` 注入的 `advancePending({stageId, round, windowId, source:'sealed-evidence', runId, integrityOk, candidateManifestSha256, phase:'evidence_ready', specSha, baselineSha, normalEnd:true, autoPending:true})`（正式接线是 dispatch 唯一入口 `completion-gate`）。
- 等价记录只在 `evidence_ready + integrity.ok + 同窗口/同轮/同 runId/封存一致` 时作为自动完成依据（`review=auto`）；`enforce autoPending` 显式授权下，`integrity.ok=false` 的确定性失败（如 `PROTECT_MODIFIED`）作为引擎完成信号由同一入口收拢到待验收（`review=manual, evidence_missing`），既有 `autoVerdict` 确定性退回状态机不变。
- `auto-verdict.mjs` 的 pending 识别同时兼容 `completion-gate`/`idle-auto-pending`/`acceptance-engine` 已落的待验收（只认领、不重复写）；`pass/reject/add-decision` 仍走 `runAutoAccept`，`by=acceptance-engine`，`autoVerdict` 默认关闭与 `rulesRevision` 门槛不变。`active` 检查、封存快照、候选稳定、人工先动让位、kill switch/配置关闭语义不变。
- 自测：`验收v2自动验收状态机.test.mjs` 等原套件全部通过（pending 写入操作者/调用列表同步为 `completion-gate`）；`P266_自动待验收与记账收口.test.mjs` 按新口径更新（无完成回报/非正常结束不推进）。

## 8. 边界与仍留后续

- P222 交付时点未撤的旧员工自检/六段回执要求已由 P240 撤换：员工只交产品代码与产品自身回归测试，后台自动运行检查、存证、生成六段自动回执并自动收拢到待验收；自动裁决保持关闭，最终裁决仍由总控人工做出。规则模板与交接包由总控验收后重生成；真实账本/要求/规则/发布包不在 P240 改动范围。
- `autoVerdict:false` 保持关闭；`autoPending` 仅在启用 enforce 时由配置显式开启。发布包默认不启用自动验收，也不自动 pass/reject。
- 不实现 OS ACL/独立进程强隔离或分布式锁；同权限并发篡改仍靠哈希/事件认领/人工兜底。
- `set-evidence` 仍只允许总控；自动回执路径与 SHA 记入外部 journal 与自动 D 条，不冒充总控写环节回执字段。总控最终裁决仍走现行账本验收流程。
