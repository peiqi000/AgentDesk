# Git G-2/G-3：验收点提交、路径限定回退与只读呈现

`lib/git/` 是多智能体工作台（AgentDesk）插件里的独立 Host 模块，包名 `@local/dsh-git`，根 `cordis.patch.yml` 以 `dsh-git` 插入装载。它只服务第一版「验收点提交」：**只有总控写 Git；一次验收留一个可追溯提交；退回只动这个环节的文件**。账本与验收状态仍只由 `记账.py` 写，本模块不改 `账本.json`、挂账、决策或要求。

## 职责与分工

| 组成 | 职责 |
| --- | --- |
| `index.js` | 注册总控专用工具 `git_status` / `git_begin` / `git_accept` / `git_rollback`；给脚本/测试导出同一逻辑入口 |
| `guard.js` | 读项目登记表、按 cwd 找项目、核对账本 `总控.sessionId`、读 Git 开关；拒绝路径零 Git 进程 |
| `engine.js` | 状态、环节基线、验收提交、回退、首次基线与预览；路径限定临时索引、trailers、冲突先检 |
| `runner.js` | `spawnSync(git, args, {shell:false})` 参数数组执行器；启动前按子命令白名单与危险参数黑名单拦截 |
| `record.js` | `账本/Git记录.json` 的读取校验与同目录唯一临时文件 + fsync + rename 原子写 |
| `summary.js` | G-3 唯一只读摘要适配层：安全读设置与记录，只读探测 HEAD/脏净；供候选交接包与看板复用 |
| `paths.js` | 受管/禁区路径判定、`files` 归一、待删除落点、SHA-256 与时区 ISO 时间 |
| `../switch/git-settings.js` | G-1 的设置归整、路径/仓库资格校验与只读探测；本模块只消费同一份配置 |

员工、商讨、普通窗不是账本登记的总控：工具表由 `cordis.patch.yml` 的 `deny-host-tools` 摘掉四个名字，工具 handler 再做一次身份与开关守卫。模块加载只读设置文件（不探测 Git）：有效 `gitEnabled===true` 时注册四工具，否则一个也不注册；Git 不存在或过旧只在实际调用/预览时给出中文原因。

## 设置与默认关闭

设置沿用 G-1 的 `gitEnabled` / `gitManagedPaths` / `gitMode` / `gitAutoPush`：默认 `false` / `[]` / `acceptance` / `false`。本模块要求 `gitEnabled===true`、模式为 `acceptance`，永远忽略自动推送；不满足时工具不注册，直接调用也被守卫拒绝且零 git 命令。关闭不会删除已有仓库、提交或 `Git记录.json`；重新启用继续使用同一仓库。

注册时补了 `lib/switch/package.json` 的 `files: "git-settings.js"`，打包不会漏掉 G-1 助手。

## 目标反查与工具可见性（P302 / G13 #13/#14）

- 目标真相源是账本同目录的 `目标树.json`（`<账本目录>\目标树.json`）。`goal.js` 纯读、不跑 Git、不写盘。
- 读树校验：文件缺失 → `goal_tree_missing`；坏 JSON、顶层非对象、`goals` 非数组、目标缺合法 `id`（`goal-` 开头的稳定 id）/ `source` / `status`、`stageIds` 非字符串数组、`id` 重复 → `goal_tree_invalid`。
- 反查只统计 `source==='confirmed'` 且 `stageIds` 含该环节的目标，**不按 `status` 过滤**（`achieved` 仍可追溯）；唯一命中用其稳定 `id`；命中 ≥2 个 → `goal_ambiguous`（带 candidates，不猜最具体）；0 命中时：账本内历史终态环节（`pass` / `作废` / `conditional`）→ `unassigned`，活跃或新环节（`未发` / `已发` / `进行中` / `待验收`）→ `goal_missing`。环节不在账本沿用 `stage_not_found`。
- 固定顺序：身份/开关（`guard.js`）→ 环节存在/状态 → 目标解析。任何失败零 Git、零提交、零写盘，账本不动。
- `git_begin` 模型参数不再有 `goalId`（`additionalProperties:false` 保持）；直接 `execute` 的旧调用传省略或 `unassigned` 一律走服务端反查，传其它字符串或非字符串 → `goal_not_supported`。
- 四处写点：`git_begin` 新基线写解析出的目标，复用已有基线时与 `existing.goalId` 比较，一致才幂等返回，不一致（含旧 `unassigned` / 缺字段）→ `goal_mismatch` 且不改记录/不改 HEAD；`git_accept` 新提交 trailer `Goal-Id: <解析目标>` 与记录都写解析目标，恢复以已有提交的 `Goal-Id` trailer 为事实并与当前解析目标核对，一致才补写记录，不一致或旧 `unassigned` 对上新目标 → `goal_mismatch`，不改写已有提交；`git_rollback` 不动目标字段；`git_status` 与旧记录（真实 id / `unassigned` / 缺字段 / 空 stages）原样可读不迁移。
- 工具可见性：`index.js` 启动按 `readGitSettings` 的有效开关决定是否注册四工具并保存 disposer；`lib/switch/index.js` 的 `op=settings` 只在 `writeSettings` 成功并回读后，通过 `lib/common/容量设置.js` 的同进程订阅注册表发布设置保存事件（含 `file`、`settings`、`capacity`）；Git 模块收到后重读设置并幂等注册/注销；`agent/created` 兜底重同步（覆盖直接改设置文件）。保存失败不发布、不变可见性；设置缺失/损坏时隐藏且 `apply` 不抛；卸载/清理释放 disposer 与监听。
- 生效时机与限制：注册/注销改变宿主 `ctx.tools.getAll(agent)` 的工具声明，宿主在下一模型 step 的 `ToolStep.capture` 读取；`in-history` 路由可能保留历史 developer 工具定义，属宿主限制，守卫拒绝不计作隐藏。开启态普通窗可见四工具但调用仍被 `guard.js` 拒绝；员工/商讨/只读探查预设仍靠静态 deny 看不到。

## G-3 只读摘要、交接包与看板

`summary.js` 是交接包与看板共同消费的唯一只读事实源，不另写第二套 Git 状态判断。`readGitSummary({projectRoot, settingsFile, recordFile, runGit?, gitRunner?, gitBin?})` 从 `index.js` 与 package 的 `./summary` 导出；`runSummaryCli()` 与直接运行该文件只输出一行 JSON。

- 可用时返回 `{ok:true, available:true, repoRoot, repoName, branch, head, headShort, headSource, recent, acceptedByStage, pendingBaseline, dirty}`；不可用时返回 `{ok:false, available:false, code, reason}`，调用方只需看 `ok/available`。
- 先过设置开关与记录校验，再确认仓库位于工程根内且存在 `.git`；关闭、缺设置、坏设置、无记录、坏记录、仓库缺失、仓库越出工程根时零 Git 进程。Git 不存在、版本过旧、runner 抛错或任何未预期异常都折成不可用，不向上抛、不输出 stderr。
- 只用三条只读命令：`git --version`、`git -C <repo> rev-parse --verify --quiet HEAD`、`git -C <repo> --no-optional-locks status --porcelain=v1 --untracked-files=normal`；传 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`。不 init/add/commit/restore，不 push/reset/clean/checkout/rebase/filter，不 fetch/remote，不改 config，不写对象、索引、记录或任何文件。
- `head` 优先取真实只读 HEAD；读不到时回退记录里的 `baseline.commit` 并标 `headSource:'record-baseline'`。`recent` 只收 `status=committed` 且提交号合法的环节，按 `acceptedAt` 倒序最多 3 条，含短哈希、环节号与时间；回退记录不算最近验收。`acceptedByStage` 给看板逐环节徽标。`pendingBaseline` 只收 `status=baseline` 且有 `baselineCommit`、无验收提交的环节。`dirty` 为 `true/false/null`，探测失败只标未知，不让整份摘要不可用。返回内容不含回执路径、回退说明或设置原文。

候选 `交接包生成.py` 仍只写输出文件，参数、退出码与旧五块不变。仅在摘要可用时，于五块之后追加 `## Git 状态（只读）`：仓库名称/根、分支、当前 HEAD 短哈希、最近 3 个验收提交（环节号 + 短哈希）、有基线未验收的环节、工作区脏净/未知。关闭、无记录、仓库缺失、坏记录、坏设置、Git 不可用、摘要输出损坏或追加段抛错时整段不出现，旧五块逐字一致，生成器仍退出 0。脚本从自身祖先的 `lib/git/summary.js`、工程根的 `成品/dsh-command-deck/lib/git/summary.js`、`<DSH_HOME>/plugins/dsh-command-deck/lib/git/summary.js` 依次找入口，也可用 `DSH_GIT_SUMMARY_JS` 指定；Node 取 `DSH_NODE` 或 PATH，超时或失败都静默。不在 Python 里重算 Git 状态。

流程看板只在有效摘要存在时，在默认详细页顶部显示一条 `data-git-summary` 只读摘要，并在环节明细行内对已验收环节显示 `data-git-badge` 短哈希徽标（纯 `span/div`，无按钮、表单、链接或新路由）。默认 `format=json` 仅在可用时多一个 `git` 键；无记录/关闭/损坏/Git 不可用时 HTML 与旧 JSON 形状不变、页面照常渲染。`view=panorama` 与 `view=all` 不消费该摘要，全景 bundle 不加字段、不改 P183 要求写入。`apply` 的 `gitSettingsFile/gitRunner` 仅供隔离测试注入，生产缺省用 `DSH_HOME` 与真实只读执行器。

## `账本/Git记录.json`（schema version 1）

这是 Git 模块专用的连接表，只由 `lib/git` 写；与 `账本.json`、`环节事件.jsonl` 无关。文件位于当前项目账本同目录；不存在时只有用户二次确认的初始化/首次基线才会创建，损坏或版本不支持时返回可恢复错误（原文件不动，请修复或移走后重试）。

```json
{
  "version": 1,
  "repoRoot": "绝对路径：唯一普通文件仓库根",
  "branch": "main",
  "managedPaths": ["成品/dsh-command-deck"],
  "baseline": {
    "commit": "首次基线提交 sha",
    "branch": "main",
    "at": "2026-12-21T18:00:00+08:00",
    "files": ["仓库相对且 / 分隔的全部受管跟踪文件"],
    "source": "new-init | existing-clean | existing-dirty | existing-empty | recovered-baseline"
  },
  "stages": {
    "P182": {
      "goalId": "服务端反查出的唯一正式目标 id（仅历史终态未关联或旧记录保留 unassigned）",
      "status": "baseline | committed | rolledBack",
      "baselineCommit": "git_begin 时的 HEAD",
      "allowedPaths": ["成品/dsh-command-deck"],
      "stageDir": "员工资料/P182_Git验收点提交与回退",
      "begunAt": "带时区 ISO",
      "receiptPath": "真实回执绝对路径或 null",
      "receiptSha256": "回执文件 SHA-256 或 null",
      "acceptedCommit": "验收提交 sha 或 null",
      "acceptedAt": "带时区 ISO 或 null",
      "files": ["仓库相对且 / 分隔的该环节文件清单"],
      "summary": "验收提交第一行中文摘要（提交后才有）",
      "rollback": {
        "at": "带时区 ISO",
        "reason": "回退说明",
        "restored": ["恢复的跟踪文件"],
        "moved": [{ "from": "仓库相对原路径", "to": "员工资料/环节/待删除/原文件名" }]
      }
    }
  }
}
```

`goalId` 由服务端按账本目标树反查（规则见上文「目标反查与工具可见性」）；`unassigned` 只保留给历史终态未关联或旧记录读取，旧记录不自动迁移。状态字段只表示 Git 侧事实：`baseline` 已记基线、`committed` 已验收提交、`rolledBack` 已回退。它不代替账本的 `已发 / 进行中 / 待验收 / pass / reject`。原子写失败时旧文件保持原样，不返回成功。

## 初始化与首次基线（设置面板二次确认）

- `POST /api/p9-switch` 的只读 `op='git-baseline-preview'` 给出将初始化的目录、将纳入文件数、受管脏清单与明确不纳管内容；不写仓库、不写记录。`op='git-baseline'` 必须同时满足：调用会话是账本当前总控、`confirm===true`、cwd 命中登记项目、Git 已启用。
- 设置面板「Git 管理」展开并读到 `no-repo` 时出现「创建仓库并记录基线…」；已有仓库但没有首次基线记录时出现「记录首次基线…」/「创建首次基线提交…」。点击只打开内层确认框；「取消」只关确认框，零写请求。再次点确认按钮后，普通窗依次走 `takeover → settings → git-baseline(confirm:true)`；该窗此时已是总控，后端再次逐字核对 `confirm`。
- 新仓库只在唯一受管目录执行 `git init -b main`（若 `-b` 被拒，退回 `git init` + `git symbolic-ref HEAD refs/heads/main`），临时索引只暂存该受管目录内容，提交说明含 `Baseline: true` 与 `Managed-Paths` trailer；完成后真实暂存区只对受管路径与新 HEAD 对齐，工作区干净。绝不在工程根或父目录自动建仓；受管外预存文件、账本/证据/备份不会进入提交。若初始化/基线提交失败（含 hook），不写记录；本次新建且尚无提交的 `.git` 会撤销，受管文件不动。
- 已有仓库：当前分支/HEAD 原样使用，不切分支、不建分支。受管路径干净且已有 HEAD 时只记当前 HEAD（不提交、不动暂存区）。受管路径有未提交/未跟踪改动时先列清单，用户必须明确勾选「把这些受管改动一起记作基线」才会以临时索引只提交受管路径；未勾选`includeDirty` 返回 `dirty_not_confirmed`，不提交、不写记录。受管外脏文件、已有无关暂存保持原样。已有空仓库无 HEAD 时创建首次基线提交。
- 插件提交身份只经 `-c user.name="DSH 总控" -c user.email="orchestrator@dsh.local" -c commit.gpgsign=false` 临时传入，不改全局/仓库配置、不建远端、不 push。

## 四个总控工具

所有工具成功返回 `{ok:true,...}`，拒绝返回 `{ok:false,code,message,...}`；四个工具都先校验登记项目 + 当前会话是本项目总控 + Git 开关，然后才可能跑 Git。`git_accept`/`git_rollback`/`git_begin` 不改账本状态。

### `git_status({})`

- 前置：总控、开关开、登记项目有效。只读，无参数。
- 返回仓库/分支/HEAD、开关、`initialized`、首次 `baseline`、环节 Git 事实摘要与实际工作区脏净；无仓库返回 `state:'no-repo'`，已有仓库但无首次基线记录返回 `state:'needs-baseline'`。不建仓库、不写记录、不刷新 index。记录损坏返回 `record_corrupt`。

### `git_begin({stageId})`

- 前置：总控、开关开、账本环节存在且状态为 `已发 / 进行中 / 待验收`（拒绝 `未发 / 作废 / pass / reject / conditional`），目标树按服务端规则解析成功；然后仓库已可用且已有首次基线（`Git记录` 已存在）。
- 目标：服务端按目标树反查唯一正式目标写入记录并随成功回包返回 `goalId`；模型不需要也不能传 `goalId`（旧直调省略或 `unassigned` 兼容走同一反查，其它值 `goal_not_supported`）。
- 动作：读取当前 `HEAD` 写入该环节 `baselineCommit`、`allowedPaths`（当前受管目录）与 `begunAt`。不创建/切换分支，不写工作区，不提交。
- 幂等：同环节已有 `baselineCommit` 时先与当前解析目标比较，一致才原样返回 `idempotent:true`，不改首个基线；不一致（含旧 `unassigned` / 缺字段）→ `goal_mismatch`，不改记录。回执到达发现没记基线的，可先补调一次，记当时 HEAD。

### `git_accept({stageId, receiptPath, files, summary?})`

- 前置：总控、开关开、仓库/记录匹配、环节存在且状态为 `已发 / 进行中 / 待验收`（`pass` 等终态拒绝）、该环节已 `git_begin` 且未回退。`receiptPath` 必须可读普通文件；`files` 为非空路径数组，接受绝对路径或相对工程根/仓库根的路径。
- 路径校验：每条必须真实落在受管目录和仓库根内（含父级真实路径防符号链接逃逸）；拒绝含 `账本 / 总控 / 员工资料 / 归档 / .git / 证据 / 备份 / 待删除 / Git记录.json` 的路径；拒绝空/越界/无改动。`files` 必须与 `git status` 看到的受管路径内真实改动（新增/修改/删除/未跟踪）完全一致：清单列了但无改动、工作区有改动但漏列都会给出具体路径并整次拒绝。受管目录之外的无关脏文件/暂存不计入也不触碰。
- 摘要：`summary` 可省略，缺省 `环节编号 + 账本环节名称`；去换行后必须是含汉字的中文摘要且 ≤50 字，否则 `bad_summary`。
- 目标：解析在仓库资格/记录校验与任何 Git 调用之前完成；失败零提交零写盘。新提交与记录都写解析出的目标，成功回包带 `goalId`。
- 提交：系统临时目录建独立索引，先 `read-tree` 当前 HEAD（并行时保留别的已验收提交），再 `add -A -- files`；核对临时索引实际改动与 `files` 集合一致。用仓库原有 hooks 执行 `git commit`，身份 `-c` 临时传入；失败若来自 hook 返回 `hook_failed`，HEAD 不变、不写成功记录。临时索引不在仓库内，始终清理。
- trailer（末尾四行）：`Goal-Id: <解析目标>`、`Stage-Id: <stageId>`、`Receipt-SHA256: <sha256>`、`Accepted-At: <带时区 ISO>`；第一行是中文摘要。只用当前分支正常追加新提交，不改写历史。
- 提交成功后只对 `files` 执行真实暂存区对齐（`git add -A -- files`），让受管提交内容与 index 一致；其它无关暂存保留。随后原子写 `Git记录`：`status=committed`、提交 sha、回执路径/哈希、清单、摘要、时间、`goalId=<解析目标>`。
- 幂等/恢复：同环节已记录验收提交且同回执时，先核对记录 `goalId` 与当前解析目标，一致才返回原 sha 与 `goalId`（不新增提交），不一致 → `goal_mismatch` 不改记录；同环节不同回执 → `receipt_mismatch` 拒绝。若提交已成功但记录写失败，返回 `record_write_failed` 并带真实 commit sha；重跑时在 `HEAD` 历史按 `Stage-Id` trailer 找到唯一同回执提交，核对改动文件集合，并以 trailer `Goal-Id` 为事实与当前解析目标核对，一致才补写记录（写 trailer 的值）并返回 `idempotent:true, recovered:true, goalId`，不重复提交；不一致或旧 `unassigned` 对上新目标 → `goal_mismatch`，不改写已有提交、不补写记录。历史有多个同 Stage-Id 提交则拒绝并要求人工核对。
- 成功回包含 `nextStep`：由总控另行运行 `记账.py set-state --id <stageId> --to pass`。Git 工具自己不记账。

### `git_rollback({stageId, files?, reason?})`

- 前置：总控、开关开、仓库/记录匹配、环节存在且有基线。已验收/已提交：只按 `Git记录` 的 `files`；如何传 `files` 必须与记录一致。未验收且没有已记清单：必须显式传 `files`（从回执/改动清单核对），否则 `no_file_list` 拒绝，不猜“全部改动”。原因是可选说明。
- 先全量预检，任一冲突整次拒绝 `rollback_conflict`，不改任何文件或记录：
  - 已提交阶段：逐文件检查当前分支上最近触及该文件的提交必须仍是本环节 `acceptedCommit`；验收后较新提交改过 → 冲突。工作区内容与该验收提交不一致（用户后来手改/删除）或出现未跟踪文件 → 冲突。
  - 未提交阶段：该文件在基线之后有较新提交改过 → 冲突；相对基线没有可回退改动 → 冲突。显式清单按用户/回执确认的范围执行。
  - 基线里没有的新建文件：安排到 `员工资料/<环节目录>/待删除/<原文件名>`；多个新文件同名、目标已存在、环节目录越出本工程 `员工资料` 或经符号链接/联接点逃出 → 冲突，不覆盖。环节目录取账本 `环节[].目录`，缺失才用 `员工资料/<stageId>_<名称>`。
- 无冲突才执行：基线已有的跟踪文件用 `git restore --source=<baselineCommit> --worktree -- <paths>` 按路径批量恢复到基线内容，不用 `checkout --force`、不碰 index；基线没有的新建文件用 `fs.renameSync` 移入待删除（跨卷才排他复制后去原件），绝不删除。最后原子写 `status=rolledBack`、`rollback:{at,reason,restored,moved}`。已回退重复调用返回 `idempotent:true`，不再移动/覆盖。
- 返回 `nextStep`：总控按账本状态调用 `记账.py reject` 或记待处理；本工具不改账本。并行 A/B：B 验收基于 A 的当前 HEAD 追加，只含 B 文件；回退 A 只恢复 A 清单，不动 B 的提交和工作区。

## 安全边界与错误

- 执行器白名单只允许 `--version / status / rev-parse / init / symbolic-ref / read-tree / write-tree / add / commit / log / show / ls-tree / ls-files / diff / diff-tree / restore / cat-file / hash-object / merge-base / rev-list`；启动前拒绝 `push / reset / clean / checkout / rebase / filter / remote / fetch / clone / config / stash / worktree` 等命令及 `--hard / --force / -f / --amend / --no-verify / --mirror / --rebase / --force-with-lease`。`restore` 禁止 `--staged`。第一版无网络命令、不建远端、永不自动推送。
- `qualifyGitSettings`（G-1）先检查 Git 版本 ≥2.28、路径逃逸/禁区、多仓/混合仓、子模块、Git LFS 指针、裸仓库、损坏仓库；本模块要求记录中的 `repoRoot` 与 `managedPaths` 仍与设置一致，否则 `record_mismatch`，不擅自重写。
- 常见错误码：`git_disabled`、`not_orchestrator`、`no_cwd`、`not_registered`、`ledger_missing/broken`、`settings_invalid`、`unsupported_mode`、`git_unavailable/git_too_old`、`repo_invalid`、`repo_not_initialized/not_initialized`、`record_corrupt/record_unsupported`、`confirm_required`、`dirty_not_confirmed`、`not_begun`、`stage_not_found/stage_state_not_allowed`、`goal_tree_missing/goal_tree_invalid/goal_ambiguous/goal_missing/goal_mismatch/goal_not_supported`、`receipt_unreadable`、`files_mismatch`、`path_outside_managed/forbidden_path`、`bad_summary`、`hook_failed`、`receipt_mismatch`、`path_overlap`、`no_file_list`、`rollback_conflict`、`record_write_failed`。错误信息都是中文人话，带具体路径/原因与“未写成功”等后果。

## 测试、自证与可复跑

`tests/*.test.mjs` 全部只在 `os.tmpdir()` 新建影子工程、临时账本副本、临时设置、临时 Git 仓库与回执；进程设 `GIT_CONFIG_GLOBAL=<临时空文件>`、`GIT_CONFIG_NOSYSTEM=1`，夹具提交只用 `-c` 临时身份，不写任何全局/真实仓库配置。夹具默认写 `目标树.json`，把活跃夹具环节挂到唯一 confirmed 目标。覆盖：工具身份/开关/deny/根 patch/发布清单；新仓库与已有仓库基线及取消/未确认/dirty 未勾选；验收提交路径限定、无关暂存/脏文件保留、hooks 成功/失败、新/改/删、trailers/哈希、幂等与记录写失败恢复；已验收/未验收回退、后续提交/用户改动/同名冲突整体拒绝；两环节并行隔离；Git 不存在/旧版本/多仓/子模块/LFS/坏仓库/坏记录；真实 `client.js` + `/api/p9-switch` 的确认框/取消/确认与接口拒绝；命令日志禁令与临时索引清理。`P286_目标反查与工具可见性.test.mjs` 覆盖目标解析矩阵（active/achieved/历史 unassigned/多目标/缺关联/缺树/坏树/结构非法）、schema 与旧调用兼容、基线/验收/恢复/复基线/回退/旧记录、目标失败零 git 零写盘、可见性动态切换/保存事件/失败不联动/`agent/created` 兜底/缺少或损坏设置/暂态注册失败恢复/清理/开启态守卫。G-3 `只读摘要.test.mjs` 覆盖关闭/缺失/坏设置/坏记录零调用、字段与最近 3 条排序截断、未验收基线、脏净/未知、HEAD 回退、只读命令日志与 CLI；看板 `P184_Git只读呈现.test.mjs` 覆盖静默降级、只读徽标/摘要、无写入口、`.git` 与账本哈希不变、全景兼容。

可复跑：在包根运行 `node --test "lib/git/tests/*.test.mjs"`（测试只在系统临时目录建影子工程与影子仓库，不碰真实账本与真实仓库）。

## 第一版不做

不做 G-4 隔离 worktree、按 Agent 身份/作用域屏蔽工具（方案 B）、改写已有提交或自动迁移旧记录（不 amend/rebase）、员工 Git 权限、自动 push/PR/远端备份/自动合并/员工分支；不改账本状态机或其它模块语义。
