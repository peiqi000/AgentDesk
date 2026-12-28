# AgentDesk

English | [简体中文](README.md)

> Let one session act as the **controller** and several sessions act as **workers**: the controller dispatches orders, workers deliver against them, the backend runs checks, stores evidence and generates automatic receipts, the controller reviews and keeps the books, and when context fills up a one-step handoff passes control to the next controller.

AgentDesk is a multi-agent collaboration plugin for DeepSeek Harness (DSH). Install this one package and only one entry, `@local/dsh-command-deck`, appears in plugin management. Dispatching, handoff, the control switch, worker presets, the board, discussion, and Git acceptance checkpoints all live inside it; disabling the package turns all seven off together.

## Why AgentDesk

- **Clear division of labor**: one controller owns goals, task breakdown, and the final decision; multiple workers deliver in parallel in independent sessions. Workers get a statically trimmed tool surface and cannot dispatch work themselves.
- **Ledger-backed records**: project state is written only through `记账.py`, with a backup before every change, atomic replacement, and read-back afterwards. Orders, receipts, acceptance results, and long-lived requirements are all traceable.
- **Automatic evidence**: an order can seal a checklist (`dsh-checks`); the backend runs it, stores evidence externally, and produces a six-part automatic receipt. The controller reviews that evidence instead of relying on self-reported results.
- **Safe defaults**: automated acceptance is off by default in release builds; the plugin does not broaden any window's tool permissions, does not push to Git, and does not change project rules or ledgers automatically.
- **Handoff without gaps**: when context nears the threshold, the plugin refreshes the brief, writes a handoff card and handoff notes, opens a new controller window, and records the new controller in the ledger.

## Seven capabilities

| Module | What it does | How to use it |
| --- | --- | --- |
| Control switch (`p9-input-switch`) | Takes over the current session as the project controller, toggles the controller state for this session, and provides the persistent settings page (execution capacity, automatic handoff threshold, worker skill authorization, Git management, etc.) | Click the 「指挥」 button to the left of the composer; confirm takeover and this session becomes the controller |
| Dispatch (`dsh-dispatch`) | The single send tool `dispatch`: `kind:'new'` opens a window and sends the first message, `kind:'session'` messages an existing session; also provides the worker checkpoint tool `report_progress` and optional automated acceptance v2 | The controller calls `dispatch` in a session; a target may include `skills` (when enabled in settings) to authorize installed skills for that dispatch |
| Handoff (`dsh-handoff`) | Refreshes the brief, writes the handoff card and notes, opens a new controller window, records the new `sessionId` in the ledger, and asks the old controller to stop accepting work; includes a 5-minute lock | The controller calls `handoff({ 确认: "交接" })` or runs `/handoff [batch] [note]` |
| Worker preset (`preset-worker`) | The 「员工」 (Worker) preset: file read/write and search, commands, jobs, web, browser, images, todo, planning, compaction, document, `dispatch`, `report_progress`; controller and Git tools are removed | Choose the 「员工」 preset when opening a worker window; workers may only send a single `kind:'session'` message back to their project's controller |
| Board (`dsh-board`) | A 「看板」 button in the session title row shows the project panorama, stage progress, open debts, requirements, goals, and a read-only Git summary; the panorama includes the goal map, all stages, long-lived requirements, pending items, decision log, recap & activity, the read-only plan tree (timeline layered by goal), and usage & cost (Token and cost totals for the current project, split into stages, controller, and unassigned sessions, with per-session details and session jump) | Click 「看板」 in the session title row; the panorama can be filtered by all goals, one goal, or one task, and the left navigation switches to the plan tree and usage view |
| Discussion (`dsh-discuss` + `preset-discuss`) | The 「商讨」 preset and the discussion window under the session row's 「⋯」 menu: starts with the project status card, reads the source session on demand, produces conclusions only, and posts them back after confirmation | Open it from the 「⋯」 menu or create a session with the 「商讨」 preset |
| Git checkpoints (`dsh-git`) | Controller-only `git_status` / `git_begin` / `git_accept` / `git_rollback`: commits only accepted stage files and supports path-scoped rollback | Enable Git management in settings and confirm repository initialization/first baseline; off by default, never pushes |

Automated acceptance v2 is part of the dispatch module and is off by default; see "Automated acceptance and safe defaults" below.

## How it works

| Role or part | Responsibility |
| --- | --- |
| Controller | After taking over a project, writes orders and dispatches them with `dispatch`. Each order states the goal, boundaries, acceptance criteria, and a sealed `dsh-checks` checklist. The controller reads automatic evidence and receipts and makes the final `pass` / `reject` judgment |
| Worker | Works in an independent session and delivers only product code, the product's own regression tests, and documents requested by the order; does not touch other directories or the real ledger; sends a short "环节 {id} 完成" message when done |
| Ledger | `<project root>\账本\` stores state, open debts, decisions, requirements, goals, and evidence. Only `记账.py` writes it, with a backup before each change and rollback on bad values |
| Acceptance | When a worker window goes idle, the backend runs the sealed checklist, stores evidence externally, and generates the six-part automatic receipt. The controller checks root cause, change scope, and hashes, spot-checks by risk, and makes the final judgment |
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
| Network | Not needed for installation | The installer copies files and creates a link locally; only the fallback `-RunPnpmInstall` flag goes online |

### Install from a release zip (recommended)

1. Extract the release zip to any directory, for example `<extract dir>\AgentDesk`, and confirm this level contains `package.json`, `cordis.patch.yml`, `README.md`, `README.en.md`, `LICENSE`, `更新说明.md`, `更新指南.md`, `lib\`, `locale\`, and `安装\`.
2. Open PowerShell in `<extract dir>\AgentDesk\安装\` and run:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\安装.ps1
   ```

   The script backs up the profile manifest, adds this package to `dependencies` and `dsh.profile.bundles`, copies the plugin to `<DSH_HOME>\plugins\dsh-command-deck`, creates a link under the profile's `node_modules\@local\`, and creates `员工资料\` under the project root. Common arguments: `-DshHome "<DSH data dir>"`, `-Profile "<profile name>"`, `-ProjectRoot "<project root>"`, `-Force` (back up first when the plugin directory is a link). `DSH_HOME` defaults to `%USERPROFILE%\.dsh-new`.
3. Restart the host.
4. Self-check: Settings → Plugins shows `@local/dsh-command-deck` and it is enabled; the settings page has an 「多智能体工作台」 section; the preset list contains 「员工」 and 「商讨」; a controller window shows the 「指挥」 button left of the composer; the session row's 「⋯」 menu contains 「商讨」.

You can also install with the host tool `plugin_manager(action="install_bundle", target="<extract dir>\AgentDesk")` (run `remove_bundle` first if already installed). Full arguments, rollback, and uninstall instructions are in [安装说明 (installation guide)](安装/安装说明.md).

## Five-minute quick start

Run these commands from the project root. Replace placeholders with your own values: `<extract dir>`, `<DSH_HOME>`, `<project root>`, `<project name>`.

1. **Register the project and initialize the ledger** (idempotent for a new project):

   ```powershell
   python "<extract dir>\AgentDesk\安装\账本\记账.py" init-project --root "<project root>" --name "<project name>"
   ```

   It creates `账本.json`, `挂账.json`, `决策.json`, `指挥开关.json`, and the ledger scripts under `<project root>\账本\`, writes or appends the shared-rules block in the project-root `AGENTS.md` (controller-only rules are injected by the plugin for the controller identity and are not in the root rules), creates `员工资料\AGENTS.md` (existing content is not overwritten) and `员工资料\.dsh-root`, and registers the project in `<DSH_HOME>\storages\指挥项目.json`.

2. **Open a controller window and take over.** Create or open a session under the project root and click 「指挥」 to the left of the composer, then confirm. This session becomes the project controller. Adjust 「完全接管」 and 「执行容量」 in the settings page (`maxRunningWindows` accepts whole numbers 1–8; 1=serial; fresh installs default to 1; legacy files follow the shared compatibility resolver). Normal dispatch and event dispatch share one capacity pool; tickets touching the same file/folder or uncertain cases queue.

3. **Dispatch orders.** The controller uses `dispatch`: `kind:'new'` opens a worker window and sends the first order (a target may include `goalId` for a formal goal and `skills` when skill authorization is enabled). The order states goal, boundaries, acceptance criteria, and the sealed `dsh-checks` checklist. Worker windows use the 「员工」 preset by default.

4. **Worker delivery.** The worker delivers only product code, the product's own regression tests, and documents requested by the order; it does not touch other directories or the real ledger. When done, it sends only a single `kind:'session'` message "环节 {id} 完成" to the project controller via `dispatch`.

5. **Acceptance and automatic evidence.** With automated acceptance enabled (next section), the backend runs the sealed checklist, stores evidence, and generates the six-part automatic receipt. The controller checks root cause, change scope, and hashes, spot-checks by risk, and makes the final `pass` / `reject` judgment. Without automated acceptance, the controller can still run commands manually.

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

Automated acceptance and manual verdict: workers no longer write acceptance self-check scripts or six-part receipts by hand; the product's own regression tests are unchanged. The controller reads the backend automatic evidence and six-part automatic receipts (expected value, actual value, commands, evidence hashes), checks root cause, high risk and soft judgments, then spot-checks key hard metrics by risk. When evidence or receipts are missing, hashes or seals mismatch, checks fail / are incomplete / time out / exceed output limits / return needs_human, candidates change, or soft judgment is involved, re-run, independently recompute, or recompute the full set and hand the decision to the controller. Ordinary orders no longer write a separate full independent recomputation script; the final verdict is still made by the controller.

**How to enable explicitly**: edit `acceptance` in the installed copy's `cordis.patch.yml` (for example, only move to awaiting acceptance: `mode: 'enforce'`, `notify: true`, `autoPending: true`, `autoVerdict: false`, `rulesRevision: ''`) and restart the host. When `storeDir` / `stopFile` are empty they are derived from `DSH_HOME` (the store must be outside the project root). Placing a stop file at `stopFile` hot-stops running automated acceptance. Automation writes only through the injected `记账.py`; it does not clear debts, change requirements/rules, or confirm goals, and it always leaves high-risk, uncertain, timed-out, evidence-missing, hash/seal-mismatched, or candidate-changed cases to a human.

## Configuration and permission boundaries

- **Settings file**: `<DSH_HOME>\storages\超级智能体-设置.json` (a compatibility name; do not rename it). Main keys: `hideWorkerRows`, `fullAutopilot`, `notifyOnWorkerIdle`, `handoffAtContextPercent` (0 = off, or 30/40/50/60/70/80; recommended 50%), `allowParallelDispatch` (legacy compatibility mirror generated by explicit capacity writes; not shown as its own control), `maxRunningWindows` (execution capacity 1–8; fresh installs default to 1; for legacy files without `capacityVersion`: old switch on + missing limit=6, valid limit=that value, old switch off/missing or invalid limit=1+notice; new format `capacityVersion:2` only accepts a valid 1–8 value), `receiptBatchSize` (max receipts per controller inbox batch, 1–4, default 2; internal tuning), `allowWorkerSkills` (default false), `gitEnabled` / `gitManagedPaths` / `gitMode` / `gitAutoPush` (defaults false / [] / acceptance / false), and the three worker default model keys `defaultProvider` / `defaultModel` / `defaultReasoningEffort`. The settings page validates and saves values; only an explicit capacity write generates `capacityVersion:2` and upgrades a legacy file; reads never write the legacy file. Some settings note that they take effect after a host restart.
- **Project registry**: `<DSH_HOME>\storages\指挥项目.json`, each entry `{名,根,账本}`. Every component resolves the project root and ledger from the entry matching the session cwd; there is no fixed-path fallback.
- **Unified working rules**: every controller turn includes a working-rules block in the system prompt (13 lines by default) covering graded acceptance, risk triggers, evidence registration, quick triage and read-only investigation, checkpoint policy, dispatch-then-stop, requirement registration, and short receipts; plugin adaptation reminders appear only when adaptation is needed or the contract is out of range. Controller windows also receive a controller-only rules section injected for the controller identity (this session equals ledger `总控.sessionId`): authorization, one round at a time, goal and task authorization, handoff and pending items, and reporting; other windows do not load it. The recommended automatic handoff threshold is 50%. Checkpoints are for users to inspect on the board/handoff package on demand; the controller does not track, chase, or poll them, and never uses their presence or age as a basis for acceptance or dispatch.
- **Requirement registration**: when the user states a long-lived requirement, preference, restriction, or change of mind in this window, the controller immediately records it in `账本\要求.json` via `记账.py add-requirement`, including the requirement, strength (required/should/may), and cost, and explicitly supplies `--适用类型 全局 / 目标 / 任务`; use `set-requirement` to change or deactivate and `list-requirements` to view. This rule is present every turn, independent of whether `要求.json` exists, and takes effect after a host restart.
- **Evidence registration**: after every acceptance, register the stage's order, receipt, and acceptance verdict with `记账.py set-evidence`; the verdict may be a project-relative path or `决策:D#`. Only the project controller may supply `--by` explicitly; never back-fill or guess unwritten evidence.
- **Dispatch then stop**: after dispatching an order the controller ends the turn and does not wait for receipts, poll, or sleep. Worker receipts are delivered in batches by the controller receipt inbox (up to `receiptBatchSize` per batch, default 2). The controller accepts only the current batch in each turn, in arrival order, and ends the turn once the batch is done; remaining receipts are delivered as the next batch by the plugin when the controller becomes idle.
- **Plugin adaptation reminder**: when a controller window shows 〔多智能体工作台｜插件适配提醒〕 with 「是否需要适配：是」 or an out-of-range project contract, the controller must handle it this turn, not ignore it. If project rules or scripts must change, list the files and commands for user confirmation first, then follow [更新指南 (update guide)](更新指南.md) and register with `记账.py set-adapter`. "Unregistered" does not mean "no adaptation needed"; the reminder repeats every turn until adapted and registered.
- **Controller receipt inbox**: receipt-type messages to a project controller enter a persistent per-controller queue at `<DSH_HOME>\storages\总控回执收件箱.json` (atomic writes, restored after restart) and are combined into one message per batch according to `receiptBatchSize`. Delivery is paused while the controller is running and resumes when it becomes idle. Failed deliveries stay queued and are retried up to 3 times with logs; stale receipts/notifications for terminal stages are dropped and logged. Messages that contain no `回执.md` path (`no-receipt-file`) are skipped under the no-self-check policy and only recorded as `receipt-skipped`.
- **Worker, discussion, and normal windows**: the worker preset statically removes controller and Git tools. `dispatch` is guarded by direction: workers and read-only investigators may only send a single `kind:'session'` message to their project controller. Discussion windows read the source session only and post conclusions back after confirmation. Normal windows keep the read-only panorama and board.
- **Permission boundaries**: the plugin broadens no window's tool permissions and does not modify other plugins. Worker and read-only investigator rules come from the `AGENTS.md` in the worker session's cwd (`员工资料\AGENTS.md`); the project-root `AGENTS.md` keeps only rules shared by all windows (role identification, worker pointer, file locations, meta-rules). Controller-only rules are injected into the system prompt by the plugin for the controller identity (this session equals ledger `总控.sessionId`); other windows do not load them. Requirements and conventions are still injected by audience; each rule has one authoritative source and is not copied.
- **Data and logs**: dispatch log `<DSH_HOME>\logs\指挥-投递.jsonl`, handoff log `<DSH_HOME>\logs\交接-投放.jsonl`, worker preset tool-gate log `<DSH_HOME>\logs\preset-deny-tools.log`, discussion link table `<DSH_HOME>\storages\discuss-links.json`, automated acceptance external store `<DSH_HOME>\acceptance\`; project facts live under `<project root>\账本\`.
- **Ledger and rollback**: `账本.json`, `挂账.json`, `决策.json`, and other ledger data are written only through `记账.py`; backups go under `账本\备份\`. Git makes acceptance-point commits only, never pushes, never creates remotes, and never changes global configuration; on rollback, files newly created outside the baseline are moved into the stage's `待删除\` folder instead of being deleted.
- **Upgrade and uninstall**: to upgrade, run `安装.ps1` from the new package and restart; on the project side, follow [更新指南 (update guide)](更新指南.md) to align scripts and register adaptation with `记账.py set-adapter`. To uninstall, run `安装\卸载.ps1` (or add `-KeepPluginFiles` to disable only); ledgers and sessions are kept.

## Compatibility and contract

- Current plugin version **1.6.0**; compatible contract `current = 1`, `minSupported = 1`, supported contracts `[1, 1]`. The sole source of contract declarations is `dsh.contract` in the package's `package.json`.
- Ledger scripts require Python 3.8+; the six scripts and two rule templates must live in the same directory (`init-project` places them all at once). The plugin itself only relies on the host-provided Node.js 20+ and DSH interfaces.
- See [更新指南 (update guide)](更新指南.md) for the upgrade guide and version table, and [更新说明 (release notes)](更新说明.md) for changes per version.
- Within contract 1 only backward-compatible additions are made. Projects record their adapted contract in `账本\插件适配.json`, written only by the project controller via `记账.py set-adapter` (`show-adapter` is read-only).

## FAQ

**After installation, plugin management does not list `@local/dsh-command-deck`.** Check that both `<DSH_HOME>\plugins\dsh-command-deck\package.json` and `<DSH_HOME>\profiles\<profile>\node_modules\@local\dsh-command-deck` exist. If the link is missing, rerun `安装.ps1`; if it still fails, run `pnpm install` in the profile directory or install with `-RunPnpmInstall`. Then check the latest log under `<DSH_HOME>\logs\`.

**Clicking 「指挥」 does not make me the controller.** Takeover requires confirmation and a session cwd that matches a project root in the project registry. If unregistered, run `记账.py init-project` first or add the project to `指挥项目.json`.

**A worker window's `dispatch` call is rejected.** Workers and read-only investigators may only send a single `kind:'session'` message to their project controller; they cannot open new windows, send batches, or include `goalId`. Opening windows and dispatching require controller identity.

**Automated acceptance is not running.** Release builds default to `mode: 'off'`. Confirm the installed copy's `cordis.patch.yml` sets `mode` to `shadow` or `enforce` and restart the host, that `storeDir` is outside the project root, and that no `acceptance.stop` stop file exists. `autoVerdict` defaults to off.

**Skill authorization does not work.** `allowWorkerSkills` defaults to `false`. Only after enabling it may the controller include `skills` in a `dispatch` target, and every name must be in the package allowlist `lib\presets\技能\<name>\SKILL.md` (currently `word-doc`).

**Git tools are rejected.** Git management in the settings page is off by default. After enabling, configure project-relative managed paths and complete the first baseline; `gitMode` only accepts `acceptance`, and nothing is ever pushed.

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
