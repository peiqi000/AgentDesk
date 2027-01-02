/**
 * 指挥守卫：唯一发送工具 dispatch 与交接 handoff 共用的准入判断与开关读写。
 *
 * 次序固定，不能换：
 *   ⓪ 项目登记表：读 <DSH_HOME>\storages\指挥项目.json；文件不存在或坏掉 = 没登记任何项目 → not_registered，全拒
 *   ① 总开关：<控制账本目录>\指挥总开关.json，兼容旧的 桥接开关.json（两个都读，任一 enabled:false 即全拒）
 *   ② 已删（P43）：过去这里按 指挥开关.json 判「本会话开没开」。身份只看账本，
 *      指挥开关.json 只留 UI 状态与「继承」记录，不再参与准入。
 *   ③ cwd 不命中任何已登记项目（按最长前缀）→ not_registered，错误信息列出当前 cwd 与已登记的根
 *   ④ 总控身份（P43 的放行条件）：账本.总控.sessionId === 本会话；账本不存在 / 读不出来 → not_registered。
 *      账本里没有总控（总控.sessionId 为 null / 空）→ 三件工具一律 not_orchestrator，
 *      文案「这个工程还没有总控；点输入框上的指挥开关接管后再派活。」接管只走输入框开关（/api/p9-switch），
 *      任何窗口都不能靠调一次工具把自己登记成总控；有总控而调用方不是它 → not_orchestrator
 *   ④.5 dispatch 的批量目标目录（P34）：targets[] 里 kind:'new' 且显式带 cwd 的目标，任一不命中已登记的根
 *      → 整批拒，not_registered，开头一句与 ③ 逐字相同，再写明目标序号、目标 cwd 与已登记的根；账本与开关不动；
 *      kind:'session' 目标不参与，kind:'new' 没传 cwd / 空串 → 放行；
 *      targets 不是数组或为空 → 交给后面的参数校验，这一关不抛异常
 *   ⑤ dispatch 分向放行：总控可投 new / session / 混合批；在册员工/只读探查（账本 环节[].员工窗口
 *      登记了本窗，或会话头的 agentPreset=worker）只能投恰好一项 kind:'session'，且必须发回当前项目总控。
 *      P212：员工的 sessionId 只校验调用形状，不再决定收件人；项目归属与当前总控统一由
 *      resolveReceiptRoute() 每次现读账本解析，与员工窗收工自动回执共用。普通窗、商讨窗、未登记会话全拒；
 *      任何拒绝都在写日志之外零副作用。总控点名任意会话的行为不经过这条员工回执解析。
 *   ⑥ handoff 的 confirm 不是逐字「交接」：缺参 → need_confirm，给了不对 → confirm_mismatch
 *
 * 控制账本目录 = 登记表「默认」项目的那条账本所在目录（找不到就用第一条）。总开关文件都在这里。
 * 具体项目的账本由 cwd 命中的那条决定。
 * 调用方身份一律「总控优先」：先比本项目账本的 总控.sessionId，再判是否在「继承」里。
 * 员工窗写盘范围（P101）也不在本文件的主判断里：由调用方在 tools/pre-execute 用 employeeWriteViolation 判，
 * 那里只挡 账本\ 下的数据文件与别人的环节目录，账本\ 下的 *.py 是产品代码，放行（P108 / D118）。
 * G20（员工窗拒建 任务记录.md）不在本文件的主判断里：由调用方在 tools/pre-execute 用 employeeMemoryViolation 判。
 *
 * 拿不到 sessionId 时降级：放行并记 guard:"unknown"；这一降级不越过 ④——账本里没有总控时照样拒。
 * 每条日志都记调用方（fromSessionId），成功与拒绝一视同仁。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  controlProject,
  dshHome,
  defaultRegistryFile,
  employeeWindowIds,
  isInsidePath,
  matchProject,
  nonEmpty,
  normalizePath,
  readJsonFile,
  readOrchestrator as readOrchestratorRaw,
  readRegistry,
} from '../common/project-context.js';
import {
  WRITE_ERROR_CODES,
  employeeWindowIdsOf,
  isDiscussPlanDocumentPath,
  orchestratorOfLedger,
  protectedPathReason,
  resolveWindowIdentity,
  stageDirNameOf,
  validateWritePaths,
} from '../common/window-identity.js';
import { requirementGuardViolation } from '../switch/requirements-section.js';

export {
  controlProject,
  dshHome,
  defaultRegistryFile,
  matchProject,
  nonEmpty,
  normalizePath,
  readJsonFile,
  readRegistry,
};

/** 错误名：被本守卫拦下时用。 */
const GUARD_NAME = 'DispatchGuard';

/** 项目登记表：多项目的工程根与账本。守卫不再写死任何工程根。 */
export const DEFAULT_REGISTRY_FILE = defaultRegistryFile();

/** 只有这个工具要求调用方必为总控；dispatch 分向放行，由专门的员工回执守卫约束。 */
export const ORCHESTRATOR_TOOLS = Object.freeze(new Set(['handoff']));

/** 原子写 JSON：先写 .tmp，再 rename 覆盖。 */
export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 带时区偏移的 ISO 时间：2026-12-03T17:05:00+08:00（不用 Z）。 */
export function isoLocal(date) {
  const pad = value => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** 控制目录下的三个开关文件；没有项目时全为 null。 */
export function controlFiles(registry) {
  const project = controlProject(registry);
  if (project === null) return { switchFile: null, masterSwitchFile: null, legacyMasterSwitchFile: null };
  const dir = path.dirname(project['账本']);
  return {
    switchFile: path.join(dir, '指挥开关.json'),
    masterSwitchFile: path.join(dir, '指挥总开关.json'),
    legacyMasterSwitchFile: path.join(dir, '桥接开关.json'),
  };
}

/** 把指挥开关文件规整成 {默认, 会话, 继承, note}；坏文件按「默认关」处理。 */
export function normalizeSwitch(value) {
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

/** 读指挥开关文件；不存在或坏文件都按默认关。 */
export function readSwitch(switchFile) {
  if (switchFile === null || switchFile === '') return normalizeSwitch(undefined);
  const read = readJsonFile(switchFile);
  if (!read.exists || read.error !== undefined) return normalizeSwitch(undefined);
  return normalizeSwitch(read.value);
}

/** 某会话是否开启：有本会话的值用它，没有用「默认」。 */
export function isSessionEnabled(switchFile, sessionId) {
  if (sessionId === null || sessionId === '') return false;
  const sw = readSwitch(switchFile);
  const own = sw['会话'][sessionId];
  return typeof own === 'boolean' ? own : sw['默认'];
}

/** 某会话是不是「继承来的员工窗」：在 继承 里就是。 */
export function isInherited(switchFile, sessionId) {
  if (sessionId === null || sessionId === '') return false;
  return readSwitch(switchFile)['继承'].includes(sessionId);
}

/** 只改本会话的键，保留「默认」「继承」与 note；返回写后的完整内容。 */
export function setSessionEnabled(switchFile, sessionId, enabled) {
  const sw = readSwitch(switchFile);
  const next = {
    默认: sw['默认'],
    会话: { ...sw['会话'], [sessionId]: enabled === true },
    继承: sw['继承'],
    note: sw.note,
  };
  writeJsonAtomic(switchFile, next);
  return next;
}

/**
 * 自动继承：写「会话」的同时写进「继承」，客户端靠它认出员工窗。
 * 已在本会话键里的值不覆盖成 false，只保证 true；返回写后的完整内容。
 */
export function markInherited(switchFile, sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('markInherited: sessionId 不能为空');
  }
  const sw = readSwitch(switchFile);
  const inherits = sw['继承'].includes(sessionId) ? sw['继承'] : [...sw['继承'], sessionId];
  const next = {
    默认: sw['默认'],
    会话: { ...sw['会话'], [sessionId]: true },
    继承: inherits,
    note: sw.note,
  };
  writeJsonAtomic(switchFile, next);
  return next;
}

/** cwd 是否在某个根之下（含它自己）。 */
export function isInsideProject(cwd, root) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return false;
  return isInsidePath(cwd, root ?? '');
}

/** 调用方会话 id：exec.agent.session.id。 */
export function takeSessionId(exec) {
  const id = exec?.agent?.session?.id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** 调用方工作目录：exec.agent.session.header.cwd。 */
export function takeCwd(exec) {
  const cwd = exec?.agent?.session?.header?.cwd;
  return typeof cwd === 'string' && cwd !== '' ? cwd : null;
}

/** 探测用：把 exec 的字段名摊平，写进日志供回执引用。 */
export function describeExec(exec) {
  const keysOf = (value) => {
    if (value === null || typeof value !== 'object') return null;
    try {
      return Object.keys(value).slice(0, 40);
    } catch {
      return null;
    }
  };
  return {
    execKeys: keysOf(exec),
    agentKeys: keysOf(exec?.agent),
    sessionKeys: keysOf(exec?.agent?.session),
    headerKeys: keysOf(exec?.agent?.session?.header),
    sessionId: takeSessionId(exec),
    cwd: takeCwd(exec),
    // 只作日志探针：预设名不再参与任何准入判断
    agentPreset: typeof exec?.agent?.session?.header?.agentPreset === 'string'
      && exec.agent.session.header.agentPreset.trim() !== ''
      ? exec.agent.session.header.agentPreset.trim()
      : null,
  };
}

/** 账本里的总控 sessionId；读不到就是 null。 */
export function readOrchestrator(ledgerFile) {
  const id = readOrchestratorRaw(ledgerFile);
  return id === '' ? null : id;
}

/** P212：员工回执身份识别的 worker 预设名（与宿主 preset-worker 一致）。 */
const RECEIPT_WORKER_PRESET = 'worker';

/** 从一份已读出的项目账本提取收件人快照（每次调用现读，不缓存）。 */
function receiptEntryOf(project, ledgerValue) {
  const employeeWindows = new Set(employeeWindowIds(ledgerValue));
  return {
    orchestrator: nonEmpty(ledgerValue?.['总控']?.sessionId),
    employeeWindows,
    ledgerFile: project['账本'],
    project,
  };
}

/**
 * P212：员工窗回执的项目归属 / 当前收件人唯一解析函数。
 *
 * 员工主动调用 dispatch 与员工窗收工自动回执都只调用本函数；每次调用都现读登记表指定的账本，
 * 不缓存、不接受发单或调用参数里的字面收件人。口径：
 * - 先看账本 `环节[].员工窗口` 是否登记本窗。跨项目时 cwd 所在项目的账本先跳过，
 *   优先认登记本窗的派活项目；多个派活项目候选时取登记表顺序中第一个有总控的，否则取第一个。
 *   一旦找到派活项目，只认它此刻的 `总控.sessionId`，空了也不回落到 cwd 项目。
 * - 所有派活项目账本都没登记本窗时，只有会话头 `agentPreset === 'worker'` 的在途窗可按 cwd
 *   命中项目的账本读当前总控；普通窗、商讨窗、未登记会话不因 cwd 命中就成为员工。
 * - 账本/登记表缺失、读不出、总控为空都返回空 `orchestrator` 和原因码，调用方据此拒绝或跳过，
 *   绝不从旧 id、缓存或发单文字补收件人。
 *
 * @param options.registry 已读出的登记表（与 registryFile 二选一；没有 registry 时现读 registryFile）
 * @param options.registryFile 项目登记表路径
 * @param options.sessionId 员工窗口 id（只用于在账本登记里找本窗，不拿来当收件人）
 * @param options.cwd 会话头 cwd（仅未登记的在途 worker 按它归属项目）
 * @param options.headerPreset 会话头 agentPreset（仅用于判断未登记的在途 worker）
 * @returns {{
 *   ok:boolean, employee:boolean, registered:boolean, byPreset:boolean,
 *   orchestrator:string, project:string, ledgerFile:string|null,
 *   employeeWindows:Set<string>, reason:string
 * }}
 *   employee=本窗属于员工/只读探查；ok=此刻可投递回执。
 *   reason: '' | no_session | registry_unavailable | ledger_missing | ledger_unreadable |
 *           orchestrator_empty | no_cwd | project_not_registered
 */
export function resolveReceiptRoute(options = {}) {
  const registry = options.registry !== undefined && options.registry !== null
    ? options.registry
    : readRegistry(options.registryFile ?? DEFAULT_REGISTRY_FILE);
  const id = nonEmpty(options.sessionId);
  const headerPreset = nonEmpty(options.headerPreset);
  const byPreset = /^worker/iu.test(headerPreset);
  const blank = {
    ok: false,
    employee: byPreset,
    registered: false,
    byPreset,
    orchestrator: '',
    project: '',
    ledgerFile: null,
    employeeWindows: new Set(),
    reason: '',
  };
  if (id === '') return { ...blank, employee: false, reason: 'no_session' };
  if (!registry?.ok) return { ...blank, reason: 'registry_unavailable' };
  const identity = resolveWindowIdentity({
    registry,
    sessionId: id,
    cwd: options.cwd,
    headerPreset,
  });

  if (identity.role === 'orchestrator') {
    return {
      ...blank,
      byPreset: false,
      orchestrator: identity.identity.orchestrator,
      project: nonEmpty(identity.project?.['名']),
      ledgerFile: identity.ledgerFile,
      employeeWindows: new Set(employeeWindowIdsOf(identity.ledger)),
      reason: '',
    };
  }
  if (identity.role === 'employee' && identity.identity.registered && identity.stage !== null) {
    const orchestrator = nonEmpty(identity.identity.orchestrator);
    const reason = orchestrator === '' ? 'orchestrator_empty' : '';
    return {
      ok: reason === '',
      employee: true,
      registered: true,
      byPreset,
      orchestrator,
      project: nonEmpty(identity.project?.['名']),
      ledgerFile: identity.ledgerFile ?? null,
      employeeWindows: new Set(employeeWindowIdsOf(identity.ledger)),
      reason,
    };
  }
  if (identity.role === 'employee') {
    const project = identity.project;
    if (project === null) {
      const reason = nonEmpty(options.cwd) === '' ? 'no_cwd' : 'project_not_registered';
      return { ...blank, employee: true, registered: false, byPreset: true, reason };
    }
    const projectName = nonEmpty(project['名']);
    const ledgerFile = nonEmpty(project['账本']) || null;
    if (identity.ledger === null || identity.ledger === undefined) {
      const read = ledgerFile === null ? { exists: false } : readJsonFile(ledgerFile);
      return {
        ...blank,
        employee: true,
        registered: false,
        byPreset: true,
        project: projectName,
        ledgerFile,
        reason: !read.exists ? 'ledger_missing' : 'ledger_unreadable',
      };
    }
    const orchestrator = nonEmpty(identity.identity.orchestrator);
    const reason = orchestrator === '' ? 'orchestrator_empty' : '';
    return {
      ok: reason === '',
      employee: true,
      registered: false,
      byPreset: true,
      orchestrator,
      project: projectName,
      ledgerFile,
      employeeWindows: new Set(employeeWindowIdsOf(identity.ledger)),
      reason,
    };
  }
  return {
    ...blank,
    employee: false,
    byPreset: false,
    registered: false,
    orchestrator: nonEmpty(identity.identity.orchestrator),
    project: nonEmpty(identity.project?.['名']),
    ledgerFile: identity.ledgerFile,
    employeeWindows: new Set(employeeWindowIdsOf(identity.ledger)),
    reason: '',
  };
}

/** 某会话是不是总控。 */
export function isOrchestrator(ledgerFile, sessionId) {
  const id = readOrchestrator(ledgerFile);
  return id !== null && sessionId !== null && id === sessionId;
}

/**
 * 调用方身份，总控优先：'orchestrator' > 'employee'（在「继承」里）> 'other'。
 * @param ledgerFile 本项目账本；拿不到总控时为 null
 * @param switchFile 指挥开关文件；「继承」以它为准
 */
export function callerKind(ledgerFile, switchFile, sessionId) {
  if (isOrchestrator(ledgerFile, sessionId)) return 'orchestrator';
  // P284：「继承」不再是身份来源；只认账本环节登记的员工窗口。
  const read = readJsonFile(ledgerFile);
  if (read.exists && read.error === undefined) {
    const windows = employeeWindowIds(read.value);
    if (sessionId !== null && nonEmpty(sessionId) !== '' && windows.map(item => nonEmpty(item)).includes(nonEmpty(sessionId))) {
      return 'employee';
    }
  }
  return 'other';
}

/** 取路径的文件名（先按 Windows 规则归一斜杠），带小写。 */
export function fileNameOf(value) {
  const text = String(value ?? '').trim().replace(/[\\/]+/gu, '\\').replace(/\\+$/u, '');
  const index = text.lastIndexOf('\\');
  return (index === -1 ? text : text.slice(index + 1)).toLowerCase();
}

/** 员工窗不许建的文件名（G20）。 */
export const EMPLOYEE_BLOCKED_FILENAME = '任务记录.md';

/** 文件写工具与无法用路径清单约束的渠道（P284）。 */
export const WRITE_FILE_TOOLS = Object.freeze(new Set(['write', 'edit', 'apply_patch', 'str_replace_editor']));
export const SHELL_TOOLS = Object.freeze(new Set(['pwsh', 'bash', 'sh', 'zsh', 'cmd', 'shell', 'terminal', 'exec']));
export const DOCUMENT_WRITE_TOOLS = Object.freeze(new Set(['document_convert', 'document_recalculate']));
/** P14/G6：商讨窗放行的写工具（只多给该类方案文档路径；shell 按商讨模式在 employeeToolViolation 放行，document 不放）。 */
export const DISCUSS_PLAN_DOC_TOOLS = Object.freeze(new Set(['write', 'edit', 'apply_patch']));

/** 解析 apply_patch 文本里的全部目标路径（Add/Update/Delete/Move to）；解析失败返回 {ok:false}。 */
export function parsePatchTargets(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: 'apply_patch 缺少补丁正文（input），无法确认写入路径。' };
  }
  const lines = text.split(/\r?\n/u);
  let started = false;
  let ended = false;
  const paths = [];
  for (const line of lines) {
    if (/^\*\*\* Begin Patch\s*$/u.test(line)) { started = true; continue; }
    if (/^\*\*\* End Patch\s*$/u.test(line)) { ended = true; continue; }
    const match = /^\*\*\* (Add File|Update File|Delete File|Move to):\s*(.*)$/u.exec(line);
    if (match !== null) {
      const target = match[2].trim();
      if (target === '') return { ok: false, message: `apply_patch 的 ${match[1]} 目标路径为空。` };
      paths.push(target);
      continue;
    }
    if (/^\*\*\* /u.test(line)) {
      return { ok: false, message: `apply_patch 含无法解析的指令行：${line.slice(0, 80)}` };
    }
  }
  if (!started || !ended) return { ok: false, message: 'apply_patch 补丁缺少 *** Begin Patch / *** End Patch 标记，解析失败。' };
  if (paths.length === 0) return { ok: false, message: 'apply_patch 补丁里没有任何 Add/Update/Delete/Move 目标路径。' };
  return { ok: true, paths };
}

/** 从工具入参提取待写目标（未解析为绝对路径）；读操作返回 skip:true。 */
export function extractWriteTargets(tool, args) {
  const source = args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {};
  if (tool === 'apply_patch') {
    const input = typeof source.input === 'string' ? source.input
      : typeof source.patch === 'string' ? source.patch
        : typeof source.patch_text === 'string' ? source.patch_text : '';
    return parsePatchTargets(input);
  }
  if (tool === 'str_replace_editor') {
    const command = nonEmpty(source.command).toLowerCase();
    if (command === 'view') return { ok: true, paths: [], skip: true };
  }
  const single = nonEmpty(source.file_path) || nonEmpty(source.path) || nonEmpty(source.file) || nonEmpty(source.target_file);
  if (single !== '') return { ok: true, paths: [single] };
  if (Array.isArray(source.files)) {
    const paths = source.files
      .map(item => (typeof item === 'string' ? nonEmpty(item) : nonEmpty(item?.path ?? item?.file_path ?? item?.file)))
      .filter(item => item !== '');
    if (paths.length > 0) return { ok: true, paths };
  }
  return { ok: false, message: `${tool} 入参里找不到写入目标路径，无法确认授权范围。` };
}

function toolWriteTargets(tool, args, cwd) {
  const extracted = extractWriteTargets(tool, args);
  if (!extracted.ok) return [];
  return extracted.paths.map(item => resolveWriteTarget(cwd, item)).filter(item => item !== null);
}

/**
 * G20 员工窗拒写 任务记录.md：只判 write / edit 两个工具。
 * 总控窗、普通窗一律放行；员工窗（在「继承」里）且目标文件名是 任务记录.md 才拦。
 * @returns null 表示放行；否则 { code:'employee_no_memory_file', message }
 */
export function employeeMemoryViolation(options) {
  const { tool, args, ledgerFile, switchFile, sessionId, cwd } = options;
  if (!WRITE_FILE_TOOLS.has(tool)) return null;
  if (callerKind(ledgerFile, switchFile, sessionId) !== 'employee') return null;
  const targets = toolWriteTargets(tool, args, cwd);
  if (!targets.some(target => fileNameOf(target) === EMPLOYEE_BLOCKED_FILENAME)) return null;
  return {
    code: 'employee_no_memory_file',
    message: '员工窗不建任务记录，跳过这条规则，把结果写进回执。',
  };
}

function realTargetInsideProject(projectRoot, absoluteTarget) {
  let rootReal;
  try {
    rootReal = fs.realpathSync.native(projectRoot);
  } catch {
    try { rootReal = fs.realpathSync(projectRoot); } catch { return false; }
  }
  let probe = path.resolve(absoluteTarget);
  let rest = '';
  for (;;) {
    try {
      const real = fs.realpathSync.native(probe);
      const full = rest === '' ? real : path.join(real, rest);
      const rel = path.relative(rootReal, full);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') return false;
      const parent = path.dirname(probe);
      if (parent === probe) return false;
      rest = rest === '' ? path.basename(probe) : path.join(path.basename(probe), rest);
      probe = parent;
    }
  }
}

function writeManifestMatches(identity, targetAbs, targetRelLower) {
  const projectRoot = nonEmpty(identity.project?.['根']);
  for (const entry of Array.isArray(identity.writePaths) ? identity.writePaths : []) {
    const entryLower = normalizePath(entry);
    if (entryLower === '') continue;
    const isPrefix = /[\\/]$/u.test(entry) || normalizePath(entry).endsWith('\\');
    if (isPrefix) {
      if (targetRelLower === entryLower || targetRelLower.startsWith(`${entryLower}\\`)) return true;
      continue;
    }
    if (targetRelLower === entryLower) return true;
    // 明确列成目录（或当前已存在为目录）时按目录前缀处理。
    try {
      const candidate = path.resolve(projectRoot, entry.replace(/\\/gu, path.sep));
      if (fs.statSync(candidate).isDirectory()) {
        if (targetRelLower === entryLower || targetRelLower.startsWith(`${entryLower}\\`)) return true;
      }
    } catch {
      // 不存在的路径按精确文件处理
    }
    if (nonEmpty(targetAbs) === '') continue;
  }
  return false;
}

function violationOf(code, message) {
  return { code, message };
}

/**
 * P284 统一写范围守卫：对所有会产生工程写入/账本副作用的工具生效。
 * 角色由 resolveWindowIdentity 每次现算；实施模式只允许本环节目录 + 结构化授权写路径；
 * 只读探查/未知/商讨模式只允许（如有）本环节目录，关闭文档转换 / report_progress 等渠道；
 * shell 对实施模式、只读探查模式与商讨模式（role=normal + mode=discuss）放行（属已知残余，shell 写入
 * 无法按路径清单约束，规则禁止借它越权写产品、规则、配置、账本、别人目录或商讨方案文档范围）；
 * 未知模式关闭 shell。只读探查的 writePaths 必须为空。
 * 总控与普通窗（非商讨）不受此守卫约束；返回 null 表示放行。
 */
export function employeeToolViolation(options = {}) {
  const {
    tool,
    args,
    cwd,
    sessionId,
    registryFile = DEFAULT_REGISTRY_FILE,
    registry: givenRegistry,
    headerPreset,
  } = options;
  if (typeof tool !== 'string' || tool === '') return null;
  if (!WRITE_FILE_TOOLS.has(tool) && !SHELL_TOOLS.has(tool) && !DOCUMENT_WRITE_TOOLS.has(tool) && tool !== 'report_progress') {
    return null;
  }
  const registry = givenRegistry !== undefined && givenRegistry !== null ? givenRegistry : readRegistry(registryFile);
  const identity = resolveWindowIdentity({ registry, sessionId, cwd, headerPreset });
  const restricted = identity.role === 'employee' || (identity.role === 'normal' && identity.mode === 'discuss');
  if (!restricted) return null;
  const mode = identity.mode;
  const modeText = mode === 'implement' ? '实施' : mode === 'inspect' ? '只读探查' : mode === 'discuss' ? '商讨' : '未知（按最严处理）';
  if (SHELL_TOOLS.has(tool)) {
    // 已知残余：实施、只读探查与商讨壳放行（shell 写入无法按路径清单约束，规则上不得借它越权写）；
    // 只放行商讨窗本身（role=normal + mode=discuss），未知模式与其他角色照旧拒绝。
    if (identity.role === 'employee' && (mode === 'implement' || mode === 'inspect')) return null;
    if (identity.role === 'normal' && mode === 'discuss') return null;
    return violationOf(
      WRITE_ERROR_CODES.actionNotAllowed,
      `当前任务模式（${modeText}）不开放 ${tool}：shell 无法用授权路径清单约束，受限模式关闭该渠道。`,
    );
  }
  if (DOCUMENT_WRITE_TOOLS.has(tool)) {
    if (identity.role === 'employee' && mode === 'implement') return null;
    return violationOf(
      WRITE_ERROR_CODES.actionNotAllowed,
      `当前任务模式（${modeText}）不开放 ${tool}：转换/重算产出临时文件后需渠道复制，受限模式关闭该渠道。`,
    );
  }
  if (tool === 'report_progress') {
    if (identity.role === 'employee' && mode === 'implement') return null;
    return violationOf(
      WRITE_ERROR_CODES.actionNotAllowed,
      `当前任务模式（${modeText}）不写进度检查点（report_progress 对只读探查/未知/商讨模式拒绝）。`,
    );
  }
  // 文件写工具
  if (tool === 'str_replace_editor' && nonEmpty(args?.command).toLowerCase() === 'view') return null;
  const extracted = extractWriteTargets(tool, args);
  if (!extracted.ok) {
    return violationOf(WRITE_ERROR_CODES.invalid, extracted.message);
  }
  if (extracted.paths.length === 0) {
    return violationOf(WRITE_ERROR_CODES.invalid, `${tool} 没有可校验的写入目标路径。`);
  }
  const project = identity.project;
  const projectRoot = nonEmpty(project?.['根']);
  if (project === null || projectRoot === '') {
    return violationOf(WRITE_ERROR_CODES.notAuthorized, `本窗没有可确认的所属工程与任务绑定，不能写入产品/工程文件（${tool}）。`);
  }
  const baseCwd = nonEmpty(cwd) || projectRoot;
  const ownStageDir = nonEmpty(identity.stage?.dirName);
  const ownStageLower = ownStageDir === '' ? '' : normalizePath(`员工资料\\${ownStageDir}`);
  const projectRootNorm = normalizePath(projectRoot);
  for (const rawTarget of extracted.paths) {
    const raw = nonEmpty(rawTarget);
    if (raw === '') return violationOf(WRITE_ERROR_CODES.invalid, '写入目标路径为空。');
    if (raw.startsWith('\\\\') || raw.startsWith('//')) {
      return violationOf(WRITE_ERROR_CODES.invalid, `不接受 UNC 写入路径：${raw}`);
    }
    const rawUnified = raw.replace(/\//gu, '\\');
    if (rawUnified.split('\\').includes('..')) {
      return violationOf(WRITE_ERROR_CODES.invalid, `写入路径不能含 .. 段或越出工程根：${raw}`);
    }
    const targetAbs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(baseCwd, raw);
    const targetNorm = normalizePath(targetAbs);
    const rel = path.relative(projectRoot, targetAbs);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      return violationOf(
        WRITE_ERROR_CODES.notAuthorized,
        `写入目标不在本窗所属工程内：${raw}（工程根 ${projectRoot}）；员工/受限模式不能写跨工程或其他工程路径。`,
      );
    }
    const relLower = normalizePath(rel);
    // P14/G6：商讨窗只额外放行 总控\成品\商讨-<主题>\成品\*.md 的 write/edit/apply_patch；
    // 其他受保护路径、其他角色、shell 与未知渠道一律照旧拒绝。
    const discussPlanDoc = identity.role === 'normal'
      && mode === 'discuss'
      && DISCUSS_PLAN_DOC_TOOLS.has(tool)
      && isDiscussPlanDocumentPath(relLower);
    if (!discussPlanDoc && fileNameOf(targetAbs) === EMPLOYEE_BLOCKED_FILENAME) {
      return violationOf(WRITE_ERROR_CODES.memoryFile, '员工窗不建任务记录，跳过这条规则，把结果写进回执。');
    }
    // 跨登记工程（含嵌套工程）：命中别的工程根一律拒绝。
    if (Array.isArray(registry?.['项目'])) {
      const matched = matchProject(registry, targetAbs);
      if (matched !== null && normalizePath(matched['账本'] ?? matched['根']) !== normalizePath(project['账本'] ?? projectRoot)) {
        return violationOf(
          WRITE_ERROR_CODES.notAuthorized,
          `写入目标属于其他登记工程（${nonEmpty(matched['名']) || nonEmpty(matched['根'])}）：${raw}；本窗只能写自己环节所属工程。`,
        );
      }
    }
    const ownStage = ownStageLower !== '' && (relLower === ownStageLower || relLower.startsWith(`${ownStageLower}\\`));
    const protectedReason = protectedPathReason(relLower, { ownStageDir: ownStageDir });
    if (!ownStage && !discussPlanDoc && protectedReason !== '') {
      if (protectedReason === '其他环节的 员工资料 目录') {
        return violationOf(
          WRITE_ERROR_CODES.otherStage,
          `员工不能改别人的环节：${raw} 落在 员工资料\\ 下，本窗只能写自己的 ${ownStageDir === '' ? '环节目录' : `员工资料\\${ownStageDir}`}。`,
        );
      }
      if (protectedReason === '账本数据文件' || protectedReason.startsWith('账本生成脚本')) {
        return violationOf(
          WRITE_ERROR_CODES.noLedgerWrite,
          `员工不能写账本：${raw} 落在受保护账本路径（${protectedReason}）；账本只由 记账.py 写，把结论写进回执。`,
        );
      }
      return violationOf(
        WRITE_ERROR_CODES.protected,
        `写入目标属于受保护路径（${protectedReason}）：${raw}；产品文件只有发单结构化授权写路径可写，规则/配置/账本/发单/证据一律只读。`,
      );
    }
    if (!realTargetInsideProject(projectRoot, targetAbs)) {
      return violationOf(
        WRITE_ERROR_CODES.invalid,
        `写入路径经符号链接逃出工程根或指向不可解析位置：${raw}`,
      );
    }
    if (ownStage || discussPlanDoc) continue;
    if (identity.role === 'employee' && mode === 'implement') {
      if (!identity.manifest?.ok) {
        return violationOf(
          WRITE_ERROR_CODES.manifestInvalid,
          `授权写路径清单不可解析（${identity.manifest?.code || 'invalid'}），不授予任何额外写权限：${raw} 只能写本环节目录。`,
        );
      }
      if (!writeManifestMatches(identity, targetAbs, relLower)) {
        return violationOf(
          WRITE_ERROR_CODES.notAuthorized,
          `写入目标不在授权写路径清单内：${raw}；实施模式只可写本环节目录与发单结构化 writePaths 点名的路径。`,
        );
      }
      continue;
    }
    return violationOf(
      WRITE_ERROR_CODES.readonly,
      `当前任务模式（${modeText}）只允许写本环节目录；不能写 ${raw}。`,
    );
  }
  return null;
}

/**
 * 员工只许写自己环节目录：`<工程根>\员工资料\<环节目录>\`（P101）。
 * 环节目录名以账本 环节[].目录 为准（P126），没有这个字段才回落 `<id>_<名称>`。
 */
export const EMPLOYEE_STAGE_DIR = '员工资料';

/**
 * 账本目录里允许员工写的那一类：`.py` 脚本（P108 / D118）。
 * 账本目录里两种东西：数据（账本.json、挂账.json、决策.json、指挥开关.json、交接锁.json、
 * 简报.md、交接包.md、规则模板.md）与维护数据的脚本（*.py）。数据只由 记账.py 写，脚本是产品代码，
 * 改它要发单——守卫只挡前者。判法看扩展名，不认文件名白名单：以后新加一个 账本\xxx.py 不用再改守卫。
 */
export const EMPLOYEE_LEDGER_SCRIPT_EXT = '.py';

/** 目标路径折成绝对路径（保留原大小写，比较时再归一）；空串返回 null。 */
export function resolveWriteTarget(cwd, value) {
  const text = nonEmpty(value);
  if (text === '') return null;
  if (path.isAbsolute(text)) return path.normalize(text);
  const base = nonEmpty(cwd);
  return base === '' ? text : path.resolve(base, text);
}

/** 路径是否落在某目录下（含目录本身）。两边都先归一。 */
function insidePath(target, dir) {
  return isInsidePath(target, dir);
}

/**
 * 路径的最后一段目录名（`员工资料\短名` → `短名`，`短名\` → `短名`）；取不到返回空串。
 * 账本里的 `目录` 是相对工程根的路径，守卫只需要最后那一段。
 */
function lastDirSegment(value) {
  const text = String(value ?? '').trim().replace(/[\\/]+/gu, '\\').replace(/\\+$/u, '');
  const index = text.lastIndexOf('\\');
  return index === -1 ? text : text.slice(index + 1);
}

/**
 * 本窗在账本里登记的环节目录名（P101 的唯一真相源是 账本 环节[]）。
 *
 * P126：目录名只在 记账.py 建环节时算一次，存进 环节[].目录；这里优先读它、
 * 只取最后一段（`员工资料\短名` → `短名`）。旧账本没有 `目录` 才回落 `<id>_<名称>`。
 * 账本里没有本窗的环节就返回 null。
 */
export function ownStageDirName(ledgerFile, sessionId) {
  if (nonEmpty(ledgerFile) === '' || nonEmpty(sessionId) === '') return null;
  const read = readJsonFile(ledgerFile);
  if (!read.exists || read.error !== undefined) return null;
  const list = Array.isArray(read.value?.['环节']) ? read.value['环节'] : [];
  let hit = null;
  for (const item of list) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (item['员工窗口'] === sessionId) {
      hit = item;
      break;
    }
  }
  if (hit === null) return null;
  const stored = lastDirSegment(hit['目录']);
  if (stored !== '') return stored;
  const id = nonEmpty(hit['id']);
  if (id === '') return null;
  const title = nonEmpty(hit['名称']);
  return title === '' ? id : `${id}_${title}`;
}

/**
 * P101 员工窗写盘范围：只判 write / edit。
 * - 落在任一已登记工程 账本 目录下的**数据文件**（.json / .md 等）→ 拒（employee_no_ledger_write）
 *   目录里的 *.py 是产品代码（记账.py、简报生成.py、生成规则模板.py、交接包生成.py），改它要走发单，
 *   守卫不管（D118）；只挡数据，不挡维护数据的工具
 * - 落在 员工资料\<某环节> 下且不是本窗的环节 → 拒（employee_no_other_stage）
 * - 自己的环节目录与工程里其它位置 → 放行
 * 总控优先：总控即使被写进「继承」也放行；普通窗（不在继承里）一律放行。
 * @returns null 表示放行；否则 { code, message }
 */
export function employeeWriteViolation(options) {
  const { tool, args, cwd, sessionId, registryFile = DEFAULT_REGISTRY_FILE, registry, headerPreset } = options;
  if (tool !== 'write' && tool !== 'edit') return null;
  return employeeToolViolation({ tool, args, cwd, sessionId, registryFile, registry, headerPreset });
}

/* ───────────────────────── P164 进度检查点（员工工具 report_progress 用） ─────────────────────────
 * 这两个都是纯函数，不碰文件、不起子进程：
 * - normalizeProgressInput(args)：与 记账.py checkpoint 同一套 trim 与限长规则；
 * - progressCandidateStages(registry, sessionId)：在登记表的各项目账本里找
 *   环节[].员工窗口 === 调用会话 且 状态 为 已发 / 进行中 的环节。
 * 它们不走 evaluateGuard 的总控身份关，也不改 ORCHESTRATOR_TOOLS。
 */

/** 按 Unicode 码点数数（与 Python len 口径一致，emoji 算 1 字）。 */
function codePointLength(text) {
  return Array.from(text).length;
}

/**
 * 校验 report_progress 的入参并去首尾空白。
 * @returns { ok:true, value:{ summary, phase, next, blocker, evidence } }
 *       或 { ok:false, error:{ name, code, message } }
 */
export function normalizeProgressInput(args) {
  const fail = (code, message) => ({ ok: false, error: { name: 'ProgressInputError', code, message } });
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return fail('invalid_input', '参数必须是对象。');
  }
  const textField = (value, name, required, limit) => {
    if (value === undefined || value === null) {
      if (required) return { error: fail(`invalid_${name}`, `${name} 必填，且必须是字符串。`) };
      return { value: '' };
    }
    if (typeof value !== 'string') return { error: fail(`invalid_${name}`, `${name} 必须是字符串。`) };
    const text = value.trim();
    const length = codePointLength(text);
    if (required && length < 1) return { error: fail(`invalid_${name}`, `${name} 去掉首尾空白后不能为空。`) };
    if (length > limit) return { error: fail(`invalid_${name}`, `${name} 去掉首尾空白后 ${length} 字，超过上限 ${limit} 字。`) };
    return { value: text };
  };
  const summary = textField(args.summary, 'summary', true, 200);
  if (summary.error !== undefined) return summary.error;
  const fields = {};
  for (const name of ['phase', 'next', 'blocker']) {
    const checked = textField(args[name], name, false, 200);
    if (checked.error !== undefined) return checked.error;
    fields[name] = checked.value;
  }
  let evidence = [];
  if (args.evidence !== undefined && args.evidence !== null) {
    if (!Array.isArray(args.evidence)) return fail('invalid_evidence', 'evidence 必须是字符串数组。');
    if (args.evidence.length > 3) {
      return fail('invalid_evidence', `evidence 最多 3 条，收到 ${args.evidence.length} 条。`);
    }
    for (let index = 0; index < args.evidence.length; index += 1) {
      const item = args.evidence[index];
      if (typeof item !== 'string') {
        return fail('invalid_evidence', `evidence 第 ${index + 1} 条必须是字符串。`);
      }
      const text = item.trim();
      const length = codePointLength(text);
      if (length < 1) {
        return fail('invalid_evidence', `evidence 第 ${index + 1} 条去掉首尾空白后不能为空。`);
      }
      if (length > 300) {
        return fail('invalid_evidence', `evidence 第 ${index + 1} 条去掉首尾空白后 ${length} 字，超过上限 300 字。`);
      }
      evidence.push(text);
    }
  }
  return { ok: true, value: { summary: summary.value, phase: fields.phase, next: fields.next, blocker: fields.blocker, evidence } };
}

/**
 * 找出调用会话能写检查点的环节：所有已登记项目账本里，员工窗口逐字等于 sessionId、
 * 状态为 已发 / 进行中 的环节。坏账本、缺账本跳过；同一账本被重复登记只算一次。
 * @returns Array<{ project, stage }>
 */
export function progressCandidateStages(registry, sessionId) {
  const hits = [];
  if (typeof sessionId !== 'string' || sessionId === '') return hits;
  const seen = new Set();
  for (const project of registry?.['项目'] ?? []) {
    const ledgerFile = nonEmpty(project?.['账本']);
    if (ledgerFile === '') continue;
    const read = readJsonFile(ledgerFile);
    if (!read.exists || read.error !== undefined) continue;
    const stages = Array.isArray(read.value?.['环节']) ? read.value['环节'] : [];
    for (const stage of stages) {
      if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
      if (stage['员工窗口'] !== sessionId) continue;
      if (stage['状态'] !== '已发' && stage['状态'] !== '进行中') continue;
      const stageId = stage['id'];
      if (typeof stageId !== 'string' || stageId === '') continue;
      const key = `${normalizePath(ledgerFile)}::${stageId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ project, stage });
    }
  }
  return hits;
}

/** 总开关是否被人关掉了：两个文件都读，任一 enabled:false 即算关。 */
export function masterSwitchOff(files) {
  for (const file of files) {
    if (file === null || file === undefined || file === '') continue;
    const read = readJsonFile(file);
    if (!read.exists || read.error !== undefined) continue;
    const value = read.value;
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && value.enabled === false) {
      return file;
    }
  }
  return null;
}

/**
 * 准入判断。通过返回 null；拒绝返回 {ok:false, code, error}，并写一行 rejected 日志。
 * @param options.tool 工具名
 * @param options.args 原始入参（handoff 用 confirm / 「确认」）
 * @param options.exec 宿主给的执行上下文
 * @param options.log 日志写入函数，收到 {tool, step, code, fromSessionId, ...}
 * @param options.registryFile 项目登记表路径（默认 storages\指挥项目.json）
 * @param options.switchFile 等：显式覆盖（单测用）；不传就按登记表算
 */
export function evaluateGuard(options) {
  const {
    tool,
    args,
    exec,
    log,
    registryFile = DEFAULT_REGISTRY_FILE,
    switchFile,
    masterSwitchFile,
    legacyMasterSwitchFile,
    ledgerFile,
  } = options;
  const sessionId = takeSessionId(exec);
  const cwd = takeCwd(exec);
  const write = typeof log === 'function' ? log : () => {};
  const reject = (code, message) => {
    write({
      tool,
      step: 'rejected',
      code,
      sessionId,
      fromSessionId: sessionId,
      cwd,
      ok: false,
      error: message,
      guard: 'rejected',
      ...describeExec(exec),
    });
    return { ok: false, code, error: { name: GUARD_NAME, code, message } };
  };

  // ⓪ 项目登记表：没有登记（不存在 / 坏掉 / 空）→ 全拒，绝不静默放行
  const registry = readRegistry(registryFile);
  if (!registry.ok) {
    const reason = {
      missing: `项目登记表不存在：${registryFile}`,
      broken: `项目登记表读不出来（JSON 坏了）：${registryFile}`,
      empty: `项目登记表里没有一条有效项目：${registryFile}`,
    }[registry.reason] ?? `项目登记表不可用：${registryFile}`;
    return reject('not_registered', `${reason}。把工程根与账本写进去再调指挥工具。当前 cwd=${String(cwd)}。`);
  }
  const control = controlFiles(registry);
  const effectiveSwitch = nonEmpty(switchFile) || control.switchFile;
  const effectiveMaster = nonEmpty(masterSwitchFile) || control.masterSwitchFile;
  const effectiveLegacyMaster = nonEmpty(legacyMasterSwitchFile) || control.legacyMasterSwitchFile;

  // ① 总开关（新名字优先，旧名字兼容，两个都读）
  const off = masterSwitchOff([effectiveMaster, effectiveLegacyMaster]);
  if (off !== null) {
    return reject('dispatch_disabled', `指挥总开关关着（${off} 里 enabled:false）。`);
  }

  // ②（P43 已删）过去这里按 指挥开关.json 判「本会话没开启指挥 → dispatch_disabled」。
  // 身份只看账本；开关只留 UI 状态与「继承」记录，不再当准入门。

  // ③ cwd 命中哪条项目（最长前缀）；一个都不命中就拒
  const project = matchProject(registry, cwd);
  if (cwd !== null && project === null) {
    const roots = registry['项目'].map(item => item['根']).join('、');
    return reject(
      'not_registered',
      `指挥工具只在已登记的工程根下用；当前 cwd=${cwd}；已登记的根：${roots}。要在这个目录用，把它的根与账本写进 ${registryFile}。`,
    );
  }
  const effectiveLedger = nonEmpty(ledgerFile)
    || (project === null ? (controlProject(registry)?.['账本'] ?? null) : project['账本']);

  // ④ 需要按账本判身份的工具：handoff 必须总控；dispatch 总控全放行，在册员工/探查走单条回执。
  // 无论哪种先确认账本可读，读不到为 not_registered，一个字节都不写。
  if (ORCHESTRATOR_TOOLS.has(tool) || tool === 'dispatch') {
    const ledgerRead = effectiveLedger === null ? { exists: false } : readJsonFile(effectiveLedger);
    if (effectiveLedger === null || !ledgerRead.exists || ledgerRead.error !== undefined) {
      const why = effectiveLedger === null
        ? '没有可判身份的项目账本'
        : (ledgerRead.exists ? `账本读不出来：${String(ledgerRead.error?.message ?? ledgerRead.error)}` : `账本不存在：${effectiveLedger}`);
      return reject('not_registered', `${why}。先跑 记账.py init-project --root <工程根> 建档，或点输入框上的指挥开关接管。`);
    }
  }
  if (ORCHESTRATOR_TOOLS.has(tool)) {
    const current = readOrchestrator(effectiveLedger);
    if (current === null) {
      return reject('not_orchestrator', '这个工程还没有总控；点输入框上的指挥开关接管后再派活。');
    }
    const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
    const identity = resolveWindowIdentity({ registry, sessionId: sessionId ?? '', cwd, headerPreset });
    // 拿不到 sessionId 时照旧降级：放行，但记一行 unknown 探针
    if (sessionId === null) {
      write({ tool, step: 'probe', guard: 'unknown', sessionId: null, fromSessionId: null, cwd, ok: true, ...describeExec(exec) });
    } else if (identity.role !== 'orchestrator' || identity.project === null
      || normalizePath(identity.project['账本']) !== normalizePath(effectiveLedger)) {
      return reject('not_orchestrator', '该工具只给总控用');
    }
  }

  if (tool === 'dispatch') {
    const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
    const identity = resolveWindowIdentity({ registry, sessionId: sessionId ?? '', cwd, headerPreset });
    const master = identity.role === 'orchestrator' && identity.project !== null
      && normalizePath(identity.project['账本']) === normalizePath(effectiveLedger);
    if (!master) {
      const resolveReceipt = typeof options.resolveReceipt === 'function'
        ? options.resolveReceipt
        : resolveReceiptRoute;
      const route = resolveReceipt({
        registry,
        sessionId,
        cwd,
        headerPreset,
      });
      if (route?.employee !== true) {
        return reject('not_orchestrator', 'dispatch 只给总控和在册员工/只读探查用；普通窗、商讨窗和未登记会话不能调用。');
      }
      const targets = Array.isArray(args?.targets) ? args.targets : [];
      const only = targets.length === 1 ? targets[0] : null;
      if (only === null || typeof only !== 'object' || Array.isArray(only) || only.kind !== 'session') {
        return reject(
          'dispatch_employee_scope',
          '员工/只读探查只能用 dispatch 发恰好一条 kind:"session" 回执给本项目总控；不能开新窗、不能批量或混合派活。',
        );
      }
      const newOnlyFields = ['title', 'cwd', 'preset', 'provider', 'model', 'reasoningEffort', 'brief', 'goalId', 'newChildGoal',
        'requestId', 'itemKey', 'stageId', 'orderPath', 'name', 'part', 'taskType', 'writePaths', 'requireMostSpecific'];
      const given = newOnlyFields.filter((field) => {
        const value = only[field];
        return value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '');
      });
      if (given.length > 0) {
        return reject(
          'dispatch_employee_scope',
          `员工/只读探查的 session 目标只传 kind、sessionId、text，不能带 ${given.join('、')}。`,
        );
      }
      if (typeof only.sessionId !== 'string' || !only.sessionId.trim().startsWith('session-')) {
        return reject('invalid_target', 'sessionId 必须是以 session- 开头的非空字符串。');
      }
      if (typeof only.text !== 'string' || only.text.trim() === '') {
        return reject('invalid_target', 'text 必须是非空字符串。');
      }
      const recipient = nonEmpty(route.orchestrator);
      if (route.reason !== '' || recipient === '') {
        const why = route.reason === 'ledger_missing' || route.reason === 'ledger_unreadable'
          || route.reason === 'registry_unavailable' || route.reason === 'no_cwd'
          || route.reason === 'project_not_registered'
          ? `当前项目的归属账本读不出（${route.reason}），不能投递回执。`
          : '当前项目的账本里还没有总控（总控为空），不能投递回执；等总控接管后再发。';
        return reject('target_not_orchestrator', why);
      }
      // 员工回执不投给自己（与自动回执同一保护；总控点名任意会话仍走 master 分支，不受影响）。
      if (recipient === sessionId) {
        return reject('target_not_orchestrator', '当前项目的总控就是本窗，员工回执不投给自己。');
      }
      // 把唯一解析出的当前总控交给执行层改写实际投递目标；原入参不改，保持输入形状校验。
      if (options.decision !== null && typeof options.decision === 'object') {
        options.decision.employeeReceiptTarget = recipient;
        // P295：共享回执投递复用本次现读的路由结果（派活项目/账本/收件人），不二次改写收件人。
        options.decision.employeeReceiptRoute = route;
      }
    }
  }

  // ④.5 dispatch 的批量目标目录（P34）：总控 targets[] 里每个 kind:'new' 且显式给 cwd 的目标，
  // 任一不命中某条已登记项目根 → 整批拒（先拒后投，一条都不投）。kind:'session' 不参与；
  // kind:'new' 没传 cwd 时由执行层解析默认员工目录；targets 非数组/为空交给后面参数校验，不抛异常。
  if (tool === 'dispatch') {
    const targets = Array.isArray(args?.targets) ? args.targets : [];
    for (let index = 0; index < targets.length; index += 1) {
      const target = targets[index];
      if (target === null || typeof target !== 'object' || Array.isArray(target)) continue;
      if (target.kind !== 'new') continue;
      const targetCwd = nonEmpty(target.cwd);
      if (targetCwd === '') continue;
      if (matchProject(registry, targetCwd) === null) {
        const roots = registry['项目'].map(item => item['根']).join('、');
        return reject(
          'not_registered',
          `指挥工具只在已登记的工程根下用；dispatch 第 ${index + 1} 条目标（kind:'new'）的 cwd 不在任何已登记工程根下：`
            + `目标 cwd=${targetCwd}；已登记的根：${roots}。把该目标的 cwd 改成工程根或它下面的目录；`
            + `要在这个目录开新窗，先把它的根与账本写进 ${registryFile}。`,
        );
      }
    }
  }

  // ⑤ 总控可投任意会话（包括混合批）；员工回执已在上面的分向守卫里解析并交给执行层，
  // 这里不再按员工字面 sessionId 做第二次白名单比较。

  // ⑥ 换总控要显式确认（排在 ② 之后、写锁与动账本之前）；两种写法都认，confirm 优先
  if (tool === 'handoff') {
    const given = args !== null && typeof args === 'object'
      ? (args.confirm !== undefined ? args.confirm : args['确认'])
      : undefined;
    if (given === undefined) {
      return reject('need_confirm', '换总控要显式确认：参数 confirm 必须逐字是「交接」。');
    }
    if (given !== '交接') {
      return reject('confirm_mismatch', `confirm 的值必须逐字是「交接」，收到 ${JSON.stringify(given)}。`);
    }
  }

  // P297：关键授权守卫（既有身份/主开关/参数/写范围校验之后、执行副作用之前）。
  // 动作映射：dispatch → dispatch；handoff → handoff。读写/修复入口不经过本函数，独立放行。
  const guardAction = tool === 'dispatch' ? 'dispatch' : tool === 'handoff' ? 'handoff' : null;
  if (guardAction !== null) {
    const violation = requirementGuardViolation({ ledgerFile: effectiveLedger, action: guardAction });
    if (violation !== null) return reject(violation.code, violation.message);
  }

  return null;
}
