# 指挥全景正式页（P176 只读基线 → P183 长期要求正式写入）

`GET /api/p2-board?view=panorama` 返回正式整页，`format=json` 返回同一份真实 bundle。
页面是已验收最终前端的正式资产：`panorama/assets/template.html`、`style.css`、`script.js`，
由 `panorama/page.js` 在服务端内联注入 bundle；运行期只读插件自身文件，不依赖 `总控\` 目录。

> **现行权限与视图口径（P227/P260）**：所有 cwd 命中已登记、账本可读的窗口（总控、登记员工、普通窗、
> 商讨窗、旧员工窗）都可只读整份全景与所有登记项目的只读数据；写要求仍只认目标项目总控。回看保留
> 计划历史动态；计划条目卡归入一级导航「计划树」（P260，只读，按目标分层看时间线）；设置页不再
> 提供只读全景入口（P238）。下文 P187/P189/P199 等段落保留历史记录，与 P227/P260 冲突处以文末对应一节为准。

P176 把最终前端接到真实账本（只读）；P183 在**保留最终前端结构、样式、交互与动效**的前提下，
把「长期要求」从只读接成**真实的账本授权写入**：新增、编辑、停用/启用、补充说明、关联目标
都由当前项目账本目录的 `记账.py` 唯一写入口校验并原子落盘，页面不直接改 JSON、不把业务数据写
localStorage、不谎报成功。

## 1. 最终前端基线与变换边界

| 基线 | 字节 | SHA256 |
| --- | ---: | --- |
| 最终演示 `指挥全景看板演示.html` | 863222 | `FEE1E4A70BB970AD8180948840CD959CBA71AADA2DC97ACEE5855D9F4ADC1561` |
| 拆分模板 `全景看板模板.html` | 31798 | `84CAC8E93731C3C5FAF891C80EB7D16C2B4CBB6A29BC939384D60B7A8DFA2962` |
| 拆分样式 `全景看板样式.css` | 69912 | `3804166AD08746C0301F48B7DF0678C02E5A528FDCEF7C3592A5A4D5626BE705` |
| 拆分脚本 `全景看板脚本.js` | 125109 | `D0AED39FF33535EBFB06F56B60DDB3A0AB9C0C52919EEE1D4C756170939E99BA` |

P183 正式资产哈希、字节数与逐项变换记录在 `panorama/baseline.json`；自检逐项核对，不取演示快照作生产数据。

- **保留**：最终 DOM 标识与层级（顶部项目菜单、左导航、目标画布、右侧详情栏、要求/待办/决策视图、回看、弹窗）、
  CSS 主体与媒体查询、地图布局/取景/缩放/图例/多展开/FLIP/连线/300ms 动效、`prefers-reduced-motion`、
  列宽相邻让位/键盘/双击/重置、要求分组筛选与详情、要求目标级联树、决策与待办多选树/搜索/分页/详情。
- **数据边界**：注入真实 bundle；不恢复 P176 移除的 `REQ_SRC`、`REQ_OVERRIDE_KEY`、`reqOverrides`、
  `persistCurrentReqs`、`applyReqOverride` 等演示覆盖链路；`localStorage` 只有 `dsh-deck:prefs:v1`
  界面偏好（导航开合、页面内上次切换的项目记录、列宽），首屏默认不取该记录，不存任何要求/目标业务数据。
- **要求写操作（P183）**：添加、编辑、停用/启用、补充说明、关联目标全部恢复；`reqResetDemo`
  继续隐藏禁用（演示用还原入口不进入正式页）；保存只经同源 `POST`，成功才用服务端回读 bundle 重画；
  失败保留原数据与表单内容并就地显示可读原因；无假保存/假停用。
- **终态**：`已被取代` 是历史终态，卡片与详情只读展示（「查看 · 已终态」入口 `data-req-view` 打开只读查看弹窗、状态切换禁用），
  不能被改回其他状态或修改任何字段。P189 起只读浏览的项目同样只用 `data-req-view` 查看，不渲染可用的 `data-req-edit`。
- **宿主动作（P187）**：员工环节详情的「打开员工会话」按钮可用；在 DSH 整页承载面里点击时只把该环节真实负责窗口号经同源
  `postMessage` 交给宿主既有会话跳转链路并收起整页，独立打开全景页时只给明确说明，不假装跳转、不请求外链。
- **回看与计划树**：回看复用 `buildModel().recap`（本轮最新检查点、30 分钟留意事实、状态迁移/检查点
  动态），计划历史 `kind:"plan"` 进入 recent/feed；没有事实时如实空态。计划条目（`plans / planGroups`）
  在「计划树」视图的计划条目卡只读列出。要求写入只追加 `kind=requirement` 流水，不编造计划历史或时间。

## 2. 路由与 bundle 契约

- `apply()` 的 `resolve()` 对 GET 读路使用 P227 独立 `judgeReadState`：cwd（显式或由 `sessionCwd`
  补齐）命中登记表且账本可读就可只读；不再要求员工/总控身份。POST 写路与非目标 `op=review` 仍用旧
  `judgeState/switchGate`；三种写 op 另由 `authorizePanoramaSave` 只认各项目总控。
  `ledger` 仍只是登记表白名单内的诊断参数；无 cwd、未登记、坏账本拒绝且不构建项目 bundle。
- `GET /api/p2-board?view=panorama&format=json` → `200`：
  `{ schemaVersion:1, readOnly:true, writable:true, defaultProject, defaultProjectKey, viewerSessionId, generatedAt, projects:[...] }`。
  `readOnly:true` 表示这是一份读到的快照；写操作走独立 POST，不在 GET 上发生。
- `GET /api/p2-board?view=panorama` → `200 text/html`，内联同一份 bundle 与最终前端资产；无外链脚本/样式/网络。
- `GET /api/p2-board?view=panorama&op=evidence-document`：P199 受控只读凭据文档/决策记录入口（详见 P199 一节）。
- `POST /api/p2-board?view=panorama&op=requirement-save`：P183 新增的正式保存入口（详见第 3 节）。
- 默认摘要/详细页也走读门，非总控窗口可只读取数，但状态页/按钮禁用写；`view=all` 形状不变；
  `POST ?op=requirement-set` P227 起也只认总控；其它未知 POST op 仍 405。

每个 `projects[]` 项按最终前端脚本消费形状：

| 字段 | 含义 |
| --- | --- |
| `name/batch/tagline/snapshotAt/id` | 当前登记项目的页眉事实（`snapshotAt` 为采集时刻） |
| `projectKey/current` | `projectKey` 是该项目在本次快照里的稳定唯一键（按登记账本规范化路径派生，重复登记加序号）；`current=true` 只标服务端认定的当前会话所属项目，重名项目也不混淆 |
| `meta` | 计数（环节/未清待处理/决策/要求/目标）、正式说明、推导口径、`goalTreeState`；不设 `demo:true` |
| `root` | 项目根显示信息；`ultimate` 只来自正式目标树根原话，没有则 `null`；`placeholder=!hasGoalTree` |
| `canSaveRequirements` | 只有**那个项目自己账本**的 `总控.sessionId === 请求会话` 且会话非空才为 `true`；其它窗口（含员工/普通/商讨/旧员工窗）跨项目的只读 bundle 恒为 `false`；占位项目恒为 `false` |
| `rootPath` | 可读项目（含 P189 只读浏览的其它项目）的登记根路径；前端保存时作为 `cwd` 指明「当前显示的项目」，服务端仍按该项目账本总控重验身份；占位项目为空串 |
| `goals[]` | 仅 `confirmed` 且通过契约校验的目标；`id` 是派生层级编号，`internalId/legacyId` 保留内部与旧号，`parent` 为父编号或 `root`，含 `current/status/statusLabel/quotes/notes/tasks/requirements/counts` 等；`requirements` 由 `要求.json` 的 `关联目标` 精确映射得到 |
| `tasks{}` | 账本 `环节[]` 按 `id`：`name/status/date/time/last/window/returns/goal/evidence/raw`；`goal` 仅取目标树 `stageIds` 关联；P199 的 `evidence` 仅带三项凭据引用与状态，不读文件正文 |
| `requirements{}` | 账本 `要求[]` 按 `id`：`text/status/strength/date/note/rawScope/cost/usage/notApplicable/expiry/source/replacedBy/replaces/batch/raw`；`note` 取 `补充说明`；`linkedInternalIds` 是 `关联目标` 中确实存在且已确认的稳定内部 id（保序去重），`linkedGoals` 是对应的派生显示编号，`declaredLinks` 是原始 `关联目标` 归一结果；旧记录无 `关联目标` → 三个数组为空（全局适用） |
| `debts[]` | `projectDebts` 投影出的未清条目（`状态 === '未清'`）；保留 `text/status/batch/severity/raw`；P256 起另带 `title/type/impact/nextStep/detail/sourceStage/goalInternalId`（旧条目对应空串，`text` 仍为 `内容`）；P303 起逐条带 `分类/actionable/blockers`，`goal` 只来自显式 `关联目标` 对应的正式目标（在途候选/历史留存），关联待核为 `null` |
| `decisions[]` | 全部 `决策.json` 记录；`text=结论`、`impact=影响面`、`date/batch` 原样；`goalRefs` 是结论/影响面明确提到且在账本存在的环节号 |
| `recent/recap` | `recap` 复用 `buildModel` 回看口径（检查点/事件/留意/主线），P227 新增 `plans/planGroups/nextPlan`；`recent=recap.recent`，计划历史 `kind:"plan"` 与旧 stage/检查点共用排序与 recent 8 / feed 50 上限 |
| `plans/planGroups/nextPlan`（P227） | bundle 顶层的计划只读投影。`plans[]` 按 `计划.json` 数组顺序，每条含 `编号/动作/状态/来源要求/来源目标/来源目标内部id/承接环节/等/创建时间/更新时间/更新操作者/历史`；`planGroups[]` 是 `{key,kind,label,items}`（requirement → goal → unclassified 优先级，组间首次出现顺序）；`nextPlan` 只取第一条 `状态:"待办"`，没有为 `null`。缺失/坏 JSON/非数组按 `[]`/`null`，不可读占位同样为空 |
| `goalTree` | 只读诊断：`state/ok/available/error/issues/file/quarantined/total/currentGoalInternalId`；不改变其它视图 |
| `usage`（P318/P319/P320/P321） | 不再内联于全景 bundle。用量与费用由同源只读接口 `GET /api/p2-board?view=panorama&op=usage&format=json&project=…` 按当前项目懒加载（P319）；P320 起只读宿主内置 `sessionQuery` 的会话目录与原始事件并用插件内嵌价表计价，不依赖或调用任何外部费用插件；P321 起冷会话优先按最小字段扫描 `DSH_HOME/sessions` 日志，只在插件自有 `DSH_HOME/storages/dsh-command-deck/usage-session-cache.json` 写可删重建的扫描缓存。字段含 `state/currency/generatedAt/totals/stages/controller/unassigned/skippedSessions/notes`，按工程根、员工窗口、总控会话归属；不写账本、不写设置。字段、公式、缓存与降级见文末 P318/P319/P320/P321 一节 |
| `readError` | 仅不可读占位项目：原因字符串，如 `未开启指挥`/`账本不存在`；此时不携带任何账本记录 |

**推导口径（只读，不写账本）**

- 环节归属：目标树的 `stageIds` 指向真实环节；同环节被多个目标声明时，展示顺序第一个为目标主归属。
- 要求关联（P183 唯一口径）：每条要求的 `关联目标` 数组里是目标稳定内部 `id`（不是派生显示编号 `Gx.y`，
  也不是旧号 `legacyId`）。bundle 只把「已确认、存在、未被隔离」的内部 id 映射到 `linkedGoals`；
  不自动加父/子/祖先/后代；`关联目标` 缺失或空数组 = 全局适用。
- 待处理：P303 起分类只认显式 `关联目标` 与正式目标状态（在途候选/历史留存/关联待核，可办仅在途候选且授权+前置条件+无冲突）：confirmed+active 映射到派生显示编号 `goal`，confirmed+终态保留原目标（历史留存），缺目标/目标不存在/未确认/状态未知或冲突一律 `分类=关联待核` 且 `goal:null`（不再沿来源环节/编号前缀/清偿批次兜底归属）。`task` 仍可沿显式来源环节/关联环节/前缀/批次对上真实环节用于导航。状态、内容、清偿批次原文仍保留在 `status/text/batch/raw`；新字段 `标题/类型/影响/下一步/细节/来源环节` 保留在 `title/type/impact/nextStep/detail/sourceStage`（旧条目为空串，显示回退 `text=内容`）。
- 决策：只扫描 `结论`、`影响面` 中形如 `P数字` 且确实存在的环节号；最先匹配且有目标归属的为 `goal`（主归类），
  其余不重复列 `relatedGoals`；没有归属目标的记未归类（`goal:null, relatedGoals:[]`）。不改结论/影响面/日期/批次。
- 严重度仅为查阅辅助：`内容` 的前缀 `【中】/【低】/【高】` 推出 `中/低/高`，否则 `未分级`；`text` 原文不改。

## 3. 长期要求正式写入（P183）

### 3.1 唯一写入口：`记账.py save-requirement`

候选脚本在 `成品\发布\源\dsh-command-deck\安装\账本\记账.py`（发布源；真实 `账本\记账.py` 由总控在验收后同步）。
看板服务端只起 python 子进程调 `<账本目录>\记账.py save-requirement`，参数数组、不拼 shell；
解释器取 `config.pythonExe → config.python → DSH_PYTHON → python`，脚本路径可用 `config.ledgerScript` 覆盖
（测试/影子副本放同名脚本即可）。

| 参数 | 说明 |
| --- | --- |
| `--id R#` | 省略=新增；给出=编辑已有记录 |
| `--要求` | 正文；去首尾空白后 1–300 字符（按 Unicode 字符计）；新增必填 |
| `--强度` | `必须` / `应当` / `可以`；新增必填 |
| `--状态` | 新增：只接受 `生效`（初始状态固定生效）；编辑：照既有状态机 `生效↔停用`，同状态不算迁移；设 `已被取代` 必须由后继要求经旧口 `set-requirement --被取代为` 指定，本命令明确拒绝并说明 |
| `--补充说明` | 去首尾空白后最多 120 字符；非空写入；空串/纯空白 = 删除该字段（不落空值） |
| `--关联目标` | 可重复给单个稳定内部 id，或给一个 JSON 字符串数组；去重保序；空数组 `[]` = 全局（删除该字段） |
| `--by` / `--no-backup` | 公共参数；`--by` 记流水里的调用会话，看板传当前总控 sessionId |

行为：

- **新增**：R 编号 = 现有最大 R 数字 + 1（只增不复用）；`状态=生效`；`日期` 取本机当日；`批次` 取 `账本.json` 的 `批次`；
  `REQ_FIELDS` 旧字段（代价/用在哪/不适用/范围/到期/来源/被取代为/取代了）写空串保持形状；
  `补充说明`、`关联目标` 非空才写。
- **编辑**：只改给出的字段；保留 `id`、原 `日期`、`批次`、未给出的旧字段与未知字段（含旧记录旧值）。
- **已被取代 终态**：`save-requirement` 拒绝对终态记录做任何编辑（正文/强度/状态/补充说明/关联目标），记录原样保留；
  旧 `set-requirement` 的元数据语义不变。
- **关联校验**：非空时每个 id 必须出现在同目录 `目标树.json` 中且是可用正式目标（`source=confirmed`、必填字段合法、
  不是孤儿/环/重复/挂在候选或环下的被隔离节点）；只校验、不扩写父子祖先后代，绝不改 `目标树.json`。
  没有 `目标树.json` 时非空关联拒绝、全局允许；目标树坏 JSON/结构不对时拒绝非空关联并报可读原因。
- **原子/审计**：沿用 `记账.py` 文件锁 `.记账.lock`、写前/写后留底（`备份\要求-*.json`，保留最近 30 份）、
  原子替换（同目录临时文件 + fsync + os.replace）、写后回读复核；流水 `kind=requirement`、`--by` 记总控会话。
  任一校验拒绝退出码 2（argparse 参数错误也非 0）；留底失败退出码 4；`要求.json` 一个字节不变、不留底、不记流水。
- **旧命令兼容**：`add-requirement`（P186 起新增必填 `--适用类型 全局/目标/任务` 与相应 `--关联目标`/`--关联环节`，仍必填 `--代价`，缺类型不默认全局、直接拒绝；旧描述字段只作人读说明）、`set-requirement`（仍无改正文入口）对新增字段容忍并原样保留，旧无新字段记录仍按全局读；`list-requirements --json` 原样含新字段；`show --id R#` 展示 `补充说明`、`关联目标`
  （数组以 JSON 文本一行展示，不截断）；旧看板「要求与口径」、交接包、摘要索引对新增字段容忍。
- **关联落盘形态**：只写进 `要求.json` 该条的 `关联目标` 数组；空数组/清空时删除字段；不同时写目标树。

### 3.2 看板授权写入接口

`POST /api/p2-board?view=panorama&op=requirement-save&sessionId=<本会话>`，请求体 `application/json`
（也接受 `application/x-www-form-urlencoded`）：

```json
{ "id": "R6（编辑时给；新增省略）", "要求": "…", "强度": "必须", "状态": "停用（可选；仅编辑且确实改变时给）",
  "补充说明": "…（空串=删除）", "关联目标": ["goal-root-b", "goal-b1"] }
```

- **定位与授权**：走同一套 `resolve()` / `judgeState()`；写操作拒绝 `ledger` 诊断参数（400）。
  在 `judgeState` 放行（总控窗或登记过的员工窗）之后，再要求 `state.sessionId` 非空且
  `=== 账本.json 总控.sessionId`。员工窗、普通窗、未登记、无会话（只给 cwd）、坏账本、未登记 cwd、
  跨项目越权一律拒绝且**零写盘**（不 spawn、不备份、不记流水）。员工窗仍可读页面，bundle 标
  `canSaveRequirements:false`，前端写按钮禁用。P189 的只读浏览不放宽这一关：甲项目总控在全景里点开
  乙项目只能看，直调保存乙仍 403 零写盘；只有乙账本自己的 `总控.sessionId` 能写乙。
- **多项目定位**：前端保存时带 `sessionId` + `cwd=当前显示项目的 rootPath`；服务端按 `cwd` 命中登记项目并重验
  「本会话是该项目的总控」。同一总控会话可以写自己控制的其他项目，但不会串写默认项目。
- **执行**：服务端只调用 `state.ledgerFile` 同目录的 `记账.py save-requirement`（参数数组：`--id/--要求/--强度/
  --状态/--补充说明/--关联目标 <JSON数组>/--by <当前会话>`），只把请求体里给出的字段传给脚本。
- **成功回包**：`200 { ok:true, id:<新增分配或编辑的 R#>, output, ...重新从磁盘 buildModel 后的完整 bundle }`
  （含 `projects/defaultProject/defaultProjectKey/generatedAt/viewerSessionId` 等，与 GET `format=json` 同形，另有 `ok/id`）。
  回读与写入在同一次请求内完成，不是内存拼假。
- **业务失败**（脚本校验拒绝/脚本退出非 0/脚本缺失等）：`200 { ok:false, error:<可读原因> }`，不带 bundle；
  前端按 `ok` 判定并就地显示原因（不返回 4xx，避免浏览器把可预期的校验失败记成网络控制台错误）。
  请求体不是合法 JSON / 结构不对：`400 { ok:false, error }`；授权/定位失败：`403 { ok:false, error, detail }`；
  `ledger` 参数：`400`；其它未知 POST op：`405`。
- **旧口**：`POST /api/p2-board?op=requirement-set&id=R#&to=停用|生效` 保持原行为（能看这本账的总控窗或员工窗都可），
  仍只调 `记账.py set-requirement`；对 `已被取代` 终态由脚本拒绝。

### 3.3 前端正式管理（保留最终基线）

- **添加**：顶部「添加要求」→ 弹窗（标题「添加要求」、保存按钮「保存要求」）；正文实时计数（≤300）、档位必须/应当/可以、
  范围全局适用/指定目标、折叠复选树、补充说明（≤120）、归档类型实时预览。新增状态固定 `生效`（状态下拉禁用并说明）。
- **编辑**：卡片「编辑」或详情栏「编辑要求」→ 弹窗（标题「编辑要求 · R#」、保存按钮「保存修改」）；回填正文/档位/状态/
  说明/范围/已关联目标；保留 id 与日期；旧字段由账本原样保留。
- **停用/启用**：卡片与详情栏按钮直接 POST `{id, 状态:'停用'|'生效'}`；成功才重画；终态按钮禁用显示「已终态」。
- **校验**：正文空/超长、选指定目标却一个未选、说明超长就地报错且弹窗不关闭、不发请求；服务端错误（如尝试设
  `已被取代`、关联校验失败、脚本失败）在弹窗底部 `#reqFormErr` 就地显示，保留表单内容与原数据，无假成功。
- **关联三态**：发送选中项的稳定内部 id 集合（按目标显示顺序去重保序）；勾父框选中自身与全部后代；取消某子框父框半选、
  父级仍保留在集合中；补齐整支父框恢复实心；取消父框清空整支；全局适用保存时发送空数组并删除 `关联目标` 字段；
  历史只关联父目标的记录打开显示父级半选、后代未选，只打开不修改不扩写，实际保存按新复选集合落盘；无目标树项目只能全局。
- **成功更新**：`adoptBundle(result)` 用服务端回读 bundle 替换当前数据并按 `DATA.projectKey || DATA.name` 调用 `loadProject` 重画当前项目（保留当前视图与
  要求筛选/搜索），卡片分组、同排等高、统计、筛选计数、导航徽章、目标详情关联要求同步更新；成功 toast 提示实际编号/状态。
- **刷新恢复**：页面重新加载从真实 `要求.json`/`目标树.json` 重建同一份 bundle；不读任何本地业务缓存。
- **键盘/无障碍**：Enter 打开新增并聚焦正文、Esc/遮罩/关闭/取消不保存；树仍为 `role=tree`/`treeitem`、
  `aria-checked=true|false|mixed`、原生 checkbox 的 `indeterminate` 与视觉一致；终态弹窗字段禁用、保存禁用。

## 4. 正式目标数据契约：`<账本目录>\目标树.json`

文件不存在 = 本项目尚未建目标树（`goalTree.state:"missing"`，`goals:[]`），不创建该文件。文件为 UTF-8 JSON 对象：

```json
{
  "version": 1,
  "currentGoalId": "goal-speed",
  "root": {
    "title": "项目根目标名",
    "subtitle": "根目标说明",
    "ultimate": { "text": "用户终极目标原话", "ref": "U01", "time": "2026-12-01T08:00:00+08:00", "session": "s01", "seq": 1 }
  },
  "goals": [
    {
      "id": "goal-speed", "parentId": null, "title": "根目标",
      "source": "confirmed", "status": "active",
      "createdAt": "2026-12-01T08:00:00+08:00",
      "legacyId": "O1", "quote": "用户原话", "excerpt": "原话摘录",
      "quotes": [{ "text": "原话或摘录", "excerpt": true, "ref": "U08", "time": "2026-12-02T09:00:00+08:00", "session": "s08", "seq": 88 }],
      "notes": ["总控拆解或进展说明"], "statusNote": "状态说明",
      "removedStrategy": { "title": "撤下策略", "text": "为什么撤下" },
      "stageIds": ["P2", "P4"]
    }
  ]
}
```

- **必填**：每个目标的稳定 `id`（唯一非空字符串）、`title`、`source`（`candidate|confirmed`）、
  `status`（`active→进行中`、`achieved→已达成`、`abandoned→已放弃`、`adjusted→已调整`）、可解析的 `createdAt`。
- **可选**：`parentId`（空/缺省为根，父须为已确认目标）；`legacyId`（保留旧号供核对）；`quote`/`excerpt`
  或结构化 `quotes[]`；`notes[]`、`statusNote`、`removedStrategy`；`stageIds[]`（正式关联员工环节）；
  根 `ultimate` 与根标题/副标题。
- **只描述结构/状态/来源**：目标树不承载长期要求关联。旧字段 `requirementIds` 不再解析为节点字段，读到也忽略、
  不回写、不产生诊断，不作为真相源；某旧 fixture 同时带 `requirementIds` 时以 `要求.json` 的 `关联目标` 为准。
- **层级编号**：只由树结构与创建时间派生。根按 `createdAt` 升序为 `G1、G2…`，
  同级子目标按 `createdAt` 升序接在父编号后：`G1.1、G1.2…`；创建时间相同按输入顺序稳定排列。
  编号不是内部 id，不写回文件，也不拿旧号固定映射（`legacyId` 原样保留在 bundle 供核对）。
- **当前主线**：`currentGoalId` 指向已确认且存在的内部 id 时，仅该节点 `current:true`；指向坏/候选/不存在 id
  时写 `unknown-current` 诊断并保持无主线，不猜一个。
- **候选与确认**：只有 `source:"confirmed"` 节点进入正式 `goals[]`；`candidate` 节点不进入生产 bundle，
  写 `unconfirmed` 诊断。候选子节点的后代按孤儿隔离。
- **降级**（坏数据不拖垮账本其它视图）：
  - 缺文件 → `state:"missing", ok:true, available:false, goals:[]`；
  - 空 `goals` → `state:"empty"`；全是候选 → `state:"unconfirmed"`；
  - 坏 JSON / 顶层非对象 / 缺 `goals` 数组 / 无可用节点 → `state:"invalid", ok:false`，`error/issues` 带原因；
  - 缺必填字段、重复 id、孤儿、环或挂在环下的节点、非法数组字段 → 隔离并逐条写 `issues[].kind`
    （`invalid-node/duplicate-id/orphan/cycle/invalid-field/...`），可用节点继续展示，`state:"partial"`；
  - 无目标树或坏目标树时，`tasks/requirements/debts/decisions/recap` 照常返回，目标显示保持未归属/未归类；
    要求保存仍可全局适用，非空 `关联目标` 由账本拒绝。

## 5. 多项目与权限隔离

- `projects` 严格按登记表顺序。当前项目必须已过 `resolve()` 的 GET 读门（`judgeReadState`）。
- **P227 全项目只读口径**：只要请求能只读命中至少一个已登记且账本可读的工程，就对登记表所有
  项目按各自真实账本 `buildModel` 构造成只读 bundle：总控、员工、普通窗、商讨窗、旧员工窗无差别。
  无目标树项目照实 `goalTree.state="missing"`、空项目给真实空状态；默认项目是请求 cwd 命中的工程，
  跨项目选择器可切到任一其它登记项目。`canSaveRequirements` 逐项目只在请求会话等于该项目总控时为 true。
  写提交后回读 bundle 也使用同一抓取逻辑。
- 坏账本、登记表缺根或账本的其它项目，对谁都只返回不可读占位：`readError`、`sourceKind:"unavailable"`、
  空 `tasks/goals/requirements/debts/decisions`，不带任何账本字段或路径；`canSaveRequirements:false`、`rootPath:""`。
- `loadProject(ref)` 立即重置展开/选中/筛选/详情并重新绘制当前项目；切换时关闭要求弹窗、清空旧详情 DOM，
  不混入上一个项目的目标、要求、待办或决策。界面偏好只存页面内切换记录，不存业务数据；刷新后按同一 bundle 重新取项目。
  每个 `projects[]` 项带唯一 `projectKey`，当前请求项目带 `current:true`；顶层 `defaultProjectKey` 对应它。
  首屏按 `current:true`（其次 `defaultProjectKey`，再其次唯一匹配的 `defaultProject`）打开，`prefs.project` 不决定首屏；
  页面内切换按 `projectKey` 生效并只记录本次选择，不改下次打开默认。重名或不可读登记项各有唯一键，不串数据；
  名称有歧义时不得误选，回退当前项目。
- 直接请求无 cwd/会话查无 cwd、cwd 不命中登记根、命中但账本不可读时，返回既有 `ok:false` 原因
  （`未绑定会话` / `项目未登记` / `账本不存在`）或状态页，不返回任何项目的 bundle/账本内容。
- 写要求比读再收紧一层：只有目标项目自己账本的 `总控.sessionId === 本会话` 能写；员工、普通、商讨、
  旧员工窗与只读浏览者都可读不可写；`requirement-save/restore/set` 三个写 op 都拒绝非总控直调且零改动，
  `ledger` 诊断参数不参与写。全景前端只读时 `reqAddBtn` 禁用、卡片/详情走 `data-req-view`，启停/恢复
  不启用；详细页也禁用要求切换按钮并给只读说明。

## 6. 验证与资产

- 后端/账本/契约/路由测试：`node --test "成品\dsh-command-deck\lib\board\tests\*.test.mjs"`
  （含 `P176_全景只读.test.mjs` 更新断言与新增 `P183_要求写入.test.mjs`；全部临时目录，不写真实账本）。
- 真浏览器交互：`员工资料\P183_长期要求正式写入与持久化\成品\自检_页面交互.mjs`（本机临时 HTTP + 无头 Chrome，
  真实临时项目 + 复制候选 `记账.py`；P176 交互回归 + P183 完整写入流程）。
- 可复跑自检与证据：`员工资料\P183_长期要求正式写入与持久化\成品\自检_要求写入.py` → 退出 0、末行 `ALL PASS`；
  证据在该目录 `证据\01..07_*.txt` 与 `证据\页面截图\`。
- 待总控同步：真实 `账本\记账.py` 仍是旧版；验收通过后由总控把发布源候选同步到真账本目录，契约与真机嵌入验证在后续完成。
- P189 追加：`lib\board\tests\P189_全景交互修正.test.mjs` 与更新后的旧测试；真实无头 Chrome 自检
  `员工资料\P189_全景交互修正与跨项目只读\成品\自检_全景修正.py --入口清理|--返回顶栏|--跨项目|--边界自证`，
  证据在该目录 `成品\证据\01..06_*.txt` 与 `成品\页面截图\`。

## P186：流程减负 B · 目标记录、要求三态与生命周期（正式全景页）

- 正式目标记录唯一来源仍是 `<账本目录>\目标树.json` 中 `source:"confirmed"` 节点；P186 起由总控专用目标事件（候选 `记账.py goal-event` / 默认关闭的 `goal_event` 工具）记录创建、调整、放弃、完成。`goals[]` 稳定内部 `id`、`parentId`、`title`、`status`（active/achieved/abandoned/adjusted）、`createdAt` 不变；可选 `验收口径`、`quotes`、`history`、`调整自` 只读展示。层级编号 Gx.y 继续由结构与创建时间派生，不写进要求关联。
- bundle 的目标多一个只读 `projection`：直接环节数、已通过、在跑、有退回、待验收、是否出现可验收信号（`awaitingCompletionRecord`）。它只由账本环节投影，不把目标改成 achieved，也不自动停用要求；目标详情显示「进度投影（来自账本）」。
- `要求.json` 每条要求新增 `适用类型`（全局 / 目标 / 任务），`关联目标` 只存目标稳定内部 `id` 数组，`关联环节` 只存账本任务 P 号数组；三类互斥、去重保序、不扩写父子祖先。旧无新字段记录按全局读；带 `关联目标` 的 P183 旧记录仍按目标显示。`目标树.json` 不写 `requirementIds`。
- 自动停用（`停用来源:"关联对象结束"`）的要求在 bundle 中带 `autoStopped:true`、`stopSource/stopReason/stopObjects/stopEvent/stopTime/stopOperator` 与恢复字段 `restoreReason/restoreTime/restoreOperator/restoreQuote/restoreRef`。页面卡片显示停用来源/原因/触发事件，禁用普通启停按钮；只有 `canSaveRequirements:true` 的本项目总控会话可见「记录用户指示恢复」入口。
- 恢复入口是独立对话框，必填用户原话与消息出处（可选恢复原因），同源 `POST /api/p2-board?view=panorama&op=requirement-restore`，由宿主验总控身份后只调候选 `记账.py restore-requirement`；成功后同一次请求回读真实 bundle 重绘。它只改要求状态，不改目标完成记录。
- 全景页要求管理恢复三态：全局 / 指定目标（父子三态多选树）/ 指定任务（账本真实 P 号多选）。新增不默认选中任何范围；任务型不依赖目标树。范围筛选、分组、统计徽章增加「任务专属」，卡片与详情显示 P 号标签。正文修改仍受 300 字上限，但编辑时原样带回超过 300 字的旧正文（真实 R15 为 325 字）只改元数据/关联/补充说明不会被误拒，原文完整不截断（G182）。
- 证据与自检：`员工资料\P186_流程减负 B 目标记录与要求生命周期\成品\自检_流程减负B.py --页面注入`（注入纯函数 + 临时同源 HTTP 服务 + 无头 Chrome 全流程，截图在 `成品\证据\截图\`）。

## P187：嵌入 DSH 整页接入与全量回归

- **入口与槽位**（P317 更新）：`lib\board\client.js` 不再单独注册 `dsh-board-panorama` order 4；
  `BoardPanoramaEntry` 由 `BoardHud` 简略条尾部（「收起」左侧）直接渲染，随「看板」开合出现/卸载（收起后不在 DOM）。
  文案「指挥全景」，原生 `button`，带 `title` / `aria-label` / `aria-haspopup="dialog"` / `aria-expanded`；Tab 可聚焦，
  Enter/空格/点击可打开。既有两条注册（`dsh-board` order 2、`dsh-board-hud` order 3）、行为与顺序不变，宿主没有该槽位时两条一起跳过。
- **身份只认槽位 props**：整页入口只读 `props.sessionId`（`trim()` 后作为真实会话号），不从地址栏、账本
  `总控.sessionId`、`localStorage`/`sessionStorage`、模块记忆或演示快照取/猜身份；没有 `sessionId` 时按钮仍显示并标
  `data-bound="false"`，打开只读入口，iframe 地址只含 `view=panorama`、不带任何 `sessionId` 参数。
- **全视口承载面**：`BoardPanoramaEntry` 打开 `PanoramaOverlay`，沿用插件既有 `ReactDOM.createPortal` 方式挂到
  `document.body`（不注册宿主 root 作用域 `shell.overlay`：该槽拿不到会话级 props，会话身份只能来自会话标题行槽位；
  这一取舍保留了已验收最终前端与真实会话身份）。承载面 `position: fixed; inset: 0; width: 100vw; height: 100vh;
  z-index: 2147483500`，盖住宿主侧栏与顶栏；同源 iframe `width/height: 100%` 填满整页，`title="指挥全景"`，
  `src="/api/p2-board?view=panorama&sessionId=<encodeURIComponent(真实会话号)>"`（无会话时省略 `sessionId`）。
  承载面上只叠一个宿主提供的返回控件：原生 `button`「← 返回 DSH」，`aria-label="返回 DSH"`，可聚焦、可 Enter/空格触发。
  同一会话重复点入口只保留一个承载面；模块级关闭器集合保证同一时刻只有一个整页承载面。
- **关闭、焦点与生命周期**：打开后焦点进入返回控件；关闭方式为返回控件、Esc（父文档与 iframe 同源文档捕获监听；
  全景页内有打开的弹窗或项目菜单时 Esc 先交给页面自己关闭，不抢着收整页）；关闭/卸载后移除 portal、iframe、
  Esc 监听，焦点回到入口按钮。整页入口不新增定时器、不轮询。打开的承载面快照绑定触发它的会话号：切到另一个会话
  再打开一定销毁旧承载面并用新会话号新建 iframe；会话卸载（组件卸载）时旧承载面与监听一并销毁，不复用旧 iframe。
- **权限边界**：页面 `viewerSessionId()`、`canSaveRequirements` 与写入身份仍只由本页 URL 的真实 `sessionId` 与服务端
  判定；服务端 `authorizePanoramaSave` 仍要求 `state.sessionId === 账本.总控.sessionId`，未新增放行分支。本项目总控会话
  打开时可写；登记过的员工会话 `canSaveRequirements:false`，添加/编辑/启停/恢复入口只读；普通会话/无会话沿用既有
  安全拒绝页；直调 `POST op=requirement-save|requirement-restore` 带员工/普通/无会话/跨项目身份一律 403 且零写盘
  （临时 `要求.json` 逐字节不变，无备份/流水残留）。保存成功才用同一次请求回读的真实 bundle 重画。
- **跳会话链路**：嵌入态在员工环节详情点「打开员工会话」→ `script.js` 向 `window.parent` 发送同源
  `{type:'dsh-board:open-session', sessionId:<该环节真实负责窗口号>}` → 父窗既有 `onOpenMessage` → `jumpToSession`
  （`uiWorkspace.openSession`，退路 `sessions.open`）→ 成功回 `dsh-board:open-session-result` 并收起整页承载面、焦点
  回入口；失败回可读原因、不静默。独立打开全景页不发送消息，只 toast 明确说明，不伪造第二个身份。
- **与既有入口关系**：会话标题行「看板」按钮（order 2）仍只开合页首简略版；简略版（order 3）与 `BoardOverlay`
  浮层详细页（全量项目/筛选/回看/20 秒就地刷新等）不变；P317 起「指挥全景」在简略条内「收起」左侧，不替换它们。
  （P189 更新：简略条不再有「展开详细」按钮，旧 `BoardOverlay`/`requestPanelOpen` 仅保留内部实现与回归，
  不再由 HUD 打开；权限口径扩展见下节 P189。）
- **资产与回归**：仅改 `panorama/assets/script.js` 的嵌入兼容（打开员工会话消息、接收结果 toast、说明文案；
  `template.html` / `style.css` 未改，保留最终前端结构/样式/动效与全部交互）。业务数据不写 localStorage
  （仅界面偏好 `dsh-deck:prefs:v1`），无外链请求、无演示覆盖链路恢复。P187 改动前后哈希与变换清单见下节。
- **验证**：单元/路由测试 `lib\board\tests\P187_嵌入整页.test.mjs` + 全部 `lib\board\tests\*.test.mjs`；真实无头 Chrome
  夹具 `员工资料\P187_嵌入 DSH 与全量回归\成品\校验_嵌入整页.mjs`（真实载入 `client.js` 与 `index.js`，假 React 最小运行时
  只替换宿主渲染层，临时真实账本/登记表/候选 `记账.py`），由同目录 `成品\自检_嵌入与回归.py` 的
  `--入口 / --权限 / --全景回归 / --性能无障碍 / --边界自证` 驱动并落证据 `成品\证据\01..07_*.txt` 与截图。
- **已知限制（未解项）**：宿主进程当前仍运行旧会话端插件，新 `client.js` 需重启/重新装载宿主后才在真实 DSH 窗口生效；
  本轮不重启宿主，真机 DSH 会话标题行渲染与真实重开待总控在重启后按同一入口验证（命令与期望见回执未解项）。
  自动化证据来自无头 Chrome 加载真实候选代码 + 最小宿主渲染适配层，不等同于真机重启验收。

### P187 改动前后哈希（SHA256）

| 文件 | 改动前 | 改动后 |
| --- | --- | --- |
| `client.js` | `47E533F395BC30A9AE65775A28A001843067008E635F2C667CD8A83CA37BD778` | `DF2645ED175D1AF8453F4F5B256F3D75508A0538A5B0655F4664C86BD076F806` |
| `panorama/assets/script.js` | `76A443A3FB1FAB37E574837A69BA3DD0539DE651E2B1926C0349CA927860CF36` | `9D2B84E84E5800ED302AD635C6ECD99DD6AFDA531FD6DFB739A63E3C06F18E0B` |
| `panorama/assets/style.css` | `0D243E8FCDB03900989FAA4224AEF8F91CEFC9DB95E8288075EFB87E0AD849F7` | 未改 |
| `panorama/assets/template.html` | `DF4721216ACAEA2CFBE72C2227A758C447B171D831A16D16F0B35353C20F44E9` | 未改 |
| `tests/P187_嵌入整页.test.mjs` | 新增 | 见回执改动清单 |

变换清单：`client.js` 新增 P187 段落（`panoramaSrcOf` / `closePanoramaOverlays` / `PanoramaOverlay` /
`BoardPanoramaEntry`、三条注册中新增 order 4、`onOpenMessage` 成功后同时收起整页）；`script.js` 新增嵌入跳会话
消息发送/结果 toast/说明文案并让详情「打开员工会话」携带该环节真实负责窗口号；`docs/PANORAMA.md`、`docs/DETAIL.md`、
`package.json`（`files` 纳入 `tests`）与新增测试文件为文档/测试面改动。

## P189：全景交互修正与跨项目只读

P189 按用户 2026-12-21 21:55 真机反馈修四处；不重启宿主、不打包发布，重启装载与原生窗口按钮实机复验列为待办。

### P189.1 入口清理（HUD 与左侧导航）

- `lib\board\client.js` 的 `BoardHud` 删除 `data-dsh-board-hud-expand` 小按钮及 `requestPanelOpen(sid)` 调用，
  条尾只渲染 `data-dsh-board-hud-collapse`「收起」；「看板」按钮（`dsh-board`，order 2）、简略条两块内容、
  开合状态 `hudOpenBy`、轮询与跳会话全部保留。旧 `requestPanelOpen`/`BoardOverlay` 保留为内部接口与回归对象，
  不再有 HUD 入口；旧详细浮层入口已从 HUD 移除。
- `panorama/assets/template.html` 删除顶栏 logo 右侧 `#railToggle`（`aria-label="收起左侧导航"`）；
  `script.js` 的 `applyRail` 只更新侧栏底部 `#railBtn`（`aria-expanded`、`aria-label/title`、可见文案
  「收起导航/展开导航」），`bindEvents` 只绑定 `#railBtn`；`style.css` 删除只给它用的 `.icon-btn` 死规则。
  底部 `#railBtn` 仍能收起（`rail-collapsed`、侧栏 224→72px、`aria-expanded=false`）与展开（回 224px、
  `aria-expanded=true`），偏好照旧只存界面键 `dsh-deck:prefs:v1`。

### P189.2 返回控件与嵌入顶栏安全区

- `PanoramaOverlay` 的「← 返回 DSH」从右上角 `top:10px; right:12px` 改为 `top:10px; left:50%;
  transform:translateX(-50%)`（顶部居中）。原因：右上角与 DSH 桌面窗口最小化/最大化/关闭按钮同区，鼠标点不到。
  承载面仍 `position:fixed; inset:0; width:100vw; height:100vh; z-index:2147483500`，iframe 仍 100% 填满，
  返回按钮仍是原生 button、`aria-label="返回 DSH"`，打开焦点进入、点击与 Esc（父文档/iframe）关闭、焦点回入口、
  同一会话只一个承载面。无头 Chrome 实测返回按钮矩形：1440×900 为 `(672.77,10)→(767.23,40)`，中心 (720,25)；
  1920×1080 为 `(912.77,10)→(1007.23,40)`，中心 (960,25)。
- 安全区口径：宿主窗口按钮占位按视口右上角 **右侧 150px × 顶部 48px** 计（`x∈[W-150,W], y∈[0,48]`），
  返回按钮矩形与安全区不相交，也不与夹具里压在页面之上的模拟窗口按钮相交。
- `panorama/assets/script.js` 顶部在 `window.parent && window.parent !== window` 时给 `<html>` 加
  `class="is-embedded"` 与 `data-embedded="true"`；`style.css` 仅对 `html[data-embedded="true"] .topbar`
  设 `padding-right:184px`（安全区 150px + 34px 余量）。P189 当时账本快照/正式账本/头像三个右状态元素实测完整可见、
  右缘距视口右边 **184px**：1440 时头像 x=1226→1256（安全区左缘 1290）；1920 时 x=1706→1736（安全区左缘 1770）。
  html/body/.app/topbar 滚动宽度均等于视口宽，无横向溢出。独立打开（顶层窗口）无嵌入标记，默认内边距仍 22px，
  头像右缘距 22px，与修改前一致；嵌入标记只由 `window.parent !== window` 决定，不读地址栏或账本。

### P189.3 跨项目只读权限口径

- `lib\board\index.js` 的 `buildPanoramaSnapshot`：仅当 `currentWritable`（`sessionId === 当前项目 model.controllerSessionId`）
  时，对登记表其它项目直接 `buildModel(entryLedger,{idleEventFile})` 构造真实只读 bundle；`canSaveRequirements`
  仍为 `sessionId === 该项目 model.controllerSessionId`。非总控分支原样保留 `judgeState`/`switchGate`。
- 结果矩阵：

| 查看者 | 当前项目 | 自己项目 | 其它项目（自己不是其总控） | 自己也是其总控的项目 | 坏账本/缺项 |
| --- | --- | --- | --- | --- | --- |
| 当前项目总控 | 可读可写 | 可读可写 | 真实账本只读，`canSaveRequirements:false` | 可读可写 | 安全占位 |
| 登记员工窗 | 可读只读 | 仅自己项目可读只读 | 占位 `未开启指挥`、无数据 | 不适用（员工不是总控） | 占位 |
| 普通/查无此会话 | 顶层安全拒绝 | — | — | — | — |
| 无会话（无 cwd） | 顶层 `未绑定会话` | — | — | — | — |

- 前端：`loadProject(ref)` 用同一份内联 `BUNDLE.projects` 按 `projectKey` 切换 DATA，不新增请求/身份；只读项目写位 false 时
  `reqAddBtn` 禁用、启停按钮 disabled、恢复入口不渲染；只读/终态卡片与详情改输出 `data-req-view`
  （「查看 · 只读/已终态」）打开只读弹窗，`data-req-edit` 只为真正可写且非终态的本项目总控渲染。
- 实测（临时六项目副本：甲=C1、乙=C2、丁=C1、空=C3、坏账本=C3、缺项）：C1 指针点乙看到「乙专用环节」
  「乙要求原文」「乙待处理原文」且全部写入口不可用；键盘 ArrowDown 打开、方向键移到空项目、Enter 切换后 DATA
  为真实空状态（0 目标/0 环节/0 要求/0 待处理/0 决策）；指针切回甲与切到丁（同为 C1 总控）写入口恢复；
  坏账本项目显示「读不到本项目」。员工窗请求里乙/丁/空仍全是「未开启指挥」占位、无任何秘密正文。
  直调保存：C1→乙、C1→空均 403、`ledger` 参数写 400，乙/空目录逐文件哈希零变化；C1→丁、C2→乙合法 200
  真落盘且回读 bundle 写位逐项目正确。

### P189.4 测试与旧断言最小更新理由

- 新增 `lib\board\tests\P189_全景交互修正.test.mjs`（8 项）：HUD 无展开详细、railToggle 清理与 railBtn 保留/可用、
  返回控件位置与关闭/Esc、嵌入安全区标记与 184px、总控跨项目只读矩阵、非总控拒绝、写权限与零写盘、源码边界。
- `P176_全景只读.test.mjs`：① `railToggle` 从必需按钮改为断言模板/脚本/样式均无它并保留 `railBtn`；
  ② 旧断言「DUAL 看丙项目是未开启指挥占位」「丙总控看甲乙坏树是占位」正是 P189 要改掉的旧权限口径，改为
  真实只读数据 + `canSaveRequirements:false`；员工窗仍断言乙/丙/坏树占位、无秘密正文，权限门槛未删弱。
- `P183_要求写入.test.mjs`：保存丁/乙后的回读 bundle 中丙项目从 `readError:"未开启指挥"` 改为真实只读数据
  `canSaveRequirements:false`；坏账本仍占位。直调越权拒绝断言原样保留。
- `常驻信息板.test.mjs`：删去「有展开详细按钮」「点展开详细叫出详细页」的旧断言，改为断言无该节点/文案、
  小按钮只剩「收起」；旧 `requestPanelOpen` 改为直接调内部接口验证仍不换地址/卸载不炸。
- `看板总览与状态点.test.mjs`：仅更新用例标题/注释/返回串口径（HUD 无展开详细，旧接口直调对象保留），断言未弱化。

### P189.5 验证与真机待验

- 单元/路由：`node --test "…\lib\board\tests\*.test.mjs"` 全绿（含 P189 新增 8 项）。
- 真实无头 Chrome：`员工资料\P189_全景交互修正与跨项目只读\成品\自检_全景修正.py --入口清理|--返回顶栏|--跨项目|--边界自证`
  退出 0、末行 `ALL PASS`；截图在 `成品\页面截图\`，证据在 `成品\证据\01..06_*.txt`。
- **真机重启装载待验**：宿主当前仍运行旧客户端；需总控重启/重载后到真实 DSH 桌面窗口复验：① 简略条无
  「展开详细」、看板按钮开合正常；② 全景顶栏无 logo 右侧收起按钮、侧栏底部收起/展开正常；③ 返回按钮位于
  顶部居中、真实桌面窗口最小化/最大化/关闭按钮不再遮挡且鼠标可点、Esc 可退；④ 嵌入态顶栏右侧状态区不被
  原生窗口按钮压住；⑤ 总控会话打开全景，项目下拉指针/键盘切到另一个登记项目，看到真实只读账本
  数据、无可写入口，切回本项目可写。真机原生按钮像素位置若与本机安全区模型不同，按实测调整 `padding-right`
  或返回控件落点；本轮不重启宿主、不打包发布。

## P196：Windows 宿主拖拽带与全景顶栏修复

### P196.1 根因：原生拖拽带按几何命中，DOM 的 z-index 管不到

- DSH Windows 主窗口在宿主 `lib/main.js` 的 `createWindow(..., primary=true)` 用 `titleBarStyle:"hidden"` +
  `titleBarOverlay.height:40`；宿主 `lib/preload-app.cjs` 给根元素写 `data-windows-titlebar` 与
  `--dsh-windows-titlebar-height:40px`。欢迎窗才用 42px，不是本承载面所在主窗口。
- 宿主布局样式 `AppFrame.module.css` 的 `[data-windows-titlebar] .frame::before` 是顶部全宽、40px 高的
  `-webkit-app-region: drag` 带。宿主源码注释明确：Electron app-regions are geometry, not stacking；
  覆盖窗口的可点表面要自己在根上 `-webkit-app-region: no-drag`（宿主全屏展示层 `.presentationLayer` 亦如此）。
- `PanoramaOverlay` 是 portal 到 `document.body` 的 fixed inset:0 根，改动前根/iframe/返回按钮均无 app-region 声明。
  它的 z-index 只决定 DOM 堆叠，顶部项目切换触发器与返回按钮的鼠标命中仍落进宿主原生拖拽带。
- 旧检查为什么漏掉：P189-003 直接用假 React 调节点 `props.onClick()`；P189 无头 Chrome 夹具只有普通网页与模拟
  窗口按钮，没有 Electron 原生 titleBarOverlay/拖拽几何命中。二者能证明 DOM 回调与落点，不能证明真桌面鼠标能点。

### P196.2 修复与不变量

- `PanoramaOverlay` 根 inline style 增 `WebkitAppRegion:'no-drag'`。根仍 fixed inset:0、宽高填满视口，
  因此 no-drag 几何覆盖顶部 40px 全宽（包括 iframe 顶栏里的项目切换与父层顶部居中的「← 返回 DSH」按钮）。
  承载面关闭或卸载时根节点整体移除，不改宿主全局窗口拖动行为。
- 返回按钮仍原生 button、可见、可聚焦，鼠标点击 / Enter / 空格 / Esc（父文档或 iframe）可关，焦点回「指挥全景」入口；
  同一时刻只一个承载面。原底栏导航、项目下拉键盘操作、点空白/Esc 收菜单均保留。
- 真机生效须总控重启或重载宿主后，在真实 DSH 桌面窗口复验鼠标左键点顶部项目下拉与返回按钮；本环节只交代码、
  无头回归和可复跑检查，不声称真机已验。

### P196.3 删除顶栏「正式账本」徽章

- `template.html` 删除 `.demo-pill.readonly-pill` span；`script.js` 删除 `syncProjectChrome` 里补写徽章文案/title 的
  `.readonly-pill` 分支；`style.css` 删除只服务徽章的 `.demo-pill` 与 `.demo-pill.readonly-pill` 两条规则。
- 保留「账本快照」时间（`#snapTime`）与头像；顶栏原有 gap 与 `html[data-embedded="true"] .topbar{padding-right:184px}`
  不变，删的是中间一枚独立 flex 子项，右侧状态组继续贴住 184px 安全区且无空洞/错位。页面标题、tagline 与只读权限/
  写入错误信息里的“正式账本/真实账本”是别的语义，原样保留。
- 自动化：`tests/P196_全景顶栏修复.test.mjs` 验根 no-drag、项目下拉行为、返回/Esc/焦点/单一承载面、徽章零残留与快照/
  头像保留；无头 Chrome 在 1440×900 与 1920×1080 验证真实渲染顶栏无横向溢出、最右头像右缘距视口 184px。

## P199：全景验收凭据与受控只读文档

P199 只做「验收凭据」这一条链路：账本侧登记 `发单 / 回执 / 验收判定`，全景只带引用并在员工环节详情按需只读打开。目标地图、全部环节、长期要求、待处理、决策、回看与 P183/P189/P196 权限、布局、no-drag、无顶栏徽章边界均保持不变。本轮只改候选 `记账.py` 与看板代码、测试、文档；**没有写真实 `账本\`、没有改真实 `账本\记账.py`、没有做历史回填**，真实回填由总控验收并同步候选后执行。

### P199.1 账本字段与候选写入口 `set-evidence`

三个字段都以**本项目工程根**为基准，写在 `账本.json` 对应环节上：

| 账本字段 | 全景标签 | 允许的值（非空） | 空值 |
| --- | --- | --- | --- |
| `发单` | 发单 | 工程根内相对路径，指向已存在的常规文件 | `null` |
| `回执` | 员工回执 | 工程根内相对路径，指向已存在的常规文件 | `null` |
| `验收判定` | 验收判定 | 工程根内相对路径指向已存在的常规文件，**或**精确引用 `决策:D<数字>`（D 号必须在同目录 `决策.json` 的真实记录中存在） | `null` |

候选脚本在 `成品\发布\源\dsh-command-deck\安装\账本\记账.py`，新子命令 `set-evidence`，公共参数 `--by / --no-backup / --json` 与文件头、`--help`、子命令表均同步：

```text
python -B "<工程根>\账本\记账.py" set-evidence --by <本项目总控sessionId> --id P199 ^
  --发单 "总控\发单\P199-示例-第1轮.md" ^
  --回执 "员工资料\P199_示例\回执.md" ^
  --验收判定 "决策:D219"
```

- `--by` **必须显式给出且逐字等于本项目 `账本.json` 的 `总控.sessionId`**；不读环境变量兜底。员工窗、普通窗、其它项目总控、空/缺 `--by` 一律拒绝、零写盘。`--id` 去首尾空白后必须非空且已在账本中存在。
- `--发单 / --回执 / --验收判定` 均可省略，至少显式给一项；省略的字段原样保留（原本没有 `验收判定` 也不凭空补）。显式给空串或纯空白表示清空为 `null`。只给一项时其它两项一字不动。
- **路径词法口径（写侧 Python 与读侧 JS 同一套规则）**：接受 `/` 或 `\` 分隔并原样保留分隔符；拒绝绝对路径、前导 `/` 或 `\`、盘符、UNC、冒号/备用数据流、协议样式、`< > : " | ? *` 与控制字符、空段/双分隔符、`.`、`..`、以空格或点结尾的路径段、Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9 等），长度上限 1024 字符。因此 `..\x`、`a/../../x`、`C:\x`、`<UNC 共享路径>`、`a//b`、`a/./b`、`a\b:secret` 全部在写前拒绝。
- **真实路径口径**：词法通过后按工程根拼接并解析，要求最终真实路径（`realpath`）仍严格位于工程根内、且是已存在的常规文件。解析后越出根的符号链接/junction 拒绝；指向根内合法文件的链接按其真实目标校验。指向目录、缺失文件、无法解析的路径同样拒绝。登记时不读正文；之后文件若被删除/被篡改，读侧如实显示「文件不存在」或拒绝越界，不拿别的文件顶替。
- **验收判定**：`决策:D<数字>` 只做精确格式匹配，并用 `决策.json` 的 `id` 复核存在性，不靠结论/影响面关键词猜；`决策:d1`、带附加文本、其它前缀、不存在的 D 号、以及给 `发单`/`回执` 填决策引用都拒绝。`决策:D#` 不是相对文件名，不能当文件路径打开；文件形式仍受同一路径规则约束且须存在。
- **写入与失败口径**：全部字段校验与权限校验先完成，之后进入统一文件锁；沿用 `commit()` 的同目录临时文件 + fsync + `os.replace` 原子替换、写前/写后 `备份\账本-*.json` 留底（`--no-backup` 可跳过）、提交后自动索引。只写 `账本.json`，不改 `要求.json / 目标树.json / 挂账.json / 决策.json`。成功提交后从磁盘回读指定字段逐项核对，不一致则还原调用前账本原字节并报错。留底/临时文件/替换失败均退出非 0 且账本原字节不变。单文件原子替换不存在半写。
- **幂等与输出**：给出的字段归一后与现值全部相同则**不写盘、不留新备份**，stdout 打 `设凭据：<id> 同值重放，未写盘：<字段…>`。有变化时 `设凭据：<id> 已写入：<字段…>`（清空字段显示 `=清空`）。`--json` 沿用公共包装，返回 `{ok:true,command:"set-evidence",ids:[…],summary:"…"}`；错误非 0。
- **旧命令兼容**：`set-order`、`attach`、`add-stage`、`set-state` 等旧命令与旧字段行为不变；`set-order` 仍只回写 `发单` 与 `最近动作`，不会抹掉已有 `回执`/`验收判定`。受控登记统一走 `set-evidence`。

### P199.2 bundle 只带引用与状态

`buildProjectBundle()` 给每个 `tasks[id]` 增加 `evidence`，键固定为 `发单 / 回执 / 验收判定`，值形如：

```json
{
  "field": "回执",
  "fieldLabel": "员工回执",
  "registered": true,
  "status": "ready",
  "kind": "file",
  "ref": "员工资料/P1_回执.md",
  "name": "P1_回执.md",
  "decisionId": "",
  "openable": true,
  "text": "已登记 · P1_回执.md"
}
```

| `status` | 含义 | `registered` / `openable` | 详情文字 |
| --- | --- | --- | --- |
| `ready` | 合法相对路径且当前真实文件存在、在根内 | `true / true`（文件按钮） | `已登记 · <文件名>` |
| `decision` | `验收判定` 是 `决策:D#` 且该决策存在 | `true / true`（决策按钮） | `已登记 · D#` |
| `unregistered` | `发单`/`回执` 缺失、`null` 或纯空白 | `false / false` | `未登记` |
| `unwritten` | `验收判定` 缺失、`null` 或纯空白 | `false / false` | `未单独成文（未登记）` |
| `missing` | 字段有登记值，但文件当前不存在 | `true / false` | `已登记 · 文件不存在（<文件名>）` |
| `forbidden` | 词法合法，但真实路径经链接解析越出根 | `true / false` | `已登记 · 路径越界，拒绝打开` |
| `invalid` | 非字符串、首尾空白、非法路径/格式、目录等坏值 | `true / false` | `已登记 · 登记值不可用`（决策格式坏时写明格式不合法） |
| `decision-missing` | `决策:D#` 格式合法但 `决策.json` 已找不到 | `true / false` | `已登记 · 决策记录不存在（D#）` |

- `buildProjectBundle` 只做路径词法、`realpath/stat` 元数据检查与决策号索引比对，**不调用任何文件读取函数，不把凭据正文放进 bundle**；`name/ref/size` 都只是引用或元数据。`raw` 仍按旧契约原样保留账本字段，账本里原本就没有 `验收判定` 的旧环节不补字段，照常进入 `tasks` 与其它视图。
- 文件缺失、被删、坏值、越界只在对应凭据条目里降级，不影响同环节另外两项、其它环节、目标/要求/待处理/决策/回看和管理写入口。`openable:false` 时前端不生成按钮或链接。

### P199.3 受控只读文档接口

```text
GET /api/p2-board?view=panorama&op=evidence-document
    &sessionId=<查看会话>&project=<当前登记项目根或唯一登记名>
    &id=<环节编号>&field=发单|回执|验收判定
```

- **参数白名单**：只认 `op / view / sessionId / project / id / field`；带 `path / file / ref / value / ledger` 等任何额外参数直接 400，不把请求值当文件路径。`project` 只在登记表 `项目[].根` 精确匹配（或唯一 `名`），未登记/不唯一 404；`id` 必须在目标项目账本里真实存在；`field` 只接受三项中文名。即使知道真实文件路径也不能通过此接口任意读取。
- **每次重验登记**：服务端现读目标项目 `账本.json`，从该环节对应字段取登记值，再按与写侧相同的词法 + `realpath` 规则定位；绝对路径、`..`、分隔符变体、目录、缺失文件、越界链接一律拒绝且响应不含正文。`验收判定` 的 `决策:D#` 现读 `决策.json` 核对并返回该条精简决策内容，不读文件。
- **权限沿用看板现有口径**：`sessionId` 必须非空且是目标项目账本 `总控.sessionId` 或登记过的员工窗；此外 P189 既有「登记表任一项目总控可跨项目只读浏览其它登记项目」继续成立（因此同一总控会话可只读打开其它登记项目账本里已登记的凭据）；普通窗、员工窗跨读其它项目、无会话均 403。跨项目只读不是写权限：`set-evidence` 仍只认目标项目自己的总控。接口仅 GET 只读，不写文件/账本/缓存，不记流水；POST 该 `op` 仍 405。
- **响应**：文件 `200 {ok:true,readOnly:true,kind:"file",id,field,ref,name,format:"markdown"|"text",content,truncated,fileSize,bytesRead,maxBytes}`；`format` 仅按 `.md/.markdown` 识别 Markdown，其余按纯文本。决策 `200 {ok:true,readOnly:true,kind:"decision",id,field,ref,decisionId,decision:{id,text,impact,date,batch}}`，无 `content`。未登记/文件/决策不存在 404，越界/非法/无权 403，缺参/非法字段/额外参数 400；失败响应 `{ok:false,error}` 不携带文件正文。
- **读取上限**：每次最多读取 **256 KiB（262144）原始字节**（`config.evidenceMaxBytes` 只能调小，不可放大）；用 `fs.openSync` + `fstat` + 有界 `fs.readSync`，UTF-8 非致命解码，返回 `bytesRead / fileSize / maxBytes / truncated`。`fileSize > bytesRead` 时 `truncated:true`，文件其余部分未读、不返回；前端在正文上方橙色提示实际读取字节和上限。

### P199.4 员工环节详情的「验收凭据」三行

- 打开任一员工环节详情，在基本字段之后显示固定区 **验收凭据**，三行标签为 **发单 / 员工回执 / 验收判定**：
  - 有值且可打开的文本文件：显示「已登记」与文件名按钮（`data-evidence-open="<字段>"`）；点击由脚本发同源只读 GET，在右侧只读抽屉 `#evidenceDialog` 展示，不替换当前详情，不把全文预先塞进 DOM。
  - `验收判定` 为存在的 `决策:D#`：显示「已登记」与 `D#` 按钮（`data-evidence-decision="D#"`）；点击直接在全景既有右侧详情栏打开对应决策记录（`决策记录 · D#`、完整结论/影响面），不追加网络请求。决策号不存在时只显示不可点的「决策记录不存在」。
  - 缺项不生成 `<button>`/`<a>`：`发单`/`回执` 写「未登记」，`验收判定` 写「未单独成文（未登记）」；登记文件后来丢失写「已登记 · 文件不存在（文件名）」；坏值/越界写可读原因，均无可点死链，也不用发单、回执、其它决策或别的文件顶替。
- 抽屉是最小安全 Markdown 渲染：先 `esc()` 转义原文，再识别标题、无序/有序列表、引用、围栏代码块、粗体、行内代码；原始 HTML/脚本永远只当文字。纯文本用 `pre-wrap` 保留多行与缩进。抽屉标题/元信息只显示字段、文件名/引用与字节上限等；关闭按钮、底部关闭、点遮罩和原生 Esc 关闭。
- `script.js` 除原 P183 要求保存 POST 外只新增这一条同源只读 GET；没有外链、没有新 localStorage 业务键、没有演示覆盖链路。`template.html` 只新增 `#evidenceDialog` 骨架，`style.css` 只新增三行凭据与抽屉样式；`client.js` 未改（P196 `WebkitAppRegion:'no-drag'` 与删徽章保持）。

### P199.5 总控派单/验收配合与历史回填建议

- **日常配合（本单提供独立受控命令，不改旧命令参数、不改每轮注入模板）**：
  1. 派单登记：`attach --order <发单相对路径>` / `add-stage --发单 <相对路径>` 仍写 `发单`；要统一留痕时在文件已落盘后调用 `set-evidence --by <总控> --id P# --发单 "<相对路径>"`（与现有同值幂等，不产生第二次写盘也可核对）。
  2. 员工完成：总控核对实际回执文件存在且确为该环节回执后，调用 `set-evidence --by <总控> --id P# --回执 "<回执相对路径>"`。
  3. 验收/打回：形成独立验收判定文件或已有对应 `决策:D#` 后，调用 `set-evidence --by <总控> --id P# --回执 "<回执相对路径>" --验收判定 "<文件相对路径|决策:D#>"`；只需改一项时只给该项。退回后重验收用新值再次调用即可，旧值被精确替换，不保留历史版本（历史版本在账本备份里）。
  4. 建议在总控每轮验收清单追加一句：「验收后核对并登记回执与验收判定（`记账.py set-evidence --by … --id … --回执 … --验收判定 …`）；未成文不补写。」本单未改 `lib/switch`、规则模板或注入工作法（不在允许改动范围）。
- **真实状态**：截至本单开工，真实 `回执` 非空 0 个、真实账本没有 `验收判定` 字段；本单仅用系统临时工程/临时副本验证，**未对真实账本执行任何 set-evidence，也未进行真实回填**。
- **验收后历史回填步骤（由总控执行，先影子、后正式）**：
  1. 总控验收本单后，把候选 `记账.py` 同步到真实 `账本\记账.py`；先对真实 `账本\` 做整目录备份/留档。
  2. 先复制到影子工程，对每个环节**逐条核对实际文件**：只有 `发单` 路径确实是工程根内现存常规文件才登记（相对路径口径，Windows 分隔符可保留）；历史路径若指向目录/缺失/越界，先列异常清单，不用别的文件顶替、不批量猜。
  3. `回执`：当前全空。只从该环节真实交付的回执文件回填（通常在工作目录的 `回执.md`，以实际存在且内容确为该环节回执为准）；没有回执或从未单独成文的保持 `null`/缺失，全景如实显示，不为凑数补文件。
  4. `验收判定`：已有明确验收口径决策且编号真实存在时填 `决策:D#`；有独立验收判定文件且实际存在时填其相对路径；两者都没有则保持缺失（「未单独成文（未登记）」）。不从聊天正文关键词推断、不把待处理/要求/目标树/其它环节文件当验收判定。
  5. 回填命令逐环节执行（可用总控脚本循环已核对清单，每条形如 `python -B "<真实账本目录>\记账.py" set-evidence --by "<总控sessionId>" --id P# --回执 "<真实回执相对路径>" --验收判定 "决策:D#"`）；先在影子跑通，再核对 `回执`/`验收判定` 计数、抽样打开、备份存在、未涉及 `要求.json/目标树.json/挂账.json/决策.json`。同值重放安全，可中断续跑。
- **验证范围**：`tests/P199_受控登记.test.mjs`（5 项）+ `tests/P199_全景凭据.test.mjs`（5 项），全量测试基线由 174 增至 184；真机重启后的宿主加载、真实账本同步与历史回填均为总控验收后的待办，不在本单声称完成。

## P210：要求短规则与受众数据层（只加数据，前端另单）

- **要求条目新字段**：全景 bundle 的每个 `projects[].requirements[id]` 增加 `短规则`（去首尾空白后的字符串，缺失/非字符串回空串）、`受众`（只留 `总控` / `员工` / `商讨窗` 的字符串，去重保序；缺失/非数组回空数组）、`短规则字数`（按 Unicode 码点计，中文、标点、代理对都算 1；缺失回 0）。原有 `text/status/strength/...` 与 `raw` 一个不动：`raw` 仍是 `要求.json` 的原始记录，不因读侧规整被改写。
- **项目级读数**：每个可读项目带 `requirementShortTotal`（全部要求短规则总字数）、`requirementShortActiveTotal`（仅 `status=生效`）、`requirementShortActiveCount`、`requirementShortMissing`（缺短规则条数）、`requirementAudienceMissing`（缺受众条数）。默认摘要 `GET /api/p2-board?format=json` 的 `requirements[]` 与顶层同样带这些字段；`GET ?view=panorama&format=json` 的 bundle 在 `lib/board/index.js` 的宿主数据层补齐，`panorama/bundle.js` 与 `panorama/assets/*` 本单未改，页面渲染与表单控件由后续单接入。
- **写入透传**：`POST /api/p2-board?view=panorama&op=requirement-save` 的 JSON 体与 `application/x-www-form-urlencoded` 表单体都透传 `短规则` 与 `受众`（表单可重复 `受众`，或给 JSON 字符串数组）给候选 `记账.py save-requirement`；新增必填，编辑只改给出的字段，非法值由脚本拒绝并回 `{ok:false,error}`、要求文件字节不变。候选脚本的完整字段口径、帮助、列表与迁移缺口见 [DETAIL.md](DETAIL.md) 的 P210 一节；真实 `账本\记账.py`、真实 `要求.json` 与 `lib/switch/` 注入层本单未改。
- **验证**：`tests/P210_要求短规则与受众.test.mjs` 覆盖摘要与全景 bundle 新字段、缺字段/坏形状安全回空/0、总字数与缺口计数、HTTP JSON/表单透传与非法零写盘；`P176_全景只读` 的 `raw` 逐项保真继续通过，`P183/P187/P189` 旧用例按新必填字段补合法值后全过。

## P213：要求全景前端与迁移缺口

- **范围**：把 P210 已验的数据层接到正式全景的长期要求页；只改 `panorama/assets/{script.js,template.html,style.css}`、board 测试与本文件。`lib/board/index.js` 的项目摘要/HTTP 透传、候选 `记账.py`、`lib/switch/` 注入门控与真实账本均未改。
- **展示口径**：要求列表卡、右侧要求详情与目标详情「关联长期要求」块都先显示短规则，再保留 `要求` 原文全文。短规则有值时标「每轮注入用」并显示 `N/40 字`（按 Unicode 码点，中文、标点、emoji 代理对各算 1；P218/R32 起上限 40，取代 P217 的 20）；缺失时显示「未迁移 · 缺短规则」与 `0/40 字`，受众缺失显示「未迁移 · 缺受众」，超 40 字显示超出上限与超出字数，不伪装成空规则或有效规则。受众用独立标签显示，与旧的「适用范围 / 目标关联 / 任务关联」分开。卡片原文放在各卡的 `<details data-req-original>`，详情原文放在独立「要求原文 · 完整存档（不参与每轮注入）」区，始终取 bundle 的 `text`（来自 `要求.json` 的 `要求`），不用短规则替换、截断或回写；停用/已被取代仍保留各自状态样式、受众、短规则与原文。
- **受众筛选**：长期要求页新增 `#reqAudienceFilter` 四档：全部 / 总控 / 员工 / 商讨窗，按归一后的 `受众` 是否包含所选值过滤；停用/已被取代等非生效条目若匹配仍按原状态筛选显示，缺受众旧条不命中任何单档，多受众条在相应各档都出现且每档只出现一次。该条件与范围、档位、状态、关键词 AND 组合；关键词同时检索短规则、受众、原文、编号、说明、关联目标/任务。分面按钮计数以其他已选条件重算（自身维度保留可切换计数），`#reqCount`、类型分组计数及空态随当前结果变化；全部切回「全部」并清空关键词即恢复。
- **顶部读数栏已删除（P218/R32）**：要求页顶部不再有整条短规则/路径读数栏；`template.html` 的 `#reqMigration`、`style.css` 的 `.req-migration` / `.req-mig-*`、`script.js` 的 `reqMigrationGate` / `renderRequirementMigration` / `reqBundleMetric` 与相关调用全部移除。bundle 的 `requirementShortActiveCount` / `requirementShortActiveTotal` / `requirementShortMissing` / `requirementAudienceMissing` 仍留在数据层只读提供；注入门控仍按 P211/P218 口径：生效要求短规则去首尾空白后 1–40 码点、受众为非空合法枚举数组，任一生效条非法则整体回退旧总控路径。
- **新增与编辑表单**：`#reqShortRule` 位于完整原文 `#reqText` 之前，是必填文本；`#reqShortRuleCount` 实时显示去首尾空白后的 `N/40 字`（超限同时显示超出字数），不设会截断 emoji 的 HTML `maxlength`。`#reqAudiencePicker` 提供总控/员工/商讨窗三个复选项，至少选一个，提交时按固定枚举顺序去重保序。`submitRequirementForm` 在发 POST 前拦下空白短规则、超过 40 码点、缺受众，字段错误就地可读并把焦点移到对应输入；合法载荷保留 `要求`（完整原文）、强度、补充说明、适用类型、关联目标/关联环节，并新增 `短规则`（去首尾空白）与 `受众`。
  - 新增：`openRequirementDialog(null)` 清空旧选择；`reqText` 与短规则分开保存，成功只采用服务端同次回读的 bundle 重画并更新卡片。
  - 编辑旧条：按 bundle 预填已有值；缺短规则留空、缺受众不预选，并在弹窗顶部 `#reqFormHint`（`.rd-validate-hint`）提示「还有字段未填好…请补全后保存」，只承担字段校验提醒，不展示注入路径或迁移进度；不伪造默认受众或把原文填进短规则。编辑字段齐全条预填规整后的短规则与受众。保存始终发送两个字段及用户可改的原字段；原文未改时原样发送（含 >300 字旧文），改短规则/受众/说明不会覆盖原文。
  - 状态入口：卡片/详情的「停用/启用」仍只 POST `{id,状态}` 经 `requirement-save` 走原状态机，候选编辑对未给出的短规则/受众保留原值；自动停用的「记录用户指示恢复」仍走 `requirement-restore` 并保持总控授权、原话/出处必填；终态「已被取代」与只读/非总控仍不可写。短规则与受众只随同源 POST 进账本校验，不写 localStorage 等浏览器业务存储。
- **权限与错误**：未改 `authorizePanoramaSave` 等服务端判定。`canSaveRequirements!==true` 时「添加要求」禁用，卡片只给 `data-req-view` 查看入口，启停/恢复控件不生成或禁用；打开弹窗所有输入（含新增短规则、受众）禁用、保存按钮显示只读不可保存。服务端返回 `{ok:false,error}` 时保留输入和弹窗，就地显示原始可读原因，不 adopt bundle、不重画假成功、不弹成功提示。
- **测试入口**：`node --test "成品/dsh-command-deck/lib/board/tests/P213_要求全景前端与迁移缺口.test.mjs"`（11 项：展示/详情/关联、四档筛选与组合计数空态、读数栏已删与数据层口径/页面其余功能、前端四类拦截、40 码点边界合法新增、旧条补全编辑、服务端拒绝、编辑/停用启用/关联目标、自动停用恢复、只读与终态、模板静态边界）。FAIL 0；全量 `node --test "成品/dsh-command-deck/lib/board/tests/*.test.mjs"` 亦须 FAIL 0。测试在系统临时目录复制候选 `记账.py` 并建影子账本，真实 `账本\` 只读。
- **真机边界**：VM 沙箱验证真脚本、真模板锚点、真 HTTP 路由与候选记账落盘；内嵌 DSH 的整页实际尺寸、字体换行、弹窗滚动、键盘操作、重启宿主后的静态资产加载与真实数据迁移效果需总控随后在指挥全景「长期要求」页复验。

## P215：决策记录页优化（R28）

- **范围与口径**：只改指挥全景决策记录页的前端渲染、筛选与交互（`panorama/assets/{script.js,template.html,style.css}`）、相关 board 测试与本文件。决策数据仍取 bundle 的 `allDecisions` 只读投影；不改 `账本\决策.json` 的结论、影响面、日期、批次，不写回目标归类。目标显示一律用 bundle 的只读推导：主归类 `goal`、兼及 `relatedGoals` / `goalLinks`（G 编号与标题）；未归类保留「尚未归类目标」或「尚未建立目标树」的明确空态，不强行分配。当前真实条数从数据动态读取（本轮实测 250，不写死 242/250）。
- **双视图与排序**：决策页提供「按目标」与「按时间」切换（默认按目标，选择保存在当前页面会话状态，切换视图/搜索/清空后保持；项目切换时重置）。两视图共用关键词、日期起止与既有目标多选筛选。
  - 按目标：按正式目标展示顺序分组，组头显示 G 编号加完整标题（标题可换行、不省略）；未归类组置末并说明只读推导口径。组内按日期倒序，同日按 D 编号数值倒序。兼及目标在卡片上以 G 编号加标题显示，不在兼及目标组重复出现，每条记录只出现一次。
  - 按时间：日期组降序（最新在前）或升序（最早在前）可切换；方向只改日期组顺序，同一天内始终按 D 编号数值倒序（`D100` 在 `D99` 前，不按字符串）。日期组头吸顶并显示当日条数；无日期记录归入「日期未记录」组置于末尾。
  - 长记录页单页完整展示全部匹配记录；旧分页控件保留模板锚点但隐藏，不再按 20 条截断。结果计数显示「找到 N / 总数」，分组条头计数之和恒等于当前结果数。
- **搜索、高亮与上下文**：单个搜索框按空白（含全角空格、连续空白）拆词，全部关键词同时命中才算（AND），每个词大小写不敏感。检索范围：D 编号、日期、批次、结论、影响面、主/兼及目标的 G 编号与标题、引用中的 P/R/D 编号（D# 可直接搜）。
  - 渲染先按原文切区间、逐段 HTML 转义，再包 `<mark class="dec-hit">` 与引用按钮；关键词本身或原文里的 HTML/脚本只作为文字显示，不拼接执行用户输入。
  - 结论或影响面命中时高亮所有出现；字段较长或命中在中间时，卡片先显示带前后省略号、包含命中的上下文片段并保持高亮，同时提供「展开完整原文」`<details data-dec-full>` 查看完整原文（完整原文内命中仍高亮）；未搜索时结论与影响面完整显示。高亮与截取不改写 `DATA.decisions` 原文，详情栏始终展示完整结论与影响面。
- **日期起止筛选**：`#decStart` / `#decEnd`（原生日期输入，起止边界都包含）与关键词、视图、方向、目标筛选 AND 组合。起始晚于结束或日期非法时拒绝该日期条件并就地显示可读错误提示（`#decDateError`），页面继续渲染、不崩页；`#decReset` 清空关键词、日期、目标多选与错误并恢复全部记录，不改变当前视图/方向。两视图共用同一筛选状态。
- **可读性与引用**：卡片去掉旧「口径」标签与「口径记录」等旧文案，保留 D 编号、日期、批次、主目标、兼及目标、结论、影响面与「查看完整决策」。正文与影响面提升字号与弱文字对比度；影响面完整显示、可换行（`overflow-wrap:anywhere` / `word-break:break-word`），不再单行或省略号截断。目标标题完整换行显示。
  - 结论/影响面里的 P#、R#、D#、G# 若在只读数据中存在，渲染为原生 `<button type="button" data-dec-ref>` 可聚焦引用；卡片上的目标为 `<button data-dec-goal>`。点击在只读模型内路由：P# → 切到「全部环节」并打开该环节详情；R# → 清空要求筛选、切到「长期要求」并打开该要求详情，同时由 `locateRequirementCard` 在 `#reqList` 找到 `[data-req-card="<R#>"]`，清旧高亮后只给目标卡加 `.is-jump-target`，`focus({preventScroll:true})` 后 `scrollIntoView({block:'center',inline:'nearest'})`（P218/R32）；D# → 切到「决策记录」并打开目标决策详情；G# → 切到目标地图并选中该目标。引用或目标不存在时只提示、不改视图不假跳；引用点击阻止默认与冒泡，不误触整卡；卡片内按钮/摘要的键盘事件不触发整卡打开，整卡本身仍支持 Enter/Space 打开详情。详情栏内引用同样可点，R# 同样定位到卡片；再跳别的 R 只保留新目标高亮，普通筛选/搜索/重画不残留高亮。D 编号引用指向当前这条决策本身时保持普通文字，不生成无效跳转。
- **URL 状态（可选）**：视图/方向/关键词/日期起止变化时经 `history.replaceState` 同步到当前地址 query（`decView / decDir / decQ / decStart / decEnd`，保留原 `sessionId` 等参数）；刷新后可从 query 恢复并重画。不写 `localStorage` 业务数据，仍只有原界面偏好键；不新增网络请求，权限与后端写接口未改，账本只读。
- **测试入口**：`node --test "成品/dsh-command-deck/lib/board/tests/P215_决策记录页优化.test.mjs"`（12 项：双视图计数与空态、时间分组/方向/同日数值倒序/吸顶样式、目标 G+标题与兼及/未归类、多词 AND 跨字段搜索、安全高亮、长文上下文与全文、日期范围与非法/反向提示及重置、可读性静态口径、引用路由与键盘、URL 状态与静态边界、真实 `账本\决策.json` 只读全量核对、P215-012 R1 与停用/任务专属 R31 引用定位到要求卡）。全量 `node --test "成品/dsh-command-deck/lib/board/tests/*.test.mjs"` 须全部通过（P213 的 11 项与原有测试保持）。测试夹具在系统临时目录建影子账本；真实账本核对仅 GET 并前后比对整目录哈希。
- **真机边界**：VM 沙箱验证真脚本、真模板锚点、真 HTTP 路由与真实决策数据渲染；内嵌 DSH 的整页实际尺寸、滚动时日期组头吸顶的原生渲染、长文展开/滚动、浏览器原生日期控件与字体换行、键盘焦点样式及刷新后的 URL 恢复需总控在真机页面复验。本单未重启宿主、未改真实账本、未发布。

## P217：短规则 20 字上限（R31，历史记录：已被 P218/R32 的 40 字上限取代）

- **已被取代**：本节保留 P217 落地时的 20 字口径作历史记录；现行上限是 P218/R32 的 40 个 Unicode 码点，以下 20/21 口径不再现行。
- **展示、迁移与表单统一 20**：`panorama/assets/script.js` 的 `REQ_SHORT_LIMIT = 20`；要求卡、详情与目标详情的关联要求块显示 `N/20 字`，超限条显示「超出 N 字」，20 及以下标「每轮注入用」。迁移读数门控按 `raw` 逐条核验短规则去首尾空白后 1–20 码点；任一 21 整体回退旧总控路径；停用/已被取代缺字段不挡门控。表单实时计数 `n/20 字`、超限标「超出 n-20 字」；21 在发 POST 前拦下（零 POST、不改用户输入/不截断代理对、错误写实测与上限 20）；20 可保存并经候选 `记账.py` 落隔离夹具。`template.html` 初始 `0/20 字`、placeholder 与帮助改为 1–20/最多 20 字，不设 HTML `maxlength`。
- **不设总量上限**：前端渲染与分面计数不按短规则总字数或条数截断；大量 ≤20 字规则（总字数远超 1500）仍全部列出。P213 的受众筛选/读数/权限与 P215 决策记录页保留。
- **验证**：`P213_要求全景前端与迁移缺口` 已按 20/21 更新；`P217_短规则20字上限` 验跨层常量一致与大量规则全列。全部在系统临时目录影子工程运行；真机内嵌渲染由总控统一验收。

## P218：短规则 40 字上限、要求页去读数栏与 R 引用定位（R32）

- **展示与表单统一 40**：`panorama/assets/script.js` 的 `REQ_SHORT_LIMIT = 40`；要求卡、详情与目标详情关联要求块显示 `N/40 字`，超 40 标「超出 N 字」；缺字段提示与受众标签保留。表单实时计数 `n/40 字`，41 在发 POST 前拦下（零 POST、不改写/截断代理对、错误写实测与上限 40），40 可保存并经候选 `记账.py` 落隔离夹具。`template.html` 初始 `0/40 字`、placeholder 1–40、帮助最多 40 字，不设 HTML `maxlength`。Board 数据侧 `REQUIREMENT_SHORT_RULE_MAX = 40`，注入侧 `REQUIREMENT_SHORT_RULE_LIMIT = 40`，候选脚本 `REQ_SHORT_RULE_MAX = 40`，四层一致。
- **要求页顶部读数栏已删除**：`template.html` 的 `#reqMigration`、`style.css` 的 `.req-migration` / `.req-mig-*`、`script.js` 的 `reqMigrationGate` / `renderRequirementMigration` / `reqBundleMetric` 及其调用不再存在；弹窗只保留 `#reqFormHint` 字段校验提醒，不展示注入路径或迁移读数。统计条、筛选、要求卡片、原文、写入口与既有权限不变；数据层 `requirementShort*` 口径保持只读可用。
- **决策 R 引用定位**：`activateDecRef('R', id)` 保留清筛选、切长期要求页、打开右侧详情；`locateRequirementCard` 在 `#reqList` 查 `[data-req-card="<R#>"]`，清旧 `.is-jump-target` 后只高亮目标卡，`focus({preventScroll:true})` + `scrollIntoView({block:'center',inline:'nearest'})`。列表 D 卡片与详情区引用都适用；再跳只留新目标高亮，筛选/搜索/重画不残留；引用不存在保留既有 toast 与返回 false。
- **验证**：`P210`、`P211`、`P213`、`P215` 按 40/41 与定位行为更新；原 P217 专项改为 `P218_短规则40字上限.test.mjs`（四层常量、模板与文档口径、去读数栏、大量规则全列）；全部临时影子工程运行，真实要求只读渲染走 new 路径由总控验收。

## P227：全景只读放开、计划回看、开合持久化与全局只读入口

- **授权分层**：`lib/board/index.js` 保留旧 `switchGate/judgeState` 的含义给 POST 写身份与 `op=review`；
  新增导出 `judgeReadState` 给 GET。cwd 命中登记工程且 `readJson` 得到对象账本即 `{ok:true, readOnly:true,
  canSaveRequirements: <仅该工程总控>}`；无 cwd、cwd 不登记、坏账本仍拒绝且不返回项目数组。
  因此普通/商讨/旧员工窗的默认摘要、默认详细页、全景 HTML/JSON 都能只读取数；默认详细页要求切换按钮
  对非总控禁用并显示「要求为只读：只有本项目总控会话可以停用或启用」。`POST requirement-save/restore/set`
  均在调用脚本前调 `authorizePanoramaSave`，仅 `总控.sessionId === sessionId` 放行，`ledger` 参数仍拒绝。
- **凭据只读**：`handleEvidenceDocument` 改为 async，先 `await sessionCwd(ctx, sessionId)`；
  `canReadRegisteredEvidence` 放行任一登记项目总控、目标项目的登记员工/总控（兼容旧夹具与旧口径）、
  以及 cwd 命中任一登记项目的会话。无会话/查无会话且非总控/未命中仍 403 且无正文。字段白名单、多余参数
  400、登记根/名精确定位、`inspectEvidenceFile` 的词法与真实路径越界防线、256 KiB 截断与只读 GET 均未变；
  POST 该 op 仍 405。此接口不授予任何写权限。
- **计划数据**：`buildModel` 新增同目录 `计划.json` 只读解析：缺失、坏 JSON、非数组都按空；
  数组里只保留 `编号/动作` 非空、`状态 ∈ {待办,已排单,完成,放弃}` 的对象；`历史` 只保留 `时间` 非空且
  `动作 ∈ {建立,排单,完成,放弃}` 的条目，不补造时间/动作。`来源目标` 的稳定内部 id 只在确认目标树中
  映射为显示 G#，映射失败留空归未归类。`buildRecap` 新增第七参 `plans`，产出
  `recap.plans / recap.planGroups / recap.nextPlan`；每条历史生成 `kind:"plan"` 事件进入既有排序管道：
  `建立` 文本为 `计划 N# 建立：<动作>`，`排单` 为 `计划 N# 排单：<承接环节>`（历史优先、回退计划字段），
  `完成/放弃` 为 `计划 N# 完成/放弃`；文本 120 字截断，recent 8、feed 50，旧 stage/检查点事件不减。
  `nextPlan` 严格取数组顺序第一条 `状态=待办`，否则 null。bundle 顶层与 recap 同时携带这份投影。
- **全景回看 UI**：`template.html` 在最近动态下方新增只读 `#recapPlan` 面板，`现在` 卡新增
  `#recapNextPlan`（文案「下一步：N# 动作」/「下一步：无」）。`renderRecap` 渲染计划分组：组头 requirement
  组显示可点 R# 与要求短规则，goal 组显示可点 G# 与目标标题，未归类组单列；每条显示动作、状态
  （`已排单 P#`）、来源 R#/G#（实际存在才渲染 `[data-plan-ref]` 可点按钮，否则纯文字）、承接环节 P#
  （同上）、更新时间。点击经 `activateDecRef('R'|'G'|'P', id)` 复用要求卡/目标图/环节详情路由。
  计划区无表单、无编辑/停用/恢复控件、无写请求；只读用户仍可看要求短规则与原文入口但不产生写控件。
  最近动态中计划事件使用 `计划` 标签与独立色点；缺/坏计划或无待办时分别显示空态与「下一步：无」。
- **详细页与自上次查看**：`buildRecap().feed` 同时注入默认详细页的 `data-recap-feed`；旧 `recapScript`
  仍按 `dsh-board:recap-seen:<账本路径>` 基线与最近 24 小时窗口过滤，所以计划历史自然进入
  「自上次查看以来」，最多列 20 条并保留「另有 N 条」。详细页「最近动态」同样直接显示计划事件。
- **开合记忆**：客户端偏好键为全局 `dsh-board:hud-open` 与 `dsh-board:panel-open`（`'1'`/`'0'`），
  不带 sessionId。`hudOpenOf/setHudOpen/toggleHudOpen/subscribeHudOpen` 与
  `panelOpenOf/setPanelOpen/togglePanelOpen/subscribePanelOpen` 共享 localStorage，模块级订阅让
  `BoardEntry` 与 `BoardHud` 同步；首次缺省均收起、不自动弹开。点击「看板」只开合简要条，旧
  `requestPanelOpen` 打开已挂载详细面板时写 true。切会话/重挂载/重载/重启仍沿用全局选择，
  只更换当前 sid 的摘要、iframe `src` 与显示数据；关闭、Esc、收起都写 false。localStorage getter 或
  getItem/setItem 抛错时不抛，默认收起，必要时仅模块内存兜底。
- **折叠迁移**：`htmlShell` 给单项目页 body 写 `data-board-project-key="p<sha256前16位>"`（账本规范化路径
  + 项目名哈希）；总览 `collectProjects` 每个块各自带项目键。`foldScript` 新键
  `dsh-board:fold:<项目键>:<区块名>`；首次读某项目新键缺失时，读旧 `dsh-board:fold:<区块名>`，
  成功写新键后删旧键，之后只信新键；写展开/收起也写新键并清旧键。两项目同名区块互不影响，无记录
  默认展开，存储异常保持默认且不抛。仅改 `dsh-board:fold:*`；`dsh-board:filter`、
  `dsh-board:recap-seen:*`、环节展开和 `dsh-deck:prefs:v1` 均未改。
- **全局入口**：P238 按用户决定移除了 `lib/switch/client.js` 常驻设置页里原有的只读全景入口
（连同其 helper、链接分区与 data 标记已整体删除），设置页只保留原有多智能体工作台设置内容。
  P317 起只读全景通过会话标题行「看板」展开的简略条内「指挥全景」进入（见 [DETAIL.md](DETAIL.md) 的 P187/P317 节）；
  普通窗、商讨窗、员工只读态与总控的既有只读全景能力不变。
- **测试**：新增 `lib/board/tests/P227_全景只读计划与开合记忆.test.mjs` 覆盖①读侧多角色与无上下文
  不泄漏、②三写 op 拒绝/总控可写/零改动、③跨角色凭据与越界/链接/256 KiB/非普通/参数拒绝、
  ④计划分组字段/可点引用/下一步/四类历史/旧事件/自上次查看/坏空降级、⑤开合持久化与异常、
  ⑥折叠隔离与一次性迁移、⑦设置页不再提供全景入口的负向回归。旧 board 测试中与本单相反的原权限预期按新口径更新并
  在回执列明，其余断言与全量回归保持。

## P256：待处理新口径与同笔收销（全景显示）

- **新字段展示**：待处理卡片先显示 `标题`、`影响`、`下一步`；`G编号` 与 `类型` 作小标签，`细节` 用可折叠 `<details>` 展开；卡片搜索覆盖编号、标题、内容、类型、影响、下一步、细节、来源环节与目标。
- **归属与筛选**：P303 起只按显式 `关联目标` 与正式目标状态分类/归属：confirmed+active → 在途候选，confirmed+achieved/abandoned → 历史留存（保留原目标，不清偿、不自动复活），缺失/不存在/未确认/状态未知或冲突 → 关联待核（`goal:null`，不兜底归目标）；不借用环节/编号前缀/清偿批次补齐归属。四类计数、分类标签、可办标记与分类筛选见 P303 一节。
- **旧条目回退**：只有 `编号/内容/清偿批次/状态` 的旧未迁移条目继续用 `内容` 作为 `text` 展示，新字段为空串时不报错、不丢条目；全新条目 `text` 以 `标题` 作兼容回退，旧卡片结构（`debt-text`）与新卡片结构（`debt-title/debt-field/debt-detail`）按是否含新字段选择渲染。
- **既有视图不回退**：信息板待处理计数（`挂账.json` 中状态不是 `已清` 的条数）、总览摘要、读不到提示、目标分组与筛选、详情跳转全部沿用原口径，只读取 `挂账.json` 不写回。`lib/board/index.js` 的旧信息板待处理行对新条目显示 `标题`（缺省回退 `内容`）与 `类型` 提示，旧条目仍写 `（待 批次 清）`。

## P259：计划树只读数据契约 `planTree`（供 P260 前端消费）

- **字段固定**：每个项目的全景 bundle（`buildProjectBundle` 产出）新增 `planTree`：
  `{ ok, reason, snapshotAt, goals, stages, queue, counts }`。`ok` 表示该投影读取成功，`reason` 正常为 `''`（读不到时写原因），`snapshotAt` 是 ISO 快照时刻。各块独立降级，既有 bundle 字段（`goals/tasks/requirements/debts/decisions/recap/plans/planGroups/nextPlan` 等）语义与形状不变。
- **goals**：只取 `目标树.json` 的 `confirmed` 正式目标，按目标树先序（父在前、同级按创建时间稳定排序），最多三层都可取；每项 `{ id: 稳定内部 id, number: 显示编号（如 G1、G3.1）, parentId: 父稳定内部 id 或 '', parentNumber: 父显示编号或 '', title, origin: 用户 | 总控拆解, status, statusLabel, acceptance, createdAt: 设定时间原始字符串 }`。候选与非法节点不进列表。
- **stages**：纳入账本全部环节（含 `作废`、`conditional` 等，归 `phase:'other'` 不丢数据）；每项 `{ id, name, status: 账本原状态, phase, goalId: 所属目标稳定内部 id 或 '', openedAt: 开窗时间或 '', finishedAt: 完成/收工时刻或 '', shortWindow: 员工窗去 session- 前缀后前 8 位 }`。`phase` 口径：`pass`→`done`（`finishedAt`=最近动作）、`已发`/`进行中`→`doing`（`openedAt`=开窗时间）、`待验收`→`accepting`（`finishedAt`=最近动作）、其它→`other`；`goalId` 由 `目标树.json` 的 `goals[].stageIds` 派生，同一环节被旧数据挂到多个目标时取目标树先序第一个，无归属为 `''`。
- **queue**：来自进程内排队队列快照（`globalThis[Symbol.for('dsh.superagent.window-queue')]`，与 switch `op=queue` 同一份，`buildPanoramaSnapshot` 每次快照只读一次并传给全部项目 bundle），只收 `goalId` 属于本项目正式目标的票据：`{ ticketId, position: 全局顺位, title, waitedMs: 已等毫秒, goalId }`；队列未加载/读不到/坏快照按空数组。
- **counts**：`{ activeGoals: 正式目标 active 数, achievedGoals: 正式目标 achieved 数, doing: phase=doing 数, accepting: phase=accepting 数, queued: 本项目队列条数 }`。计划条目沿用 bundle 顶层 `plans / planGroups / nextPlan`（`计划.json` 缺失或坏按空），不在 `planTree` 重复造字段。
- **降级与消费**：目标树缺失/未确认/坏 JSON、账本读不到、队列缺失或坏快照都只影响对应块（`planTree.ok=false` + `reason` 或空数组/0），整页 bundle 与其它字段照常；`buildUnavailableProject` 也给出同形状的安全空 `planTree`（`ok:false`，`reason` 写读不到本项目原因）。前端一次拿到全量目标树与阶段/排队数据，切目标只在本地过滤，不再请求或重读账本文件。

## P260：计划树前端接入全景（只读）

- **入口与导航**：左侧导航在「回看与动态」同级新增一级栏目「计划树」（`data-nav="planTree"`，视图面板 `#view-planTree`、`data-view-panel="planTree"`）；`VIEW_NAMES` 注册 `planTree`，`setView('planTree')` 本地渲染。原回看页的 `.recap-plans`、`#recapPlan`、`#recapPlanCount`、`#recapNextPlan` 已移除；「回看与动态」只保留回看三块，最近动态继续显示 `kind=plan` 的计划历史事件与标签。
- **演示稿基准**：计划树内容区（view-head、五项概览 `overview`、时间线卡 `tlHead`/`bandRegion`/`planLegend`/`scrollHint`、计划条目卡 `planItems`、右侧目标树 `tree`/`treeExpand`/`treeCollapse`/`goalSide`、只读抽屉 `drawer`/`drawerMask`/`drawerClose`/`drawerBody`）与全部布局/交互脚本按计划树界面演示稿原样并入 `assets/template.html`、`assets/style.css`、`assets/script.js`。演示稿 CSS 全部以 `#view-planTree` 作用域隔离；地图原有 `#legend` 保留，计划树图例使用 `#planLegend`。演示稿的顶栏/侧栏/演示徽标/演示说明/内嵌演示数据不带入；运行期不读取演示文件或任何本机绝对路径；不改后端接口。
- **固定数值与样式**：方块 136×68、圆角 10、`NW=136`、`NGAP=6`、`ZPAD=16`、`ZEMPTY=152`、`STAGGER=74`、`INDENT=14`、`FW=164`；分行 `HEADH=24`、`ROWH=74`、`GBW=136`、段间 28、带上下内边距 10/12；固定栏 164px 不透明 + 右缘 1.5px 虚线与 `position:sticky;left:0`，目标块 sticky、层级右移 0/14/28 且下级名字前带 ↳；分支线从父行最后完成环节（无则目标块）右侧 20px 起，下级目标块在分支点右 16px；最底层四区纵向错开 0/74/148/222，空区 136×56「暂无」；五类样式为完成绿实线、进行蓝实线、待验收琥珀实线、排队灰虚线、设定目标紫虚线（完成/进行/待验收左侧 4px 色条）。文案锚点：`✓ 完成`、`● 进行`、`◐ 待验收`、`⋯ 排队`、`◆ 设定目标`、`跳转到计划树 → 看它的时间线`。
- **数据映射**：只读消费 `DATA.planTree`（`goals` 三层先序 + `createdAt`/`origin`/`acceptance`/`status`/`statusLabel`、`stages` 的 `phase`/`goalId`/`openedAt`/`finishedAt`/`shortWindow`、`queue` 的 `position`/`title`/`waitedMs`/`goalId`、`counts`）与 `DATA.plans`/`DATA.planGroups`；切项目随 `loadProject` 重绘，切目标只本地过滤，不发网络请求、不全量重读。五计数取 `planTree.counts`；四段按 `phase`：`done`→已完成、`doing`→正在进行、`accepting`→待验收、排队取 `queue`；`other`（作废/有条件通过等）不进四段也不报错。目标状态 `active/achieved/abandoned/adjusted` 均进入目标树与状态标签，不丢目标。
- **行与队列**：目标树/信息卡来自 `planTree.goals`，目标块显示短名（标题）与 `createdAt`，节点显示时刻/顺位、员工窗短编号（`shortWindow`）、用时/已跑/已等（`openedAt`/`finishedAt`/`waitedMs` 与 `snapshotAt` 计算）；环节行归属按 `stages.goalId`，排队票据按 `queue.goalId` 落到对应目标行或最底层目标排队区；`goalId===''` 的未归属环节在分行视图最后单独一行「未归属目标」（行样式同普通目标行，完成环节按完成时间先序，不丢数据）。计划条目卡用真实 `DATA.plans/DATA.planGroups` 列出，空态沿用演示稿/既有计划空态「暂无计划条目」（P12 起该卡改为未来事项待办池，仅显示 状态=待办，见本文件 P12 一节）。
- **交互与降级**：右侧目标树支持展开/折叠（只折叠不选中）、整行点选、面包屑切主栏、选中自动展开上级路径、树头展开/折叠、尾部显示下级数或本层环节与排队数；点环节/排队节点开只读抽屉（缺项该行不显示、无死链）；点设定目标块开抽屉并可用「跳转到计划树 → 看它的时间线」切到该目标并关闭抽屉；Esc/遮罩关闭抽屉；窗口 resize 重算时间线并保留横向滚动位置。`planTree` 缺失/`ok=false`/无目标/空队列/坏计划各块独立降级为空态，整页不崩。计划树视图整页只读，无写接口、无写控件；既有目标地图/全部环节/长期要求/待处理/决策/回看六视图与写要求入口不变。
- **测试**：新增 `lib/board/tests/P260_计划树页面.test.mjs` 覆盖导航与旧计划区移除/最近动态保留、演示稿数值与配色/文案/交互锚点、真实数据映射与未归属/other/降级、五计数与四段、分行/最底层布局关键数值与分支/固定栏层级、抽屉与跳转/Esc/遮罩、目标树展开折叠选中、只读无写与零网络、旧视图回归；`P227_全景只读计划与开合记忆.test.mjs` 同步改为在计划树视图验证计划条目卡、在回看最近动态验证计划历史事件。真实浏览器里的视觉/横向滚动/固定栏/抽屉跳转需重启宿主+刷新后由总控核并记待处理。

## P298：要求视图只读诊断、只改正文确认与回读失败提示

- **只读诊断区（与评估同源）**：`renderRequirements` 在要求视图列表顶部渲染 `<section class="req-diag" data-req-diag>`（只读 DOM，不改任何数据/不新增写口），分六栏：`data-req-diag-group="file"` 要求文件状态（正常/缺失（按可读空表）/读不到/已损坏 + 原始 fileStatus）；`"gaps"` 生效缺口（编号（关键授权）：中文原因（reason code），含 `scope-unconfirmed`）；`"critical"` 关键授权缺口编号；`"budget"` 预算读数（要求列表 chars/1500 字，超线标「超出 N 字，只报告不截断」，另列目标/600、计划/300、整段字数）；`"forecast"` 按受众（无上下文）预测注入条数/字数/超量；`"windows"` 按环节窗上下文预测（窗口短编号、环节、条数/字数/超量）。预测数据来自 bundle 的 `requirementForecast`，不把全局记录总数冒充某会话实际数；受众筛选选中某一受众时，`forecast` 栏只显示所选受众的预测（带「所选受众」前缀），`windows` 栏仍逐窗列出上下文预测。要求视图诊断区永不改写数据或发写请求。
- **文件错误与兼容**：`requirementFileStatus` 为 `broken`/`unreadable` 时 `#reqCount` 写「要求文件读不到」，列表位置渲染诊断区 + `<div data-req-file-error>`「要求文件读不到或已损坏（文件状态 …）。不展示任何要求正文；请总控核对修复 要求.json。」，不出任何要求卡；缺失/空数组仍是可读空表（照旧「这个项目还没有长期要求」）。所有既有筛选/分组/短规则/受众/原文/读写入口保持；员工/普通/商讨继续只读，越权 POST 仍 403 零写盘。
- **只改正文确认**：`submitRequirementForm` 编辑分支保存前比较正文与短规则（均 trim 后比较短规则）：正文变化且短规则逐字不变时弹 `window.confirm('本次未修改短规则，下一轮要求块中的文字不变')`；取消直接返回（零 POST、保留输入、表单不关），确认才 POST。改短规则或正文未变不弹；41 码点仍在前端拒绝零提交。`window.confirm` 不可用时按取消处理（保守不提交）。
- **写后回读失败**：`postRequirementSave` 把服务端 HTTP 500 且 `ok:false` 的回包原样交给表单。识别 `stage === 'written_readback_failed'` 时：表单错误显示 `可能已写入，先重载核对，勿重复新增（<id>）：<原因>`（含固定提示语 `可能已写入，先重载核对，勿重复新增`），toast 同提示，保留全部输入，禁用保存按钮并置 `reqDialogState.readbackFailed=true` 阻止后续提交（不盲目重复新增）；重新打开表单才恢复。停用/启用与恢复入口遇同阶段也显示同提示且不再盲目重复操作。服务端任一要求写口成功则同请求返回真实 `buildModel` bundle，仍按原流程 `adoptBundle` + `reloadAfterSave` 刷新。
- **测试**：见 `lib\board\tests\P281_全景要求诊断与编辑确认.test.mjs`（P298-B01..B06）：同源统计/诊断分栏/预测、文件损坏与越权、冻结 stat 写后缓存失效、确认三态与 41 码点、回读失败前后端两态；真实浏览器确认弹窗与页面视觉仍需总控真机核对（本单不重启、不操作 GUI）。

## P300：全景同源消费 state 与请求内共享读取

- **数据同源**：全景 bundle 由看板 `buildModel` 产出的模型构建；P300 起 `buildModel` 优先消费共享现状 state（`账本\现状生成.py --json` / `<账本目录>\现状.json`，经 `lib\common\project-state.js` 校验新鲜度）。bundle 的 `meta` 计数、`goals[].projection`（直接取 `stateFacts.goalProjections`，与 state 同值）、`tasks`/`requirements`/`debts`/`decisions` 均来自同一份 state；`debts` 只收 `状态 === '未清'`；`goalTree` 由 `contract.js` 的 `goalTreeFromState` 从 state 归一，不再由每个 bundle 各自重读 `目标树.json`。
- **共享读取**：同一请求内 `createRequestCache` 缓存原始字节、JSON 解析、state 快照、目标树归一与登记表；`buildPanoramaSnapshot` 为当前项目复用当前模型、为其它登记项目各只读构建一次（带同一 cache），`view=all` 的 `collectProjects` 共用同一个 cache。`project-state.js` 只读不落盘；缺失/损坏/版本/根/批次/输入变化一律判 stale 并拒用旧 state。
- **前端**：`assets\script.js` 仍只消费注入的 `DATA` bundle 做展示映射、筛选与输入即时提示；权威计数/投影/状态口径来自服务端 state 经 bundle 提供（本单不改前端业务口径计算）。权限与写口不变：GET 仍由 `judgeReadState` 逐请求核验，POST 写口仍逐请求 `authorizePanoramaSave` 并委托 `记账.py`，越权 403 零写入。
- **测试**：`lib\board\tests\P285_状态同源与共享读取.test.mjs`（状态/摘要/全景同源、输入与登记表同请求只读一次、未清分类一致、权限/只读边界、project-state 纯只读）；既有 P176/P183/P189/P213/P227/P259 等回归保持。

## P303：待处理四类投影与分类展示（G13 #07/#08 实施单 A）

- **清单与计数**：`debts[]` 只收 `状态 === '未清'`，逐条带 `分类`（在途候选/历史留存/关联待核）、`actionable`（可办）、`blockers`；`meta.openDebtCount` 保持未清条数，新增 `meta.debtCounts` 与顶层 `debtProjection { counts, reconciled, anomalies }`（与看板模型同一份 `projectDebts` 结果，不另算第二套）。原始记录仍在 `raw`，旧字段 `text/status/batch/task/goal/goalInternalId/title/type/impact/nextStep/detail/sourceStage` 保留。
- **历史留存与关联待核**：历史留存保留原 `关联目标` 对应的正式目标 `goal` 展示；关联待核（缺目标、目标不存在、未确认、状态未知或冲突）`goal:null` 并归入「关联待核」分组，不按来源/编号前缀/批次兜底归目标。
- **前端展示与筛选**：待处理视图顶部展示四类计数行 `未清N条｜在途候选c｜历史留存h｜关联待核u｜可办a` 与分类筛选按钮（全部/在途候选/历史留存/关联待核/可办），卡片带分类标签与 `可办` 标记；筛选只过滤已注入的 `DATA`，不联网、不写盘、无待处理写入口，旧只读边界与既有目标分组/分级/搜索保留。
- **测试**：`lib\board\tests\P277_待处理分类展示.test.mjs` 覆盖提示/看板/全景同源计数、页面四类计数与逐条标签、历史留存原目标、关联待核不兜底、前端分类筛选、挂账/目标树变化后提示重算与只读边界（未知 POST 仍 405、挂账字节不变）；`P176`/`P256` 等旧测试按新分类同步。

## P317：指挥全景入口移入看板简略条

- **入口位置**：`lib\board\client.js` 的 `apply()` 不再注册 `id: PANORAMA_ENTRY_ID` 的会话标题行 order 4；`BoardPanoramaEntry` 改由 `BoardHud` 尾部「收起」按钮左侧直接渲染，并传入槽位原始 `sessionId`（不向地址栏/账本借身份，不新增第二套身份）。只有看板展开时才出现，点「看板」或「收起」后随简略条不在 DOM。
- **保留行为**：整页承载面（portal 到 `document.body`、`WebkitAppRegion:'no-drag'`、`z-index: 2147483500`）、顶部居中返回按钮（点击/Esc/iframe 内 Esc 关闭、焦点进入并回到入口）、关闭器注册、同会话只一个承载面、切会话销毁旧承载面、嵌入态页面文案改为「在看板简略条内点『指挥全景』」，点环节框跳会话链路均保留。
- **测试**：`P187_嵌入整页.test.mjs`（改为断言两条注册、不注册 order 4、看板展开出现/收起不在 DOM、空槽位不借地址栏身份）、`P196_全景顶栏修复.test.mjs`、`P189_全景交互修正.test.mjs`、`lib\switch\tests\P238_设置页不再提供全景入口.test.mjs` 同步到新入口位置；文档见 [DETAIL.md](DETAIL.md) 的 P317 节。

## P318/P319/P320/P321：全景用量与费用（插件内嵌、快速扫描、总控分组、详情侧栏）

- **数据来源与许可**：`lib/board/panorama/usage.js` 只读宿主内置 `sessionQuery` 的会话目录与原始事件：`listSessions()` 取会话头，live 会话（`live:true`）仍走 `readSession(id)`/`listEvents(id)`；P321 起冷会话（`live:false`）优先扫描 `DSH_HOME/sessions` 下该会话最新代际日志（`session[.vN].jsonl[.zstd]`），文件缺失/不支持 zstd 或扫描失败时按上限回退 `readSession`/`listEvents`。`lib/board/index.js` 的 `loadUsageApi()` 按需动态导入 `usage-request.js`，普通启动与全景首屏不加载计价代码；`sessionCwd()` 先读活会话内存，再读 `sessionPersistence.stat()` 元数据，最后才单会话 `observeSession`（用完释放租约）。P320 起删除 `costMeter`、`getSessionListCosts` 取数路径；运行时文件、配置、服务、模块都不依赖 dsh-cost-meter，也不读 `storages/session_projcache`。价表与峰谷/历史规则内嵌在 `embedded-price-snapshot.js` + `embedded-pricing.js`，来源是 dsh-cost-meter 1.9.134 的 MIT 公开价表快照，`EMBEDDED_PRICE_VERSION` 为快照 SHA-256 哈希；声明见插件根 `THIRD_PARTY_NOTICES.md`。只写插件自有 `DSH_HOME/storages/dsh-command-deck/usage-session-cache.json`，不写账本/设置/其它插件目录，无外网请求。
- **归属规则**：
  - 账本 `总控.sessionId` 命中的会话及其 `parentSession` 子代理链单列到 `controller`，优先于员工窗口与 cwd；账本没登记总控或目录读不到时也保留空/占位 `controller` 组。
  - `账本 环节[].员工窗口` 命中的会话无条件归该环节所在项目；同一窗口登记到多个环节时只归第一个并写 `notes`。
  - 其余会话按 `header.cwd` 命中的最长登记工程根归项目/未挂环节；Windows 路径统一斜杠/小写，按路径边界匹配（`Alpha` 不匹配 `Alphabeta`）。`origin === 'subagent'` 沿 `parentSession` 链继承最近非子代理祖先的归属；找不到父会话的子代理按自身 cwd/窗口尝试归属。
  - 不属于登记工程且不在员工窗口/总控表中的会话不计入，并在 `notes` 写明数量。`controller` 与 `unassigned` 互斥，避免总控重复计入未挂环节。
- **原始事件解析**：只统计 `assistant/message` 中带数值 usage 字段的已结算调用（`inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens`）；`assistant/attempt` 的流内 usage 不计。同一 `turn/step` 出现多条结算记录时只保留最后一条，防止失败/重试/中断重复计数；无 `source.provider/model` 时回退最近 `request/header` 配置（兼容 `model/selection`）中的路由。`isSeeded:true` 会话按最后一个 `session/end-seed`（`data.inherited:true`）的 `seq` 跳过继承前缀；找不到切点时冷会话显式跳过并计入 `skippedSessions`，旧解析路径保持原口径。`totalTokens` 不直接当合计；`tokens = input + output + cacheRead + cacheWrite`，`reasoning` 单列且不重复加到合计。每会话 `lastAt` 为最后一条计入事件的 ISO 时间（无记录为 `null`）。
- **P321 冷会话快速扫描**：`usage-scan.js` 在 `DSH_HOME/sessions` 下只认 `session-...` 目录与 `session[.vN].jsonl[.zstd]` 文件，按最高版本且同版本 `.zstd` 优先建立 `sessionId → 文件` 索引（路径必须落在 sessions 根内，不解析编码 cwd 目录名）。`.jsonl` 分块读取，`.jsonl.zstd` 按帧边界增量解压逐帧释放；只对首行 `session`、`session/end-seed`、`assistant/message` 做完整 JSON 解析，`request/header`/`model/selection` 只在开头 64KB 小窗口提取 `provider/model`，其它行只做轻量类型判断。单文件解压上限 2GB、单行 64MB、帧 64MB、文件数 4096、单会话 15s、整次扫描 30s；stat 每批最多 16 个，不并发读大量文件。扫描在一次性 `node:worker_threads` worker（`usage-scan-worker.js`）中执行，每次任务一个 worker，逐会话回传几百字节汇总行，完成后立即 terminate；同一进程同一时刻只允许一个扫描任务（串行锁 + 项目 in-flight 去重）。worker 不可用时显示未计入的历史会话及重试入口，扫描不在宿主线程执行；worker 报错/退出/超时/坏 zstd/坏首行/超限/缺文件只跳过或按上限回退，返回 `state:'ok'` 与 `skippedSessions`/可读 `notes`，不向宿主抛出。
- **插件自有扫描缓存**：`DSH_HOME/storages/dsh-command-deck/usage-session-cache.json` 为版本化 JSON（`version` + `priceVersion` + `entries[sessionId]={size,mtimeMs,row}`），schema 或价表哈希不匹配、JSON 损坏、过大都按无缓存处理并重建。冷会话读前先 `stat`，`size` 与 `mtimeMs` 都一致直接复用缓存行（不读文件），live 会话不写缓存；文件删除清理对应条目；条目上限 4096、单文件上限 8MB。写入只在扫描完成后，同目录临时文件 + rename 原子替换，失败只告警/忽略，不影响 `op=usage` 的成功与数据；缓存可随时删除，下次自动重建。
- **内嵌计价**：按事件时刻、provider/model 与价表匹配；直连 DeepSeek 使用主价表（CNY），`opencode-go` 等 UTC 峰谷渠道按工作日 UTC 峰窗与谷价，`opencodego` 等未登记网关按模型名回退到对应目录（与 dsh-cost-meter 的 `providerPriceEntryFor` 路由结果一致）。支持历史 `rateHistory`、峰谷窗口/节假日、长上下文档位；USD 渠道按内嵌汇率 6.6791 折 CNY（无套餐/plan 数据，`cost` 与 `apiCost` 同源）。未知 provider/model 只统计 token/calls，费用 0，不让项目 unavailable。当前活跃 20 组 provider/model 已逐项核验：有价模型正确计价，`deepseek-search-api`/`deepseek-fetch-api`/`deepseek-web-search` 等无公开 token 价模型按 0 保留用量。
- **字段契约（`op=usage` 返回 `usage`）**：
  ```json
  {
    "state": "ok | unavailable",
    "reason": "unavailable 时必填",
    "currency": "CNY",
    "generatedAt": "ISO 时间",
    "totals": { "tokens": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "calls": 0, "cost": 0, "apiCost": 0, "sessionCount": 0, "cacheHitRate": null },
    "stages": [
      { "id": "P1", "tokens": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "calls": 0, "cost": 0, "apiCost": 0, "sessionCount": 0, "found": false, "sessions": [] }
    ],
    "controller": { "id": "session-…", "tokens": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "calls": 0, "cost": 0, "apiCost": 0, "sessionCount": 0, "found": false, "sessions": [] },
    "unassigned": { "tokens": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "calls": 0, "cost": 0, "apiCost": 0, "sessionCount": 0, "found": false, "sessions": [] },
    "skippedSessions": 0,
    "notes": []
  }
  ```
  - 每个 session 明细含 `{id,tokens,input,output,cacheRead,cacheWrite,reasoning,calls,cost,apiCost,found,lastAt,provider,model}`，按费用降序再按 id 稳定排序。
  - `stages` 覆盖账本全部环节；`controller.id` 来自当前项目账本 `总控.sessionId`；`totals = stages + controller + unassigned`，`tokens/cost/apiCost/calls/sessionCount` 全部闭合且分组互斥。`found` 表示至少有一条已结算用量记录，无记录不伪造有值。
  - `cacheHitRate = cacheRead / (input + cacheRead + cacheWrite)`，分母为 0 时 `null`。
- **缓存、并发、超时与部分失败**：项目级 45s 内存 TTL 缓存 + in-flight Promise 去重（key 含项目名/根/总控/环节窗口），只缓存 `state:'ok' && skippedSessions===0`，失败或部分完成可立即重试；另有逐会话解析结果内存缓存（`sessionCache`）：冷会话回退旧路径时按 `sessionPersistence.stat().revision` 复用、live 会话用短 TTL，强制项目重算时仍可复用。逐会话 `readSession` 并发上限 2（`USAGE_SESSION_CONCURRENCY=2`，可配 1–8），`activeReads` 槽位只在真实读取结束归还（HTTP 超时不会释放仍在跑的槽位）；目录调用上限 60s、单会话 15s、总预算 120s 并按剩余预算收紧。单会话读取/解析/扫描失败只跳过并累计 `skippedSessions` + 说明，不影响其它会话和项目；目录 `sessionQuery` 缺失、`listSessions` 抛错或坏形状才整体 `state:'unavailable'`。旧路径回退冷会话数量上限 16，避免全部会话退回重放。
- **路由与只读边界**：`GET /api/p2-board?view=panorama&op=usage&format=json&project=<登记根或名>&sessionId=…`，返回 `{ ok:true, readOnly:true, project:{name,root}, usage }`。参数白名单 `view/op/format/sessionId/project/cwd`；未知参数 400、非登记项目 404、无会话身份且 cwd 不在登记工程 403、`POST op=usage` 405。只调用 `sessionQuery.listSessions/readSession` 只读方法，不复制身份/凭据逻辑。全景页面与 `requirement-save` 写后回读都不内联或等待 usage（P319 契约保留）。
- **全景前端**：`assets/template.html` 的 `#view-usage` 不再有 `#usageFootnote` 或任何底部说明文字；`assets/script.js` 渲染时删除数据来源/口径/生成时间/说明脚注，`assets/style.css` 清理 `.usage-footnote*`。用量视图显示统计卡（费用估算、API 按量费用、Token 合计、调用次数、会话数、缓存命中率）、Token 构成、**总控会话**独立卡片（含 ID、Token/费用/API 费用/调用次数/会话数，点击打开详情）、环节表（可搜索、按费用/Token/调用次数排序、占比条、无记录）、未挂环节卡片（不含总控，可点击查看明细）。`usage.skippedSessions > 0` 时在 `#usageUnavailable` 显示临时状态条（说明 N 个会话未读完并提供 `data-usage-retry` 重试按钮，复用 `loadUsage({force:true})`）；无跳过时该区域隐藏且为空，不显示任何说明文字，常驻脚注仍未恢复。环节行支持鼠标与 Enter/Space 打开现有 `#inspector`，复用 task 详情并追加用量汇总、逐会话明细与「打开员工会话」按钮；总控详情用 `usage-controller`，未挂用 `usage-unassigned`。每条会话明细有「打开对话」按钮，统一调用 `openSessionFromPanorama(sessionId)` → `window.parent.postMessage({type:'dsh-board:open-session',sessionId},location.origin)`；嵌入态由现有 `board/client.js` 收消息切会话并收起整页，独立打开只 toast 明确说明。加载态、失败原因+重试、切项目刷新、搜索排序均保留；不新增网络/写请求、不新增 localStorage 写入。所有输出经 `esc()` 转义。
- **测试**：`tests/P321_用量快速加载与安全扫描.test.mjs` 覆盖冷会话 zstd/明文多帧多代、与旧解析口径一致、seeded 继承切点、冷会话不调 readSession、live 仍调 readSession、无文件/无 zstd 回退与回退上限、坏 zstd/坏首行/超限只跳过、worker 失败/超时预算/单任务串行/无残留句柄、插件自有缓存命中/失效/损坏/版本与价表不匹配/不可写/删除清理/上限、`op=usage` 形状鉴权白名单、部分跳过状态条与重试/无跳过无说明/无脚注、前端总控/明细/侧栏/跳转与只读边界；`P320_用量费用内嵌与环节详情.test.mjs` 覆盖无成本插件取数、原始事件解析/去重、总控与闭合、20 组活跃价表与峰谷/历史价、单会话失败、缓存、前端脚注删除/总控/侧栏明细/嵌入与独立跳转/搜索排序切项目/失败重试/只读边界；`P318`/`P319` 已按契约更新。真实宿主重启后的显示由总控另行复验。

## P12：计划树未来事项待办池

- **渲染层只显示待办**：`lib/board/panorama/assets/script.js` 的 `planEntriesHtml` 与 `renderPlanEntries` 只过滤并渲染 `状态=待办` 的计划条目（分组内同样只留待办，空组不显示）；`renderPlanEntries` 的 `#planItemCount` 只计待办条数。模板中的卡片标题与 `aria-label` 改为「未来事项待办池」，空态文案为「暂无待办事项；开工或取消后移出，历史保留在回看」。
- **数据全量保留供回看**：`lib/board/index.js` 的 `normalizePlanItems` / `groupPlanItems`、bundle 顶层的 `plans` / `planGroups`、`recap.plans` 与最近动态 `kind:"plan"` 历史事件（建立/排单/完成/放弃）保持全量输出，不在数据层丢弃已排单/完成/放弃；计划树的时间线、队列与其它视图不受影响。
- **命令入口**：计划账本由 `记账.py plan-add` / `plan-remove` 直接维护，本页只读展示 `状态=待办` 的未来事项；`add-requirement --计划步骤` 仍停用，历史承接/完成/放弃保留。
- **测试**：`lib/board/tests/P12_计划待办池视图.test.mjs` 覆盖只显示待办、计数只算待办、标题与空态文案、`DATA.plans/planGroups/recap` 全量保留与最近动态历史事件；`P227`/`P260` 按新语义同步计划条目与空态期望。
