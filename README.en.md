# AgentDesk

English | [简体中文](README.md)

> Let one session act as the **controller** and several sessions act as **workers**: the controller dispatches orders, workers deliver against them, the backend runs checks, stores evidence and generates automatic receipts, the controller reviews and keeps the books, and when context fills up a one-step handoff passes control to the next controller.

AgentDesk is a multi-agent collaboration plugin for DeepSeek Harness (DSH). Install this one package and only one entry, `@peiqi000/agentdesk`, appears in plugin management. Dispatching, handoff, the control switch, worker presets, the board, discussion, and Git acceptance checkpoints all live inside it; disabling the package turns all seven off together.

## Why AgentDesk

- **Clear division of labor**: one controller owns goals, task breakdown, and the final decision; multiple workers deliver in parallel in independent sessions. Workers get a statically trimmed tool surface and cannot dispatch work themselves.
- **Ledger-backed records**: project state is written only through `记账.py`, with a backup before every change, atomic replacement, and read-back afterwards. Orders, receipts, acceptance results, and long-lived requirements are all traceable.
- **Automatic evidence**: an order can seal a checklist (`dsh-checks`); the backend runs it, stores evidence externally, and produces a six-part automatic receipt. The controller reviews that evidence instead of relying on self-reported results.
- **Safe defaults**: automated acceptance is off by default in release builds; the plugin does not broaden any window's tool permissions, does not push to Git, and does not change project rules or ledgers automatically.
- **Handoff without gaps**: when context nears the threshold, the plugin refreshes the brief, writes a handoff card and handoff notes, opens a new controller window, and records the new controller in the ledger.

## Core optimization: cutting Token use in multi-agent collaboration

The main cost of multi-agent collaboration is not prompt length but **replaying the whole context on every step**. In one measured controller session, 42,099,787 Tokens were processed, of which 41,143,552 were cache reads (97.7%); the system prompt plus tool definitions took 13,988 Tokens per step, only 6.0%. The effective levers are therefore **fewer steps in long context** and shorter acceptance, handoff, and dispatch material, not just shorter prompts. AgentDesk's core optimization centers on that:

- **Automated acceptance in the background**: when a worker window goes idle, the backend runs the checklist sealed in the order, stores evidence, and produces a six-part automatic receipt; it also generates an acceptance summary of at most 1500 characters and embeds it in the notification. The controller can decide from the summary and receipt without reading raw evidence item by item or rerunning checks. In the measured sample, two acceptances cost 16.59M Tokens, 40.5% of that session; an analysis estimate puts acceptance from the summary at 4–6 steps and about 1.8–2.6M Tokens (**analysis estimate**, not a measurement).
- **Read-only dispatch material view**: before writing an order, the controller fetches current project state through a read-only view of at most 1500 characters with a snapshot time and input hash, instead of paging through the ledger; measured on a real session at 935 and 692 characters.
- **Fewer handoff steps**: the handoff card and handoff notes are embedded in the new controller's first startup message; the new controller reads the message and reports the current state in its first round — measured at 1 step.
- **Tool trimming and allowlist**: the controller preset keeps 17 always-on tools plus 7 switchable ones, and passes host global tools through an exact-name allowlist. The controller tool surface went from 32 to 18 tools, and tool definitions from 10,526 to 4,752 Tokens/step (host token-meter formula: tool schema JSON character count ÷4 + 4; the old value comes from the measured sample and the new value from the real request header under the same formula). Worker, read-only investigator, and discussion presets are also statically trimmed to their own tool surfaces.
- **Single-source prompts and rules**: rules state only the current final behavior, with no old versions or compatibility history; the injected prompt character baseline only decreases.
- **External evidence and earlier precheck**: automatic evidence is stored in a store outside the project; both `dispatch` and `dispatch_stage` precheck the sealed checklist and spec before a window opens (`dispatch_stage` before reserving a number), so a bad spec is rejected with zero side effects; when `dsh-checks` exists but sealing is skipped, the dispatch result carries a visible warning.

| Mechanism | What it saves | Measurement basis |
| --- | --- | --- |
| Automated acceptance + acceptance summary in the notification | Fewer raw-evidence reads and acceptance steps for the controller | Measured: two acceptances 16.59M Tokens / 40.5%; estimate: 4–6 steps, about 1.8–2.6M; shadow replay: 9 controllable actions, summary 1471 characters |
| Read-only dispatch material view | No ledger paging; read the material once | Measured: 935 and 692 characters; shadow replay: 1012 characters |
| Handoff card and notes embedded in the startup message | New controller only reports current state in round one | Measured: 1 step, 0 tool calls in the first round |
| Controller tool trimming and allowlist | Less tool definition per step | Measured: 32→18 tools, 10,526→4,752 Tokens/step (same formula) |
| Static role preset trimming | Workers, investigators, and discussion windows carry only their own tools | Product behavior (no Token measurement) |
| Single-source rule slimming | Shorter injection, no history sentences | Character baseline never grows |
| External evidence + pre-dispatch precheck | No wasted windows or context; zero side effects for a bad spec | Product behavior (no Token measurement) |

Shadow replay (a workflow-level replay, not a real model session): 9 controllable actions complete one acceptance and one dispatch; projected Token use is 248,304 / 1,149,613 (**projection**, not measured). Measurement bases are separated into measured, shadow replay, and analysis estimate; unmeasured items get no savings ratio and no guarantee.

## Seven capabilities

| Module | What it does | How to use it |
| --- | --- | --- |
| Control switch (`p9-input-switch`) | Takes over the current session as the project controller, toggles the controller state for this session, and provides the persistent settings page (execution capacity, automatic handoff threshold, worker skill authorization, Git management, etc.) | Click the 「指挥」 button to the left of the composer; confirm takeover and this session becomes the controller |
| Dispatch (`dsh-dispatch`) | The dispatch entry `dispatch_stage` (`content` six fields; allocates the stage number, writes the order, opens the window, registers and delivers in one call; with `dispatchEvent:false` use the `reserve-stage` + `dispatch` two-step flow), plus the single send tool `dispatch` (`kind:'new'` opens a window and sends the first message, `kind:'session'` messages an existing session); also provides the worker checkpoint tool `report_progress` and optional automated acceptance v2 | The controller calls `dispatch_stage` for new orders (or `dispatch` when `dispatchEvent:false`); a `dispatch` target may include `skills` (when enabled in settings) to authorize installed skills for that dispatch |
| Handoff (`dsh-handoff`) | Refreshes the brief, writes the handoff card and notes, opens a new controller window, records the new `sessionId` in the ledger, and asks the old controller to stop accepting work; includes a 5-minute lock | The controller calls `handoff({ 确认: "交接" })` or runs `/handoff [batch] [note]` |
| Worker preset (`preset-worker`) | The 「员工」 (Worker) preset: file read/write and search, commands, jobs, web, browser, images, todo, planning, compaction, document, `dispatch`, `report_progress`; controller and Git tools are removed | Choose the 「员工」 preset when opening a worker window; workers may only send a single `kind:'session'` message back to their project's controller |
| Controller preset (`preset-orchestrator`) | The 「总控」 (Controller) preset: a trimmed tool surface of 17 always-on plus 7 switchable tools; only the 9 exact controller global names (`dispatch`, `handoff`, event 3, Git 4) are allowed, removing browser, timeline, subagents, scheduling, present, skill and skill catalog, document, plugin management, MCP, and the rest | Handoff opens a new controller window on this preset automatically; or choose the 「总控」 preset for a new session |
| Board (`dsh-board`) | A 「看板」 button in the session title row shows the project panorama, stage progress, open debts, requirements, goals, and a read-only Git summary; the panorama includes the goal map, all stages, long-lived requirements, pending items, decision log, recap & activity, the read-only plan tree (timeline layered by goal), and usage & cost (Token and cost totals for the current project, split into stages, controller, and unassigned sessions, with per-session details and session jump) | Click 「看板」 in the session title row; the panorama can be filtered by all goals, one goal, or one task, and the left navigation switches to the plan tree and usage view |
| Discussion (`dsh-discuss` + `preset-discuss`) | The 「商讨」 preset and the discussion window under the session row's 「⋯」 menu: starts with the project status card, reads the source session on demand, produces conclusions only, and posts them back after confirmation | Open it from the 「⋯」 menu or create a session with the 「商讨」 preset |
| Git checkpoints (`dsh-git`) | Controller-only `git_status` / `git_begin` / `git_accept` / `git_rollback`: commits only accepted stage files and supports path-scoped rollback | Git management in settings auto-detects candidate directories; just tick the ones to use, no manual typing (optional manual fallback); the controller still confirms the first baseline; off by default, never pushes |

Automated acceptance v2 is part of the dispatch module and is off by default; see "Automated acceptance and safe defaults" below.

## How it works

| Role or part | Responsibility |
| --- | --- |
| Controller | After taking over a project, writes and dispatches orders with `dispatch_stage` / `dispatch` (default single entry `dispatch_stage`) following the controller prompt (工1–工6) and the tool schema; reads automatic evidence and receipts and makes the final verdict |
| Worker | Works in an independent session and delivers according to the order and `员工资料\AGENTS.md` (员1–员10); tool usage is in the injected role quick reference; reports completion with `report_result` (or a single `dispatch` `kind:'session'` message "环节 {id} 完成") |
| Ledger | `<project root>\账本\` stores state, open debts, decisions, requirements, goals, and evidence. Only `记账.py` writes it, with a backup before each change and rollback on bad values |
| Acceptance | When a worker window goes idle, the backend runs the sealed checklist, stores evidence externally, and generates the six-part automatic receipt. The controller checks change scope and hashes, spot-checks by risk, and makes the final judgment |
| Handoff | Triggered at the context threshold or manually with `/handoff`: refresh brief → write handoff card and notes → open a new controller window → record the new `sessionId` → tell the old controller to stop accepting work |

End-to-end flow: `记账.py init-project` creates the project → a session takes over as controller → the controller dispatches an order → a worker delivers → the backend runs `dsh-checks` and generates an automatic receipt → the controller accepts, records results, and registers evidence → (when context fills) a handoff passes control to the next controller.

## Installation

### Requirements

| Item | Requirement | Notes |
| --- | --- | --- |
| OS | Windows 10 / 11 | The installer is PowerShell; the plugin core is cross-platform, but this package is primarily validated on Windows |
| DSH | Supports profile `dsh.profile.bundles` layered loading and `!!js` config expressions | See "Compatibility and contract" below |
| PowerShell | 5.1 or later | The built-in version is enough; administrator rights are not required |
| Node.js | 20 or later | The host's bundled Node.js works; no separate install needed |
| Python | 3.8 or later | **Needed only for ledger scripts** (`安装\账本\`); skip it if you do not create a ledger |
| Network | Needed for npm registry installation | The offline installer copies files and creates a link locally; only the fallback `-RunPnpmInstall` flag goes online |

### Install from the npm registry (recommended)

1. In DSH's "Plugins → Add plugin", enter `@peiqi000/agentdesk`; or add `"@peiqi000/agentdesk": "1.7.2"` to `dependencies` in the profile (`<DSH_HOME>\profiles\<profile>\package.json`) and add `@peiqi000/agentdesk` to `dsh.profile.bundles`.
2. Reinstall dependencies in the profile directory (for example `pnpm install`) and restart the host.
3. Self-check: Settings → Plugins shows `@peiqi000/agentdesk`, version **1.7.2**, and it is enabled; the settings page has an 「AgentDesk」 section; the preset list contains 「员工」「商讨」「总控」; a controller window shows the 「指挥」 button left of the composer; the session row's 「⋯」 menu contains 「商讨」.

### Install offline from a release zip

1. Extract the release zip to any directory, for example `<extract dir>\AgentDesk`, and confirm this level contains `package.json`, `cordis.patch.yml`, `README.md`, `README.en.md`, `LICENSE`, `更新说明.md`, `更新指南.md`, `lib\`, `locale\`, and `安装\`.
2. Open PowerShell in `<extract dir>\AgentDesk\安装\` and run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1
   ```

   The script backs up the profile manifest, adds this package to `dependencies` and `dsh.profile.bundles`, copies the plugin to `<DSH_HOME>\plugins\agentdesk`, creates a link under the profile's `node_modules\@peiqi000\`, and creates `员工资料\` under the project root. Common arguments: `-DshHome "<DSH data dir>"`, `-Profile "<profile name>"`, `-ProjectRoot "<project root>"`, `-Force` (back up first when the plugin directory is a link). `DSH_HOME` defaults to `%USERPROFILE%\.dsh-new`.
3. Restart the host.
4. Self-check: Settings → Plugins shows `@peiqi000/agentdesk` and it is enabled; the settings page has an 「AgentDesk」 section; the preset list contains 「员工」「商讨」「总控」; a controller window shows the 「指挥」 button left of the composer; the session row's 「⋯」 menu contains 「商讨」.

You can also install with the host tool `plugin_manager(action="install_bundle", target="<extract dir>\AgentDesk")` (run `remove_bundle` first if already installed). Full arguments, rollback, and uninstall instructions are in [安装说明 (installation guide)](安装/安装说明.md).

## Five-minute quick start

Run these commands from the project root. Replace placeholders with your own values: `<extract dir>`, `<DSH_HOME>`, `<project root>`, `<project name>`.

1. **Register the project and initialize the ledger** (idempotent for a new project):

   ```powershell
   python "<extract dir>\AgentDesk\安装\账本\记账.py" init-project --root "<project root>" --name "<project name>"
   ```

   It creates `账本.json`, `挂账.json`, `决策.json`, `指挥开关.json`, and the ledger scripts under `<project root>\账本\`, writes or appends the shared-rules block in the project-root `AGENTS.md` (controller-only rules are injected by the plugin for the controller identity and are not in the root rules), creates `员工资料\AGENTS.md` (existing content is not overwritten) and `员工资料\.dsh-root`, and registers the project in `<DSH_HOME>\storages\指挥项目.json`.

2. **Open a controller window and take over.** Create or open a session under the project root and click 「指挥」 to the left of the composer, then confirm. This session becomes the project controller. Adjust 「完全接管」 and 「执行容量」 in the settings page (`maxRunningWindows` accepts whole numbers 1–8; 1=serial; fresh installs default to 1; legacy files follow the shared compatibility resolver). With full autopilot on, after dispatching or accepting the current batch the controller continues with the next actionable ledger item in the same round when one exists; with it off, the controller stops after the current batch. Normal dispatch and event dispatch share one capacity pool; tickets touching the same file/folder or uncertain cases queue.

3. **Dispatch orders.** The controller uses the single entry `dispatch_stage`: `content` six fields, and one call allocates the stage number, writes the order, opens the window, registers and delivers (`goalId` is required; optional `writePaths`/`newChildGoal`/`requireMostSpecific`; fields follow the tool schema). To write a pre-numbered order first, use `记账.py reserve-stage` then `dispatch` with `kind:'new'` (same `requestId` and `itemKey`); the title-number entry remains available. Order writing, criteria, one-order-per-window and the sealed `dsh-checks` checklist follow the controller prompt and tool schema; worker windows use the 「员工」 preset by default.

4. **Worker delivery.** The worker delivers according to the order and `员工资料\AGENTS.md` (员1–员10); when done it reports with `report_result` (or a single `kind:'session'` `dispatch` message "环节 {id} 完成").

5. **Acceptance and automatic evidence.** With automated acceptance enabled (next section), the backend runs the sealed checklist, stores evidence, and generates the six-part automatic receipt. The controller checks change scope and hashes, spot-checks by risk, and makes the final `pass` / `reject` judgment. Without automated acceptance, the controller can still run commands manually.

6. **Books and handoff.** Project state is written only through `记账.py`: use `记账.py show` to inspect, `--help` for all subcommands, `set-evidence` to register evidence, and `set-state` / `reject` to record results. When context nears full, run `/handoff` or call `handoff({ 确认: "交接" })`: the plugin refreshes the brief, writes `账本\接班卡.md` and `账本\交班纪要.md`, opens a new controller window, and stops the old one.

## Automated acceptance and safe defaults

**Automated acceptance is off by default in release builds.** The `dsh-dispatch.config.acceptance` block in the release `cordis.patch.yml` defaults to:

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

- `mode`: `off` (default; no watchers/timers and no external store writes), `shadow` (observe only, seal evidence and run checks in an isolated copy, write evidence and machine suggestions without changing the ledger), `enforce` (use explicit switches to move stages to awaiting acceptance or make machine verdicts). Missing or invalid configuration (unknown mode/field, wrong type) fails closed to `off` and writes a `config-invalid` log line.
- `notify`: when `true`, at most one "automated acceptance run" notification per enforce run is sent to the current controller.
- `autoPending`: only when `enforce` and explicitly `true` may stages with complete evidence and six-part automatic receipts move from "sent / in progress" to "awaiting acceptance".
- `autoVerdict`: only `enforce` + `autoPending: true` + a non-empty matching sealed `rulesRevision` can ever automatically `pass` / `reject`; **off by default, not enabled by the release package, and recommended to stay off**. The final verdict is made by the controller from the automatic evidence.
- `rulesRevision`: rule revision identifier sealed at dispatch time (opaque string, at most 200 chars); when empty, automatic verdicts are never allowed.

Automated acceptance and manual verdict follow the controller prompt (工1): workers do not write acceptance self-check scripts or six-part receipts by hand; the product's own regression tests are unchanged; the controller reads backend automatic evidence and six-part automatic receipts and makes the final human verdict. This file only lists switches and defaults.

**How to enable explicitly**: edit `acceptance` in the installed copy's `cordis.patch.yml` (for example, only move to awaiting acceptance: `mode: 'enforce'`, `notify: true`, `autoPending: true`, `autoVerdict: false`, `rulesRevision: ''`) and restart the host. When `storeDir` / `stopFile` are empty they are derived from `DSH_HOME` (the store must be outside the project root). Placing a stop file at `stopFile` hot-stops running automated acceptance. Automation writes only through the injected `记账.py`; it does not clear debts, change requirements/rules, or confirm goals, and it always leaves high-risk, uncertain, timed-out, evidence-missing, hash/seal-mismatched, or candidate-changed cases to a human.

## Configuration and permission boundaries

- **Settings file**: `<DSH_HOME>\storages\超级智能体-设置.json` (a compatibility name; do not rename it). Main keys: `hideWorkerRows`, `fullAutopilot`, `notifyOnWorkerIdle`, `handoffAtContextPercent` (0 = off, or 30/40/50/60/70/80; recommended 50%), `allowParallelDispatch` (legacy compatibility mirror generated by explicit capacity writes; not shown as its own control), `maxRunningWindows` (execution capacity 1–8; fresh installs default to 1; for legacy files without `capacityVersion`: old switch on + missing limit=6, valid limit=that value, old switch off/missing or invalid limit=1+notice; new format `capacityVersion:2` only accepts a valid 1–8 value), `receiptBatchSize` (max receipts per controller inbox batch, 1–4, default 2; internal tuning), `allowWorkerSkills` (default false), `gitEnabled` / `gitManagedPaths` / `gitMode` / `gitAutoPush` (defaults false / [] / acceptance / false), and the three worker default model keys `defaultProvider` / `defaultModel` / `defaultReasoningEffort`. The settings page validates and saves values; only an explicit capacity write generates `capacityVersion:2` and upgrades a legacy file; reads never write the legacy file. Some settings note that they take effect after a host restart.
- **Project registry**: `<DSH_HOME>\storages\指挥项目.json`, each entry `{名,根,账本}`. Every component resolves the project root and ledger from the entry matching the session cwd; there is no fixed-path fallback.
- **Unified working rules**: every controller turn includes the working-rules block (13 lines by default; sole authority in `lib\switch\settings-section.js`), the controller-only rules section, and the role tool quick reference; the full-autopilot switch also selects the round rules in 工4 and in the authorization/stop lines: on continues with actionable items in the same round while keeping the stop points, off stops after dispatching or accepting the current batch; plugin adaptation reminders appear only when adaptation is needed or the contract is out of range; other windows do not load controller rules or the controller quick reference. The recommended automatic handoff threshold is 50%.
- **Dispatch entry**: `dsh-dispatch.config.dispatchEvent` in the root `cordis.patch.yml` defaults to `true`, registering `dispatch_stage` as the entry for new orders; with `dispatchEvent:false`, `dispatch_stage` is off and the flow is `记账.py reserve-stage` + `dispatch`. `acceptEvent` / `goalEvent` remain `false` by default; worker/explorer/discussion presets deny `dispatch_stage`, and execution allows only the current project controller.
- **Requirement registration**: long-lived requirements use `账本\要求.json` (R IDs) as the authority; registration, edit, deactivate and restore rules are in controller prompt 工5 and `记账.py --help`.
- **Evidence registration**: post-acceptance evidence registration is in controller prompt 工1 and `记账.py set-evidence --help`.
- **Rounds and dispatch**: instruction, receipt, and takeover rounds plus stop points are in controller prompt 工4; actionable items come only from ledger facts (pending plans, explicitly unfinished steps in an active goal's acceptance criteria, and uncleared follow-up items that can start directly); the receipt inbox batches up to `receiptBatchSize` (default 2, 1–4) and delivers the next batch automatically when the controller is idle; implementation details are in `lib\dispatch\README.md`.
- **Plugin adaptation reminder**: when a controller window shows 〔多智能体工作台｜插件适配提醒〕 with 「是否需要适配：是」 or an out-of-range project contract, the controller must handle it this turn, not ignore it. If project rules or scripts must change, list the files and commands for user confirmation first, then follow [更新指南 (update guide)](更新指南.md) and register with `记账.py set-adapter`. "Unregistered" does not mean "no adaptation needed"; the reminder repeats every turn until adapted and registered.
- **Controller receipt inbox**: receipt-type messages to a project controller enter a persistent per-controller queue at `<DSH_HOME>\storages\总控回执收件箱.json` (atomic writes, restored after restart) and are combined into one message per batch according to `receiptBatchSize`. Delivery is paused while the controller is running and resumes when it becomes idle. Failed deliveries stay queued and are retried up to 3 times with logs; stale receipts/notifications for terminal stages are dropped and logged. Messages that contain no `回执.md` path (`no-receipt-file`) are skipped under the no-self-check policy and only recorded as `receipt-skipped`.
- **Worker, discussion, controller, and normal windows**: the worker preset statically removes controller and Git tools; the controller preset keeps only the controller tool surface and removes other host global tools by an exact-name allowlist (`lib\presets\lib\orchestrator-tools.js`); worker and read-only investigator rules are in `员工资料\AGENTS.md` (员1–员10、探1–探8); tool usage is in the injected role quick reference (`lib\common\工具速查.js`); role permissions are implemented in `lib\common\window-identity.js` and each module README. A discussion window is additionally allowed to write only `总控\成品\商讨-<主题>\成品\*.md` plan documents, while other protected paths remain denied.
- **Permission boundaries**: the plugin broadens no window's tool permissions and does not modify other plugins. Each rule has one authority: shared rules in project-root `AGENTS.md`, controller-only rules and unified working rules injected for the controller identity, worker/investigator rules in `员工资料\AGENTS.md`, long-lived requirements in `账本\要求.json`, order judgment criteria only in the controller prompt; other documents only reference them.
- **Data and logs**: dispatch log `<DSH_HOME>\logs\指挥-投递.jsonl`, handoff log `<DSH_HOME>\logs\交接-投放.jsonl`, worker preset tool-gate log `<DSH_HOME>\logs\preset-deny-tools.log`, controller allowlist gate log `<DSH_HOME>\logs\orchestrator-tools.log`, discussion link table `<DSH_HOME>\storages\discuss-links.json`, automated acceptance external store `<DSH_HOME>\acceptance\`; project facts live under `<project root>\账本\`.
- **Ledger and rollback**: `账本.json`, `挂账.json`, `决策.json`, and other ledger data are written only through `记账.py`; backups go under `账本\备份\`. Git makes acceptance-point commits only, never pushes, never creates remotes, and never changes global configuration; on rollback, files newly created outside the baseline are moved into the stage's `待删除\` folder instead of being deleted.
- **Upgrade and uninstall**: to upgrade, run `安装.ps1` from the new package and restart; on the project side, follow [更新指南 (update guide)](更新指南.md) to align scripts and register adaptation with `记账.py set-adapter`. To uninstall, run `安装\卸载.ps1` (or add `-KeepPluginFiles` to disable only); ledgers and sessions are kept.

## Compatibility and contract

- Current plugin version **1.7.2**; compatible contract `current = 1`, `minSupported = 1`, supported contracts `[1, 1]`. The sole source of contract declarations is `dsh.contract` in the package's `package.json`.
- Ledger scripts require Python 3.8+; the six scripts and two rule templates must live in the same directory (`init-project` places them all at once). The plugin itself only relies on the host-provided Node.js 20+ and DSH interfaces.
- See [更新指南 (update guide)](更新指南.md) for the upgrade guide and version table, and [更新说明 (release notes)](更新说明.md) for changes per version.
- Within contract 1 only backward-compatible additions are made. Projects record their adapted contract in `账本\插件适配.json`, written only by the project controller via `记账.py set-adapter` (`show-adapter` is read-only).

## FAQ

**After installation, plugin management does not list `@peiqi000/agentdesk`.** For the npm registry install, confirm that both `dependencies` and `dsh.profile.bundles` in the profile contain `@peiqi000/agentdesk` and that dependencies were reinstalled in the profile directory. For the offline install, check that both `<DSH_HOME>\plugins\agentdesk\package.json` and `<DSH_HOME>\profiles\<profile>\node_modules\@peiqi000\agentdesk` exist. If the link is missing, rerun `安装.ps1`; if it still fails, run `pnpm install` in the profile directory or install with `-RunPnpmInstall`. Then check the latest log under `<DSH_HOME>\logs\`.

**Clicking 「指挥」 does not make me the controller.** Takeover requires confirmation and a session cwd that matches a project root in the project registry. If unregistered, run `记账.py init-project` first or add the project to `指挥项目.json`.

**A worker window's `dispatch` call is rejected.** Workers and read-only investigators may only send a single `kind:'session'` message to their project controller; they cannot open new windows, send batches, or include `goalId`. Opening windows and dispatching require controller identity.

**Automated acceptance is not running.** Release builds default to `mode: 'off'`. Confirm the installed copy's `cordis.patch.yml` sets `mode` to `shadow` or `enforce` and restart the host, that `storeDir` is outside the project root, and that no `acceptance.stop` stop file exists. `autoVerdict` defaults to off.

**Skill authorization does not work.** `allowWorkerSkills` defaults to `false`. Only after enabling it may the controller include `skills` in a `dispatch` target, and every name must be in the package allowlist `lib\presets\技能\<name>\SKILL.md` (currently `word-doc`).

**Git tools are rejected.** Git management in the settings page is off by default. After enabling, candidate directories are detected automatically; just tick them, no manual typing (the advanced area allows optional manual entry as a fallback). Complete the first baseline, which the controller still confirms; `gitMode` only accepts `acceptance`, and nothing is ever pushed.

**The discussion window will not open or cannot find its link table.** The link table defaults to `<DSH_HOME>\storages\discuss-links.json` and is created on first use. If that directory is not writable, check permissions.

**Ledger scripts will not run.** Python 3.8+ is required; make sure the scripts and rule templates in `安装\账本\` are together, and use `记账.py init-project --root "<project root>"` for a new project to place them all at once.

## Documentation index

| Document | Contents |
| --- | --- |
| [README.md](README.md) | 中文主文档 (Chinese documentation) |
| [更新说明.md](更新说明.md) | Changes per version, affected project files, contract range, and rollback notes |
| [更新指南.md](更新指南.md) | Version table, contract chapters, upgrade and adaptation steps, verification commands, rollback, and packaging gates |
| [安装说明](安装/安装说明.md) | Installation, upgrade, uninstall, self-check, automated acceptance settings, ledger scripts, and package contents |
| [第三方声明](THIRD_PARTY_NOTICES.md) | Sources, licenses, and copyright notices for the embedded price table/pricing rules and cold-session scan ideas |
| [自动验收说明](lib/acceptance/README-自动验收.md) | Enforce state machine, switches, notifications, and boundaries |
| [影子接入说明](lib/acceptance/README-影子接入.md) | Shadow/enforce attachment points, configuration items, and external store layout |
| [自动验收 v2 内核](lib/acceptance/README-v2.md) | Acceptance kernel interfaces, evidence, mutation, and rendering |
| [指挥开关与设置细节](lib/switch/docs/DETAIL.md) | Control switch, settings injection, unified working rules, and settings page |
| [派活说明](lib/dispatch/README.md) | The `dispatch` tool, skill authorization, goal attachment, and delivery details |
| [交接说明](lib/handoff/README.md) | Handoff flow, handoff card, notes, lock, and fallbacks |
| [Git 验收点说明](lib/git/README.md) | Acceptance-point commits, path-scoped rollback, read-only summary, and record format |
| [派发事件与短回执](lib/dispatch/派发事件与短回执.md) | Synthetic events, short receipts, and dispatch conventions |
| [word-doc 技能](lib/presets/技能/word-doc/SKILL.md) | Bundled skill word-doc (Word generation and reading) |

## License

Released under the [MIT License](LICENSE). Copyright (c) AgentDesk contributors.

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party notices.
