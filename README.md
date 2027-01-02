# AgentDesk · 多智能体工作台

[English](README.en.md) | 简体中文

> 让一个会话当**总控**、多个会话当**员工**：总控发单派活，员工按单交付，后台自动跑检查、存证并生成自动回执，总控在账本与看板上验收、记账，上下文快满时一键交接给下一任总控。

AgentDesk 是运行在 DeepSeek Harness（DSH）里的多智能体协作插件。装上这一个包，插件管理里只多一个条目 `@peiqi000/agentdesk`；派活、交接、指挥开关、员工预设、看板、商讨、Git 验收点七项能力都在里面，关掉这个包七项一起停用。

## 为什么用它

- **分工清楚**：一个总控负责目标、拆活和最终裁决，多个员工在独立会话里并行交付；员工有静态裁剪过的工具面，不会越权派活。
- **账本留痕**：项目状态只经 `记账.py` 写入，改前留底、原子替换、写后回读；派单、回执、验收和长期要求都有据可查。
- **自动证据**：在发单里封存检查清单（`dsh-checks`），后台自动运行、外部存证并生成六段自动回执；总控据此验收，不靠员工自圆其说。
- **安全默认**：自动验收在发布包里默认关闭；不扩大任何窗口的工具权限，不自动推送 Git，不自动改项目规则与账本。
- **可交接**：上下文将满时刷新简报、生成接班卡与交班纪要、开新总控窗并写回账本，工作线不断档。

## 核心优化：降低多智能体协作的 Token 消耗

多智能体协作的成本大头不是提示词长度，而是**每一步都把整段上下文重放一遍**。一次真实总控会话的实测样本里，处理量 42,099,787 Token 中有 41,143,552 是缓存读取（97.7%）；系统提示加工具定义每步 13,988 Token，只占 6.0%。所以真正有效的不是只砍提示词字数，而是**减少长上下文中的步数**，并缩短验收、交接和发单材料。AgentDesk 的核心优化围绕这一点：

- **自动验收后台执行**：员工窗空闲后，后台按发单封存的检查清单运行、存证并生成六段自动回执，再生成不超过 1500 字的验收摘要随通知内嵌给总控；总控读摘要与回执即可裁决，不必逐条读原始证据或自己复跑。实测样本中两单验收 16.59M Token、占整次会话 40.5%；分析估算改为读摘要后验收可降到 4–6 步、约 1.8–2.6M Token（**分析估算**，不是实测）。
- **发单原料只读视图**：总控写发单前用只读视图取当前项目状态，不超过 1500 字，带快照时间与输入哈希，不必翻整本账本；真机实测 935 字与 692 字。
- **交接降步**：交接时把接班卡与交班纪要内嵌进新总控的启动首条消息；新总控首轮读消息即报现状，真机实测 1 步完成。
- **工具面裁剪与白名单**：总控预设只保留 17 个常驻工具加按开关的 7 个，宿主全局工具按精确名字白名单放行；总控工具从 32 个收到 18 个，工具定义从 10,526 降到 4,752 Token/步（宿主 token-meter 口径：工具 schema JSON 字符数 ÷4 + 4；旧值取自上述实测样本，新值按本轮真机请求头同公式计算）。员工、只读探查、商讨预设同样静态裁剪各自的工具面。
- **提示词与规则单源**：规则只写当前最终状态，不保留旧版与兼容沿革；注入提示字符基线只减不增。
- **证据外置与预检前移**：自动证据存到工程外的 store；`dispatch` 与 `dispatch_stage` 都在开窗前（`dispatch_stage` 在占号前）预检封存清单与发单规格，不合格整单拒绝且零副作用；存在 `dsh-checks` 而封存被跳过时派发结果给可见告警。

| 机制 | 怎么省 | 数据口径 |
| --- | --- | --- |
| 自动验收 + 验收摘要内嵌通知 | 总控少读原始证据、少跑验收步 | 实测：两单验收 16.59M Token / 40.5%；估算：降到 4–6 步、约 1.8–2.6M；影子回放：9 个可控动作、摘要 1471 字 |
| 发单原料只读视图 | 不翻账本，一次读原料 | 实测：935 字、692 字；影子回放：1012 字 |
| 接班卡 + 交班纪要内嵌启动消息 | 新总控首轮只报现状 | 实测：首轮 1 步、0 次工具调用 |
| 总控工具面裁剪与白名单 | 每步少带工具定义 | 实测：32→18 工具、10,526→4,752 Token/步（同公式） |
| 角色预设静态裁剪 | 员工、只读探查、商讨只带本角色工具 | 产品行为（非 Token 实测） |
| 规则单源精简 | 注入更短、无历史句 | 字符基线只减不增 |
| 证据外置 + 发单前预检 | 不占窗口与上下文，坏规格零副作用 | 产品行为（非 Token 实测） |

影子回放（流程级回放，不是真机会话）：9 个可控动作完成一轮验收与发单，推算 Token 248,304 / 1,149,613（**推算**，非实测）。数据口径逐项区分实测、影子回放与分析估算；未测量的项不写节省比例，也不作保证。

## 七项能力

| 模块 | 能做什么 | 怎么用 |
| --- | --- | --- |
| 指挥开关（`p9-input-switch`） | 把当前会话接管为项目总控，开关本会话的指挥状态，提供常驻设置页（执行容量、自动交接阈值、员工技能授权、Git 管理等） | 输入框左侧「指挥」按钮；确认接管后本会话成为总控 |
| 派活（`dsh-dispatch`） | 派发单入口 `dispatch_stage`（`content` 六字段，一次完成自动取号→写发单→开窗→登记→投递；`dispatchEvent:false` 时走 `reserve-stage` + `dispatch` 两步），`dispatch` 是唯一发送工具（`kind:'new'` 开新窗投首条，`kind:'session'` 给已有会话发消息）；另提供员工检查点 `report_progress`、按需启用的自动验收 v2 | 总控调用 `dispatch_stage` 派新单（`dispatchEvent:false` 时用 `dispatch`）；`dispatch` target 可选 `skills`（需设置开启）本次授权已安装技能 |
| 交接（`dsh-handoff`） | 刷新简报、生成接班卡与交班纪要、开新总控窗、把新 `sessionId` 写进账本、给旧总控发停单通知；带 5 分钟交接锁 | 总控调用 `handoff({ 确认: "交接" })` 或敲 `/handoff [批次] [备注]` |
| 员工预设（`preset-worker`） | 预设「员工」：文件读写与检索、命令、job、web、browser、图片、todo、planning、compaction、document、dispatch、report_progress；去掉总控与 Git 工具 | 开员工窗时选择预设「员工」；员工只能发单条 `session` 回本项目总控 |
| 总控预设（`preset-orchestrator`） | 预设「总控」：常驻 17 + 按开关 7 的精简工具面；宿主全局工具只放行 `dispatch`、`handoff` 与事件/Git 共 9 个精确名字，摘除浏览器、时间线、子代理、排期、present、skill 与技能目录、document、插件管理与 MCP 等 | 交接开新总控窗自动用「总控」预设；也可新建会话手动选预设「总控」 |
| 看板（`dsh-board`） | 会话标题行「看板」按钮，展示项目全景、环节进度、挂账、要求、目标与 Git 只读摘要；指挥全景含目标地图、全部环节、长期要求、待处理、决策记录、回看与动态、计划树（按目标分层看时间线，只读）、用量与费用（按当前项目汇总 Token 与费用，区分环节/总控/未挂会话，含逐会话明细与会话跳转） | 点会话标题行「看板」按钮；全景页可按全局/指定目标/指定任务查看，左侧导航切换计划树与用量视图 |
| 商讨（`dsh-discuss` + `preset-discuss`） | 预设「商讨」与会话行「⋯」里的商讨窗：随启《项目现状卡》，按需读源会话，只出结论、经确认后投回源窗 | 会话行「⋯」打开商讨窗，或新建会话选预设「商讨」 |
| Git 验收点（`dsh-git`） | 仅总控可用的 `git_status` / `git_begin` / `git_accept` / `git_rollback`：验收通过后只提交本环节文件、可路径限定回退 | 设置页「Git 管理」自动检测候选目录，勾选即可，不必手输（可选手动填写兜底）；首次基线仍由总控确认；默认关闭，不推送 |

自动验收 v2 是派活模块的一部分，默认安全关闭，详见下文「自动验收与安全默认」。

## 工作原理

| 角色/部件 | 职责 |
| --- | --- |
| 总控 | 接管一个工程后，按总控提示（工1–工6）与 `dispatch_stage` / `dispatch` 工具 schema 写发单派活（默认 `dispatch_stage` 单入口）；验收读自动证据与回执，人工裁决 |
| 员工 | 在独立会话里按发单与 `员工资料\AGENTS.md`（员1–员10）交付；工具用法见注入的角色工具速查；完成时用 `report_result` 回报（也可用单条 `dispatch` `kind:'session'` 发「环节 {id} 完成」） |
| 账本 | `<工程根>\账本\` 保存状态、挂账、决策、要求、目标树与凭据；只有 `记账.py` 能写，改前备份，坏值回滚 |
| 验收 | 员工窗空闲后，后台按发单封存的检查清单运行检查、外部存证并生成六段自动回执；总控核对改动范围与哈希，按风险抽查，总控人工终裁 |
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
| 网络 | npm 源安装需要网络 | 离线安装脚本本地复制并建链接；只有兜底参数 `-RunPnpmInstall` 会联网 |

### 从 npm 源安装（推荐）

1. 在 DSH「插件 → 添加插件」里填 `@peiqi000/agentdesk`；或在 profile（`<DSH_HOME>\profiles\<profile>\package.json`）的 `dependencies` 里加 `"@peiqi000/agentdesk": "1.7.2"`，并在 `dsh.profile.bundles` 里加 `@peiqi000/agentdesk`。
2. 在 profile 目录重装依赖（例如 `pnpm install`），重启宿主。
3. 自检：设置 → 插件里能看到 `@peiqi000/agentdesk`、**1.7.2** 且已启用；设置页有「AgentDesk」分区；预设列表里有「员工」「商讨」「总控」；总控窗输入框左侧有「指挥」按钮；会话行「⋯」菜单里有「商讨」。

### 从发布 zip 离线安装

1. 把发布 zip 解压到任意目录，例如 `<解压目录>\AgentDesk`，确认这一层有 `package.json`、`cordis.patch.yml`、`README.md`、`README.en.md`、`LICENSE`、`更新说明.md`、`更新指南.md`、`lib\`、`locale\`、`安装\`。
2. 在 `<解压目录>\AgentDesk\安装\` 里打开 PowerShell：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1
   ```

   脚本会备份 profile 清单，把本包加入 `dependencies` 与 `dsh.profile.bundles`，复制插件到 `<DSH_HOME>\plugins\agentdesk`，在 profile 的 `node_modules\@peiqi000\` 下建链接，并在工程根建 `员工资料\`。常用参数：`-DshHome "<DSH 数据目录>"`、`-Profile "<profile 名>"`、`-ProjectRoot "<工程根>"`、`-Force`（插件目录是链接时先备份再装）。`DSH_HOME` 缺省是 `%USERPROFILE%\.dsh-new`。
3. 重启宿主。
4. 自检：设置 → 插件里能看到 `@peiqi000/agentdesk` 且已启用；设置页有「AgentDesk」分区；预设列表里有「员工」「商讨」「总控」；总控窗输入框左侧有「指挥」按钮；会话行「⋯」菜单里有「商讨」。

也可以让宿主工具 `plugin_manager(action="install_bundle", target="<解压目录>\AgentDesk")` 安装（已装过需先 `remove_bundle`）。完整参数、回滚与卸载说明见 [安装说明](安装/安装说明.md)。

## 五分钟上手

以下命令在工程根下执行；占位符按自己的环境替换：`<解压目录>`、`<DSH_HOME>`、`<工程根>`、`<项目名>`。

1. **登记工程并初始化账本**（新工程一次建档，幂等）：

   ```powershell
   python "<解压目录>\AgentDesk\安装\账本\记账.py" init-project --root "<工程根>" --name "<项目名>"
   ```

   它会在 `<工程根>\账本\` 放齐 `账本.json`、`挂账.json`、`决策.json`、`指挥开关.json` 与账本脚本，生成或补写工程根 `AGENTS.md` 的共用规则块（总控专属规则由插件按总控身份注入，不进根规则），在 `员工资料\` 下建 `AGENTS.md`（已有不覆盖）与 `.dsh-root`（指令根标记），并把项目登记到 `<DSH_HOME>\storages\指挥项目.json`。包内 `安装\账本\` 同时带 `规则模板.md` 与 `规则模板-员工.md` 两份模板供对照。

2. **开总控窗并接管**。在工程根下新建或打开一个会话，点输入框左侧的「指挥」按提示确认接管，本会话就成为该项目的总控。可在设置页调整「完全接管」「执行容量」（`maxRunningWindows` 为 1–8 的整数；1=串行；新安装缺省 1，旧文件按共享解析器兼容读取）。完全接管开时，派完或验收完当前批后账本里还有可办事项就在同轮继续处理下一件；关时派完或验收完当前批即停。普通派发与事件派发共用同一容量池；同文件/同目录或拿不准排队。

3. **总控发单派活**。用 `dispatch_stage` 单入口派新单：`content` 六字段，自动分配编号→写发单→开窗→登记→投递（`goalId` 必填，可选 `writePaths`/`newChildGoal`/`requireMostSpecific`，字段以工具 schema 为准）。需要先写已编号发单时用 `记账.py reserve-stage` 取号 + `dispatch` 的 `kind:'new'`（同一 `requestId` 与 `itemKey`）；按标题带号的入口可用。发单写法、判据、一单一窗与封存 `dsh-checks` 的要求见总控每轮提示与工具 schema；员工窗默认用「员工」预设。

4. **员工交付**。员工按发单与 `员工资料\AGENTS.md` 交付（员1–员10）；完成时用 `report_result` 回报（也可用单条 `dispatch` `kind:'session'` 向本项目总控发「环节 {id} 完成」）。

5. **验收与自动证据**。启用自动验收后（见下节），后台按发单封存的检查清单自动运行、存证并生成六段自动回执；总控读取自动证据与回执，核对改动范围与哈希，按风险抽查，人工给出最终 `pass` / `reject`。没启用时仍可人工验收并复跑命令。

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

自动验收与人工裁决的口径以总控提示工1为准：员工不手写验收自检/留证脚本或六段回执，产品自身回归照常；总控读后台自动证据与六段自动回执并人工裁决（总控人工终裁）。本文件只列开关与默认值。

**如何显式启用**：在已安装副本的 `cordis.patch.yml` 里修改 `acceptance`（例如只收拢待验收：`mode: 'enforce'`、`notify: true`、`autoPending: true`、`autoVerdict: false`、`rulesRevision: ''`），重启宿主后生效。`storeDir` / `stopFile` 留空时按 `DSH_HOME` 推导（store 必须在工程根外）；在 `stopFile` 指定位置放置停止文件可热熔断正在运行的自动验收。自动流程只经注入的 `记账.py` 写账，不自动清欠、不改要求或规则、不确认目标；高风险、不确定、超时、缺证据、哈希/封存不符、候选变化时一律交人工处理。

## 配置与权限边界

- **设置文件**：`<DSH_HOME>\storages\超级智能体-设置.json`（兼容运行时的文件名，请勿改名）。主要键：`hideWorkerRows`、`fullAutopilot`、`notifyOnWorkerIdle`、`handoffAtContextPercent`（0 关闭，或 30/40/50/60/70/80；推荐档 50%）、`allowParallelDispatch`（旧兼容镜像，由容量写入生成，不单独展示）、`maxRunningWindows`（执行容量 1–8；新安装缺省 1；旧文件仅在 `capacityVersion` 缺失时按 `allowParallelDispatch` 兼容：旧开关开且缺上限=6、合法上限=该值、旧开关关/缺失或上限非法=1+提示；新格式 `capacityVersion:2` 只认合法 1–8）、`receiptBatchSize`（总控回执收件箱每批最多条数，1–4，缺省 2；内部调优）、`allowWorkerSkills`（缺省 false）、`gitEnabled` / `gitManagedPaths` / `gitMode` / `gitAutoPush`（缺省 false / [] / acceptance / false），以及员工默认模型三键 `defaultProvider` / `defaultModel` / `defaultReasoningEffort`。设置页可读写，坏值不写入；仅显式容量写入才生成 `capacityVersion:2` 并升级旧文件，读旧文件不写盘；设置改动经同步通道生效，部分设置注明「重启宿主后生效」。
- **项目登记表**：`<DSH_HOME>\storages\指挥项目.json`，每项 `{名,根,账本}`；各处按会话 cwd 命中的条目解析工程根与账本，不回落固定路径。
- **统一工作法**：总控每轮系统提示自动带统一工作法块（缺省 13 行，唯一权威在 `lib\switch\settings-section.js`）、总控专属规则段与角色工具速查；完全接管开关同步决定工4与授权/停手段的轮次口径：开时同轮继续处理可办事项并保留停止点，关时派完或验收完当前批即停；适配提醒只在需要适配或契约越界时按需输出。其他窗不加载总控规则与速查。自动交接推荐档 50%。
- **派发单入口**：根 `cordis.patch.yml` 的 `dsh-dispatch.config.dispatchEvent` 默认 `true`，`dispatch_stage` 注册为总控派新单的入口；`dispatchEvent:false` 时关闭 `dispatch_stage`，走 `记账.py reserve-stage` + `dispatch` 两步。`acceptEvent` / `goalEvent` 默认 `false`；员工/只读探查/商讨预设由 deny 列表摘除 `dispatch_stage`，执行时只允许本项目总控。
- **要求入账**：长期要求以 `账本\要求.json`（R 编号）为权威；入账、改写、停用与恢复的规则见总控提示工5，命令与字段见 `记账.py --help`。
- **凭据登记**：验收后凭据登记见总控提示工1凭据登记与 `记账.py set-evidence --help`。
- **轮次与派发**：指令轮/回执轮/接班轮与停止点见总控提示工4；可办只认账本已有事实（待办计划、进行中目标验收口径里明确未完成的步骤、未清且能直接开工的后续事项）；回执收件箱每批最多 `receiptBatchSize` 条（缺省 2，认 1–4），剩余回执由插件空闲时自动投下一批，实现见 `lib\dispatch\README.md`。
- **插件适配提醒即待办**：总控窗出现〔多智能体工作台｜插件适配提醒〕且「是否需要适配：是」或契约越界时，总控本轮必须处理、不当背景略过；需改规则/脚本的，当场列将改文件与命令给用户确认，确认后按 [更新指南](更新指南.md) 完成适配并用 `记账.py set-adapter` 登记。未登记≠无需适配；未登记或越界期间提醒每轮重复。
- **总控回执收件箱**：发往项目总控的回执类消息先进队列 `<DSH_HOME>\storages\总控回执收件箱.json`（原子写、重启恢复），按 `receiptBatchSize` 分批合成一条消息投给总控；总控 `running` 时不投，空闲时自动投下一批。投递失败保留并有限重试 3 次；已终态环节的过期回执/通知丢弃并记日志。`no-receipt-file`（员工窗末条消息未识别到 `回执.md` 路径）仍按免自检口径跳过不发，只记一行 `receipt-skipped`。
- **员工、商讨、总控与普通窗**：员工预设静态裁剪掉总控与 Git 工具；总控预设只保留总控工具面并按精确名字白名单摘除其余宿主全局工具（`lib\presets\lib\orchestrator-tools.js`）；员工/只读探查规则以 `员工资料\AGENTS.md`（员1–员10、探1–探8）为准；工具用法见按角色注入的速查（`lib\common\工具速查.js`）；角色权限实现见 `lib\common\window-identity.js` 与各模块 README。商讨窗只额外获准写 `总控\成品\商讨-<主题>\成品\*.md` 方案文档，其他受保护路径照旧拒。
- **权限边界**：插件不扩大任何窗口的工具权限，不改其它插件；规则一处权威：共用规则在工程根 `AGENTS.md`，总控专属规则与统一工作法按总控身份注入，员工/探查规则在 `员工资料\AGENTS.md`，长期要求在 `账本\要求.json`，发单判断标准只在总控提示；其他文档只引用。
- **数据与日志**：投递日志 `<DSH_HOME>\logs\指挥-投递.jsonl`、交接日志 `<DSH_HOME>\logs\交接-投放.jsonl`、员工工具闸日志 `<DSH_HOME>\logs\preset-deny-tools.log`、总控白名单闸日志 `<DSH_HOME>\logs\orchestrator-tools.log`、商讨链接表 `<DSH_HOME>\storages\discuss-links.json`、自动验收外部 store `<DSH_HOME>\acceptance\`；工程事实在 `<工程根>\账本\`。
- **账本与回退**：`账本.json` / `挂账.json` / `决策.json` 等只经 `记账.py` 写，改前留底在 `账本\备份\`。Git 只做验收点提交，不推送、不建远端、不改全局配置；回退时基线外新建文件移入本环节 `待删除\` 保留而非删除。
- **升级与卸载**：升级用新包再跑一次 `安装.ps1` 并重启，项目侧按 [更新指南](更新指南.md) 对齐脚本并用 `记账.py set-adapter` 登记适配；卸载运行 `安装\卸载.ps1`（或加 `-KeepPluginFiles` 只停用），不会删账本与会话。

## 兼容性/契约

- 当前插件版本 **1.7.2**，兼容契约 `current = 1`、`minSupported = 1`，支持契约 `[1, 1]`；契约声明唯一来源是包内 `package.json` 的 `dsh.contract`。
- 账本脚本需要 Python 3.8+，六份脚本与两份规则模板要放在同一目录（`init-project` 会一次放齐）；插件本体只依赖宿主提供的 Node.js 20+ 与 DSH 接口。
- 升级指南与版本对应表见 [更新指南](更新指南.md)；各版本变更见 [更新说明](更新说明.md)。
- 契约 1 内只做向后兼容增量；项目以 `账本\插件适配.json` 登记已适配契约，只由本项目总控用 `记账.py set-adapter` 写（`show-adapter` 只读查看）。

## 常见问题

**安装后插件管理里没有 `@peiqi000/agentdesk`。** npm 源安装先确认 profile 的 `dependencies` 与 `dsh.profile.bundles` 都写着 `@peiqi000/agentdesk`，并已在 profile 目录重装依赖；离线安装确认 `<DSH_HOME>\plugins\agentdesk\package.json` 与 `<DSH_HOME>\profiles\<profile>\node_modules\@peiqi000\agentdesk` 都在，缺链接就重跑 `安装.ps1`，仍建不上时在 profile 目录跑一次 `pnpm install`，或安装时加 `-RunPnpmInstall`。再看 `<DSH_HOME>\logs\` 最新日志。

**点「指挥」没成为总控。** 接管需要确认，且当前会话 cwd 命中项目登记表里的工程根；未登记时先运行 `记账.py init-project` 或把项目追加到 `指挥项目.json`。

**员工窗调 `dispatch` 被拒。** 员工/只读探查只能发单条 `kind:'session'` 给本项目总控，不能开新窗、批量或带 `goalId`；开新窗和派单需要总控身份。

**自动验收没有运行。** 发布包默认 `mode: 'off'`；确认已把已安装副本 `cordis.patch.yml` 的 `mode` 设为 `shadow` 或 `enforce` 并重启宿主，`storeDir` 在工程根外，且没有 `acceptance.stop` 熔断文件。`autoVerdict` 默认关闭。

**技能授权不生效。** `allowWorkerSkills` 缺省 `false`；打开后总控才能在 `dispatch` 的 target 里带 `skills`，名字必须在包内 `lib\presets\技能\<名字>\SKILL.md` 白名单中（当前为 `word-doc`）。

**Git 工具被拒绝。** 设置页「Git 管理」默认关闭；启用后自动检测候选目录，勾选即可，不必手输（高级区可手动填写兜底）；完成首次基线，首次基线仍由总控确认，`gitMode` 只接受 `acceptance`，永不推送。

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
