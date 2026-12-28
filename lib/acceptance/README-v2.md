# `lib/acceptance` v2 验收运行内核

P220 新增的 `runner-v2.mjs` 与 `v2/` 是**纯内核**：严格校验 `version:2` 清单、在隔离副本跑真实子进程、采集机器证据、托管隔离变异/失败转通过、写独立证据目录并渲染六段自动回执。它不监听宿主事件、不写账本、不改候选或原始工程，也不替总控作最终裁决。

`runner.mjs`、原 `README.md` 和既有三份测试是 v1，保持原样；`version:1` 继续走 `runner.mjs`，传给 v2 会得到明确错误并提示使用旧入口。v2 不修改 v1 兼容逻辑。

> P230 影子试点（2026-12-22，历史）：彼时开发工程根 `cordis.patch.yml` 的 `dsh-dispatch.config.acceptance` 为 `mode: 'shadow'`、`notify: true`，`autoPending`/`autoVerdict` 为 `false`、`rulesRevision` 为空。**开发工程（2026-12-23 起）的根配置为 `mode:'enforce'`、`autoPending:true`、`notify:true`、`autoVerdict:false`、`rulesRevision:''`（非发布包默认；发布包为 `mode:'off'`、`notify:false`、`autoPending:false`）**，需用户重启宿主后生效；员工不再手写验收自检/留证脚本或六段回执，后台按发单封存清单自动运行检查、外部存证、生成六段自动回执并自动收拢到待验收，`autoVerdict` 保持关闭，最终裁决仍由总控按自动证据人工做出。产品缺省仍为 `off`，非法配置 fail-closed 到 `off`。配置、存储与通知细节见 `README-影子接入.md`、`README-自动验收.md`。

## 1. 快速接口

```js
import {
  sealV2, runV2, verifyV2Result, renderReceiptV2,
  validateV2Spec, parseV2Checks, computeRunId,
} from './lib/acceptance/runner-v2.mjs';

// ① 总控在员工开工前封存：只读 root，把基线树/清单存到工程外 store。
const spec = parseV2Checks(orderMarkdown);       // 或 validateV2Spec(rawSpec)
const sealed = sealV2({ root: projectRoot, spec, storeDir: externalStore });

// ② 员工完工后调用内核；candidateRoot 省略时使用 sealed.sourceRoot。
const run = await runV2(spec, {
  ...sealed,
  stageId: 'P220',
  windowId: 'session-...',
  turnSeq: 17,
  attempt: 1,                 // 同一 runId 的重跑递增 attempt；默认 1
  mode: 'shadow',
  signal: abortController.signal, // 可选
  // clock: () => new Date(...),   // 可选，测试/确定性时间注入
});

// ③ 独立复验与自动回执（产物在 run.attemptDir）。
const verified = verifyV2Result(run.attemptDir, { expectedManifestSha256: run.manifestSha256 });
const { markdown, receipt } = renderReceiptV2(verified.result, {
  manifestSha256: verified.manifestSha256,
  resultSha256: sha256(fs.readFileSync(run.resultPath)),
  runDir: run.attemptDir,
});
```

`sealV2({ root, spec, storeDir })` 返回冻结对象 `{ schema:"dsh-sealed-context/v2", version:2, spec, specSha256, baselineManifestSha256, baselineManifest, trusted, protected, baselineFileCount, baselineBytes, storeDir, sourceRoot }`。`storeDir` 必须在原始工程根之外，否则抛 `STORE_INSIDE_ROOT`。

`runV2(spec, sealedEnv)` 返回：

```js
{
  result,              // 规范结果对象，schema="dsh-check-result/v2"
  runId, attempt,
  attemptDir,          // <storeDir>/runs/<runId>/attempt-<attempt>/
  resultPath, manifestPath,
  manifestSha256,      // 可写入外部 journal/通知作锚点
}
```

`runId = "run-" + sha256("dsh-acceptance-v2\0" + stageId + "\0" + windowId + "\0" + turnSeq + "\0" + specSha256).slice(0,32)`，不含时间、路径、随机数或 attempt。`specSha256` 对规范化后的 spec 做键排序 canonical JSON 再 SHA256，默认值补齐与键顺序不影响结果。

## 2. `version:2` 严格 schema

顶层只认 `version / checks / bounds / integrity / manualChecks`，所有层都拒绝未知字段并报 JSON 字段路径（如 `$.checks[0].red.assertions[1].pattern`）。`version` 必须是数字 `2`；`checks` 为 1–256 条、`id` 匹配 `[A-Za-z0-9][A-Za-z0-9_-]{0,63}` 且全局唯一；人工项 id 不得与检查冲突。

### 2.1 `bounds`（可选）

| 字段 | 缺省 | 范围 | 说明 |
| --- | --- | --- | --- |
| `totalTimeoutMs` | `900000` | `1000–3600000` | 整次 run 墙钟预算；到期取消全部在跑进程树 |
| `maxConcurrency` | `1` | `1–4` | 检查级并发；结果顺序始终按 `checks` 声明 |
| `maxOutputBytes` | `4194304`（4 MiB） | `1–16777216`（上限 16 MiB） | 每个子进程 stdout、stderr 各自最多保留的字节数 |
| `maxReportBytes` | `2097152`（2 MiB） | `1–16777216`（上限 16 MiB） | `DSH_CHECK_REPORT` JSON 文件大小上限 |

### 2.2 `integrity`（可选）

| 字段 | 缺省 | 说明 |
| --- | --- | --- |
| `trustedPaths` | `[]` | 相对工程根的文件或 glob（仅 `*`、`?`、`**`）。封存时展开并记 SHA；每个模式必须至少命中一个文件。每个隔离副本运行前都用封存基线的字节覆盖这些路径，候选改/删测试无效 |
| `protect` | `[]` | 受保护路径模式，只保护规则、脚本与运行时代码（如 `AGENTS.md`、`账本/记账.py`、`lib/**/*.js`）。基线/候选存在、删除、新增或内容变化都会形成完整性发现；内容变化是确定性 `reject`。会命中账本数据文件的模式在校验阶段显式拒绝 |
| `deliverables` | `[]` | 自动回执改动清单统计范围；只统计这些模式命中的新增/修改/删除 |
| `exclude` | `[]` | 只决定观察范围：不参与基线/候选清单、交付 diff、运行期稳定比对与封存基线存储的路径（例如 `**/待删除/**`、`总控/**`）。不裁剪检查实际运行的候选副本 |

模式必须是工程内相对路径，拒绝盘符、绝对路径、`..`、NUL。封存基线清单覆盖所有非排除文件：`{schema:"dsh-file-manifest/v2",algorithm:"sha256",files:[{path,sha256,size}]}`，按路径排序，`baselineManifestSha256` 为 canonical JSON 的 SHA256。内部指向根内的普通文件符号链接按内容哈希；越界符号链接/目录联接、指向目录的链接、断链、特殊文件都直接拒绝（`SYMLINK_ESCAPE` / `SYMLINK_DIR_UNSUPPORTED` 等）。

**账本数据不放进 `protect`**：`账本/` 下的数据文件（`账本/账本.json`、`决策.json`、`挂账.json`、`要求.json`、`目标树.json`、`计划.json`、`插件适配.json`、`进度检查点.jsonl`、`环节事件.jsonl`、`目标事件.jsonl`、`简报.md`、`接班卡.md`、`交接包.md`、`索引/**`、`备份/**` 等，除 `*.py` 脚本与 `规则模板*` 外）会被总控合法记账与派单 `attach` 改写。`protect` 模式命中这些路径时，`validateV2Spec` 在校验阶段直接抛 `V2ValidationError`（错误信息说明是账本数据文件），不进入封存与运行；`账本/记账.py`、`账本/*.py`、`账本/规则模板*.md` 与普通代码/规则文件仍可放进 `protect`。

**`exclude` 只观察、不裁剪执行副本**：`exclude` 只作用于封存基线、候选清单、交付 diff、运行期候选稳定比对与封存基线存储（store 不因被排除内容膨胀）。每个检查实际运行的候选副本仍保留被 `exclude` 排除的仓库文件（如 `总控/发单/**`、`员工资料/AGENTS.md`、`成品/发布/源/**`、`账本/备份/**`），只跳过可再生目录 `**/待删除/**`、`**/临时文件/**`、`**/__pycache__/**`；副本里的目录联接/目录符号链接（含越界、断链）只跳过链接本身、不跟随、不复制目标。`against:"baseline"` 的红方副本来自封存基线树，因此只含观察范围内的基线文件。

### 2.3 `manualChecks`（可选，默认 `[]`）

每项 `{id,name,criterion}` 非空。非空时 `wouldVerdict` 必为 `needs_human`，回执原样列出，永远不自动建议 `pass`。

### 2.4 `checks[]`

公共字段：`id`、`name`（非空 ≤200）、`kind`（缺省 `command`；枚举 `command / regression / mutation / fail_to_pass`）。`retries` 只允许出现在 `command/regression`，整数 `0–2`。

#### Run 形状（`command` / `regression` 顶层，以及 `red` / `green` 嵌套）

- `exec:{file,args}` 与 `command` 二选一。`exec.file` 非空，`args` 为至多 256 个字符串；直接 `spawn(file,args)`，不经过 shell。`command` 为受控兼容的 shell 字符串，退出码仍由 shell 传播，不额外加 `|| true` 或包装；新检查优先用 `exec`。
- `cwd` 缺省 `"."`，工程内相对路径；词法越界在 schema 拒绝，实际执行还会 `realpath` 并校验解析目标在副本根内。
- `timeoutMs` 缺省 `120000`，整数 `1–600000`。个人超时判 `timeout`；整次预算耗尽也判 `timeout`，错误码区分 `CHECK_TIMEOUT` 与 `TOTAL_BUDGET_EXCEEDED`。
- `expectExit` 对 `command/regression/green` 缺省 `0`，整数；红灯 `red.expectExit` 必须显式 `"nonzero"` 或非 0 整数。
- `env`：只允许显式补充非秘密字符串键值。默认子进程环境仅从父进程按白名单取 `PATH/PATHEXT/ComSpec/SystemRoot/SystemDrive/windir/TEMP/TMP/TMPDIR/LANG/LC_ALL/LANGUAGE/NUMBER_OF_PROCESSORS`，再注入 `NO_COLOR=1`、`PYTHONIOENCODING=utf-8` 与显式 `env`。不传 HOME、用户配置、令牌等；变量名疑似凭据（`*_TOKEN/*_SECRET/*_PASSWORD/*_API_KEY/*_AUTH` 等）或 `DSH_CHECK_*` 保留名直接拒绝。
- `assertions[]`（≤64）读取有界捕获文本（只取前 1 MiB 子串做正则匹配）：
  - `{stream:"stdout"|"stderr",op:"contains"|"notContains",value}`；
  - `{stream,op:"matches"|"notMatches",pattern,flags?}`，flags 只许 `i/m/s/u` 且各一次；
  - `{stream,op:"regex",pattern,flags?,capture?,compare?:{op:"eq"|"ne"/"gt"|"gte"|"lt"|"lte",value:number}}`；无 `compare` 等同正则命中；有 `compare` 时 `capture` 缺省 1（1–99），捕获必须可转有限数字。
  - `pattern` 长度 ≤2048，校验时即编译；不执行 `g/y` 等危险状态标志。正则仍受 JS 引擎回溯特性限制，见 §6。
- `report`（可选）：`{format:"json",assertions:[{path,op,value}]}`，`op` 支持 `eq/ne/gt/gte/lt/lte/contains`。运行时注入 `DSH_CHECK_REPORT=<每次尝试独立路径>`；子进程退出后读取不超过 `maxReportBytes` 的普通文件（拒绝符号链接），原文另存为证据。缺失→`error/REPORT_MISSING`，非法 JSON→`error/REPORT_INVALID`，超限→`error/REPORT_TOO_LARGE`，与退出码/业务断言 `fail` 区分。JSONPath 只收受限子集：`$` 后接 `.key`、`[非负整数]`、`['简单键']`/`["简单键"]`，总长 ≤256、最多 32 段；不支持通配、递归、过滤表达式、负下标。

判定：基础设施问题优先（取消/超时/输出超限/spawn/信号/报告问题），否则退出码命中且全部流断言、报告断言通过为 `pass`，其余为 `fail`。`retries` 只对 `timeout` 或 `error` 中 `error.retryable=true` 的基础设施错误（`CHECK_TIMEOUT`、`SPAWN_ERROR`）重试；`fail`、断言不符、`OUTPUT_LIMIT`、报告问题、取消均不重试。每次尝试使用全新副本并独立留证。红/绿控制阶段没有 retries。

#### `kind:"mutation"`

字段仅 `id/name/kind/target/edits/red/green`。`target` 是工程内相对文件路径，**禁止顶层 `账本/`**；`edits` 为 1–64 项 `{find,replace,occurrences?}`，`find` 非空，`occurrences` 缺省 1、范围 1–1000。固定流程：

1. 在内存读候选目标，做 UTF-8 校验并预计算精确 edits：每个 `find` 在“应用前面 edits 后的文本”中必须恰好出现 `occurrences` 次；0 次/次数不符直接 `error/EDIT_ANCHOR_MISMATCH`，应用后字节未变 `error/MUTATION_NO_CHANGE`；这两种情况**一个阶段都不跑**。
2. 从候选根复制全新隔离副本，覆盖 trusted 字节，原样跑 `green`；须 `pass`。
3. 另取全新副本，只在该副本的目标文件上顺序应用 edits，核对哈希等于预计算 `targetMutated`；跑 `red`，须命中期望非 0/指定非 0 与全部断言。
4. 丢弃变异副本；再从候选根复制干净副本，读出 `targetRestored` 必须等于 `targetBefore`，复跑同一 `green` 须 `pass`。
5. 再读候选原目标 `originalAfter`，必须仍等于 `targetBefore`；最后结果还要通过候选全清单是否在运行期稳定的检查。

若 `green` 原样不绿或 `red` 未按预期失败（例如测试仍 exit 0）为确定性 `fail`（`MUTATION_CONTROL_FAILED`）→ `reject`；`red` 超时/取消/spawn 基础设施错误为 `error/timeout/cancelled` → `needs_human`。无断言的红跑若只匹配到 `SyntaxError`/`IndentationError` 等语法错误标记，按 `RED_SUSPECT_SYNTAX` 转 `needs_human`，不把语法坏当有效红灯。建议红灯始终带“预期失败标记”断言。

#### `kind:"fail_to_pass"`

字段 `id/name/kind/red/green`。`red.against` 必须显式为 `"baseline"` 或 `"mutation"`：

- `against:"baseline"`：从封存基线树复制副本，可带 `overlay`（0–64 个工程内相对文件；从当前候选读取，记录 `{path,source:"candidate",sha256}`，只能证明检查有效性，不能单独当可信硬门槛），在其上叠候选新测试后跑 `red` 须真红。`green` 从当前候选根复制并跑。此模式禁止 `target/edits`。
- `against:"mutation"`：`red.target` 与 `red.edits` 必填；先取候选副本，可叠 `overlay`，在副本上应用坏变异，跑 `red` 须真红；再从候选根复制干净副本叠 overlay（如声明）并跑 `green`。原目标同样用 `targetBefore/targetMutated/targetRestored/originalAfter` 核对。
- 红方命中预期且绿方通过才 `pass`；红方仍绿或绿方失败是确定性 `fail` → `reject`；overlay/目标缺失、错误锚点、超时/取消/spawn 是 `error/timeout/cancelled` → `needs_human`。

## 3. 隔离、环境与完整性

- **只读原目录**：`sealV2` 只读复制源到 store（按 `exclude` 观察范围封存）；`runV2` 对候选只做快照/哈希/读取。每个普通尝试、每个 mutation/f2p 阶段各自从候选或封存基线复制全新临时副本（`os.tmpdir()/dsh-acceptance-v2-*`），临时目录用完即清。候选临时副本保留被 `exclude` 排除的仓库文件，只跳过 `**/待删除/**`、`**/临时文件/**`、`**/__pycache__/**` 这些可再生目录。原目录的 `protect`、trusted、deliverables 与运行期候选全清单（均按 `exclude` 观察范围）在运行前后重算。
- **路径逃逸**：`snapshotTree` 递归用 `lstat`/`dirent` 识别符号链接与 Windows 目录联接，`realpath` 后必须在根内；默认拒绝指向目录的链接、越界/断链链接与特殊文件（`copyTree` 默认同样拒绝未排除目录联接）。只有执行候选副本时传 `skipDirectoryLinks:true`，对指向目录、越界、断链或非普通文件的链接只跳过链接本身、不跟随、不复制目标；指向根内普通文件的符号链接仍按内容哈希复制。`cwd`、变异目标、overlay 与 trusted 写入再做词法+真实路径校验。
- **可信测试基线**：封存时 `trustedPaths` 展开成具体非排除文件及哈希；每次副本运行前用 `store/sealed/<baselineSha>/tree` 的原字节覆盖副本同路径，结果 `integrity.trusted[]` 记录 `expectedSha256/candidateSha256/overridden`。候选改测试无法让受信任检查变绿。
- **受保护与交付**：`protect` 比较封存基线清单与候选清单，条目含 `expectedSha256/actualSha256/ok`。内容改/删/新增分别是 `PROTECT_MODIFIED/DELETED/ADDED` 确定性发现。`deliverables` 按 `added/modified/deleted` 输出路径与 SHA256（修改带基线/候选双哈希），排除 `exclude`。`candidateManifestSha256` 是运行开始时候选清单哈希，`integrity.candidateAfterManifestSha256` 是结束重算；不一致记 `CANDIDATE_CHANGED_DURING_RUN → needs_human`。
- **基线可信**：每次 run 重新读 `manifest.json`、核对 manifest 字节 SHA 等于 `baselineManifestSha256`，并重算封存树，不符时所有检查 `error/BASELINE_UNTRUSTED`，不启动子进程，整体 `needs_human`。
- **证据不覆盖**：证据目录 `<storeDir>/runs/<runId>/attempt-<attempt>/`。同 `runId+attempt` 已存在时抛 `ATTEMPT_EXISTS`，不覆盖旧文件；新 attempt 用新目录。`runId` 不包含 attempt。
- **有界输出**：stdout/stderr 实时按字节截断到 `maxOutputBytes`；超限即终止进程树，结果 `verdict:"error"`、`error.code:"OUTPUT_LIMIT"`、`truncated:true`，原文件保留前 N 字节并追加可识别 `...[dsh-check-v2 TRUNCATED: stored=...; observed=...; limit=...]...` 标记；`storedBytes/observedBytes/sha256/size` 都记录。断言只基于截断前实际保留的文本，超限本身已是 `needs_human`。
- **进程树**：Windows 用系统目录推导出的 `taskkill.exe /PID <pid> /T /F` 终止整棵子进程树并回退 `child.kill`；POSIX 将子进程放独立进程组并 `kill(-pid,'SIGKILL')` 后回退直接 kill。超时、取消、输出超限都走同一路径。测试用父→孙心跳验证超时后不再增长。
- **取消/预算**：外部 `AbortSignal` 立即终止在跑进程树，后续检查得到 `cancelled/CANCELLED`；总预算到期 `timeout/TOTAL_BUDGET_EXCEEDED`。已取消时不会启动新子进程，仍为每个未跑检查写取消记录与空的原输出证据。

## 4. 规范结果、证据布局与校验

`result.json` 形状（节选）：

```json
{
  "schema": "dsh-check-result/v2",
  "kernelVersion": "2.0.0",
  "mode": "shadow",
  "runId": "run-…32hex…",
  "stageId": "P220", "windowId": "session-…", "turnSeq": 17, "attempt": 1,
  "specSha256": "…", "baselineManifestSha256": "…", "candidateManifestSha256": "…",
  "startedAt": "…", "endedAt": "…", "durationMs": 123,
  "bounds": { "…": "规范化值" },
  "summary": { "total": 1, "pass": 1, "fail": 0, "error": 0, "timeout": 0, "cancelled": 0 },
  "checks": [{
    "id": "unit", "name": "定向单测", "kind": "command",
    "verdict": "pass|fail|error|timeout|cancelled",
    "exitCode": 0, "signal": null, "timedOut": false, "durationMs": 100,
    "attempts": [{
      "phase": "run|green-before|red-mutated|green-after|red-baseline|green",
      "attempt": 1,
      "execution": { "mode": "exec", "file": "node", "args": ["…"] },
      "cwd": ".", "timeoutMs": 120000, "expectedExit": 0,
      "exitCode": 0, "signal": null, "timedOut": false, "cancelled": false, "truncated": false,
      "durationMs": 100, "verdict": "pass", "exitMatched": true,
      "assertions": [{ "kind": "stream", "ok": true, "reason": "…" }],
      "stdout": { "path": "checks/unit/run-01.stdout.txt", "sha256": "…", "size": 10, "storedBytes": 10, "observedBytes": 10, "truncated": false },
      "stderr": { "…": "同形状" },
      "report": null,
      "error": null, "failureReasons": []
    }],
    "assertions": ["所有 attempts 的断言结果，附 phase/attempt"],
    "hashes": { "targetBefore": "…", "targetMutated": "…", "targetRestored": "…", "originalAfter": "…", "overlay": [] },
    "expectation": { "type": "command|regression|mutation|fail_to_pass", "…": "规范化期望，供自动回执" },
    "error": null
  }],
  "manualChecks": [],
  "unresolved": [{ "code": "MANUAL_CHECK|CHECK_TIMEOUT|…", "checkId": "…", "message": "…" }],
  "integrity": {
    "ok": true,
    "baseline": { "ok": true, "expectedManifestSha256": "…", "verifiedManifestSha256": "…", "error": null },
    "trusted": [], "protect": [], "protectOk": true,
    "candidateStable": true, "candidateAfterManifestSha256": "…",
    "deliverables": { "added": [], "modified": [], "deleted": [], "total": 0 },
    "findings": []
  },
  "wouldVerdict": "pass|reject|needs_human"
}
```

`wouldVerdict` 规则（仅是机器建议，不输出 `conditional`）：

1. 任一人工项、检查 `error/timeout/cancelled`、完整性 `needs_human` 发现、总预算触发 → `needs_human`（优先）。
2. 否则任一检查 `fail` 或确定性完整性发现（受保护哈希变化）→ `reject`。
3. 否则所有检查 `pass`、`manualChecks` 为空、基线可信 → `pass`。
4. 其他 → `needs_human`。

证据目录布局：

```text
<storeDir>/
  sealed/<baselineManifestSha256>/
    manifest.json
    tree/…                                   # 封存基线
  runs/<runId>/attempt-<n>/
    spec.json                                # canonical 规范化 spec，哈希=specSha256
    result.json                              # dsh-check-result/v2
    checks/<id>/<phase>-<NN>.stdout.txt
    checks/<id>/<phase>-<NN>.stderr.txt
    checks/<id>/<phase>-<NN>.report.json     # 仅声明 report 且文件存在且大小合规
    manifest.json                            # 最后写，覆盖上面除自身外每个证据文件
```

`manifest.json`：`{schema:"dsh-check-evidence-manifest/v2",algorithm:"sha256",runId,attempt,files:[{path,sha256,size,role}]}`，路径为规范 POSIX 相对路径且严格排序；`role` 为 `spec/result/stdout/stderr/report/evidence`。

`verifyV2Result(runDir, { expectedManifestSha256? })` 会：拒绝清单/证据里的符号链接；核对可选外部锚点等于清单字节 SHA256；严格校验清单字段/角色/排序/大小/SHA；枚举目录抓缺失与清单外多余文件；重读 `result.json` 校验 schema、`runId` 与 manifest 一致、六种已知 verdict、`wouldVerdict` 枚举、`summary` 与 checks 重算一致；重验 `spec.json` 字节/规范化哈希并重算 `runId`；核对每个 attempt 引用的 stdout/stderr/report 都在清单内且哈希一致；`wouldVerdict=pass` 时人工项/未解项必须为空、所有检查 pass、完整性 ok。任何失败抛 `ResultVerificationError`（`code:"RESULT_VERIFICATION_FAILED"`），不返回半通过对象。

## 5. 六段自动回执与 CLI

`renderReceiptV2(result, { manifestSha256?, resultSha256?, runDir? })` 返回 `{ receipt, markdown }`：

- `receipt.schema="dsh-acceptance-receipt/v2"`，含 `machineSuggestion`（来自 `result.wouldVerdict`）、`finalVerdict:null`、`notice`、哈希、`conclusion`、逐检查 `{id,name,kind,verdict,expectation,actual,commands,evidence}`、复验/执行命令、证据路径与 SHA、人工项、未解项、完整性、交付 diff。
- 中文 Markdown 固定六段：`一、结论` / `二、判据逐条实测`（每项 **期望/实测/命令/证据哈希**）/ `三、复现命令`（证据复验命令与每次 attempt 的 exec/shell、cwd、timeout、expectedExit）/ `四、证据路径`（runDir、spec/result/manifest 与全部原始证据 SHA256）/ `五、未解项`（manualChecks 原样列 + unresolved）/ `六、改动清单`（受保护文件结果、trusted 覆盖、deliverables 新增/修改/删除及 SHA）。
- 仅 `wouldVerdict=pass`（全绿、无人工项、无完整性不确定项）时结论写“机器建议：`pass`”；否则写 `reject` 或 `needs_human`，不会生成 `conditional` 或最终裁决。

CLI（`runner-v2.mjs`，无需接正式 dispatch）：

```powershell
node 成品/dsh-command-deck/lib/acceptance/runner-v2.mjs verify <attemptDir> [--manifest-sha256 <hex>]
node 成品/dsh-command-deck/lib/acceptance/runner-v2.mjs render <attemptDir> [--out <目录>]
node 成品/dsh-command-deck/lib/acceptance/runner-v2.mjs --help
```

`verify` 成功输出 `VERIFY OK …`，失败退出 1 并把原因写 stderr。`render` 先 verify，再输出 Markdown；给 `--out` 时写 `自动回执.md` 与 `自动回执.json`，若目标文件已存在拒绝覆盖并退出 1。

## 6. 安全边界与威胁模型

- **已防**：员工改/删候选测试或可信脚本（trusted 封存覆盖）、在候选放越界符号链接或目录联接、在原工作区原地跑变异、试图把变异目标指向顶层真实账本、从父进程继承凭据变量、子进程乱退出码被 shell 管道吞掉、超时不杀孙进程、无限输出撑爆内存、证据被单方面改写/删除/加多、清单与结果不一致、篡改封存基线树、运行期间候选被并发改写（检测并转人工）。
- **仍需调用方保证**：`sealV2` 必须在员工开工前由总控侧执行并妥善保存 `sealed` 与外部 `manifestSha256` 锚点；正式适配层要把 store 放在员工不可写的位置/权限域，内核只能保证“不写候选、不覆盖 attempt、哈希可发现篡改”。同 OS 权限下的恶意进程若同时协调改写证据文件、manifest 与外部锚点，或直接改 store/内核源码，纯用户态哈希无法防住；需要 OS ACL/独立服务与外部 journal 锚定（后续影子/正式单）。
- **JS 同进程限制**：这是 Node 库而非 OS 沙箱。子进程仍有当前用户文件权限；内核限制 `cwd`、路径、trusted/protect 并在副本运行，但不提供系统调用级隔离。恶意测试若拿到调用方显式传入的外部绝对路径（如测试里用于验证检测的 `OUTSIDE_CANDIDATE`），仍可能写到副本外——内核通过候选前后清单发现并转 `needs_human`，但不能阻止 OS 写。正式环境不要给不可信检查传递指向工程外/真实账本的显式路径或凭据。
- **正则/JSONPath**：输入长度、模式长度、flags、断言数量、JSON 文件大小和捕获比较均有上限；不允许回溯控制标志。JavaScript 正则仍可能在某些复杂模式上耗 CPU，封存清单来自总控可信源；需要更强隔离时用 worker/子进程超时或避免不可信正则。
- **输出/报告**：输出只保留上限内前缀并保留截断标记，不保留截断后的完整原文；报告超出上限不读取为 JSON、不保留原文（结果记 `REPORT_TOO_LARGE`）。敏感值不主动脱敏（只做 env 白名单与显式 env 非秘密校验），不要把秘密写进断言文本或命令参数。
- **Windows 进程树**：用 `taskkill /T /F`（系统目录从 `SystemRoot` 推导，缺省由 PATH 找）并回退 `child.kill`；POSIX 用独立进程组强杀。若子进程自我脱离会话/作业对象，纯 `taskkill /T` 可能看不到，需要 OS Job Object 等更强机制，留后续宿主适配评估。
- **平台**：在当前 Windows + Node v24.15.0 实测；路径全部 `os.tmpdir()`/调用方 `root/storeDir` 推导，无硬编码盘符或用户名，代码与测试不联网。

## 7. 历史 28 组变异目录与六类代表夹具

- `examples/历史变异覆盖-v2.mjs`：从 P209–P218 八份旧 `破坏性自证` 脚本逐组转写 **28** 条可执行 `mutation` 声明（P209 2、P210 4、P211 2、P212 3、P213 2、P215 2、P217 4、P218 9）。每条含唯一 id、对应旧脚本相对路径、旧组名、旧证据相对路径、风险类别、原始 `find→replace` 与旧测试命令。`materializeHistoricalCheck(id)` 返回可作为 v2 `checks[]` 的副本，`buildHistoricalSpec()` 返回含 28 条的合法清单。目录只是**历史冻结时点表达式**（P217 的 20 字锚点与 P218 的 40 字锚点不共存于同一当前源码），本单不对当前真实产品执行这 28 组、不执行旧脚本；完整真实重放留影子单按旧哈希冻结副本进行。
- `examples/历史变异代表性夹具.mjs`：用最小临时模块保留旧根因形状，给出六类高风险各一的可复跑夹具：阈值边界（P218-01）、路由/收件人（P212-01）、权限短路（P212-02）、门控（P211-02）、校验丢弃（P212-03）、UI 参数（P218-08）。`RISK_FIXTURE_FILES` 是夹具源文件，`buildRiskFixtureSpec([catalogId])` 生成合法 v2 清单。自动测试逐类用 `runV2` 实跑，证据与旧组映射见本环节 `05_历史变异覆盖.txt`。

## 8. 本单未做、留后续

- 本内核（P220）自身不监听 `turn/end`/`agent/status`、不做完成候选/幂等 journal/资格解析/kill switch；这些由后续 P221 影子适配层承接（见 `README-影子接入.md`）。
- 本内核（P220）自身不调 `记账.py`、不落待验收/pass/reject；默认关闭的 enforce 收拢/机械裁决由后续 P222 适配与受限落账入口承接（见 `README-自动验收.md`），内核仍只产证据、机器建议与六段自动回执。
- P220 交付时点历史：v2 只是纯内核与自测，彼时未撤旧员工自检/六段回执要求；后续 P222 补 enforce 状态机、P230 影子试点、P240 转正为 `enforce+autoPending`（`autoVerdict` 仍 false，员工只交产品与产品自身回归测试，后台自动证据与自动回执，总控最终裁决）。见文首现行说明。
- 不提供 OS 级强隔离、ACL store、独立 journal 进程或 Job Object 封装；不承诺同权限恶意进程的协调重写可被发现。

## 9. 自测与复跑

```powershell
# v1 原三份（必须 25/25）＋ v2 五份新测试
node --test "成品/dsh-command-deck/lib/acceptance/tests/*.test.mjs"
# 只跑 v1
node --test "成品/dsh-command-deck/lib/acceptance/tests/验收解析校验.test.mjs" "成品/dsh-command-deck/lib/acceptance/tests/验收运行落盘.test.mjs" "成品/dsh-command-deck/lib/acceptance/tests/验收命令行.test.mjs"
# 语法检查所有新增 JS
Get-ChildItem 成品/dsh-command-deck/lib/acceptance -Recurse -Filter *.mjs | ForEach-Object { node --check $_.FullName }
```

所有 v2 测试只用 `os.tmpdir()` 下独立临时工程、自带夹具、可乱序/重复跑；不触碰真实账本、产品源或既有员工产物，不联网。

## 10. P221 影子接点

`shadow-config.mjs` / `shadow-store.mjs` / `shadow-engine.mjs` 已在默认关闭的 `shadow` 模式接入真实派活（投递前封存、完成事件候选、外部证据与六段自动回执、恢复对账与热熔断）；影子只记录 `wouldVerdict` 机器建议，不改账本、不自动裁决、不改规则（P221 时点口径；P240 起现行状态见文首）。接口、配置、存储布局与测试见 `README-影子接入.md`。

## 11. P222 enforce 自动验收

`auto-verdict.mjs` 在 `shadow-engine.mjs` 的 enforce 装配下消费同一份封存证据/自动回执，先经 `verifyV2Result` 复验再生成受限 intent；`flow.js` 的 `runAutoAccept` 只经注入的候选 `记账.py` 后端写待验收/pass/reject 与一条自动 D 条，并支持写后回读、崩溃续跑与派生单独重试。产品缺省仍为 `off`，非法配置 fail-closed 到 `off`；开发工程启用时（非发布包默认）根配置为 `mode:'enforce'`、`autoPending:true`、`notify:true`、`autoVerdict:false`、`rulesRevision:''`（需重启宿主生效）：后台自动跑封存检查、存证、生成六段自动回执并收拢到待验收，`autoVerdict:false` 保持关闭、最终裁决仍由总控人工做出；员工不再手写验收自检或六段回执。开关、门槛、边界、恢复、通知与测试见 `README-自动验收.md`。

## 12. 影子试点检查清单编写注意（P236）

P234 真实影子封存与 P235 定位实验暴露了两类清单编写坑，总控后续写 `dsh-checks` 时按此处理：

- **仓库级测试夹具放在哪里都能被检查读到（P246 起）**：`integrity.exclude` 只决定观察范围，不裁剪检查实际运行的候选副本。`成品/发布/**` 下的 `记账.py`、`总控/发单/**` 的参照发单、`员工资料/AGENTS.md`、`账本/备份/**` 等被 `exclude` 的文件在候选副本里照常可读，board P227、打包生成规则模板、P233⑥ 这类仓库级测试无需改 `env` 绕开排除区。只有 `**/待删除/**`、`**/临时文件/**`、`**/__pycache__/**` 不进入候选副本。
- **排除路径仍不进观察与封存；清理失败不吞 result**：`integrity.exclude` 命中的路径不进入封存基线、候选清单、交付 diff 与运行期稳定比对，也不复制进 store 封存树，因此 store 不会因修复膨胀。候选副本里的目录联接只跳过链接本身、不跟随；观察快照与 `copyTree` 默认仍拒绝未排除目录联接。沙箱里的只读临时树由 `removeTreeSync` 清理；清理失败只记录在结果里，不会吞掉已经产生的有效 `result`。
- **判定看真实 journal/state/result**：`wouldVerdict` 只是机器建议，单测通过或封存成功都不等于 done，要依据真实 journal、state 与落盘的 result 核对。P240 起现行配置为 `enforce+autoPending`，自动收拢到待验收；`autoVerdict:false` 保持关闭，不自动 pass/reject、最终由总控裁决；自动清欠/改要求规则/确认目标仍关闭。

## 13. 自动挂接账本保护注意（P237）

P236 的真实影子 run `run-918a0492c7210882ac261c304d36770a`（`done`）两项检查全 pass（summary 2/2 pass、无 EPERM，外部证据、自动回执与诊断通知齐全），但 `wouldVerdict:'reject'`，唯一 finding 是 `PROTECT_MODIFIED 账本/目标树.json`。只读对比封存基线与真实文件：`goals[0].stageIds` 被派单自动挂接追加 `P236`（82→83，`mtime` 00:09:34），该写入发生在封存之后、投递阶段，是总控派单流程的自动挂接行为，不是员工改账本；所以 `wouldVerdict:'reject'` 来自清单 `integrity.protect` 写错，不是产品/员工 bug。

- **protect 只保护规则/脚本/运行时代码**：例如 `AGENTS.md`、`账本/记账.py`、`账本/*.py`、`账本/规则模板*.md`、`lib/**/*.js`。`protect` 缺省为 `[]`，不再默认罩 `账本/**`。
- **账本数据文件由校验阶段显式拒绝**：`账本/账本.json`、`决策.json`、`挂账.json`、`要求.json`、`目标树.json`、`计划.json`、`插件适配.json`、`进度检查点.jsonl`、`环节事件.jsonl`、`目标事件.jsonl`、`简报.md`、`接班卡.md`、`交接包.md`、`索引/**`、`备份/**` 等账本/ 下除 `*.py` 与 `规则模板*` 外的文件，会被总控合法记账与派单 `attach` 改写。`protect` 模式命中它们时 `validateV2Spec` 直接抛 `V2ValidationError` 并说明原因，不会再让总控合法记账触发 `PROTECT_MODIFIED` 假红。
- **按新口径写清单**：把自动挂接/记账会改写的账本数据从 `integrity.protect` 移除，只列规则、脚本与运行时代码；`wouldVerdict` 只是机器建议，P240 起 `autoPending` 自动收拢到待验收，`autoVerdict:false` 仍不自动裁决、最终由总控人工裁决，`manualChecks` 仍转人工。
- **`protect` 不要写准备改的交付文件（P250）**：`protect` 只列不改的规则、脚本与运行时代码（如 `AGENTS.md`、`账本/记账.py`、`lib/switch/*.js`）；准备修改的交付文件只列进 `deliverables`。封存前预检（`shadow-engine.mjs`）会判 `protect[i]` 与 `deliverables[j]` 重叠：两边字面量同一路径，或 `protect[i]` 含 `*`/`?` 且与 `deliverables[j]`（字面量或通配模式）的匹配集合相交（如 `lib/acceptance/**` 与 `lib/acceptance/v2/runner.mjs`），即报 `V2_VALIDATION_FAILED: dsh-checks 预检失败` 并给出两项、`PROTECT_MODIFIED` 后果与修法（把该 protect 项删掉，或移出 deliverables），不进入封存；判定只按模式集合，不依赖排序与文件是否已创建。字面量 `protect` 与通配 `deliverables` 不做反向展开；无重叠时行为不变，封存成功后仍由 `integrity` 完整性检查兜底。

## 14. 试点输出预算与 needs_human 注意（P239）

P238 真实影子 run `run-8dcb80d8aed8f865c20c1e51ce5e5d2a` 中 `switch-and-board-regression-after-removal` 的命令实际全通过（总控另独立实跑 `node --test` 为 tests 124/pass 124/fail 0），但 stdout 写到 131150 字节，超过清单 `maxOutputBytes:131072`，检查被判 `error` 并终止进程（`OUTPUT_LIMIT`）；result summary total 2/pass 1/error 1、`wouldVerdict:'needs_human'`，自动回执与诊断通知仍正常生成。

- **默认输出预算（P246 起）**：`maxOutputBytes` 缺省 4 MiB（`4194304`），`maxReportBytes` 缺省 2 MiB（`2097152`），能力上限保持 16 MiB（`16777216`）。全量 `node --test` 这类长输出回归可直接用默认值，不必每条清单手写预算；清单显式给更小值（如 `131072`）仍按清单执行。
- **只有超限才转人工**：默认预算下正常全绿不再被截断误伤；确实超过清单预算时仍按字节截断并终止进程树，结果记 `OUTPUT_LIMIT`、`truncated:true`，整体转 `needs_human` 交人复核；它只是机器建议，不改账本，不等于最终裁决，也不是 `reject`。
- **最终裁决与现行口径**：最终裁决由总控按后台自动证据/自动回执人工判定，`autoVerdict:false` 保持关闭；P240 起员工不再手写验收自检或六段回执，只交产品代码与产品自身回归测试，后台自动运行检查、存证并生成六段自动回执。

## 15. 转正实机说明（P241）

- 开发工程根配置（非发布包默认；发布包为 `mode:'off'`）为 `mode:'enforce'`、`autoPending:true`、`autoVerdict:false`、`notify:true`，宿主重启后生效。
- 员工只交产品文档/代码与产品自身回归测试；员工不再手写验收自检脚本、证据/哈希表、破坏性自证或六段回执。
- 总控在发单内封存 `dsh-checks`；后台自动运行检查、外部存证并生成六段自动回执，门槛满足时自动把环节迁到待验收。
- 最终裁决仍由总控按自动证据人工做出；缺证、失败、超时、输出超限、候选变化、高风险或不确定时交人工，并按需复算。
- 转正不开放自动清欠、改要求/规则或确认目标。

## 16. P292：运行结束判定上移到 common，完成判定与引擎解耦

- 运行结束语义（`classifyTurnEnd`、`createRunEndTracker`）从 `shadow-engine.mjs` 抽到纯函数 `lib/common/run-end.js`；影子/正式引擎与 dispatch 统一入口共用同一判断（只有 `completed` 候选为真；`error/aborted/blocked/max-tokens/interrupted/forked/unknown` 只记诊断）。
- `lib/common/completion-gate.js` 提供 `deliveryRoundKey`、`runKey`、`sameDeliveryRound`、`isTerminalStatus`、`decideCompletion`：只有正常结束且本轮有完成回报或经验证等价记录、账本同轮仍 `已发/进行中` 才推进；无封存/证据不足标 `review=manual` + 原因码。
- 影子/正式引擎不再自行写待验收：`createAcceptanceShadow` 增加注入 `advancePending`；`shadow` 证据 `evidence_ready + integrity.ok` 的交注入的统一入口（dispatch 接线为 `completion-gate`）作为等价记录推进；`autoPending` pending 分支改调 `advancePending({…, integrityOk, candidateManifestSha256, …})`。`autoVerdict` 默认关闭、`rulesRevision` 门槛、pass/reject 的 `runAutoAccept` 状态机不变。
- 等价记录最小集合仍是 `evidence_ready + integrity.ok + 同窗口/同轮/同 runId/封存一致`；旧 `回执.md` 与账本 `回执` 字段不算。`enforce autoPending` 的确定性失败（`integrity.ok=false`，如 `PROTECT_MODIFIED`）经显式 `autoPending` 授权作为引擎完成信号收拢（`review=manual, evidence_missing`），随后既有 `autoVerdict` 状态机自动退回。
- 详细入口/收件箱 held/round/旧操作者兼容见 `lib/dispatch/README.md` 的 P292 节与 `README-自动验收.md` 的 P292 节。
