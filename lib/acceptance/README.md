# `lib/acceptance` 验收检查清单后台运行器（v1 影子期）

发单可以带一份**机器可读的检查清单**，本模块的 `runner.mjs` 逐条在指定工作目录里跑命令，客观记录退出码、耗时、是否超时与原始 stdout/stderr，写到该环节目录下的 `自动验收\`。它只收集可复算的记录，不替总控作最终裁决；P240 起员工不再手写验收自检/六段回执，验收检查由后台 v2 运行器按发单封存清单自动运行、存证并生成六段自动回执，最终裁决仍由总控按自动证据人工做出（见 `README-自动验收.md`）。

- 仅供总控/员工本地手动或脚本调用；**不接**事件、`dispatch` 钩子、自动验收或 `handoff`。影子期不作验收裁决。
- 只用 Node 内置模块（`node:fs`、`node:path`、`node:child_process`、`node:url`、`node:test`），无第三方依赖。

> P292 更新：运行结束判定（`classifyTurnEnd`/`createRunEndTracker`）与完成判定已抽到 `lib/common/run-end.js`、`lib/common/completion-gate.js` 纯函数；`shadow-engine.mjs` 从 common 导入同一判断；待验收的唯一写入口是 `lib/dispatch/completion-gate.js`（操作者 `completion-gate`），`off` 不装配验收引擎但仍运行与引擎开关无关的结束跟踪。影子/正式引擎的等价记录、autoPending 走注入的 `advancePending`，详见 `README-影子接入.md`、`README-自动验收.md`、`README-v2.md` 的 P292 节。本文件下方 v1 手动运行器说明保持不变。

## 发单里的清单格式（version 1）

在发单 markdown 里放一个 info 串为 `dsh-checks` 的围栏代码块，内容是 JSON：

````markdown
```dsh-checks
{
  "version": 1,
  "checks": [
    {
      "id": "unit",
      "name": "定向单测",
      "command": "node --test \"成品/dsh-command-deck/lib/acceptance/tests/*.test.mjs\"",
      "cwd": ".",
      "expectExit": 0,
      "timeoutMs": 120000
    }
  ]
}
```
````

### 顶层字段

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `version` | 是 | 必须是数字 `1`（其它版本一律拒绝） |
| `checks` | 是 | 非空数组，至少一条检查 |

顶层与每条检查都**不认未知字段**（拼写错误如 `timeout`、`expectedExit` 会直接报错并给出字段路径）。

### 每条检查

| 字段 | 必填 | 缺省 | 规则 |
| --- | --- | --- | --- |
| `id` | 是 | — | 非空、非纯空白字符串，全部检查内唯一；建议 `[A-Za-z0-9_-]+`（其它字符仍接受，写入输出文件名时替换为 `_`，并带两位序号前缀保证唯一） |
| `name` | 是 | — | 非空、非纯空白字符串，给人看的名称 |
| `command` | 是 | — | 非空、非纯空白字符串；交给系统默认 shell 执行（Windows 为 `cmd.exe`，由 Node `spawnSync(..., { shell: true })` 启动） |
| `cwd` | 否 | `"."` | 字符串，非空；相对工程根解析（也接受落在工程根内的绝对路径）；解析后**必须仍在工程根内**，否则退出码 2、不跑任何命令 |
| `expectExit` | 否 | `0` | 整数；实际退出码等于它判 `pass`，否则 `fail`（可写非 0 或负数） |
| `timeoutMs` | 否 | `120000` | 正整数毫秒，上限 `600000`；超时判 `timeout` |

### 解析规则

- 只认一个 `dsh-checks` 围栏块；没有块、多于一个块、围栏未闭合、JSON 非法、校验不过，都给可行动的中文错误（带字段路径，如 `$.checks[0].timeoutMs`）。
- 围栏按 CommonMark 的围栏规则扫描：外层用更长的围栏（如 ```` ````markdown ````）包住的示例里的 ` ```dsh-checks ` 不算真正的块；其它 info 串的围栏（`json`、`text` 等）忽略。
- 解析失败退出码 `2`，**不创建输出目录、不跑任何命令**。`cwd` 越界也在跑命令前统一预检。

## 用法

在工程根（或任意目录，脚本自己按位置推工程根）运行：

```powershell
# 按账本环节编号：读 账本\账本.json 找该环节的 发单 与 目录，结果写到 <root>\<目录>\自动验收\
node 成品\dsh-command-deck\lib\acceptance\runner.mjs --stage P209

# 直接指定发单与输出目录（相对路径以工程根为基准）
node 成品\dsh-command-deck\lib\acceptance\runner.mjs --order 总控\发单\P209-....md --out 员工资料\P209_...\自动验收

# 也可指定工程根（缺省由脚本位置向上四级推导：<根>\成品\dsh-command-deck\lib\acceptance\runner.mjs）
node runner.mjs --stage P209 --root <工程根>
```

| 选项 | 说明 |
| --- | --- |
| `--stage <Pxxx>` | 只读 `<root>\账本\账本.json`，在 `环节[]` 找 `id === Pxxx` 的条目，取其 `发单`（相对工程根）与 `目录`；输出到 `<root>\<目录>\自动验收\`。账本读不到、JSON 非法、找不到环节、缺 `发单`/`目录` 字段、`目录` 越出工程根，均退出码 2 并说清 |
| `--order <发单路径>` | 直接指定发单 markdown；相对路径以工程根为基准，也接受绝对路径。必须同时给 `--out` |
| `--out <目录>` | 输出目录；相对路径以工程根为基准。与 `--stage` 同给时覆盖默认的 `<root>\<目录>\自动验收\` |
| `--root <工程根>` | 覆盖工程根；缺省由脚本位置推导。`--stage`/`--order`/`--out` 的相对路径与所有检查的 `cwd` 都以它为准 |
| `--help` | 打印用法，退出码 0 |

`--stage` 与 `--order` 只能二选一；未知选项、缺值、重复选项、多余位置参数均为用法错误（退出码 2）。

## 输出（只写输出目录）

`<输出目录>\`（`--stage` 时为 `<环节目录>\自动验收\`）：

| 文件 | 内容 |
| --- | --- |
| `检查结果-<时间戳>.json` | 本次运行完整结果；时间戳为 UTC 的 `YYYY-MM-DDTHH-mm-ss-SSSZ`（Windows 文件名安全）；同一毫秒重名时追加 `-2`、`-3` |
| `检查结果-最新.json` | 本次结果的逐字节副本（复制最新） |
| `<NN>_<安全id>.stdout.txt` | 该条命令的原始 stdout（UTF-8）；`NN` 为两位序号（按清单顺序从 01 起） |
| `<NN>_<安全id>.stderr.txt` | 该条命令的原始 stderr（UTF-8） |

结果 JSON 顶层字段：

- `version`（1）、`timestamp`（ISO 8601 UTC）、`stage`（环节编号或 `null`）、`order`（发单绝对路径）、`root`（工程根绝对路径）
- `total` / `passed` / `failed` / `timedOut`（检查总数 / 通过 / 失败 / 超时）
- `durationMs`（整次运行墙钟毫秒）
- `checks[]`，每条：`id`、`name`、`command`、`cwd`（生效工作目录相对工程根的 POSIX 路径，根为 `.`）、`expectExit`、`timeoutMs`、`exitCode`（整数或 `null`）、`signal`、`timedOut`（布尔）、`durationMs`、`verdict`（`pass` / `fail` / `timeout`）、`stdoutFile`、`stderrFile`（相对输出目录的 POSIX 路径）、`error`（`null` 或 spawn/超时错误文本）

判定：超时（`spawnSync` 报 `ETIMEDOUT`）→ `timeout`；启动失败（如 `cwd` 不存在等 spawn 错误）→ `fail`；否则 `exitCode === expectExit` → `pass`，不等 → `fail`。逐条顺序执行，单条失败不影响后续条目。

### 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 全部检查 `pass` |
| `1` | 至少有一条 `fail` 或 `timeout` |
| `2` | 用法 / 解析 / 校验 / 读文件 / 写文件错误（含账本读不到、找不到环节、发单没有 `dsh-checks` 块、`cwd` 越界） |

### stdout 摘要（≤10 行）

成功开始跑检查后，stdout 只打一段人读摘要：

- 第 1 行：`[dsh-checks] 共 N 条：通过 P，失败 F，超时 T（Xms）`
- 随后每条一行：`[<verdict>] <id> exit=<exitCode 或 null> <durationMs>ms`
- 检查超过 9 条时只展开前 8 条，最后一行写 `… 另有 K 条未展开（见 检查结果-最新.json）`，总行数不超过 10。

错误信息走 stderr，前缀 `[dsh-checks 错误]`，此时 stdout 为空。

## 代码接口（可 import）

```js
import { parseChecks, validateChecks, runChecks, resolveStage, formatSummary, parseArgs, main } from './lib/acceptance/runner.mjs';
```

- `validateChecks(obj)`：严格校验并规范化（补缺省值、不修改入参）；失败抛 `ChecksError`（带 `field` 字段路径与中文原因）。
- `parseChecks(markdown)`：取唯一的 `dsh-checks` 块 → `JSON.parse` → `validateChecks`；返回 `{ version: 1, checks: [...] }`。
- `resolveStage(stage, root)`：只读账本，返回 `{ stage, orderPath, outDir, dirPath }`；失败抛 `CliError`。
- `resolveCheckCwds(spec, root)`：预检并返回每条解析后的绝对 cwd（越界抛 `ChecksError`，不跑命令、不写盘）。
- `runChecks(spec, { root, outDir, order, stage?, now? })`：先全量校验与 cwd 预检，再逐条跑、写原始输出与结果 JSON；返回 `{ result, jsonPath, latestPath, exitCode, summary }`（`summary` 是 ≤10 行的字符串数组）。
- `formatSummary(result)`：纯函数，把结果对象拼成 ≤10 行摘要。
- `main(argv, io?)`：CLI 入口，返回退出码 0/1/2；直接执行 `node runner.mjs` 时自动调用。

`runChecks` 校验失败时抛 `ChecksError` / `CliError`（CLI 统一折成退出码 2）。

## 限制（影子期）

- **只读不改规则**：不改 `dispatch`、`switch`、`handoff`、`board`、`discuss`，不写账本、不改发单；不接事件、不接自动验收、不接 `dispatch`（v1 runner 的年代限制；现行 v2 自动验收见 `README-自动验收.md`）。
- **命令通过系统默认 shell**：`command` 是一整条 shell 字符串（管道、引号、通配符由 shell 解释）；不同平台 shell 语法不同（本仓库在当前 Windows + Node 24 上验证）。
- **超时只杀直接子进程**：`spawnSync` 的 `timeout` + `killSignal: 'SIGKILL'` 只终止直接子进程（Windows 上 shell 的子进程）；命令若再派生孙进程且未自行退出，孙进程可能短暂存活并继续运行。超时用例里请在命令自身或临时目录清理上考虑这一点。
- **输出按 UTF-8 解码再写回**：stdout/stderr 以 UTF-8 解码（非法字节替换为 U+FFFD）后写成 UTF-8 文本；不是二进制透传。单条输出缓冲上限 64 MiB，超出按 spawn 错误判 `fail`。
- **`cwd` 包含检查是词法路径判断**：按 `path.relative(root, resolved)` 判断是否在工程根内，不解析符号链接/目录联接；`cwd` 不存在或不是目录在启动命令时表现为该条 `fail`（`error` 记录原因），不是退出码 2。
- **串行执行**：逐条顺序跑，不并行；不重试命令；`durationMs` 含命令启动与等待，受系统负载影响，不做跨机精确比较。
- **摘要截断**：检查多于 9 条时 stdout 只展开前 8 条，完整结果看 `检查结果-最新.json`。
- **打包/清单**：`成品\清单与同步.py` 的 `MODULES` 已包含 `acceptance` 与 `git`（`acceptance` 没有模块级 `package.json`，按根 `package.json` 的 `files` 含 `"lib"` 展开收进 `lib/acceptance/` 运行期文件）；`tests\` 属禁入目录被剔除。
- **未做真机/事件接入**：只提供本地可复跑的 runner、测试与本文档。
