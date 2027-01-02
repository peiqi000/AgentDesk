/**
 * @local/dsh-dispatch — 指挥（Host 半侧）
 *
 * Host 插件：向模型注册唯一发送工具 dispatch 与检查点工具 report_progress。
 * dispatch 一次调用并发投出一批目标，逐条返回结果：
 * - kind:'new'：建会话 → 定模型 → 命名 → 投递 → 删任务；可带 goalId / newChildGoal 挂目标。
 * - kind:'session'：向已有会话投一条指令（可唤醒不活跃会话）；在册员工/只读探查只能恰好一项给本项目总控发回执。
 *   员工的 sessionId 只校验调用形状，收件人每次按当前账本解析为项目总控（P212）；与收工自动回执共用 guard.js 的 resolveReceiptRoute()。
 *
 * 投递通道：同一条 create → 投递 → finally delete 流程。
 * - followup（原路径）：create → schedule.run → delete；目标空闲时立刻开新一轮。
 * - steer：目标正在跑一轮且本进程能拿到活 Agent 与 steer 方法时，create → agent.steer → delete；宿主下一步 preStep 即取走。
 * 判不出目标状态、不在本进程、无 steer、或 steer 抛错时退回 followup 并记原因；两条路都不丢消息。
 * steer 后必须等 sessions.flush 确认落盘：未确认先撤回目标 inbox 里那条再改投 followup；
 * 撤不回返回可见失败（code=steer_delivery_uncertain），不改投、不劝调用方重投。失败原样返回宿主错误，不抛异常、不改写 message；日志每行带 via。
 *
 * 必须保证：
 * - 执行前统一过 guard.js（总开关 → 工程目录 → 总控身份），被拒只记一行 rejected 日志，不投递、不开窗、不动账本。
 * - 路径一律运行期推导：DSH_HOME（缺省 ~/.dsh-new）→ 登记表命中项目 → 该项目 账本 / 设置；不写死机器绝对路径。
 * - 开窗成功后把新会话写进 账本\指挥开关.json 的「会话」与「继承」（自动继承，P77），并按标题自动登记环节（P80）。
 * - 开窗在调用方没传 preset 时带 config.defaultPreset（缺省 worker）；taskType=只读探查 时用 explorer（P296）。
 *   预设缺失现行口径（P284/P296）：权限边界预设（worker* / explorer / discuss / cordis / chat / minimal / ptc / 未知预设）缺失阻断、不摘预设降级；
 *   仅 FALLBACK_ALLOWED_PRESETS 显式白名单内的偏好预设允许摘预设重开一次；
 *   已建窗异常不重开第二窗，返回 preset_unavailable / session_pending_cleanup 等。
 * - 模型三元组（P124）：provider 与 model 必须成对；调用方没传的字段取设置文件员工默认（defaultProvider/defaultModel/defaultReasoningEffort），
 *   仍为空就交给宿主默认；全程不碰全局默认模型。
 * - 排队与并发（P138）：所有 kind:'new' 先占进程容量槽（设置 maxRunningWindows 经 lib/common/容量设置.js 统一解析，含旧兼容开关 P301）；
 *   超上限的项进进程内队列并回 {ok:true,queued:true,ticketId,position}，槽空按先进先出依次执行，执行结果写 指挥-投递.jsonl；
 *   排队超时标 skipped；队列是进程内单例，lib\switch 的 op=queue 读同一对象。
 * - 技能授权（P207）：仅本项目总控调用且设置 allowWorkerSkills=true 时生效；按已安装技能名现扫白名单；
 *   未知名字、非法类型、开关关闭或非总控带 skills 在建会话/占槽/投递/写日志前整批拒绝、零副作用；
 *   通过后只在该次投递正文末尾追加〔技能授权｜本次有效〕（名字 + SKILL.md 绝对路径），不预装内容、不新增工具、不改权限。
 *
 * 自动回执与收工（P43/P73/P77/P82/P104/P149/P153/P247/P212）：
 * 本插件不再注册任何命令（P43）；接管只走输入框指挥开关 /api/p9-switch，身份只看账本 总控.sessionId。
 * 员工窗是独立会话，跑完宿主不通知总控：监听 agent/status，员工窗由 running 转 idle 时替它给本项目总控发〔自动回执·无需回复〕。
 * 五条同时成立才发：员工窗（预设 worker 或账本 环节[].员工窗口，两条任一成立，P77）、本进程见过 running、
 * 同窗 10 分钟一次（节流命中记 receipt-skipped reason=throttled）、收件人按当前账本实时解析（P104/P212）、总开关开（关着记 reason=master-switch）。
 * P247 免自检新口径：末条助手消息识别不到 回执.md 路径时不投递，只记 receipt-skipped reason=no-receipt-file（收工提醒与收工事件照常先记）。
 * 投递正文五行：环节（会话标题）/ 会话 id / 来源（预设 worker 或 账本员工窗）/ 回执路径 / 末条助手消息前 80 字；走与 kind:'session' 同一条 deliver()。
 * 通知失败只落日志，不影响员工收工，也不把异常抛回宿主事件。
 * 收工同时记进程内环形缓冲（最多 50 条，含 project，P82/P149）与 `<DSH_HOME>\logs\收工事件.jsonl`（P153）；
 * 两样同源，写日志失败只在 stderr 告警。/api/p9-worker-idle 只读路由只在宿主提供 webServer 时注册（P74 同一挂载门槛），无 webServer 一条额外路由都不注册。
 * 员工窗进入 running 时向同目录 `开工事件.jsonl` 追加一行（P32），看板据此压过旧收工、按在跑显示。
 * 投递收口（P104）：前缀按方向（回总控用〔员工回执｜来自 …〕，总控外发用〔系统投递｜来自 总控〕）；
 * 跨项目按 环节[].员工窗口 登记的项目找总控；删任务失败返回 cleanupFailed:true。
 */

import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { identityError, readFlowEvent, runAcceptStage, runDispatchStage, runGoalEvent, syncCapacityEventHolds } from './flow.js';
import { COMPLETION_GATE_ACTOR, createCompletionGate, createRegistryLedgerReader } from './completion-gate.js';
import { validateGoalForDispatch, GOAL_DEPTH_FIELD, GOAL_DEPTH_DEFAULT, GOAL_DEPTH_MAX } from './goal.js';
import {
  createReceiptService,
  employeeCompletionOf,
  receiptLabelOf,
  setReceiptService,
} from './receipt.js';
import { createAcceptanceShadow, precheckDispatchOrder } from '../acceptance/shadow-engine.mjs';
import { ACCEPTANCE_SUMMARY_MAX_CHARS } from '../acceptance/acceptance-summary.mjs';
import { evaluateProjectContractGate } from '../switch/plugin-contract.js';
import {
  DEFAULT_REGISTRY_FILE,
  controlFiles,
  controlProject,
  dshHome,
  employeeMemoryViolation,
  employeeToolViolation,
  employeeWriteViolation,
  evaluateGuard,
  markInherited,
  masterSwitchOff,
  matchProject,
  normalizeProgressInput,
  progressCandidateStages,
  readJsonFile,
  readOrchestrator,
  readRegistry,
  resolveReceiptRoute,
  takeCwd,
  takeSessionId,
} from './guard.js';
import {
  FALLBACK_ALLOWED_PRESETS,
  WRITE_ERROR_CODES,
  classifyPreset,
  isEmployeePreset,
  resolveWindowIdentity,
  validateWritePaths,
} from '../common/window-identity.js';
import { invalidatePromptContext } from '../common/prompt-context.js';
import {
  DISPATCH_MAX_BATCH_TARGETS,
  DISPATCH_REASONING_FIELD,
  DISPATCH_ROUTE_PAIR_FIELDS,
} from '../common/工具契约.js';
import {
  CAPACITY_KEY,
  CAPACITY_MIN,
  CAPACITY_MAX,
  NEW_INSTALL_CAPACITY,
  RECEIPT_BATCH_SIZE_KEY,
  SETTINGS_SPEC,
  createWindowQueue,
  sharedWindowQueue,
  WINDOW_QUEUE_GLOBAL_KEY,
  resolveCapacity,
  parseReceiptBatchSize,
  parseMaxConcurrent,
  parseCapacityOrNewInstall,
} from '../common/容量设置.js';

export { createWindowQueue, sharedWindowQueue, WINDOW_QUEUE_GLOBAL_KEY };

/** P33：存在 dsh-checks 但封存被跳过/失败的规格原因；用于派发结果里的可见告警分类。 */
export const SEAL_SPEC_SKIP_REASONS = Object.freeze([
  'not-v2-checks',
  'invalid-v2-checks',
  'seal-spec-invalid',
  'seal-identity-mismatch',
  'seal-spec-mismatch',
]);

/** P33：封存未成功时给派发结果用的告警文本；无 dsh-checks、off、正常封存返回空串。 */
export function sealSkipWarningText(result) {
  if (result === null || typeof result !== 'object' || result.sealed === true) return '';
  const reason = nonEmpty(result.reason);
  const code = nonEmpty(result.code);
  const failed = result.failed === true || reason === 'seal-failed';
  const specSkipped = result.checksPresent === true
    || SEAL_SPEC_SKIP_REASONS.includes(reason)
    || SEAL_SPEC_SKIP_REASONS.includes(code);
  if (!failed && !specSkipped) return '';
  const detail = nonEmpty(result.detail) || reason || 'seal-failed';
  const precheckFailed = failed && (code === 'DSH_CHECKS_PRECHECK_FAILED' || detail.includes('dsh-checks 预检失败'));
  const fix = nonEmpty(result.fix) || (failed
    ? (precheckFailed
      ? '按上面的修法改发单的 dsh-checks 后重新派单。'
      : '请检查发单 dsh-checks 与封存配置（journal 见 %DSH_HOME%\\acceptance\\journal.jsonl）。')
    : '按发单 dsh-checks 的 v2 规格与完整性配置修正后重新派单。');
  const lead = failed
    ? '自动验收封存失败，派活仍成功，但没有封存记录'
    : `发单含 dsh-checks，但自动验收封存被跳过（${reason || code || '规格问题'}）`;
  return `〔封存告警〕${lead}；自动验收不会运行，也不会生成自动验收回执。原因：${detail} 修法：${fix}`;
}

export const name = 'dsh-dispatch';

/**
 * sessionController：P124 起新窗由本插件自己建（create / rename），不再交给调度建。
 * llm：写模型前用它验路由与思考档（resolveCallConfig），验不过就不写、不投递。
 */
export const inject = ['schedule', 'tools', 'sessionController', 'llm'];

/** 总控往外派的前缀。 */
const PREFIX = '〔系统投递｜来自 总控〕';

/**
 * 投给总控的回执前缀（P104）：方向不同，前缀不同。
 * 调用方会话 id 认不出来时写「未知会话」，仍然明确告诉总控这条不是它自己派的。
 */
function receiptPrefix(callerSessionId) {
  const who = nonEmpty(callerSessionId) || '未知会话';
  return `〔员工回执｜来自 ${who}〕`;
}

/** 旧版标题前缀（P317 起新标题不再加）；仅留给 parseStageTitle / idleStageOf 剥旧标题。 */
const TITLE_PREFIX = '〔dispatch〕';

/** schedule 标题上限。 */
const MAX_TITLE_LENGTH = 120;

/**
 * 员工窗默认目录：相对工程根。
 * 调用方没传 cwd 时 dispatch 的 kind:'new' 落到 <工程根>\<employeeDir>；patch 的 config.employeeDir 可覆盖。
 */
const DEFAULT_EMPLOYEE_DIR = '员工资料';

/** 投递日志缺省落点的相对路径：<DSH_HOME>\logs\指挥-投递.jsonl（与 cordis.patch.yml 的 logFile 一致）。 */
const LOG_RELATIVE = ['logs', '指挥-投递.jsonl'];

/**
 * 任务兜底触发时间。正常路径 run 后立即删除；删除失败时该任务最迟 1 小时后触发一次，
 * 留出人工处理窗口，同时避免 60 秒内重复投递。
 */
const FALLBACK_DELAY_SECONDS = 3600;

/**
 * 两条投递通道的名字，写进投递日志的 via 字段。
 * - followup：Host 的 agent.followup（下一轮），schedule.run 走的原路径。
 * - steer：Host 的 agent.steer（下一步），目标正在跑一轮时走这条。
 */
const VIA_FOLLOWUP = 'followup';
const VIA_STEER = 'steer';

/** P301：dispatch 并发与回执批大小的范围/缺省见 lib/common/容量设置.js 的 SETTINGS_SPEC。 */

/** P248：队列文件相对 <DSH_HOME> 的落点（与设置文件同目录 storages，原子写）。 */
const RECEIPT_INBOX_FILE = ['storages', '总控回执收件箱.json'];

/** P248：首条回执入队后的短暂去抖（≤5 秒，便于同一时刻的几条合批）。 */
const RECEIPT_DEBOUNCE_MS = 2000;

/** P248：投递失败后同一批最多重试几次（每次记日志；到顶留在队列不丢，不再自动重试）。 */
const RECEIPT_MAX_ATTEMPTS = 3;

/** P248：投递失败后的重试间隔（毫秒）。 */
const RECEIPT_RETRY_DELAY_MS = 30000;

/** P248：已终态环节的循环状态：这些环节的过期回执/通知可丢弃并记日志。 */
const TERMINAL_STAGE_STATUSES = new Set(['pass', 'conditional', 'reject', '作废']);

/**
 * P251/P312（G279）：收件箱里仍属「通知类」的通道——只有影子诊断。
 * enforce 的自动验收执行通知（acceptance_auto）自 P312 起是触发类：可唤醒、可成批、恢复后自动投递；
 * 影子诊断（acceptance_shadow）仍是通知类，不单独成批、只搭触发类的车、不唤起总控。
 */
const NOTICE_CHANNELS = new Set(['acceptance_shadow']);

/** P138：一个项在队列里最多等多久（秒）；超过就标 skipped 并写原因。config.queueTimeoutSeconds 可覆盖（只给自测用）。 */
const DEFAULT_QUEUE_TIMEOUT_SECONDS = 600;

/** P207：设置文件里的员工技能授权开关（布尔，缺省 false）；与 lib\switch 同一份设置文件、同一个键。 */
const WORKER_SKILLS_SETTING_KEY = 'allowWorkerSkills';

/** P207：包内已安装技能目录（运行期从本文件位置推导）；白名单 = 每个含 SKILL.md 的子目录名。 */
export const SKILLS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'presets', '技能');

/** P207：授权说明的固定标记；只在本次投递正文末尾出现。 */
export const SKILL_AUTH_MARKER = '〔技能授权｜本次有效〕';

/** 兼容旧导出名：容量展示值与回执批大小都走共享 spec/归整。 */
export const maxRunningWindowsOf = parseCapacityOrNewInstall;
export const receiptBatchSizeOf = parseReceiptBatchSize;

/** P73 自动回执：员工窗的预设 id（与 cordis.patch.yml 的 preset-worker 一致）。 */
const WORKER_PRESET = 'worker';

/** P296 只读探查预设 id（与 cordis.patch.yml 的 preset-explorer 一致）。 */
const EXPLORER_PRESET = 'explorer';

/** P77 派活：调用方没传 preset 时用的默认预设；config.defaultPreset 可覆盖，空串表示回落宿主默认。 */
const DEFAULT_PRESET = WORKER_PRESET;

/** P77 派活：宿主找不到预设时的错误码（建会话时按 agentPreset 解析预设，抛的就是它）。 */
const PRESET_NOT_FOUND = 'agent-preset/not-found';

/** P124：员工默认模型与面板五项共用同一份设置文件：<DSH_HOME>\storages\超级智能体-设置.json。 */
const SETTINGS_FILE_NAME = '超级智能体-设置.json';

/**
 * P124：设置文件里的三个模型键。面板只认它自己那五项，写设置时别的键原样保留，
 * 所以这三个键不经过 lib\switch 的读写接口也能落在同一份文件里。
 */
const DEFAULT_PROVIDER_KEY = 'defaultProvider';
const DEFAULT_MODEL_KEY = 'defaultModel';
const DEFAULT_EFFORT_KEY = 'defaultReasoningEffort';

/** P124：模型三元组的空值；空串表示这一项没给。 */
const EMPTY_ROUTE = Object.freeze({ provider: '', model: '', reasoningEffort: '' });

/**
 * P130 自动登记：标题里的环节编号与名称形状 —— `P80 开窗自动登记`、`C16 自动登记探针`。
 * 编号口径与 账本\记账.py 的 STAGE_ID_RE 同一套（P123）：1–2 个大写字母 + 1–4 位数字，
 * 所以 P126、C16、B30、T5、S1 都认；`p126`（小写）、`C12345`（5 位）、`C16`（只有编号没名称）、
 * `B30-R 排版`（编号后面紧跟 `-`）都不是环节编号，解析不出来就不登记。
 */
const STAGE_TITLE = /^([A-Z]{1,2}\d{1,4})\s+(.+)$/u;

/** P80 自动登记：标题尾巴 ` · 2026-12-05 13:52`（宿主给会话标题拼的时间戳），登记前剥掉。 */
const STAGE_TITLE_TAIL = /\s*[·•・]\s*\d{4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*$/u;

/** P80 自动登记：调 记账.py attach 的超时（毫秒）；超了就写一行 stage-fail，不阻断开窗。 */
const STAGE_ATTACH_TIMEOUT_MS = 10000;

/** 自动回执：同一会话两次自动回执的最小间隔（10 分钟，进程内 Map 记时间戳）。 */
const AUTO_RECEIPT_INTERVAL_MS = 10 * 60 * 1000;

/** P73 自动回执：摘要上限（字）。 */
const AUTO_RECEIPT_SUMMARY_LENGTH = 80;

/** P73 自动回执：第一行的标记，也是「这是自动通知、不用回」的唯一提示。 */
const AUTO_RECEIPT_HEADER = '〔自动回执·无需回复〕';

/** P82 员工收工提醒：环形缓冲上限（条）。满了丢最旧的，控制内存。 */
const IDLE_BUFFER_MAX = 50;

/**
 * P82 员工收工提醒：浏览器半侧拉「谁收工了」的只读路由。
 * 只在 ctx.get('webServer') 存在时挂到宿主的 connection.fetch 上（与 P74 同一门槛），
 * 不挂到 /api/p9-switch 以外的无门槛位置。
 */
const IDLE_ROUTE_PATH = '/api/p9-worker-idle';

/**
 * P89：收工提醒的诊断日志（一行一条 JSON，append 到 %DSH_HOME%\logs\收工提醒.jsonl）。
 * 服务端在读 /api/p9-worker-idle 时写一行（after / seq / items 长度），浏览器半侧经
 * /api/p9-idle-diag 写另一行（enabled / fetchStatus / lastSeq / items / primed / 已弹条数）；
 * 两行同文件、side 字段区分，一次刷新就能看出卡在哪一环。
 */
const IDLE_DIAG_LOG = '收工提醒.jsonl';

/**
 * P153：收工事件的落盘文件（`<DSH_HOME>\logs\收工事件.jsonl`，一行一条 JSON，只追加）。
 * 看板插件按会话读这份文件判「已收工」，两边认同一个名字。
 */
const IDLE_EVENT_LOG = '收工事件.jsonl';

/**
 * P89：诊断日志的写法——目录不存在就建，任何失败都吞掉，绝不影响只读路由与宿主。
 * @param file 日志文件绝对路径
 * @param record 这一行的内容（会补 at）
 */
function appendIdleDiag(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * P153：收工事件的落点：`<DSH_HOME>\logs\收工事件.jsonl`。
 * DSH_HOME 运行期现算（单测把它指到假目录也读最新值），缺省 `~/.dsh-new`。
 * @param home DSH_HOME（不给就按 dshHome() 现算）
 */
export function idleEventFile(home = dshHome()) {
  const base = nonEmpty(home);
  return path.join(base === '' ? dshHome() : base, 'logs', IDLE_EVENT_LOG);
}

/**
 * P32：开工事件的落盘文件（`<DSH_HOME>\logs\开工事件.jsonl`，一行一条 JSON，只追加）。
 * 与收工事件同目录、同字段；看板按会话读最后一次开工时刻。
 */
const RUNNING_EVENT_LOG = '开工事件.jsonl';

/**
 * P32：开工事件的落点：`<DSH_HOME>\logs\开工事件.jsonl`。
 * @param home DSH_HOME（不给就按 dshHome() 现算）
 */
export function runningEventFile(home = dshHome()) {
  const base = nonEmpty(home);
  return path.join(base === '' ? dshHome() : base, 'logs', RUNNING_EVENT_LOG);
}

/** 事件文件落盘：一行 JSON 追加，目录不存在就建；写失败只在 stderr 告警一行并回 ok:false。 */
function appendEventRecord(file, record, label) {
  let failure = '';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  if (failure === '') return { ok: true, file };
  try {
    process.stderr.write(`[dsh-dispatch] ${label}没写进去：${file}（${failure}）\n`);
  } catch {
    // stderr 也写不了：什么都不做，收工照旧
  }
  return { ok: false, file, error: failure };
}

/**
 * P153：把一条收工事件追加到 收工事件.jsonl（一行一条 JSON，UTF-8，只追加）。
 * 字段与内存条目同一份口径：at / sessionId / stage / project，缺的写空串（不写 undefined）。
 * 目录不存在就建；写不进去只在 stderr 告警一行并回 `{ ok:false }`——收工与回执都不受影响。
 * @param entry { at, sessionId, stage, project }
 * @param options.file 落点（单测指到假目录用；缺省 `<DSH_HOME>\logs\收工事件.jsonl`）
 * @returns {{ ok: boolean, file: string, error?: string }}
 */
export function appendIdleEvent(entry, options = {}) {
  const configured = nonEmpty(options.file);
  const file = configured === '' ? idleEventFile() : configured;
  const record = {
    at: nonEmpty(entry?.at),
    sessionId: nonEmpty(entry?.sessionId),
    stage: nonEmpty(entry?.stage),
    project: nonEmpty(entry?.project),
  };
  return appendEventRecord(file, record, '收工事件');
}

/**
 * P32：把一条开工事件追加到 开工事件.jsonl（一行一条 JSON，UTF-8，只追加）。
 * 字段与收工事件同形：at / sessionId / stage / project，缺的写空串。
 * @param entry { at, sessionId, stage, project }
 * @param options.file 落点（单测指到假目录用；缺省 `<DSH_HOME>\logs\开工事件.jsonl`）
 * @returns {{ ok: boolean, file: string, error?: string }}
 */
export function appendRunningEvent(entry, options = {}) {
  const configured = nonEmpty(options.file);
  const file = configured === '' ? runningEventFile() : configured;
  const record = {
    at: nonEmpty(entry?.at),
    sessionId: nonEmpty(entry?.sessionId),
    stage: nonEmpty(entry?.stage),
    project: nonEmpty(entry?.project),
  };
  return appendEventRecord(file, record, '开工事件');
}

/**
 * P82：收工环形缓冲（进程内，最多 limit 条）。
 * - push：seq 自增，写一条 { seq, at, sessionId, stage, project }，超出上限丢最旧的；
 * - read(after)：回 { seq: 最新序号, items: 序号大于 after 的条目 }，after 认不出按 0。
 * P149：project = 本次收工那扇窗的派活项目名，取不到就是空串（卡片据此决定画不画项目行）。
 * @param limit 上限条数（缺省 IDLE_BUFFER_MAX）
 */
export function createWorkerIdleLog(limit = IDLE_BUFFER_MAX) {
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : IDLE_BUFFER_MAX;
  let seq = 0;
  let items = [];
  return {
    push(entry) {
      seq += 1;
      const item = {
        seq,
        at: nonEmpty(entry?.at),
        sessionId: nonEmpty(entry?.sessionId),
        stage: nonEmpty(entry?.stage),
        project: nonEmpty(entry?.project),
      };
      items.push(item);
      if (items.length > max) items = items.slice(items.length - max);
      return item;
    },
    read(after) {
      const cursor = Number.isFinite(after) && after > 0 ? Math.floor(after) : 0;
      return { seq, items: items.filter(item => item.seq > cursor) };
    },
  };
}

/**
 * P82：会话标题 → 提醒里的环节名。
 * 去掉 `〔dispatch〕` 前缀，再反复剥宿主拼的尾巴 ` · 2026-12-05 13:52`（同 P80 parseStageTitle 的剥法）；
 * 剥空了给固定文案，提醒不会出现空标题。
 * @param title 会话标题（带不带〔dispatch〕前缀都行）
 */
export function idleStageOf(title) {
  let text = nonEmpty(title);
  if (text.startsWith(TITLE_PREFIX)) text = text.slice(TITLE_PREFIX.length).trim();
  for (;;) {
    const cut = text.replace(STAGE_TITLE_TAIL, '').trim();
    if (cut === text) break;
    text = cut;
  }
  return text === '' ? '（未命名会话）' : text;
}

/** 统一 JSON 响应（只给 P82 那条只读路由用）。 */
function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * P73 自动回执：回执路径形状（第一个 `X:\…\xxx.md`）。
 * 中文句读与引号算边界：回执通常写在「回执 E:\…\回执.md 已写好」这类句子里。
 */
const RECEIPT_PATH = /[A-Za-z]:[\\/][^\r\n，。；：、！？（）【】「」"'`<>|]*?\.md/u;

/**
 * 组装一个工具定义。这里不用 @deepseek-ai/dsh-tools 的 defineTool：
 * profile 用 link: 指向本目录，插件从真实路径解析，拿不到 dsh 安装里的包。
 * 注册只要求 { name, description, parameters, output: { schema, render }, execute }。
 */
function define(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      // 成功与失败形状不同，用无约束 JSON 根；模型侧渲染成格式化 JSON 文本。
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: options.execute,
  };
}

/** 组装一个对象形态的参数 JSON Schema。 */
function objectParameters(properties, required) {
  return {
    type: 'object',
    properties,
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: false,
  };
}

/** 取一段可读的错误文本，不做任何包装。 */
function messageOf(error) {
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string') return error.message;
  return String(error);
}

/** 把任意抛出值规整成 { name, code, message }；message 保持宿主原文。 */
function toError(error) {
  const name = typeof error?.name === 'string' && error.name.length > 0 ? error.name : 'Error';
  const rawCode = error?.code;
  const code = rawCode === undefined || rawCode === null || rawCode === '' ? name : String(rawCode);
  return { name, code, message: messageOf(error) };
}

/** 本插件自己的入参错误。 */
function inputError(message, code = 'invalid_input') {
  return { name: 'DispatchInputError', code, message };
}

/** 去空白后的文本；非字符串一律视为空。 */
function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 从 记账.py 的输出里提取「警告：」行（去重保序）。 */
function ledgerWarningsOf(run) {
  const text = `${run?.stdout ?? ''}\n${run?.stderr ?? ''}`;
  const out = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith('警告：') && !out.includes(line)) out.push(line);
  }
  return out;
}

/** 合并告警到目标数组（去空去重保序）。 */
function mergeWarnings(target, incoming) {
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text !== '' && !target.includes(text)) target.push(text);
  }
  return target;
}

/**
 * P207：白名单来源。现扫包内技能目录，只认可读目录里确实有 SKILL.md 文件的技能名。
 * 扫描失败（目录不存在、没权限）返回空表：全部名字按未知拒绝，不回落任何固定名单。
 * @param skillsDir 技能根目录，缺省包内 lib\presets\技能
 * @returns Map<技能名, SKILL.md 绝对路径>
 */
export function installedSkillsOf(skillsDir = SKILLS_DIR) {
  const installed = new Map();
  let entries;
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return installed;
  }
  for (const entry of entries) {
    const name = typeof entry?.name === 'string' ? entry.name : '';
    if (name.trim() === '') continue;
    const dir = path.join(skillsDir, name);
    let isDirectory = typeof entry.isDirectory === 'function' ? entry.isDirectory() : false;
    if (!isDirectory) {
      try {
        isDirectory = fs.statSync(dir).isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    if (!isDirectory) continue;
    const skillFile = path.join(dir, 'SKILL.md');
    let isFile = false;
    try {
      isFile = fs.statSync(skillFile).isFile();
    } catch {
      isFile = false;
    }
    if (isFile) installed.set(name, skillFile);
  }
  return installed;
}

/** P207：在投递正文末尾追加本次技能授权段；没有授权时原样返回，逐字不变。 */
function withSkillsAuthorization(body, authorization) {
  const block = typeof authorization === 'string' ? authorization.trim() : '';
  if (block === '') return body;
  return `${body}\n\n${block}`;
}

/** 一条消息里的纯文本：只取 text 块，推理与工具调用块跳过。 */
function textOfMessage(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    parts.push(block.text);
  }
  return parts.join('\n');
}

/** 会话日志里某类事件的最后一条；日志读不出来按「没有」处理。 */
function lastEventOfType(session, type) {
  try {
    // 宿主现行读口：面（surface.nodes）只列模型可见事件，eventAt 取回事件本体。
    // 老宿主没有面读口时退回整份快照（快照读取在现行宿主里已标记弃用，只作兜底）。
    const nodes = session?.surface?.nodes;
    if (Array.isArray(nodes) && typeof session?.eventAt === 'function') {
      for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const event = session.eventAt(nodes[index]);
        if (event?.type === type) return event;
      }
      return undefined;
    }
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    for (let index = events.length - 1; index >= 0; index -= 1) {
      if (events[index]?.type === type) return events[index];
    }
  } catch {
    // 读会话日志失败按「没有」处理，不影响回执本身
  }
  return undefined;
}

/** 最后一条助手消息的纯文本；没有就空串。 */
function lastAssistantText(session) {
  const event = lastEventOfType(session, 'assistant/message');
  return event === undefined ? '' : textOfMessage(event.data?.message);
}

/** 第一条真人用户消息的纯文本（标题服务还没命名时兜底）。 */
function firstUserText(session) {
  const isHuman = event => event?.type === 'user/message' && event.data?.source?.kind === 'user';
  try {
    const nodes = session?.surface?.nodes;
    if (Array.isArray(nodes) && typeof session?.eventAt === 'function') {
      for (const seq of nodes) {
        const event = session.eventAt(seq);
        if (!isHuman(event)) continue;
        const text = summarize(textOfMessage(event.data), 40);
        if (text !== '') return text;
      }
      return '';
    }
    const events = typeof session?.snapshotEvents === 'function' ? session.snapshotEvents() : [];
    for (const event of events) {
      if (!isHuman(event)) continue;
      const text = summarize(textOfMessage(event.data), 40);
      if (text !== '') return text;
    }
  } catch {
    // 读不出来就当没有标题，下面用固定文案
  }
  return '';
}

/** 摘要：换行与连续空白压成一个空格，取前 limit 字。 */
function summarize(text, limit = AUTO_RECEIPT_SUMMARY_LENGTH) {
  const flat = String(text ?? '').replace(/\s+/gu, ' ').trim();
  return flat.length > limit ? flat.slice(0, limit) : flat;
}

/** 回执路径：最后一条助手消息里第一个形如 `E:\…\回执.md` 的绝对路径；找不到返回空串。 */
function receiptPathOf(text) {
  const match = RECEIPT_PATH.exec(String(text ?? ''));
  return match === null ? '' : match[0].trim();
}

/**
 * 自动回执正文：标记 + 五行；没有回执路径返回空串（调用方按 P247 跳过投递，不写「未识别」）。
 * @param parts.title 环节名（会话标题）
 * @param parts.sessionId 员工会话 id
 * @param parts.source 判定来源：'ledger' = 账本员工窗；其它（含缺省）= 预设 worker（P77）
 * @param parts.receiptPath 回执绝对路径；空串表示没认出来，返回空串
 * @param parts.summary 末条助手消息摘要
 */
export function autoReceiptText(parts) {
  const receipt = nonEmpty(parts?.receiptPath);
  if (receipt === '') return '';
  const title = nonEmpty(parts?.title) || '（未命名会话）';
  const sessionId = nonEmpty(parts?.sessionId);
  const source = nonEmpty(parts?.source) === 'ledger' ? '账本员工窗' : '预设 worker';
  const summary = summarize(parts?.summary ?? '') || '（无摘要）';
  return [
    AUTO_RECEIPT_HEADER,
    `环节：${title}`,
    `会话：${sessionId}`,
    `来源：${source}`,
    `回执：${receipt}`,
    `摘要：${summary}`,
  ].join('\n');
}

/**
 * P248：这条投递是不是回执类（进总控回执收件箱）：
 * - 员工/只读探查短回执：dispatch 的 kind:'session' 由守卫判定来源是员工窗并改写到本项目总控；
 * - 自动验收通知/影子诊断：acceptance_auto / acceptance_shadow；
 * - 旧自动回执：auto_receipt 且正文里带 回执.md 路径（没路径的在 createAutoReceipt 已按 P247/G216 跳过）。
 * 其它（总控派单、总控→员工补注、dispatch_stage、handoff、用户消息等）一律原样投递。
 */
export function isReceiptClassDelivery(tool, request, context) {
  if (tool === 'acceptance_auto' || tool === 'acceptance_shadow') return true;
  if (tool === 'auto_receipt') return receiptPathOf(request?.prompt ?? '') !== '';
  if (tool === 'dispatch' && context?.employeeReceipt === true) return true;
  return false;
}

/**
 * P251/P312（G279）：回执类条目的类别——'notice'（通知类：仅影子诊断）或 'trigger'（触发类：
 * 员工/只读探查短回执、旧自动回执、P312 起的 enforce 自动验收执行通知）。通知类不单独成批，只搭触发类的车。
 */
export function receiptKindOfChannel(channel) {
  return NOTICE_CHANNELS.has(nonEmpty(channel)) ? 'notice' : 'trigger';
}

/** schedule 任务标题（P317 起不加〔dispatch〕前缀）：原文超出上限截断。 */
function dispatchTitle(title) {
  const text = title.trim();
  return text.length > MAX_TITLE_LENGTH ? text.slice(0, MAX_TITLE_LENGTH) : text;
}

/**
 * P80 开窗自动登记：从会话标题解析环节编号与名称。
 *
 * 先去掉 `〔dispatch〕` 前缀，再反复剥尾巴 ` · 2026-12-05 13:52`（宿主可能拼一次以上），
 * 最后按 `^([A-Z]{1,2}\d{1,4})\s+(.+)$` 匹配（编号口径与 账本\记账.py 同一套，任何环节前缀都认）。
 * 解析不出（没编号、小写编号、序号超 4 位、编号后没名称，如 `〔dispatch〕C16`、`p126 小写`）返回 null。
 * @param title 会话标题（带不带〔dispatch〕前缀都行）
 * @returns { id, name } 或 null
 */
export function parseStageTitle(title) {
  let text = nonEmpty(title);
  if (text.startsWith(TITLE_PREFIX)) text = text.slice(TITLE_PREFIX.length).trim();
  for (;;) {
    const cut = text.replace(STAGE_TITLE_TAIL, '').trim();
    if (cut === text) break;
    text = cut;
  }
  const match = STAGE_TITLE.exec(text);
  if (match === null) return null;
  const name = match[2].trim();
  if (name === '') return null;
  return { id: match[1], name };
}

/**
 * 按 schedule 服务的请求契约拼一条投递任务。
 * @param title 任务标题（new 目标首次创建会话时用它作标题）
 * @param body 正文，工具负责加前缀与换行
 * @param target schedule 投递目标
 * @param prefix 正文首行前缀：总控往外派用 PREFIX；投给总控用 receiptPrefix(调用方)
 */
function taskRequest(title, body, target, prefix = PREFIX) {
  return {
    title: dispatchTitle(title),
    prompt: `${prefix}\n${body}`,
    timing: { kind: 'after', after_seconds: FALLBACK_DELAY_SECONDS },
    target,
  };
}

/**
 * 把 dispatch 的 kind:'new' 入参校验成「建会话 + 模型 + 正文」三件，或返回入参错误。
 * @param resolvedCwd 调用处解析后的实际开窗目录（省略 cwd 时为 <工程根>\<employeeDir>）
 * @param defaultPreset 调用方没传 preset、且任务类型不是只读探查时带的默认预设（P77/P296）；空串表示不指定，由宿主用默认
 * @param modelDefaults 设置文件里的员工默认模型（P124）；调用方没传的字段才用它
 * @param skillsAuthorization P207：本次投递正文末尾的授权段（空串 = 不追加，旧行为不变）
 * @returns { title, brief, create: { cwd, agentPreset? }, route: { provider, model, reasoningEffort } } 或 { error }
 */
function newTargetRequest(args, resolvedCwd = '', defaultPreset = '', modelDefaults = EMPTY_ROUTE, skillsAuthorization = '') {
  const title = nonEmpty(args?.title);
  const cwd = nonEmpty(resolvedCwd) || nonEmpty(args?.cwd);
  const brief = typeof args?.brief === 'string' ? args.brief : '';
  if (title === '') return { error: inputError('title 不能为空。') };
  if (cwd === '') return { error: inputError('cwd 不能为空。') };
  if (brief.trim() === '') return { error: inputError('brief 不能为空。') };
  const taskType = nonEmpty(args?.taskType);
  const preset = nonEmpty(args?.preset)
    || (taskType === '只读探查' ? EXPLORER_PRESET : nonEmpty(defaultPreset));
  const route = routeOf(args, modelDefaults);
  if (route.error !== undefined) return { error: route.error };
  return {
    title,
    brief: withSkillsAuthorization(brief, skillsAuthorization),
    create: { cwd, ...(preset === '' ? {} : { agentPreset: preset }) },
    route: route.route,
  };
}

/**
 * P124：调用方传的模型三元组 ∪ 设置文件的默认值 —— 调用方给了的字段逐字用，没给的用默认。
 * provider 与 model 必须成对：同一个模型名在两家 provider 下是两条路由，只给一个说明不清要哪条。
 * 合并后仍缺 provider 或 model 就不写模型（交给宿主默认）；此时只给 reasoningEffort 算入参错误。
 * @param args 工具入参
 * @param defaults 设置文件里的默认（三项可能都为空）
 * @returns { route } 或 { error }
 */
function routeOf(args, defaults) {
  const caller = {
    provider: nonEmpty(args?.provider),
    model: nonEmpty(args?.model),
    reasoningEffort: nonEmpty(args?.reasoningEffort),
  };
  const base = defaults === undefined || defaults === null ? EMPTY_ROUTE : defaults;
  const route = {
    provider: caller.provider || nonEmpty(base.provider),
    model: caller.model || nonEmpty(base.model),
    reasoningEffort: caller.reasoningEffort || nonEmpty(base.reasoningEffort),
  };
  if ((caller.provider === '') !== (caller.model === '')) {
    return {
      error: inputError(
        `${DISPATCH_ROUTE_PAIR_FIELDS[0]} 与 ${DISPATCH_ROUTE_PAIR_FIELDS[1]} 必须成对传（同一个模型名在不同 provider 下是两条路由）。`,
      ),
    };
  }
  if (route.provider === '' || route.model === '') {
    if (route.reasoningEffort !== '') {
      return {
        error: inputError(
          `${DISPATCH_REASONING_FIELD} 需要同时有 ${DISPATCH_ROUTE_PAIR_FIELDS[0]} 与 ${DISPATCH_ROUTE_PAIR_FIELDS[1]}（调用方传，或设置文件里给默认模型）。`,
        ),
      };
    }
    return { route: { ...EMPTY_ROUTE } };
  }
  return { route };
}

/** 宿主报的是不是「预设不存在」。 */
function presetNotFound(error) {
  if (error === null || typeof error !== 'object') return false;
  if (error.code === PRESET_NOT_FOUND || error.code === 'agent-preset/invalid') return true;
  return typeof error.message === 'string'
    && (error.message.includes(PRESET_NOT_FOUND) || error.message.includes('agent-preset/invalid'));
}

/** P284：预设缺失按分类阻断的结构化错误。 */
function presetUnavailableError(preset, hostError) {
  const original = messageOf(hostError);
  return {
    name: 'DispatchPresetError',
    code: WRITE_ERROR_CODES.presetUnavailable,
    preset,
    presetClass: classifyPreset(preset),
    hostError: original,
    message: `预设 ${preset} 不存在或不可用（${PRESET_NOT_FOUND}）：${original}。该预设承载权限/身份边界，已停止开窗，不摘预设降级到宿主默认预设。修法：恢复预设声明（cordis.patch.yml / 宿主预设）后重新派发。`,
  };
}

/** P284：预设拒绝错误若已带出已创建的窗口 id → 不重开第二窗，返回待处置形状。 */
function leakedSessionIdOf(error) {
  if (error === null || typeof error !== 'object') return '';
  return nonEmpty(error.sessionId) || nonEmpty(error.session?.id) || nonEmpty(error.targetSessionId);
}

function ensureDirTracked(dir) {
  if (nonEmpty(dir) === '') return false;
  if (fs.existsSync(dir)) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function removeCreatedEmptyDir(dir, created) {
  if (created !== true || nonEmpty(dir) === '') return;
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // 清理失败不影响拒绝结果
  }
}

/** 复制一份建会话入参，去掉 agentPreset（原入参不动，日志里仍能看到原来的预设）。 */
function withoutPresetCreate(create) {
  const bare = { ...create };
  delete bare.agentPreset;
  return bare;
}

/** P124：取一个宿主服务。ctx 上直接有就用它，没有就问 ctx.get（单测给的裸 ctx 只带 get）。 */
function serviceOf(ctx, serviceName) {
  // 宿主的 ctx 对「没 inject 的服务名」是抛错而不是返回 undefined，取属性必须包起来：
  // 否则 workspaceRegistry 这种可选服务会把整次派活拦死（P126 修）。
  try {
    const direct = ctx?.[serviceName];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    // 没 inject 就落到 ctx.get；拿不到就返回 undefined，由调用方跳过。
  }
  if (typeof ctx?.get !== 'function') return undefined;
  try {
    return ctx.get(serviceName);
  } catch {
    return undefined;
  }
}

/** 把 kind:'session' 的入参校验成一条投递任务，或返回入参错误。 */
function sessionRequest(args, prefix = PREFIX, skillsAuthorization = '') {
  const sessionId = nonEmpty(args?.sessionId);
  const body = typeof args?.text === 'string' ? args.text : '';
  if (!sessionId.startsWith('session-')) return { error: inputError('sessionId 必须以 session- 开头。') };
  if (body.trim() === '') return { error: inputError('text 不能为空。') };
  return { request: taskRequest('指挥投递', withSkillsAuthorization(body, skillsAuthorization), { kind: 'session', sessionId }, prefix) };
}

/**
 * P73 自动回执：员工窗每次从 running 转 idle，替它给本项目总控发一条〔自动回执·无需回复〕。
 *
 * 只有五条同时成立才发：
 *   ① 是员工窗：预设是 worker，或会话 id 在账本 环节[].员工窗口 里（P77，两条任一成立）；
 *      subagent 会话、不是员工窗的普通窗 / discuss 窗、总控自己的窗都不发；
 *   ② 本进程见过这个会话进 running（只建窗、还没跑过就 idle 的不发）；
 *   ③ 同一会话 10 分钟内没发过（进程内 Map 记时间戳）；节流命中写一行 receipt-skipped reason=throttled；
 *   ④ 回执收件人：调用与主动回执共用的 resolveReceiptRoute()（P212）。账本 环节[].员工窗口
 *      登记了本窗的派活项目优先（P104 跨项目），没登记但在途的 worker 才按会话 header.cwd
 *      命中项目读此刻 总控.sessionId（空 / 读不出 / 命中不到都不发，绝不从旧 id 或缓存补）；
 *   ⑤ 指挥总开关开着（与 evaluateGuard 同一口径，P104）；关着只落 receipt-skipped reason=master-switch。
 *
 * P247 免自检新口径：末条助手消息里识别不到 `回执.md` 路径时不投递，只写一行
 * receipt-skipped reason=no-receipt-file（写明无回执文件/新口径）；收工提醒与收工事件落盘照常先记。
 * 识别到路径时正文五行：环节（会话标题）/ 会话 id / 来源（预设 worker 或 账本员工窗）/ 回执路径 / 末条助手消息前 80 字。
 * 走与 dispatch 的 kind:'session' 同一条 deliver()（schedule create → run → delete）。
 * 任何失败只写一行日志（tool=auto_receipt），绝不抛回事件调用方：员工照常收工，宿主不受影响。
 *
 * @param deps.ctx 宿主上下文（只读 sessionTitle 与 agents，不写任何东西）
 * @param deps.registryFile 项目登记表
 * @param deps.writeLog 投递日志写入函数（apply 里那个）
 * @param deps.deliver 投递函数（apply 里那个，与 dispatch 的会话目标同一条通道）
 * @param deps.recordIdle P82：收工缓冲写入函数（apply 里那个 createWorkerIdleLog 的 push）；不传就不记
 * @returns 事件处理函数：payload = { agent, status }
 */
/**
 * P266 旧导出的薄壳（P292）：不再直接写账本；待验收推进统一由 lib/dispatch/completion-gate.js 唯一入口完成。
 * 保留导出只为兼容旧调用方不报未定义；收到调用只留一行委托日志。
 */
export function promoteIdleStageNow({ writeLog } = {}) {
  try {
    if (typeof writeLog === 'function') {
      writeLog({ tool: 'idle_stage', step: 'idle-stage-delegated', ok: true, reason: 'completion-gate-only' });
    }
  } catch { /* 日志写失败不影响调用方 */ }
  return { ok: true, delegated: COMPLETION_GATE_ACTOR };
}

export function createAutoReceipt({ ctx, registryFile, writeLog, deliver, recordIdle, resolveReceipt = resolveReceiptRoute, promoteIdleStage }) {
  /** 本进程见过进入 running 的会话（只建窗、还没跑过就 idle 的不发）。 */
  const startedRunning = new Set();
  /** 每个会话上一次发自动回执（或记一行跳过日志）的时间戳（毫秒）；同一节流用它。 */
  const sentAt = new Map();
  /**
   * P82：收工缓冲写入点；单测直接调 createAutoReceipt 时可以不传。
   * P153：一次写两样——内存条目（提醒弹卡用）+ 收工事件落盘（看板判「已收工」用）。
   * 没接缓冲就没有收工事件：两样同源，避免只落盘的半成品。
   */
  const recordIdleNow = typeof recordIdle === 'function'
    ? (entry) => {
      recordIdle(entry);
      appendIdleEvent(entry);
    }
    : () => {};
  const log = entry => writeLog({ tool: 'auto_receipt', ...entry });
  // P292：收工分支只触发统一完成入口（apply 传入 completionGate.onIdle）；不再直接写账本。
  // 单测直接调 createAutoReceipt 未注入时不产生账本副作用。
  const promoteIdle = typeof promoteIdleStage === 'function'
    ? promoteIdleStage
    : () => {};

  /** 环节名：先问 sessionTitle 服务；服务没装或还没命名时退回第一条用户消息。 */
  const titleOf = (session) => {
    try {
      const titles = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined;
      const snapshot = typeof titles?.get === 'function' ? titles.get(session) : undefined;
      const title = nonEmpty(snapshot?.title);
      if (title !== '') return title;
    } catch {
      // 标题服务读不出来：退回用户消息，不影响回执
    }
    const first = firstUserText(session);
    return first === '' ? '（未命名会话）' : first;
  };

  /**
   * P212：与员工主动回执共用同一个 resolveReceiptRoute()。每次收工事件现读登记表与账本，
   * 优先认登记本窗的派活项目，未登记的 worker 才按 cwd 归属；原因码与 project 原样供跳过日志/收工条目使用。
   */
  const resolveNow = typeof resolveReceipt === 'function' ? resolveReceipt : resolveReceiptRoute;
  const routeOf = (cwd, sessionId, headerPreset) => resolveNow({
    registry: readRegistry(registryFile),
    sessionId,
    cwd,
    headerPreset,
  });

  /**
   * P32：员工窗进入 running 时记一条开工事件（总控/普通/商讨/子代理不记）。
   * 员工窗判识与收工那条路同一口径：预设 worker* / explorer，或账本 环节[].员工窗口 登记本窗；
   * 写不进去不影响员工继续运行与自动回执。
   */
  const recordRunning = (session) => {
    try {
      const header = session?.header;
      if (header?.origin === 'subagent') return;
      const sessionId = typeof session?.id === 'string' ? session.id : '';
      if (sessionId === '') return;
      const cwd = nonEmpty(header?.cwd);
      const route = routeOf(cwd, sessionId, header?.agentPreset) ?? {};
      if (nonEmpty(route.orchestrator) === sessionId) return;
      const byPreset = isEmployeePreset(header?.agentPreset);
      const inLedger = route.registered === true;
      if (!byPreset && !inLedger) return;
      appendRunningEvent({
        at: new Date().toISOString(),
        sessionId,
        stage: idleStageOf(titleOf(session)),
        project: nonEmpty(route.project),
      });
    } catch {
      // 开工事件只是看板状态信号，失败不外溢
    }
  };

  return async function handleAgentStatus(payload) {
    let sessionId = '';
    try {
      const session = payload?.agent?.session;
      sessionId = typeof session?.id === 'string' ? session.id : '';
      if (sessionId === '') return;
      const status = payload?.status;
      if (status === 'running') {
        // 记「跑过」：之后它转 idle 才可能发自动回执。
        startedRunning.add(sessionId);
        recordRunning(session);
        return;
      }
      if (status !== 'idle') return;
      const header = session?.header;
      if (header?.origin === 'subagent') return;
      if (!startedRunning.has(sessionId)) return;
      // P292：收工只调统一完成入口（运行结束 + 本轮完成回报/等价记录才推进；等待/异常留诊断不推进）。
      try {
        promoteIdle(sessionId);
      } catch (error) {
        try {
          writeLog({
            tool: 'completion_gate',
            step: 'completion-gate-idle-callback-failed',
            sessionId,
            ok: false,
            error: `统一完成入口收工回调失败：${messageOf(error)}`,
          });
        } catch { /* ignore */ }
      }
      const now = Date.now();
      const cwd = nonEmpty(header?.cwd);
      const last = sentAt.get(sessionId);
      if (typeof last === 'number' && now - last < AUTO_RECEIPT_INTERVAL_MS) {
        // P104：节流不再静默——总控要能看到「这一轮收工被吞了」，否则以为窗还在跑。
        log({
          step: 'receipt-skipped',
          reason: 'throttled',
          sessionId,
          cwd: cwd === '' ? null : cwd,
          sinceSeconds: Math.max(0, Math.round((now - last) / 1000)),
          ok: false,
        });
        return;
      }

      const route = routeOf(cwd, sessionId, header?.agentPreset) ?? {};
      const byPreset = isEmployeePreset(header?.agentPreset);
      const inLedger = route.registered === true;
      if (!byPreset && !inLedger) {
        // 两条都不成立：不是员工窗。不再静默，留一行证据（同一节流，最多每 10 分钟一行）。
        sentAt.set(sessionId, now);
        log({
          step: 'receipt-skipped',
          reason: 'not_worker_session',
          sessionId,
          cwd: cwd === '' ? null : cwd,
          ...(nonEmpty(route.reason) === '' ? {} : { detail: route.reason }),
          ok: false,
        });
        return;
      }
      const currentOrchestrator = nonEmpty(route.orchestrator);
      if (nonEmpty(route.reason) !== '' || currentOrchestrator === '' || route.ok !== true) {
        // 是员工窗，但当前账本定不出项目总控（含总控为空/账本读不出）：只落日志，不发。
        sentAt.set(sessionId, now);
        log({
          step: 'receipt-skipped',
          reason: nonEmpty(route.reason) === '' ? 'orchestrator_empty' : route.reason,
          sessionId,
          cwd: cwd === '' ? null : cwd,
          ok: false,
        });
        return;
      }
      const target = { orchestrator: currentOrchestrator };
      // 员工窗恰好是本项目总控（同一扇窗先干活后接管）：不发给自己。
      if (target.orchestrator === sessionId) return;

      // P104：自动回执是投递的旁路，也要过与 evaluateGuard 同一口径的总开关。
      // 关着就只落一行 receipt-skipped reason=master-switch，不建任务、不投、不唤醒总控。
      const control = controlFiles(readRegistry(registryFile));
      const masterOff = masterSwitchOff([control.masterSwitchFile, control.legacyMasterSwitchFile]);
      if (masterOff !== null) {
        sentAt.set(sessionId, now);
        log({
          step: 'receipt-skipped',
          reason: 'master-switch',
          sessionId,
          cwd: cwd === '' ? null : cwd,
          detail: masterOff,
          ok: false,
        });
        return;
      }

      // 先记时间戳再投：投递慢或失败时，这一轮也不会被下一个 idle 事件再发一遍。
      sentAt.set(sessionId, now);
      // 回执正文里的「环节」保持原样（会话标题；旧标题可能带〔dispatch〕前缀），提醒里的环节名走 idleStageOf。
      const title = titleOf(session);
      // P82：投递那一刻同时记一条「收工」，浏览器半侧靠它弹提醒。
      // 记录在投递之前、且不受投递成败影响：这扇窗确实收工了；投递失败下面照旧落一行 receipt-failed。
      // P149：把 ledgerOf 已经算出的派活项目名一起写进条目；定不出来（'' ）时卡片不画项目行。
      try {
        recordIdleNow({ at: new Date(now).toISOString(), sessionId, stage: idleStageOf(title), project: nonEmpty(route.project) });
      } catch {
        // 记不进缓冲不影响回执
      }
      const text = lastAssistantText(session);
      const receiptPath = receiptPathOf(text);
      if (receiptPath === '') {
        log({
          step: 'receipt-skipped',
          reason: 'no-receipt-file',
          detail: '末条助手消息没有 回执.md 路径（免自检新口径：员工只发短完成讯息、不写回执，跳过自动回执；收工提醒与收工事件照记）',
          sessionId,
          cwd: cwd === '' ? null : cwd,
          ok: false,
        });
        return;
      }
      const body = autoReceiptText({
        title,
        sessionId,
        source: byPreset ? 'preset' : 'ledger',
        receiptPath,
        summary: summarize(text),
      });
      const delivered = await deliver(
        'auto_receipt',
        taskRequest(idleStageOf(title), body, { kind: 'session', sessionId: target.orchestrator }, receiptPrefix(sessionId)),
        { batch: null, index: 0, fromSessionId: sessionId, cwd: cwd === '' ? null : cwd },
      );
      if (delivered?.ok !== true) {
        log({
          step: 'receipt-failed',
          sessionId,
          targetSessionId: target.orchestrator,
          ok: false,
          error: messageOf(delivered?.error),
        });
        return;
      }
      log({
        step: 'receipt-sent',
        sessionId,
        targetSessionId: target.orchestrator,
        taskId: delivered.taskId ?? null,
        ok: true,
      });
    } catch (error) {
      try {
        log({
          step: 'receipt-error',
          sessionId: sessionId === '' ? null : sessionId,
          ok: false,
          error: messageOf(error),
        });
      } catch {
        // 连日志都写不出去：到此为止，绝不把异常抛回事件调用方
      }
    }
  };
}

/** 说明与参数 schema 的上限/模型路由字段取自 lib/common/工具契约.js（F9 单源）。 */
const DISPATCH_DESCRIPTION = [
  '唯一发送工具：总控全能力；员工/只读探查仅单条 kind:"session" 给总控，sessionId 只验形状，按账本实时解析。',
  `targets 一次给齐、同一次 dispatch 不要分多次，最多 ${DISPATCH_MAX_BATCH_TARGETS} 项；空/超 ${DISPATCH_MAX_BATCH_TARGETS}/非法整批拒零副作用，单项非法只该项失败。`,
  `new：title、brief 必填；cwd 省略时开进工程根员工资料；preset 缺省；${DISPATCH_ROUTE_PAIR_FIELDS.join('/')} 成对，${DISPATCH_REASONING_FIELD} 需 ${DISPATCH_ROUTE_PAIR_FIELDS[1]}；`,
  'goalId 必填（confirmed、active、未挂别的目标；非最具体告警，requireMostSpecific=true才拒）；newChildGoal 仅总控同笔，三项必填；',
  'requestId/itemKey 幂等；stageId/orderPath/name/part/taskType/writePaths 可选，只读探查 writePaths 必须为空。',
  'session 只传 kind/sessionId/text，禁带 goalId/newChildGoal及新窗字段。',
  'skills 仅总控且 allowWorkerSkills=true，无效整批拒。',
  '返回 {ok,total,succeeded,failed,queued,results}，ok 仅 failed===0；失败 error{name,code,message}；排队带 ticketId/position；cleanupFailed:true 先核对。',
].join('');

/**
 * P164 report_progress：员工中途留检查点。只记进度，不改状态、不代表验收。
 * 身份只看调用会话是不是某个在跑环节（已发 / 进行中）的登记员工窗口，且恰好一条。
 */
const REPORT_PROGRESS_DESCRIPTION = [
  '员工在中途留检查点用：长任务完成一个主要阶段、遇到阻塞、阻塞解除时调用；短任务不必调用。',
  '只记进度，不改状态、不代表验收；验收与收工仍按原规则用 dispatch 的单条 kind:"session" 目标发回执。',
  '身份由宿主注入的调用会话决定：只有账本里 员工窗口 逐字等于本会话、状态为 已发 或 进行中的环节恰好 1 条时才写入；'
    + '没登记、普通窗、总控窗、已待验收或已终态的环节、同一窗口登记了多个在办环节都会拒绝。',
  '参数：summary 必填字符串，进展摘要，去首尾空白后 1–200 字；next / phase / blocker 可选字符串，去首尾空白后各最多 200 字；'
    + 'evidence 可选字符串数组，最多 3 条，每条去首尾空白后 1–300 字。',
  '成功返回 { ok: true, id, at, round }：at 是写进文件的那条带时区偏移的 ISO 时间，round 是写下时该环节的退回次数。',
  '失败返回 { ok: false, error: { name, code, message } }，不抛异常；脚本失败时 message 带脚本原文。',
  '落盘只经该项目账本同目录的 记账.py checkpoint 追加到 进度检查点.jsonl，本工具不直接写任何文件。',
].join('');

/**
 * 开关文件（G95）：按 cwd 命中项目的 账本 同级 指挥开关.json；命中不到才回落控制项目。
 * 以前一律写控制项目，别的项目开出来的窗就把开关记到「超级智能体」去了。
 * @param registryFile 项目登记表
 * @param cwd 新窗目录（dispatch 的 kind:'new'）或调用方自己的 cwd
 * @returns 开关文件绝对路径；登记表里一条项目都没有时 null
 */
export function switchFileFor(registryFile, cwd) {
  const registry = readRegistry(registryFile);
  const project = matchProject(registry, cwd);
  if (project !== null) return path.join(path.dirname(project['账本']), '指挥开关.json');
  return controlFiles(registry).switchFile;
}

/** P301：createWindowQueue / sharedWindowQueue 统一由 lib/common/容量设置.js 提供并在此重导出。 */

/**
 * 注册三个投递工具。
 * @param ctx 宿主上下文，提供 schedule 与 tools 服务
 * @param config patch 行里的 config，取 logFile / registryFile / employeeDir / defaultPreset / python / autoStage
 * @param deps 单测注入点：{ spawn } 换掉起子进程的函数（缺省 spawnSync），生产调用不传
 */
export function apply(ctx, config, deps) {
  const registryFile = nonEmpty(config?.registryFile) || DEFAULT_REGISTRY_FILE;
  const configuredLogFile = nonEmpty(config?.logFile);
  /** P212：员工主动回执与自动回执共用的收件人解析；单测可注入计数包装证明两条路径同源。 */
  const resolveReceipt = typeof deps?.resolveReceipt === 'function' ? deps.resolveReceipt : resolveReceiptRoute;
  /** 员工窗默认目录：相对工程根；config.employeeDir 可覆盖。 */
  const employeeDir = nonEmpty(config?.employeeDir) || DEFAULT_EMPLOYEE_DIR;

  /** P80 自动登记：跑 记账.py 用的解释器；config.python 可覆盖（与 handoff / switch 同一口径）。 */
  const pythonExe = nonEmpty(config?.python) || 'python';

  /**
   * P245：动作入口的插件契约门控（只读，不写账本/项目文件）。
   * 调用方 cwd 命中登记项目时按该项目 账本\插件适配.json 与包内契约比对：
   * 项目契约低于最低支持契约或高于当前契约时拒绝本次动作，兼容模式下只拒绝更新契约才有的动作。
   * 未命中项目/登记表读不到交给后面的 guard 按原口径处理。
   */
  const contractBlockOfExec = (exec) => {
    try {
      const cwd = takeCwd(exec);
      if (cwd === null || cwd === '') return null;
      const registry = readRegistry(registryFile);
      if (registry.ok !== true) return null;
      const project = matchProject(registry, cwd);
      if (project === null) return null;
      const decision = evaluateProjectContractGate({
        ledgerFile: project['账本'],
        requiredContract: 1,
      });
      if (decision.allowed === true) return null;
      return {
        ok: false,
        error: {
          name: 'PluginContractGate',
          code: decision.code,
          message: decision.message,
        },
      };
    } catch {
      // 门控只读异常不扩大拒绝面：后面的守卫与原有校验照常
      return null;
    }
  };

  /**
   * P80 自动登记开关：只有显式写 false 才关。
   * 关掉时一条命令都不跑，只写一行 step=stage-skip reason=disabled。
   */
  const autoStage = config?.autoStage !== false;

  /** P80 自动登记：起子进程的函数；单测用 apply 的第三个参数换成假的，不真跑 python。 */
  const spawnOf = typeof deps?.spawn === 'function' ? deps.spawn : spawnSync;

  /**
   * 派活默认员工预设（P77）：调用方没传 preset 时带上它；config.defaultPreset 可覆盖。
   * 写成空串 = 不指定预设、由宿主用默认（别的项目没装本插件时也能开窗）。
   */
  const defaultPreset = config?.defaultPreset === undefined
    ? DEFAULT_PRESET
    : nonEmpty(config.defaultPreset);

  /**
   * P124：员工默认模型的设置文件位置；config.settingsFile 只在自测里给，正式运行按 DSH_HOME 现算。
   * 不缓存：面板改完下一次派活就按新值走（与读开关文件同一口径）。
   */
  const settingsFileNow = () => {
    const configured = nonEmpty(config?.settingsFile);
    return configured === '' ? path.join(dshHome(), 'storages', SETTINGS_FILE_NAME) : configured;
  };

  /**
   * P124：设置文件里的员工默认模型（defaultProvider / defaultModel / defaultReasoningEffort）。
   * 文件不存在、坏掉、字段不是非空字符串 → 该字段算没写，不报错，也不建文件。
   * @returns { provider, model, reasoningEffort }：空串表示没写
   */
  const modelDefaults = () => {
    const read = readJsonFile(settingsFileNow());
    if (!read.exists || read.error !== undefined) return { ...EMPTY_ROUTE };
    const value = read.value;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY_ROUTE };
    return {
      provider: nonEmpty(value[DEFAULT_PROVIDER_KEY]),
      model: nonEmpty(value[DEFAULT_MODEL_KEY]),
      reasoningEffort: nonEmpty(value[DEFAULT_EFFORT_KEY]),
    };
  };

  /** P207：设置文件里 allowWorkerSkills 逐字为 true 才算开；缺文件、坏文件、缺键或其它类型都按关。 */
  const allowWorkerSkillsEnabled = () => {
    const read = readJsonFile(settingsFileNow());
    if (!read.exists || read.error !== undefined) return false;
    const value = read.value;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      && value[WORKER_SKILLS_SETTING_KEY] === true;
  };

  /**
   * P207：调用方是不是当前生效账本登记的总控（只认本项目账本 总控.sessionId）。
   * 与 guard.js 的判定同一来源：cwd 命中项目取该项目账本，命中不到才看控制项目。
   */
  const callerIsOrchestrator = (exec, fromSessionId) => {
    const sessionId = nonEmpty(fromSessionId);
    if (sessionId === '') return false;
    const registry = readRegistry(registryFile);
    if (!registry.ok) return false;
    const project = matchProject(registry, takeCwd(exec));
    const ledger = project === null ? (controlProject(registry)?.['账本'] ?? '') : project['账本'];
    if (typeof ledger !== 'string' || ledger.trim() === '') return false;
    return readOrchestrator(ledger) === sessionId;
  };

  /**
   * P207：在任何建会话、占槽、投递、写日志之前整批校验 targets[].skills。
   * 任一项带 skills（自己的属性且不是 undefined）就依次验：调用方是总控 → 开关打开 → 类型 → 已安装白名单。
   * @returns { ok:true, authorizations: Map<index, string> } 或 { ok:false, error:{name,code,message} }
   */
  const skillsPlanFor = (targets, exec, fromSessionId) => {
    const holders = [];
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      if (target === null || typeof target !== 'object' || Array.isArray(target)) continue;
      if (!Object.prototype.hasOwnProperty.call(target, 'skills') || target.skills === undefined) continue;
      holders.push({ index, target });
    }
    if (holders.length === 0) return { ok: true, authorizations: new Map() };
    const reject = (code, message) => ({ ok: false, error: { name: 'DispatchInputError', code, message } });
    if (!callerIsOrchestrator(exec, fromSessionId)) {
      return reject('skills_forbidden', 'targets.skills 只认本项目总控调用方；员工、只读探查与其它窗口不能借该字段授权技能。整批未建会话、未投递、零副作用。');
    }
    if (!allowWorkerSkillsEnabled()) {
      return reject('skills_disabled', '设置 allowWorkerSkills 关着（缺省关）：不能按技能授权；先在设置页打开「允许总控按需给员工授权技能」。整批未建会话、未投递、零副作用。');
    }
    const installed = installedSkillsOf();
    const available = [...installed.keys()].sort().join('、') || '（无）';
    const authorizations = new Map();
    for (const { index, target } of holders) {
      const given = target.skills;
      if (!Array.isArray(given)) {
        return reject('skills_invalid_type', `targets[${index}].skills 必须是已安装技能名的字符串数组，收到 ${JSON.stringify(given)}；整批未建会话、未投递、零副作用。`);
      }
      const names = [];
      for (const raw of given) {
        if (typeof raw !== 'string' || raw.trim() === '') {
          return reject('skills_invalid_type', `targets[${index}].skills 每项必须是非空字符串，收到 ${JSON.stringify(raw)}；整批未建会话、未投递、零副作用。`);
        }
        const name = raw.trim();
        if (!installed.has(name)) {
          return reject('skills_unknown', `targets[${index}].skills 含未安装技能 ${JSON.stringify(name)}；只认包内已安装白名单：${available}。整批未建会话、未投递、零副作用。`);
        }
        if (!names.includes(name)) names.push(name);
      }
      if (names.length === 0) continue;
      authorizations.set(index, names.map(name => `${SKILL_AUTH_MARKER}允许使用：${name}；入口：${installed.get(name)}；用已有读文件工具读`).join('\n'));
    }
    return { ok: true, authorizations };
  };

  /**
   * 投递日志位置：config 给了就用它；没给就落到 <DSH_HOME>\logs\指挥-投递.jsonl
   * （与 cordis.patch.yml 的 logFile 同一落点），不再往工程目录里写。
   * 不缓存：DSH_HOME 在进程里改过（单测）也读最新值。
   */
  const logFileNow = () => (configuredLogFile === ''
    ? path.join(dshHome(), ...LOG_RELATIVE)
    : configuredLogFile);

  /** 追加一行投递日志；写失败不影响投递本身。 */
  const writeLog = (entry) => {
    const target = logFileNow();
    try {
      // 新机器上 <DSH_HOME>\logs 可能还不存在：先补目录，再追加。
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, `${JSON.stringify({
        at: new Date().toISOString(),
        tool: null,
        step: null,
        via: null,
        batch: null,
        index: 0,
        // P138：排队相关的四个字段。没排队的行是 queue:null / queuePosition:0；排过队的行见队列日志。
        queue: null,
        queuePosition: 0,
        queueWaitMs: 0,
        ticketId: null,
        fromSessionId: null,
        taskId: null,
        targetSessionId: null,
        messageId: null,
        ok: true,
        error: null,
        ...entry,
      })}\n`, 'utf8');
    } catch {
      // 日志写失败不影响投递本身
    }
  };

  /**
   * P255：派活前的目标必挂预检（dispatch 的 kind:'new' 用这一处）。
   * 缺/非字符串/格式错/不存在/候选（非 confirmed）/非进行中/环节已挂别的目标，
   * 以及同笔 newChildGoal 声明非法或超层数，都在任何建会话、占槽、写日志之外的副作用之前拒绝。
   * P9：非最具体默认只返回 warnings；requireMostSpecific=true 才拒绝。
   * 账本脚本 attach 仍是最终权威。
   */
  const checkGoalForCwd = (rawGoalId, cwd, {
    stageId = '',
    newChildGoal: rawNewChild = undefined,
    allowEmptyChildId = false,
    requireMostSpecific = false,
  } = {}) => {
    const project = matchProject(readRegistry(registryFile), cwd);
    return validateGoalForDispatch({
      ledgerDir: project === null ? '' : path.dirname(project['账本']),
      projectMatched: project !== null,
      cwd,
      goalId: rawGoalId,
      stageId,
      newChildGoal: rawNewChild,
      allowEmptyChildId,
      requireMostSpecific: requireMostSpecific === true,
    });
  };

  // ---------- P274：程序分配编号（记账.py 锁内持久预留） ----------
  const stableCanonical = (value) => {
    if (Array.isArray(value)) return `[${value.map(stableCanonical).join(',')}]`;
    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value).sort();
      return `{${keys.map(key => `${JSON.stringify(key)}:${stableCanonical(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
  };
  const reservationPayloadHash = (request) => createHash('sha256')
    .update(stableCanonical(request), 'utf8').digest('hex');
  const parseReservedStageId = (text) => {
    const match = /编号\s*=\s*([A-Z]{1,2}\d{1,4})/u.exec(String(text ?? ''));
    return match === null ? '' : match[1];
  };
  const reservationLedgerScript = (project) => path.join(path.dirname(project['账本']), '记账.py');
  const runReservationLedger = (project, argv) => spawnSync(
    pythonExe,
    [reservationLedgerScript(project), ...argv],
    {
      cwd: nonEmpty(project?.['根']) || undefined,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    },
  ) ?? { status: 1, stdout: '', stderr: 'python 启动失败' };
  const reservationRecordOf = (project, requestId, itemKey) => {
    const run = runReservationLedger(project, ['stage-status', '--requestId', requestId, '--itemKey', itemKey, '--json']);
    if (run.status !== 0) return null;
    try {
      const value = JSON.parse(String(run.stdout ?? '').trim());
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
      return null;
    }
  };
  const reservationStepOk = (record, step) => record?.步骤?.[step]?.ok === true;
  const reservationStep = (project, requestId, itemKey, step, extra = [], by = '') => {
    const argv = ['stage-step', '--requestId', requestId, '--itemKey', itemKey, '--步骤', step];
    if (by !== '') argv.push('--by', by);
    argv.push(...extra);
    const run = runReservationLedger(project, argv);
    if (run.status === 0) invalidatePromptContext([nonEmpty(project?.['账本'])]);
    return run;
  };
  const reservationToolError = (from, code, message, extra = {}) => ({
    ok: false,
    error: { name: 'DispatchReservationError', code, message, ...extra },
    ...(code === 'request_conflict' ? { request_conflict: true } : {}),
  });

  /** P301：从设置文件现读并交给共享解析器；缺失/损坏都是 1，不再回落 6。 */
  const capacityNow = () => {
    const read = readJsonFile(settingsFileNow());
    if (!read.exists) return resolveCapacity(null, { corrupt: false });
    if (read.error !== undefined) return resolveCapacity(null, { corrupt: true });
    const value = read.value;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return resolveCapacity(null, { corrupt: true });
    }
    return resolveCapacity(value, { corrupt: false });
  };
  const runningWindowsLimit = () => capacityNow().effective;

  /**
   * P248：总控回执收件箱每批上限（设置键 receiptBatchSize，缺省 2，1–4）。
   * 与 maxRunningWindows 读同一份设置文件：每次现读，面板改完下一批就按新值走。
   */
  const receiptBatchSizeNow = () => {
    const read = readJsonFile(settingsFileNow());
    if (!read.exists || read.error !== undefined) return parseReceiptBatchSize(undefined);
    const value = read.value;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return parseReceiptBatchSize(undefined);
    return parseReceiptBatchSize(value[RECEIPT_BATCH_SIZE_KEY]);
  };

  /**
   * P138：一个项在队列里最多等多久（秒）。config.queueTimeoutSeconds 只在自测里给，正式运行用 600。
   */
  const queueTimeoutSeconds = typeof config?.queueTimeoutSeconds === 'number'
    && Number.isFinite(config.queueTimeoutSeconds) && config.queueTimeoutSeconds >= 0
    ? Math.floor(config.queueTimeoutSeconds)
    : DEFAULT_QUEUE_TIMEOUT_SECONDS;

  /**
   * P138：接上进程内唯一的槽位分配器（globalThis 上那一份，lib\switch 的 op=queue 读同一个对象）。
   * configure 是合并语义：单测换进来的假时钟与假 sleep 不会被 apply 冲掉。
   */
  const windowQueue = sharedWindowQueue();
  windowQueue.configure({
    log: writeLog,
    limitOf: runningWindowsLimit,
    timeoutSecondsOf: () => queueTimeoutSeconds,
    // 出队前按登记表对账活跃事件，保证自动验收/外部终态后队列不会被陈旧持有挡住。
    reconcile: () => syncAllCapacityEventHolds(),
  });

  /**
   * P301：重启/新装入时按登记表逐工程对账活跃事件持有；普通派发与事件入口前也调用一次，
   * 这样事件已终态但尚未有人触发对应事件入口时，不会用陈旧占用挡住别的入口。
   */
  const syncAllCapacityEventHolds = () => {
    try {
      const registry = readRegistry(registryFile);
      if (registry.ok !== true || !Array.isArray(registry['项目'])) return;
      for (const project of registry['项目']) {
        const ledgerFile = nonEmpty(project?.['账本']);
        if (ledgerFile === '') continue;
        const root = nonEmpty(project?.['根']) || path.dirname(path.dirname(ledgerFile));
        syncCapacityEventHolds({ root, ledgerFile, capacityPool: windowQueue });
      }
    } catch {
      // 恢复对账失败不阻断插件装载；容量池仍按安全默认串行工作
    }
  };
  syncAllCapacityEventHolds();

  /**
   * P293：重启后队列只在内存，预留仍停在 queued 且无后续步骤的记录写 queue-lost 诊断。
   * 只读扫描登记工程，不写预留、不自动重投；恢复靠同一 requestId/itemKey 重放或按票据查日志对账。
   */
  const diagnoseQueueLost = () => {
    try {
      const registry = readRegistry(registryFile);
      if (registry.ok !== true || !Array.isArray(registry['项目'])) return;
      for (const project of registry['项目']) {
        const ledgerFile = nonEmpty(project?.['账本']);
        if (ledgerFile === '') continue;
        const file = path.join(path.dirname(ledgerFile), '派发预留.json');
        const read = readJsonFile(file);
        if (!read.exists || read.error !== undefined) continue;
        const records = Array.isArray(read.value?.['预留']) ? read.value['预留'] : [];
        for (const rec of records) {
          if (rec === null || typeof rec !== 'object' || rec['状态'] !== 'queued') continue;
          const steps = rec['步骤'] !== null && typeof rec['步骤'] === 'object' ? rec['步骤'] : {};
          const later = Object.keys(steps).filter(step => step !== 'reserved' && step !== 'queued');
          if (later.length > 0) continue;
          const ticketId = nonEmpty(rec['票据']) || nonEmpty(rec?.['队列']?.['票据']);
          writeLog({
            tool: 'dispatch',
            step: 'queue-lost',
            ok: false,
            ticketId: ticketId === '' ? null : ticketId,
            requestId: nonEmpty(rec['requestId']) || null,
            stageId: nonEmpty(rec['编号']) || null,
            goalId: nonEmpty(rec['目标id']) || null,
            reason: 'queue_lost_after_restart',
            error: `重启后队列只在内存，预留 ${nonEmpty(rec['编号']) || '-'} 仍停在 queued（票据 ${ticketId || '无'}）；不自动重投，需同一 requestId/itemKey 重放或按票据查日志对账。`,
          });
        }
      }
    } catch {
      // 诊断失败不影响插件加载与队列
    }
  };
  diagnoseQueueLost();

  /**
   * 本次调用该写哪个 指挥开关.json（G95）：cwd 命中项目就用它，命中不到回落控制项目。
   * @param cwd 新窗目录（dispatch 的 kind:'new'）或调用方自己的 cwd
   */
  const switchFileNow = (cwd = '') => switchFileFor(registryFile, cwd);

  /** 调用方 cwd 命中的项目的账本；一个都不命中时退回控制项目的账本。 */
  const projectLedgerNow = (exec) => {
    const registry = readRegistry(registryFile);
    const project = matchProject(registry, takeCwd(exec));
    return project === null ? (controlProject(registry)?.['账本'] ?? null) : project['账本'];
  };

  /**
   * 目标会话是不是某个已登记项目的总控（P104）。
   * 投给总控的回执用「〔员工回执｜来自 <调用方>〕」，总控往外派仍用「〔系统投递｜来自 总控〕」。
   */
  const targetIsOrchestrator = (sessionId) => {
    const id = nonEmpty(sessionId);
    if (id === '') return false;
    const registry = readRegistry(registryFile);
    if (!registry.ok) return false;
    return registry['项目'].some(project => readOrchestrator(project['账本']) === id);
  };

  /**
   * 调用方没传 cwd 时的员工窗目录：<工程根>\<employeeDir>。
   * 工程根按调用方 cwd 命中的那条登记项目现算（不命中就退回控制项目的根）；目录不存在就建。
   * 算出来的目录必须仍在某条已登记工程根下：employeeDir 写成 ..\..\x 时拒绝，不放它出工程。
   * @returns { cwd } 或 { error }
   */
  const resolveEmployeeCwd = (exec) => {
    const registry = readRegistry(registryFile);
    const project = matchProject(registry, takeCwd(exec)) ?? controlProject(registry);
    const root = nonEmpty(project?.['根']);
    if (root === '') {
      return {
        error: {
          name: 'DispatchConfigError',
          code: 'project_root_unknown',
          message: `算不出工程根：项目登记表 ${registryFile} 里没有可用项目，先把工程根与账本写进去。`,
        },
      };
    }
    const cwd = path.isAbsolute(employeeDir)
      ? path.normalize(employeeDir)
      : path.resolve(root, employeeDir);
    if (matchProject(registry, cwd) === null) {
      return {
        error: inputError(
          `员工目录 ${cwd} 不在任何已登记工程根下（employeeDir=${JSON.stringify(employeeDir)}）；把 employeeDir 写成工程根下面的相对目录。`,
          'employee_dir_outside_project',
        ),
      };
    }
    return { cwd };
  };

  /** 准入判断：通过返回 null；拒绝返回 {ok:false, code, error}，日志已由 guard 写好。 */
  const guard = (tool, args, exec, decision) => evaluateGuard({
    tool,
    args,
    exec,
    log: writeLog,
    registryFile,
    resolveReceipt,
    ...(decision === undefined ? {} : { decision }),
  });

  /** 自动继承：开出来的新会话同时写「会话」与「继承」；写失败只留痕，不影响投递结果。 */
  const inheritSession = (tool, sessionId, fromSessionId, cwd = '') => {
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const switchFile = switchFileNow(cwd);
    if (switchFile === null) return;
    try {
      markInherited(switchFile, sessionId);
    } catch (error) {
      writeLog({
        tool,
        step: 'switch-write-failed',
        fromSessionId,
        targetSessionId: sessionId,
        ok: false,
        error: messageOf(error),
      });
    }
  };

  /**
   * P80 开窗自动登记：把新会话写进该项目的账本（跑 记账.py attach，四步一条命令）。
   *
   * 只有三件事都成立才动手：autoStage 没关、标题解析得出环节编号、新窗 cwd 命中登记表里的项目。
   * 其余写法：stage-skip（disabled / no_stage_id / project_not_registered）、
   * stage-attached（成功，附脚本那一行输出）、stage-fail（脚本不存在、超时、退出码非 0、抛异常）。
   * 任何失败都只写一行日志：开窗已经成功，登记不许反过来影响调用方。
   * @param tool 工具名（统一为 dispatch，只用于日志）
   * @param parts.title 会话标题（带不带〔dispatch〕前缀都行）
   * @param parts.cwd 新窗工作目录（按它命中登记表里的项目）
   * @param parts.sessionId 新会话 id
   * @param parts.fromSessionId 调用方会话 id
   */
  const stageOfOpenWindow = (tool, parts) => {
    const attachGoalId = nonEmpty(parts.goalId);
    const effectiveGoalId = nonEmpty(parts.effectiveGoalId) || attachGoalId;
    const child = parts.newChildGoal !== null && typeof parts.newChildGoal === 'object' ? parts.newChildGoal : null;
    const base = {
      tool,
      fromSessionId: parts.fromSessionId ?? null,
      targetSessionId: parts.sessionId,
      cwd: nonEmpty(parts.cwd) || null,
      ...(effectiveGoalId === '' ? {} : { goalId: effectiveGoalId }),
      ...(child === null ? {} : { parentGoalId: attachGoalId, newChildGoalId: nonEmpty(child.id) || null }),
    };
    let parsedStageId = '';
    const fail = (code, error) => {
      writeLog({
        ...base,
        step: 'stage-fail',
        ok: false,
        stageId: parsedStageId,
        code,
        error,
      });
      const short = String(error).replace(/[\r\n]+/gu, ' ').slice(0, 300);
      const warning = `开窗自动登记失败：环节 ${parsedStageId} 未登记进账本（${code}：${short}）。`
        + `修法：确认编号唯一且未被占用/预留后，用 记账.py attach --id ${parsedStageId} --name "<名称>" --window ${parts.sessionId} --目标 <goalId> 补登；`
        + '若已改登成别的编号，请同步发单/封存，避免自动验收按旧编号找不到封存而静默跳过。';
      return { status: 'failed', reason: code, stageId: parsedStageId, warning };
    };
    try {
      // P9（T22）：带 newChildGoal 时自动完成本次登记，不再因 autoStage=false 拒绝或跳过。
      if (!autoStage && child === null) {
        writeLog({ ...base, step: 'stage-skip', reason: 'disabled', ok: true });
        return { status: 'disabled', reason: 'disabled' };
      }
      const parsed = parseStageTitle(parts.title);
      if (parsed === null) {
        writeLog({ ...base, step: 'stage-skip', reason: 'no_stage_id', ok: true });
        return { status: 'skipped', reason: 'no_stage_id' };
      }
      parsedStageId = parsed.id;
      const project = matchProject(readRegistry(registryFile), nonEmpty(parts.cwd));
      if (project === null) {
        writeLog({ ...base, step: 'stage-skip', reason: 'project_not_registered', ok: true, stageId: parsed.id });
        return { status: 'skipped', reason: 'project_not_registered', stageId: parsed.id };
      }
      const ledgerDir = path.dirname(project['账本']);
      const script = path.join(ledgerDir, '记账.py');
      const args = [script, 'attach', '--id', parsed.id, '--name', parsed.name, '--window', parts.sessionId];
      if (nonEmpty(parts.fromSessionId) !== '') args.push('--by', nonEmpty(parts.fromSessionId));
      // P255：目标必挂；同笔拆解再带新子目标声明（父目标经 --目标 传入，子目标 id 显式给）。
      args.push('--目标', attachGoalId);
      if (child !== null) {
        args.push('--新子目标', nonEmpty(child.title),
          '--新子目标验收口径', nonEmpty(child.acceptance),
          '--新子目标依据', nonEmpty(child.basis));
        if (nonEmpty(child.id) !== '') args.push('--新子目标id', nonEmpty(child.id));
      }
      const run = spawnOf(pythonExe, args, {
        cwd: nonEmpty(project['根']) || ledgerDir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: STAGE_ATTACH_TIMEOUT_MS,
        // 脚本往 stdout 打中文：固定 UTF-8，Node 这时按 utf8 解码才对得上（跟控制台代码页走会成乱码）
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      }) ?? {};
      const printed = [run.stdout, run.stderr]
        .filter(value => typeof value === 'string' && value.trim() !== '')
        .map(value => value.trim())
        .join('\n')
        .trim();
      if (run.error !== undefined && run.error !== null) {
        return fail('spawn_failed', messageOf(run.error));
      }
      if (run.status !== 0) {
        return fail(`exit_${String(run.status)}`, printed === '' ? `记账.py attach 退出码 ${String(run.status)}，没有输出` : printed);
      }
      writeLog({
        ...base,
        step: 'stage-attached',
        ok: true,
        stageId: parsed.id,
        ...(printed === '' ? {} : { detail: printed }),
      });
      invalidatePromptContext([nonEmpty(project?.['账本'])]);
      const attachWarnings = ledgerWarningsOf(run);
      return {
        status: 'registered',
        stageId: parsed.id,
        ...(attachWarnings.length > 0 ? { warnings: attachWarnings } : {}),
      };
    } catch (error) {
      // 连日志都写不出去也到此为止：开窗已经成功，登记不能反过来影响调用方
      try {
        if (parsedStageId === '') {
          writeLog({
            ...base, step: 'stage-fail', ok: false, code: 'unexpected', error: messageOf(error),
          });
          return {
            status: 'failed',
            reason: 'unexpected',
            stageId: '',
            warning: `开窗自动登记失败（unexpected）：${messageOf(error)}。修法：用 记账.py attach 补登该环节并检查登记表与账本。`,
          };
        }
        return fail('unexpected', messageOf(error));
      } catch {
        // 放弃
      }
      return { status: 'failed', reason: 'unexpected', stageId: parsedStageId, warning: '' };
    }
  };

  /**
   * P284：统一写范围守卫（替代 G20/P101 只判 write/edit 的两段钩子）。
   * 挂在 tools/pre-execute 上：每次执行按唯一解析现算身份/任务模式；覆盖
   * write/edit/apply_patch/str_replace_editor、report_progress、document_* 与受限模式的 shell 渠道。
   * @returns null 放行；否则 { kind:'deny', reason, info }
   */
  const employeeScopeDenial = (exec) => {
    const tool = typeof exec?.name === 'string' ? exec.name : '';
    const sessionId = takeSessionId(exec);
    const cwd = takeCwd(exec);
    const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
    const violation = employeeToolViolation({
      tool,
      args: exec?.arguments,
      cwd,
      ledgerFile: projectLedgerNow(exec),
      switchFile: switchFileNow(takeCwd(exec)),
      sessionId,
      registryFile,
      headerPreset,
    });
    if (violation === null) return null;
    writeLog({
      tool,
      step: 'rejected',
      code: violation.code,
      sessionId,
      fromSessionId: sessionId,
      cwd,
      ok: false,
      error: violation.message,
    });
    return {
      kind: 'deny',
      reason: `${violation.message}（${violation.code}）`,
      info: { name: 'EmployeeGuard', code: violation.code },
    };
  };

  if (typeof ctx.on === 'function') {
    /**
     * P284：唯一身份/任务模式解析 + 结构化授权写路径；非文件写工具不误伤（直接 next()）。
     */
    ctx.on('tools/pre-execute', (exec, next) => {
      const denial = employeeScopeDenial(exec);
      return denial === null ? next() : denial;
    });
  }

  /**
   * 目标会话在本进程里的活 Agent；拿不到就给出原因。
   * 判据同宿主 dsh-schedule：`ctx.agents.get(sessionId)` 只返回还在内存里的 Agent，
   * 它自带的 `status` 只有 'running' 与 'idle' 两态（agent-loop 的 get status）。
   * @returns { agent, reason }：agent 为 undefined 时 reason 说明为什么判不出状态
   */
  const liveAgentOf = (sessionId) => {
    const agents = serviceOf(ctx, 'agents');
    if (agents === undefined || agents === null || typeof agents.get !== 'function') {
      return { agent: undefined, reason: '宿主 agents 服务不可用' };
    }
    try {
      const agent = agents.get(sessionId);
      return agent === undefined || agent === null
        ? { agent: undefined, reason: '目标会话不在本进程的存活 Agent 列表里' }
        : { agent, reason: null };
    } catch (error) {
      return { agent: undefined, reason: `agents.get 出错：${messageOf(error)}` };
    }
  };

  /**
   * 选通道。只有「目标是已有会话 + 本进程有它的活 Agent + status 是 running + 有 steer」才走 steer；
   * 新窗口、空闲、判不出状态、没有 steer 一律走 followup（原路径）。
   * @returns { via, agent, reason } reason 非空表示这次为什么没走 steer，会写进日志
   */
  const chooseVia = (request) => {
    const target = request?.target;
    if (target === undefined || target === null || target.kind !== 'session'
      || typeof target.sessionId !== 'string' || target.sessionId === '') {
      return { via: VIA_FOLLOWUP, agent: null, reason: null };
    }
    const looked = liveAgentOf(target.sessionId);
    if (looked.agent === undefined) return { via: VIA_FOLLOWUP, agent: null, reason: looked.reason };
    if (typeof looked.agent.steer !== 'function') {
      return { via: VIA_FOLLOWUP, agent: null, reason: '目标 Agent 没有 steer 方法（宿主版本差异）' };
    }
    const status = looked.agent.status;
    if (status === 'running') return { via: VIA_STEER, agent: looked.agent, reason: null };
    if (status === 'idle') return { via: VIA_FOLLOWUP, agent: null, reason: null };
    return { via: VIA_FOLLOWUP, agent: null, reason: `判不出目标状态（status=${JSON.stringify(status)}）` };
  };

  /**
   * 一条与 schedule 投递同文的 user 消息（前缀一致），给 agent.steer 用。
   *
   * source 必须是「生产者自有 kind」：宿主 V4 会话格式只接受 kind 为非空字符串且不等于 'plugin'
   * 的来源（`format v4 message requires a producer-owned source kind`）。
   * 这条消息对应 deliver() 里真实创建的那条 schedule 任务，所以用宿主 schedule 投递同一形状
   * `{ kind: 'schedule' }`：steer 与 followup 两条通道投出去的归属一致，也不会在落盘时被拒。
   */
  const steerMessage = (text) => ({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'schedule' },
  });

  /**
   * 把会话落盘（同宿主 schedule 的做法），并把结果交回来由调用方决定退路。
   * 宿主的 sessions.flush 没抛错但回 false，等价于「没确认落盘」。
   * @returns { ok, error }：ok 为 true 才算写进会话文件；否则 error 写明原因
   */
  const flushAgent = async (tool, agent, context) => {
    let sessions;
    try {
      sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    } catch (error) {
      const text = `读 sessions 服务出错：${messageOf(error)}`;
      writeLog({ tool, step: 'flush', via: VIA_STEER, ...context, ok: false, error: text });
      return { ok: false, error: text };
    }
    if (sessions === undefined || sessions === null || typeof sessions.flush !== 'function') {
      // 宿主没挂持久化服务：消息本来就只在内存，没有「落盘」可等。
      return { ok: true, error: null };
    }
    try {
      const acknowledged = await sessions.flush(agent.session);
      if (acknowledged === false) {
        const text = 'session persistence did not acknowledge the steer';
        writeLog({ tool, step: 'flush', via: VIA_STEER, ...context, ok: false, error: text });
        return { ok: false, error: text };
      }
      return { ok: true, error: null };
    } catch (error) {
      const text = messageOf(error);
      writeLog({ tool, step: 'flush', via: VIA_STEER, ...context, ok: false, error: text });
      return { ok: false, error: text };
    }
  };

  /**
   * 从目标 Agent 的 inbox 撤回一条还没被消费的 steer 消息。
   * 撤不回（没有 inbox、remove 抛错、已被带走）就返回 false，由调用方决定不再改投。
   */
  const retractSteer = (tool, agent, messageId, context) => {
    try {
      const inbox = agent?.inbox;
      if (inbox === undefined || inbox === null || typeof inbox.remove !== 'function') return false;
      const removed = inbox.remove(messageId);
      writeLog({ tool, step: 'retract', via: VIA_STEER, ...context, messageId, ok: removed === true });
      return removed === true;
    } catch (error) {
      writeLog({
        tool,
        step: 'retract',
        via: VIA_STEER,
        ...context,
        messageId,
        ok: false,
        error: messageOf(error),
      });
      return false;
    }
  };

  /**
   * 建任务 → 按目标状态选通道投递 → 无条件删任务。
   * 目标正在跑一轮时走 agent.steer（同一轮的下一步可见）；其余走 schedule.run（原路径，下一轮）。
   * steer 抛错时退回 schedule.run，保证不丢消息。
   * 删任务失败时结果额外带 cleanupFailed:true（ok 可保持 true，但调用方看得到；任务最迟 1 小时后会再投）。
   * @param tool 记日志用的工具名
   * @param request schedule.create 的请求
   * @param context 日志上下文：batch（单发为 null）与 index（单发为 0）
   * @returns { ok, receipt, taskId, targetSessionId, messageId, cleanupFailed? } 或 { ok:false, error, taskId, receipt? }
   */
  async function deliverOnce(tool, request, context) {
    const { batch, index, fromSessionId = null } = context;
    // 本次投递实际开窗目录：新窗取 schedule.create 的 cwd；向已有会话投递时为 null。
    const cwd = nonEmpty(request?.target?.create?.cwd) || nonEmpty(context.cwd) || null;
    /** 每行日志都带 cwd，便于以后按实际开窗目录核对。 */
    const logLine = entry => writeLog({ cwd, ...entry });
    const channel = chooseVia(request);
    let via = channel.via;
    let taskId = null;
    let targetSessionId = null;
    let messageId = null;
    let cleanupFailed = false;
    let result;
    try {
      const task = await ctx.schedule.create(request);
      taskId = typeof task?.id === 'string' ? task.id : null;
      logLine({
        tool,
        step: 'created',
        via,
        batch,
        index,
        fromSessionId,
        taskId,
        targetSessionId: typeof request?.target?.sessionId === 'string' ? request.target.sessionId : null,
        ok: true,
        ...(channel.reason === null ? {} : { reason: channel.reason }),
      });
      if (taskId === null) {
        result = {
          ok: false,
          error: { name: 'DispatchDeliveryError', code: 'missing_task_id', message: 'schedule create returned no task id' },
          receipt: task,
          taskId: null,
        };
      } else {
        let delivered = null;
        if (channel.via === VIA_STEER) {
          try {
            const message = steerMessage(request.prompt);
            channel.agent.steer(message);
            const liveId = channel.agent.session?.id;
            targetSessionId = typeof liveId === 'string' && liveId !== ''
              ? liveId
              : (typeof request.target?.sessionId === 'string' ? request.target.sessionId : null);
            messageId = message.id;
            const flush = await flushAgent(tool, channel.agent, { batch, index, fromSessionId, taskId, cwd });
            if (flush.ok === true) {
              delivered = {
                receipt: {
                  via: VIA_STEER,
                  steeredAt: new Date().toISOString(),
                  targetSessionId,
                  messageId,
                  taskId,
                },
                targetSessionId,
                messageId,
              };
            } else if (retractSteer(tool, channel.agent, message.id, { batch, index, fromSessionId, taskId, cwd })) {
              // 撤回成功：steer 那条不会再被消费，改投 followup，只送一份。
              via = VIA_FOLLOWUP;
              messageId = null;
              targetSessionId = null;
              logLine({
                tool,
                step: 'fallback',
                via,
                batch,
                index,
                fromSessionId,
                taskId,
                ok: false,
                error: `steer 未落盘（${flush.error}），已撤回这条 steer 消息，改投 schedule.run`,
              });
            } else {
              // 撤不回：steer 那条可能已被下一步取走（已送达），再改投就重复；返回明确的「不确定」码，
              // 不再劝调用方重投——重投可能真的送两遍。日志保留 steer 未确认的原因。
              logLine({
                tool,
                step: 'steer-unconfirmed',
                via: VIA_STEER,
                batch,
                index,
                fromSessionId,
                taskId,
                ok: false,
                error: `steer 未落盘（${flush.error}），且撤回失败；这条可能已被目标的下一步取走（可能已送达），不再劝重投`,
              });
              result = {
                ok: false,
                error: {
                  name: 'DispatchDeliveryError',
                  code: 'steer_delivery_uncertain',
                  message: `steer 没被会话持久化承认（${flush.error}），撤回也失败：这条可能已经进了目标的下一步（可能已送达）。不要再重投；按 taskId 或目标会话日志确认是否已收到。`,
                },
                taskId,
              };
              return result;
            }
          } catch (error) {
            via = VIA_FOLLOWUP;
            logLine({
              tool,
              step: 'fallback',
              via,
              batch,
              index,
              fromSessionId,
              taskId,
              ok: false,
              error: `steer 失败，退回 schedule.run：${messageOf(error)}`,
            });
          }
        }
        if (delivered === null) {
          const receipt = await ctx.schedule.run({ id: taskId });
          targetSessionId = typeof receipt?.lastDelivery?.targetSessionId === 'string'
            ? receipt.lastDelivery.targetSessionId
            : null;
          messageId = typeof receipt?.lastDelivery?.messageId === 'string'
            ? receipt.lastDelivery.messageId
            : null;
          delivered = { receipt, targetSessionId, messageId };
        }
        logLine({ tool, step: 'ran', via, batch, index, fromSessionId, taskId, targetSessionId, messageId, ok: true });
        result = { ok: true, receipt: delivered.receipt, taskId, targetSessionId, messageId };
      }
    } catch (error) {
      logLine({ tool, step: 'error', via, batch, index, fromSessionId, taskId, ok: false, error: messageOf(error) });
      result = { ok: false, error: toError(error), taskId };
    } finally {
      if (taskId !== null) {
        try {
          await ctx.schedule.edit({ id: taskId, action: 'delete' });
          logLine({ tool, step: 'deleted', via, batch, index, fromSessionId, taskId, targetSessionId, messageId, ok: true });
        } catch (error) {
          // P104：删任务失败不再只写日志——结果里带 cleanupFailed，调用方才知道那张任务还挂着。
          cleanupFailed = true;
          logLine({
            tool,
            step: 'error',
            via,
            batch,
            index,
            fromSessionId,
            taskId,
            targetSessionId,
            messageId,
            cleanupFailed: true,
            ok: false,
            error: messageOf(error),
          });
        }
      }
      // result 是同一对象引用：提前 return 的分支也能在这里补上 cleanupFailed。
      if (cleanupFailed && result !== null && typeof result === 'object') {
        result.cleanupFailed = true;
      }
    }
    return result;
  }

  // ---------- P248：总控回执收件箱 ----------
  // 发往项目总控的回执类消息先进队列、不各自唤起总控；按 receiptBatchSize（缺省 2，1–4）分批，
  // 每批合成一条消息投给总控。队列按总控会话分开，持久化到 <DSH_HOME>\storages\总控回执收件箱.json（原子写）。
  // 首条入队后短暂去抖（≤5 秒）以便合批；总控 running 时不投，等它 idle 再投；投完一批队列仍有剩余时，
  // 等总控下一次 idle 再自动投下一批（新的一次唤起）。总控不轮询、不等待。
  // 只收回执类：员工/只读探查短回执（dispatch kind:'session' 且来源是员工窗）、
  // 自动验收通知（acceptance_auto / acceptance_shadow）、旧自动回执（auto_receipt，带 回执.md 路径）；
  // 总控派单、handoff、用户消息等其它投递原样走 deliverOnce，不进收件箱。
  // P251/P312（G279）：回执类分两类——触发类（员工/只读探查短回执、旧自动回执、P312 起的 enforce
  // 自动验收执行通知 acceptance_auto）与通知类（仅 acceptance_shadow 影子诊断）。
  // 通知类只是验收证据入口，不单独成批；只有本批同时含至少一条触发类时才随批投出，队列里只有通知时
  // 保持排队不投、不安排投递定时器、不唤起总控，下一条触发类到达后并入同一批（批内触发类在前）。
  // 验收通知作为触发类可单独唤醒/成批；重启恢复时按通道重算 kind，旧持久 notice 随之升级。
  // 失败保留在队列按有上限（3 次）重试并逐次记日志；已终态环节（pass/conditional/reject/作废）的过期回执丢弃并记日志。
  // 通知类的终态豁免只认验收引擎本轮真的把环节改到终态（terminalExempt/engineTerminal），不再无条件保留。

  /** 收件箱文件路径：config.receiptInboxFile（单测）或缺省 <DSH_HOME>\storages\总控回执收件箱.json。 */
  const receiptInboxFileNow = () => {
    const configured = nonEmpty(config?.receiptInboxFile);
    return configured === '' ? path.join(dshHome(), ...RECEIPT_INBOX_FILE) : configured;
  };

  /** 目标总控会话此刻在哪份账本里（登记表按 总控.sessionId 反查）。 */
  const orchestratorLedgerOf = (sessionId) => {
    const id = nonEmpty(sessionId);
    if (id === '') return '';
    const registry = readRegistry(registryFile);
    if (!registry.ok) return '';
    for (const project of registry['项目'] ?? []) {
      if (readOrchestrator(project['账本']) === id) return nonEmpty(project['账本']);
    }
    return '';
  };

  /**
   * 一条回执对应的环节：stageId 明确给了就按 id；否则按来源窗口匹配 环节[].员工窗口；
   * 再不行按标题解析编号。返回 { id, name, status, ledgerFile } 或 null（读不出账本按没有处理）。
   */
  const receiptStageOf = (item) => {
    try {
      const ledgerFile = nonEmpty(item?.ledgerFile) || orchestratorLedgerOf(item?.targetSessionId);
      if (ledgerFile === '') return null;
      const read = readJsonFile(ledgerFile);
      if (!read.exists || read.error !== undefined) return null;
      const value = read.value;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
      const parts = Array.isArray(value['环节']) ? value['环节'] : [];
      const stageId = nonEmpty(item?.stageId);
      const windowId = nonEmpty(item?.fromSessionId);
      let stage = null;
      if (stageId !== '') stage = parts.find(part => part?.['id'] === stageId) ?? null;
      if (stage === null && windowId !== '') stage = parts.find(part => part?.['员工窗口'] === windowId) ?? null;
      if (stage === null) {
        const parsed = parseStageTitle(nonEmpty(item?.title));
        if (parsed !== null) stage = parts.find(part => part?.['id'] === parsed.id) ?? null;
      }
      if (stage === null) return null;
      return {
        id: nonEmpty(stage['id']),
        name: nonEmpty(stage['名称']),
        status: nonEmpty(stage['状态']),
        round: Number.isFinite(Number(stage['退回次数'] ?? 0)) ? Math.trunc(Number(stage['退回次数'] ?? 0)) : 0,
        windowId: typeof stage['员工窗口'] === 'string' ? stage['员工窗口'] : '',
        ledgerFile,
      };
    } catch {
      return null;
    }
  };

  const receiptInbox = (() => {
    /** queues：总控会话 id → 按到达顺序排列的回执项。 */
    const queues = {};
    const batchSeq = {};
    /** P295：持久去重记录（键 → { source, windowId, stageId, round, status, textHash, receiptId, at }）。 */
    const dedupe = {};
    /** 总控此刻状态：'running' / 'idle'；没见过的按空闲（重启后可立刻投）。 */
    const statusOf = new Map();
    /** true = 已投过一批且队列仍有剩余，等总控下一次 idle 再投下一批。 */
    const armed = new Map();
    const timers = new Map();
    const flushing = new Set();
    const kickAfter = new Set();
    const exhaustedNotified = new Set();
    let seq = 0;

    /** P251：条目类别（'notice' 通知类 / 'trigger' 触发类）；旧队列没写 kind 时按通道推回。 */
    const kindOf = (item) => (nonEmpty(item?.kind) === 'notice' || nonEmpty(item?.kind) === 'trigger'
      ? nonEmpty(item.kind)
      : receiptKindOfChannel(nonEmpty(item?.channel)));

    const attemptOf = (item) => (Number.isInteger(item?.attempts) ? item.attempts : 0);

    /** P251/P312：影子通知的终态豁免只认本轮引擎写下的 engineTerminal；触发类沿用 terminalExempt，
     * 并兼容旧持久验收通知升级前留下的 engineTerminal。 */
    const terminalExemptOf = (item) => (kindOf(item) === 'notice'
      ? item?.engineTerminal === true
      : (item?.terminalExempt === true || item?.engineTerminal === true));

    const debounceMs = () => (typeof config?.receiptDebounceMs === 'number'
      && Number.isFinite(config.receiptDebounceMs) && config.receiptDebounceMs >= 0
      ? Math.floor(config.receiptDebounceMs)
      : RECEIPT_DEBOUNCE_MS);
    const retryDelayMs = () => (typeof config?.receiptRetryDelayMs === 'number'
      && Number.isFinite(config.receiptRetryDelayMs) && config.receiptRetryDelayMs >= 0
      ? Math.floor(config.receiptRetryDelayMs)
      : RECEIPT_RETRY_DELAY_MS);

    const log = (entry) => {
      try {
        writeLog({ tool: 'receipt_inbox', ...entry });
      } catch {
        // 日志写失败不影响收件箱
      }
    };

    const hasQueue = (orch) => Array.isArray(queues[orch]) && queues[orch].length > 0;

    /** P251：队列里是否还有可投递（未到重试上限）的触发类条目；只有通知时不排投递、不唤起总控。 */
    const hasEligibleTrigger = (orch) => (queues[orch] ?? []).some(item => kindOf(item) === 'trigger'
      && item?.held !== 'run-end'
      && attemptOf(item) < RECEIPT_MAX_ATTEMPTS);

    /** 原子写：先写同目录临时文件再 rename 覆盖；失败只记日志，内存队列照常。 */
    const persist = () => {
      const file = receiptInboxFileNow();
      const snapshot = {};
      for (const [orch, list] of Object.entries(queues)) {
        if (Array.isArray(list) && list.length > 0) snapshot[orch] = list;
      }
      const payload = `${JSON.stringify({ version: 2, updatedAt: new Date().toISOString(), queues: snapshot, batchSeq, dedupe }, null, 2)}\n`;
      const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(temp, payload, 'utf8');
        fs.renameSync(temp, file);
        return true;
      } catch (error) {
        log({ step: 'inbox-persist-failed', ok: false, error: messageOf(error), file });
        try { fs.rmSync(temp, { force: true }); } catch { /* 临时文件清不掉也不影响队列 */ }
        return false;
      }
    };

    /** 启动时恢复队列；恢复后对每个非空队列按去抖排一次投递（总控状态未知按空闲）。 */
    const load = () => {
      const read = readJsonFile(receiptInboxFileNow());
      if (!read.exists || read.error !== undefined) return 0;
      const value = read.value;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return 0;
      const raw = value.queues !== null && typeof value.queues === 'object' && !Array.isArray(value.queues) ? value.queues : {};
      let restored = 0;
      for (const [orch, list] of Object.entries(raw)) {
        const id = nonEmpty(orch);
        if (id === '' || !Array.isArray(list)) continue;
        const items = [];
        for (const item of list) {
          if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
          if (typeof item.id !== 'string' || item.id === '' || typeof item.prompt !== 'string') continue;
          const rawChannel = nonEmpty(item.channel);
          const channel = rawChannel || 'dispatch';
          const persistedKind = nonEmpty(item.kind);
          // P312（G279）：按当前通道分类重算 kind，旧持久 acceptance_auto/notice 升级为 trigger；
          // 影子诊断仍为 notice。旧持久通知（kind 为 notice，或无 kind 的验收/影子通道）的
          // terminalExempt 是无条件豁免，不恢复；只认 engineTerminal 这个本轮真实标记。
          const legacyNotice = persistedKind === 'notice'
            || (persistedKind === '' && (channel === 'acceptance_auto' || channel === 'acceptance_shadow'));
          items.push({
            id: item.id,
            at: nonEmpty(item.at),
            channel,
            kind: receiptKindOfChannel(channel),
            title: nonEmpty(item.title),
            prompt: item.prompt,
            fromSessionId: nonEmpty(item.fromSessionId) || null,
            targetSessionId: id,
            stageId: nonEmpty(item.stageId),
            stageName: nonEmpty(item.stageName),
            ledgerFile: nonEmpty(item.ledgerFile),
            // P292：统一收工收件箱字段；旧条目没有这些字段时保持缺省、按旧行为投递。
            ...(Number.isInteger(item.round) ? { round: item.round } : {}),
            ...(typeof item.complete === 'boolean' ? { complete: item.complete } : {}),
            ...(item.held === 'run-end' ? { held: 'run-end' } : {}),
            ...(typeof item.status === 'string' && item.status !== '' ? { status: item.status } : {}),
            ...(typeof item.turnBoundary === 'number' ? { turnBoundary: item.turnBoundary } : {}),
            ...(typeof item.endCode === 'string' && item.endCode !== '' ? { endCode: item.endCode } : {}),
            ...(item.priority === true ? { priority: true } : {}),
            attempts: Number.isInteger(item.attempts) && item.attempts >= 0 ? item.attempts : 0,
            // P251/P312：旧notice 条目的 terminalExempt 是无条件豁免，不恢复；engineTerminal 保留。
            ...(item.engineTerminal === true ? { engineTerminal: true, ...(item.terminalExempt === true ? { terminalExempt: true } : {}) }
              : (rawChannel !== '' && !legacyNotice && item.terminalExempt === true ? { terminalExempt: true } : {})),
            ...(nonEmpty(item.lastError) === '' ? {} : { lastError: nonEmpty(item.lastError) }),
          });
        }
        if (items.length > 0) {
          queues[id] = items;
          restored += items.length;
        }
      }
      if (value.batchSeq !== null && typeof value.batchSeq === 'object' && !Array.isArray(value.batchSeq)) {
        for (const [orch, number] of Object.entries(value.batchSeq)) {
          if (Number.isInteger(number) && number >= 0) batchSeq[orch] = number;
        }
      }
      if (value.dedupe !== null && typeof value.dedupe === 'object' && !Array.isArray(value.dedupe)) {
        for (const [key, record] of Object.entries(value.dedupe)) {
          if (typeof key !== 'string' || key === '') continue;
          if (record === null || typeof record !== 'object' || Array.isArray(record)) continue;
          dedupe[key] = {
            source: nonEmpty(record.source),
            windowId: nonEmpty(record.windowId),
            stageId: nonEmpty(record.stageId),
            round: Number.isFinite(Number(record.round)) ? Math.trunc(Number(record.round)) : 0,
            status: nonEmpty(record.status),
            textHash: nonEmpty(record.textHash),
            receiptId: nonEmpty(record.receiptId),
            at: nonEmpty(record.at) || new Date().toISOString(),
          };
        }
      }
      return restored;
    };

    const clearTimer = (orch) => {
      const timer = timers.get(orch);
      if (timer === undefined) return;
      try { clearTimeout(timer); } catch { /* 清不掉也无影响 */ }
      timers.delete(orch);
    };

    /** 排队一次 flush：总控 running 或正等下一次 idle（armed）时不排。 */
    const schedule = (orch, delayMs) => {
      if (!hasQueue(orch) || !hasEligibleTrigger(orch)) return;
      if (statusOf.get(orch) === 'running') return;
      if (armed.get(orch) === true) return;
      if (timers.has(orch)) return;
      const timer = setTimeout(() => {
        timers.delete(orch);
        void flush(orch);
      }, Math.max(0, delayMs));
      if (timer !== null && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
      timers.set(orch, timer);
    };

    const sourceLabelOf = (item) => {
      const channel = nonEmpty(item?.channel);
      if (channel === 'auto_receipt') return '自动回执';
      if (channel === 'acceptance_auto') return '自动验收执行通知';
      if (channel === 'acceptance_shadow') return '自动验收影子诊断';
      if (channel === 'report_result') return receiptLabelOf(nonEmpty(item?.status));
      return '员工回执';
    };

    /** 每条的环节标识：先认此刻账本，再把入队时记下的标识补上。 */
    const stageLabelOf = (item) => {
      const stage = receiptStageOf(item);
      if (stage !== null && stage.id !== '') {
        return `｜环节：${stage.id}${stage.name === '' ? '' : ` ${stage.name}`}`;
      }
      const id = nonEmpty(item?.stageId);
      const name = nonEmpty(item?.stageName);
      if (id !== '') return `｜环节：${id}${name === '' ? '' : ` ${name}`}`;
      const parsed = parseStageTitle(nonEmpty(item?.title));
      if (parsed !== null) return `｜环节：${parsed.id} ${parsed.name}`;
      const title = nonEmpty(item?.title);
      return title === '' ? '' : `｜环节：${title}`;
    };

    /** 合成一条投递给总控的消息：批次头写清本批条数、队列余数、本批验完即可收工与自动续投；每条原文保留。 */
    const buildMerged = (orch, batch, batchNo, remaining) => {
      const lines = [
        `〔总控回执收件箱｜第 ${batchNo} 批｜本批 ${batch.length} 条｜队列余 ${remaining} 条〕`,
        '本批验完即可收工；剩余回执由插件在总控空闲时自动投下一批并唤起（总控不轮询、不等待、不自己开自动续轮）。',
      ];
      batch.forEach((item, index) => {
        const from = nonEmpty(item.fromSessionId);
        lines.push(`〔${index + 1}/${batch.length}｜来源：${sourceLabelOf(item)}${from === '' ? '' : `｜来自 ${from}`}${stageLabelOf(item)}｜通道：${nonEmpty(item.channel) || 'dispatch'}〕`);
        lines.push(item.prompt);
      });
      return {
        title: dispatchTitle(`总控回执收件箱·${batch.length === 1 ? sourceLabelOf(batch[0]) : '多通道'}`),
        prompt: lines.join('\n'),
        timing: { kind: 'after', after_seconds: FALLBACK_DELAY_SECONDS },
        target: { kind: 'session', sessionId: orch },
      };
    };

    async function flush(orch) {
      const id = nonEmpty(orch);
      if (id === '' || !hasQueue(id)) return;
      if (statusOf.get(id) === 'running') return;
      if (armed.get(id) === true) return;
      if (flushing.has(id)) {
        kickAfter.add(id);
        return;
      }
      // 丢弃已终态/已换轮的过期回执/通知，并记日志（P292：round 校验先于终态校验）。
      let dropped = false;
      const kept = [];
      for (const item of queues[id]) {
        const stage = receiptStageOf(item);
        if (stage !== null && Number.isInteger(item.round) && Number.isInteger(stage.round)
          && stage.round !== item.round) {
          log({
            step: 'inbox-dropped',
            reason: 'round_changed',
            ok: true,
            targetSessionId: id,
            receiptId: item.id,
            channel: item.channel ?? null,
            kind: kindOf(item),
            stageId: stage.id === '' ? (nonEmpty(item.stageId) || null) : stage.id,
            round: item.round,
            stageRound: stage.round,
          });
          dropped = true;
          continue;
        }
        if (stage !== null && TERMINAL_STAGE_STATUSES.has(stage.status) && !terminalExemptOf(item)) {
          log({
            step: 'inbox-dropped',
            reason: 'stage_terminal',
            ok: true,
            targetSessionId: id,
            receiptId: item.id,
            channel: item.channel ?? null,
            kind: kindOf(item),
            stageId: stage.id === '' ? (nonEmpty(item.stageId) || null) : stage.id,
            stageStatus: stage.status,
          });
          dropped = true;
          continue;
        }
        if (stage !== null && stage.id !== '') {
          item.stageId = stage.id;
          item.stageName = stage.name;
          item.ledgerFile = stage.ledgerFile;
          if (Number.isInteger(stage.round) && !Number.isInteger(item.round)) item.round = stage.round;
        }
        kept.push(item);
      }
      if (dropped) {
        if (kept.length === 0) delete queues[id];
        else queues[id] = kept;
        persist();
      }
      const queue = queues[id] ?? [];
      if (queue.length === 0) {
        armed.delete(id);
        return;
      }
      const visible = queue.filter(item => item?.held !== 'run-end');
      if (visible.length === 0) return;
      const eligible = visible.filter(item => (Number.isInteger(item.attempts) ? item.attempts : 0) < RECEIPT_MAX_ATTEMPTS);
      if (eligible.length === 0) {
        const key = `${id}|${queue.map(item => item.id).join(',')}`;
        if (!exhaustedNotified.has(key)) {
          exhaustedNotified.add(key);
          log({
            step: 'inbox-retry-exhausted',
            ok: false,
            targetSessionId: id,
            receipts: queue.map(item => item.id),
            attempts: RECEIPT_MAX_ATTEMPTS,
            error: `投递失败已达重试上限（${RECEIPT_MAX_ATTEMPTS} 次），回执留在队列不丢，不再自动重试。`,
          });
        }
        return;
      }
      // P251：通知类不单独成批；可投条目里没有触发类时保持排队、不投、不唤起总控。
      const eligibleTriggers = eligible.filter(item => kindOf(item) === 'trigger');
      if (eligibleTriggers.length === 0) return;
      const eligibleNotices = eligible.filter(item => kindOf(item) !== 'trigger');
      const batchLimit = receiptBatchSizeNow();
      // P295：阻塞/质疑（priority）优先即时成批，不合批、不等普通批次；其余维持 P251 旧口径。
      const priorityTriggers = eligibleTriggers.filter(item => item?.priority === true);
      const batch = priorityTriggers.length > 0
        ? priorityTriggers.slice(0, batchLimit)
        : [
          ...eligibleTriggers.slice(0, batchLimit),
          ...eligibleNotices.slice(0, Math.max(0, batchLimit - eligibleTriggers.length)),
        ];
      const batchIds = new Set(batch.map(item => item.id));
      const remaining = visible.length - batch.length;
      batchSeq[id] = (Number.isInteger(batchSeq[id]) ? batchSeq[id] : 0) + 1;
      const batchNo = batchSeq[id];
      flushing.add(id);
      let delivered;
      try {
        const merged = buildMerged(id, batch, batchNo, remaining);
        log({
          step: 'inbox-batch-start',
          ok: true,
          targetSessionId: id,
          batchNo,
          batchCount: batch.length,
          remaining,
          receipts: batch.map(item => item.id),
        });
        delivered = await deliverOnce('receipt_inbox', merged, {
          batch: null,
          index: 0,
          fromSessionId: 'receipt-inbox',
          cwd: nonEmpty(batch[0]?.cwd) || null,
        });
      } catch (error) {
        delivered = { ok: false, error: toError(error) };
      } finally {
        flushing.delete(id);
      }
      if (delivered?.ok === true) {
        clearTimer(id);
        queues[id] = (queues[id] ?? []).filter(item => !batchIds.has(item.id));
        if (queues[id].length === 0) delete queues[id];
        persist();
        const left = queues[id]?.length ?? 0;
        log({
          step: 'inbox-batch-delivered',
          ok: true,
          targetSessionId: id,
          batchNo,
          batchCount: batch.length,
          remaining: left,
          receipts: batch.map(item => item.id),
          channels: [...new Set(batch.map(item => nonEmpty(item.channel) || 'dispatch'))],
          taskId: delivered.taskId ?? null,
          messageId: delivered.messageId ?? null,
        });
        // P251：剩余里还有可投的触发类才等下一次 idle 自动续投；只剩通知就留在队列等新触发类，不自动唤起。
        if (left > 0 && hasEligibleTrigger(id)) armed.set(id, true);
        else armed.delete(id);
      } else {
        const error = messageOf(delivered?.error ?? '投递失败');
        for (const item of batch) {
          item.attempts = (Number.isInteger(item.attempts) ? item.attempts : 0) + 1;
          item.lastError = error;
        }
        persist();
        const maxAttempts = Math.max(...batch.map(item => item.attempts));
        log({
          step: 'inbox-delivery-failed',
          ok: false,
          targetSessionId: id,
          batchNo,
          batchCount: batch.length,
          remaining,
          attempts: maxAttempts,
          receipts: batch.map(item => item.id),
          taskId: delivered?.taskId ?? null,
          error,
        });
        if (batch.some(item => item.attempts < RECEIPT_MAX_ATTEMPTS)) {
          schedule(id, retryDelayMs());
        } else {
          log({
            step: 'inbox-retry-exhausted',
            ok: false,
            targetSessionId: id,
            batchNo,
            attempts: maxAttempts,
            receipts: batch.map(item => item.id),
            error: `投递失败已达重试上限（${RECEIPT_MAX_ATTEMPTS} 次），回执留在队列不丢，不再自动重试。`,
          });
        }
      }
      if (kickAfter.has(id)) {
        kickAfter.delete(id);
        if (hasQueue(id) && statusOf.get(id) !== 'running' && armed.get(id) !== true) schedule(id, 0);
      }
    }

    /**
     * 入队一条回执类消息。返回给调用方的形状与 deliverOnce 兼容：
     * { ok:true, queued:true, inbox:true, targetSessionId, messageId:null, taskId:null, id }
     * 或已终态环节被丢弃 { ok:true, dropped:true, inbox:true, ... }。
     */
    const enqueue = (tool, request, context) => {
      const targetSessionId = nonEmpty(request?.target?.sessionId);
      const prompt = typeof request?.prompt === 'string' ? request.prompt : '';
      if (targetSessionId === '' || prompt === '') {
        return {
          ok: false,
          error: inputError('收件箱收据缺少目标会话或正文。', 'inbox_item_invalid'),
        };
      }
      seq += 1;
      const channel = nonEmpty(tool) || 'dispatch';
      const kind = receiptKindOfChannel(channel);
      // P251/P312：终态豁免只认验收引擎本轮真的把环节改到终态时给的 stageTerminalExempt；
      // 触发类（含验收通知）记 terminalExempt，影子通知另记 engineTerminal；只在标记为 true 时保留。
      const terminalExempt = context?.stageTerminalExempt === true;
      const item = {
        id: `rcpt-${Date.now().toString(36)}-${seq}-${randomUUID().slice(0, 8)}`,
        at: new Date().toISOString(),
        channel,
        kind,
        title: nonEmpty(request?.title),
        prompt,
        fromSessionId: nonEmpty(context?.fromSessionId) || null,
        targetSessionId,
        stageId: nonEmpty(context?.stageId),
        stageName: '',
        ledgerFile: '',
        attempts: 0,
        // P292：统一收工收件箱字段（旧调用不传时缺省，行为不变）。
        ...(Number.isInteger(context?.round) ? { round: context.round } : {}),
        ...(typeof context?.complete === 'boolean' ? { complete: context.complete } : {}),
        ...(context?.held === true ? { held: 'run-end' } : {}),
        ...(typeof context?.status === 'string' && context.status !== '' ? { status: context.status } : {}),
        ...(typeof context?.turnBoundary === 'number' ? { turnBoundary: context.turnBoundary } : {}),
        ...(context?.priority === true ? { priority: true } : {}),
        ...(terminalExempt ? { terminalExempt: true, ...(kind === 'notice' ? { engineTerminal: true } : {}) } : {}),
        ...(nonEmpty(context?.cwd) === '' ? {} : { cwd: nonEmpty(context.cwd) }),
      };
      const stage = receiptStageOf(item);
      if (stage !== null) {
        item.stageId = stage.id;
        item.stageName = stage.name;
        item.ledgerFile = stage.ledgerFile;
        if (!Number.isInteger(item.round) && Number.isInteger(stage.round)) item.round = stage.round;
        if (Number.isInteger(item.round) && Number.isInteger(stage.round) && stage.round !== item.round) {
          log({
            step: 'inbox-dropped',
            reason: 'round_changed',
            ok: true,
            targetSessionId,
            receiptId: item.id,
            channel: item.channel,
            kind: item.kind,
            stageId: stage.id,
            round: item.round,
            stageRound: stage.round,
            queueLength: queues[targetSessionId]?.length ?? 0,
          });
          return {
            ok: true,
            dropped: true,
            inbox: true,
            targetSessionId,
            messageId: null,
            taskId: null,
            id: item.id,
          };
        }
        if (stage.id !== '' && TERMINAL_STAGE_STATUSES.has(stage.status) && !terminalExemptOf(item)) {
          log({
            step: 'inbox-dropped',
            reason: 'stage_terminal',
            ok: true,
            targetSessionId,
            receiptId: item.id,
            channel: item.channel,
            kind: item.kind,
            stageId: stage.id,
            stageStatus: stage.status,
            queueLength: queues[targetSessionId]?.length ?? 0,
          });
          return {
            ok: true,
            dropped: true,
            inbox: true,
            targetSessionId,
            messageId: null,
            taskId: null,
            id: item.id,
          };
        }
      }
      if (!Array.isArray(queues[targetSessionId])) queues[targetSessionId] = [];
      queues[targetSessionId].push(item);
      persist();
      log({
        step: 'inbox-enqueued',
        ok: true,
        targetSessionId,
        receiptId: item.id,
        channel: item.channel,
        kind: item.kind,
        fromSessionId: item.fromSessionId,
        stageId: item.stageId === '' ? null : item.stageId,
        stageName: item.stageName === '' ? null : item.stageName,
        round: Number.isInteger(item.round) ? item.round : null,
        complete: item.complete === true,
        held: nonEmpty(item.held) || null,
        title: item.title === '' ? null : item.title,
        queueLength: queues[targetSessionId].length,
      });
      // P251/P312：只有通知类（影子诊断）的队列不安排投递定时器、不唤起总控；
      // 触发类（含验收通知）入队即可排投递，总控 running 时等 idle。
      if (item.priority === true) {
        // P295：阻塞/质疑立即优先转达：不等去抖、不等 idle 批，总控 running 时仍在 idle 后立刻投。
        armed.delete(targetSessionId);
        clearTimer(targetSessionId);
        if (statusOf.get(targetSessionId) !== 'running') schedule(targetSessionId, 0);
      } else if (hasEligibleTrigger(targetSessionId) && armed.get(targetSessionId) !== true) {
        schedule(targetSessionId, debounceMs());
      }
      return {
        ok: true,
        queued: true,
        inbox: true,
        targetSessionId,
        messageId: null,
        taskId: null,
        id: item.id,
      };
    };

    /**
     * 宿主 agent/status：记总控状态；总控 running 时不投，回到 idle 且队列有货就立刻投下一批。
     * 任何异常都吞掉，绝不影响宿主事件。
     */
    const onAgentStatus = (payload) => {
      try {
        const id = nonEmpty(payload?.agent?.session?.id);
        const status = payload?.status;
        if (id === '') return;
        if (!statusOf.has(id) && !hasQueue(id) && !targetIsOrchestrator(id)) return;
        if (status === 'running') {
          statusOf.set(id, 'running');
          clearTimer(id);
          return;
        }
        if (status !== 'idle') return;
        statusOf.set(id, 'idle');
        if (hasQueue(id)) {
          armed.delete(id);
          schedule(id, 0);
        }
      } catch {
        // 收件箱状态跟踪失败不影响宿主事件与员工收工
      }
    };

    /**
     * P292：释放 held:'run-end' 的完成类员工回报。
     * - advance=true：正常结束/等价记录已确认或人工已接管，清 held 并按 trigger 批次规则排投递；
     * - advance=false + endCode：异常结束，清 held 并在正文前置诊断标记，不唤起状态推进；
     * - advance=false 无 endCode：只清 held（round_changed/stage_terminal 由 flush 校验丢弃）。
     */
    const release = (options = {}) => {
      const stageId = nonEmpty(options.stageId);
      const windowId = nonEmpty(options.windowId);
      const round = Number.isInteger(options.round) ? options.round : null;
      const advance = options.advance === true;
      const endCode = nonEmpty(options.endCode);
      const reasons = Array.isArray(options.reasons) ? options.reasons.filter(item => typeof item === 'string' && item !== '') : [];
      let released = 0;
      const touched = new Set();
      for (const [orch, list] of Object.entries(queues)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item === null || typeof item !== 'object' || item.held !== 'run-end') continue;
          if (stageId !== '' && nonEmpty(item.stageId) !== '' && item.stageId !== stageId) continue;
          if (windowId !== '' && nonEmpty(item.fromSessionId) !== '' && item.fromSessionId !== windowId) continue;
          if (round !== null && Number.isInteger(item.round) && item.round !== round) continue;
          delete item.held;
          if (!advance && endCode !== '') {
            item.endCode = endCode;
            const label = `〔结束状态：${endCode}；未推进待验收${reasons.length > 0 ? `；原因：${reasons.join('、')}` : ''}〕`;
            if (!String(item.prompt).startsWith('〔结束状态：')) item.prompt = `${label}\n${item.prompt}`;
          }
          released += 1;
          touched.add(orch);
        }
      }
      if (released > 0) {
        persist();
        for (const orch of touched) {
          if (hasEligibleTrigger(orch) && armed.get(orch) !== true) schedule(orch, debounceMs());
        }
      }
      return { ok: true, released };
    };

    /** P292：重启时回放 held 条目（收件箱即持久载体，不新增状态文件）。 */
    const heldEntries = () => {
      const out = [];
      for (const [orch, list] of Object.entries(queues)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item !== null && typeof item === 'object' && item.held === 'run-end') {
            out.push({ ...item, targetSessionId: orch });
          }
        }
      }
      return out;
    };

    /** 启动：恢复持久队列并排投递；恢复了几条写一行日志。 */
    const restored = load();
    if (restored > 0) {
      log({ step: 'inbox-restored', ok: true, count: restored, remaining: Object.fromEntries(Object.entries(queues).map(([k, v]) => [k, v.length])) });
      for (const orch of Object.keys(queues)) schedule(orch, debounceMs());
    }

    return {
      enqueue,
      onAgentStatus,
      flush,
      release,
      heldEntries,
      dedupePeek: (key) => (Object.hasOwn(dedupe, key) ? { ...dedupe[key] } : null),
      dedupeClaim: (key, record = {}) => {
        if (Object.hasOwn(dedupe, key)) return { ok: false, existing: { ...dedupe[key] } };
        dedupe[key] = {
          source: nonEmpty(record.source),
          windowId: nonEmpty(record.windowId),
          stageId: nonEmpty(record.stageId),
          round: Number.isFinite(Number(record.round)) ? Math.trunc(Number(record.round)) : 0,
          status: nonEmpty(record.status),
          textHash: nonEmpty(record.textHash),
          receiptId: '',
          at: new Date().toISOString(),
        };
        return { ok: true };
      },
      dedupeUpdate: (key, patch = {}) => {
        if (!Object.hasOwn(dedupe, key)) return { ok: false };
        dedupe[key] = {
          ...dedupe[key],
          ...(nonEmpty(patch.receiptId) === '' ? {} : { receiptId: nonEmpty(patch.receiptId) }),
          at: new Date().toISOString(),
        };
        persist();
        return { ok: true };
      },
      dedupeRelease: (key) => {
        if (!Object.hasOwn(dedupe, key)) return { ok: false };
        const hadReceipt = nonEmpty(dedupe[key].receiptId) !== '';
        delete dedupe[key];
        if (hadReceipt) persist();
        return { ok: true };
      },
      dedupeSnapshot: () => JSON.parse(JSON.stringify(dedupe)),
      snapshot: () => JSON.parse(JSON.stringify(queues)),
    };
  })();

  // ---------- P292：统一收工与完成判定入口（off/shadow/enforce 都装配；不随验收引擎开关关闭） ----------
  // 唯一待验收写入口：运行结束跟踪 + 本轮完成回报/经验证等价记录 + 同轮在办 → 记账.py set-state --by completion-gate。
  const completionGate = createCompletionGate({
    readLedger: createRegistryLedgerReader({ registryFile }),
    runLedger: async ({ argv, cwd, ledgerDir }) => {
      const script = path.join(ledgerDir, '记账.py');
      if (!fs.existsSync(script)) {
        return { ok: false, status: 1, stdout: '', stderr: `找不到 ${script}`, code: 'script_missing' };
      }
      try {
        // P292：统一入口写账走真实 python（与 flowBackend 的自动落账同口径），不走 autoStage 的单测注入 spawn。
        const run = spawnSync(pythonExe, [script, ...argv], {
          cwd: nonEmpty(cwd) || ledgerDir,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60000,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        }) ?? {};
        const failedSpawn = run.error !== undefined && run.error !== null;
        if (run.status === 0 && !failedSpawn) {
          invalidatePromptContext([path.join(ledgerDir, '账本.json')]);
        }
        return {
          ok: run.status === 0 && !failedSpawn,
          status: run.status ?? 1,
          stdout: typeof run.stdout === 'string' ? run.stdout : '',
          stderr: typeof run.stderr === 'string' && run.stderr !== ''
            ? run.stderr
            : (failedSpawn ? messageOf(run.error) : ''),
        };
      } catch (error) {
        return { ok: false, status: 1, stdout: '', stderr: messageOf(error), code: 'spawn_failed' };
      }
    },
    writeLog,
    now: () => new Date(),
    inbox: {
      release: args => receiptInbox.release(args),
      heldEntries: () => receiptInbox.heldEntries(),
    },
  });
  // 重启恢复：先回放收件箱里仍 held 的完成类员工回报（不新增状态文件）。
  void completionGate.replayHeld().catch(() => {});

  // P295：共享回执投递服务；report_result（worker 预设作用域）与旧 dispatch 员工分支共用这一份。
  const receiptService = createReceiptService({
    registryFile,
    inbox: receiptInbox,
    completionGate,
    writeLog,
    resolveReceipt,
    makeRequest: ({ title, prefix, body, recipient }) => taskRequest(
      title, body, { kind: 'session', sessionId: recipient }, prefix,
    ),
  });
  setReceiptService(receiptService);

  /** 投递一条任务（三个工具与自动回执共用这一条通道）；回执类先进收件箱；失败原样返回，不抛。 */
  async function deliver(tool, request, context) {
    if (isReceiptClassDelivery(tool, request, context)) return receiptInbox.enqueue(tool, request, context);
    return deliverOnce(tool, request, context);
  }

  // ---------- P221：自动验收影子接入（默认关闭；仅 acceptance.mode === 'shadow' 时装配） ----------
  // off 时不注册新监听、不起定时器、不写外部 store/journal；非法/未知模式 fail-closed 为 off 并记外部 journal。
  // shadow 只观察、封存、在隔离副本跑 v2、写外部证据与自动回执；绝不写账本/决策/挂账/要求/目标。
  const acceptanceReady = createAcceptanceShadow({
    ctx,
    registryFile,
    rawConfig: config?.acceptance,
    env: process.env,
    // P292：影子/enforce 的等价交付记录交统一入口推进（引擎不再自行写待验收）。
    advancePending: args => completionGate.notifyEquivalentRecord(args),
    // P222：enforce 的受限落账沿用同一真实后端（候选/临时 记账.py + 派生脚本）；
    // 懒调用避免在 flowBackendOf 初始化前取值，仍受 acceptance 默认 off 保护。
    backend: {
      runLedger: payload => flowBackendOf('acceptance-engine').runLedger(payload),
      refreshDerived: payload => flowBackendOf('acceptance-engine').refreshDerived(payload),
    },
    notify: async (record) => {
      try {
        const registry = readRegistry(registryFile);
        const route = resolveReceipt({ registryFile, sessionId: record.windowId, cwd: record.root });
        let target = nonEmpty(route?.orchestrator);
        if (target === '' && registry.ok) {
          const project = matchProject(registry, record.root);
          if (project !== null) target = nonEmpty(readOrchestrator(project['账本']));
        }
        if (target === '') return { ok: false, error: 'orchestrator_unavailable' };
        const enforce = record.mode === 'enforce';
        const skipText = {
          'no-sealed-spec': '找不到与本环节/本窗对应的 dsh-checks 封存记录（可能未封存，或封存记在别的环节编号下）',
          'seal-identity-mismatch': '封存的环节编号/窗口/工程根与账本登记不一致',
          'seal-spec-invalid': '封存里的 dsh-checks 规格不合法',
          'seal-spec-mismatch': '封存规格与现算哈希不一致（封存被改动）',
        };
        const lines = record.phase === 'candidate-skipped' ? [
          `环节：${record.stageId ?? '（未识别编号）'}（窗口 ${record.windowId}；turn/end seq=${record.turnSeq ?? '?'}）`,
          `自动验收跳过原因：${record.skipReason}——${skipText[record.skipReason] ?? '封存或规格校验未通过'}`,
          ...(record.detail ? [`详情：${record.detail}`] : []),
          '修法：核对发单编号与账本环节编号/窗口是否一致、封存是否已生成且未改动；补齐封存或改登到同一编号后，后台会在下一轮收工重试。',
          '边界：本次只发可读跳过说明，不改账本、不自动裁决。',
        ] : enforce ? [
          `环节：${record.stageId}${record.stageName === '' ? '' : ` ${record.stageName}`}（窗口 ${record.windowId}；turn/end seq=${record.turnSeq}）`,
          `runId：${record.runId}`,
          '模式：enforce',
          `阶段：${record.phase ?? '未知'}${record.autoStatus ? `（${record.autoStatus}）` : ''}`,
          `当前账本状态：${record.ledgerStatus ?? '不可读'}${Number.isInteger(record.round) ? `；退回次数=${record.round}` : ''}`,
          `机器判读：${record.machineVerdict ?? record.machineSuggestion ?? 'needs_human'}`,
          `实际自动动作：${record.actualAction ?? 'None'}`,
          `待人工原因：${(record.reasons ?? []).join('；') || '无'}`,
          `规则版本：${record.rulesRevision ?? '（空）'}${record.sealRulesRevision && record.sealRulesRevision !== record.rulesRevision ? `（封存=${record.sealRulesRevision}）` : ''}`,
          `验收 D 条：${record.decisionId ?? '无'}${record.derived ? `；派生：${record.derived.ok === true ? `已刷新（${(record.derived.refreshed ?? []).join('、') || '无'}）` : `待刷新（${(record.derived.pending ?? []).join('、') || '未知'}）`}` : ''}`,
          `回执 Markdown：${record.receiptMdPath ?? '（无）'}${record.receiptMdSha256 ? `（sha256 ${record.receiptMdSha256}）` : ''}`,
          `回执 JSON：${record.receiptJsonPath ?? '（无）'}${record.receiptJsonSha256 ? `（sha256 ${record.receiptJsonSha256}）` : ''}`,
          `证据：${record.evidenceDir ?? '（无）'}${record.manifestSha256 ? `（manifest sha256 ${record.manifestSha256}）` : ''}`,
          `待人工项：${(record.manualChecks ?? []).map(item => `${item.id} ${item.name}`).join('；') || '无'}`,
          `未解项：${(record.unresolved ?? []).map(item => item.code ?? JSON.stringify(item)).join('；') || '无'}`,
        ] : [
          `runId：${record.runId}`,
          `阶段：${record.stageId}${record.stageName === '' ? '' : ` ${record.stageName}`}（窗口 ${record.windowId}；turn/end seq=${record.turnSeq}）`,
          '模式：shadow（只记录，不改账本、不自动裁决）',
          `机器建议：${record.machineSuggestion ?? record.wouldVerdict ?? 'needs_human'}`,
          `回执：${record.receiptMdPath ?? '（无）'}${record.receiptMdSha256 ? `（sha256 ${record.receiptMdSha256}）` : ''}`,
          `证据：${record.evidenceDir ?? '（无）'}${record.manifestSha256 ? `（manifest sha256 ${record.manifestSha256}）` : ''}`,
          `待人工项：${(record.manualChecks ?? []).map(item => `${item.id} ${item.name}`).join('；') || '无'}`,
          `未解项：${(record.unresolved ?? []).map(item => item.code ?? JSON.stringify(item)).join('；') || '无'}`,
        ];
        if (enforce && record.detail) lines.push(`详情：${record.detail}`);
        if (record.error) lines.push(`错误：${record.error.code}: ${record.error.message}`);
        if (record.phase !== 'candidate-skipped') {
          const summaryNotice = record.acceptanceSummary;
          const summaryUsable = summaryNotice !== null && typeof summaryNotice === 'object'
            && summaryNotice.ok === true
            && typeof summaryNotice.text === 'string'
            && summaryNotice.text.length > 0
            && summaryNotice.text.length <= ACCEPTANCE_SUMMARY_MAX_CHARS;
          if (summaryUsable) {
            lines.push('验收摘要：');
            lines.push(summaryNotice.text);
          } else {
            const reason = typeof summaryNotice?.reason === 'string' && summaryNotice.reason !== ''
              ? summaryNotice.reason
              : 'summary_unavailable';
            const detail = typeof summaryNotice?.detail === 'string' && summaryNotice.detail !== ''
              ? `：${summaryNotice.detail.slice(0, 200)}`
              : '';
            lines.push(`验收摘要：未采用（${reason}${detail}），退回原始回执与证据行`);
          }
        }
        const delivered = await deliver(
          enforce ? 'acceptance_auto' : 'acceptance_shadow',
          taskRequest(enforce ? '自动验收执行通知' : '自动验收影子诊断', lines.join('\n'), { kind: 'session', sessionId: target }, enforce ? '〔自动验收通知｜无需回复〕' : '〔自动验收影子诊断｜无需回复〕'),
          {
            batch: null,
            index: 0,
            fromSessionId: enforce ? 'acceptance-engine' : 'acceptance-shadow',
            cwd: record.root || null,
            stageId: nonEmpty(record.stageId),
            // P251：只有验收引擎本轮真的把环节改到终态（actualAction 就是终态值）才免终态丢弃；
            // autoVerdict 关闭时 actualAction 是「待验收」/None，总控之后手动判的终态不算本轮写入，通知照样丢弃。
            stageTerminalExempt: enforce && TERMINAL_STAGE_STATUSES.has(nonEmpty(record.actualAction)),
          },
        );
        if (delivered?.ok !== true) return { ok: false, error: messageOf(delivered?.error ?? '投递失败') };
        return {
          ok: true,
          targetSessionId: target,
          messageId: delivered.messageId,
          taskId: delivered.taskId,
          ...(delivered.inbox === true ? { inbox: true } : {}),
          ...(delivered.queued === true ? { queued: true } : {}),
        };
      } catch (error) {
        return { ok: false, error: messageOf(error) };
      }
    },
  });

  /** P124：四步共用的日志固定字段（工具、目录、批次、调用方、目标会话）；P138 再加排队标记。 */
  const logBaseOf = (tool, sessionId, cwd, context) => ({
    tool,
    cwd: nonEmpty(cwd) || null,
    batch: context?.batch ?? null,
    index: context?.index ?? 0,
    queue: context?.queue ?? null,
    queuePosition: Number.isInteger(context?.queuePosition) ? context.queuePosition : 0,
    fromSessionId: context?.fromSessionId ?? null,
    targetSessionId: sessionId ?? null,
  });

  /**
   * P249：投递前封存钩子的统一入口。封存失败写投递日志（step:'seal-failed'，含具体原因）并返回
   * 可读告警；成功、跳过（无 dsh-checks/无环节编号等）不产生告警。任何异常都吞掉，绝不阻断派活。
   */
  const runSealCheck = (tool, payload, context) => {
    if (!acceptanceReady.enabled) {
      return { warnings: [], result: { sealed: false, skipped: true, reason: 'acceptance-off' }, failed: false, detail: '' };
    }
    let result;
    try {
      result = acceptanceReady.beforeDeliver(payload);
    } catch (error) {
      result = { sealed: false, skipped: true, failed: true, reason: 'seal-failed', detail: messageOf(error) };
    }
    if (result === null || typeof result !== 'object' || result.sealed === true) {
      return { warnings: [], result: result ?? { sealed: false, skipped: true, reason: 'no-result' }, failed: false, detail: '' };
    }
    const failed = result.failed === true || result.reason === 'seal-failed';
    const warning = sealSkipWarningText(result);
    if (!failed && warning === '') {
      return { warnings: [], result, failed: false, detail: nonEmpty(result.detail) || nonEmpty(result.reason) || '' };
    }
    const detail = nonEmpty(result.detail) || nonEmpty(result.reason) || 'seal-failed';
    if (failed) {
      writeLog({
        ...logBaseOf(tool, payload?.sessionId ?? null, payload?.cwd ?? payload?.root ?? null, context),
        step: 'seal-failed',
        ok: false,
        reason: nonEmpty(result.code) || nonEmpty(result.reason) || 'seal-failed',
        detail,
        error: detail,
      });
    } else {
      writeLog({
        ...logBaseOf(tool, payload?.sessionId ?? null, payload?.cwd ?? payload?.root ?? null, context),
        step: 'seal-skipped',
        ok: false,
        reason: nonEmpty(result.reason) || nonEmpty(result.code) || 'seal-skipped',
        detail,
        error: detail,
      });
    }
    return {
      warnings: warning === '' ? [] : [warning],
      result,
      failed,
      detail,
    };
  };
  const runSealHook = (tool, payload, context) => runSealCheck(tool, payload, context).warnings;

  /** P293：封存钩子结果归一成结果子对象（四态 sealed / skipped / disabled / failed，跳过/禁用带原因）。 */
  const sealStatusOf = (checked) => {
    const result = checked?.result ?? null;
    const reason = nonEmpty(result?.code) || nonEmpty(result?.reason) || nonEmpty(result?.detail) || nonEmpty(checked?.detail);
    if (result?.reason === 'acceptance-off' || !acceptanceReady.enabled) {
      return { status: 'disabled', reason: nonEmpty(result?.reason) || 'acceptance-off' };
    }
    if (checked?.failed === true || result?.failed === true || result?.reason === 'seal-failed') {
      return { status: 'failed', reason: nonEmpty(result?.code) || nonEmpty(result?.reason) || 'seal-failed' };
    }
    if (result?.sealed === true) return { status: 'sealed' };
    return { status: 'skipped', reason: reason || 'skipped' };
  };

  /** P293：登记子对象；跳过/禁用/失败都带原因。 */
  const registrationOf = (status, reason = '', stageId = '') => ({
    status,
    ...(reason === '' ? {} : { reason }),
    ...(stageId === '' ? {} : { stageId }),
  });

  /** P293：新路径尚未进入某阶段时的默认子对象。 */
  const newMetaNotAttempted = (reason = 'not_reached') => ({
    window: { status: 'not_attempted', ...(reason === '' ? {} : { reason }) },
    registration: registrationOf('skipped', reason),
    seal: { status: 'skipped', reason },
    delivery: { status: 'not_attempted' },
    queue: { state: 'none' },
  });

  /**
   * P293：按固定优先级算 kind:'new' 的 outcome：
   * failed > blocked > queued > awaiting_registration > opened_undelivered > dispatched。
   */
  const outcomeOfNew = ({ failure = false, blocked = false, queued = false, window, registration, delivery }) => {
    if (failure) return 'failed';
    if (blocked) return 'blocked';
    if (queued) return 'queued';
    if (delivery?.status === 'delivered'
      && (registration?.status === 'failed' || registration?.status === 'pending')) {
      return 'awaiting_registration';
    }
    if (window?.status === 'opened' && delivery?.status === 'failed') return 'opened_undelivered';
    return 'dispatched';
  };

  /**
   * P293/P309：新增子结果作为普通可枚举自有属性并入结果项。
   * DSH 44 的工具输出按 lossless JSON 校验（只允许自有可枚举普通数据属性），
   * 不得再用不可枚举包装或自定义 toJSON；JSON 往返与普通对象等价。
   */
  const withResultExtras = (base, extras) => ({ ...base, ...extras });

  /** P293：把子结果挂到 kind:'new' 项上（旧字段原样保留，可选新增）。 */
  const decorateNewResult = (base, meta = {}, flags = {}) => {
    const fallback = newMetaNotAttempted();
    const window = meta.window ?? fallback.window;
    const registration = meta.registration ?? fallback.registration;
    const seal = meta.seal ?? fallback.seal;
    const delivery = meta.delivery ?? fallback.delivery;
    const queue = meta.queue ?? fallback.queue;
    return withResultExtras(base, {
      outcome: outcomeOfNew({ ...flags, window, registration, delivery }),
      window,
      registration,
      seal,
      delivery,
      queue,
    });
  };

  /**
   * P124 ①：建会话 —— sessionController.create({ cwd, agentPreset? })。
   * 预设缺失口径（P284/P296）：权限边界预设（worker* / explorer / discuss / cordis / chat / minimal / ptc / 未知预设）
   * 缺失阻断、不摘预设降级，返回 preset_unavailable；仅 FALLBACK_ALLOWED_PRESETS 显式白名单内的偏好预设允许摘预设重开一次；
   * 已建窗异常不重开第二窗，返回 session_pending_cleanup 等。
   * @param create 建会话入参：{ cwd, agentPreset? }
   * @returns { sessionId } 或 { error }
   */
  const createSession = async (tool, create, context) => {
    const controller = serviceOf(ctx, 'sessionController');
    if (controller === undefined || typeof controller.create !== 'function') {
      return {
        error: {
          name: 'DispatchConfigError',
          code: 'session_controller_unavailable',
          message: '宿主没有 sessionController 服务，开不了新窗。',
        },
      };
    }
    const attempt = async (spec) => {
      try {
        return { value: await controller.create(spec) };
      } catch (error) {
        return { error };
      }
    };
    let created = await attempt(create);
    const presetGiven = nonEmpty(create?.agentPreset);
    if (created.error !== undefined && presetGiven !== '' && presetNotFound(created.error)) {
      // P284：已带出窗口的异常绝不重开第二窗，返回待处置形状。
      const leaked = leakedSessionIdOf(created.error);
      if (leaked !== '') {
        writeLog({
          ...logBaseOf(tool, leaked, create.cwd, context),
          step: 'preset-pending-cleanup',
          ok: false,
          preset: presetGiven,
          error: `预设 ${presetGiven} 拒绝时已返回窗口 ${leaked}；不重开第二窗，需核对宿主会话后处置：${messageOf(created.error)}`,
        });
        return {
          error: {
            name: 'DispatchPresetError',
            code: WRITE_ERROR_CODES.sessionPendingCleanup,
            preset: presetGiven,
            sessionId: leaked,
            message: `开窗异常带出了已创建窗口 ${leaked}（预设 ${presetGiven}）；按「已建窗不重开」返回待处置，请总控核对宿主会话后决定留用或清理。`,
          },
          sessionId: leaked,
        };
      }
      const presetClass = classifyPreset(presetGiven);
      if (presetClass !== 'preference') {
        writeLog({
          ...logBaseOf(tool, null, create.cwd, context),
          step: 'preset-blocked',
          ok: false,
          preset: presetGiven,
          presetClass,
          error: `预设 ${presetGiven} 不存在（${PRESET_NOT_FOUND}）；分类=${presetClass}，不摘预设、不重开：${messageOf(created.error)}`,
        });
        return { error: presetUnavailableError(presetGiven, created.error) };
      }
      writeLog({
        ...logBaseOf(tool, null, create.cwd, context),
        step: 'preset-fallback',
        ok: true,
        preset: presetGiven,
        presetClass,
        fallbackAllowed: true,
        error: `偏好预设 ${presetGiven} 在显式白名单 ${JSON.stringify(FALLBACK_ALLOWED_PRESETS)} 内，摘掉预设重开一次：${messageOf(created.error)}`,
      });
      created = await attempt(withoutPresetCreate(create));
      if (created.error !== undefined) {
        const secondLeak = leakedSessionIdOf(created.error);
        if (secondLeak !== '') {
          return {
            error: {
              name: 'DispatchPresetError',
              code: WRITE_ERROR_CODES.sessionPendingCleanup,
              preset: presetGiven,
              sessionId: secondLeak,
              message: `降级开窗异常带出了已创建窗口 ${secondLeak}；不再重试，请总控核对后处置。`,
            },
            sessionId: secondLeak,
          };
        }
      }
    }
    if (created.error !== undefined) {
      return {
        error: created.error,
        ...(leakedSessionIdOf(created.error) === '' ? {} : { sessionId: leakedSessionIdOf(created.error) }),
      };
    }
    const sessionId = nonEmpty(created.value?.sessionId);
    if (sessionId === '') {
      return {
        error: {
          name: 'DispatchConfigError',
          code: 'missing_session_id',
          message: 'sessionController.create 的返回里没有 sessionId。',
        },
      };
    }
    writeLog({ ...logBaseOf(tool, sessionId, create.cwd, context), step: 'session-created', ok: true });
    return { sessionId };
  };

  /**
   * P124 ②：定模型 —— 先 llm.resolveCallConfig 验路由与思考档，再写会话事件 model/selection。
   * 必须先建会话、后投递：第一轮步进开始时引擎读这条选择，投递之后再写就晚了一轮。
   * 合并后 provider 或 model 为空就不写（保持原来的「交给宿主默认」）。
   * @param route { provider, model, reasoningEffort }：空串表示这一项没给
   * @returns { ok:true } 或 { ok:false, error }
   */
  const selectModel = async (tool, sessionId, route, cwd, context) => {
    if (route.provider === '' || route.model === '') return { ok: true };
    const selection = {
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort === '' ? {} : { reasoningEffort: route.reasoningEffort }),
    };
    const base = { ...logBaseOf(tool, sessionId, cwd, context), ...selection };
    const llm = serviceOf(ctx, 'llm');
    if (llm === undefined || typeof llm.resolveCallConfig !== 'function') {
      return {
        ok: false,
        error: {
          name: 'DispatchConfigError',
          code: 'llm_unavailable',
          message: '宿主没有 llm 服务，没法校验模型与思考档。',
        },
      };
    }
    try {
      await llm.resolveCallConfig(selection);
    } catch (error) {
      writeLog({ ...base, step: 'model-rejected', ok: false, error: messageOf(error) });
      return { ok: false, error };
    }
    const looked = liveAgentOf(sessionId);
    if (looked.agent === undefined) {
      writeLog({ ...base, step: 'model-failed', ok: false, error: looked.reason });
      return {
        ok: false,
        error: {
          name: 'DispatchConfigError',
          code: 'agent_unavailable',
          message: `会话 ${sessionId} 建好了，但拿不到活 Agent 写模型：${looked.reason}`,
        },
      };
    }
    const model = looked.agent.model;
    if (model === undefined || model === null || typeof model.select !== 'function') {
      writeLog({ ...base, step: 'model-failed', ok: false, error: '活 Agent 没有 model.select' });
      return {
        ok: false,
        error: {
          name: 'DispatchConfigError',
          code: 'model_select_unavailable',
          message: `会话 ${sessionId} 的活 Agent 没有 model.select，写不了模型。`,
        },
      };
    }
    try {
      await model.select(selection);
    } catch (error) {
      writeLog({ ...base, step: 'model-failed', ok: false, error: messageOf(error) });
      return { ok: false, error };
    }
    writeLog({ ...base, step: 'model-selected', ok: true });
    return { ok: true };
  };

  /**
   * P124 ③：命名 —— 改走 session 目标后没有调度替新窗命名了，自己写标题（P317 起不加〔dispatch〕前缀，
   * 与原来调度拼出来的标题只差末尾那截启动时间）。
   * 失败只记一行日志、照常投递：窗口标题缺一个不影响这一单的活。
   */
  const renameSession = async (tool, sessionId, title, cwd, context) => {
    const base = logBaseOf(tool, sessionId, cwd, context);
    const controller = serviceOf(ctx, 'sessionController');
    if (controller === undefined || typeof controller.rename !== 'function') {
      writeLog({ ...base, step: 'rename-skip', ok: false, error: '宿主没有 sessionController.rename' });
      return;
    }
    try {
      await controller.rename({ sessionId, title: dispatchTitle(title) });
      writeLog({ ...base, step: 'renamed', ok: true });
    } catch (error) {
      writeLog({ ...base, step: 'rename-failed', ok: false, error: messageOf(error) });
    }
  };

  /**
   * 建会话后补工作区归属（P124）：调度原来在 kind:'new' 里替我们挂（create 之后 joinWorkspace），
   * 改走 sessionController.create 后这一步得自己补，否则侧栏的工作区分组会变。
   * P309：DSH 44 的 resolveByPath 只按工作区默认环境主目录（项目根）精确匹配，
   * 员工子目录 cwd 不命中；先按 cwd 在登记表命中项目根，再用项目根解析工作区。
   * 服务不在、项目/工作区解析不到、attach 失败都只记日志，不影响开窗与投递；已挂入不重复 attach。
   */
  const joinWorkspace = async (tool, sessionId, cwd, context) => {
    const directory = nonEmpty(cwd);
    if (directory === '') return;
    const base = logBaseOf(tool, sessionId, directory, context);
    const registry = serviceOf(ctx, 'workspaceRegistry');
    if (registry === undefined || registry === null || typeof registry.resolveByPath !== 'function') {
      writeLog({ ...base, step: 'workspace-skip', ok: false, reason: 'registry_unavailable' });
      return;
    }
    let project = null;
    try {
      project = matchProject(readRegistry(registryFile), directory);
    } catch (error) {
      writeLog({ ...base, step: 'workspace-failed', ok: false, error: messageOf(error) });
      return;
    }
    const projectRoot = nonEmpty(project?.['根']);
    if (projectRoot === '') {
      writeLog({ ...base, step: 'workspace-skip', ok: false, reason: 'project_not_registered' });
      return;
    }
    try {
      const workspace = await registry.resolveByPath(projectRoot);
      if (workspace === undefined || workspace === null || typeof workspace.attachSession !== 'function') {
        writeLog({ ...base, step: 'workspace-skip', ok: false, reason: 'workspace_not_found', root: projectRoot });
        return;
      }
      const members = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [];
      if (members.includes(sessionId)) {
        writeLog({ ...base, step: 'workspace-skip', ok: true, reason: 'already_attached', root: projectRoot });
        return;
      }
      await workspace.attachSession(sessionId);
      writeLog({ ...base, step: 'workspace-attached', ok: true, root: projectRoot });
    } catch (error) {
      writeLog({ ...base, step: 'workspace-failed', ok: false, error: messageOf(error), root: projectRoot });
    }
  };

  /**
   * P124：派活开新窗 = 建会话 → 定模型 → 命名 → 投递，顺序不许换。
   * 失败分工（照 P121 方案）：
   * - ①失败 → 不开窗，返回 ok:false（没有 sessionId）；
   * - ②失败 → 会话已建、模型没写：不投递，把 sessionId 一起回给调用方（空窗留给人决定留还是删）；
   * - ③失败 → 记一行日志，照常投递（只是窗口标题缺）；
   * - ④失败 → 空窗留原地，返回 ok:false + sessionId。
   * 工作区归属在①之后补，任何失败都不改 ok。
   * @param tool 工具名（统一为 dispatch，只用于日志）
   * @param built newTargetRequest() 的返回：{ title, brief, create, route }
   * @param context { batch, index, fromSessionId }
   */
  async function openAgentSession(tool, built, context) {
    const cwd = built.create.cwd;
    const opened = await createSession(tool, built.create, context);
    if (opened.error !== undefined) {
      removeCreatedEmptyDir(built.createdDir, nonEmpty(built.createdDir) !== '');
      const reason = nonEmpty(opened.error?.code) || 'open_failed';
      return {
        ok: false,
        error: opened.error,
        ...(opened.sessionId === undefined ? {} : { sessionId: opened.sessionId }),
        failureStage: 'window',
        window: opened.sessionId === undefined || opened.sessionId === ''
          ? { status: 'failed', reason }
          : { status: 'opened', sessionId: opened.sessionId, reason },
        seal: { status: 'skipped', reason: 'window_not_opened' },
        delivery: { status: 'not_attempted' },
      };
    }
    const sessionId = opened.sessionId;
    await joinWorkspace(tool, sessionId, cwd, context);
    const selected = await selectModel(tool, sessionId, built.route, cwd, context);
    if (selected.ok !== true) {
      return {
        ok: false,
        error: selected.error,
        sessionId,
        failureStage: 'model',
        window: { status: 'opened', sessionId },
        seal: { status: 'skipped', reason: 'model_failed' },
        delivery: { status: 'not_attempted' },
      };
    }
    await renameSession(tool, sessionId, built.title, cwd, context);
    // P221/P249：影子验收在投递首条启动指令前完成封存；封存失败写外部 journal 与投递日志，
    // 并在结果里带可选告警（warnings），绝不影响开窗与投递。
    const sealed = runSealCheck('dispatch', {
      title: built.title,
      brief: built.brief,
      cwd,
      sessionId,
      windowId: sessionId,
      ...(nonEmpty(built.stageId) === '' ? {} : { stageId: nonEmpty(built.stageId) }),
      ...(nonEmpty(built.orderPath) === '' ? {} : { orderPath: nonEmpty(built.orderPath) }),
      fromSessionId: context?.fromSessionId ?? null,
    }, context);
    const sealWarnings = sealed.warnings;
    const seal = sealStatusOf(sealed);
    const request = taskRequest(built.title, built.brief, { kind: 'session', sessionId });
    const delivered = await deliver(tool, request, { ...context, cwd });
    if (delivered.ok !== true) {
      return {
        ok: false,
        error: delivered.error,
        sessionId,
        failureStage: 'delivery',
        window: { status: 'opened', sessionId },
        seal,
        delivery: {
          status: 'failed',
          ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        },
        taskId: delivered.taskId,
        ...(delivered.receipt === undefined ? {} : { receipt: delivered.receipt }),
        ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        ...(sealWarnings.length > 0 ? { warnings: sealWarnings } : {}),
      };
    }
    return {
      ok: true,
      sessionId,
      messageId: delivered.messageId,
      taskId: delivered.taskId,
      window: { status: 'opened', sessionId },
      seal,
      delivery: {
        status: 'delivered',
        ...(delivered.messageId === undefined ? {} : { messageId: delivered.messageId }),
        ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
        ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
      },
      ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
      ...(sealWarnings.length > 0 ? { warnings: sealWarnings } : {}),
    };
  }

  /** kind:'session' 不接受的新窗专用字段。 */
  const SESSION_NEW_ONLY_FIELDS = ['title', 'cwd', 'preset', 'provider', 'model', 'reasoningEffort', 'brief', 'newChildGoal',
    'requestId', 'itemKey', 'stageId', 'orderPath', 'name', 'part', 'taskType', 'writePaths', 'requireMostSpecific'];
  const fieldGiven = value => value !== undefined && value !== null
    && (typeof value !== 'string' || value.trim() !== '');

  /**
   * 统一 new 目标的准备：解析可选 cwd → 预检 goalId → 校验标题、正文、模型三元组。
   * 在建会话、占槽、写日志之前完成；返回 { ok:true, built, goalId, cwd } 或 { ok:false, error, goalId? }。
   */
  const prepareNewTarget = (item, exec, skillsAuthorization = '', index = 0, fromSessionId = '') => {
    const rawRequestId = item?.requestId;
    if (rawRequestId !== undefined && rawRequestId !== null && typeof rawRequestId !== 'string') {
      return { ok: false, error: inputError('requestId 必须是字符串。', 'invalid_request_id') };
    }
    const requestId = typeof rawRequestId === 'string' ? rawRequestId.trim() : '';
    const newPath = requestId !== '';
    const itemKey = nonEmpty(item?.itemKey) || (newPath ? String(index) : '');
    if (newPath && (requestId.length > 120 || itemKey.length > 120)) {
      return { ok: false, error: inputError('requestId 与 itemKey 最长 120 字符。', 'invalid_request_id') };
    }
    if (item?.requireMostSpecific !== undefined && typeof item.requireMostSpecific !== 'boolean') {
      return { ok: false, error: inputError('requireMostSpecific 只能是布尔值（默认 false；true 时目标非最具体严格拒绝）。') };
    }
    const requireMostSpecific = item?.requireMostSpecific === true;
    let cwd = nonEmpty(item?.cwd);
    const defaultedCwd = cwd === '';
    let defaultRootCwd = '';
    let createdDir = '';
    if (cwd === '') {
      const resolved = resolveEmployeeCwd(exec);
      if (resolved.error !== undefined) return { ok: false, error: resolved.error };
      cwd = resolved.cwd;
      defaultRootCwd = resolved.cwd;
    }
    // P255：标题可解析出环节编号时，同时预检同环节不得挂到第二个目标；newChildGoal 要求同笔建环节。
    const parsedTitle = parseStageTitle(nonEmpty(item?.title));
    const providedStageId = nonEmpty(item?.stageId);
    // P9（T19/T29）：新路径以预留号为准，调用方给的 stageId 只作提示、不参与校验/冲突判定。
    const stageIdForCheck = newPath ? '' : (parsedTitle === null ? '' : parsedTitle.id);
    const hasNewChild = item?.newChildGoal !== undefined && item?.newChildGoal !== null;
    const project = matchProject(readRegistry(registryFile), cwd);
    const existingRecord = newPath && project !== null
      ? reservationRecordOf(project, requestId, itemKey)
      : null;
    let goal;
    if (newPath && existingRecord !== null) {
      // 同一 requestId/项键的重放：以预留记录为准，目标事后状态由预留记录/登记阶段再判。
      goal = {
        ok: true,
        goalId: nonEmpty(existingRecord['目标id']),
        ...(nonEmpty(existingRecord['父目标id']) === '' ? {} : { parentGoalId: nonEmpty(existingRecord['父目标id']) }),
        ...(existingRecord['新子目标'] && typeof existingRecord['新子目标'] === 'object'
          ? { newChildGoal: existingRecord['新子目标'] } : {}),
        ...(Array.isArray(existingRecord['警告']) ? { warnings: existingRecord['警告'] } : {}),
      };
    } else {
      goal = checkGoalForCwd(item?.goalId, cwd, {
        stageId: stageIdForCheck,
        newChildGoal: item?.newChildGoal,
        allowEmptyChildId: newPath,
        requireMostSpecific,
      });
    }
    if (goal.ok !== true) {
      return {
        ok: false,
        error: goal.error,
        ...(nonEmpty(goal.goalId) === '' ? {} : { goalId: goal.goalId }),
      };
    }
    const warnings = mergeWarnings([], goal.warnings);
    const requestTaskType = nonEmpty(item?.taskType) || nonEmpty(existingRecord?.['任务类型']) || '实施';
    let built = newTargetRequest(
      { ...(item ?? {}), taskType: requestTaskType },
      cwd,
      defaultPreset,
      modelDefaults(),
      skillsAuthorization,
    );
    if (built.error !== undefined) return { ok: false, error: built.error };
    // P22：dsh-checks 预检前移到开窗、占号/预留、登记、投递之前；与封存共用解析与完整性规则。
    // 无 dsh-checks 块、发单定位不到、基础设施失败按降级放行；块存在但不合法则整项拒绝（发单文件保留可编辑）。
    const orderPrecheck = precheckDispatchOrder({
      root: nonEmpty(project?.['根']) || cwd,
      title: built.title,
      brief: built.brief,
      orderPath: nonEmpty(item?.orderPath) || nonEmpty(built.orderPath),
      stageId: nonEmpty(item?.stageId) || (parsedTitle === null ? '' : parsedTitle.id),
    });
    if (orderPrecheck.ok !== true && orderPrecheck.block === true) {
      return {
        ok: false,
        goalId: goal.goalId,
        ...(nonEmpty(goal.parentGoalId) === '' ? {} : { parentGoalId: goal.parentGoalId }),
        error: {
          name: 'DispatchChecksPrecheckError',
          code: 'DSH_CHECKS_PRECHECK_FAILED',
          message: `dsh-checks 预检失败（${orderPrecheck.mode}）：字段 ${orderPrecheck.field}；${orderPrecheck.reason}；修法：${orderPrecheck.fix}`,
          field: orderPrecheck.field,
          mode: orderPrecheck.mode,
          reason: orderPrecheck.reason,
          fix: orderPrecheck.fix,
        },
      };
    }
    let reservation = null;
    let effectiveGoalId = goal.goalId;
    let parentGoalId = goal.parentGoalId;
    let newChildGoal = goal.newChildGoal;
    if (newPath) {
      const name = nonEmpty(item?.name) || (parsedTitle === null ? '' : parsedTitle.name)
        || nonEmpty(existingRecord?.['名称']);
      if (name === '') {
        return {
          ok: false,
          error: inputError('新路径需要 name 字段（或 title 以「<编号> <名称>」开头），名称用于目录与登记；标题只作展示。', 'name_required'),
        };
      }
      const part = nonEmpty(item?.part) || nonEmpty(existingRecord?.['部分']) || 'P0';
      const taskType = requestTaskType;
      const rawWritePaths = item?.writePaths !== undefined && item?.writePaths !== null
        ? item.writePaths
        : (existingRecord?.['授权写路径'] ?? []);
      const checkedPaths = validateWritePaths(rawWritePaths, {
        projectRoot: nonEmpty(project?.['根']),
        ownStageDir: '',
        taskType,
      });
      if (!checkedPaths.ok) {
        return {
          ok: false,
          error: {
            name: 'DispatchInputError',
            code: checkedPaths.code || WRITE_ERROR_CODES.manifestInvalid,
            message: `writePaths 校验失败：${checkedPaths.errors.join('；')}`,
          },
        };
      }
      const writePaths = checkedPaths.paths;
      const orderPath = nonEmpty(item?.orderPath);
      const hashItem = { ...item };
      delete hashItem.requestId;
      delete hashItem.itemKey;
      delete hashItem.stageId;
      const payloadHash = reservationPayloadHash({ item: hashItem, fromSessionId, name, part, taskType });
      const reserveArgv = [
        'reserve-stage', '--requestId', requestId, '--itemKey', itemKey,
        '--载荷', payloadHash,
        '--名称', name, '--任务类型', taskType, '--部分', part,
        '--目标', nonEmpty(item?.goalId) || nonEmpty(existingRecord?.['父目标id']) || nonEmpty(existingRecord?.['目标id']),
        '--入口', 'dispatch', '--by', fromSessionId || takeSessionId(exec),
      ];
      if (nonEmpty(item?.title) !== '') reserveArgv.push('--标题', nonEmpty(item.title));
      if (orderPath !== '') reserveArgv.push('--发单', orderPath);
      if (requireMostSpecific) reserveArgv.push('--要求最具体');
      for (const writePath of writePaths) reserveArgv.push('--授权写路径', writePath);
      if (hasNewChild && item.newChildGoal !== null && typeof item.newChildGoal === 'object') {
        reserveArgv.push(
          '--新子目标', String(item.newChildGoal.title ?? ''),
          '--新子目标验收口径', String(item.newChildGoal.acceptance ?? ''),
          '--新子目标依据', String(item.newChildGoal.basis ?? ''),
        );
        if (nonEmpty(item.newChildGoal.id) !== '') reserveArgv.push('--新子目标id', nonEmpty(item.newChildGoal.id));
      }
      if (project === null) {
        // guard.js 的 cwd 命中校验（T11/T18）已在更早处拒绝；这里只兜底登记表并发变更。
        return {
          ok: false,
          error: inputError(`新路径需要 cwd 命中已登记工程；当前 cwd=${cwd || '空'} 没有命中项目登记表。`, 'not_registered'),
        };
      }
      const reservedRun = runReservationLedger(project, reserveArgv);
      const stageId = parseReservedStageId(reservedRun.stdout);
      if (reservedRun.status !== 0 || stageId === '') {
        const message = `${reservedRun.stderr ?? ''}\n${reservedRun.stdout ?? ''}`.trim()
          || `记账.py reserve-stage 退出码 ${String(reservedRun.status)}`;
        const conflict = message.includes('request_conflict');
        return {
          ok: false,
          error: {
            name: conflict ? 'DispatchConflictError' : 'DispatchReservationError',
            code: conflict ? 'request_conflict' : 'reservation_failed',
            message,
          },
        };
      }
      mergeWarnings(warnings, ledgerWarningsOf(reservedRun));
      if (providedStageId !== '' && providedStageId !== stageId) {
        mergeWarnings(warnings, [`以预留号 ${stageId} 为准，忽略传入的 stageId ${providedStageId}`]);
      }
      const record = reservationRecordOf(project, requestId, itemKey) ?? existingRecord ?? {};
      mergeWarnings(warnings, record['警告']);
      effectiveGoalId = nonEmpty(record['目标id']) || effectiveGoalId;
      parentGoalId = nonEmpty(record['父目标id']);
      if (record['新子目标'] && typeof record['新子目标'] === 'object') newChildGoal = record['新子目标'];
      if (defaultedCwd) {
        const safeName = String(record['名称'] || name).replace(/[\\/:*?"<>|]/gu, '_').trim() || '未命名';
        cwd = path.join(defaultRootCwd, `${stageId}_${safeName}`);
        const existedBefore = fs.existsSync(cwd);
        try {
          fs.mkdirSync(cwd, { recursive: true });
        } catch (error) {
          return {
            ok: false,
            error: {
              name: 'DispatchConfigError',
              code: 'employee_dir_failed',
              message: `建员工目录失败（${cwd}）：${messageOf(error)}`,
            },
          };
        }
        if (!existedBefore) createdDir = cwd;
        const enrichRun = runReservationLedger(project, [...reserveArgv, '--工作目录', cwd]);
        if (enrichRun.status !== 0) {
          removeCreatedEmptyDir(createdDir, createdDir !== '');
          return {
            ok: false,
            error: {
              name: 'DispatchReservationError',
              code: 'reservation_failed',
              message: `${enrichRun.stderr ?? ''}\n${enrichRun.stdout ?? ''}`.trim() || '记录工作目录失败',
            },
          };
        }
      }
      built = newTargetRequest(
        { ...(item ?? {}), taskType: nonEmpty(record['任务类型']) || taskType },
        cwd,
        defaultPreset,
        modelDefaults(),
        skillsAuthorization,
      );
      if (built.error !== undefined) return { ok: false, error: built.error };
      built.stageId = stageId;
      built.orderPath = orderPath;
      reservation = {
        project,
        requestId,
        itemKey,
        stageId,
        orderPath,
        name: nonEmpty(record['名称']) || name,
        part: nonEmpty(record['部分']) || part,
        taskType: nonEmpty(record['任务类型']) || taskType,
        writePaths: Array.isArray(record['授权写路径']) ? record['授权写路径'] : writePaths,
        window: nonEmpty(record['窗口']),
        record,
      };
    } else if (defaultedCwd) {
      const existedBefore = fs.existsSync(cwd);
      try {
        fs.mkdirSync(cwd, { recursive: true });
      } catch (error) {
        return {
          ok: false,
          error: {
            name: 'DispatchConfigError',
            code: 'employee_dir_failed',
            message: `建员工目录失败（${cwd}）：${messageOf(error)}`,
          },
        };
      }
      if (!existedBefore) createdDir = cwd;
    }
    return {
      ok: true,
      built,
      goalId: effectiveGoalId,
      ...(nonEmpty(parentGoalId) === '' ? {} : { parentGoalId }),
      ...(newChildGoal === undefined ? {} : { newChildGoal }),
      ...(warnings.length > 0 ? { warnings } : {}),
      cwd,
      ...(createdDir === '' ? {} : { createdDir }),
      ...(reservation === null ? {} : { reservation, newPath: true }),
    };
  };

  /**
   * P274：新路径（带 requestId）的普通派发。编号来自 记账.py 预留记录，
   * 步骤按 预留→开窗→登记→封存→投递 推进；同请求重放只续未完成步骤，不重复外部副作用。
   */
  async function dispatchReservedOne(index, item, batch, fromSessionId, extra, ready) {
    const context = { batch, index, fromSessionId, ...extra };
    const res = ready.reservation;
    const { project, requestId, itemKey, stageId } = res;
    const orderPath = nonEmpty(res.orderPath);
    const cwd = nonEmpty(ready.cwd) || nonEmpty(ready.built?.create?.cwd);
    const refresh = () => reservationRecordOf(project, requestId, itemKey) ?? res.record ?? {};
    let rec = refresh();
    const warnings = mergeWarnings([], ready.warnings);
    mergeWarnings(warnings, rec['警告']);
    if (rec['状态'] === 'done' && rec['结果'] !== null && typeof rec['结果'] === 'object') {
      return { ...rec['结果'], index, kind: 'new', replayed: true };
    }
    const mark = (step, extraArgs = []) => reservationStep(project, requestId, itemKey, step, extraArgs, fromSessionId);
    const failedResult = (code, name, message, fields = {}, meta = {}, flags = { failure: true }) => decorateNewResult({
      index,
      kind: 'new',
      ok: false,
      stageId,
      requestId,
      ...fields,
      error: { name, code, message },
    }, {
      window: windowMeta,
      registration: registrationMeta,
      seal: sealMeta,
      delivery: deliveryMeta,
      queue: { state: 'none' },
      ...meta,
    }, flags);
    const openingUnknown = () => rec['状态'] === 'opening' && !reservationStepOk(rec, 'window_opened');
    let sessionId = reservationStepOk(rec, 'window_opened') ? nonEmpty(rec['窗口']) : '';
    let windowMeta = sessionId === ''
      ? { status: 'not_attempted' }
      : { status: 'opened', sessionId };
    let registrationMeta = reservationStepOk(rec, 'registered')
      ? registrationOf('registered', '', stageId)
      : registrationOf('skipped', 'not_reached', stageId);
    let sealMeta = reservationStepOk(rec, 'sealed')
      ? { status: 'sealed' }
      : { status: 'skipped', reason: 'not_reached' };
    let deliveryMeta = { status: 'not_attempted' };
    if (sessionId === '' && openingUnknown()) {
      const reason = nonEmpty(rec['错误']) || 'opening_result_unknown';
      return failedResult('open_result_unknown', 'DispatchStageError',
        `开窗结果未知（${nonEmpty(rec['错误']) || '上次开窗没有明确返回'}）；号位 ${stageId} 保留，禁止盲目重开：先核对宿主会话列表，确认窗口后用 记账.py stage-step --requestId ${requestId} --itemKey ${itemKey} --步骤 window_opened --窗口 <会话id> 续跑；确认无窗后用 --步骤 opening --状态 failed --错误 <原因> 再重放同一请求。`,
        { retryable: false }, {
          window: { status: 'unknown', reason },
          registration: registrationOf('skipped', 'open_result_unknown', stageId),
          seal: { status: 'skipped', reason: 'open_result_unknown' },
          delivery: { status: 'not_attempted' },
        });
    }
    // 出队/开窗前重验：授权仍有效、目标仍为 active 且属于正式确认目标。
    if (sessionId === '') {
      const ledgerNow = readJsonFile(project['账本']).value ?? null;
      const orchestrator = nonEmpty(ledgerNow?.['总控']?.sessionId);
      if (orchestrator !== '' && fromSessionId !== '' && orchestrator !== fromSessionId) {
        await mark('blocked', ['--状态', 'blocked', '--错误', '授权失效：调用会话已不是本项目总控']);
        return failedResult('blocked', 'DispatchStageError', '授权失效：调用会话已不是本项目总控；不占窗、不投递。', { retryable: false }, {
          registration: registrationOf('skipped', 'blocked', stageId),
          seal: { status: 'skipped', reason: 'blocked' },
        }, { blocked: true });
      }
      const recheck = nonEmpty(rec['父目标id']) !== ''
        ? checkGoalForCwd(nonEmpty(rec['父目标id']), cwd, {
          stageId, newChildGoal: rec['新子目标'], allowEmptyChildId: false,
          requireMostSpecific: rec['要求最具体'] === true,
        })
        : checkGoalForCwd(nonEmpty(rec['目标id']), cwd, {
          stageId,
          requireMostSpecific: rec['要求最具体'] === true,
        });
      if (recheck.ok !== true) {
        const message = recheck.error?.message ?? '目标已不可用';
        await mark('blocked', ['--状态', 'blocked', '--错误', message]);
        return failedResult('blocked', 'DispatchStageError', `目标或授权重验失败：${message}；不占窗、不投递。`, { retryable: false }, {
          registration: registrationOf('skipped', 'blocked', stageId),
          seal: { status: 'skipped', reason: 'blocked' },
        }, { blocked: true });
      }
      mergeWarnings(warnings, recheck.warnings);
    }
    if (sessionId === '') {
      const openingRun = mark('opening');
      if (openingRun.status !== 0) {
        return failedResult('reservation_step_failed', 'DispatchStageError',
          `预留步骤 opening 写入失败：${String(openingRun.stderr || openingRun.stdout || openingRun.status).trim()}`, { retryable: true }, {
            window: { status: 'not_attempted', reason: 'reservation_step_failed' },
            registration: registrationOf('skipped', 'reservation_step_failed', stageId),
            seal: { status: 'skipped', reason: 'reservation_step_failed' },
          });
      }
      const opened = await createSession('dispatch', ready.built.create, context);
      if (opened.error !== undefined) {
        removeCreatedEmptyDir(ready.createdDir, nonEmpty(ready.createdDir) !== '');
        const message = messageOf(opened.error);
        mark('opening', ['--状态', 'failed', '--错误', message]);
        const code = opened.error?.code === WRITE_ERROR_CODES.presetUnavailable
          ? WRITE_ERROR_CODES.presetUnavailable
          : (opened.error?.code === WRITE_ERROR_CODES.sessionPendingCleanup ? WRITE_ERROR_CODES.sessionPendingCleanup : 'open_failed');
        windowMeta = nonEmpty(opened.sessionId) === ''
          ? { status: 'failed', reason: code }
          : { status: 'opened', sessionId: opened.sessionId, reason: code };
        registrationMeta = registrationOf('skipped', 'window_not_opened', stageId);
        sealMeta = { status: 'skipped', reason: 'window_not_opened' };
        return failedResult(
          code,
          opened.error?.name ?? 'DispatchCreateError',
          message,
          {
            retryable: opened.error?.code === WRITE_ERROR_CODES.presetUnavailable ? false : true,
            ...(nonEmpty(opened.sessionId) === '' ? {} : { sessionId: opened.sessionId }),
          },
        );
      }
      sessionId = opened.sessionId;
      windowMeta = { status: 'opened', sessionId };
      mark('window_opened', ['--窗口', sessionId]);
      rec = refresh();
      await joinWorkspace('dispatch', sessionId, cwd, context);
      const selected = await selectModel('dispatch', sessionId, ready.built.route, cwd, context);
      if (selected.ok !== true) {
        const message = messageOf(selected.error);
        mark('failed', ['--状态', 'failed', '--错误', message, '--窗口', sessionId]);
        registrationMeta = registrationOf('skipped', 'model_failed', stageId);
        sealMeta = { status: 'skipped', reason: 'model_failed' };
        return failedResult('model_failed', selected.error?.name ?? 'DispatchModelError', message,
          { sessionId, goalId: ready.goalId, retryable: true });
      }
      await renameSession('dispatch', sessionId, ready.built.title, cwd, context);
      rec = refresh();
    }
    // 登记：attach --requestId 按预留记录推进；不再从标题反解编号。
    if (!reservationStepOk(rec, 'registered')) {
      const attachArgv = [
        'attach', '--requestId', requestId, '--itemKey', itemKey,
        '--id', stageId, '--name', nonEmpty(rec['名称']) || res.name,
        '--part', nonEmpty(rec['部分']) || res.part,
        '--任务模式', nonEmpty(rec['任务类型']) || res.taskType || '实施',
        '--window', sessionId,
        '--目标', nonEmpty(rec['父目标id']) || nonEmpty(rec['目标id']),
        '--by', fromSessionId,
      ];
      if (orderPath !== '') attachArgv.push('--order', orderPath);
      if (rec['要求最具体'] === true) attachArgv.push('--要求最具体');
      const reservedPaths = Array.isArray(rec['授权写路径'])
        ? rec['授权写路径']
        : (Array.isArray(res.writePaths) ? res.writePaths : []);
      for (const writePath of reservedPaths) attachArgv.push('--授权写路径', writePath);
      const attached = runReservationLedger(project, attachArgv);
      if (attached.status !== 0) {
        const message = `${attached.stderr ?? ''}\n${attached.stdout ?? ''}`.trim()
          || `记账.py attach 退出码 ${String(attached.status)}`;
        mark('registered', ['--状态', 'partial', '--错误', message, '--窗口', sessionId]);
        registrationMeta = registrationOf('failed', 'registration_failed', stageId);
        sealMeta = { status: 'skipped', reason: 'registration_failed' };
        return failedResult('registration_failed', 'DispatchStageError', message,
          { sessionId, goalId: ready.goalId, retryable: true });
      }
      mark('registered', ['--窗口', sessionId]);
      mergeWarnings(warnings, ledgerWarningsOf(attached));
      invalidatePromptContext([nonEmpty(project?.['账本'])]);
      registrationMeta = registrationOf('registered', '', stageId);
      inheritSession('dispatch', sessionId, fromSessionId, cwd);
      rec = refresh();
    } else if (reservationStepOk(rec, 'registered')) {
      registrationMeta = registrationOf('registered', '', stageId);
    }
    // 封存：新路径显式传 stageId/windowId/orderPath，标题改名不影响关联；失败不发首条。
    let sealWarnings = [];
    if (!reservationStepOk(rec, 'sealed')) {
      const sealed = runSealCheck('dispatch', {
        title: ready.built.title,
        brief: ready.built.brief,
        cwd,
        root: nonEmpty(project['根']),
        sessionId,
        windowId: sessionId,
        stageId,
        orderPath,
        fromSessionId,
      }, context);
      sealWarnings = sealed.warnings;
      sealMeta = sealStatusOf(sealed);
      if (sealed.failed) {
        mark('sealed', ['--状态', 'partial', '--错误', sealed.detail, '--窗口', sessionId]);
        return failedResult('seal_failed', 'DispatchSealError', sealed.detail,
          { sessionId, goalId: ready.goalId, retryable: true, ...(sealWarnings.length > 0 ? { warnings: sealWarnings } : {}) });
      }
      if (sealed.result?.sealed === true) {
        sealMeta = { status: 'sealed' };
        mark('sealed', ['--窗口', sessionId]);
        rec = refresh();
      }
    } else {
      sealMeta = { status: 'sealed' };
    }
    // 投递：已成功过就绝不重发。
    let deliveryDetail = rec?.['步骤']?.['delivered']?.detail ?? null;
    if (!reservationStepOk(rec, 'delivered')) {
      const delivered = await deliver('dispatch', taskRequest(ready.built.title, ready.built.brief, { kind: 'session', sessionId }), { ...context, cwd });
      if (delivered.ok !== true) {
        const message = messageOf(delivered.error ?? '投递失败');
        mark('delivered', ['--状态', 'partial', '--错误', message, '--窗口', sessionId]);
        deliveryMeta = {
          status: 'failed',
          ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        };
        return failedResult('delivery_failed', delivered.error?.name ?? 'DispatchDeliveryError', message, {
          sessionId,
          ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
          ...(delivered.receipt === undefined ? {} : { receipt: delivered.receipt }),
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
          retryable: true,
        }, {}, { failure: false });
      }
      deliveryDetail = {
        messageId: delivered.messageId ?? null,
        taskId: delivered.taskId ?? null,
        ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
      };
      mark('delivered', ['--窗口', sessionId, '--结果', JSON.stringify(deliveryDetail)]);
      rec = refresh();
    } else if (deliveryDetail !== null && typeof deliveryDetail === 'object') {
      deliveryDetail = { ...deliveryDetail };
    }
    const detail = deliveryDetail !== null && typeof deliveryDetail === 'object' ? deliveryDetail : {};
    deliveryMeta = {
      status: 'delivered',
      ...(detail.messageId === undefined || detail.messageId === null ? {} : { messageId: detail.messageId }),
      ...(detail.taskId === undefined || detail.taskId === null ? {} : { taskId: detail.taskId }),
      ...(detail.cleanupFailed === true ? { cleanupFailed: true } : {}),
    };
    const queuedTicket = nonEmpty(rec?.['票据']) || nonEmpty(rec?.['队列']?.['票据']);
    const queueWasQueued = rec?.['队列'] !== null && typeof rec?.['队列'] === 'object'
      && nonEmpty(rec['队列']['状态']) !== '';
    const result = decorateNewResult({
      index,
      kind: 'new',
      ok: true,
      sessionId,
      messageId: detail.messageId ?? null,
      taskId: detail.taskId ?? null,
      stageId,
      requestId,
      goalId: ready.goalId,
      ...(nonEmpty(ready.parentGoalId) === '' ? {} : { parentGoalId: ready.parentGoalId }),
      ...(detail.cleanupFailed === true ? { cleanupFailed: true } : {}),
      ...(warnings.length > 0 || sealWarnings.length > 0
        ? { warnings: mergeWarnings([...warnings], sealWarnings) }
        : {}),
    }, {
      window: windowMeta,
      registration: registrationMeta,
      seal: sealMeta,
      delivery: deliveryMeta,
      queue: queueWasQueued
        ? { state: 'done', ...(queuedTicket === '' ? {} : { ticketId: queuedTicket }) }
        : { state: 'none' },
    });
    mark('done', [
      '--窗口', sessionId,
      '--结果', JSON.stringify(result),
      ...(queueWasQueued
        ? [...(queuedTicket === '' ? [] : ['--票据', queuedTicket]), '--队列状态', 'done']
        : []),
    ]);
    return result;
  }

  /** dispatch 的单项目标：投递 → 规整成一项结果（形状固定为 { index, kind, ok, ... }）。 */
  async function dispatchOne(index, item, batch, fromSessionId, extra = {}, prepared = null) {
    const kind = typeof item?.kind === 'string' ? item.kind : null;
    const context = { batch, index, fromSessionId, ...extra };
    const skillsAuthorization = nonEmpty(extra?.skillsAuthorization);
    if (kind === 'new') {
      const ready = prepared;
      if (ready === null || ready.ok !== true) {
        const error = ready?.error ?? inputError('kind:"new" 目标未准备完成。', 'target_not_prepared');
        return decorateNewResult({
          index,
          kind,
          ok: false,
          ...(ready?.goalId === undefined || ready.goalId === '' ? {} : { goalId: ready.goalId }),
          ...(ready?.parentGoalId === undefined ? {} : { parentGoalId: ready.parentGoalId }),
          error,
        }, {
          window: { status: 'not_attempted', reason: nonEmpty(error?.code) || 'target_not_prepared' },
          registration: registrationOf('skipped', 'not_prepared'),
          seal: { status: 'skipped', reason: 'not_prepared' },
          delivery: { status: 'not_attempted' },
          queue: { state: 'none' },
        }, { failure: true });
      }
      if (ready.newPath === true) {
        return dispatchReservedOne(index, item, batch, fromSessionId, extra, ready);
      }
      const built = ready.built;
      if (nonEmpty(ready.createdDir) !== '') built.createdDir = ready.createdDir;
      const opened = await openAgentSession('dispatch', built, context);
      if (opened.ok !== true) {
        const failureStage = opened.failureStage ?? 'window';
        const registrationReason = failureStage === 'delivery'
          ? 'delivery_failed'
          : (failureStage === 'model' ? 'model_failed' : 'window_not_opened');
        return decorateNewResult({
          index,
          kind,
          ok: false,
          ...(opened.sessionId === undefined ? {} : { sessionId: opened.sessionId }),
          ...(opened.taskId === undefined || opened.taskId === null ? {} : { taskId: opened.taskId }),
          error: opened.error,
          ...(opened.receipt === undefined ? {} : { receipt: opened.receipt }),
          ...(opened.cleanupFailed === true ? { cleanupFailed: true } : {}),
          ...(Array.isArray(opened.warnings) && opened.warnings.length > 0 ? { warnings: opened.warnings } : {}),
        }, {
          window: opened.window ?? { status: 'failed', reason: nonEmpty(opened.error?.code) || 'open_failed' },
          registration: registrationOf('skipped', registrationReason),
          seal: opened.seal ?? { status: 'skipped', reason: 'not_reached' },
          delivery: opened.delivery ?? { status: 'not_attempted' },
          queue: { state: 'none' },
        }, { failure: failureStage !== 'delivery' });
      }
      // 本次新窗的实际目录：开关与自动登记都按它命中项目（G95 / P80）
      const targetCwd = nonEmpty(built.create.cwd) || ready.cwd;
      inheritSession('dispatch', opened.sessionId, fromSessionId, targetCwd);
      // P80：批量开的新窗同样登记；失败只写日志，不改这一项的 ok
      const stageInfo = stageOfOpenWindow('dispatch', {
        title: built.title,
        cwd: targetCwd,
        sessionId: opened.sessionId,
        fromSessionId,
        goalId: ready.parentGoalId ?? ready.goalId,
        effectiveGoalId: ready.goalId,
        ...(ready.newChildGoal === undefined ? {} : { newChildGoal: ready.newChildGoal }),
      });
      const registration = registrationOf(
        stageInfo?.status ?? 'failed',
        stageInfo?.reason ?? '',
        stageInfo?.stageId ?? '',
      );
      const allWarnings = [
        ...(Array.isArray(ready.warnings) ? ready.warnings : []),
        ...(Array.isArray(opened.warnings) ? opened.warnings : []),
        ...(Array.isArray(stageInfo?.warnings) ? stageInfo.warnings : []),
        ...(typeof stageInfo?.warning === 'string' && stageInfo.warning !== '' ? [stageInfo.warning] : []),
      ];
      return decorateNewResult({
        index,
        kind,
        ok: true,
        sessionId: opened.sessionId,
        messageId: opened.messageId,
        taskId: opened.taskId,
        goalId: ready.goalId,
        ...(ready.parentGoalId === undefined ? {} : { parentGoalId: ready.parentGoalId }),
        ...(opened.cleanupFailed === true ? { cleanupFailed: true } : {}),
        ...(allWarnings.length > 0 ? { warnings: [...new Set(allWarnings)] } : {}),
      }, {
        window: opened.window ?? { status: 'opened', sessionId: opened.sessionId },
        registration,
        seal: opened.seal ?? { status: 'skipped', reason: 'not_reached' },
        delivery: opened.delivery ?? { status: 'delivered' },
        queue: { state: 'none' },
      });
    }
    if (kind === 'session') {
      // P191：kind:'session' 不新建环节，不接受 goalId；传了就整项拒绝，不投递、不写账本。
      const rawGoal = item?.goalId;
      const goalGiven = rawGoal !== undefined && rawGoal !== null
        && (typeof rawGoal !== 'string' || rawGoal.trim() !== '');
      const childGiven = item?.newChildGoal !== undefined && item?.newChildGoal !== null;
      if (goalGiven || childGiven) {
        return withResultExtras({
          index,
          kind,
          ok: false,
          error: {
            name: 'DispatchInputError',
            code: 'goal_not_applicable',
            message: 'kind:"session" 只向已有会话投递、不新建环节，不能带 goalId 或 newChildGoal；新任务挂目标请用 kind:"new"，已有环节改挂请由总控用 记账.py link-stages。',
          },
        }, { outcome: 'failed', delivery: { status: 'not_attempted' }, queue: { state: 'none' } });
      }
      const forbidden = SESSION_NEW_ONLY_FIELDS.filter(field => fieldGiven(item?.[field]));
      if (forbidden.length > 0) {
        return withResultExtras({
          index,
          kind,
          ok: false,
          error: {
            name: 'DispatchInputError',
            code: 'session_fields_not_allowed',
            message: `kind:"session" 不接受新窗专用字段（${forbidden.join('、')}）；发给已有会话只传 kind、sessionId、text。`,
          },
        }, { outcome: 'failed', delivery: { status: 'not_attempted' }, queue: { state: 'none' } });
      }
      const replyToOrchestrator = extra?.employeeReceipt === true
        || targetIsOrchestrator(nonEmpty(item?.sessionId));
      const built = sessionRequest(item, replyToOrchestrator ? receiptPrefix(fromSessionId) : PREFIX, skillsAuthorization);
      if (built.error !== undefined) {
        return withResultExtras({
          index,
          kind,
          ok: false,
          error: built.error,
        }, { outcome: 'failed', delivery: { status: 'not_attempted' }, queue: { state: 'none' } });
      }
      // P295：员工回执统一走共享 receiptService（路由/去重/完成信号/收件箱一份实现）；
      // 总控点名任意会话仍走原来的 deliver 直投。
      const delivered = extra?.employeeReceipt === true
        ? await receiptService.deliverLegacyEmployeeReceipt({
          exec: context?.employeeExec,
          text: typeof item?.text === 'string' ? item.text : '',
          recipient: nonEmpty(item?.sessionId),
          route: extra?.employeeReceiptRoute,
          request: built.request,
          context,
        })
        : await deliver('dispatch', built.request, context);
      if (!delivered.ok) {
        return withResultExtras({
          index,
          kind,
          ok: false,
          ...(delivered.taskId === null ? {} : { taskId: delivered.taskId }),
          error: delivered.error,
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        }, {
          outcome: 'failed',
          delivery: {
            status: 'failed',
            ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
            ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
          },
          queue: { state: 'none' },
        });
      }
      // P248：回执类消息进总控回执收件箱，不在这里直接唤起；结果标明已入队（或终态已丢弃）。
      if (delivered.inbox === true) {
        const receiptId = typeof delivered.id === 'string' ? delivered.id : '';
        const dropped = delivered.dropped === true;
        return withResultExtras({
          index,
          kind,
          ok: true,
          ...(delivered.queued === true ? { queued: true } : {}),
          ...(delivered.dropped === true ? { dropped: true } : {}),
          inbox: true,
          sessionId: delivered.targetSessionId ?? built.request.target.sessionId,
          ...(typeof delivered.id === 'string' ? { receiptId: delivered.id } : {}),
          ...(delivered.duplicate === true ? { duplicate: true } : {}),
        }, {
          outcome: dropped ? 'failed' : 'queued',
          delivery: {
            status: dropped ? 'not_attempted' : 'inbox_queued',
            ...(receiptId === '' ? {} : { receiptId }),
          },
          queue: dropped
            ? { state: 'skipped', reason: 'inbox_dropped' }
            : { state: 'queued', reason: 'receipt_inbox' },
        });
      }
      if (delivered.messageId === null || delivered.targetSessionId === null) {
        return withResultExtras({
          index,
          kind,
          ok: false,
          taskId: delivered.taskId,
          error: {
            name: 'DispatchDeliveryError',
            code: 'missing_delivery_receipt',
            message: 'schedule run returned no lastDelivery.messageId or targetSessionId',
          },
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        }, {
          outcome: 'failed',
          delivery: {
            status: 'failed',
            ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
            ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
          },
          queue: { state: 'none' },
        });
      }
      return withResultExtras({
        index,
        kind,
        ok: true,
        sessionId: delivered.targetSessionId,
        messageId: delivered.messageId,
        taskId: delivered.taskId,
        ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
      }, {
        outcome: 'dispatched',
        delivery: {
          status: 'delivered',
          messageId: delivered.messageId,
          ...(delivered.taskId === undefined || delivered.taskId === null ? {} : { taskId: delivered.taskId }),
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
        },
        queue: { state: 'none' },
      });
    }
    return {
      index,
      kind,
      ok: false,
      error: {
        name: 'DispatchInputError',
        code: 'invalid_target',
        message: 'target.kind 必须是 "new" 或 "session"。',
      },
    };
  }

  /**
   * P164 report_progress：员工中途留检查点。
   * 身份：调用会话必须在某个已登记项目账本里，是恰好一条 已发 / 进行中 环节的 员工窗口。
   * 写入只经该项目账本同目录的 记账.py checkpoint（解释器 config.python → DSH_PYTHON → python）；
   * 本函数自己不写任何文件，任何失败都回 { ok:false, error:{ name, code, message } }，不抛异常。
   */
  const runReportProgress = (args, exec) => {
    try {
      const normalized = normalizeProgressInput(args);
      if (!normalized.ok) return normalized;
      const sessionId = takeSessionId(exec);
      const registry = readRegistry(registryFile);
      const hits = sessionId === null ? [] : progressCandidateStages(registry, sessionId);
      if (hits.length === 0) {
        return {
          ok: false,
          error: {
            name: 'ProgressGuard',
            code: 'not_registered',
            message: '调用会话不是任何在跑环节（已发 / 进行中）的登记员工窗口，不能留检查点。',
          },
        };
      }
      if (hits.length > 1) {
        return {
          ok: false,
          error: {
            name: 'ProgressGuard',
            code: 'ambiguous_window',
            message: `调用会话同时登记了 ${hits.length} 个在办环节（${hits.map(hit => hit.stage.id).join('、')}），分不清该记给哪一个，不能留检查点。`,
          },
        };
      }
      if (nonEmpty(hits[0].stage?.['任务模式']) !== '实施') {
        return {
          ok: false,
          error: {
            name: 'ProgressGuard',
            code: WRITE_ERROR_CODES.actionNotAllowed,
            message: `当前环节任务模式=${nonEmpty(hits[0].stage?.['任务模式']) || '未登记（未知）'}；只读探查/未知模式不授予报告检查点权限（report_progress 只给实施模式）。`,
          },
        };
      }
      const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
      const identityNow = resolveWindowIdentity({
        registry,
        sessionId: sessionId ?? '',
        cwd: takeCwd(exec) ?? undefined,
        headerPreset,
      });
      if (identityNow.role !== 'employee' || identityNow.mode !== 'implement') {
        return {
          ok: false,
          error: {
            name: 'ProgressGuard',
            code: WRITE_ERROR_CODES.actionNotAllowed,
            message: '身份/任务模式解析不是实施模式员工窗，不授予报告检查点权限。',
          },
        };
      }
      const { project, stage } = hits[0];
      const ledgerDir = path.dirname(project['账本']);
      const script = path.join(ledgerDir, '记账.py');
      const v = normalized.value;
      const argv = [script, 'checkpoint', '--id', stage.id, '--window', sessionId, '--summary', v.summary];
      if (v.phase !== '') argv.push('--phase', v.phase);
      if (v.next !== '') argv.push('--next', v.next);
      if (v.blocker !== '') argv.push('--blocker', v.blocker);
      for (const item of v.evidence) argv.push('--evidence', item);
      const python = nonEmpty(config?.python) || nonEmpty(process.env.DSH_PYTHON) || 'python';
      let run;
      try {
        run = spawnOf(python, argv, {
          cwd: ledgerDir,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        }) ?? {};
      } catch (error) {
        return { ok: false, error: { name: 'ProgressError', code: 'spawn_failed', message: messageOf(error) } };
      }
      const stdout = typeof run.stdout === 'string' ? run.stdout : '';
      const stderr = typeof run.stderr === 'string' ? run.stderr : '';
      const printed = [stdout, stderr]
        .filter(value => value.trim() !== '')
        .map(value => value.trim())
        .join('\n')
        .trim();
      if (run.error !== undefined && run.error !== null) {
        return { ok: false, error: { name: 'ProgressError', code: 'spawn_failed', message: messageOf(run.error) } };
      }
      if (run.status !== 0) {
        return {
          ok: false,
          error: {
            name: 'ProgressError',
            code: 'script_failed',
            message: printed === ''
              ? `记账.py checkpoint 退出码 ${String(run.status)}，没有输出`
              : printed,
          },
        };
      }
      let parsed = null;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        parsed = null;
      }
      if (parsed === null || typeof parsed !== 'object' || parsed.ok !== true
        || parsed.id !== stage.id || typeof parsed.at !== 'string' || typeof parsed.round !== 'number') {
        return {
          ok: false,
          error: {
            name: 'ProgressError',
            code: 'script_failed',
            message: printed === '' ? '记账.py checkpoint 成功退出但没有返回可解析的结果。' : printed,
          },
        };
      }
      return { ok: true, id: parsed.id, at: parsed.at, round: parsed.round };
    } catch (error) {
      return { ok: false, error: { name: 'ProgressError', code: 'unexpected', message: messageOf(error) } };
    }
  };

  const reportProgressDefinition = define({
    name: 'report_progress',
    description: REPORT_PROGRESS_DESCRIPTION,
    parameters: objectParameters({
      summary: {
        type: 'string',
        description: '必填：现在的进展摘要，去首尾空白后 1–200 字；用 1–2 句写清做到了哪。',
      },
      next: {
        type: 'string',
        description: '可选：下一步打算做什么，去首尾空白后最多 200 字。',
      },
      phase: {
        type: 'string',
        description: '可选：当前阶段名，去首尾空白后最多 200 字；按任务实际，不套固定阶段。',
      },
      blocker: {
        type: 'string',
        description: '可选：当前卡点，去首尾空白后最多 200 字；没有卡点就省略。',
      },
      evidence: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 3,
        description: '可选：证据路径列表，最多 3 条，每条去首尾空白后 1–300 字。',
      },
    }, ['summary']),
    execute(args, exec) {
      const contractBlocked = contractBlockOfExec(exec);
      if (contractBlocked !== null) return contractBlocked;
      return runReportProgress(args, exec);
    },
  });

  ctx.tools.register(define({
    name: 'dispatch',
    description: DISPATCH_DESCRIPTION,
    parameters: objectParameters({
      targets: {
        type: 'array',
        description: `最多 ${DISPATCH_MAX_BATCH_TARGETS} 项，一次给齐。`,
        items: {
          type: 'object',
          properties: {
            kind: {
              type: 'string',
              enum: ['new', 'session'],
            },
            title: { type: 'string' },
            cwd: { type: 'string' },
            preset: { type: 'string' },
            provider: { type: 'string' },
            model: { type: 'string' },
            reasoningEffort: { type: 'string' },
            goalId: {
              type: 'string',
              description: 'new 必填：confirmed、active、未挂别的目标；session 禁带。',
            },
            requireMostSpecific: { type: 'boolean' },
            newChildGoal: {
              type: 'object',
              description: '仅总控 new 同笔拆解。',
              properties: {
                title: { type: 'string' },
                acceptance: { type: 'string' },
                basis: { type: 'string' },
              },
              required: ['title', 'acceptance', 'basis'],
              additionalProperties: false,
            },
            brief: { type: 'string' },
            requestId: { type: 'string' },
            itemKey: { type: 'string' },
            stageId: { type: 'string' },
            orderPath: { type: 'string' },
            name: { type: 'string' },
            part: { type: 'string' },
            taskType: { type: 'string' },
            writePaths: {
              type: 'array',
              items: { type: 'string' },
            },
            sessionId: { type: 'string', description: 'session 必填：session- 开头；员工只验形状。' },
            text: { type: 'string' },
            skills: {
              type: 'array',
              items: { type: 'string' },
              description: '仅总控且 allowWorkerSkills=true。',
            },
          },
          required: ['kind'],
          additionalProperties: false,
        },
      },
      maxConcurrent: {
        type: 'integer',
        description: `总控本批并发 ${SETTINGS_SPEC.maxConcurrent.range[0]}–${SETTINGS_SPEC.maxConcurrent.range[1]}，默认 ${SETTINGS_SPEC.maxConcurrent.default}。`,
      },
    }, ['targets']),
    async execute(args, exec) {
      const decision = {};
      const rejected = guard('dispatch', args, exec, decision);
      if (rejected !== null) return rejected;
      const contractBlocked = contractBlockOfExec(exec);
      if (contractBlocked !== null) {
        return {
          ok: false,
          total: 0,
          succeeded: 0,
          failed: 0,
          results: [],
          error: contractBlocked.error,
        };
      }
      syncAllCapacityEventHolds();
      const rawTargets = Array.isArray(args?.targets) ? args.targets : null;
      if (rawTargets === null || rawTargets.length === 0) {
        return {
          ok: false,
          total: 0,
          succeeded: 0,
          failed: 0,
          results: [],
          error: inputError('targets 必须是非空数组。'),
        };
      }
      /*
       * P212：员工回执的入参 sessionId 只用于形状校验（guard 已验）；实际投递目标改用同一调用
       * 由 resolveReceiptRoute 从当前账本解析出的总控。原 args 不改；总控点名目标时 decision 为空，
       * rawTargets 原样使用，不会被重写到总控自己。
       */
      const employeeReceiptTarget = nonEmpty(decision.employeeReceiptTarget);
      const employeeReceipt = employeeReceiptTarget !== '';
      const targets = employeeReceipt && rawTargets.length === 1
        && rawTargets[0] !== null && typeof rawTargets[0] === 'object'
        ? [{ ...rawTargets[0], sessionId: employeeReceiptTarget }]
        : rawTargets;
      const deliveryExtra = employeeReceipt
        ? { employeeReceipt: true, employeeReceiptRoute: decision.employeeReceiptRoute, employeeExec: exec }
        : {};
      if (targets.length > DISPATCH_MAX_BATCH_TARGETS) {
        return {
          ok: false,
          total: targets.length,
          succeeded: 0,
          failed: 0,
          results: [],
          error: inputError(`targets 最多 ${DISPATCH_MAX_BATCH_TARGETS} 项，收到 ${targets.length} 项。`, 'batch_too_large'),
        };
      }
      const maxConcurrent = parseMaxConcurrent(args?.maxConcurrent);
      const batch = randomUUID();
      const fromSessionId = takeSessionId(exec);
      const skillsPlan = skillsPlanFor(targets, exec, fromSessionId);
      if (skillsPlan.ok !== true) {
        return {
          ok: false,
          total: targets.length,
          succeeded: 0,
          failed: 0,
          queued: 0,
          results: [],
          error: skillsPlan.error,
        };
      }
      const skillsAuthorizations = skillsPlan.authorizations;
      const results = new Array(targets.length);
      let cursor = 0;
      /**
       * P138：跑一项目标。kind:'new' 先申请槽位（全局上限 maxRunningWindows）：
       * - 有空槽：当场跑，跑完 finally 释放让位；
       * - 满槽：进进程内队列，这一项回 { ok:true, queued:true, ticketId, position }（不算失败），
       *   槽一空由队列按先进先出自动依次执行，执行结果写进投递日志（不再回这一批的 results）。
       */
      const runTarget = async (index) => {
        const target = targets[index];
        const skillsAuthorization = skillsAuthorizations.get(index) ?? '';
        if (target === null || typeof target !== 'object' || target.kind !== 'new') {
          results[index] = await dispatchOne(index, target, batch, fromSessionId, { skillsAuthorization, ...deliveryExtra });
          return;
        }
        // 可选 cwd、goalId、正文与模型都在占槽之前校验；非法/终态只令本项失败，不建会话不占槽。
        const prepared = prepareNewTarget(target, exec, skillsAuthorization, index, fromSessionId);
        if (prepared.ok !== true) {
          const reason = nonEmpty(prepared.error?.code) || 'prepared_failed';
          results[index] = decorateNewResult({
            index,
            kind: target.kind,
            ok: false,
            ...(prepared.goalId === undefined || prepared.goalId === '' ? {} : { goalId: prepared.goalId }),
            ...(prepared.parentGoalId === undefined ? {} : { parentGoalId: prepared.parentGoalId }),
            error: prepared.error,
          }, {
            window: { status: 'not_attempted', reason },
            registration: registrationOf('skipped', 'not_prepared'),
            seal: { status: 'skipped', reason: 'not_prepared' },
            delivery: { status: 'not_attempted' },
            queue: { state: 'none' },
          }, { failure: true });
          return;
        }
        const title = prepared.built.title;
        const queuedReservation = prepared.newPath === true ? prepared.reservation : null;
        const recheckQueuedTarget = () => {
          const project = queuedReservation?.project
            ?? matchProject(readRegistry(registryFile), nonEmpty(prepared.cwd));
          if (project === null || project === undefined) {
            return { ok: false, reason: 'project_not_registered', error: '出队重验失败：工程已不在登记表里' };
          }
          const ledgerNow = readJsonFile(project['账本']).value ?? null;
          if (ledgerNow === null || typeof ledgerNow !== 'object') {
            return { ok: false, reason: 'ledger_unreadable', error: '出队重验失败：项目账本读不出来' };
          }
          const orchestrator = nonEmpty(ledgerNow?.['总控']?.sessionId);
          if (orchestrator !== '' && fromSessionId !== '' && orchestrator !== fromSessionId) {
            return { ok: false, reason: 'authorization_revoked', error: '出队重验失败：调用会话已不是本项目总控（授权失效）' };
          }
          if (queuedReservation !== null) {
            const rec = reservationRecordOf(project, queuedReservation.requestId, queuedReservation.itemKey);
            if (rec === null) {
              return { ok: false, reason: 'reservation_missing', error: '出队重验失败：预留记录不存在' };
            }
            if (rec['状态'] === 'blocked') {
              return { ok: false, reason: 'reservation_blocked', error: nonEmpty(rec['错误']) || '出队重验失败：预留记录已阻塞' };
            }
            if (rec['状态'] === 'done') return true;
            if (!Array.isArray(ledgerNow['部分']) || !ledgerNow['部分'].some(part => part?.id === rec['部分'])) {
              return { ok: false, reason: 'part_missing', error: `出队重验失败：部分 ${rec['部分']} 已不存在` };
            }
            const cwdNow = nonEmpty(prepared.cwd) || nonEmpty(target?.cwd);
            const goalNow = nonEmpty(rec['父目标id']) !== ''
              ? checkGoalForCwd(nonEmpty(rec['父目标id']), cwdNow, {
                stageId: queuedReservation.stageId, newChildGoal: rec['新子目标'], allowEmptyChildId: false,
                requireMostSpecific: rec['要求最具体'] === true,
              })
              : checkGoalForCwd(nonEmpty(rec['目标id']), cwdNow, {
                stageId: queuedReservation.stageId,
                requireMostSpecific: rec['要求最具体'] === true,
              });
            if (goalNow.ok !== true) {
              return { ok: false, reason: 'goal_not_active', error: `出队重验失败：${goalNow.error?.message ?? '目标已不可用'}` };
            }
            return true;
          }
          // 旧标题路径也做目标重验；不依赖请求键。
          const parsed = parseStageTitle(nonEmpty(target?.title));
          const goalNow = checkGoalForCwd(target?.goalId, nonEmpty(prepared.cwd) || nonEmpty(target?.cwd), {
            stageId: parsed === null ? '' : parsed.id,
            newChildGoal: target?.newChildGoal,
            requireMostSpecific: target?.requireMostSpecific === true,
          });
          if (goalNow.ok !== true) {
            return { ok: false, reason: 'goal_not_active', error: `出队重验失败：${goalNow.error?.message ?? '目标已不可用'}` };
          }
          return true;
        };
        const borrowed = windowQueue.begin('dispatch', title);
        if (borrowed.acquired === true) {
          try {
            results[index] = await dispatchOne(index, target, batch, fromSessionId, { queue: 'started', queuePosition: 0, skillsAuthorization }, prepared);
          } finally {
            windowQueue.release();
          }
          return;
        }
        const ticket = windowQueue.enqueue({
          kind: 'dispatch',
          title,
          tool: 'dispatch',
          goalId: prepared.goalId,
          batchId: batch,
          index,
          ...(queuedReservation === null ? {} : {
            requestId: queuedReservation.requestId,
            itemKey: queuedReservation.itemKey,
            stageId: queuedReservation.stageId,
          }),
          precheck: recheckQueuedTarget,
          onSkip: queuedReservation === null ? undefined : (info) => {
            reservationStep(queuedReservation.project, queuedReservation.requestId, queuedReservation.itemKey,
              'failed', [
                '--状态', 'failed',
                '--错误', String(info?.error ?? info?.reason ?? '排队超时'),
                '--票据', nonEmpty(info?.ticketId),
                '--队列状态', 'skipped',
                '--原因', nonEmpty(info?.reason) || '排队超时',
              ], fromSessionId);
          },
          onError: queuedReservation === null ? undefined : (info, error) => {
            const message = messageOf(error);
            reservationStep(queuedReservation.project, queuedReservation.requestId, queuedReservation.itemKey,
              'failed', [
                '--状态', 'failed',
                '--错误', message,
                '--票据', nonEmpty(info?.ticketId),
                '--队列状态', 'failed',
                '--原因', message,
              ], fromSessionId);
          },
          run: async (info) => {
            if (info?.blocked === true) {
              const reason = info?.reason ?? 'blocked';
              const errorText = String(info?.error ?? info?.reason ?? '出队重验失败');
              if (queuedReservation !== null) {
                reservationStep(queuedReservation.project, queuedReservation.requestId, queuedReservation.itemKey,
                  'blocked', [
                    '--状态', 'blocked',
                    '--错误', errorText,
                    '--票据', nonEmpty(info?.ticketId),
                    '--队列状态', 'blocked',
                    '--原因', reason,
                  ], fromSessionId);
              }
              // 终态行 queue-blocked 已由队列在出队重验失败时写出（带票据/批次/请求字段）。
              return;
            }
            const item = await dispatchOne(index, target, batch, fromSessionId, {
              queue: 'started',
              queuePosition: info?.position ?? 1,
              skillsAuthorization,
            }, prepared);
            const queueTicketId = nonEmpty(info?.ticketId);
            if (item !== null && typeof item === 'object') {
              item.queue = {
                ...(item.queue !== null && typeof item.queue === 'object' ? item.queue : {}),
                state: 'done',
                ...(queueTicketId === '' ? {} : { ticketId: queueTicketId }),
                position: Number.isInteger(info?.position) ? info.position : 1,
              };
            }
            if (queuedReservation !== null) {
              reservationStep(queuedReservation.project, queuedReservation.requestId, queuedReservation.itemKey,
                'done', [
                  '--票据', queueTicketId,
                  '--队列状态', 'done',
                  '--结果', JSON.stringify(item),
                  ...(item?.sessionId === undefined || item.sessionId === null ? {} : ['--窗口', item.sessionId]),
                ], fromSessionId);
            }
            writeLog({
              tool: 'dispatch',
              step: 'queue-done',
              queue: 'done',
              queuePosition: info?.position ?? 1,
              queueWaitMs: info?.waitedMs ?? 0,
              ticketId: queueTicketId === '' ? null : queueTicketId,
              batch,
              batchId: batch,
              index,
              fromSessionId,
              targetSessionId: item?.sessionId ?? null,
              ok: item?.ok === true,
              outcome: item?.outcome ?? null,
              sessionId: item?.sessionId ?? null,
              messageId: item?.messageId ?? null,
              taskId: item?.taskId ?? null,
              cleanupFailed: item?.cleanupFailed === true,
              warnings: Array.isArray(item?.warnings) ? item.warnings : [],
              error: item?.ok === true ? null : String(item?.error?.message ?? item?.error ?? ''),
              goalId: prepared.goalId ?? null,
              requestId: queuedReservation?.requestId ?? null,
              stageId: queuedReservation?.stageId ?? null,
              result: item,
            });
          },
        });
        if (queuedReservation !== null) {
          reservationStep(queuedReservation.project, queuedReservation.requestId, queuedReservation.itemKey,
            'queued', ['--票据', ticket.ticketId, '--队列状态', 'queued'], fromSessionId);
        }
        results[index] = decorateNewResult({
          index,
          kind: 'new',
          ok: true,
          queued: true,
          ticketId: ticket.ticketId,
          position: ticket.position,
          ...(queuedReservation === null ? {} : {
            stageId: queuedReservation.stageId,
            requestId: queuedReservation.requestId,
            itemKey: queuedReservation.itemKey,
          }),
        }, {
          window: { status: 'not_attempted' },
          registration: registrationOf('skipped', 'queued', queuedReservation?.stageId ?? ''),
          seal: { status: 'skipped', reason: 'queued' },
          delivery: { status: 'not_attempted' },
          queue: { state: 'queued', ticketId: ticket.ticketId, position: ticket.position },
        }, { queued: true });
      };
      const worker = async () => {
        for (;;) {
          const index = cursor;
          cursor += 1;
          if (index >= targets.length) return;
          await runTarget(index);
        }
      };
      const workers = Array.from(
        { length: Math.min(maxConcurrent, targets.length) },
        () => worker(),
      );
      await Promise.all(workers);
      const succeeded = results.filter(item => item.ok === true).length;
      const failed = results.length - succeeded;
      const queued = results.filter(item => item?.queued === true).length;
      // P249：把每项上的封存告警汇总到顶层可选 warnings（无告警时字段不出现，旧结果形状不变）。
      const warnings = [];
      for (let i = 0; i < results.length; i += 1) {
        const item = results[i];
        if (!Array.isArray(item?.warnings)) continue;
        for (const text of item.warnings) warnings.push(`目标 ${i}（${item.kind}）：${text}`);
      }
      return {
        ok: failed === 0,
        total: results.length,
        succeeded,
        failed,
        queued,
        results,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
  }));
  ctx.tools.register(reportProgressDefinition);

  // ---------- P185/P16：总控专用合成事件（P16 起 dispatch_stage 默认启用；accept_stage 仍按开关注册） ----------
  // - dispatch_stage：一次调用完成「分配编号→写发单→开窗→登记→投递」，requestId 幂等、失败可续跑。
  // - accept_stage：一次调用提交总控已给出的裁决/结论/待处理新增与核销/要求变更，失败按事件流水续跑，
  //   派生刷新失败只报待刷新；不自动确认目标、不自动停用要求（04 方案不归本单）。
  // 仅在 config 显式 true 时注册；员工/商讨/探查预设的 deny 列表同时摘掉它们，
  // 执行时再按本项目账本 总控.sessionId 判一次身份（其他项目总控/普通窗被拒且零副作用）。
  const flowBackendOf = (fromSessionId) => {
    const sealWarnings = [];
    const noteSeal = (payload, context) => {
      const warnings = runSealHook('dispatch_stage', payload, context);
      if (warnings.length > 0) sealWarnings.push(...warnings);
    };
    const takeSealWarnings = () => sealWarnings.splice(0);
    if (deps !== null && typeof deps === 'object' && deps.flowBackend !== null && typeof deps.flowBackend === 'object') {
      // P221/P249：单测注入的后端也走同一投递前封存钩子（acceptance.mode 非 shadow 时钩子为空操作）；
      // 封存失败写投递日志并在 dispatch_stage 结果里带可选 warnings，不阻断投递。
      const injected = deps.flowBackend;
      const originalDeliver = typeof injected.deliver === 'function' ? injected.deliver.bind(injected) : null;
      return {
        ...injected,
        takeSealWarnings,
        async deliver(payload) {
          noteSeal({
            title: payload?.title,
            brief: payload?.text,
            root: nonEmpty(payload?.root),
            orderPath: nonEmpty(payload?.orderPath),
            sessionId: payload?.sessionId,
            windowId: payload?.sessionId,
            ...(nonEmpty(payload?.stageId) === '' ? {} : { stageId: nonEmpty(payload.stageId) }),
            fromSessionId,
          }, { batch: null, index: 0, fromSessionId });
          if (originalDeliver === null) throw new Error('flowBackend.deliver 不可用');
          return originalDeliver(payload);
        },
      };
    }
    const runLedger = (argv, cwd, ledgerDir) => spawnSync(pythonExe, [path.join(ledgerDir, '记账.py'), ...argv], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 60000,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    }) ?? { status: 1, stdout: '', stderr: 'python 启动失败' };
    return {
      takeSealWarnings,
      async openWindow({ title, cwd, brief, taskType }) {
        // P296：未显式 preset；newTargetRequest 按 taskType 选只读探查→explorer、其余→config.defaultPreset。
        const built = newTargetRequest({ title, cwd, brief, taskType }, cwd, defaultPreset, modelDefaults());
        if (built.error !== undefined) return { ok: false, error: built.error.message ?? '参数校验失败' };
        const context = { batch: null, index: 0, queue: 'started', queuePosition: 0, fromSessionId };
        const opened = await createSession('dispatch_stage', built.create, context);
        if (opened.error !== undefined) {
          return {
            ok: false,
            code: nonEmpty(opened.error.code),
            error: opened.error,
            ...(nonEmpty(opened.sessionId) === '' ? {} : { sessionId: opened.sessionId }),
          };
        }
        await joinWorkspace('dispatch_stage', opened.sessionId, cwd, context);
        const selected = await selectModel('dispatch_stage', opened.sessionId, built.route, cwd, context);
        if (selected.ok !== true) return { ok: false, error: messageOf(selected.error), sessionId: opened.sessionId };
        await renameSession('dispatch_stage', opened.sessionId, built.title, cwd, context);
        return { ok: true, sessionId: opened.sessionId };
      },
      async registerStage({ ledgerDir, root, stageId, name, part, orderPath, window, goalId, parentGoalId, newChildGoal, requestId, itemKey, taskType, writePaths }) {
        const argv = ['attach', '--id', stageId, '--name', name, '--part', part,
          '--window', window, '--order', orderPath, '--by', fromSessionId];
        if (nonEmpty(taskType) !== '') argv.push('--任务模式', nonEmpty(taskType));
        for (const writePath of Array.isArray(writePaths) ? writePaths : []) {
          if (nonEmpty(writePath) !== '') argv.push('--授权写路径', nonEmpty(writePath));
        }
        if (nonEmpty(requestId) !== '') argv.push('--requestId', nonEmpty(requestId));
        if (nonEmpty(itemKey) !== '') argv.push('--itemKey', nonEmpty(itemKey));
        // P255：目标必挂；newChildGoal 同笔拆解时 --目标 传父目标并带新子目标三项声明与子目标 id。
        const child = newChildGoal !== null && typeof newChildGoal === 'object' ? newChildGoal : null;
        const attachGoal = child === null ? nonEmpty(goalId) : (nonEmpty(parentGoalId) || nonEmpty(goalId));
        argv.push('--目标', attachGoal);
        if (child !== null) {
          argv.push('--新子目标', nonEmpty(child.title),
            '--新子目标验收口径', nonEmpty(child.acceptance),
            '--新子目标依据', nonEmpty(child.basis));
          if (nonEmpty(child.id) !== '') argv.push('--新子目标id', nonEmpty(child.id));
        }
        const run = runLedger(argv, root, ledgerDir);
        if (run.status !== 0) return { ok: false, error: `${run.stderr || run.stdout || `attach 退出码 ${run.status}`}`.trim() };
        invalidatePromptContext([path.join(ledgerDir, '账本.json')]);
        return { ok: true, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
      },
      async deliver({ sessionId, title, text, root: rootArg, orderPath, stageId }) {
        // P221/P249：dispatch_stage 已是投递前（关闭/未启用时不解封存）；封存失败不阻断投递。
        noteSeal({
          title,
          brief: text,
          root: nonEmpty(rootArg) || '',
          orderPath: nonEmpty(orderPath) || '',
          sessionId,
          windowId: sessionId,
          ...(nonEmpty(stageId) === '' ? {} : { stageId: nonEmpty(stageId) }),
          fromSessionId,
        }, { batch: null, index: 0, fromSessionId });
        const delivered = await deliver('dispatch_stage', taskRequest(title, text, { kind: 'session', sessionId }), {
          batch: null, index: 0, queue: 'started', queuePosition: 0, fromSessionId,
        });
        // P294：结果字段原样透传（不丢、不伪造）；cleanupFailed 只在 true 时带，receipt 后端给出时带。
        const extras = {
          ...(delivered.cleanupFailed === true ? { cleanupFailed: true } : {}),
          ...(delivered.receipt !== undefined ? { receipt: delivered.receipt } : {}),
        };
        if (delivered.ok !== true) return { ok: false, error: messageOf(delivered.error ?? '投递失败'), ...extras };
        return { ok: true, messageId: delivered.messageId, taskId: delivered.taskId, ...extras };
      },
      async runLedger({ argv, cwd, ledgerDir }) {
        const run = runLedger(argv, cwd, ledgerDir);
        if (run.status === 0) invalidatePromptContext([path.join(ledgerDir, '账本.json')]);
        return { ok: run.status === 0, status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
      },
      async refreshDerived({ root, ledgerDir }) {
        // P291：统一改调 记账.py refresh-derived --json（在记账锁内按摘要决定是否真跑）。
        const run = runLedger(['refresh-derived', '--json'], root, ledgerDir);
        let parsed = null;
        const text = String(run.stdout ?? '').trim();
        if (text !== '') {
          const rows = text.split(/\r?\n/u).filter(Boolean);
          for (let index = rows.length - 1; index >= 0 && parsed === null; index -= 1) {
            try {
              const value = JSON.parse(rows[index]);
              if (value !== null && typeof value === 'object' && Array.isArray(value.refreshed)) parsed = value;
            } catch { /* 忽略非 JSON 行 */ }
          }
        }
        if (parsed !== null) {
          const refreshed = Array.isArray(parsed.refreshed) ? parsed.refreshed : [];
          const pending = Array.isArray(parsed.pending) ? parsed.pending : [];
          const skipped = Array.isArray(parsed.skipped) ? parsed.skipped : [];
          const missing = Array.isArray(parsed.missing) ? parsed.missing : [];
          const ok = run.status === 0 && parsed.ok === true && pending.length === 0;
          return {
            ok, refreshed, pending, skipped, missing,
            ...(ok ? {} : { error: String(run.stderr ?? '').trim() || (pending.length > 0 ? `派生待刷新：${pending.join('、')}` : 'refresh-derived 未确认成功') }),
          };
        }
        return {
          ok: false, refreshed: [], pending: ['派生文件'], skipped: [], missing: [],
          error: String(run.stderr || run.stdout || `refresh-derived 退出码 ${run.status ?? '未知'}`).trim().slice(0, 300),
        };
      },
    };
  };
  const runFlowEvent = async (toolName, args, exec) => {
    const cwd = takeCwd(exec);
    const registry = readRegistry(registryFile);
    if (!registry.ok) {
      return { ok: false, code: 'not_registered', error: { name: 'FlowGuard', code: 'not_registered', message: `项目登记表不可用：${registryFile}` } };
    }
    syncAllCapacityEventHolds();
    const project = matchProject(registry, cwd);
    if (project === null) {
      return { ok: false, code: 'not_registered', error: { name: 'FlowGuard', code: 'not_registered', message: `当前 cwd=${String(cwd)} 不在任何已登记工程根下；合成事件只在已登记工程里用。` } };
    }
    const sessionId = takeSessionId(exec);
    const backend = flowBackendOf(sessionId);
    const env = {
      enabled: true,
      sessionId,
      root: project['根'],
      ledgerFile: project['账本'],
      registry,
      headerPreset: nonEmpty(exec?.agent?.session?.header?.agentPreset),
      backend,
      // P202：并行槽与普通派活共用设置里的 maxRunningWindows（每次现读，改完下一单即生效）。
      parallelLimit: runningWindowsLimit(),
      // P301：与普通派活共用同一个进程内容量池；事件活跃持有按项目 scope 对账。
      capacityPool: windowQueue,
    };
    const withSealWarnings = (result) => {
      const warnings = typeof backend?.takeSealWarnings === 'function' ? backend.takeSealWarnings() : [];
      if (warnings.length === 0 || result === null || typeof result !== 'object' || Array.isArray(result)) return result;
      return { ...result, warnings: [...(Array.isArray(result.warnings) ? result.warnings : []), ...warnings] };
    };
    // 只读明细与写路径同一道闸：先验启用与账本总控身份，拒绝时不读事件内容。
    const denied = identityError(env);
    if (denied !== null) return denied;
    if (nonEmpty(args?.op) === 'event') {
      return withSealWarnings(readFlowEvent(args?.requestId, env));
    }
    if (toolName === 'goal_event') return withSealWarnings(await runGoalEvent(args, env));
    return withSealWarnings(toolName === 'dispatch_stage' ? await runDispatchStage(args, env) : await runAcceptStage(args, env));
  };
  if (config?.dispatchEvent === true) {
    ctx.tools.register(define({
      name: 'dispatch_stage',
      description: [
        '总控专用（默认开启；配置 dispatchEvent:false 时不注册本工具，改走 reserve-stage + dispatch）：一次派一单，完成分配编号、写发单、开窗、登记员工窗口与状态「已发」、投递启动指令。',
        '只给本项目总控；员工/商讨/普通窗/其他项目总控被拒且零副作用。先全量校验，失败不开窗不占号不写账本。',
        'requestId 必填且稳定：同一 requestId+同一内容重放返回原结果或从失败步骤续跑，不重复开窗/占号。',
        'goalId 必填：本项目 目标树.json 里 source=confirmed、status=active 的目标稳定内部 id（形如 goal-…，不是 G1/G5.4）；登记时经 记账.py attach --目标 把新环节挂到该目标；缺目标/非法/候选/非进行中/环节已挂别的目标在写发单、占号、开窗之前整单拒绝且零副作用，不再允许不挂目标；目标下有进行中子目标（非最具体）默认只记 warnings 并放行，显式 requireMostSpecific=true 才严格拒绝。',
        `newChildGoal 可选（总控拆解）：{ title, acceptance, basis } 三项必填，goalId 为父目标（须进行中）；同笔建子目标（来源=总控拆解）并把新环节挂到它下面；从用户目标起最多拆解 2 层（默认 2，可配 1–3，目标树顶层 ${GOAL_DEPTH_FIELD}），超限/单独拆解被拒。`,
        '成功短回执：{ok, stageId, window, status:"已发", target, next, summary}，投递后端给出时带 cleanupFailed:true 与 receipt（原样透传，不伪造）；明细带 op:"event" + requestId 可查。',
      ].join(''),
      parameters: objectParameters({
        op: { type: 'string', enum: ['event'], description: '可选：传 event 表示只读取该 requestId 的事件明细（不写盘）。' },
        requestId: { type: 'string', description: '稳定请求标识；重试沿用同一个。' },
        name: { type: 'string', description: '环节短名称，如「流程减负B目标事件」。' },
        taskType: { type: 'string', enum: ['实施', '只读探查'], description: '任务类型；只读探查只查证交证据，不改产品/账本。' },
        writePaths: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：结构化授权写路径（相对工程根的文件或目录前缀）；只读探查必须为空；写入账本 环节[].授权写路径，每次写前复核。',
        },
        content: {
          type: 'object',
          description: '发单业务内容：验收目标/已知事实/要做的事/判据/边界/回报格式。',
          properties: {
            验收目标: { type: 'string' }, 已知事实: { type: 'string' }, 要做的事: { type: 'string' },
            判据: { type: 'string' }, 边界: { type: 'string' }, 回报格式: { type: 'string' },
          },
          required: ['验收目标', '已知事实', '要做的事', '判据', '边界', '回报格式'],
        },
        prefix: { type: 'string', description: '可选：1–2 位大写前缀；省略按账本现有前缀规则。' },
        part: { type: 'string', description: '可选：部分 id；省略 P0，必须已存在。' },
        allowParallel: { type: 'boolean', description: `可选：是否申请并行槽（默认 false；上限读设置 maxRunningWindows 的有效容量 ${CAPACITY_MIN}–${CAPACITY_MAX}，与普通派活共用同一容量池）。` },
        orderPath: { type: 'string', description: '可选：发单文件相对工程根路径；省略写 总控\\发单\\<编号>-<名称>-第1轮.md。' },
        requireMostSpecific: { type: 'boolean', description: '可选（默认 false）：true 时目标下有进行中子目标（非最具体）严格拒绝；false/省略仅告警放行。' },
        goalId: { type: 'string', description: '必填：目标稳定内部 id（形如 goal-…，不是 G1/G5.4）；须在本项目 目标树.json 里 source=confirmed、status=active；非法/候选/非进行中在占号写发单开窗前拒绝；非最具体默认仅告警，requireMostSpecific=true 才拒绝；不再允许不挂目标。' },
        newChildGoal: {
          type: 'object',
          description: `可选（总控拆解，只在建环节同笔发生）：{ title, acceptance, basis } 三项必填，goalId 为父目标（须进行中）；同笔建子目标并把新环节挂到它下面；层数上限默认 ${GOAL_DEPTH_DEFAULT}（可配 1–${GOAL_DEPTH_MAX}，目标树顶层 ${GOAL_DEPTH_FIELD}），超限/单独拆解被拒。`,
          properties: {
            title: { type: 'string', description: '拆解子目标标题（必填非空）。' },
            acceptance: { type: 'string', description: '拆解子目标验收口径（必填非空）。' },
            basis: { type: 'string', description: '拆解依据（必填非空）。' },
          },
          required: ['title', 'acceptance', 'basis'],
          additionalProperties: false,
        },
      }, ['requestId', 'name', 'taskType', 'content', 'goalId']),
      async execute(args, exec) { return runFlowEvent('dispatch_stage', args, exec); },
    }));
  }
  if (config?.acceptEvent === true) {
    ctx.tools.register(define({
      name: 'accept_stage',
      description: [
        '总控专用（默认关闭，需显式开启）：提交总控已验收给出的裁决与随附变更，机械落账并刷新派生文件。',
        '不替总控判 pass/conditional/reject；不自动清未点名挂账；不自动确认目标、不自动停用要求（04 方案未实施）。',
        '整组先全量校验，失败零写入并列出全部失败项；同一 requestId 重放不重复记账；派生失败只返回待刷新，可同 requestId 续跑。',
        '输入 verdict=pass|conditional|reject；reject 必带 rejectionReason；conditional 必带 conditionalGaps 或 addDebts。',
        '待处理新口径：addDebts / conditionalGaps 每项 [类型, 标题, 影响, 下一步, 细节?]（类型只收 验证 / 用户要求 / 后续事项；总控只给内容与类型，不填关联目标/来源环节）；pass/conditional 时状态与待处理新增/核销在同一次提交落盘，关联目标自动取该环节唯一挂的 confirmed+active 目标、来源环节自动写该环节编号；环节无目标/多目标、重复未清标题、字段或类型不合法整笔拒绝且零写入。',
        'clearDebts 每项 [编号, 原因, 结果]（原因与结果必填非空；结果=可核对结果/证据引用，如路径、决策:D#、回执或具体核对结论；条目须存在且未清，且 关联目标=本环节在目标树里唯一挂的 confirmed+active 目标 或 来源环节=本环节编号）；同笔新增与核销编号冲突、条目状态不符、越界条目等任一不合法整笔拒绝。没有遗留项时只通过。',
        '成功短回执：{ok, stageId, verdict, changes, derived, target, next, summary}。',
      ].join(''),
      parameters: objectParameters({
        op: { type: 'string', enum: ['event'], description: '可选：传 event 表示只读取该 requestId 的事件明细（不写盘）。' },
        requestId: { type: 'string', description: '稳定请求标识；重试沿用同一个。' },
        stageId: { type: 'string', description: '环节 ID，如 P186；必须处于待验收。' },
        verdict: { type: 'string', enum: ['pass', 'conditional', 'reject'], description: '总控已作出的裁决。' },
        conclusion: { type: 'string', description: '总控已给出的验收结论（写入本次 D 条，不扩写）。' },
        impact: { type: 'string', description: '总控已给出的影响面。' },
        receiptPath: { type: 'string', description: '回执路径（工程根内相对或绝对）。' },
        receiptSha256: { type: 'string', description: '回执文件 SHA256。' },
        rejectionReason: { type: 'string', description: 'reject 必填：退回说明。' },
        evidence: { type: 'array', description: '可选：附加证据 [{path, sha256?}]。', items: { type: 'object' } },
        clearDebts: { type: 'array', description: '可选：随通过同笔核销的未清待处理 [{编号, 原因, 结果}]；原因与结果必填非空（结果=可核对结果/证据引用：路径、决策:D#、回执或具体核对结论）；条目须存在且未清，且 关联目标=本环节唯一 confirmed+active 目标 或 来源环节=本环节编号，越界整笔拒绝。', items: { type: 'object' } },
        addDebts: { type: 'array', description: '可选：随通过同笔新增的待处理 [{类型, 标题, 影响, 下一步, 细节?}]（编号自动；类型=验证/用户要求/后续事项；不填关联目标/来源环节，由账本按环节唯一目标与来源环节自动写入）。', items: { type: 'object' } },
        conditionalGaps: { type: 'array', description: 'conditional 必填其一：未闭合旁证 [{类型, 标题, 影响, 下一步, 细节?}]，同笔记为待处理（不填关联目标/来源环节）。', items: { type: 'object' } },
        requirements: { type: 'array', description: '可选：明确的要求变更 [{action:"add|save|set", ...}]；目标关联留空。', items: { type: 'object' } },
      }, ['requestId', 'stageId', 'verdict', 'conclusion', 'impact', 'receiptPath', 'receiptSha256']),
      async execute(args, exec) { return runFlowEvent('accept_stage', args, exec); },
    }));
  }

  // P186：目标事件工具（默认关闭；config.goalEvent === true 才注册）。只记录总控给出的
  // 用户明确指示或完成判断；员工/商讨/普通窗/其他项目总控拒绝且不出现在员工工具面。
  if (config?.goalEvent === true) {
    ctx.tools.register(define({
      name: 'goal_event',
      description: [
        '总控专用（默认关闭，需显式开启）：记录正式目标事件（目标树.json）。',
        'create/adjust/abandon 只能记录用户明确指示，必须带用户原话 quote 与出处 ref；achieve 可由总控判定记录（source=总控，必须带 basis 依据）或记录用户确认完成（source=用户，带原话与出处）。',
        `candidate 建顶层候选（不生效，source=candidate）；confirmCandidate 依用户明确确认（quote+ref）转正式用户目标；decompose 单独调用被拒（拆解只在建环节同笔发生：dispatch kind:"new" / dispatch_stage 的 goalId+newChildGoal，或 记账.py attach/add-stage --新子目标）；configureDepth 配置拆解层数上限 1–${GOAL_DEPTH_MAX}（默认 ${GOAL_DEPTH_DEFAULT}）。`,
        '事件与关联要求自动停用同一逻辑事件，requestId 幂等；同 requestId 不同内容拒绝，重放返回原结果；程序不根据进度或任务全 pass 推断完成。',
        '成功短回执：{ok, requestId, action, goalId, summary, next}。',
      ].join(''),
      parameters: objectParameters({
        requestId: { type: 'string', description: '稳定请求标识；重试沿用同一个。' },
        action: { type: 'string', enum: ['create', 'adjust', 'abandon', 'achieve', 'candidate', 'confirmCandidate', 'decompose', 'configureDepth'], description: '创建/调整/放弃/完成/顶层候选/确认候选/拆解（单独调用被拒）/拆解配置。' },
        id: { type: 'string', description: '已有目标的稳定内部 id（adjust/abandon/achieve 必填）。' },
        title: { type: 'string', description: '创建时的目标标题。' },
        parentId: { type: 'string', description: '可选：父目标稳定内部 id。' },
        acceptance: { type: 'string', description: '可选：短验收口径。' },
        quote: { type: 'string', description: '用户明确指示原话（create/adjust/abandon/用户确认完成必填）。' },
        ref: { type: 'string', description: '原话出处（会话/消息）。' },
        basis: { type: 'string', description: '总控判定依据（source=总控 的 achieve 必填）。' },
        source: { type: 'string', enum: ['总控', '用户'], description: 'achieve 的完成记录来源。' },
        newTitle: { type: 'string', description: 'adjust 时可同时新建的替任目标标题。' },
        layer: { type: 'integer', description: `configureDepth 用的拆解层数上限 1–${GOAL_DEPTH_MAX}（默认 ${GOAL_DEPTH_DEFAULT}）；越界拒绝。` },
      }, ['requestId', 'action']),
      async execute(args, exec) { return runFlowEvent('goal_event', args, exec); },
    }));
  }

  // ---------- P43：/become-orchestrator、/dispatch-on、/dispatch-off 已删 ----------

  // 本插件不再注册任何命令。三件事都并到输入框的指挥开关上：
  // - 点开关 → 二次确认 → 接管（Host 半侧在 @local/dsh-input-switch 的 /api/p9-switch，op=takeover）：
  //   登记项目 → 写账本 总控.sessionId → 打开本会话的开关 → 回一行结果。
  // - 那里不再注入六步长文；窗口预设不参与准入（P46），接管只看谁能写账本 总控.sessionId。

  // ---------- P73：员工窗收工自动回执 ----------
  // 员工窗是独立会话，跑完宿主不会通知总控，所以「发单里没写回报」时总控收不到任何动静。
  // 这里补一条：员工窗 running → idle 就替它发〔自动回执·无需回复〕（同窗 10 分钟一次）。
  // 事件回调不等结果：handleAgentStatus 全程 try/catch、失败只落一行日志，员工收工与宿主都不受影响。
  // P82：同一次判定通过后再记一条收工（环形缓冲），浏览器半侧靠它弹右上角提醒。
  const workerIdleLog = createWorkerIdleLog();
  const recordWorkerIdle = (entry) => {
    workerIdleLog.push(entry);
  };
  const autoReceipt = createAutoReceipt({
    ctx, registryFile, writeLog, deliver, recordIdle: recordWorkerIdle, resolveReceipt,
    // P292：收工分支只调统一完成入口（不直接写账本）。
    promoteIdleStage: sessionId => completionGate.onIdle(sessionId),
  });
  if (typeof ctx.on === 'function') {
    // P292：off/shadow/enforce 都装配轻量运行结束跟踪（gate 负责统一判定与唯一待验收写入）；
    // off 仍不装配验收引擎（acceptanceReady.enabled=false 时不 observe、不写 store/journal、不起恢复）。
    ctx.on('agent/status', (payload) => {
      // P248：收件箱先记总控状态（总控 idle 且队列有货就自动投下一批），再照旧判员工收工自动回执。
      receiptInbox.onAgentStatus(payload);
      let gatePromise;
      try {
        gatePromise = Promise.resolve(completionGate.onAgentStatus(payload));
      } catch {
        gatePromise = Promise.resolve();
      }
      if (acceptanceReady.enabled) {
        try { acceptanceReady.observeAgentStatus(payload); } catch { /* 影子观察不影响宿主 */ }
      }
      const autoPromise = Promise.resolve().then(() => autoReceipt(payload));
      return Promise.allSettled([gatePromise, autoPromise]);
    });
    ctx.on('session/event', (session, event) => {
      let gatePromise;
      try {
        gatePromise = Promise.resolve(completionGate.onSessionEvent(session, event));
      } catch {
        gatePromise = Promise.resolve();
      }
      if (acceptanceReady.enabled) {
        try { acceptanceReady.observeSessionEvent(session, event); } catch { /* 影子观察不影响宿主 */ }
      }
      return gatePromise.catch(() => {});
    });
  }

  // ---------- P221/P292：验收引擎生命周期（仅 shadow/enforce 装配；off 不装配引擎） ----------
  // P292：off 仍有上面的轻量运行结束跟踪器监听，但不 observe 验收引擎、不起引擎定时器、不写外部 store/journal。
  if (acceptanceReady.enabled) {
    if (typeof ctx.effect === 'function') {
      try {
        ctx.effect(() => () => acceptanceReady.close(), 'dsh-dispatch: acceptance shadow engine');
      } catch { /* ignore */ }
    }
    // 监听已就位后再对账外部未终态记录；新 completed 走新 runId，不受旧记录阻塞。
    void acceptanceReady.recover().catch(() => {});
  }

  // ---------- P82：/api/p9-worker-idle（只读，给页面弹收工提醒） ----------
  // GET /api/p9-worker-idle?after=<seq> → { ok, seq: 最新序号, items: 序号大于 after 的条目 }。
  // 条目原样透传环形缓冲（P149 起多一个 project 字段，老页面不认也不影响）。
  // 只读：只读上面那个内存缓冲，不碰账本、不写日志、不动会话。
  // 非 GET/HEAD 一律 405（与 /api/p9-worker-sessions 同一写法：路由声明收下方法，处理函数自己拒）。
  /**
   * P89：收工提醒诊断日志的落点。DSH_HOME 运行期算（缺省 ~/.dsh-new）；
   * config.idleDiagLogFile 只在自测里指定临时文件，正式运行不传。
   */
  const idleDiagFileNow = () => {
    const value = nonEmpty(config?.idleDiagLogFile);
    return value === '' ? path.join(dshHome(), 'logs', IDLE_DIAG_LOG) : value;
  };

  const workerIdle = (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const url = new URL(request.url);
    const raw = url.searchParams.get('after');
    const after = raw === null || raw.trim() === '' ? 0 : Number(raw);
    if (!Number.isFinite(after) || after < 0) {
      return jsonResponse(400, { ok: false, error: 'after 必须是不小于 0 的数字。' });
    }
    const snapshot = workerIdleLog.read(after);
    // P89：被拉取时写一行诊断——seq / items 长度都在这里，配合客户端那行就能定位断点。
    appendIdleDiag(idleDiagFileNow(), {
      side: 'server',
      event: 'read',
      path: IDLE_ROUTE_PATH,
      method: request.method,
      after,
      seq: snapshot.seq,
      items: snapshot.items.length,
    });
    return jsonResponse(200, { ok: true, seq: snapshot.seq, items: snapshot.items });
  };

  /**
   * P89：挂载时机的根因修正。
   *
   * 旧写法是「apply 这一刻 ctx.get('webServer') 的快照」：本插件的 inject 只有 schedule / tools，
   * 不声明 connection / webServer，apply 可能早于这两个服务变成 ACTIVE——那时 get() 一定回 undefined
   * （cordis 的 get(name, strict=true) 只返回提供方 fiber 已 ACTIVE 的实现），整条路由就被跳过，
   * 而且只落一句没人看的 console.warn。浏览器半侧每 3 秒拉一次、永远 404、又只 console.warn，
   * 于是「员工收工没有弹窗」既没有界面反应也没有任何痕迹。
   *
   * 改成 cordis 的就绪契约：ctx.inject(['webServer','connection'], …) —— 两个服务 ACTIVE 之后才跑这段，
   * 一次注册，不重试、不加延时；拿不到 register 时留一行 diagnostic，不再静默。
   * 没有 webServer 的环境（例如只给了 connection.fetch 桩的单测）仍然一条额外路由都不注册：
   * 依赖不到就不会跑这段回调。
   */
  const registerIdleRoute = (ready) => {
    const log = (event, extra) => appendIdleDiag(idleDiagFileNow(), { side: 'server', event, ...extra });
    try {
      const connection = ready?.get?.('connection') ?? ready?.connection;
      const register = connection?.fetch?.register;
      if (typeof register !== 'function') {
        const reason = 'no-connection-fetch-register';
        console.warn(`[dsh-dispatch] 取不到 connection.fetch.register，跳过 /api/p9-worker-idle 路由（${reason}）`);
        log('route-skip', { reason, path: IDLE_ROUTE_PATH });
        return;
      }
      const disposeIdle = register({
        path: IDLE_ROUTE_PATH,
        // 七种方法都声明下来，方法本身由处理函数判：非 GET/HEAD 得到 405，而不是掉回共享通道的 404。
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        requestBody: 'buffered',
        fetch: workerIdle,
      });
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => disposeIdle, 'dsh-dispatch: /api/p9-worker-idle route');
      }
      log('route-registered', { path: IDLE_ROUTE_PATH });
    } catch (error) {
      // 路由挂不上只影响提醒，不影响派活：留一行诊断，绝不抛进宿主启动流程。
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[dsh-dispatch] 挂 /api/p9-worker-idle 路由失败：${reason}`);
      log('route-skip', { reason, path: IDLE_ROUTE_PATH });
    }
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection'], registerIdleRoute);
  } else {
    // 只给了裸 ctx 的老式单测（没有 cordis 的 inject）：沿用老门槛判一次，
    // 没有 webServer 就一条额外路由都不注册，也不写任何诊断（那不是真机的形状）。
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
    if (webServer !== undefined) registerIdleRoute(ctx);
  }
}
