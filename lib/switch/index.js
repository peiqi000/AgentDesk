/**
 * @local/dsh-input-switch — Host 半侧（指挥开关 + 接管）。
 *
 * 职责：
 * 1. 浏览器半侧走 POST /api/p9-switch，读写本会话所在项目的 账本\指挥开关.json，并按角色给出显示口径。
 * 2. 接管 op=takeover：确认后一次做完 登记项目 → 写账本 总控.sessionId → 打开本会话开关 → 回一行结果；未确认（payload.confirm 不是 true）一个字节都不动。
 * 3. 交出总控 op=release：只许当前总控调；确认后写 账本 总控.sessionId = null（原子写 + 读回复核，接手轮次原样不动），再把本会话在 指挥开关.json 的位写 false。
 * 4. 接管成功后置顶（P71）：写账本后调 workspaceRegistry.pinSession；已归档（WorkspaceArchivedSessionPinError）先 unarchiveSession 再 pinSession；
 *    置顶失败只写进回包的 workspace 字段，不影响接管结果。
 * 5. 启动即置顶（P73）：插件激活时按登记表默认项目账本 总控.sessionId 调一次 pinSession；没有 workspaceRegistry / 没有总控 / 读不出来 / pin 失败只跳过或记一行，不抛进宿主启动流程。
 * 6. 设置（P81）：全机一份 <DSH_HOME>\storages\超级智能体-设置.json，只认下列键：
 *    hideWorkerRows（员工窗侧栏隐藏，缺省 true）、fullAutopilot（完全接管，缺省 false）、
 *    notifyOnWorkerIdle（员工收工提醒，缺省 true，P82）、handoffAtContextPercent（自动交接阈值，0=关，缺省 0，P84/P86，认 30/40/50/60/70/80 六档，非法按 0）、
 *    旧兼容 allowParallelDispatch（P120）、maxRunningWindows（执行容量，新安装缺省 1、认 1–8；旧格式优先级由 lib/common/容量设置.js 统一解析，P301）、
 *    allowWorkerSkills（布尔缺省 false，P207：关时总控注入不出现技能字样、dispatch 带 skills 被拒；开时注入多一条授权要求，只有总控能按已安装技能名授权）、
 *    Git 四键（P177/G-1）：gitEnabled 缺省 false、gitManagedPaths 缺省 []（规范成 `/` 分隔的相对目录并强校验）、
 *    gitMode 只接受 "acceptance"（其它值拒绝写入）、gitAutoPush 第一版固定 false（写 true 明确拒绝，任何写回都落 false）。
 *    op=get 回包带 settings（兼容字段）与 capacity（唯一有效容量），前端以 capacity 为准。
 *    设置文件不存在按默认、不建文件；损坏按默认并写 settings-corrupt；读-改-写 + 原子替换，别的键原样保留；
 *    op=settings（P202）只允许本项目内非员工窗（总控窗或普通窗）保存，员工窗与未登记目录拒绝，拒绝路径一个字节都不写；
 *    越界的 maxRunningWindows 或不可用模型当场拒；接管确认框不再携带设置项，设置页保存与 takeover 是两条独立路径。
 *    Git 管理校验集中在同目录 git-settings.js：启用时至少一条受管路径且全部通过（存在目录、相对工程根、不越界、不经符号链接逃逸、
 *    不指向 账本/总控/员工资料/归档/.git；同一仓库；拒绝子模块/LFS 指针/裸仓库/损坏仓库），校验失败设置文件一个字节都不写；
 *    op=git-status 只读：总开关关闭时只回「未启用」、零 git 进程；启用后只跑只读子命令；G-2 的 lib/git 只消费这一份配置。
 *
 * 位置一律运行期推导，不写死任何一台机器的绝对路径：
 *   DSH_HOME（缺省 ~/.dsh-new）→ <DSH_HOME>\storages\指挥项目.json → 本会话 cwd 命中项目（先比根逐字相等，再按最长前缀）
 *   → 该条 账本 同级的 指挥开关.json；一个都命中不到 → not_registered，不回落任何本机固定路径。
 * 身份只看账本：总控 = 账本 总控.sessionId === 本会话；指挥开关.json 只留 UI 状态与「继承」记录。
 * 角色（客户端按它决定可点/只读；口径只有一份 countsAsEmployee）：
 * - 本会话 == 某个项目账本 总控.sessionId → orchestrator，可点「指挥」；
 * - 本会话出现在任何项目账本 环节.员工窗口 → employee（跨项目开的员工窗、开窗瞬间继承未写入的窗都立刻算员工）；
 * - 否则只有账本 总控.sessionId 非空且本会话在 指挥开关.json 的 继承 里才是 employee（只读汇报：开/关）；服务端同样拒写，账本与开关一个字节不动；
 *   总控为空时 继承 不算员工（P88），此时它们回到 normal，点开关即可再接管；
 * - 其余命中项目的会话 → normal，可点「指挥」；命中不到项目且两条 employee 名单都没有 → unregistered，点开关即建项目档并接管。
 * get 不依赖 cwd：拿不到会话头 cwd 时扫登记表里每个项目账本，按 总控.sessionId 命中就回 role/enabled/target；一个都不命中才回 p9/no-cwd；cwd 只在 takeover/release 必需。
 *
 * 协议：POST /api/p9-switch，body 是 Connection 的 client-request 信封
 *   { type:'client-request', rpcId, method:'p9-switch', payload:{ op:'get'|'set'|'takeover'|'release'|'settings'|'queue'|'git-status'|'git-scan'|'git-baseline-preview'|'git-baseline', sessionId, enabled?, confirm?, settings? } }
 *   回 server-response 信封，result 为 { ok:true, value } 或 { ok:false, error:{ code, message, details } }。
 *   op=queue（P138）例外：只读的排队现状，result 直接是 { ok, running, queued, limit, timeout, tickets }。
 *   op=git-status（P177）只读：回 { ok:true, value:{ state, enabled, text, worktreeText?, hint?, repo?, paths? } }；
 *   关闭时 state='disabled' 且零 git 进程；本项目非员工窗可读，员工窗与未登记目录拒绝。
 *   op=git-scan 只读：回 { ok:true, value:{ candidates, truncated, truncatedReasons, scannedDirs, limits, message } }；
 *   只做有界文件系统扫描与只读 rev-parse，不写设置、不跑 Git 写命令；身份与错误口径同 op=git-status。
 *
 * 用精确 Fetch 路由（ctx.connection.fetch）而不是 ctx.connection.rpc.handle：后者注册时要读 webServer，本宿主里那条路会让插件激活失败。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerSettingsSection } from './settings-section.js';
import { registerRequirementsSection } from './requirements-section.js';
import { registerAdapterSection } from './adapter-section.js';
import { baselinePreview, initializeBaseline } from '../git/engine.js';
import { readRecord } from '../git/record.js';
import {
  GIT_ENABLED_KEY,
  GIT_MANAGED_PATHS_KEY,
  GIT_MODE_KEY,
  GIT_AUTO_PUSH_KEY,
  GIT_MODE_ACCEPTANCE,
  GIT_SETTINGS_KEYS,
  managedPathsOf,
  qualifyGitSettings,
  gitStatusProbe,
  scanGitCandidates,
  defaultGitRunner,
} from './git-settings.js';
import {
  controlProject,
  countsAsEmployee as sharedCountsAsEmployee,
  dshHome,
  employeeWindowProjects as sharedEmployeeWindowProjects,
  exactProject,
  findOrchestratorProject,
  matchProjectByRoot,
  nonEmpty,
  normalizePath,
  orchestratorIdOfLedger,
  readJsonFile,
  readOrchestrator as sharedReadOrchestrator,
  readRegistry as sharedReadRegistry,
  registryFileOf,
  roleOf as sharedRoleOf,
} from '../common/project-context.js';
import { isEmployeePreset, resolveWindowIdentity } from '../common/window-identity.js';
import { invalidatePromptContext } from '../common/prompt-context.js';
import {
  CAPACITY_KEY,
  CAPACITY_VERSION_KEY,
  CAPACITY_VERSION,
  CAPACITY_MIN,
  CAPACITY_MAX,
  CAPACITY_CHOICES,
  NEW_INSTALL_CAPACITY,
  LEGACY_SWITCH_KEY,
  isCapacityValue,
  capacityWritePatch,
  resolveCapacity,
  parseCapacityOrNewInstall,
  publishServerSettingsChanged,
} from '../common/容量设置.js';

export {
  GIT_ENABLED_KEY,
  GIT_MANAGED_PATHS_KEY,
  GIT_MODE_KEY,
  GIT_AUTO_PUSH_KEY,
  GIT_MODE_ACCEPTANCE,
  GIT_SETTINGS_KEYS,
  GIT_PROTECTED_ROOTS,
  GIT_MIN_VERSION,
  managedPathsOf,
  gitSettingsOf,
  canonicalManagedPath,
  validateManagedPaths,
  qualifyGitSettings,
  gitStatusProbe,
  scanGitCandidates,
  GIT_SCAN_MAX_DEPTH,
  GIT_SCAN_MAX_CANDIDATES,
  GIT_SCAN_MAX_DIRS,
  GIT_SCAN_MARKERS,
  defaultGitRunner,
  checkGitAvailable,
} from './git-settings.js';

export const name = 'dsh-input-switch';

/** 依赖 Host 的 connection 服务（Fetch 路由注册点）。 */
export const inject = ['connection'];

/** 路由路径（共享 /api 通道下的精确路径）。 */
const ROUTE_PATH = '/api/p9-switch';

/**
 * P72：员工窗名单的只读路由。侧栏把「多智能体工作台」分组里的员工窗行藏起来，
 * 名单来源是账本 `环节[].员工窗口`，P155 起再用会话自己的 `agentPreset` 过一道：
 * P317 起口径与共享 `isEmployeePreset` 一致：`worker*` 与 `explorer` 都算员工窗进名单，
 * 总控窗（standard）与商讨窗（discuss / cordis）不再被误藏。
 * 只读：只读登记表与账本，不写任何文件、不动开关、不动会话。
 */
const WORKER_ROUTE_PATH = '/api/p9-worker-sessions';

/**
 * P74：浏览器半侧的隐藏体检自报（POST /api/p9-hide-report）。
 * 正文一行 JSON（at / url / builtAt / enabled / configSeen / fetchStatus / count / applied /
 * matched / matchedSample / styleInjected / rowKeysSample / sources / err），append 到
 * %DSH_HOME%\logs\侧栏隐藏.jsonl（DSH_HOME 缺省 ~/.dsh-new，目录不存在就建）。
 * P155 起 sources 带着名单来源计数（账本 / 读不到身份 / 非员工），诊断行里能看出这一轮放行了几条。
 * 只写这一个日志文件：不碰账本、不写会话、不改开关。总控不驱动界面（D21），所以让页面自己把结果送出来。
 */
const HIDE_REPORT_ROUTE_PATH = '/api/p9-hide-report';
const HIDE_REPORT_LOG = '侧栏隐藏.jsonl';

/**
 * P89：上下文占用拿不到时的诊断日志（一行一条，append 到 %DSH_HOME%\logs\上下文占用.jsonl）。
 * 以前拿不到就静默回 null：界面不出提示、日志也没有一行，看不出是「哪个服务没就位」还是「值本身缺」。
 * 现在每一次拿不到都写一行 context-percent-skip，带 reason 与这一环的实测形状。
 */
const CONTEXT_PERCENT_LOG = '上下文占用.jsonl';

/**
 * P89：收工提醒的浏览器半侧诊断自报（POST /api/p9-idle-diag）。
 * 上报口挂在指挥开关这一侧：它的 /api/p9-worker-sessions 与 /api/p9-hide-report 在真机上是活的
 * （侧栏隐藏.jsonl 一直有新行），而 /api/p9-worker-idle 自己就是被诊断的对象，不能拿它当上报口。
 * 正文一行 JSON append 到 %DSH_HOME%\logs\收工提醒.jsonl——服务端读 /api/p9-worker-idle 的那一行写同一个文件。
 */
const IDLE_DIAG_ROUTE_PATH = '/api/p9-idle-diag';
const IDLE_DIAG_LOG = '收工提醒.jsonl';

/**
 * P138：进程内排队队列挂在 globalThis 上的键（与 lib\dispatch 的 WINDOW_QUEUE_GLOBAL_KEY 同一个字面量，
 * 用 Symbol.for 进全局符号注册表：两个插件各自 Symbol.for 一次，拿到的是同一个符号、同一个队列对象）。
 * 那边没加载过就没有这个符号，op=queue 回 0 / 0 并把 limit、timeout 给全。
 */
const QUEUE_GLOBAL_KEY = Symbol.for('dsh.superagent.window-queue');

/** P138：队列默认超时（秒），与 lib\dispatch 的 DEFAULT_QUEUE_TIMEOUT_SECONDS 同一口径。 */
const QUEUE_TIMEOUT_SECONDS = 600;

/** 会话 id 形状（宿主用 session-<uuid>）。 */
const SESSION_ID = /^session-[A-Za-z0-9-]{8,}$/u;

/** 简报里当前状态行的字段顺序与行前缀。 */
const STATUS_FIELDS = Object.freeze([
  ['在跑', '- 在跑：'],
  ['待验收', '- 待验收：'],
  ['未清待处理', '- 未清待处理：'],
  ['进行中目标', '- 进行中目标：'],
]);

/** 跑 记账.py 的超时（毫秒）。 */
const INIT_TIMEOUT_MS = 60000;

/** 跑派生生成器的超时（毫秒）。 */
const DERIVED_TIMEOUT_MS = 120000;

/** 《总控接手卡》固定标识与来源（与商讨现状卡区分，且不是用户消息）。 */
export const HANDOFF_CARD_MARKER = '〔总控接手卡｜自动生成〕';
export const HANDOFF_CARD_SOURCE_KIND = 'orchestrator-card';
export const HANDOFF_CARD_LIMIT = 2000;
const HANDOFF_CARD_LOG = '总控接手卡.jsonl';

/** 随包契约基线（插件包内固定路径）。 */
export const CONTRACT_BASELINE_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)), '契约', '账本-v1.md',
);

/** 随包 readiness 脚本相对插件包根的位置。 */
export const BUNDLED_LEDGER_SCRIPT_REL = path.join('安装', '账本', '记账.py');

/** 插件包根：从本文件位置（lib/switch/index.js）上推两级，不写死机器路径。 */
export const PLUGIN_PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '..', '..',
);

/** 工程就绪的条目顺序、显示名与路径来源。 */
const READINESS_ITEM_DEFS = Object.freeze([
  Object.freeze({ key: '账本.json', display: '账本.json', kind: 'ledger' }),
  Object.freeze({ key: '要求.json', display: '要求.json', kind: 'ledgerDir' }),
  Object.freeze({ key: '目标树.json', display: '目标树.json', kind: 'ledgerDir' }),
  Object.freeze({ key: '挂账.json', display: '挂账.json', kind: 'ledgerDir' }),
  Object.freeze({ key: '决策.json', display: '决策.json', kind: 'ledgerDir' }),
  Object.freeze({ key: '指挥开关.json', display: '指挥开关.json', kind: 'ledgerDir' }),
  Object.freeze({ key: '契约', display: '总控\\契约\\账本-v1.md', kind: 'contract' }),
]);

/** 失败结果：Connection 要求 code / message / details 三者齐备。 */
function fail(code, message) {
  return { ok: false, error: { code, message, details: {} } };
}

/** 统一 JSON 响应。 */
function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** 读 JSON：{exists:false} / {exists:true,value} / {exists:true,error}。 */
export function readJson(file) {
  return readJsonFile(file);
}

/** 原子写 JSON：先写 .tmp，再 rename 覆盖。 */
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 普通对象？（数组与 null 都不算）。 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * P81：设置文件里认的键与内建默认。缺字段、坏文件、文件不存在都回落到这里。
 * 只认这五个键；文件里别的键在写入时原样保留，不删不改。
 * P82 加第三项 notifyOnWorkerIdle（员工收工右上角提醒，缺省开）。
 * P84 加第四项 handoffAtContextPercent（上下文到阈值自动交接，0 = 关）。
 * P301 起 allowParallelDispatch 只作旧格式兼容/新格式镜像，不再是独立设置页控件；有效容量由共享解析器给出。
 */
const SETTINGS_FILE_NAME = '超级智能体-设置.json';
const SETTINGS_LOG_NAME = '超级智能体-设置.jsonl';
/** P84：自动交接阈值的键名与允许值（0 = 关闭；P86 起六档 30/40/50/60/70/80）。 */
export const HANDOFF_PERCENT_KEY = 'handoffAtContextPercent';
export const HANDOFF_PERCENT_CHOICES = Object.freeze([0, 30, 40, 50, 60, 70, 80]);

/**
 * P301：执行容量的键/范围/缺省与读取解析都来自 lib/common/容量设置.js；
 * 这里只保留旧导出名做兼容，不再维护第二套默认值或解析器。
 */
export const RUNNING_WINDOWS_KEY = CAPACITY_KEY;
export const RUNNING_WINDOWS_CHOICES = CAPACITY_CHOICES;
export const RUNNING_WINDOWS_DEFAULT = NEW_INSTALL_CAPACITY;

/** P207：允许总控按需给员工授权技能（布尔，缺省 false）。只在总控发单时生效，技能内容不预装。 */
export const ALLOW_WORKER_SKILLS_KEY = 'allowWorkerSkills';

/** 兼容旧导出名：可展示的 1–8 整数，不合法给新安装缺省 1（不是有效容量解析器）。 */
export function maxRunningWindowsOf(value) {
  return parseCapacityOrNewInstall(value);
}

export const SETTINGS_DEFAULTS = Object.freeze({
  hideWorkerRows: true,
  fullAutopilot: false,
  notifyOnWorkerIdle: true,
  handoffAtContextPercent: 0,
  allowParallelDispatch: false,
  allowWorkerSkills: false,
  maxRunningWindows: NEW_INSTALL_CAPACITY,
  // P177：Git 管理四键（缺省关、无受管路径、只接受验收点提交、永不自动推送）。
  gitEnabled: false,
  gitManagedPaths: Object.freeze([]),
  gitMode: GIT_MODE_ACCEPTANCE,
  gitAutoPush: false,
});
const SETTINGS_KEYS = Object.freeze([
  'hideWorkerRows', 'fullAutopilot', 'notifyOnWorkerIdle', HANDOFF_PERCENT_KEY, 'allowParallelDispatch', ALLOW_WORKER_SKILLS_KEY, RUNNING_WINDOWS_KEY,
  GIT_ENABLED_KEY, GIT_MANAGED_PATHS_KEY, GIT_MODE_KEY, GIT_AUTO_PUSH_KEY,
]);

/** P177：每次给出一份全新的默认设置（数组不能共用同一个引用）。 */
function defaultSettings() {
  return { ...SETTINGS_DEFAULTS, gitManagedPaths: [] };
}

/**
 * P125：员工默认模型的三个键，与上面五项同住一份设置文件，但值是字符串不是布尔。
 * 空串 = 跟宿主默认（派活时不写模型，交给宿主）；派活那边（lib\dispatch）已经在读这三个键。
 * 只在这里归整：读设置、写设置、op=get 回包的 defaults 三处共用，口径只此一份。
 */
export const MODEL_DEFAULT_KEYS = Object.freeze(['defaultProvider', 'defaultModel', 'defaultReasoningEffort']);

/** P125：模型自带的思考档读不到时，面板给的四个保底档（与宿主常见档位同形）。 */
export const MODEL_EFFORT_FALLBACK = Object.freeze(['off', 'low', 'medium', 'high']);

/**
 * P84：阈值归整。数字或纯数字字符串里只有 0/30/40/50/60/70/80 合法；其余（35、55、90、"abc"、null、缺字段）一律落 0。
 * 读设置、写设置、写接管摘要三处都走这一个函数，口径只此一份。
 * @param value 设置文件里读到的或请求里传进来的值
 * @returns 0 | 30 | 40 | 50 | 60 | 70 | 80
 */
export function handoffPercentOf(value) {
  const number = typeof value === 'number'
    ? value
    : (typeof value === 'string' && /^-?\d+$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN);
  return HANDOFF_PERCENT_CHOICES.includes(number) ? number : 0;
}

/**
 * P87/P89：当前上下文占用的整数百分比。分子分母任一缺失 / 非正数 → null（读不到就不猜）。
 * 与 lib\handoff 的两个取值同一口径：分子 `tokenMeter.contextPressure(session).pressureTokens`
 * （真形是「提示词侧占用 = input + cacheRead + cacheWrite」），分母优先取同一个回包里的
 * `contextWindow`，没有才退回 `session.requestContext()?.contextWindow`。
 * P89 取整改为向下取整：提示的判据是「选的档低于当前占用」，向下取整只会少说一次「立刻交接」，
 * 不会把 37.4% 说成 38% 去误报；375000 / 1000000 → 37。
 * 纯函数，自查脚本直接调。
 * @param pressureTokens 提示词侧占用（input+cacheRead+cacheWrite）
 * @param contextWindow 模型上下文上限
 * @returns 整数百分比 | null
 */
export function contextPercentFrom(pressureTokens, contextWindow) {
  const used = Number(pressureTokens);
  const window = Number(contextWindow);
  if (!Number.isFinite(used) || used <= 0) return null;
  if (!Number.isFinite(window) || window <= 0) return null;
  return Math.floor((used / window) * 100);
}

/**
 * P105：取值来源标签。op=get 回包带 contextPercentSource，诊断日志也写同一个词：
 * tokenMeter = 宿主的 tokenMeter 服务；session-log = 用会话事件重放出来的兜底值。
 */
export const CONTEXT_SOURCE_METER = 'tokenMeter';
export const CONTEXT_SOURCE_LOG = 'session-log';

/**
 * P105：op=get 的 contextPercentReason 会出现的全部原因码（contextPercent 为 null 时才有值）。
 * 界面按这张表逐个翻成「读不到：<原因>」；自测拿它核对 client.js 的文案表有没有漏项。
 */
export const CONTEXT_REASON_CODES = Object.freeze([
  'sessions-threw',
  'no-sessions-service',
  'session-get-threw',
  'no-session',
  'no-token-meter',
  'inject-callback-empty',
  'context-pressure-threw',
  'no-pressure-tokens',
  'no-context-window',
  'bad-value',
  'no-events',
  'no-usage',
]);

/**
 * P105：宿主的 usage 口径（`dsh-token-meter/src/usage-projection.ts:78-79`）——
 * 提示词侧占用 = input + cacheRead + cacheWrite（不含 output）。
 * 认不出数字就回 NaN，由调用方判 null。
 * @param usage provider 报的 TokenUsage
 * @returns 提示词侧 token 数 | NaN
 */
export function pressureFromUsage(usage) {
  if (usage === null || typeof usage !== 'object') return Number.NaN;
  const input = Number(usage.inputTokens);
  const cacheRead = Number(usage.cacheReadTokens ?? 0);
  const cacheWrite = Number(usage.cacheWriteTokens ?? 0);
  if (!Number.isFinite(input) || !Number.isFinite(cacheRead) || !Number.isFinite(cacheWrite)) return Number.NaN;
  return input + cacheRead + cacheWrite;
}

/**
 * P105：一条会话事件里带的 provider usage。
 * 与宿主 `usageOf()`（`dsh-token-meter/src/usage-projection.ts:82-86`）同一口径：
 * `assistant/message` 看 `data.usage`；`assistant/message` 与 `assistant/attempt` 再看
 * `data.stream` 里最后一条 `{type:'chunk', chunk:{type:'usage'}}`。其余事件一律没有 usage。
 * @param event 会话事件
 * @returns TokenUsage | null
 */
export function usageOfSessionEvent(event) {
  const data = event?.data;
  if (data === null || typeof data !== 'object') return null;
  if (event.type === 'assistant/message' && data.usage !== null && typeof data.usage === 'object') return data.usage;
  if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return null;
  const stream = Array.isArray(data.stream) ? data.stream : null;
  if (stream === null) return null;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    const chunk = record !== null && typeof record === 'object' && record.type === 'chunk' ? record.chunk : null;
    if (chunk !== null && typeof chunk === 'object' && chunk.type === 'usage'
      && chunk.usage !== null && typeof chunk.usage === 'object') {
      return chunk.usage;
    }
  }
  return null;
}

/**
 * P105：会话事件表的只读入口。优先用公开的 `snapshotEvents()`（宿主 @deprecated 但可读），
 * 老会话对象没有这个方法时退回运行期的 `log` 数组；都拿不到回 null（不抛）。
 * @param session 宿主 Session 对象
 * @returns 事件数组 | null
 */
export function sessionEventsOf(session) {
  if (session === null || typeof session !== 'object') return null;
  try {
    if (typeof session.snapshotEvents === 'function') {
      const events = session.snapshotEvents();
      if (Array.isArray(events)) return events;
    }
  } catch {
    // 读事件表失败就走下一路
  }
  try {
    if (Array.isArray(session.log)) return session.log;
  } catch {
    // 拿不到就当没有
  }
  return null;
}

/**
 * P105：兜底取数——不靠 tokenMeter，直接从会话事件重放宿主的两个投影口径：
 * 分子 = 最后一条带 usage 的 assistant 事件（input+cacheRead+cacheWrite）；
 * 分母 = 最后一条 `request/context` 的 `contextWindow`，没有才退回 `session.requestContext()?.contextWindow`。
 * 倒着扫、两样各取第一个命中即停，与宿主投影的「最后一条胜出」一致。
 * @param session 宿主 Session 对象
 * @returns { percent, reason, pressureTokens, contextWindow, windowFrom }
 *          percent 为 null 时 reason 是机器可读的原因码（面板按码翻成人话）。
 */
export function contextPercentFromSession(session) {
  const events = sessionEventsOf(session);
  if (events === null) {
    return { percent: null, reason: 'no-events', pressureTokens: null, contextWindow: null, windowFrom: null };
  }
  let pressureTokens = null;
  let contextWindow = null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (contextWindow === null && event?.type === 'request/context') {
      const window = Number(event?.data?.contextWindow);
      if (Number.isFinite(window) && window > 0) contextWindow = window;
    }
    if (pressureTokens === null && (event?.type === 'assistant/message' || event?.type === 'assistant/attempt')) {
      const usage = usageOfSessionEvent(event);
      if (usage !== null) {
        const pressure = pressureFromUsage(usage);
        if (Number.isFinite(pressure) && pressure > 0) pressureTokens = pressure;
      }
    }
    if (pressureTokens !== null && contextWindow !== null) break;
  }
  let windowFrom = 'events';
  if (contextWindow === null) {
    let request = null;
    try {
      request = typeof session.requestContext === 'function' ? session.requestContext() : null;
    } catch {
      request = null;
    }
    const window = Number(request?.contextWindow);
    contextWindow = Number.isFinite(window) && window > 0 ? window : null;
    windowFrom = 'requestContext';
  }
  if (pressureTokens === null) {
    return { percent: null, reason: 'no-usage', pressureTokens: null, contextWindow, windowFrom };
  }
  if (contextWindow === null) {
    return { percent: null, reason: 'no-context-window', pressureTokens, contextWindow: null, windowFrom };
  }
  const percent = contextPercentFrom(pressureTokens, contextWindow);
  if (percent === null) {
    return { percent: null, reason: 'bad-value', pressureTokens, contextWindow, windowFrom };
  }
  return { percent, reason: null, pressureTokens, contextWindow, windowFrom };
}

/**
 * 设置文件位置：<DSH_HOME>\storages\超级智能体-设置.json（DSH_HOME 缺省 ~/.dsh-new）。
 * config.settingsFile 只在自测里用，正式运行不传。
 */
function settingsFileNow(config) {
  const configured = nonEmpty(config?.settingsFile);
  return configured === '' ? path.join(dshHome(), 'storages', SETTINGS_FILE_NAME) : configured;
}

/** 设置日志位置：<DSH_HOME>\logs\超级智能体-设置.jsonl；坏文件时往里 append 一行 settings-corrupt。 */
function settingsLogNow(config) {
  const configured = nonEmpty(config?.settingsLogFile);
  return configured === '' ? path.join(dshHome(), 'logs', SETTINGS_LOG_NAME) : configured;
}

/**
 * 只取已知键，其余一律内建默认。
 * P177：gitManagedPaths 只留非空字符串并统一 `/`；gitMode 读侧恒为 "acceptance"；gitAutoPush 读侧恒为 false
 * （文件里就算被手写成 true 也不生效，下一次写回会落成 false）。
 */
function normalizeSettings(value, capacity = resolveCapacity(isPlainObject(value) ? value : null)) {
  const source = isPlainObject(value) ? value : {};
  const settings = defaultSettings();
  for (const key of SETTINGS_KEYS) {
    if (key === HANDOFF_PERCENT_KEY) {
      settings[key] = handoffPercentOf(source[key]);
    } else if (key === RUNNING_WINDOWS_KEY) {
      settings[key] = capacity.effective;
    } else if (key === LEGACY_SWITCH_KEY) {
      settings[key] = capacity.effective > 1;
    } else if (key === GIT_MANAGED_PATHS_KEY) {
      settings[key] = managedPathsOf(source[key]);
    } else if (key === GIT_MODE_KEY) {
      settings[key] = GIT_MODE_ACCEPTANCE;
    } else if (key === GIT_AUTO_PUSH_KEY) {
      settings[key] = false;
    } else if (typeof source[key] === 'boolean') {
      settings[key] = source[key];
    }
  }
  return settings;
}

/**
 * P125：三个模型键的归整 —— 不是字符串（缺键、布尔、数字、数组中转来的）一律空串；字符串去掉首尾空格。
 * 空串就是「跟宿主默认」，所以不需要额外的开关位。
 * @param value 设置文件内容，或 op=settings 传进来的 settings 对象
 * @returns {{ provider: string, model: string, reasoningEffort: string }}
 */
export function modelDefaultsOf(value) {
  const source = isPlainObject(value) ? value : {};
  const pick = key => (typeof source[key] === 'string' ? source[key].trim() : '');
  return {
    provider: pick('defaultProvider'),
    model: pick('defaultModel'),
    reasoningEffort: pick('defaultReasoningEffort'),
  };
}

/** 坏文件只记一行日志；日志写不进去也不抛，读设置永远有结果。 */
function logSettingsCorrupt(file, logFile, reason) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, `${JSON.stringify({
      at: new Date().toISOString(),
      event: 'settings-corrupt',
      file,
      err: reason instanceof Error ? reason.message : String(reason),
    })}\n`, 'utf8');
  } catch {
    // 日志不是主路：写不进去就跳过
  }
}

/**
 * P89：诊断日志的统一写法——一行一条 JSON，append；目录不存在就建。
 * 日志不是主路：任何写失败都吞掉，绝不影响界面与宿主。
 * @param file 日志文件绝对路径
 * @param record 这一行的内容（会补 at）
 */
function appendDiag(file, record) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 读设置：永远返回五项齐全的对象，不抛。
 * - 文件不存在 → 内建默认，不建文件；
 * - 文件坏了（不是合法 JSON，或顶层不是对象）→ 内建默认 + 一行 settings-corrupt 日志；
 * - 缺字段 → 该字段用内建默认（阈值缺字段 / 非法值都落 0）。
 * @param file 设置文件；null 表示没有位置（按默认）
 * @param logFile 坏文件日志
 * @returns { settings, modelDefaults, exists, corrupt }
 */
export function readSettings(file, logFile) {
  const missingCapacity = resolveCapacity(null, { corrupt: false });
  const fallback = {
    settings: defaultSettings(),
    modelDefaults: modelDefaultsOf(null),
    exists: false,
    corrupt: false,
    capacity: missingCapacity,
  };
  if (typeof file !== 'string' || file === '') return fallback;
  const read = readJson(file);
  if (!read.exists) return fallback;
  if (read.error !== undefined || !isPlainObject(read.value)) {
    logSettingsCorrupt(file, typeof logFile === 'string' && logFile !== '' ? logFile : `${file}.log`, read.error ?? '顶层不是对象');
    const capacity = resolveCapacity(null, { corrupt: true });
    return {
      settings: normalizeSettings(null, capacity),
      modelDefaults: modelDefaultsOf(null),
      exists: true,
      corrupt: true,
      capacity,
    };
  }
  const capacity = resolveCapacity(read.value, { corrupt: false });
  return {
    settings: normalizeSettings(read.value, capacity),
    modelDefaults: modelDefaultsOf(read.value),
    exists: true,
    corrupt: false,
    capacity,
  };
}

/** P177：带机器可读 code 的设置校验错误（调用方据此转成 p9/bad-request、p9/git-invalid 等）。 */
function gitSettingError(message, code = 'p9/bad-request') {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * 写设置：读-改-写 + 原子替换（与写账本同一套）。只改传进来的键，文件里别的键原样保留；
 * 缺的键补内建默认；写完读回复核，不对就抛带人话的错误，由调用方转成 p9/settings-write-failed。
 * handoffAtContextPercent：传了就算「传进来」，值走 handoffPercentOf 归整（55 / "abc" 都写成 0）；
 * 其余老键（含 P120 的 allowParallelDispatch）只认布尔。
 * P125：三个模型键（defaultProvider / defaultModel / defaultReasoningEffort）传了就算「传进来」，
 * 一律写成去掉首尾空格的字符串；空串就是「跟宿主默认」，所以「清空」与「写入」是同一条路。
 * P177 Git 四键：
 * - gitEnabled 只认布尔；gitMode 只认 "acceptance"（"worktree" 等一律拒绝）；gitAutoPush 只认 false
 *   （给 true 明确拒绝，任何一次写回都落 false）；gitManagedPaths 要是字符串数组。
 * - 启用时至少一条受管路径并做全量校验（存在目录、相对工程根、不经符号链接逃逸、非受保护目录、同一仓库、
 *   无子模块 / LFS 指针 / 裸仓库 / 损坏仓库）；关闭时路径可空，只做字面校验。校验失败抛错，原文件不动。
 * - 校验通过后把规范成 `/` 分隔的相对路径写回；未知键与其它已知设置原样保留。
 * @param file 设置文件
 * @param patch 只含要改的键
 * @param options.projectRoot 工程根（启用 Git 管理或传了 gitManagedPaths 时用于校验）；options.runGit 自测注入
 * @returns 写后规整过的设置（含四个 Git 键）
 */
export function writeSettings(file, patch, options = {}) {
  const read = readJson(file);
  const corrupt = read.exists && (read.error !== undefined || !isPlainObject(read.value));
  if (corrupt && options?.confirmCorrupt !== true) {
    throw gitSettingError('设置文件损坏，保存将重建为默认设置；请确认后再保存。', 'p9/settings-corrupt');
  }
  if (options?.capacityTouched !== undefined && typeof options.capacityTouched !== 'boolean') {
    throw gitSettingError('capacityTouched 必须是布尔值；设置文件没改。', 'p9/bad-request');
  }
  let originalBytes = null;
  try {
    if (read.exists) originalBytes = fs.readFileSync(file);
  } catch {
    originalBytes = null;
  }
  const base = read.exists && read.error === undefined && isPlainObject(read.value) ? { ...read.value } : {};
  const given = isPlainObject(patch) ? patch : {};
  if (Object.prototype.hasOwnProperty.call(given, CAPACITY_VERSION_KEY)) {
    throw gitSettingError('capacityVersion 由服务端生成，不接受客户端指定；设置文件没改。', 'p9/bad-request');
  }
  const capacityTouched = options?.capacityTouched;
  const explicitCapacity = capacityTouched === true
    || (capacityTouched === undefined && Object.prototype.hasOwnProperty.call(given, RUNNING_WINDOWS_KEY));
  if (explicitCapacity && !Object.prototype.hasOwnProperty.call(given, RUNNING_WINDOWS_KEY)) {
    throw gitSettingError('显式容量写入必须带 maxRunningWindows；设置文件没改。', 'p9/bad-request');
  }
  for (const key of SETTINGS_KEYS) {
    if (key === RUNNING_WINDOWS_KEY || key === LEGACY_SWITCH_KEY) continue;
    if (key === HANDOFF_PERCENT_KEY) {
      if (!HANDOFF_PERCENT_CHOICES.includes(base[key])) delete base[key];
    } else if (key === GIT_MANAGED_PATHS_KEY) {
      if (Array.isArray(base[key])) base[key] = managedPathsOf(base[key]);
      else delete base[key];
    } else if (key === GIT_MODE_KEY) {
      if (base[key] !== GIT_MODE_ACCEPTANCE) delete base[key];
    } else if (key === GIT_AUTO_PUSH_KEY) {
      // 文件里就算被手写成 true 也不认：下面一律落成 false。
      delete base[key];
    } else if (typeof base[key] !== 'boolean') {
      delete base[key];
    }
  }
  for (const key of MODEL_DEFAULT_KEYS) {
    if (typeof base[key] !== 'string') delete base[key];
  }
  const nonCapacityDefaults = defaultSettings();
  delete nonCapacityDefaults[RUNNING_WINDOWS_KEY];
  delete nonCapacityDefaults[LEGACY_SWITCH_KEY];
  const next = { ...nonCapacityDefaults, ...base };
  for (const key of SETTINGS_KEYS) {
    if (GIT_SETTINGS_KEYS.includes(key)) continue;
    if (key === RUNNING_WINDOWS_KEY) continue;
    if (key === LEGACY_SWITCH_KEY) {
      // capacityTouched 明确给出时，容量键只由显式容量写入或原文件保留决定，整包草稿里的旧值不落盘。
      if (capacityTouched !== undefined || given[key] === undefined) continue;
      if (typeof given[key] !== 'boolean') {
        throw gitSettingError(`allowParallelDispatch 必须是布尔值，收到 ${JSON.stringify(given[key])}；设置文件没改。`, 'p9/bad-request');
      }
      next[key] = given[key];
    } else if (key === HANDOFF_PERCENT_KEY) {
      if (given[key] !== undefined) next[key] = handoffPercentOf(given[key]);
    } else if (key === ALLOW_WORKER_SKILLS_KEY && given[key] !== undefined) {
      // P207：新开关只认布尔；字符串 "true"、1、null 都当场拒绝，不静默归整成 false。
      if (typeof given[key] !== 'boolean') {
        throw gitSettingError(`allowWorkerSkills 必须是布尔值，收到 ${JSON.stringify(given[key])}；设置文件没改。`, 'p9/bad-request');
      }
      next[key] = given[key];
    } else if (typeof given[key] === 'boolean') {
      next[key] = given[key];
    }
  }
  if (explicitCapacity) {
    const capacityValue = given[RUNNING_WINDOWS_KEY];
    if (!isCapacityValue(capacityValue)) {
      throw gitSettingError(
        `maxRunningWindows 要在 ${CAPACITY_MIN}–${CAPACITY_MAX} 之间的整数，收到 ${JSON.stringify(capacityValue)}；设置文件没改。`,
        'p9/bad-request',
      );
    }
    Object.assign(next, capacityWritePatch(capacityValue));
  }
  const givenDefaults = modelDefaultsOf(given);
  const defaultKeyOf = { provider: 'defaultProvider', model: 'defaultModel', reasoningEffort: 'defaultReasoningEffort' };
  for (const [name, key] of Object.entries(defaultKeyOf)) {
    if (given[key] !== undefined) next[key] = givenDefaults[name];
  }
  // ---- P177：Git 四键强约束 + 受管路径/仓库资格校验（任何失败都不落盘） ----
  const gitGiven = {};
  for (const key of GIT_SETTINGS_KEYS) {
    if (given[key] !== undefined) gitGiven[key] = given[key];
  }
  const hasGitKey = Object.prototype.hasOwnProperty.call(gitGiven, GIT_ENABLED_KEY);
  if (hasGitKey && typeof gitGiven[GIT_ENABLED_KEY] !== 'boolean') {
    throw gitSettingError(`gitEnabled 必须是布尔值，收到 ${JSON.stringify(gitGiven[GIT_ENABLED_KEY])}；设置文件没改。`);
  }
  if (Object.prototype.hasOwnProperty.call(gitGiven, GIT_MODE_KEY) && gitGiven[GIT_MODE_KEY] !== GIT_MODE_ACCEPTANCE) {
    const hint = gitGiven[GIT_MODE_KEY] === 'worktree' ? '（"worktree" 是后续预留模式，第一版不支持）' : '';
    throw gitSettingError(`gitMode 第一版只接受 "acceptance"，收到 ${JSON.stringify(gitGiven[GIT_MODE_KEY])}${hint}；设置文件没改。`);
  }
  if (Object.prototype.hasOwnProperty.call(gitGiven, GIT_AUTO_PUSH_KEY) && gitGiven[GIT_AUTO_PUSH_KEY] !== false) {
    throw gitSettingError(`gitAutoPush 第一版固定关闭，不能写成 ${JSON.stringify(gitGiven[GIT_AUTO_PUSH_KEY])}；设置文件没改。`);
  }
  const hasGitPaths = Object.prototype.hasOwnProperty.call(gitGiven, GIT_MANAGED_PATHS_KEY);
  if (hasGitPaths && (!Array.isArray(gitGiven[GIT_MANAGED_PATHS_KEY]) || gitGiven[GIT_MANAGED_PATHS_KEY].some(item => typeof item !== 'string'))) {
    throw gitSettingError('gitManagedPaths 必须是字符串数组（每项一条相对工程根的目录）；设置文件没改。');
  }
  const candidateEnabled = hasGitKey ? gitGiven[GIT_ENABLED_KEY] === true : next[GIT_ENABLED_KEY] === true;
  const candidateRawPaths = hasGitPaths
    ? gitGiven[GIT_MANAGED_PATHS_KEY]
    : (Array.isArray(next[GIT_MANAGED_PATHS_KEY]) ? next[GIT_MANAGED_PATHS_KEY] : []);
  if (candidateEnabled === true || hasGitPaths) {
    const qualified = qualifyGitSettings({
      rawPaths: candidateRawPaths,
      projectRoot: options?.projectRoot,
      enabled: candidateEnabled === true,
      runGit: options?.runGit,
      gitBin: options?.gitBin,
    });
    if (!qualified.ok) {
      const message = qualified.problems.map(problem => String(problem.message).trim()).join('；');
      const unavailable = qualified.problems.some(problem => problem.code === 'git-unavailable');
      const error = gitSettingError(`${message}${/[。；]$/u.test(message) ? '' : '。'}设置文件没改。`, unavailable ? 'p9/git-unavailable' : 'p9/git-invalid');
      error.gitProblems = qualified.problems;
      throw error;
    }
    next[GIT_MANAGED_PATHS_KEY] = qualified.paths;
  } else {
    next[GIT_MANAGED_PATHS_KEY] = managedPathsOf(next[GIT_MANAGED_PATHS_KEY]);
  }
  next[GIT_ENABLED_KEY] = candidateEnabled;
  next[GIT_MODE_KEY] = GIT_MODE_ACCEPTANCE;
  next[GIT_AUTO_PUSH_KEY] = false;
  const restoreOriginal = () => {
    try {
      if (originalBytes !== null) {
        const tmp = `${file}.rollback.tmp`;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(tmp, originalBytes);
        fs.renameSync(tmp, file);
      } else if (fs.existsSync(file)) {
        fs.unlinkSync(file);
      }
    } catch {
      // 回滚是最后一道兜底；失败时仍把读回不符的错误抛给调用方
    }
  };
  const failReadback = (message) => {
    restoreOriginal();
    throw new Error(message);
  };
  try {
    writeJsonAtomic(file, next);
  } catch (error) {
    throw new Error(`写设置文件失败（${file}）：${error instanceof Error ? error.message : String(error)}`);
  }
  const check = readJson(file);
  if (!check.exists || check.error !== undefined || !isPlainObject(check.value)) {
    const why = check.exists ? `读不回来：${String(check.error?.message ?? check.error)}` : '文件不存在';
    failReadback(`设置文件写完复核不过（${file}）：${why}`);
  }
  const capacity = resolveCapacity(check.value, { corrupt: false });
  const back = normalizeSettings(check.value, capacity);
  for (const key of SETTINGS_KEYS) {
    if (key === RUNNING_WINDOWS_KEY || key === LEGACY_SWITCH_KEY) continue;
    const same = Array.isArray(next[key]) ? JSON.stringify(back[key]) === JSON.stringify(next[key]) : back[key] === next[key];
    if (!same) {
      failReadback(`设置文件写完复核不过（${file}）：${key} 期望 ${String(next[key])}，实际读到 ${String(back[key])}`);
    }
  }
  if (explicitCapacity) {
    const expected = capacityWritePatch(given[RUNNING_WINDOWS_KEY]);
    const capacityOk = capacity.version === CAPACITY_VERSION && capacity.source === 'new'
      && capacity.effective === expected[RUNNING_WINDOWS_KEY]
      && check.value[CAPACITY_VERSION_KEY] === expected[CAPACITY_VERSION_KEY]
      && check.value[RUNNING_WINDOWS_KEY] === expected[RUNNING_WINDOWS_KEY]
      && check.value[LEGACY_SWITCH_KEY] === expected[LEGACY_SWITCH_KEY];
    if (!capacityOk) {
      failReadback(`设置文件写完复核不过（${file}）：容量回读 version=${String(capacity.version)} source=${String(capacity.source)} effective=${String(capacity.effective)}，期望 ${expected[RUNNING_WINDOWS_KEY]}`);
    }
  } else {
    for (const key of [CAPACITY_VERSION_KEY, RUNNING_WINDOWS_KEY, LEGACY_SWITCH_KEY]) {
      const expectedHas = Object.prototype.hasOwnProperty.call(next, key);
      const actualHas = Object.prototype.hasOwnProperty.call(check.value, key);
      if (expectedHas !== actualHas || (expectedHas && JSON.stringify(next[key]) !== JSON.stringify(check.value[key]))) {
        failReadback(`设置文件写完复核不过（${file}）：非容量保存改变了容量键 ${key}`);
      }
    }
  }
  if (!isPlainObject(check.value) || check.value[GIT_AUTO_PUSH_KEY] !== false) {
    failReadback(`设置文件写完复核不过（${file}）：磁盘上的 gitAutoPush 必须是 false`);
  }
  // P125：只复核这次真传进来的模型键（没传的键允许文件里没有，不凭空补）。
  const backDefaults = modelDefaultsOf(check.value);
  for (const [name, key] of Object.entries(defaultKeyOf)) {
    if (given[key] !== undefined && backDefaults[name] !== next[key]) {
      failReadback(`设置文件写完复核不过（${file}）：${key} 期望 ${next[key]}，实际读到 ${backDefaults[name]}`);
    }
  }
  // P305：设置保存成功并回读通过后才发统一失效（任何失败路径都在上面抛出，不会走到这里）。
  invalidatePromptContext([file]);
  return back;
}

/**
 * 设置路径两件套：apply() 里算一次，随 context 传下去。
 * 也对外导出：lib\handoff 的自动交接要在每轮收尾时读同一份设置文件（路径只此一处口径）。
 */
export function settingsPathsNow(config) {
  return { file: settingsFileNow(config), log: settingsLogNow(config) };
}

/** 从 context 读设置；没带路径就按默认。 */
export function settingsIn(context) {
  const paths = context?.settingsPaths;
  return readSettings(paths?.file ?? null, paths?.log ?? null);
}

/**
 * P125：一个模型自带的思考档（provider 的 id 串）。读不到就空数组——
 * 宿主没这方法、这个模型不认档位、适配器抛错都算「读不到」，由面板给四个保底档。
 * @param llm 宿主 llm 服务
 * @param provider provider 路由 id
 * @param model 精确模型 id
 * @returns 档位 id 数组（适配器给的顺序）
 */
async function reasoningEffortsOf(llm, provider, model) {
  if (llm === null || llm === undefined || typeof llm.resolveModelInfo !== 'function') return [];
  try {
    const info = await llm.resolveModelInfo(provider, model);
    const efforts = Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts : [];
    return efforts.map(effort => nonEmpty(effort?.id)).filter(id => id !== '');
  } catch {
    return [];
  }
}

/**
 * P125：模型目录 —— 宿主 llm 服务的 provider × 模型清单，每项 {provider, model, reasoningEfforts?}。
 * 数据只从 `ctx.llm` 取：listProviders() 给 provider，listModels() 给该 provider 的模型，
 * resolveModelInfo() 给这个模型自带的思考档（拿不到就不带这个字段）。
 * 读不到（没有 llm 服务、服务抛错、目录为空）一律回空数组，不抛、不写日志——面板见空就禁用两个下拉。
 * @param ctx 宿主上下文
 * @returns {Array<{provider: string, model: string, reasoningEfforts?: string[]}>}
 */
export async function modelCatalogOf(ctx) {
  try {
    const llm = ctx !== null && ctx !== undefined && typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
    if (llm === null || llm === undefined || typeof llm.listProviders !== 'function') return [];
    const providers = llm.listProviders();
    if (!Array.isArray(providers)) return [];
    const catalog = [];
    for (const provider of providers) {
      const providerId = nonEmpty(provider?.id);
      if (providerId === '') continue;
      let models = [];
      try {
        models = typeof llm.listModels === 'function' ? await llm.listModels(providerId) : [];
      } catch {
        models = [];
      }
      if (!Array.isArray(models)) continue;
      for (const model of models) {
        const modelId = nonEmpty(model?.id);
        if (modelId === '') continue;
        const efforts = await reasoningEffortsOf(llm, providerId, modelId);
        catalog.push(efforts.length === 0
          ? { provider: providerId, model: modelId }
          : { provider: providerId, model: modelId, reasoningEfforts: efforts });
      }
    }
    return catalog;
  } catch {
    return [];
  }
}

/** 规整成 {默认, 会话, 继承, note}；坏文件按「默认关」处理。 */
function normalize(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const sessions = source['会话'] !== null && typeof source['会话'] === 'object' && !Array.isArray(source['会话'])
    ? source['会话']
    : {};
  const inherited = Array.isArray(source['继承'])
    ? source['继承'].filter(item => typeof item === 'string' && item !== '')
    : [];
  return {
    默认: source['默认'] === true,
    会话: sessions,
    继承: [...new Set(inherited)],
    note: typeof source.note === 'string' ? source.note : '指挥开关改这里',
  };
}

/** 读开关文件；不存在或坏文件都按默认关。 */
function readSwitch(file) {
  if (file === null) return { state: normalize(undefined), exists: false };
  const read = readJson(file);
  if (!read.exists || read.error !== undefined) return { state: normalize(undefined), exists: read.exists };
  return { state: normalize(read.value), exists: true };
}

/** 某会话是否开启：有本会话的布尔值用它，没有用「默认」。 */
function enabledOf(state, sessionId) {
  const own = state['会话'][sessionId];
  return typeof own === 'boolean' ? own : state['默认'];
}

/** 只改本会话的键，保留「默认」「继承」与 note；返回写后的状态。 */
function setSessionEnabled(file, sessionId, enabled) {
  const { state } = readSwitch(file);
  const next = {
    默认: state['默认'],
    会话: { ...state['会话'], [sessionId]: enabled === true },
    继承: state['继承'],
    note: state.note,
  };
  writeJsonAtomic(file, next);
  return next;
}

/** 项目登记表：config.registryFile 优先，否则按共享的 DSH_PROJECT_REGISTRY / DSH_HOME 口径。 */
function registryFileNow(config) {
  return registryFileOf(config?.registryFile);
}

/** 读登记表：{ok, 项目, 默认根, reason}；文件不存在 / 坏掉 / 空都 ok:false。 */
export function readRegistry(file) {
  return sharedReadRegistry(file);
}

/** 只归一分隔符、保留大小写（取目录名用，别把中文/字母名改成小写）。 */
function cleanPath(value) {
  return String(value).replace(/[\\/]+/gu, '\\').replace(/\\+$/u, '');
}

/** 命中项目：先逐字相等，再最长前缀。 */
export function projectOf(registry, cwd) {
  const exact = exactProject(registry, cwd);
  if (exact !== null) return { project: exact, exact: true };
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  const hit = matchProjectByRoot(projects, cwd, project => project?.['根']);
  const prefixed = hit === null ? null : hit.item;
  return {
    project: prefixed,
    exact: prefixed !== null && normalizePath(prefixed['根']) === normalizePath(cwd),
  };
}

/** 项目账本同级的开关文件。 */
function switchFileOf(project) {
  return project === null ? null : path.join(path.dirname(project['账本']), '指挥开关.json');
}

/** 账本里的总控 sessionId；读不到就是空串。 */
export function readOrchestrator(file) {
  return sharedReadOrchestrator(file);
}

/**
 * 登记表的默认项目：`默认` 与项目「根」逐字相等那条；没有这条就取第一条；一个项目都没有返回 null。
 * P72 的只读路由没带 sessionId 时用它（浏览器还没打开会话、拿不到 cwd 的场合）。
 * @param registry readRegistry() 的回包
 * @returns 项目 {名, 根, 账本} 或 null
 */
function defaultProjectOf(registry) {
  return controlProject(registry);
}

/**
 * 账本里的员工窗名单：`环节[].员工窗口` 非空值去重，排除 `总控.sessionId`（总控窗照旧置顶，不藏）。
 * 空值 / 非字符串一律跳过，坏账本结构按「没有」处理。
 * @param ledger 账本 JSON
 * @returns { ids, entries } ids=去重并去掉总控后的名单；entries=去重前的非空条目数
 *          （P152 起 sources.账本 记的是「读到几本账」这个词，见 allWorkerIds；entries 只留作单本账的条数口径）
 */
function ledgerWorkerIds(ledger) {
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const entries = [];
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    const id = nonEmpty(stage['员工窗口']);
    if (id !== '') entries.push(id);
  }
  const orchestrator = orchestratorIdOfLedger(ledger);
  return { ids: [...new Set(entries)].filter(id => id !== orchestrator), entries: entries.length };
}

/**
 * P152：全机名单的账本缓存 —— 账本路径 → { key: 'mtime:size', value: { ids, orchestrator } | null }。
 * 名单路由被客户端每 5 秒拉一次，而最长的那本账 70 KB：按「路径 + mtime + size」缓存，
 * 文件没变就不重读盘。与 settings-section.js 的 cached(...) 同一套写法（那边给系统提示段用，
 * 这里给侧栏名单用，两处各留一份，不互相 import）。
 */
const WORKER_LEDGER_CACHE_LIMIT = 16;
const workerLedgerCache = new Map();

/** 缓存键：mtime + size + ctime（P298：与要求注入缓存同口径，识别同大小同 mtime 的内容替换）；读不到记 missing。 */
function ledgerStatKey(file) {
  if (typeof file !== 'string' || file === '') return 'missing';
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}:${stat.ctimeMs}`;
  } catch {
    return 'missing';
  }
}

/**
 * 一本账的员工窗与总控（带缓存）。
 * 读不到（不存在 / 坏 JSON / 顶层不是对象）回 null，让调用方跳过这一本，不抛。
 * @param file 账本绝对路径
 * @returns {{ ids: string[], orchestrator: string } | null}
 */
function cachedLedgerWorkers(file) {
  const key = ledgerStatKey(file);
  const hit = workerLedgerCache.get(file);
  if (hit !== undefined && hit.key === key) return hit.value;
  const read = readJson(file);
  const value = read.exists !== true || read.error !== undefined || !isPlainObject(read.value)
    ? null
    : {
      ids: ledgerWorkerIds(read.value).ids,
      orchestrator: orchestratorIdOfLedger(read.value),
      ledger: read.value,
    };
  if (!workerLedgerCache.has(file) && workerLedgerCache.size >= WORKER_LEDGER_CACHE_LIMIT) workerLedgerCache.clear();
  workerLedgerCache.set(file, { key, value });
  return value;
}

/**
 * P155：员工窗的身份口径 —— 只认会话自己的 `agentPreset`，不再把「谁干过这个环节」当成「这是一扇员工窗」。
 *
 * 老口径（P152）拿 `环节[].员工窗口` 当身份：某一任总控在自己的窗里顺手做了个环节，这扇标准窗
 * 从那一刻起就永久算员工窗、被侧栏藏掉。现在候选 id 逐个查身份：
 * 1. 活会话先问宿主自己的会话服务（`ctx.get('sessions').get(id).header.agentPreset`，宿主内存里的头）；
 * 2. 只剩落盘会话时读 `<DSH_HOME>\sessions\<按 cwd 编码的组>\<id>\session.v4.jsonl.zstd` 的第一帧
 *    （第一帧就是会话头 meta），按「路径 + mtime + size」缓存，stamp 没变不重读、不重解压；
 * 3. 两处都读不到 → 不进名单（宁可露出来，不可误藏），单独计数，随名单回包与诊断行一起送出去。
 *
 * P317 起口径接到共享 `isEmployeePreset`：`worker*` 与 `explorer` 进名单；
 * standard / discuss / cordis / 别的预设 / 空值一律不进名单；读不到身份不藏并单独计数。
 */
const SESSION_LOG_NAME = 'session.v4.jsonl.zstd';
const ZSTD_FRAME_MAGIC = 0xfd2fb528;
const WORKER_IDENTITY_CACHE_LIMIT = 4096;
const WORKER_SESSION_INDEX_MS = 15000;
const ZSTD_HEADER_READ_LIMIT = 4 * 1024 * 1024;

/** 会话 id → 会话文件路径的索引（扫 sessions\<组>\<会话 id>\，15 秒内复用）。 */
let workerSessionIndex = { home: null, at: 0, byId: new Map() };
/** 会话 id → { file, stamp, identity }；stamp 就是账本那套「mtime:size」。 */
const workerIdentityCache = new Map();

/** 会话头里的 agentPreset（去掉空白）；不是字符串按空值算——有身份、但不是员工，不算「读不到」。 */
function presetOfSessionHeader(header) {
  const value = isPlainObject(header) ? header['agentPreset'] : null;
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 会话目录索引：会话 id → `session.v4.jsonl.zstd`。会话按 cwd 编码分组，id 就是目录名。
 * 15 秒内复用；新开的会话不在旧索引里时强制重建一次（名单路由 5 秒一轮，不能为一条新窗等到过期）。
 */
function sessionFileIndex(home, force = false) {
  const now = Date.now();
  if (force !== true && workerSessionIndex.home === home && now - workerSessionIndex.at < WORKER_SESSION_INDEX_MS) {
    return workerSessionIndex.byId;
  }
  const byId = new Map();
  let groups = [];
  try {
    groups = fs.readdirSync(path.join(home, 'sessions'), { withFileTypes: true });
  } catch {
    groups = [];
  }
  for (const group of groups) {
    if (group === null || typeof group !== 'object' || group.isDirectory() !== true) continue;
    const groupDir = path.join(home, 'sessions', group.name);
    let entries = [];
    try {
      entries = fs.readdirSync(groupDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object' || entry.isDirectory() !== true) continue;
      if (byId.has(entry.name)) continue;
      byId.set(entry.name, path.join(groupDir, entry.name, SESSION_LOG_NAME));
    }
  }
  workerSessionIndex = { home, at: now, byId };
  return byId;
}

/**
 * 读会话文件的第一帧（zstd，第一帧就是会话头 meta）。
 * 帧比读窗口大（fork 出来的会话把继承日志放在第一帧里）就翻倍重读，解不开或不完整回 null。
 */
function readSessionHeaderFromLog(file) {
  if (typeof zlib.zstdDecompressSync !== 'function') return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    for (let size = 64 * 1024; size <= ZSTD_HEADER_READ_LIMIT; size *= 2) {
      const buffer = Buffer.alloc(size);
      const read = fs.readSync(fd, buffer, 0, size, 0);
      if (read < 8) return null;
      if (buffer.readUInt32LE(0) !== ZSTD_FRAME_MAGIC) return null;
      let text = '';
      try {
        // finishFlush=ZSTD_e_flush：第一帧完整、后面还有半帧时只吐第一帧，不报 Z_BUF_ERROR。
        text = zlib.zstdDecompressSync(buffer.subarray(0, read), { finishFlush: zlib.constants.ZSTD_e_flush }).toString('utf8');
      } catch {
        text = '';
      }
      const first = text.split('\n', 1)[0];
      if (first !== '') {
        try {
          const header = JSON.parse(first);
          if (isPlainObject(header)) return header;
        } catch {
          // 第一帧还没读全，翻倍再来
        }
      }
      if (read < size) return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // 关不掉就算了，读口已经不用了
      }
    }
  }
}

/**
 * 一扇会话的身份：活会话头优先（宿主自己的服务），其次落盘文件的第一帧。
 * @param id 会话 id
 * @param sessions 宿主的 SessionStore（`ctx.get('sessions')`），可缺
 * @param home DSH_HOME
 * @returns {{ preset: string, source: 'sessions'|'file' } | null} null = 读不到身份
 */
function sessionIdentity(id, sessions, home) {
  if (typeof id !== 'string' || id === '') return null;
  let session;
  if (sessions !== null && sessions !== undefined && typeof sessions.get === 'function') {
    try {
      session = sessions.get(id);
    } catch {
      session = undefined;
    }
  }
  if (session !== undefined && session !== null) {
    return { preset: presetOfSessionHeader(session.header), source: 'sessions' };
  }
  let file = sessionFileIndex(home).get(id);
  if (file === undefined) file = sessionFileIndex(home, true).get(id);
  if (file === undefined) return null;
  const stamp = ledgerStatKey(file);
  const hit = workerIdentityCache.get(id);
  if (hit !== undefined && hit.file === file && hit.stamp === stamp) return hit.identity;
  const header = stamp === 'missing' ? null : readSessionHeaderFromLog(file);
  const identity = header === null ? null : { preset: presetOfSessionHeader(header), source: 'file' };
  if (!workerIdentityCache.has(id) && workerIdentityCache.size >= WORKER_IDENTITY_CACHE_LIMIT) workerIdentityCache.clear();
  workerIdentityCache.set(id, { file, stamp, identity });
  return identity;
}

/**
 * P152：全机员工窗名单 —— 登记表里**所有**工程账本的 `环节[].员工窗口` 并集。
 *
 * 为什么是全机一份：设置 `hideWorkerRows` 本身就全机一份（<DSH_HOME>\storages\超级智能体-设置.json），
 * 语义是「员工窗在侧栏隐藏」，没有「只在本工程隐藏」这回事。以前按「当前会话 cwd 命中的那一个工程」取数
 * （projectOf + defaultProjectOf），换会话就是换一本账，上一本的 id 全部不在名单里，已藏的行又露出来。
 * 取数改成并集之后，客户端的轮询、替换、样式表都不用动，换会话也不会再冒新的「露行」形状。
 *
 * 三条口径：
 * 1. 跨工程总控要剔除：先收齐**所有**账本的 `总控.sessionId`，再拿它去减并集。只在单本账内部剔除不够——
 *    A 工程的员工窗同时是 B 工程的总控时，A 账本里它既不是自己的总控、也就没被剔掉，会被误藏。
 * 2. 单本账读不到（不存在 / 坏 JSON）只跳过它，其余工程照常出名单，不整体失败。
 * 3. 每本账按「路径 + mtime + size」缓存，文件没变直接用上一轮的结果，5 秒一轮的轮询不重读六本账。
 *
 * P155 起多一道身份过滤：并集里的每个 id 还要 `identityOf(id)` 认出是员工预设（P317 起与共享
 * `isEmployeePreset` 一致：`worker*` 与 `explorer`）才留下。
 * 读不到身份（identityOf 回 null）不进名单，单独计数；认得出但不是员工预设的也计数（sources.非员工）。
 *
 * @param registry readRegistry() 的回包（`项目` 里每项有 名 / 根 / 账本）
 * @param identityOf 会话 id → ({ preset, source } | string | null)；缺省当「都读不到」，一条都不藏
 * @returns {{ ids: string[], orchestrators: Set<string>, entries: number, unreadable: number, nonWorker: number }}
 *          ids=并集去重（按首次出现顺序）、减去全部总控、再只留共享 isEmployeePreset 认出的员工预设；
 *          orchestrators=所有账本的总控；entries=读到几本账（读不到的跳过、不计数）；
 *          unreadable=候选里读不到身份的条数；nonWorker=候选里有身份但不是员工预设的条数
 */
export function allWorkerIds(registry, identityOf) {
  const lookup = typeof identityOf === 'function' ? identityOf : () => null;
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  const collected = [];
  const orchestrators = new Set();
  const ledgersByFile = {};
  let entries = 0;
  for (const project of projects) {
    const file = nonEmpty(project?.['账本']);
    if (file === '') continue;
    const ledger = cachedLedgerWorkers(file);
    if (ledger === null) continue;
    entries += 1;
    ledgersByFile[normalizePath(file)] = ledger.ledger;
    if (ledger.orchestrator !== '') orchestrators.add(ledger.orchestrator);
    for (const id of ledger.ids) collected.push(id);
  }
  const ids = [];
  const seen = new Set();
  let unreadable = 0;
  let nonWorker = 0;
  for (const id of collected) {
    if (id === '' || seen.has(id) || orchestrators.has(id)) continue;
    seen.add(id);
    const identity = lookup(id);
    if (identity === null || identity === undefined) {
      unreadable += 1;
      continue;
    }
    const preset = typeof identity === 'string' ? identity : identity.preset;
    if (!isEmployeePreset(preset)) {
      nonWorker += 1;
      continue;
    }
    const resolved = resolveWindowIdentity({
      registry, sessionId: id, headerPreset: preset, ledgers: ledgersByFile,
    });
    if (resolved.role !== 'employee' || resolved.identity.employeeWindow !== true) {
      nonWorker += 1;
      continue;
    }
    ids.push(id);
  }
  return { ids, orchestrators, entries, unreadable, nonWorker };
}

/**
 * P118：宿主的工作区归属（<DSH_HOME>\storages\workspace.json）→ Map<会话 id, 工作区 id>。
 * 结构是 `tables.workspaces[<工作区 id>].sessionIds[]`（看板与守卫读的同一份 storages）。
 * 文件不存在 / 坏 JSON / 结构不对一律回空 Map，不抛：客户端拿不到 groups 就退回 P117 的「已渲染行」口径。
 * @returns Map<string, string>
 */
function workspaceOwners(home) {
  const owners = new Map();
  const read = readJson(path.join(home, 'storages', 'workspace.json'));
  if (read.exists !== true || read.error !== undefined || !isPlainObject(read.value)) return owners;
  const tables = read.value['tables'];
  const workspaces = isPlainObject(tables) ? tables['workspaces'] : null;
  if (!isPlainObject(workspaces)) return owners;
  for (const [workspaceId, workspace] of Object.entries(workspaces)) {
    if (workspaceId === '' || !isPlainObject(workspace)) continue;
    const sessionIds = Array.isArray(workspace['sessionIds']) ? workspace['sessionIds'] : [];
    for (const sessionId of sessionIds) {
      const id = nonEmpty(sessionId);
      // 一个会话被记在多个工作区时只认第一个：宿主的侧栏行只出现在一个分组里。
      if (id === '' || owners.has(id)) continue;
      owners.set(id, workspaceId);
    }
  }
  return owners;
}

/**
 * P118：按工作区分组数「这个组里藏了几扇员工窗」。
 * 名单（账本，已去重、已排除总控）与归属表两边都有的会话才算；只列有数的组，0 的组不出现。
 * @param ids ledgerWorkerIds() 的 ids
 * @param owners workspaceOwners() 的 Map
 * @returns {{ [workspaceId: string]: number }}
 */
function workerGroupCounts(ids, owners) {
  const groups = {};
  if (!Array.isArray(ids) || owners === null || typeof owners?.get !== 'function') return groups;
  for (const id of ids) {
    const workspaceId = owners.get(id);
    if (typeof workspaceId !== 'string' || workspaceId === '') continue;
    groups[workspaceId] = (groups[workspaceId] ?? 0) + 1;
  }
  return groups;
}

/** 登记表里哪些项目的账本把本会话记成了「环节.员工窗口」（跨项目也认）。 */
function employeeWindowProjects(registry, sessionId) {
  return sharedEmployeeWindowProjects(registry, sessionId);
}

/**
 * 按账本认身份：扫登记表里每个项目的账本，谁的 `总控.sessionId` 等于本会话，本窗就是那个项目的总控。
 * 身份的唯一真相是账本（D41），所以这条**不需要 cwd**；cwd 只在接管/建档（takeover）时必须。
 * 宿主刚起来、会话头还没就位时 `cwdOf` 拿不到 cwd，就靠这条认出「我是总控」，不用等用户手动点一次。
 * @returns 命中的项目；一个都不命中返回 null。
 */
function orchestratorProjectOf(registry, sessionId) {
  return findOrchestratorProject(registry, sessionId);
}

/** 简报里的当前状态摘要（在跑 / 待验收 / 未清待处理 / 进行中目标）；读不到写「无」。 */
export function statusSummaryOf(briefFile) {
  try {
    if (!fs.existsSync(briefFile)) return '无';
    const lines = fs.readFileSync(briefFile, 'utf8').replace(/^\uFEFF/u, '').split(/\r?\n/u);
    const values = new Map();
    for (const line of lines) {
      const text = line.trim();
      for (const [label, prefix] of STATUS_FIELDS) {
        if (values.has(label) || !text.startsWith(prefix)) continue;
        const value = text.slice(prefix.length).trim();
        if (value !== '') values.set(label, value);
      }
    }
    const parts = STATUS_FIELDS
      .filter(([label]) => values.has(label))
      .map(([label]) => `${label}：${values.get(label)}`);
    return parts.length === 0 ? '无' : parts.join('；');
  } catch {
    return '无';
  }
}

/**
 * 本窗算不算员工（纯函数，自查脚本直接调；角色判定与接管闸门共用这一条口径）。
 * 口径：`环节.员工窗口` 里登记过 → 员工；没登记时，只有「账本 总控.sessionId 非空 且本窗在 继承 里」才算员工。
 * 为什么总控为空时继承不算员工：继承只是 UI 记录（开过窗就往里添一行），不是身份。
 * 账本 总控.sessionId 一空，全场就没有总控；若继承仍算员工，所有谈过话的窗都被判成员工，
 * 员工窗的开关又不可点 —— 谁也没法再接管（P88 的锁死）。身份的唯一真相是账本，
 * 所以总控为空时只有账本 环节.员工窗口 登记过的窗仍然是员工。
 * @param judged { orchestrator, inherited, employeeWindow }
 * @returns 是否 employee
 */
export function countsAsEmployee(judged) {
  return sharedCountsAsEmployee(judged);
}

/**
 * 角色判定（纯函数，自查脚本直接调）：orchestrator / employee / normal / unregistered。
 * 顺序即优先级：总控最优先（同一扇窗以前开过员工活、后来接管了，仍然按总控算）；
 * 员工口径见 countsAsEmployee：账本登记的员工窗一律 employee，继承只在总控非空时才算，
 * 命中不到项目时也还是 employee，不会退成 unregistered（否则跨项目员工窗又变回可点）。
 * @param judged { sessionId, orchestrator, inherited, employeeWindow, project }
 * @returns 'orchestrator' | 'employee' | 'normal' | 'unregistered'
 */
export function roleOf(judged) {
  return sharedRoleOf(judged);
}

/** 统一回包：会话、角色、当前值、文件位置、项目名与「点一下会设成谁的总控」。 */
function describe(context, sessionId, cwd, headerPreset = '') {
  const { registry, project, exact } = context;
  const switchFile = switchFileOf(project);
  const { state, exists } = readSwitch(switchFile);
  const ledgerFile = project === null ? null : project['账本'];
  const orchestrator = readOrchestrator(ledgerFile);
  const inherited = state['继承'].includes(sessionId);
  const windows = employeeWindowProjects(registry, sessionId);
  const resolved = resolveWindowIdentity({
    registry,
    sessionId,
    cwd: cwd ?? undefined,
    headerPreset,
    ...(project === null ? {} : { project }),
  });
  const employeeWindow = resolved.identity.employeeWindow;
  const targetName = exact && project !== null
    ? project['名']
    : (typeof cwd === 'string' && cwd !== '' ? path.basename(cleanPath(cwd)) : '本项目');
  const role = resolved.role;
  const read = settingsIn(context);
  return {
    sessionId,
    // P89：身份只留一处真相源。总控窗的「开」就是账本 总控.sessionId 命中，
    // 不再让 指挥开关.json 里那个布尔位插一脚——账本由 记账.py 写、开关文件由 JS 写，
    // 两次写之间有窗口，真机实测出现过同一个回包里 role=orchestrator + enabled=false 说反话的形状。
    // 员工窗的「汇报：开/关」照旧看开关文件（那条语义只有它有）。
    enabled: role === 'orchestrator' ? true : enabledOf(state, sessionId),
    role,
    inherited,
    employeeWindow,
    employeeWindowProject: windows.length === 0 ? null : { name: windows[0]['名'], root: windows[0]['根'] },
    // P81：设置只有一处真相源（全机一份设置文件），前端不再读 cordis.patch.yml。
    settings: read.settings,
    // P301：capacity 是唯一有效容量；settings.maxRunningWindows / allowParallelDispatch 只是兼容镜像。
    capacity: read.capacity,
    notice: read.capacity.notice,
    corrupt: read.corrupt === true,
    // P125：员工默认模型三项（空串 = 跟宿主默认）。派活侧读的是同一份文件里的同三个键。
    defaults: { ...read.modelDefaults },
    file: switchFile,
    fileExists: exists,
    defaultEnabled: state['默认'],
    cwd: cwd ?? null,
    registry: registry.file,
    project: project === null ? null : { name: project['名'], root: project['根'], ledger: project['账本'] },
    target: { name: targetName, willRegister: !(exact && project !== null) },
  };
}

/** 会话 cwd：问 sessions 服务的会话头；取不到就 null。 */
function cwdOf(ctx, sessionId) {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    const header = sessions?.get?.(sessionId)?.header;
    const cwd = typeof header?.cwd === 'string' ? header.cwd : '';
    return cwd.trim() === '' ? null : cwd.trim();
  } catch {
    return null;
  }
}

/** 会话头 agentPreset：问 sessions 服务；拿不到回空串（P284 唯一身份解析用）。 */
function presetOf(ctx, sessionId) {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    const header = sessions?.get?.(sessionId)?.header;
    return typeof header?.agentPreset === 'string' ? header.agentPreset.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 跑 记账.py init-project --root <cwd> 建档（幂等：已登记的跳过，已存在的文件跳过）。
 * 返回 { ok, text }：text 原样带上 记账.py 的输出，不改写。
 */
function runInitProject(context, cwd) {
  const { registryFile, pythonScript, pythonExe } = context;
  if (pythonScript === null) {
    return { ok: false, text: `登记表里没有可用项目，找不到 记账.py：${registryFile}` };
  }
  const result = spawnSync(pythonExe, [pythonScript, 'init-project', '--root', cwd], {
    encoding: 'utf8',
    timeout: INIT_TIMEOUT_MS,
    windowsHide: true,
    env: { ...process.env, DSH_PROJECT_REGISTRY: registryFile },
  });
  if (result.error !== undefined && result.error !== null) {
    return { ok: false, text: `跑 ${pythonExe} ${pythonScript} init-project 失败：${result.error.message}` };
  }
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.status !== 0) {
    return { ok: false, text: text === '' ? `init-project 退出码 ${String(result.status)}` : text };
  }
  return { ok: true, text };
}

/** 就绪路径：缺省按工程根与账本位置推导。 */
function readinessPathsOf(root, ledger) {
  const rootAbs = path.resolve(nonEmpty(root) || '.');
  const ledgerAbs = path.resolve(nonEmpty(ledger) || path.join(rootAbs, '账本', '账本.json'));
  const ledgerDir = path.dirname(ledgerAbs);
  return { rootAbs, ledgerAbs, ledgerDir };
}

/** 就绪失败原因单行上限与结尾保留长度（字符）。 */
const READINESS_REASON_LIMIT = 180;
const READINESS_REASON_TAIL = 70;

/** 从原始输出里挑出可行动的关键结尾（如 argparse 的 invalid choice）。 */
function keyEndingOf(text) {
  const raw = String(text ?? '');
  const invalid = /invalid choice:\s*'[^']*'/iu.exec(raw);
  if (invalid !== null) return invalid[0];
  const unrecognized = /unrecognized arguments?:[^]{0,60}/iu.exec(raw);
  if (unrecognized !== null) return unrecognized[0].trim();
  const error = /error:\s*[^]{0,80}/iu.exec(raw);
  if (error !== null) return error[0].trim();
  return '';
}

/**
 * 把就绪失败原因压成一行：去换行、折叠空白、限长；
 * 超长时优先保留关键结尾（如 invalid choice），否则保留头与尾。
 */
export function condenseReadinessReason(text, limit = READINESS_REASON_LIMIT) {
  const raw = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (raw === '') return '';
  const max = Number.isFinite(limit) ? Math.max(20, Math.trunc(limit)) : READINESS_REASON_LIMIT;
  const chars = Array.from(raw);
  if (chars.length <= max) return raw;
  const key = keyEndingOf(raw);
  const keyChars = Array.from(key);
  if (key !== '' && keyChars.length + 2 < max) {
    return `${chars.slice(0, max - keyChars.length - 1).join('')}…${key}`;
  }
  const tail = Math.min(READINESS_REASON_TAIL, Math.floor(max / 2));
  const head = max - tail - 1;
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`;
}

/**
 * 把 记账.py readiness 的返回（或失败原因）归整成固定七项的卡片输入。
 * 任何一项缺失都按 not-ready 处理，不伪造「已存在」。
 * failed=true 表示整体就绪失败（没跑成或没拿到结果），卡片只显示一条单行摘要。
 */
export function normalizeReadiness(parsed, root, ledger, fallbackReason = '未返回就绪结果') {
  const { rootAbs, ledgerAbs, ledgerDir } = readinessPathsOf(root, ledger);
  const source = isPlainObject(parsed) ? parsed : {};
  const rows = Array.isArray(source.items) ? source.items : [];
  const byKey = new Map();
  for (const row of rows) {
    if (!isPlainObject(row) || typeof row.key !== 'string' || byKey.has(row.key)) continue;
    byKey.set(row.key, row);
  }
  const failureMarked = source.failed === true;
  const rawReason = nonEmpty(source.reason) || fallbackReason;
  const overallReason = failureMarked ? condenseReadinessReason(rawReason) : nonEmpty(rawReason);
  const items = READINESS_ITEM_DEFS.map(def => {
    const fallbackPath = def.kind === 'ledger'
      ? ledgerAbs
      : def.kind === 'contract'
        ? path.join(rootAbs, '总控', '契约', '账本-v1.md')
        : path.join(ledgerDir, def.key);
    const row = byKey.get(def.key);
    const itemPath = path.resolve(nonEmpty(row?.path) || fallbackPath);
    const status = ['created', 'existing', 'not-ready'].includes(row?.status) ? row.status : 'not-ready';
    return {
      key: def.key,
      display: def.display,
      path: itemPath,
      status,
      reason: status === 'not-ready'
        ? (nonEmpty(row?.reason) || overallReason || '原因未知')
        : '',
    };
  });
  const ok = source.ok === true && rows.length > 0;
  return {
    ok,
    failed: !ok && failureMarked,
    root: rootAbs,
    ledger: ledgerAbs,
    items,
    reason: ok ? '' : (overallReason || '未返回就绪结果'),
  };
}

/** 就绪整体失败时的占位结果：七项全部 not-ready，带整体失败标记与一行原因。 */
function failedReadiness(root, ledger, reason) {
  const message = condenseReadinessReason(reason) || '工程就绪失败';
  return normalizeReadiness({ ok: false, items: [], failed: true }, root, ledger, message);
}

/** 解析 stdout 里最后一行 JSON（容忍脚本在前面的少量输出）。 */
function parseLastJsonLine(text) {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    // 继续找最后一行 JSON
  }
  const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index].startsWith('{')) continue;
    try {
      return JSON.parse(lines[index]);
    } catch {
      // 这一行不是 JSON
    }
  }
  return null;
}

const READINESS_SOURCE_LABELS = Object.freeze({
  override: '测试覆盖脚本',
  bundled: '随包脚本',
  project: '项目脚本',
});

function existsAsFile(file) {
  try {
    return fs.existsSync(file) && fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * 选 readiness 用的 记账.py，顺序：context.readinessScript（测试覆盖）
 * → 插件包根 安装\账本\记账.py（随包，与插件同版本）→ context.pythonScript（项目脚本）。
 * context.packageRoot / options.packageRoot 可覆盖包根（自测用）；都没有返回 null。
 */
export function resolveReadinessScript(context = {}, options = {}) {
  const source = isPlainObject(context) ? context : {};
  const override = nonEmpty(source.readinessScript);
  if (override !== '') {
    return { script: path.resolve(override), source: 'override', exists: existsAsFile(override) };
  }
  const packageRoot = nonEmpty(options?.packageRoot) || nonEmpty(source.packageRoot) || PLUGIN_PACKAGE_ROOT;
  const bundled = path.join(path.resolve(packageRoot), BUNDLED_LEDGER_SCRIPT_REL);
  if (existsAsFile(bundled)) return { script: bundled, source: 'bundled', exists: true };
  const project = nonEmpty(source.pythonScript);
  if (project !== '') {
    return { script: path.resolve(project), source: 'project', exists: existsAsFile(project) };
  }
  return null;
}

/** 输出像旧版 argparse 拒绝 readiness 子命令（invalid choice / unrecognized arguments / usage）。 */
function looksLikeUnsupportedReadiness(text) {
  const value = String(text ?? '');
  if (!/readiness/iu.test(value)) return false;
  return /invalid choice/iu.test(value)
    || /unrecognized arguments/iu.test(value)
    || /usage:/iu.test(value);
}

/** 子进程起不来（缺 python 或其它错误）时给可行动的说明。 */
function spawnFailureReason(error, pythonExe, label) {
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT/iu.test(message)) {
    return `找不到可用 Python（${pythonExe}）：请安装 Python 3 并加入 PATH，或在插件配置里指定 pythonExe / 环境变量 DSH_PYTHON；脚本：${label}`;
  }
  return `跑 readiness 失败（${label}）：${message}`;
}

/** 跑 记账.py readiness --root … --ledger … --name … --contract-source …，返回结构化就绪结果。 */
export function runReadiness(context, project) {
  const root = nonEmpty(project?.['根']);
  const ledger = nonEmpty(project?.['账本']);
  if (root === '' || ledger === '') {
    return failedReadiness(root || '.', ledger || '', '登记项目缺少根或账本路径：请核对 指挥项目.json 里该项目的 根 与 账本');
  }
  const pythonExe = nonEmpty(context?.pythonExe) || 'python';
  const resolved = resolveReadinessScript(context);
  if (resolved === null) {
    return failedReadiness(
      root,
      ledger,
      `找不到可用脚本：随包 ${BUNDLED_LEDGER_SCRIPT_REL} 与项目 记账.py 都不存在；请重装插件，或在 指挥项目.json 登记一个带 记账.py 的项目`,
    );
  }
  const label = READINESS_SOURCE_LABELS[resolved.source] ?? '记账.py';
  const fallbackNote = resolved.source === 'project'
    ? `随包脚本未安装（缺 ${BUNDLED_LEDGER_SCRIPT_REL}），已退回项目脚本；`
    : '';
  if (resolved.exists !== true) {
    const hint = resolved.source === 'project'
      ? '请在 指挥项目.json 修正该项目账本路径，或重装插件补全 安装\\账本\\记账.py'
      : '请检查插件安装是否完整，或修正测试/配置里的脚本路径';
    return failedReadiness(root, ledger, `${fallbackNote}找不到可用脚本（${label}）：${resolved.script} 不存在；${hint}`);
  }
  const pythonScript = resolved.script;
  const contractSource = nonEmpty(context?.contractSource) || CONTRACT_BASELINE_PATH;
  let result;
  try {
    result = spawnSync(pythonExe, [
      pythonScript, 'readiness',
      '--root', root,
      '--ledger', ledger,
      '--name', nonEmpty(project?.['名']),
      '--contract-source', contractSource,
    ], {
      encoding: 'utf8',
      timeout: INIT_TIMEOUT_MS,
      windowsHide: true,
      env: { ...process.env, DSH_PROJECT_REGISTRY: context?.registryFile },
    });
  } catch (error) {
    return failedReadiness(root, ledger, `${fallbackNote}${spawnFailureReason(error, pythonExe, label)}`);
  }
  if (result.error !== undefined && result.error !== null) {
    return failedReadiness(root, ledger, `${fallbackNote}${spawnFailureReason(result.error, pythonExe, label)}`);
  }
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const text = `${stdout}${stderr}`.trim();
  if (result.status !== 0) {
    if (looksLikeUnsupportedReadiness(text)) {
      const detail = keyEndingOf(text) || condenseReadinessReason(text, 80);
      return failedReadiness(
        root,
        ledger,
        `${fallbackNote}${label}不支持 readiness 子命令（需要新版 记账.py）：${detail}；请更新该工程的 记账.py，或重装插件使用随包脚本`,
      );
    }
    return failedReadiness(
      root,
      ledger,
      text === ''
        ? `${fallbackNote}readiness 退出非零（${label}，退出码 ${String(result.status)}）`
        : `${fallbackNote}readiness 退出非零（${label}，退出码 ${String(result.status)}）：${text}`,
    );
  }
  const parsed = parseLastJsonLine(stdout);
  if (parsed === null) {
    return failedReadiness(root, ledger, `${fallbackNote}readiness 输出不是 JSON（${label}）：${text.slice(0, 300)}`);
  }
  if (parsed?.ok !== true) {
    return failedReadiness(
      root,
      ledger,
      `${fallbackNote}readiness 未返回 ok:true（${label}）：${nonEmpty(parsed?.error) || (text === '' ? '未返回原因' : text)}`,
    );
  }
  return normalizeReadiness(parsed, root, ledger);
}

/** 跑一个派生生成器；失败只返回结果，不抛。 */
function runGenerator(pythonExe, script, args, cwd, env) {
  if (!fs.existsSync(script) || !fs.statSync(script).isFile()) {
    return { ok: false, exit: null, reason: `缺脚本：${script}`, text: '' };
  }
  let result;
  try {
    result = spawnSync(pythonExe, [script, ...args], {
      encoding: 'utf8',
      timeout: DERIVED_TIMEOUT_MS,
      windowsHide: true,
      cwd,
      env,
    });
  } catch (error) {
    return { ok: false, exit: null, reason: error instanceof Error ? error.message : String(error), text: '' };
  }
  if (result.error !== undefined && result.error !== null) {
    return { ok: false, exit: null, reason: result.error.message, text: '' };
  }
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.status !== 0) {
    return { ok: false, exit: result.status, reason: text === '' ? `退出码 ${String(result.status)}` : text.slice(0, 500), text };
  }
  return { ok: true, exit: 0, reason: '', text };
}

/**
 * 接管后刷新派生资料：简报、交接包（含同次生成的现状.json）、摘要索引。
 * 接班卡不覆盖：交接包生成器的 --card-out 指向临时文件，跑完即清掉。
 * 走既有生成器，单个失败只记录，不影响接管。
 */
function refreshDerived(context, project) {
  const root = nonEmpty(project?.['根']);
  const ledger = nonEmpty(project?.['账本']);
  const ledgerDir = ledger === '' ? '' : path.dirname(ledger);
  if (root === '' || ledgerDir === '') {
    return { ok: false, results: [{ name: '派生刷新', ok: false, reason: '登记项目缺少根或账本路径' }] };
  }
  const pythonExe = nonEmpty(context?.pythonExe) || 'python';
  const env = { ...process.env, DSH_PROJECT_REGISTRY: context.registryFile };
  const tempCard = path.join(os.tmpdir(), `dsh-接管-${randomUUID()}.md`);
  const jobs = [
    { name: '简报', script: path.join(ledgerDir, '简报生成.py'), args: [] },
    {
      name: '交接包',
      script: path.join(ledgerDir, '交接包生成.py'),
      args: ['--root', root, '--out', path.join(ledgerDir, '交接包.md'), '--card-out', tempCard],
    },
    { name: '摘要索引', script: path.join(ledgerDir, '摘要索引生成.py'), args: [] },
  ];
  const results = [];
  for (const job of jobs) {
    let outcome;
    try {
      outcome = runGenerator(pythonExe, job.script, job.args, root, env);
    } catch (error) {
      outcome = { ok: false, exit: null, reason: error instanceof Error ? error.message : String(error), text: '' };
    }
    results.push({
      name: job.name,
      script: job.script,
      ok: outcome.ok,
      exit: outcome.exit,
      reason: outcome.reason,
      text: outcome.text.slice(0, 500),
    });
  }
  try {
    fs.unlinkSync(tempCard);
  } catch {
    // 临时接班卡可能没生成；不清到用户文件
  }
  return { ok: results.every(item => item.ok), results };
}

function charLength(text) {
  return Array.from(String(text ?? '')).length;
}

function sliceChars(text, limit) {
  return Array.from(String(text ?? '')).slice(0, Math.max(0, limit)).join('');
}

/**
 * 《总控接手卡》确定性纯函数：只读入参、不写文件、不调模型、不联网。
 * 固定首行与字段顺序；整卡不超过 2000 字，超出时依次裁「本次初始化」明细，
 * 身份、工程根、资料路径与写入入口保留。
 * @returns {{ text: string, chars: number, truncated: boolean }}
 */
export function buildHandoffCard(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const { rootAbs, ledgerAbs, ledgerDir } = readinessPathsOf(source.root, source.ledger);
  const projectName = nonEmpty(source.projectName) || '本项目';
  const readiness = normalizeReadiness(
    isPlainObject(source.readiness) ? source.readiness : {},
    rootAbs,
    ledgerAbs,
    '没有就绪结果',
  );
  const items = readiness.items;
  const pathOf = key => items.find(item => item.key === key)?.path ?? '';
  const created = items.filter(item => item.status === 'created').map(item => item.display);
  const existing = items.filter(item => item.status === 'existing').map(item => item.display);
  const notReady = items.filter(item => item.status === 'not-ready');
  const baseLines = [
    HANDOFF_CARD_MARKER,
    `你是「${projectName}」的总控。规则、权限、工具见本会话系统段；上手无需读项目登记表、账本或翻 --help，后续需要具体参数时再查。`,
    '',
    `工程根：${rootAbs}`,
    '资料路径：',
    `- 账本：${pathOf('账本.json')} — 环节、总控、批次`,
    `- 要求：${pathOf('要求.json')} — R# 长期要求`,
    `- 目标树：${pathOf('目标树.json')} — 正式目标与子目标`,
    `- 挂账：${pathOf('挂账.json')} — 未清事项`,
    `- 决策：${pathOf('决策.json')} — D# 口径`,
    `- 契约：${pathOf('契约')} — 账本字段与状态机`,
    `- 交接包：${path.join(ledgerDir, '交接包.md')} — 生成快照，只读`,
    `写入入口：${path.join(ledgerDir, '记账.py')}（账本类数据只经它写；派单、验收、目标事件用对应插件工具）。`,
    '',
  ];
  const base = `${baseLines.join('\n')}\n`;
  const detailFull = `本次初始化：新建 ${created.join('、') || '无'}；已存在 ${existing.join('、') || '无'}；未就绪 ${
    notReady.map(item => `${item.display}（${item.reason}）`).join('；') || '无'}。`;
  const detailNames = `本次初始化：新建 ${created.join('、') || '无'}；已存在 ${existing.join('、') || '无'}；未就绪 ${
    notReady.map(item => item.display).join('；') || '无'}。`;
  const detailCounts = `本次初始化：新建 ${created.length} 项；已存在 ${existing.length} 项；未就绪 ${notReady.length} 项。`;
  const detailMinimal = '本次初始化：明细已省略（整卡超过 2000 字）。';
  const detailFailed = `本次初始化：就绪失败：${condenseReadinessReason(readiness.reason || '原因未知')}（七项未检查）。`;
  const failed = readiness.failed === true;
  const variants = failed
    ? [detailFailed, detailCounts, detailMinimal]
    : [detailFull, detailNames, detailCounts, detailMinimal];
  let text = '';
  for (const detail of variants) {
    const candidate = `${base}${detail}`;
    if (charLength(candidate) <= HANDOFF_CARD_LIMIT) {
      text = candidate;
      break;
    }
  }
  if (text === '') text = sliceChars(`${base}${detailMinimal}`, HANDOFF_CARD_LIMIT);
  const chars = charLength(text);
  const fullDetail = failed ? detailFailed : detailFull;
  return { text, chars, truncated: chars !== charLength(`${base}${fullDetail}`) };
}

/** 《总控接手卡》消息：独立 id、非用户来源、正文为卡片文本。 */
export function handoffCardMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: typeof text === 'string' ? text : String(text ?? '') }],
    source: { kind: HANDOFF_CARD_SOURCE_KIND },
  };
}

/** 取一个宿主服务：先 ctx.get，退回直接属性（与商讨投递同一口径）。 */
function serviceOf(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') {
      const found = ctx.get(name);
      if (found !== undefined && found !== null) return found;
    }
  } catch {
    // 服务不存在就当没有
  }
  return ctx?.[name];
}

/**
 * 把《总控接手卡》投进本会话的 next-step 队列并取 flush 承认；失败只记一行日志。
 * 不调用任何唤醒/模型方法，不循环重试。
 */
export async function deliverHandoffCard(options = {}) {
  const { ctx, sessionId, text, logFile } = options;
  const log = (event, extra = {}) => {
    const record = { event, sessionId, ...extra };
    if (nonEmpty(logFile) !== '') appendDiag(logFile, record);
    if (event === 'handoff-card-delivered') {
      try {
        if (typeof options.logger?.info === 'function') options.logger.info(`[p9-input-switch] 总控接手卡已投递 session=${sessionId} 字数=${extra.chars}`);
      } catch {
        // 日志不是主路
      }
    } else {
      try {
        if (typeof options.logger?.warn === 'function') options.logger.warn(`[p9-input-switch] 总控接手卡未投递 session=${sessionId} 原因=${extra.reason ?? event}`);
      } catch {
        // 日志不是主路
      }
    }
  };
  const agents = serviceOf(ctx, 'agents');
  let agent;
  try {
    agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined;
  } catch (error) {
    const reason = `取 agent 失败：${error instanceof Error ? error.message : String(error)}`;
    log('handoff-card-failed', { reason });
    return { ok: false, flush: false, reason };
  }
  if (agent === undefined || agent === null) {
    const reason = '没有活服务 agent';
    log('handoff-card-failed', { reason });
    return { ok: false, flush: false, reason };
  }
  if (typeof agent.inject !== 'function') {
    const reason = 'agent 上没有 inject 方法';
    log('handoff-card-failed', { reason });
    return { ok: false, flush: false, reason };
  }
  try {
    await agent.inject(handoffCardMessage(text));
  } catch (error) {
    const reason = `投递抛错：${error instanceof Error ? error.message : String(error)}`;
    log('handoff-card-failed', { reason });
    return { ok: false, flush: false, reason };
  }
  try {
    const sessions = serviceOf(ctx, 'sessions');
    if (typeof sessions?.flush !== 'function') {
      const reason = '宿主没有 sessions.flush';
      log('handoff-card-failed', { reason, delivered: true });
      return { ok: false, flush: false, reason };
    }
    const flushed = (await sessions.flush(agent.session)) === true;
    if (!flushed) {
      const reason = 'flush 返回 false（未获落盘承认）';
      log('handoff-card-failed', { reason, delivered: true });
      return { ok: false, flush: false, reason };
    }
  } catch (error) {
    const reason = `flush 抛错：${error instanceof Error ? error.message : String(error)}`;
    log('handoff-card-failed', { reason, delivered: true });
    return { ok: false, flush: false, reason };
  }
  const chars = charLength(text);
  log('handoff-card-delivered', { chars });
  return { ok: true, flush: true, chars };
}

/**
 * 接管成功那一行：项目名 + 四项设置摘要（「完全接管：开/关」「员工窗：隐藏/显示」「收工提醒：开/关」
 * 「自动交接：关 / 70%」）+ 当前状态摘要。写设置的那次（op=settings）也用它，两处口径只此一份。
 */
function takeoverLine(project, ledgerFile, settings, status) {
  const autopilot = settings?.fullAutopilot === true ? '开' : '关';
  const employees = settings?.hideWorkerRows === true ? '隐藏' : '显示';
  const notify = settings?.notifyOnWorkerIdle !== false ? '开' : '关';
  const percent = handoffPercentOf(settings?.handoffAtContextPercent);
  const autoHandoff = percent === 0 ? '关' : `${percent}%`;
  return `已接管：${project['名']}（${ledgerFile}）；完全接管：${autopilot}；员工窗：${employees}；收工提醒：${notify}；自动交接：${autoHandoff}。你是总控。当前状态：${status}`;
}

/**
 * 接管：确认后一次做完 登记 → 写账本总控 → 开开关 → 一行结果。
 * 没有账本 / 建档失败时一个字节都不写账本；写账本用原子写，失败不留半截。
 * 设置文件不在这里写：客户端在接管成功之后另发 op=settings，接管失败就不写。
 * @returns { ok:true, line, value } | { ok:false, error:{code,message,details} }
 */
export function takeover(context, sessionId, cwd, confirm) {
  if (confirm !== true) {
    return fail('p9/need_confirm', '需要二次确认：payload.confirm 必须是 true；没确认，账本与开关一个字节都没动。');
  }
  if (typeof cwd !== 'string' || cwd.trim() === '') {
    return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），账本没改。');
  }
  const dir = cwd.trim();
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return fail('p9/no-cwd', `本会话的工作目录不是已存在的目录：${dir}；账本没改。`);
  }

  let registry = readRegistry(context.registryFile);
  // 员工窗不许接管（客户端已经不给点，这里再挡一次服务端）：员工口径命中就拒，
  // 拒绝路径在建档（跑 记账.py）之前，账本、开关、登记表一个字节都不动。
  // 总控优先：本窗本来就是这个项目的总控（重开过的老员工窗）时照旧放行，与角色判定同一优先级。
  const resolvedTakeover = resolveWindowIdentity({
    registry,
    sessionId,
    cwd: dir,
    headerPreset: nonEmpty(context?.sessionPreset),
  });
  if (resolvedTakeover.role === 'employee') {
    const windows = employeeWindowProjects(registry, sessionId);
    const where = resolvedTakeover.identity.employeeWindow
      ? `账本 环节.员工窗口（${windows[0]?.['名'] ?? resolvedTakeover.project?.['名'] ?? '本项目'}）`
      : `会话预设 ${nonEmpty(context?.sessionPreset) || 'worker*'} 的未登记员工窗`;
    return fail(
      'p9/read-only',
      `本会话是员工窗（记在 ${where} 里），不能接管总控；账本与开关一个字节都没动。接管请在总控窗或普通窗里点。`,
    );
  }
  let hit = projectOf(registry, dir);
  const notes = [];
  if (hit.project === null || !hit.exact || !fs.existsSync(hit.project['账本'])) {
    // 未登记（或登记了却没有账本）：先建项目档，再重新读登记表
    const inited = runInitProject(context, dir);
    if (!inited.ok) {
      return fail('p9/init-failed', `未登记目录自动建档没成：${inited.text}；账本没改，开关没动。`);
    }
    notes.push('已建档');
    registry = readRegistry(context.registryFile);
    hit = projectOf(registry, dir);
    if (hit.project === null || !hit.exact) {
      return fail('p9/init-failed', `建档后再读登记表仍没有这个目录的条目：${dir}；账本没改。`);
    }
  }
  const project = hit.project;
  const ledgerFile = project['账本'];
  const read = readJson(ledgerFile);
  if (!read.exists || read.error !== undefined || read.value === null
    || typeof read.value !== 'object' || Array.isArray(read.value)) {
    const why = read.exists ? `账本读不出来：${String(read.error?.message ?? read.error)}` : `账本不存在：${ledgerFile}`;
    return fail('p9/no-ledger', `${why}；账本没改，开关没动。`);
  }
  const ledger = read.value;
  const holder = ledger['总控'] !== null && typeof ledger['总控'] === 'object' && !Array.isArray(ledger['总控'])
    ? ledger['总控']
    : {};
  const before = typeof holder.sessionId === 'string' ? holder.sessionId : '';

  // 写账本：只改 总控.sessionId；接手轮次 保留原值（不 +1、不清零），其它字段原样。
  // 本会话已经是总控时不重写，保留原文件字节。
  if (before !== sessionId) {
    try {
      writeJsonAtomic(ledgerFile, { ...ledger, 总控: { ...holder, sessionId } });
    } catch (error) {
      return fail(
        'p9/ledger-write-failed',
        `写账本失败（${error instanceof Error ? error.message : String(error)}），总控没换：仍是 ${before === '' ? '（空）' : before}${notes.length === 0 ? '' : '；已建档的文件保留'}。`,
      );
    }
  }
  const check = readJson(ledgerFile);
  if (!check.exists || check.error !== undefined || check.value?.['总控']?.sessionId !== sessionId) {
    return fail('p9/ledger-write-failed', `账本写完复核不过：期望 总控.sessionId=${sessionId}，实际读到 ${JSON.stringify(check.value?.['总控'] ?? null)}。`);
  }

  const becameOrchestrator = before !== sessionId;
  const reportLog = typeof context?.log === 'function' ? context.log : () => {};

  // 就绪：只补缺失项，已有文件不改、损坏不覆盖；整体失败也只清单记，不撤回总控身份
  let readiness;
  try {
    readiness = runReadiness(context, project);
  } catch (error) {
    readiness = failedReadiness(
      project['根'],
      ledgerFile,
      `内部异常：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (readiness.ok !== true) {
    reportLog('readiness-failed', { reason: readiness.reason || '工程就绪未完成' });
  }

  // 开开关：只写本会话那一个键。指挥开关.json 已存在但读不了/结构损坏时保留原字节，不覆盖。
  const switchFile = switchFileOf(project);
  let switchNote = '开关已开';
  let skipSwitchWrite = false;
  const switchItem = Array.isArray(readiness.items)
    ? readiness.items.find(item => item.key === '指挥开关.json')
    : undefined;
  if (readiness.ok === true) {
    skipSwitchWrite = switchItem?.status === 'not-ready';
  } else if (fs.existsSync(switchFile)) {
    const switchRead = readJson(switchFile);
    skipSwitchWrite = switchRead.error !== undefined || !isPlainObject(switchRead.value);
  }
  if (skipSwitchWrite) {
    const why = nonEmpty(switchItem?.reason) || '文件读不了或结构损坏';
    switchNote = `指挥开关.json 未就绪（${why}），未覆盖；指挥工具照常可用（身份只看账本）`;
  } else {
    const switchRead = readJson(switchFile);
    const ownAlreadyOn = switchRead.exists && switchRead.error === undefined
      && isPlainObject(switchRead.value) && isPlainObject(switchRead.value['会话'])
      && switchRead.value['会话'][sessionId] === true;
    if (!ownAlreadyOn) {
      try {
        setSessionEnabled(switchFile, sessionId, true);
      } catch (error) {
        switchNote = `开关没写成（${error instanceof Error ? error.message : String(error)}），指挥工具照常可用（身份只看账本）`;
      }
    }
  }

  // 刷新派生资料：简报、交接包（含现状.json）、摘要索引；接班卡留给交接换任，不覆盖
  let derived;
  try {
    derived = refreshDerived(context, project);
  } catch (error) {
    derived = {
      ok: false,
      results: [{ name: '派生刷新', ok: false, reason: error instanceof Error ? error.message : String(error) }],
    };
  }
  if (derived.ok !== true) {
    reportLog('derived-refresh-failed', {
      failures: derived.results
        .filter(item => item.ok !== true)
        .map(item => `${item.name}：${item.reason}`)
        .join('；')
        .slice(0, 1000),
    });
  }

  // 《总控接手卡》：确定性生成，只有会话由非总控变为总控时投递
  let card = null;
  try {
    card = buildHandoffCard({
      projectName: project['名'],
      root: project['根'],
      ledger: ledgerFile,
      readiness,
    });
  } catch (error) {
    reportLog('handoff-card-build-failed', { reason: error instanceof Error ? error.message : String(error) });
  }

  const status = statusSummaryOf(path.join(path.dirname(ledgerFile), '简报.md'));
  const settings = settingsIn(context).settings;
  const line = takeoverLine(project, ledgerFile, settings, status);
  const value = describe({
    registry,
    project,
    exact: true,
    settingsPaths: context.settingsPaths,
  }, sessionId, dir, nonEmpty(context?.sessionPreset));
  return {
    ok: true,
    value: {
      ...value,
      line,
      alreadyMine: before === sessionId,
      previousOrchestrator: before === '' ? null : before,
      switchNote,
      readiness,
      derived,
      handoffCard: card === null
        ? { shouldDeliver: false, text: null, chars: 0, truncated: false }
        : {
            shouldDeliver: becameOrchestrator,
            text: card.text,
            chars: card.chars,
            truncated: card.truncated === true,
          },
    },
  };
}

/**
 * 交出总控：只许当前总控调。
 * 写 账本 总控.sessionId = null（原子写 + 读回复核；接手轮次 原样不动，不 +1 也不清零），
 * 再把本会话在 指挥开关.json 里的位写 false。
 * 拒绝路径一律不碰文件：不是总控 / 没 cwd / 没登记 / 账本读不出来，账本与开关一个字节都不动。
 * @returns { ok:true, line, value } | { ok:false, error:{code,message,details} }
 */
export function release(context, sessionId, cwd, confirm) {
  if (confirm !== true) {
    return fail('p9/need_confirm', '需要二次确认：payload.confirm 必须是 true；没确认，账本与开关一个字节都没动。');
  }
  if (typeof cwd !== 'string' || cwd.trim() === '') {
    return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），没交出总控，账本没动。');
  }
  const dir = cwd.trim();
  const registry = readRegistry(context.registryFile);
  const hit = projectOf(registry, dir);
  if (hit.project === null) {
    return fail(
      'p9/not_registered',
      `这个目录没登记：cwd=${dir}；登记表 ${context.registryFile} 里没有命中条目，没交出总控，账本没动。`,
    );
  }
  const project = hit.project;
  const ledgerFile = project['账本'];
  const read = readJson(ledgerFile);
  if (!read.exists || read.error !== undefined || read.value === null
    || typeof read.value !== 'object' || Array.isArray(read.value)) {
    const why = read.exists ? `账本读不出来：${String(read.error?.message ?? read.error)}` : `账本不存在：${ledgerFile}`;
    return fail('p9/no-ledger', `${why}；没交出总控，账本没动。`);
  }
  const ledger = read.value;
  const holder = ledger['总控'] !== null && typeof ledger['总控'] === 'object' && !Array.isArray(ledger['总控'])
    ? ledger['总控']
    : {};
  const before = typeof holder.sessionId === 'string' && holder.sessionId !== '' ? holder.sessionId : '';
  if (before !== sessionId) {
    return fail(
      'p9/not_orchestrator',
      `本窗不是这个项目的总控（账本 总控.sessionId=${before === '' ? '（空）' : before}）；没交出总控，账本一字未动。`,
    );
  }

  // 写账本：只改 总控.sessionId（置 null）；接手轮次 保留原值，其它字段原样
  try {
    writeJsonAtomic(ledgerFile, { ...ledger, 总控: { ...holder, sessionId: null } });
  } catch (error) {
    return fail(
      'p9/ledger-write-failed',
      `写账本失败（${error instanceof Error ? error.message : String(error)}），总控没交出：仍是 ${before}。`,
    );
  }
  const check = readJson(ledgerFile);
  if (!check.exists || check.error !== undefined || check.value?.['总控']?.sessionId !== null) {
    return fail('p9/ledger-write-failed', `账本写完复核不过：期望 总控.sessionId=null，实际读到 ${JSON.stringify(check.value?.['总控'] ?? null)}。`);
  }

  // 开关写 false：只写本会话那一个键
  let switchNote = '开关已关';
  try {
    setSessionEnabled(switchFileOf(project), sessionId, false);
  } catch (error) {
    switchNote = `开关没写成（${error instanceof Error ? error.message : String(error)}），身份只看账本，本窗照常是普通窗`;
  }

  const line = `已交出总控：${project['名']}；本窗现在是普通窗，下一个窗口点开关即可接管。`;
  const value = describe({ registry, project, exact: hit.exact, settingsPaths: context.settingsPaths }, sessionId, dir, nonEmpty(context?.sessionPreset));
  return {
    ok: true,
    value: {
      ...value,
      line,
      switchNote,
      released: before,
    },
  };
}

/**
 * 注册路由。
 * @param ctx 宿主上下文（需要 connection 服务；sessions 服务用来取 cwd）
 * @param config patch 行里的 config，可覆盖 registryFile / pythonExe / settingsFile
 */
export function apply(ctx, config) {
  const registryFile = registryFileNow(config);
  const pythonExe = nonEmpty(config?.pythonExe) || nonEmpty(process.env.DSH_PYTHON) || 'python';
  // P81：设置文件与坏文件日志各算一次，随 context 传给 describe/takeover/release/op=settings。
  const settingsPaths = settingsPathsNow(config);
  // P177：Git 只读探测与保存校验共用的执行器。config.gitBin / config.gitRunner 只在自测里指定，
  // 正式运行按 PATH 找 git；参数一律数组、shell:false，不拼 shell。
  const configuredGitBin = nonEmpty(config?.gitBin) || nonEmpty(process.env.DSH_GIT_BIN) || 'git';
  const runGit = typeof config?.gitRunner === 'function' ? config.gitRunner : defaultGitRunner({ gitBin: configuredGitBin });
  /**
   * P89：两条诊断日志的落点。DSH_HOME 运行期算（缺省 ~/.dsh-new）；
   * config.contextPercentLogFile / config.idleDiagLogFile 只在自测里指定临时文件，正式运行不传。
   */
  const diagLogNow = (configured, name) => {
    const value = nonEmpty(configured);
    return value === '' ? path.join(dshHome(), 'logs', name) : value;
  };
  const contextPercentLogFile = () => diagLogNow(config?.contextPercentLogFile, CONTEXT_PERCENT_LOG);
  const idleDiagLogFile = () => diagLogNow(config?.idleDiagLogFile, IDLE_DIAG_LOG);
  const handoffCardLogFile = () => diagLogNow(config?.handoffCardLogFile, HANDOFF_CARD_LOG);

  /** 记账.py：登记表里「默认」项目的账本同级那一份；没有项目就是 null。 */
  const pythonScriptNow = () => {
    const registry = readRegistry(registryFile);
    const projects = registry['项目'] ?? [];
    if (projects.length === 0) return null;
    const wanted = normalizePath(registry['默认根'] ?? '');
    const control = projects.find(item => normalizePath(item['根']) === wanted) ?? projects[0];
    return path.join(path.dirname(control['账本']), '记账.py');
  };

  /**
   * 宿主的 workspaceRegistry 服务；没挂这个服务就返回 undefined。
   * 一律走 ctx.get：本插件没把 workspaceRegistry 写进 inject（旧宿主不提供它时插件仍要能加载）。
   */
  const workspaceRegistryNow = () => {
    try {
      return typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * 把总控会话补挂回它项目根对应的工作区。
   * 宿主 44 起按 cwd 建窗不再自动入组，交接/接管/旧版本留下的总控窗可能落「未分组」。
   * 没有 workspaceRegistry、根不是工作区、没有 attachSession、已经挂过、attach 失败：
   * 都只返回结果，不影响接管与置顶；调用方决定要不要记进回包。
   */
  const attachOrchestratorToWorkspace = async (registry, projectRoot, sessionId) => {
    const root = nonEmpty(projectRoot);
    const id = nonEmpty(sessionId);
    if (root === '' || id === '' || registry === undefined || registry === null
      || typeof registry.resolveByPath !== 'function') {
      return { ok: false, attached: false, error: 'no_workspace_support' };
    }
    try {
      const workspace = await registry.resolveByPath(root);
      if (workspace === undefined || workspace === null || typeof workspace !== 'object') {
        return { ok: false, attached: false, error: 'no_workspace_at_root' };
      }
      const members = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [];
      if (members.includes(id)) return { ok: true, attached: false, error: null };
      if (typeof workspace.attachSession !== 'function') {
        return { ok: false, attached: false, error: 'no_attach_session' };
      }
      await workspace.attachSession(id);
      return { ok: true, attached: true, error: null };
    } catch (error) {
      return { ok: false, attached: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  /**
   * 启动时把各项目账本里的总控补挂回各自工作区（幂等；已挂过的直接跳过）。
   * 只补分组，不置顶、不改账本；读不到登记表/账本、没有工作区服务都静默跳过。
   * @returns 本次真正补挂成功的会话 id 列表（只用于诊断）
   */
  const repairOrchestratorMemberships = async (registryService) => {
    if (registryService === undefined || registryService === null
      || typeof registryService.resolveByPath !== 'function') return [];
    let projects = [];
    try {
      const registry = readRegistry(registryFile);
      projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
    } catch {
      return [];
    }
    const attached = [];
    for (const project of projects) {
      if (project === null || typeof project !== 'object') continue;
      const root = nonEmpty(project['根']);
      if (root === '') continue;
      let orchestrator = '';
      try {
        orchestrator = readOrchestrator(project['账本']);
      } catch {
        orchestrator = '';
      }
      if (orchestrator === '') continue;
      const result = await attachOrchestratorToWorkspace(registryService, root, orchestrator);
      if (result.ok === true && result.attached === true) attached.push(orchestrator);
    }
    return attached;
  };

  /**
   * P71：接管成功后把本会话排到所在分组最上面（分组与平铺视图都先显示置顶会话），用户不用翻到最底。
   * 幂等：宿主对已置顶的 id 直接返回，重复调用不写库也不改顺序。
   * 本会话恰好是已归档状态时，宿主 pin 会抛 WorkspaceArchivedSessionPinError（置顶与归档互斥）：
   * 这时先 unarchiveSession 再 pinSession，让接管换来的总控窗一定置得上顶。
   * 宿主没有这个服务、或旧版本没有这两个方法：静默跳过——接管已经写成账本，置顶只是界面顺序。
   * @param sessionId 本会话（接管后的总控窗）
   * @returns { ok, pinned, unarchived, error } 只用于回包附注，失败不影响接管结果
   */
  const pinAfterTakeover = async (sessionId) => {
    const registry = workspaceRegistryNow();
    if (registry === undefined || typeof registry !== 'object' || typeof registry.pinSession !== 'function') {
      return { ok: false, pinned: false, unarchived: false, error: '宿主没有 workspaceRegistry.pinSession，跳过置顶' };
    }
    try {
      await registry.pinSession(sessionId);
      return { ok: true, pinned: true, unarchived: false, error: null };
    } catch (error) {
      const name = typeof error?.name === 'string' ? error.name : '';
      if (name !== 'WorkspaceArchivedSessionPinError' || typeof registry.unarchiveSession !== 'function') {
        return {
          ok: false,
          pinned: false,
          unarchived: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      // 已归档 + 置顶互斥：先解除归档，再置顶
      try {
        await registry.unarchiveSession(sessionId);
      } catch (unarchiveError) {
        return {
          ok: false,
          pinned: false,
          unarchived: false,
          error: unarchiveError instanceof Error ? unarchiveError.message : String(unarchiveError),
        };
      }
      try {
        await registry.pinSession(sessionId);
        return { ok: true, pinned: true, unarchived: true, error: null };
      } catch (again) {
        return {
          ok: false,
          pinned: false,
          unarchived: true,
          error: again instanceof Error ? again.message : String(again),
        };
      }
    }
  };

  /**
   * P73：启动即把本工程总控置顶。
   * 重启宿主后总控窗自己就在分组最上，不用等一次交接/接管才排上去。
   * 「当前工程」= 登记表的默认项目（没写默认就第一条）；读它账本的 总控.sessionId；
   * 有总控且宿主有 workspaceRegistry.pinSession 就置顶一次（幂等）。
   * 没有这服务、没有总控、登记表或账本读不出来、pin 抛错：都只跳过或记一行 console.warn，
   * 绝不把异常抛进宿主启动流程。
   * @returns 只用于自测的结果对象；真实宿主不看它
   */
  const pinCurrentOrchestrator = (registryService) => {
    let orchestrator = '';
    try {
      const project = defaultProjectOf(readRegistry(registryFile));
      if (project === null) return Promise.resolve({ ok: false, reason: 'no_project' });
      orchestrator = readOrchestrator(project['账本']);
    } catch (error) {
      console.warn(`[p9-input-switch] 启动置顶总控失败：${error instanceof Error ? error.message : String(error)}`);
      return Promise.resolve({ ok: false, reason: 'registry-unreadable' });
    }
    if (orchestrator === '') return Promise.resolve({ ok: false, reason: 'no_orchestrator' });
    try {
      // 只调一次（幂等）：已置顶的会话宿主直接返回，不写库也不改顺序。
      return Promise.resolve(registryService.pinSession(orchestrator)).then(
        () => ({ ok: true, pinned: orchestrator }),
        (error) => {
          console.warn(`[p9-input-switch] 启动置顶总控失败（${orchestrator}）：${error instanceof Error ? error.message : String(error)}`);
          return { ok: false, reason: 'pin-failed' };
        },
      );
    } catch (error) {
      console.warn(`[p9-input-switch] 启动置顶总控失败（${orchestrator}）：${error instanceof Error ? error.message : String(error)}`);
      return Promise.resolve({ ok: false, reason: 'pin-failed' });
    }
  };

  /** 置顶之后顺带补一次工作区归属；补挂失败不改变置顶结果。 */
  const withMembershipRepair = async (registryService, pinned) => {
    const membership = await repairOrchestratorMemberships(registryService);
    if (pinned !== null && typeof pinned === 'object' && pinned.ok === true) {
      return { ...pinned, membership };
    }
    return pinned;
  };

  const pinOrchestratorAtStartup = () => {
    const registryService = workspaceRegistryNow();
    if (registryService !== undefined && registryService !== null
      && typeof registryService.pinSession === 'function') {
      return pinCurrentOrchestrator(registryService).then(pinned => withMembershipRepair(registryService, pinned));
    }
    // 宿主插件加载顺序可能让 workspaceRegistry 晚于本插件就位：等它可用再置顶一次。
    // 服务一直不出现（旧宿主没有它）时这段永远不跑，也不会报错。
    if (typeof ctx.inject === 'function') {
      const pinWhenReady = (scoped) => {
        const ready = typeof scoped?.get === 'function' ? scoped.get('workspaceRegistry') : undefined;
        if (ready === undefined || ready === null || typeof ready.pinSession !== 'function') {
          return Promise.resolve({ ok: false, reason: 'no_workspace_registry' });
        }
        return pinCurrentOrchestrator(ready).then(pinned => withMembershipRepair(ready, pinned));
      };
      try {
        ctx.inject(['workspaceRegistry'], pinWhenReady);
        return Promise.resolve({ ok: false, reason: 'waiting_for_workspace_registry' });
      } catch (error) {
        console.warn(`[p9-input-switch] 启动置顶总控失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return Promise.resolve({ ok: false, reason: 'no_workspace_registry' });
  };

  /**
   * P105：tokenMeter 服务的就绪捕获（照 lib\dispatch 修 webServer 的写法，见 dispatch\index.js:1829-1880）。
   *
   * 旧写法只在请求发生那一刻现抓：`ctx.get('tokenMeter')` 是 strict 读，只返回提供方 fiber
   * 已 ACTIVE 的实现（cordis\reflect.ts:247-257）；提供方还没 ACTIVE 就回 undefined，
   * 退回的 `ctx.tokenMeter` 走的是同一套隔离查表，同样为空，于是整行只剩 no-token-meter。
   *
   * 现在两条腿一起上：
   * ① 装载时现读一次（服务早已就绪的情形），拿到就记住；
   * ② `ctx.inject(['tokenMeter'], …)` 登记就绪回调，服务变成 ACTIVE 之后自己来一次，拿到就记住。
   * 记住的那一份在每次取名时优先用；两处都拿不到才走会话数据的兜底（contextPercentFromSession）。
   * 诊断：拿到写一行 token-meter-ready（via=startup|inject），拿不到或回调里仍为空也各写清一句，
   * 回执与真机能分清「没装载」和「没就绪」。
   */
  const meterState = {
    service: null,
    readyAt: null,
    readyVia: null,
    injectRegistered: false,
    injectFired: false,
    injectError: null,
  };

  /** 形似 tokenMeter：有 contextPressure 方法的对象才算数（别的插件用同名键不顶用）。 */
  const usableTokenMeter = meter => meter !== null && typeof meter === 'object'
    && typeof meter.contextPressure === 'function';

  /**
   * 记下一次就绪（只在第一次记，后来重复拿到的不覆盖）。
   * @param meter 服务实例
   * @param via 'startup'（装载时现读）| 'inject'（就绪回调）| 'request'（取名时现读）
   */
  const rememberTokenMeter = (meter, via) => {
    if (meterState.service !== null) return;
    meterState.service = meter;
    meterState.readyAt = new Date().toISOString();
    meterState.readyVia = via;
    appendDiag(contextPercentLogFile(), {
      side: 'server',
      event: 'token-meter-ready',
      via,
      injectRegistered: meterState.injectRegistered,
      injectFired: meterState.injectFired,
    });
  };

  /**
   * 现读一次服务：先 `ctx.get('tokenMeter')`（strict，只认 ACTIVE 提供方），再退回 `ctx.tokenMeter`。
   * 与 lib\handoff 的 tokenMeterNow 同一读法；这里多一步「拿到就记住」。
   * @param via 从哪儿读的（写进诊断）
   * @returns 服务实例 | null
   */
  const readTokenMeterNow = (via) => {
    let meter;
    try {
      meter = typeof ctx.get === 'function' ? ctx.get('tokenMeter') : undefined;
    } catch {
      meter = undefined;
    }
    if (!usableTokenMeter(meter)) {
      try {
        meter = ctx?.tokenMeter;
      } catch {
        meter = undefined;
      }
    }
    if (!usableTokenMeter(meter)) return null;
    rememberTokenMeter(meter, via);
    return meter;
  };

  // ② 先登记就绪回调（先登记，装载时那一次现读的日志里就能看到 injectRegistered:true）。
  if (typeof ctx.inject === 'function') {
    const captureWhenReady = (scoped) => {
      meterState.injectFired = true;
      const ready = typeof scoped?.get === 'function' ? scoped.get('tokenMeter') : scoped?.tokenMeter;
      if (!usableTokenMeter(ready)) {
        meterState.injectError = 'inject 回调已触发，但回调里仍取不到 tokenMeter';
        appendDiag(contextPercentLogFile(), {
          side: 'server',
          event: 'context-percent-skip',
          reason: 'inject-callback-empty',
          injectRegistered: meterState.injectRegistered,
        });
        return;
      }
      rememberTokenMeter(ready, 'inject');
    };
    try {
      ctx.inject(['tokenMeter'], captureWhenReady);
      meterState.injectRegistered = true;
    } catch (error) {
      meterState.injectError = error instanceof Error ? error.message : String(error);
      appendDiag(contextPercentLogFile(), {
        side: 'server',
        event: 'token-meter-inject-failed',
        err: meterState.injectError,
      });
    }
  }

  // ① 装载时再现场读一次：宿主已经把 tokenMeter 起好了就不会白等一次回调。
  readTokenMeterNow('startup');

  /**
   * P87/P89：本窗当前上下文占用（整数百分比）。只读：不触发交接、不写账本、不动会话。
   *
   * P89 两处修正：
   * ① 去掉「只有总控才给数」的门。设置面板只在 clickAction 回 'ask'（即本窗**不是**总控）时打开，
   *    而提示只画在面板里——旧写法在那儿恒为 null，提示永远不可能出现。这个数只用于面板里的一句话，
   *    员工窗仍然只读、开关仍然点不动，放宽的只是这个只读读数。
   * ② 拿不到不再静默 null：每一处 return null 都写一行 context-percent-skip，带 reason（哪一环断的）。
   *
   * 真形（宿主源码实测，见回执判据 2）：
   * - `ctx.get('sessions')` → SessionStore，`get(sessionId)` → Session（在册会话才有）；
   * - `ctx.get('tokenMeter')` → TokenMeter，`contextPressure(session)` →
   *   `{ pressureTokens?, contextWindow? }`（两字段都是 optional，缺了就不出现键）；
   * - 分母优先用同一个回包的 `contextWindow`，没有才退回 `session.requestContext()?.contextWindow`。
   *
   * P105 取数顺序：现读一次就绪捕获（meterState.service）→ 仍没有就再现场读一次 →
   * 服务可用就按 owner 口径问 contextPressure → 服务不可用或没给数，就用会话事件重放兜底
   * （contextPercentFromSession）→ 两路都拿不到才回 null，并把两路的原因都写进日志与回包。
   *
   * @param sessionId 会话 id（session- 开头，调用前已校验）
   * @param role 本窗角色；只写进日志便于定性，不再参与判定
   * @returns {{ percent: number|null, reason: string|null, source: string|null }}
   *          percent 有数时 reason 为 null；percent 为 null 时 reason 是机器可读的原因码，
   *          source 说明这个数是 tokenMeter 还是会话兜底算出来的。
   */
  const contextPercentNow = (sessionId, role) => {
    const skip = (reason, extra) => {
      appendDiag(contextPercentLogFile(), { side: 'server', event: 'context-percent-skip', reason, sessionId, role, ...extra });
      return { percent: null, reason, source: null };
    };
    let sessions;
    try {
      sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    } catch (error) {
      return skip('sessions-threw', { err: error instanceof Error ? error.message : String(error) });
    }
    if (sessions === undefined || sessions === null || typeof sessions.get !== 'function') {
      return skip('no-sessions-service');
    }
    let session;
    try {
      session = sessions.get(sessionId);
    } catch (error) {
      return skip('session-get-threw', { err: error instanceof Error ? error.message : String(error) });
    }
    if (session === undefined || session === null) return skip('no-session');
    // tokenMeter 服务：先用就绪捕获记住的那一份，没有才现场再抓一次（抓到也记住）
    let meter = meterState.service;
    if (!usableTokenMeter(meter)) meter = readTokenMeterNow('request');
    let meterReason = null;
    if (!usableTokenMeter(meter)) {
      meterReason = 'no-token-meter';
    } else {
      let pressure;
      try {
        pressure = meter.contextPressure(session);
      } catch (error) {
        meterReason = 'context-pressure-threw';
        appendDiag(contextPercentLogFile(), {
          side: 'server',
          event: 'context-pressure-threw',
          sessionId,
          role,
          err: error instanceof Error ? error.message : String(error),
        });
        pressure = undefined;
      }
      if (pressure !== undefined) {
        const pressureTokens = pressure === null ? Number.NaN : Number(pressure.pressureTokens);
        if (!Number.isFinite(pressureTokens) || pressureTokens <= 0) {
          // pressureTokens 要等本会话第一条带 usage 的 assistant 事件落账之后才有（宿主 projection 的 optional 槽）
          meterReason = 'no-pressure-tokens';
        } else {
          let contextWindow = pressure?.contextWindow === undefined ? Number.NaN : Number(pressure.contextWindow);
          let windowFrom = 'contextPressure';
          if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
            let request = null;
            try {
              request = typeof session.requestContext === 'function' ? session.requestContext() : null;
            } catch {
              request = null;
            }
            contextWindow = request === null || request === undefined ? Number.NaN : Number(request.contextWindow);
            windowFrom = 'requestContext';
          }
          if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
            meterReason = 'no-context-window';
          } else {
            const percent = contextPercentFrom(pressureTokens, contextWindow);
            if (percent === null) {
              meterReason = 'bad-value';
            } else {
              // 走通也留一行：真机刷新后一眼能对上「宿主显示的占用」与本插件算出的数
              appendDiag(contextPercentLogFile(), {
                side: 'server', event: 'context-percent', sessionId, role, pressureTokens, contextWindow, windowFrom, percent,
                source: CONTEXT_SOURCE_METER,
              });
              return { percent, reason: null, source: CONTEXT_SOURCE_METER };
            }
          }
        }
      }
    }
    // 兜底：tokenMeter 不可用或没给数时，用会话自己带的事件重放宿主的两个口径
    const fallback = contextPercentFromSession(session);
    if (fallback.percent !== null) {
      appendDiag(contextPercentLogFile(), {
        side: 'server',
        event: 'context-percent-fallback',
        sessionId,
        role,
        source: CONTEXT_SOURCE_LOG,
        reason: meterReason,
        pressureTokens: fallback.pressureTokens,
        contextWindow: fallback.contextWindow,
        windowFrom: fallback.windowFrom,
        percent: fallback.percent,
        injectRegistered: meterState.injectRegistered,
        injectFired: meterState.injectFired,
        injectError: meterState.injectError,
      });
      return { percent: fallback.percent, reason: null, source: CONTEXT_SOURCE_LOG };
    }
    // 两路都没数：日志与回包都带上两路各自的原因，界面上「读不到：<原因>」才不会只说半句
    return skip(meterReason ?? fallback.reason, {
      meterReason,
      fallbackReason: fallback.reason,
      injectRegistered: meterState.injectRegistered,
      injectFired: meterState.injectFired,
      injectError: meterState.injectError,
    });
  };

  /**
   * P87/P89：op=get 的回包补 contextPercent。
   * P105：再补 contextPercentReason（读不到时的原因码，界面翻成「读不到：<原因>」）
   * 与 contextPercentSource（tokenMeter / session-log），免得界面把兜底值当成宿主口径。
   * 与角色无关：面板里那句「当前约 N%」只在这一处读数上；不是总控时界面根本不显示面板，
   * 员工的只读态也不看这个键。
   */
  const withContextPercent = (value, sessionId) => {
    const reading = contextPercentNow(sessionId, value?.role);
    return {
      ...value,
      contextPercent: reading.percent,
      contextPercentReason: reading.reason,
      contextPercentSource: reading.source,
    };
  };

  /**
   * P138：队列现状（op=queue 与 op=get 的面板行共用这一处口径）。
   * running / queued / tickets 来自派活插件挂在 globalThis 上的那份进程内队列；
   * 那边没加载过（队列还没建）就回 0 / 0，limit 按设置文件、timeout 按缺省给全，界面不会算错。
   * 只读：不建文件、不写日志、不动任何队列状态。
   */
  const queueSnapshotNow = (preRead = null) => {
    const read = preRead !== null && typeof preRead === 'object' ? preRead : readSettings(settingsPaths.file, settingsPaths.log);
    const limit = read.capacity.effective;
    const fallback = { running: 0, queued: 0, limit, timeout: QUEUE_TIMEOUT_SECONDS, tickets: [] };
    let shared = null;
    try {
      shared = globalThis[QUEUE_GLOBAL_KEY];
    } catch {
      shared = null;
    }
    if (shared === null || typeof shared !== 'object' || typeof shared.snapshot !== 'function') return fallback;
    try {
      const snapshot = shared.snapshot();
      if (!isPlainObject(snapshot)) return fallback;
      const tickets = Array.isArray(snapshot.tickets) ? snapshot.tickets : [];
      return {
        running: Number.isInteger(snapshot.running) && snapshot.running >= 0 ? snapshot.running : 0,
        queued: Number.isInteger(snapshot.queued) && snapshot.queued >= 0 ? snapshot.queued : tickets.length,
        limit,
        timeout: Number.isFinite(snapshot.timeout) && snapshot.timeout >= 0 ? snapshot.timeout : QUEUE_TIMEOUT_SECONDS,
        tickets: tickets.map((item, index) => ({
          ticketId: typeof item?.ticketId === 'string' ? item.ticketId : `ticket-${index + 1}`,
          position: Number.isInteger(item?.position) ? item.position : index + 1,
          kind: typeof item?.kind === 'string' ? item.kind : 'new',
          title: typeof item?.title === 'string' ? item.title : '',
          waitedMs: Number.isFinite(item?.waitedMs) && item.waitedMs >= 0 ? item.waitedMs : 0,
          goalId: typeof item?.goalId === 'string' ? item.goalId : '',
          ...(typeof item?.requestId === 'string' && item.requestId !== '' ? { requestId: item.requestId } : {}),
          ...(typeof item?.stageId === 'string' && item.stageId !== '' ? { stageId: item.stageId } : {}),
        })),
      };
    } catch {
      return fallback;
    }
  };

  const handle = async (op, payload) => {    const request = payload !== null && typeof payload === 'object' ? payload : {};
    const sessionId = nonEmpty(request.sessionId);
    if (!SESSION_ID.test(sessionId)) {
      return fail('p9/bad-request', 'sessionId 必须是会话 id（session- 开头）。');
    }
    const cwd = cwdOf(ctx, sessionId);

    /**
     * P125：op=get 的回包在 withContextPercent 之上再补 models（宿主 llm 的模型目录）。
     * 目录读不到就是空数组，界面见空就禁用「员工默认模型 / 思考程度」两个下拉并写一句「读不到模型列表」。
     * 只挂在 get 上：写开关（op=set）与写设置（op=settings）不需要目录，别让写路径多等一次模型清单。
     */
    const withModels = async (value) => ({
      ...withContextPercent(value, sessionId),
      models: await modelCatalogOf(ctx),
      // P138：面板顶部那行「在跑 N / 排队 M（上限 L）」的数据就来自这里（也来自 op=queue）。
      queue: queueSnapshotNow(),
    });

    /**
     * P138：op=queue —— 只读的排队现状，回 { ok, running, queued, limit, timeout, tickets }。
     * 谁都能读（面板在普通窗也开着），一个字节都不写；sessionId 仍要是合法会话 id（与其它 op 同一把门）。
     */
    if (op === 'queue') {
      const read = readSettings(settingsPaths.file, settingsPaths.log);
      const snapshot = queueSnapshotNow(read);
      return {
        ok: true,
        running: snapshot.running,
        queued: snapshot.queued,
        limit: snapshot.limit,
        timeout: snapshot.timeout,
        tickets: snapshot.tickets,
        capacity: read.capacity,
        notice: read.capacity.notice,
      };
    }

    /**
     * P177：op=git-status —— 只读 Git 状态（不写设置、不写仓库、不改 hooks）。
     * 仅总控与接管设置路径可用：总控（按账本认，cwd 缺了也认）与已登记项目里的普通窗/未登记目录的
     * 接管面板都能读；员工窗一律 p9/read-only。关着只是「未启用」且零 git 进程（由 gitStatusProbe 保证）。
     */
    if (op === 'git-status') {
      const registry = readRegistry(registryFile);
      let project = null;
      let projectRoot = null;
      if (cwd !== null) {
        const hit = projectOf(registry, cwd);
        if (hit.project !== null) {
          project = hit.project;
          projectRoot = project['根'];
        } else {
          // 未登记目录：接管面板会先建档再接管，这里按 cwd 作为将来的工程根只读探测（不建档、不写任何文件）。
          projectRoot = cwd;
        }
      } else {
        project = orchestratorProjectOf(registry, sessionId);
        if (project === null) {
          return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），读不到 Git 状态。');
        }
        projectRoot = project['根'];
      }
      const identityGit = resolveWindowIdentity({
        registry,
        sessionId,
        cwd: cwd ?? undefined,
        headerPreset: presetOf(ctx, sessionId),
      });
      if (identityGit.role === 'employee') {
        return fail('p9/read-only', '员工窗只读「汇报」，不能读取 Git 管理状态；设置与仓库一个字节都没动。');
      }
      const readGitSettings = readSettings(settingsPaths.file, settingsPaths.log);
      const status = gitStatusProbe({ projectRoot, settings: readGitSettings.settings, runGit });
      // P182 / G-2：只读补上专用连接表是否存在（不创建记录），面板据此显示首次基线入口。
      if (status.state === 'ready' && project !== null) {
        const recordRead = readRecord(path.join(path.dirname(project['账本']), 'Git记录.json'));
        if (recordRead.ok && recordRead.exists) {
          status.initialized = true;
          status.baseline = recordRead.record.baseline ?? null;
          status.stages = Object.entries(recordRead.record.stages ?? {}).map(([stageId, entry]) => ({
            stageId, status: entry?.status ?? null, acceptedCommit: entry?.acceptedCommit ?? null,
          }));
        } else if (!recordRead.ok) {
          status.initialized = false;
          status.recordError = recordRead.message;
        } else {
          status.initialized = false;
        }
      }
      return { ok: true, value: status };
    }

    /**
     * P177 补充：op=git-scan —— 只读检测工程内可纳管的候选目录（不写设置、不跑 Git 写命令、不碰仓库）。
     * 身份与错误口径同 op=git-status：总控（含 cwd 缺失凭账本）与普通窗/未登记目录可读，员工窗一律 p9/read-only。
     */
    if (op === 'git-scan') {
      const registry = readRegistry(registryFile);
      let projectRoot = null;
      if (cwd !== null) {
        const hit = projectOf(registry, cwd);
        projectRoot = hit.project !== null ? hit.project['根'] : cwd;
      } else {
        const project = orchestratorProjectOf(registry, sessionId);
        if (project === null) {
          return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），无法检测候选目录。');
        }
        projectRoot = project['根'];
      }
      const identityScan = resolveWindowIdentity({
        registry,
        sessionId,
        cwd: cwd ?? undefined,
        headerPreset: presetOf(ctx, sessionId),
      });
      if (identityScan.role === 'employee') {
        return fail('p9/read-only', '员工窗只读「汇报」，不能扫描 Git 待纳管目录；设置与仓库一个字节都没动。');
      }
      const scan = scanGitCandidates({ projectRoot, runGit });
      if (scan.ok !== true) return fail('p9/git-scan-failed', scan.message || '检测候选目录失败。');
      return { ok: true, value: scan };
    }

    /**
     * P182：首次初始化/基线预览（只读）。P202 起由常驻设置页在确认前先看清单，不写仓库、不写记录。
     */
    if (op === 'git-baseline-preview') {
      const registry = readRegistry(registryFile);
      let project = null;
      let projectRoot = null;
      if (cwd !== null) {
        const hit = projectOf(registry, cwd);
        if (hit.project !== null) {
          project = hit.project;
          projectRoot = project['根'];
        } else {
          return fail('p9/not_registered', `这个目录没登记：cwd=${cwd}；不能预览 Git 初始化或首次基线。`);
        }
      } else {
        project = orchestratorProjectOf(registry, sessionId);
        if (project === null) return fail('p9/no-cwd', '拿不到本会话的工作目录，不能预览 Git 初始化或首次基线。');
        projectRoot = project['根'];
      }
      const identityPreview = resolveWindowIdentity({
        registry,
        sessionId,
        cwd: cwd ?? undefined,
        headerPreset: presetOf(ctx, sessionId),
      });
      if (identityPreview.role === 'employee') {
        return fail('p9/read-only', '员工窗不能预览或执行 Git 初始化与首次基线。');
      }
      const readGit = readSettings(settingsPaths.file, settingsPaths.log);
      if (readGit.settings.gitEnabled !== true) {
        return fail('p9/git-disabled', 'Git 管理未启用：请先勾选启用、填写受管目录并通过校验。');
      }
      const proxy = {
        project: { root: projectRoot, ledger: project['账本'] },
        recordFile: path.join(path.dirname(project['账本']), 'Git记录.json'),
        settings: { gitEnabled: true, gitManagedPaths: readGit.settings.gitManagedPaths, gitMode: 'acceptance', gitAutoPush: false },
      };
      const plan = baselinePreview(proxy, { run: runGit });
      if (!plan.ok) return fail('p9/git-baseline-preview-failed', plan.message);
      return { ok: true, value: plan };
    }

    /**
     * P182：执行初始化/首次基线。必须当前总控 + Git 已启用 + confirm===true；
     * 已有仓库受管改动还必须 includeDirty===true。未确认不执行 init/commit/写记录。
     */
    if (op === 'git-baseline') {
      if (cwd === null) return fail('p9/no-cwd', '拿不到本会话工作目录，Git 初始化/首次基线一个字节都没写。');
      const registry = readRegistry(registryFile);
      const hit = projectOf(registry, cwd);
      if (hit.project === null) return fail('p9/not_registered', `这个目录没登记：cwd=${cwd}；Git 初始化/首次基线一个字节都没写。`);
      const project = hit.project;
      const holder = readOrchestrator(project['账本']);
      if (holder === '' || holder !== sessionId) {
        return fail('p9/not_orchestrator', `只有本项目账本登记的总控可以初始化仓库或记首次基线（账本当前总控=${holder === '' ? '（空）' : holder}）；一个字节都没写。`);
      }
      if (request.confirm !== true) return fail('p9/confirm-required', '未获得明确二次确认（confirm 必须为 true）：没有初始化、没有提交、没有写记录。');
      const readGit = readSettings(settingsPaths.file, settingsPaths.log);
      if (readGit.settings.gitEnabled !== true) return fail('p9/git-disabled', 'Git 管理未启用：没有初始化、没有提交、没有写记录。');
      if (readGit.settings.gitAutoPush === true || readGit.settings.gitMode !== 'acceptance') {
        return fail('p9/git-invalid', '第一版只支持 acceptance 且永不自动推送；没有执行任何 Git 写命令。');
      }
      const proxy = {
        project: { root: project['根'], ledger: project['账本'] },
        recordFile: path.join(path.dirname(project['账本']), 'Git记录.json'),
        settings: { gitEnabled: true, gitManagedPaths: readGit.settings.gitManagedPaths, gitMode: 'acceptance', gitAutoPush: false },
      };
      const result = initializeBaseline(proxy, { confirm: true, includeDirty: request.includeDirty === true }, { run: runGit });
      if (!result.ok) return fail('p9/git-baseline-failed', result.message || '首次基线失败。');
      return { ok: true, value: result };
    }

    if (op === 'takeover') {
      const context = {
        registryFile, pythonScript: pythonScriptNow(), pythonExe, settingsPaths,
        sessionPreset: presetOf(ctx, sessionId),
        contractSource: CONTRACT_BASELINE_PATH,
        readinessScript: nonEmpty(config?.readinessScript),
        packageRoot: nonEmpty(config?.packageRoot),
        log: (event, extra) => appendDiag(handoffCardLogFile(), { event, ...(extra ?? {}) }),
      };
      const taken = takeover(context, sessionId, cwd, request.confirm);
      if (taken.ok !== true) return taken;
      // 投递异步：不阻塞接管回包；失败只记日志、不循环重试。
      if (taken.value?.handoffCard?.shouldDeliver === true && typeof taken.value.handoffCard.text === 'string') {
        void deliverHandoffCard({
          ctx, sessionId, text: taken.value.handoffCard.text,
          logger: ctx?.logger, logFile: handoffCardLogFile(),
        }).catch(() => {});
      }
      // P71：接管成功、账本 总控.sessionId 已写成当前会话之后，把本会话置顶（已归档就先解除归档再置顶）。
      // 置顶失败只写进回包的 workspace 字段，不改接管结果：账本已经写成，身份不靠界面顺序。
      const workspace = await pinAfterTakeover(sessionId);
      // 宿主 44：接管过来的窗可能是从「未分组」点进来的，接管成功后把它挂进本项目工作区。
      let membership = { ok: false, attached: false, error: 'no_project' };
      try {
        const hit = cwd === null ? { project: null } : projectOf(readRegistry(registryFile), cwd);
        if (hit.project !== null) {
          membership = await attachOrchestratorToWorkspace(workspaceRegistryNow(), hit.project['根'], sessionId);
        }
      } catch (error) {
        membership = { ok: false, attached: false, error: error instanceof Error ? error.message : String(error) };
      }
      return { ok: true, value: { ...taken.value, workspace, membership } };
    }

    if (op === 'release') {
      // 只要 registryFile 与设置路径：交出总控不建档、不跑 记账.py
      return release({ registryFile, settingsPaths, sessionPreset: presetOf(ctx, sessionId) }, sessionId, cwd, request.confirm);
    }

    if (op === 'settings') {
      // P202：设置全机一份，设置页对所有窗口可见；写入口按「本项目非员工窗」判定：
      // 总控窗与命中本项目的普通窗都能保存，员工窗（账本 环节[].员工窗口 或有效继承）只读。
      // 拒绝路径一律不碰文件：没 cwd / 没登记 / 员工窗 / 参数不对 / 模型不可用，设置一个字节都不写。
      if (cwd === null) {
        return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），设置一个字节都没写。');
      }
      const registry = readRegistry(registryFile);
      const hit = projectOf(registry, cwd);
      if (hit.project === null) {
        return fail('p9/not_registered', `这个目录没登记：cwd=${cwd}；没有可归属的项目，设置一个字节都没写。`);
      }
      const project = hit.project;
      const identitySettings = resolveWindowIdentity({
        registry,
        sessionId,
        cwd,
        headerPreset: presetOf(ctx, sessionId),
      });
      const role = identitySettings.role;
      if (role === 'employee') {
        return fail(
          'p9/read-only',
          '员工窗只读：设置页只能查看，不能修改设置；本次设置一个字节都没写。',
        );
      }
      if (role !== 'orchestrator' && role !== 'normal') {
        return fail('p9/not_registered', '这个窗口不属于已登记项目的可写范围，设置一个字节都没写。');
      }
      const patch = request.settings;
      const given = isPlainObject(patch) ? patch : {};
      const capacityTouched = request.capacityTouched;
      if (capacityTouched !== undefined && typeof capacityTouched !== 'boolean') {
        return fail('p9/bad-request', 'capacityTouched 必须是布尔值；设置一个字节都没写。');
      }
      if (request.confirmCorrupt !== undefined && typeof request.confirmCorrupt !== 'boolean') {
        return fail('p9/bad-request', 'confirmCorrupt 必须是布尔值；设置一个字节都没写。');
      }
      if (Object.prototype.hasOwnProperty.call(given, CAPACITY_VERSION_KEY)) {
        return fail('p9/bad-request', 'capacityVersion 由服务端生成，不接受客户端指定；设置一个字节都没写。');
      }
      // 至少带一个认识的键：除阈值与上限外都要布尔，阈值/上限给了任何值都算（阈值的非法值由 writeSettings 归整成 0，
      // 上限的非法值下面直接拒）；P125：三个模型键是字符串，空串也算「传进来」（那就是「跟宿主默认」= 清空）。
      // P177：Git 四键只要带了任何值就算「传进来」——非法值由 writeSettings 给出具体原因并拒绝，不会被静默忽略。
      const touched = SETTINGS_KEYS.some(key => (key === HANDOFF_PERCENT_KEY || key === RUNNING_WINDOWS_KEY
        || GIT_SETTINGS_KEYS.includes(key)
        ? given[key] !== undefined
        : typeof given[key] === 'boolean'))
        || MODEL_DEFAULT_KEYS.some(key => given[key] !== undefined);
      if (!touched) {
        return fail('p9/bad-request', `settings 要是对象，至少带 hideWorkerRows / fullAutopilot / notifyOnWorkerIdle / allowParallelDispatch / allowWorkerSkills 的布尔值、handoffAtContextPercent 的阈值、maxRunningWindows 的 1–8 整数、gitEnabled 的布尔值、gitManagedPaths 的字符串数组、gitMode 的 "acceptance"、gitAutoPush 的 false，或 defaultProvider / defaultModel / defaultReasoningEffort 的字符串。`);
      }
      // P301：容量 writing 只认 1–8 的整数；越界、布尔、字符串、小数当场拒，一个字节都不写。
      if (given[RUNNING_WINDOWS_KEY] !== undefined && !isCapacityValue(given[RUNNING_WINDOWS_KEY])) {
        return fail(
          'p9/bad-request',
          `maxRunningWindows 要在 ${CAPACITY_MIN}–${CAPACITY_MAX} 之间的整数，收到 ${JSON.stringify(given[RUNNING_WINDOWS_KEY])}；设置一个字节都没写。`,
        );
      }
      // P202：模型三项与界面同一把尺。空串 = 跟宿主默认；要指定就 provider 与 model 成对，且必须在当前模型目录里。
      // 目录读不到时只允许原样带回已保存的那一组，不能趁读不到目录时写成任意模型。
      const givenDefaults = modelDefaultsOf(given);
      const modelTouched = MODEL_DEFAULT_KEYS.some(key => given[key] !== undefined);
      if (modelTouched) {
        const { provider, model, reasoningEffort } = givenDefaults;
        if ((provider === '') !== (model === '')) {
          return fail('p9/bad-request', '员工默认模型要 provider 与 model 成对指定，或两项都留空跟宿主默认；设置一个字节都没写。');
        }
        if (model !== '') {
          const catalog = await modelCatalogOf(ctx);
          if (catalog.length === 0) {
            const currentDefaults = readSettings(settingsPaths.file, settingsPaths.log).modelDefaults;
            if (provider !== currentDefaults.provider || model !== currentDefaults.model) {
              return fail('p9/bad-request', '读不到当前可用模型列表，不能把员工默认模型改成未核实的值；设置一个字节都没写。');
            }
          } else {
            const hitModel = catalog.find(item => item.provider === provider && item.model === model);
            if (hitModel === undefined) {
              return fail('p9/bad-request', `员工默认模型 ${provider} / ${model} 不在当前可用模型目录中；设置一个字节都没写。`);
            }
            if (reasoningEffort !== '') {
              const efforts = Array.isArray(hitModel.reasoningEfforts) && hitModel.reasoningEfforts.length > 0
                ? hitModel.reasoningEfforts
                : [...MODEL_EFFORT_FALLBACK];
              if (!efforts.includes(reasoningEffort)) {
                return fail('p9/bad-request', `思考程度 ${reasoningEffort} 不适用于模型 ${provider} / ${model}；设置一个字节都没写。`);
              }
            }
          }
        } else if (reasoningEffort !== '') {
          return fail('p9/bad-request', '没指定员工默认模型时不能单独指定思考程度；设置一个字节都没写。');
        }
      }
      let after;
      try {
        // P177：Git 管理的受管路径按本工程根校验；启用时只跑只读 git 查询，失败不落盘。
        const writeOptions = { projectRoot: project['根'], runGit };
        if (capacityTouched !== undefined) writeOptions.capacityTouched = capacityTouched;
        if (request.confirmCorrupt === true) writeOptions.confirmCorrupt = true;
        writeSettings(settingsPaths.file, given, writeOptions);
        after = readSettings(settingsPaths.file, settingsPaths.log);
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code.startsWith('p9/') ? error.code : 'p9/settings-write-failed';
        const message = error instanceof Error ? error.message : String(error);
        if (code !== 'p9/settings-write-failed') return fail(code, `${message}设置一个字节都没写。`);
        return fail(
          'p9/settings-write-failed',
          `${message}；设置没变。`,
        );
      }
      // P302：仅在 writeSettings 成功并回读成功后发同进程设置保存事件；失败路径不发布、不改工具可见性。
      publishServerSettingsChanged({
        file: settingsPaths.file,
        settings: after.settings,
        capacity: after.capacity,
        corrupt: after.corrupt,
      });
      const status = statusSummaryOf(path.join(path.dirname(project['账本']), '简报.md'));
      return {
        ok: true,
        value: {
          ...describe({ registry, project, exact: hit.exact, settingsPaths }, sessionId, cwd, presetOf(ctx, sessionId)),
          settings: after.settings,
          capacity: after.capacity,
          notice: after.capacity.notice,
          corrupt: after.corrupt,
          line: takeoverLine(project, project['账本'], after.settings, status),
        },
      };
    }

    if (op === 'get' || op === 'set') {
      if (cwd === null) {
        // get 不依赖 cwd：身份只看账本（总控.sessionId），拿不到 cwd 也能认出本窗是不是总控。
        // 命中就用那条项目，照常回 role/enabled/target，exact 视为 true（不建档、不写账本）。
        if (op === 'get') {
          const registry = readRegistry(registryFile);
          const byLedger = orchestratorProjectOf(registry, sessionId);
          if (byLedger !== null) {
            return {
              ok: true,
              value: await withModels({
                ...describe({ registry, project: byLedger, exact: true, settingsPaths }, sessionId, null, presetOf(ctx, sessionId)),
                recognizedBy: 'ledger',
              }),
            };
          }
          // 拿不到 cwd 也可能认得出是员工窗：环节.员工窗口 是全局名单，扫一遍就能落 employee。
          const windows = employeeWindowProjects(registry, sessionId);
          if (windows.length > 0) {
            return {
              ok: true,
              value: await withModels({
                ...describe({ registry, project: windows[0], exact: true, settingsPaths }, sessionId, null, presetOf(ctx, sessionId)),
                recognizedBy: 'ledger-employee',
              }),
            };
          }
        }
        return fail('p9/no-cwd', '拿不到本会话的工作目录（sessions 服务里没有会话头 cwd），读不到该用哪份 指挥开关.json。');
      }
      const registry = readRegistry(registryFile);
      const hit = projectOf(registry, cwd);
      if (hit.project === null) {
        // 未登记：不回落任何本机固定路径。get 仍回一份可点的状态（点开关就建档并接管），set 直接拒。
        if (op === 'set') {
          return fail(
            'p9/not_registered',
            `这个目录没登记：cwd=${cwd}；登记表 ${registryFile} 里没有命中条目，没有可写的 指挥开关.json。点开关会为它建档并接管。`,
          );
        }
        return {
          ok: true,
          value: await withModels({
            ...describe({ registry, project: null, exact: false, settingsPaths }, sessionId, cwd, presetOf(ctx, sessionId)),
            notRegistered: true,
            notice: `这个目录没登记（cwd=${cwd}）；点开关就会为它建档并接管。`,
          }),
        };
      }
      const context = { registry, project: hit.project, exact: hit.exact, settingsPaths };
      if (op === 'get') return { ok: true, value: await withModels(describe(context, sessionId, cwd, presetOf(ctx, sessionId))) };
      if (typeof request.enabled !== 'boolean') {
        return fail('p9/bad-request', 'enabled 必须是布尔值。');
      }
      if (describe(context, sessionId, cwd, presetOf(ctx, sessionId)).role === 'employee') {
        return fail('p9/read-only', '员工窗只读「汇报」，不能改指挥开关。');
      }
      try {
        setSessionEnabled(switchFileOf(hit.project), sessionId, request.enabled);
      } catch (error) {
        return fail('p9/write-failed', `写 指挥开关.json 失败：${error instanceof Error ? error.message : String(error)}`);
      }
      return { ok: true, value: describe(context, sessionId, cwd, presetOf(ctx, sessionId)) };
    }
    return fail('p9/unknown-op', `未知操作：${String(op)}`);
  };

  const dispose = ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let envelope;
      try {
        envelope = await request.json();
      } catch {
        return json(400, { error: 'invalid json' });
      }
      const rpcId = typeof envelope?.rpcId === 'string' ? envelope.rpcId : '';
      const payload = envelope?.payload;
      const op = payload !== null && typeof payload === 'object' ? payload.op : undefined;
      const result = await handle(op, payload);
      return json(200, { type: 'server-response', rpcId, result });
    },
  });
  ctx.effect(() => dispose, 'p9-input-switch: /api/p9-switch route');

  /**
   * 只读：员工窗名单（GET /api/p9-worker-sessions）。
   * - 名单 = **全机一份**：登记表里每个工程账本的 `环节[].员工窗口` 并集（去重、按首次出现顺序），
   *   再减去所有账本的 `总控.sessionId`——P152 起不再按「当前会话 cwd 命中的那个工程」只读一本账：
   *   设置 `hideWorkerRows` 是全机一份，换会话、换工作区不该让名单缩小（口径见 allWorkerIds）；
   * - `?sessionId=` 客户端照旧会带，这里收下但**不再用来定名单**（换会话不换真相源）；
   * - 单本账读不到（不存在 / 坏 JSON）只跳过它，其余工程照常出名单；登记表整体读不到才回空名单 + notice；
   * - P118：另回一份 `groups: { "<工作区 id>": 该组被藏的员工窗数 }`——折叠时没渲染的那批员工窗
   *   也要从「展开其余 N 个会话」里扣掉，所以计数只能在服务端按工作区归属先算好，不能靠页面数。
   *   数据 = 上面那份名单 ∩ `<DSH_HOME>\storages\workspace.json` 的会话归属；工作区文件读不到就回 `{}`
   *   （客户端见空对象退回 P117 的已渲染行口径），不报错、不留诊断；
   * - P155：名单再用会话自己的 `agentPreset` 过一道（P317 起与共享 isEmployeePreset 一致：只留 worker* 与 explorer；见 sessionIdentity）。
   *   `sources.读不到身份` = 这一轮有几条候选因读不到身份被放行、没藏；`sources.非员工` = 有身份
   *   但不是员工预设的候选条数。groups 跟着过滤后的名单走，组头计数与藏掉的条数对得上；
   * - `sources.账本` = 这一轮读到几本账（读不到的跳过、不计数）；
   * - 一个字节都不写：只 readRegistry / readJson / statSync / readSync（账本与会话头都按
   *   「路径 + mtime + size」缓存，没变不重读）；
   * - 回包形状：{ ok, ids, count, groups, sources:{账本, 读不到身份, 非员工}, generatedAt }
   *   （老客户端只吃 ids / count / groups，多出来的字段不影响它）。
   * 非 GET/HEAD 一律 405（和宿主 file-upload 路由同一写法：路由声明收下这些方法，处理函数自己拒）。
   */
  const workerSessions = (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
    }
    const generatedAt = new Date().toISOString();
    const registry = readRegistry(registryFile);
    if (registry['项目'].length === 0) {
      return json(200, {
        ok: true, ids: [], count: 0, groups: {}, sources: { 账本: 0, 读不到身份: 0, 非员工: 0 }, generatedAt, notice: '登记表里没有项目，读不到账本。',
      });
    }
    const home = dshHome();
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    const { ids, entries, unreadable, nonWorker } = allWorkerIds(registry, id => sessionIdentity(id, sessions, home));
    const groups = workerGroupCounts(ids, workspaceOwners(home));
    return json(200, {
      ok: true,
      ids,
      count: ids.length,
      groups,
      sources: { 账本: entries, 读不到身份: unreadable, 非员工: nonWorker },
      generatedAt,
    });
  };

  /**
   * P74：隐藏体检自报入口（POST /api/p9-hide-report）。
   * - 只接受 POST；其余方法 405 + allow: POST（路由声明收下全部方法，方法本身由处理函数判，
   *   否则非 POST 会掉回共享通道的 404）；
   * - 正文原样落一行 JSON（补 receivedAt）；坏正文也落一行，带 error 与截断后的 raw，便于总控定性；
   * - 日志路径按 DSH_HOME 现算：<DSH_HOME>\logs\侧栏隐藏.jsonl，目录不存在就建；
   * - 写日志失败仍回 200（页面侧只关心自己有没有发出去），回包带 ok:false 与原因。
   */
  const hideReport = async (request) => {
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } });
    }
    const receivedAt = new Date().toISOString();
    let raw = '';
    try {
      raw = await request.text();
    } catch {
      raw = '';
    }
    let record;
    try {
      const body = raw === '' ? null : JSON.parse(raw);
      record = body !== null && typeof body === 'object' && !Array.isArray(body)
        ? { receivedAt, ...body }
        : { receivedAt, error: 'body 不是 JSON 对象', raw: raw.slice(0, 2000) };
    } catch (error) {
      record = {
        receivedAt,
        error: `body 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        raw: raw.slice(0, 2000),
      };
    }
    const file = path.join(dshHome(), 'logs', HIDE_REPORT_LOG);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
    } catch (error) {
      return json(200, { ok: false, error: `写日志失败：${error instanceof Error ? error.message : String(error)}` });
    }
    return json(200, { ok: true, file });
  };

  /**
   * P89：收工提醒的浏览器半侧诊断自报（POST /api/p9-idle-diag）。
   * - 只接受 POST；其余方法 405 + allow: POST；
   * - 正文按白名单收字段（enabled / fetchStatus / lastSeq / items / primed / 已弹条数 / visible / queued /
   *   dropped / err / url），补 side='client' 与 receivedAt，append 到 %DSH_HOME%\logs\收工提醒.jsonl；
   * - 坏正文也落一行（带 error 与截断后的 raw），便于总控定性；
   * - 写日志失败仍回 200（页面只关心自己有没有发出去），回包带 ok:false 与原因。
   * 这条路由与 /api/p9-hide-report 同一挂载门槛：宿主给了 webServer 才挂。
   */
  const idleDiag = async (request) => {
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } });
    }
    const receivedAt = new Date().toISOString();
    let raw = '';
    try {
      raw = await request.text();
    } catch {
      raw = '';
    }
    let record;
    try {
      const body = raw === '' ? null : JSON.parse(raw);
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        record = { receivedAt, side: 'client', error: 'body 不是 JSON 对象', raw: raw.slice(0, 2000) };
      } else {
        const count = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
        record = {
          receivedAt,
          side: 'client',
          // 发单点名的五样：enabled / fetchStatus / lastSeq / items / primed，另加「已弹条数」
          enabled: body.enabled === true,
          fetchStatus: count(body.fetchStatus),
          lastSeq: count(body.lastSeq),
          items: count(body.items),
          primed: body.primed === true,
          shownCount: count(body.shownCount),
          visible: count(body.visible),
          queued: count(body.queued),
          dropped: count(body.dropped),
          err: typeof body.err === 'string' && body.err !== '' ? body.err : null,
          url: typeof body.url === 'string' ? body.url : '',
          at: typeof body.at === 'string' ? body.at : '',
        };
      }
    } catch (error) {
      record = {
        receivedAt,
        side: 'client',
        error: `body 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
        raw: raw.slice(0, 2000),
      };
    }
    const file = idleDiagLogFile();
    if (!appendDiag(file, record)) {
      return json(200, { ok: false, error: `写诊断失败：${file}` });
    }
    return json(200, { ok: true, file });
  };

  /**
   * P108：三条附加路由的挂载时机与 lib\dispatch 拉平（照 dispatch\index.js 修 webServer 的写法）。
   *
   * 旧写法是「apply 这一刻 ctx.get('webServer') 的快照」：本插件的 inject 只有 connection，
   * apply 可能早于 webServer 变成 ACTIVE——那时 get() 一定回 undefined（cordis 的 get(name, strict=true)
   * 只返回提供方 fiber 已 ACTIVE 的实现），三条路由整块跳过、只落一句没人看的 console.warn，
   * 于是 /api/p9-worker-sessions、/api/p9-hide-report、/api/p9-idle-diag 在真机上静默 404。
   *
   * 改成 cordis 的就绪契约：ctx.inject(['webServer','connection'], …)——两个服务 ACTIVE 之后才跑这段，
   * 一次注册，不重试、不加延时；拿不到 connection.fetch.register 时写一行 route-skip 诊断，不再静默。
   * 没有 webServer 的环境（例如只给了 connection.fetch 桩的单测）仍然一条额外路由都不注册：
   * 依赖不到就不会跑这段回调。
   */
  const registerExtraRoutes = (ready) => {
    const log = (event, extra) => appendDiag(idleDiagLogFile(), { side: 'server', event, ...extra });
    const paths = [WORKER_ROUTE_PATH, HIDE_REPORT_ROUTE_PATH, IDLE_DIAG_ROUTE_PATH].join('、');
    try {
      const connection = ready?.get?.('connection') ?? ready?.connection ?? ctx.connection;
      const register = connection?.fetch?.register;
      if (typeof register !== 'function') {
        const reason = 'no-connection-fetch-register';
        console.warn(`[p9-input-switch] 取不到 connection.fetch.register，跳过 ${paths} 路由（${reason}）`);
        log('route-skip', { reason, paths });
        return;
      }
      const disposeWorkers = register({
        path: WORKER_ROUTE_PATH,
        // 七种方法都声明下来，方法本身由处理函数判：非 GET/HEAD 得到 405，而不是掉回共享通道的 404。
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        requestBody: 'buffered',
        fetch: workerSessions,
      });
      ctx.effect(() => disposeWorkers, 'p9-input-switch: /api/p9-worker-sessions route');

      // P74：体检自报路由与名单路由同一挂载条件。
      const disposeReport = register({
        path: HIDE_REPORT_ROUTE_PATH,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        requestBody: 'buffered',
        fetch: hideReport,
      });
      ctx.effect(() => disposeReport, 'p9-input-switch: /api/p9-hide-report route');

      // P89：收工提醒的客户端诊断自报口，与上面两条同一门槛。
      const disposeIdleDiag = register({
        path: IDLE_DIAG_ROUTE_PATH,
        methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        requestBody: 'buffered',
        fetch: idleDiag,
      });
      ctx.effect(() => disposeIdleDiag, 'p9-input-switch: /api/p9-idle-diag route');
      log('route-registered', { paths });
    } catch (error) {
      // 挂不上只影响这三条附加路由，不影响 /api/p9-switch 主路：留一行诊断，绝不抛进宿主启动流程。
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[p9-input-switch] 挂 ${paths} 路由失败：${reason}`);
      log('route-skip', { reason, paths });
    }
  };

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer', 'connection'], registerExtraRoutes);
  } else {
    // 只给了裸 ctx 的老式单测（没有 cordis 的 inject）：沿用老门槛判一次，
    // 没有 webServer 就一条额外路由都不注册，也不写任何诊断（那不是真机的形状）。
    const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
    if (webServer !== undefined) registerExtraRoutes(ctx);
  }

  // P151：给每扇窗注册「本机设置」系统提示段（只有总控有文字，员工窗/商讨窗/子代理回空串）。
  // 拿不到 systemPrompt 服务或宿主没有 ctx.on 时静默跳过，不影响开关、看板、派单。
  registerSettingsSection(ctx, { registryFile, settingsPaths });

  // P160/P211：给每扇窗注册「要求与口径｜核心块」系统提示段。要求来自项目账本同级的 要求.json，
  // 缺失 / 空表 / 无生效要求都不出段；P211 起迁完且合法时按窗口受众只读短规则注入，未迁完回退旧总控路径。
  registerRequirementsSection(ctx, { registryFile, settingsPaths });

  // P245：给每扇窗注册插件适配短提示段（只有总控在项目未登记/契约不一致时出字，其余回空串）。
  registerAdapterSection(ctx, { registryFile, settingsPaths });

  // P73：启动即置顶总控。不 await：置顶只是界面顺序，失败只日志，不能挡住插件激活。
  void pinOrchestratorAtStartup();
}
