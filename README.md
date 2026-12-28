# AgentDesk · 多智能体工作台

[English](README.en.md) | 简体中文

> 让一个会话当**总控**、多个会话当**员工**：总控发单派活，员工按单交付，后台自动跑检查、存证并生成自动回执，总控在账本与看板上验收、记账，上下文快满时一键交接给下一任总控。

AgentDesk 是运行在 DeepSeek Harness（DSH）里的多智能体协作插件。装上这一个包，插件管理里只多一个条目 `@local/dsh-command-deck`；派活、交接、指挥开关、员工预设、看板、商讨、Git 验收点七项能力都在里面，关掉这个包七项一起停用。

## 为什么用它

- **分工清楚**：一个总控负责目标、拆活和最终裁决，多个员工在独立会话里并行交付；员工有静态裁剪过的工具面，不会越权派活。
- **账本留痕**：项目状态只经 `记账.py` 写入，改前留底、原子替换、写后回读；派单、回执、验收和长期要求都有据可查。
- **自动证据**：在发单里封存检查清单（`dsh-checks`），后台自动运行、外部存证并生成六段自动回执；总控据此验收，不靠员工自圆其说。
- **安全默认**：自动验收在发布包里默认关闭；不扩大任何窗口的工具权限，不自动推送 Git，不自动改项目规则与账本。
- **可交接**：上下文将满时刷新简报、生成接班卡与交班纪要、开新总控窗并写回账本，工作线不断档。

## 七项能力

| 模块 | 能做什么 | 怎么用 |
| --- | --- | --- |
| 指挥开关（`p9-input-switch`） | 把当前会话接管为项目总控，开关本会话的指挥状态，提供常驻设置页（执行容量、自动交接阈值、员工技能授权、Git 管理等） | 输入框左侧「指挥」按钮；确认接管后本会话成为总控 |
| 派活（`dsh-dispatch`） | 唯一发送工具 `dispatch`：`kind:'new'` 开新窗投首条，`kind:'session'` 给已有会话发消息；另提供员工检查点 `report_progress`、按需启用的自动验收 v2 | 总控在会话里调用 `dispatch`；target 可选 `skills`（需设置开启）本次授权已安装技能 |
| 交接（`dsh-handoff`） | 刷新简报、生成接班卡与交班纪要、开新总控窗、把新 `sessionId` 写进账本、给旧总控发停单通知；带 5 分钟交接锁 | 总控调用 `handoff({ 确认: "交接" })` 或敲 `/handoff [批次] [备注]` |
| 员工预设（`preset-worker`） | 预设「员工」：文件读写与检索、命令、job、web、browser、图片、todo、planning、compaction、document、dispatch、report_progress；去掉总控与 Git 工具 | 开员工窗时选择预设「员工」；员工只能发单条 `session` 回本项目总控 |
| 看板（`dsh-board`） | 会话标题行「看板」按钮，展示项目全景、环节进度、挂账、要求、目标与 Git 只读摘要；指挥全景含目标地图、全部环节、长期要求、待处理、决策记录、回看与动态、计划树（按目标分层看时间线，只读）、用量与费用（按当前项目汇总 Token 与费用，区分环节/总控/未挂会话，含逐会话明细与会话跳转） | 点会话标题行「看板」按钮；全景页可按全局/指定目标/指定任务查看，左侧导航切换计划树与用量视图 |
| 商讨（`dsh-discuss` + `preset-discuss`） | 预设「商讨」与会话行「⋯」里的商讨窗：随启《项目现状卡》，按需读源会话，只出结论、经确认后投回源窗 | 会话行「⋯」打开商讨窗，或新建会话选预设「商讨」 |
| Git 验收点（`dsh-git`） | 仅总控可用的 `git_status` / `git_begin` / `git_accept` / `git_rollback`：验收通过后只提交本环节文件、可路径限定回退 | 设置页「Git 管理」二次确认初始化仓库/首次基线；默认关闭，不推送 |

自动验收 v2 是派活模块的一部分，默认安全关闭，详见下文「自动验收与安全默认」。

## 工作原理

| 角色/部件 | 职责 |
| --- | --- |
| 总控 | 接管一个工程后，写发单并用 `dispatch` 派活；发单写清目标、边界、验收判据与封存的 `dsh-checks` 检查清单；读自动证据与回执，人工给出最终 `pass` / `reject` |
| 员工 | 在独立会话里按发单只交产品代码、产品自身回归测试与发单要求的文档资料；不改别人的目录和真实账本；完成时发一句「环节 {id} 完成」回总控 |
| 账本 | `<工程根>\账本\` 保存状态、挂账、决策、要求、目标树与凭据；只有 `记账.py` 能写，改前备份，坏值回滚 |
| 验收 | 员工窗空闲后，后台按发单封存的检查清单运行检查、外部存证并生成六段自动回执；总控核对根因、改动范围与哈希，按风险抽查，总控人工终裁 |
| 交接 | 上下文到阈值或手动触发 `/handoff`：刷新简报 → 写接班卡/交班纪要 → 开新总控窗 → 写回新 `sessionId` → 通知旧总控停止接单 |

一次完整流程：`记账.py init-project` 建工程 → 会话接管为总控 → 总控发单 → 员工领活并交付 → 后台运行 `dsh-checks` 并生成自动回执 → 总控验收、记账、登记凭据 →（上下文快满时）交接给下一任总控。

## 安装

### 环境要求

| 项 | 要求 | 说明 |
| --- | --- | --- |
| 系统 | Windows 10 / 11 | 安装脚本是 PowerShell；插件本体跨平台，本包主要在 Windows 上验证 |
| DSH | 支持 profile 的 `dsh.profile.bundles` 分层装载与 `!!js` 配置表达式 | 兼容契约见下文「兼容性/契约」 |
| PowerShell | 5.1 及以上 | 系统自带即可，不需要管理员权限 |
| Node.js | 20 及以上 | 宿主自带的那套即可，不必另装 |
| Python | 3.8 及以上 | **只有账本脚本需要**（`安装\账本\`）；不建账本可不装 |
| 网络 | 安装不需要 | 安装脚本本地复制并建链接；只有兜底参数 `-RunPnpmInstall` 会联网 |

### 从发布 zip 安装（推荐）

1. 把发布 zip 解压到任意目录，例如 `<解压目录>\AgentDesk`，确认这一层有 `package.json`、`cordis.patch.yml`、`README.md`、`README.en.md`、`LICENSE`、`更新说明.md`、`更新指南.md`、`lib\`、`locale\`、`安装\`。
2. 在 `<解压目录>\AgentDesk\安装\` 里打开 PowerShell：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1
   ```

   脚本会备份 profile 清单，把本包加入 `dependencies` 与 `dsh.profile.bundles`，复制插件到 `<DSH_HOME>\plugins\dsh-command-deck`，在 profile 的 `node_modules\@local\` 下建链接，并在工程根建 `员工资料\`。常用参数：`-DshHome "<DSH 数据目录>"`、`-Profile "<profile 名>"`、`-ProjectRoot "<工程根>"`、`-Force`（插件目录是链接时先备份再装）。`DSH_HOME` 缺省是 `%USERPROFILE%\.dsh-new`。
3. 重启宿主。
4. 自检：设置 → 插件里能看到 `@local/dsh-command-deck` 且已启用；设置页有「多智能体工作台」分区；预设列表里有「员工」「商讨」；总控窗输入框左侧有「指挥」按钮；会话行「⋯」菜单里有「商讨」。

也可以让宿主工具 `plugin_manager(action="install_bundle", target="<解压目录>\AgentDesk")` 安装（已装过需先 `remove_bundle`）。完整参数、回滚与卸载说明见 [安装说明](安装/安装说明.md)。

## 五分钟上手

以下命令在工程根下执行；占位符按自己的环境替换：`<解压目录>`、`<DSH_HOME>`、`<工程根>`、`<项目名>`。

1. **登记工程并初始化账本**（新工程一次建档，幂等）：

   ```powershell
   python "<解压目录>\AgentDesk\安装\账本\记账.py" init-project --root "<工程根>" --name "<项目名>"
   ```

   它会在 `<工程根>\账本\` 放齐 `账本.json`、`挂账.json`、`决策.json`、`指挥开关.json` 与账本脚本，生成或补写工程根 `AGENTS.md` 的共用规则块（总控专属规则由插件按总控身份注入，不进根规则），在 `员工资料\` 下建 `AGENTS.md`（已有不覆盖）与 `.dsh-root`（指令根标记），并把项目登记到 `<DSH_HOME>\storages\指挥项目.json`。包内 `安装\账本\` 同时带 `规则模板.md` 与 `规则模板-员工.md` 两份模板供对照。

2. **开总控窗并接管**。在工程根下新建或打开一个会话，点输入框左侧的「指挥」按提示确认接管，本会话就成为该项目的总控。可在设置页调整「完全接管」「执行容量」（`maxRunningWindows` 为 1–8 的整数；1=串行；新安装缺省 1，旧文件按共享解析器兼容读取）。普通派发与事件派发共用同一容量池；同文件/同目录或拿不准排队。

3. **总控发单派活**。总控用 `dispatch`：`kind:'new'` 开员工窗并投递首条发单（可在 target 里指定正式目标 `goalId`、按设置授权技能 `skills`）。发单写清目标、边界、验收判据与封存的 `dsh-checks` 检查清单；员工窗默认用「员工」预设。

4. **员工交付**。员工按发单只交产品代码、产品自身回归测试与发单要求的文档资料，不改别人的目录、不改真实账本。完成时只用 `dispatch` 的单条 `kind:'session'` 向本项目总控发「环节 {id} 完成」。

5. **验收与自动证据**。启用自动验收后（见下节），后台按发单封存的检查清单自动运行、存证并生成六段自动回执；总控读取自动证据与回执，核对根因、改动范围与哈希，按风险抽查，人工给出最终 `pass` / `reject`。没启用时仍可人工验收并复跑命令。

6. **记账与交接**。账本状态只经 `记账.py` 写：`记账.py show` 查看，`--help` 查全部子命令；`set-evidence` 登记凭据，`set-state` / `reject` 记账。上下文快满时敲 `/handoff` 或调用 `handoff({ 确认: "交接" })`：插件刷新简报、生成 `账本\接班卡.md` 与 `账本\交班纪要.md`、开新总控窗并停旧总控。

## 自动验收与安全默认

**发布包默认安全关闭**。发布包根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance` 缺省为：

```yaml
acceptance:
  mode: 'off'
  notify: false
  storeDir: ''
  stopFile: ''
  debounceMs: 1200
  maxAttempts: 2
  stopPollMs: 100
  autoPending: false
  autoVerdict: false
  rulesRevision: ''
```

- `mode`：`off`（缺省，不装配监听/定时器，不写外部 store）、`shadow`（只观察、封存并在隔离副本跑检查，写证据与机器建议，不改账本）、`enforce`（按显式开关把环节收拢到待验收或按机器判据裁决）。缺省或非法配置（未知模式、未知字段、类型不对）一律按 `off` 处理（fail-closed），并写一条 `config-invalid` 日志。
- `notify`：`true` 时每条 enforce run 至多向当前总控发一条「自动验收执行通知」。
- `autoPending`：仅 `enforce` 且显式 `true` 时，才把证据与六段自动回执齐全的环节从「已发/进行中」自动迁到「待验收」。
- `autoVerdict`：仅 `enforce` + `autoPending: true` + 非空且匹配封存 `rulesRevision` 时才可能自动 `pass` / `reject`；**缺省关闭，发布包不开启，建议保持关闭**，最终裁决由总控按自动证据人工做出。
- `rulesRevision`：投递时封存的规则版本标识（不透明字符串，不超过 200 字符）；为空时永不允许自动裁决。

自动验收与人工裁决的口径：员工不手写验收自检/留证脚本或六段回执，产品自身回归照常；总控读取后台自动证据与六段自动回执（期望值、实测值、命令、证据哈希），核对根因、高风险与软判断，按风险抽查关键硬指标。证据/回执缺失、哈希/封存不符、检查失败/未完成/超时/输出超限/不确定（needs_human）、候选变化或软判断、高风险时，复跑、独立复算或全套重算交总控人工裁决；普通单不另写完整独立复算脚本；总控人工终裁。

**如何显式启用**：在已安装副本的 `cordis.patch.yml` 里修改 `acceptance`（例如只收拢待验收：`mode: 'enforce'`、`notify: true`、`autoPending: true`、`autoVerdict: false`、`rulesRevision: ''`），重启宿主后生效。`storeDir` / `stopFile` 留空时按 `DSH_HOME` 推导（store 必须在工程根外）；在 `stopFile` 指定位置放置停止文件可热熔断正在运行的自动验收。自动流程只经注入的 `记账.py` 写账，不自动清欠、不改要求或规则、不确认目标；高风险、不确定、超时、缺证据、哈希/封存不符、候选变化时一律交人工处理。

## 配置与权限边界

- **设置文件**：`<DSH_HOME>\storages\超级智能体-设置.json`（兼容运行时的文件名，请勿改名）。主要键：`hideWorkerRows`、`fullAutopilot`、`notifyOnWorkerIdle`、`handoffAtContextPercent`（0 关闭，或 30/40/50/60/70/80；推荐档 50%）、`allowParallelDispatch`（旧兼容镜像，由容量写入生成，不单独展示）、`maxRunningWindows`（执行容量 1–8；新安装缺省 1；旧文件仅在 `capacityVersion` 缺失时按 `allowParallelDispatch` 兼容：旧开关开且缺上限=6、合法上限=该值、旧开关关/缺失或上限非法=1+提示；新格式 `capacityVersion:2` 只认合法 1–8）、`receiptBatchSize`（总控回执收件箱每批最多条数，1–4，缺省 2；内部调优）、`allowWorkerSkills`（缺省 false）、`gitEnabled` / `gitManagedPaths` / `gitMode` / `gitAutoPush`（缺省 false / [] / acceptance / false），以及员工默认模型三键 `defaultProvider` / `defaultModel` / `defaultReasoningEffort`。设置页可读写，坏值不写入；仅显式容量写入才生成 `capacityVersion:2` 并升级旧文件，读旧文件不写盘；设置改动经同步通道生效，部分设置注明「重启宿主后生效」。
- **项目登记表**：`<DSH_HOME>\storages\指挥项目.json`，每项 `{名,根,账本}`；各处按会话 cwd 命中的条目解析工程根与账本，不回落固定路径。
- **统一工作法**：总控每轮系统提示自动带统一工作法块（缺省 13 行），含分级验收、风险触发、凭据登记、快速分诊与只读探查、检查点、发单即收工、要求入账、短回执；适配提醒只在需要适配或契约越界时按需输出。总控窗另按总控身份（本会话等于账本 `总控.sessionId`）注入总控专属规则段（授权、一轮怎么走、目标与任务授权、交接与待处理、对外汇报），其他窗不加载。自动交接推荐档 50%。检查点只供用户在看板/交接包按需查看，总控不跟踪、不催办、不轮询，不以有无/新旧作验收、催办或派单依据。
- **要求入账**：用户在本窗提出长期要求、偏好、禁区或改口时，总控当场用 `记账.py add-requirement` 记入本工程 `账本\要求.json`，写清要求、强度（必须/应当/可以）、代价，并显式给 `--适用类型 全局 / 目标 / 任务`；要改或停用走 `set-requirement`，查看走 `list-requirements`。这条要求每轮都在，不依赖要求.json，重启宿主后生效。
- **凭据登记**：每次验收后用 `记账.py set-evidence` 登记该环节的发单、回执与验收判定；验收判定可写工程根内相对路径或 `决策:D#`；`--by` 只有本项目总控可显式给；未成文的凭据不补写、不猜填。
- **发单即收工**：发完一单（开窗、登记/投递完成）即结束本轮，不等回执、不轮询进度/检查点/文件、不用休眠等结果。回执由收件箱按批投递（每批最多 `receiptBatchSize` 条，缺省 2，认 1–4）；总控每轮只验收当前批，按到达顺序逐张验收、记账，验完即结束本轮，不留到下一轮；剩余回执由插件空闲时自动投下一批并唤起，总控不轮询、不等待、不自开续轮。
- **插件适配提醒即待办**：总控窗出现〔多智能体工作台｜插件适配提醒〕且「是否需要适配：是」或契约越界时，总控本轮必须处理、不当背景略过；需改规则/脚本的，当场列将改文件与命令给用户确认，确认后按 [更新指南](更新指南.md) 完成适配并用 `记账.py set-adapter` 登记。未登记≠无需适配；未登记或越界期间提醒每轮重复。
- **总控回执收件箱**：发往项目总控的回执类消息先进队列 `<DSH_HOME>\storages\总控回执收件箱.json`（原子写、重启恢复），按 `receiptBatchSize` 分批合成一条消息投给总控；总控 `running` 时不投，空闲时自动投下一批。投递失败保留并有限重试 3 次；已终态环节的过期回执/通知丢弃并记日志。`no-receipt-file`（员工窗末条消息未识别到 `回执.md` 路径）仍按免自检口径跳过不发，只记一行 `receipt-skipped`。
- **员工、商讨与普通窗**：员工预设静态裁剪掉总控与 Git 工具；`dispatch` 由守卫分向，员工/只读探查只能发单条 `kind:'session'` 回本项目总控；商讨窗只读源会话、经确认后把结论投回源窗；普通窗保留只读全景与看板。
- **权限边界**：插件不扩大任何窗口的工具权限，不改其它插件；员工与只读探查规则以员工窗 cwd 下的 `AGENTS.md`（`员工资料\AGENTS.md`）为准，工程根 `AGENTS.md` 只留各窗共用规则（角色识别、员工指针、文件落点、元规则）；总控专属规则由插件按总控身份（本会话等于账本 `总控.sessionId`）注入系统提示段，其他窗不加载；要求与口径仍按受众注入，规则一处权威、不互相复制。
- **数据与日志**：投递日志 `<DSH_HOME>\logs\指挥-投递.jsonl`、交接日志 `<DSH_HOME>\logs\交接-投放.jsonl`、员工工具闸日志 `<DSH_HOME>\logs\preset-deny-tools.log`、商讨链接表 `<DSH_HOME>\storages\discuss-links.json`、自动验收外部 store `<DSH_HOME>\acceptance\`；工程事实在 `<工程根>\账本\`。
- **账本与回退**：`账本.json` / `挂账.json` / `决策.json` 等只经 `记账.py` 写，改前留底在 `账本\备份\`。Git 只做验收点提交，不推送、不建远端、不改全局配置；回退时基线外新建文件移入本环节 `待删除\` 保留而非删除。
- **升级与卸载**：升级用新包再跑一次 `安装.ps1` 并重启，项目侧按 [更新指南](更新指南.md) 对齐脚本并用 `记账.py set-adapter` 登记适配；卸载运行 `安装\卸载.ps1`（或加 `-KeepPluginFiles` 只停用），不会删账本与会话。

## 兼容性/契约

- 当前插件版本 **1.6.0**，兼容契约 `current = 1`、`minSupported = 1`，支持契约 `[1, 1]`；契约声明唯一来源是包内 `package.json` 的 `dsh.contract`。
- 账本脚本需要 Python 3.8+，六份脚本与两份规则模板要放在同一目录（`init-project` 会一次放齐）；插件本体只依赖宿主提供的 Node.js 20+ 与 DSH 接口。
- 升级指南与版本对应表见 [更新指南](更新指南.md)；各版本变更见 [更新说明](更新说明.md)。
- 契约 1 内只做向后兼容增量；项目以 `账本\插件适配.json` 登记已适配契约，只由本项目总控用 `记账.py set-adapter` 写（`show-adapter` 只读查看）。

## 常见问题

**安装后插件管理里没有 `@local/dsh-command-deck`。** 确认 `<DSH_HOME>\plugins\dsh-command-deck\package.json` 与 `<DSH_HOME>\profiles\<profile>\node_modules\@local\dsh-command-deck` 都在；缺链接就重跑 `安装.ps1`，仍建不上时在 profile 目录跑一次 `pnpm install`，或安装时加 `-RunPnpmInstall`。再看 `<DSH_HOME>\logs\` 最新日志。

**点「指挥」没成为总控。** 接管需要确认，且当前会话 cwd 命中项目登记表里的工程根；未登记时先运行 `记账.py init-project` 或把项目追加到 `指挥项目.json`。

**员工窗调 `dispatch` 被拒。** 员工/只读探查只能发单条 `kind:'session'` 给本项目总控，不能开新窗、批量或带 `goalId`；开新窗和派单需要总控身份。

**自动验收没有运行。** 发布包默认 `mode: 'off'`；确认已把已安装副本 `cordis.patch.yml` 的 `mode` 设为 `shadow` 或 `enforce` 并重启宿主，`storeDir` 在工程根外，且没有 `acceptance.stop` 熔断文件。`autoVerdict` 默认关闭。

**技能授权不生效。** `allowWorkerSkills` 缺省 `false`；打开后总控才能在 `dispatch` 的 target 里带 `skills`，名字必须在包内 `lib\presets\技能\<名字>\SKILL.md` 白名单中（当前为 `word-doc`）。

**Git 工具被拒绝。** 设置页「Git 管理」默认关闭；启用后还需配置相对工程根的受管目录、完成首次基线，`gitMode` 只接受 `acceptance`，永不推送。

**商讨窗打不开或找不到链接表。** 链接表默认在 `<DSH_HOME>\storages\discuss-links.json`，第一次用时自动创建；该目录写不进去时检查权限。

**账本脚本跑不起来。** 需要 Python 3.8+；确认 `安装\账本\` 下的脚本与规则模板放在一起，新工程用 `记账.py init-project --root "<工程根>"` 一次复制齐全。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [README.en.md](README.en.md) | English documentation |
| [更新说明.md](更新说明.md) | 各版本变更、涉及项目文件、兼容契约范围与回退提示 |
| [更新指南.md](更新指南.md) | 版本对应表、契约章节、升级与项目适配步骤、验证命令、失败回退与打包门禁约定 |
| [安装说明](安装/安装说明.md) | 安装、升级、卸载、自检、自动验收配置、账本脚本与包内容 |
| [第三方声明](THIRD_PARTY_NOTICES.md) | 内嵌价表/计价口径与冷会话扫描的来源、许可与版权声明 |
| [自动验收说明](lib/acceptance/README-自动验收.md) | enforce 状态机、开关、通知与边界 |
| [影子接入说明](lib/acceptance/README-影子接入.md) | 影子/正式接点、配置项与外部 store 布局 |
| [自动验收 v2 内核](lib/acceptance/README-v2.md) | 验核内核接口、证据、变异与渲染 |
| [指挥开关与设置细节](lib/switch/docs/DETAIL.md) | 指挥开关、设置注入、统一工作法与设置面板细节 |
| [派活说明](lib/dispatch/README.md) | `dispatch` 工具、技能授权、目标挂接与投递细节 |
| [交接说明](lib/handoff/README.md) | 交接流程、接班卡、交班纪要、锁与降级 |
| [Git 验收点说明](lib/git/README.md) | 验收点提交、路径限定回退、只读摘要与记录格式 |
| [派发事件与短回执](lib/dispatch/派发事件与短回执.md) | 合成事件、短回执与发单约定 |
| [word-doc 技能](lib/presets/技能/word-doc/SKILL.md) | 随包技能 word-doc（Word 生成与读取） |

## 许可证

本项目以 [MIT 许可证](LICENSE) 开源，版权所有者为 AgentDesk contributors。

第三方声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
