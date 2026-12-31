/**
 * P284 唯一身份、任务模式与写范围授权解析（方案 #10 / #09 / #27）。
 *
 * 本模块是「一扇窗此刻是谁、在什么任务模式、看哪一类受众、能写哪里」的唯一解析来源：
 *   - `resolveWindowIdentity(options)`：角色（orchestrator / employee / normal / unregistered）、
 *     任务模式（implement / inspect / discuss / unknown）、受众（总控 / 员工 / 商讨窗 / null）、
 *     命中项目与账本、本窗环节与结构化授权清单；
 *   - `classifyPreset(name)`：预设缺失时区分权限预设（阻断）、显式白名单偏好预设（允许降级）与未知预设（阻断）；
 *   - `validateWritePaths(raw, options)`：结构化授权写路径清单的规范化、工程归属、受保护路径与符号链接校验；
 *   - `PROTECTED_RULES` / `TASK_MODES` / 错误码常量：调用方共用同一套口径。
 *
 * 纯 Node（fs / path）只读文件，不写盘、不抛异常；每次调用现读账本，不缓存跨调用身份。
 * 「继承」不参与角色/权限判定（只保留 UI 与旧兼容读取用途）。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  defaultRegistryFile,
  dshHome,
  employeeWindowIds,
  findOrchestratorProject,
  ledgerOrchestratorId,
  matchProject,
  nonEmpty,
  normalizePath,
  orchestratorIdOfLedger,
  readJsonFile,
  readRegistry,
} from './project-context.js';

export const ROLE_NAMES = Object.freeze(['orchestrator', 'employee', 'normal', 'unregistered']);
export const MODE_NAMES = Object.freeze(['implement', 'inspect', 'discuss', 'unknown']);
export const AUDIENCE_NAMES = Object.freeze(['总控', '员工', '商讨窗']);
export const TASK_TYPES = Object.freeze(['实施', '只读探查']);
export const TASK_MODE_FIELD = '任务模式';
export const WRITE_PATHS_FIELD = '授权写路径';

export const WRITE_ERROR_CODES = Object.freeze({
  notAuthorized: 'write_path_not_authorized',
  invalid: 'write_path_invalid',
  protected: 'write_path_protected',
  manifestInvalid: 'write_manifest_invalid',
  readonly: 'write_mode_readonly',
  actionNotAllowed: 'employee_action_not_allowed',
  noLedgerWrite: 'employee_no_ledger_write',
  otherStage: 'employee_no_other_stage',
  memoryFile: 'employee_no_memory_file',
  presetUnavailable: 'preset_unavailable',
  sessionPendingCleanup: 'session_pending_cleanup',
});

/** 权限边界预设：缺失时必须阻断，不能摘预设降级。worker* 变体与 explorer 同属权限预设。 */
export const PERMISSION_PRESETS = Object.freeze(['worker', 'explorer', 'discuss', 'cordis', 'chat', 'minimal', 'ptc', 'orchestrator']);

/**
 * 显式允许「缺失时摘预设重开一次」的偏好型预设白名单；缺省为空。
 * 只有明确列在这里、且不属于权限预设的名字才允许降级（代码级显式白名单）。
 */
export const FALLBACK_ALLOWED_PRESETS = [];

/** 预设分类：'permission' | 'preference' | 'unknown'。 */
export function classifyPreset(name, allowed = FALLBACK_ALLOWED_PRESETS) {
  const value = nonEmpty(name).toLowerCase();
  if (value === '') return 'unknown';
  if (value === 'worker' || value.startsWith('worker-') || value.startsWith('worker_')) return 'permission';
  if (PERMISSION_PRESETS.includes(value)) return 'permission';
  const list = Array.isArray(allowed) ? allowed : [];
  if (list.some(item => nonEmpty(item).toLowerCase() === value)) return 'preference';
  return 'unknown';
}

/** 员工侧预设（worker* 与 explorer）；只用于识别员工受众/在途，不授予任何写权限。 */
export function isEmployeePreset(preset) {
  const value = nonEmpty(preset).toLowerCase();
  return /^worker/iu.test(value) || value === 'explorer';
}

/** 预设 → 受众（商讨窗由 discuss / cordis 映射；worker* 与 explorer 为员工）。 */
export function audienceOfPresetName(preset) {
  const value = nonEmpty(preset).toLowerCase();
  if (value === '') return null;
  if (isEmployeePreset(value)) return '员工';
  if (value === 'discuss' || value === 'cordis') return '商讨窗';
  return null;
}

/** 预设是否商讨预设。 */
export function isDiscussPreset(preset) {
  const value = nonEmpty(preset).toLowerCase();
  return value === 'discuss' || value === 'cordis';
}

/** 账本环节 → 任务模式：只认结构化字段 任务模式，查不到/非法一律 unknown（最严）。 */
export function modeOfStage(stage) {
  const raw = nonEmpty(stage?.[TASK_MODE_FIELD]);
  if (raw === '实施') return 'implement';
  if (raw === '只读探查') return 'inspect';
  return 'unknown';
}

/** 环节目录最后一段（与 guard.ownStageDirName 同口径）。 */
export function stageDirNameOf(stage) {
  if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) return '';
  const raw = String(stage['目录'] ?? '').trim().replace(/[\\/]+/gu, '\\').replace(/\\+$/u, '');
  const index = raw.lastIndexOf('\\');
  const stored = index === -1 ? raw : raw.slice(index + 1);
  if (stored !== '') return stored;
  const id = nonEmpty(stage['id']);
  if (id === '') return '';
  const title = nonEmpty(stage['名称']);
  return title === '' ? id : `${id}_${title}`;
}

const GENERATED_LEDGER_SCRIPTS = Object.freeze([
  '现状生成.py', '简报生成.py', '交接包生成.py', '摘要索引生成.py', '生成规则模板.py', '复盘生成.py',
]);

const PROTECTED_TOP_DIRS = Object.freeze(['总控', '归档', '.git', '成品\\发布', '成品\\规则精简', '成品\\证据']);

function isSameOrUnder(relLower, prefixLower) {
  return relLower === prefixLower || relLower.startsWith(`${prefixLower}\\`);
}

/**
 * 受保护路径（相对工程根、归一化小写）判定；返回原因或空串。
 * 任何登记项目 账本 数据、总控、员工规则/根规则、设置与登记表、.git、封存/验收证据、
 * 成品发布、规则模板/生成脚本、其他环节员工资料目录都在这里拒绝。
 * 本环节自己的目录不计为受保护（由调用方先判 ownStage）。
 */
export function protectedPathReason(relLower, options = {}) {
  const rel = nonEmpty(relLower).replace(/\//gu, '\\').toLowerCase();
  if (rel === '') return '';
  const ownStageLower = nonEmpty(options.ownStageDir).toLowerCase();
  const base = path.posix.basename(rel.replace(/\\/gu, '/'));
  if (base === '指挥项目.json' || base === '超级智能体-设置.json') return '登记表或设置文件';
  if (rel === 'agents.md' || rel === '员工资料\\agents.md' || rel === '员工资料\\.dsh-root' || base === '.dsh-root') {
    return '规则文件';
  }
  for (const dir of PROTECTED_TOP_DIRS) {
    if (isSameOrUnder(rel, dir)) return `受保护目录 ${dir}`;
  }
  if (/^成品\\[^\\]+\.py$/u.test(rel)) return '成品顶层生成/门禁脚本';
  if (isSameOrUnder(rel, '账本')) {
    const inside = rel === '账本' ? '' : rel.slice('账本\\'.length);
    const isPy = inside.toLowerCase().endsWith('.py');
    if (!isPy) return '账本数据文件';
    if (GENERATED_LEDGER_SCRIPTS.includes(inside)) return `账本生成脚本 ${inside}`;
    return '';
  }
  if (isSameOrUnder(rel, '员工资料')) {
    if (ownStageLower !== '') {
      const ownRel = `员工资料\\${ownStageLower}`;
      if (rel === ownRel || rel.startsWith(`${ownRel}\\`)) return '';
    }
    return '其他环节的 员工资料 目录';
  }
  return '';
}

/**
 * P14/G6 商讨方案文档路径判定：仅认
 * `总控\成品\商讨-<主题>\成品\<名称>.md` 这一种相对工程根的路径（写指 write/edit/apply_patch）。
 *
 * - 五段固定：总控 / 成品 / 商讨-<主题>（主题非空）/ 成品 / <名称>.md（扩展名 .md，不区分大小写）；
 * - 只允许这一层的直接 `.md` 文件：更深子目录、非 .md、空文件名、`..`/`.`/多余分隔符一律不命中；
 * - 只给商讨窗的受保护路径放行用，不改变其他受保护路径与其他角色。
 * @param relPath 相对工程根的路径（任意斜杠与大小写）
 * @returns {boolean} 是否命中商讨方案文档路径
 */
export function isDiscussPlanDocumentPath(relPath) {
  const raw = nonEmpty(relPath);
  if (raw === '') return false;
  const unified = raw.replace(/\//gu, '\\').replace(/\\+/gu, '\\').replace(/^\\+|\\+$/gu, '');
  if (unified === '') return false;
  const segments = unified.split('\\');
  if (segments.length !== 5) return false;
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) return false;
  const lower = segments.map(segment => segment.toLowerCase());
  if (lower[0] !== '总控' || lower[1] !== '成品' || lower[3] !== '成品') return false;
  const topic = segments[2];
  if (!/^商讨-.+$/u.test(topic) || topic.slice('商讨-'.length).trim() === '') return false;
  const file = segments[4];
  if (file.length <= 3 || !/\.md$/iu.test(file)) return false;
  if (file.slice(0, -3).trim() === '') return false;
  return true;
}

function realParentInsideProject(projectRoot, rel) {
  const root = nonEmpty(projectRoot);
  if (root === '') return true;
  let rootReal;
  try {
    rootReal = fs.realpathSync.native(root);
  } catch {
    try { rootReal = fs.realpathSync(root); } catch { return true; }
  }
  const target = path.resolve(root, rel.replace(/\\/gu, path.sep));
  let probe = target;
  for (;;) {
    try {
      const real = fs.realpathSync.native(probe);
      const relInside = path.relative(rootReal, real);
      if (relInside === '' || (!relInside.startsWith('..') && !path.isAbsolute(relInside))) return true;
      // 探到已存在的父路径：目标不存在时把未存在部分拼回实际父路径再判。
      if (probe !== target) {
        const rest = path.relative(probe, target);
        const full = path.join(real, rest);
        const rel2 = path.relative(rootReal, full);
        return rel2 === '' || (!rel2.startsWith('..') && !path.isAbsolute(rel2));
      }
      return false;
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        const parent = path.dirname(probe);
        if (parent === probe) return false;
        probe = parent;
        continue;
      }
      return false;
    }
  }
}

function normalizeManifestEntry(raw) {
  if (typeof raw !== 'string') return { ok: false, code: WRITE_ERROR_CODES.manifestInvalid, message: '授权写路径每一项必须是字符串。' };
  const original = raw.trim();
  if (original === '') return { ok: false, code: WRITE_ERROR_CODES.manifestInvalid, message: '授权写路径不能有空项。' };
  if (/[\0\r\n\t]/u.test(original)) return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径含控制字符：${JSON.stringify(raw)}` };
  if (/^[A-Za-z]:/u.test(original) || original.startsWith('\\') || original.startsWith('/')) {
    return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径必须是相对工程根的路径，不能是绝对路径或 UNC：${original}` };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(original)) {
    return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径不能是 URL/UNC：${original}` };
  }
  if (original.includes(':')) return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径不能含盘符或冒号：${original}` };
  const isPrefix = /[\\/]$/u.test(original);
  const unified = original.replace(/[\\/]+/gu, '\\');
  const segments = unified.split('\\').filter(segment => segment !== '');
  const kept = [];
  for (const segment of segments) {
    if (segment === '.') continue;
    if (segment === '..') {
      return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径不能含 .. 段或越出工程根：${original}` };
    }
    kept.push(segment);
  }
  if (kept.length === 0) return { ok: false, code: WRITE_ERROR_CODES.invalid, message: `写路径为空或只有分隔符：${original}` };
  const rel = kept.join('\\');
  return { ok: true, rel, isPrefix };
}

/**
 * 校验并规范化授权写路径清单。
 * @param raw 字符串数组；undefined/null 当作空清单（无额外权限，不算坏清单）
 * @param options.projectRoot 本环节所属工程根；options.ownStageDir 本环节目录名；options.taskType 实施/只读探查
 * @returns {{ok:boolean, code:string, errors:string[], paths:string[]}}
 */
export function validateWritePaths(raw, options = {}) {
  if (raw === undefined || raw === null) return { ok: true, code: '', errors: [], paths: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, code: WRITE_ERROR_CODES.manifestInvalid, errors: ['授权写路径必须是字符串数组。'], paths: [] };
  }
  const taskType = nonEmpty(options.taskType);
  if (taskType === '只读探查' && raw.length > 0) {
    return {
      ok: false,
      code: WRITE_ERROR_CODES.manifestInvalid,
      errors: ['只读探查模式不允许授权写路径（writePaths 必须为空）。'],
      paths: [],
    };
  }
  const ownStageDir = nonEmpty(options.ownStageDir);
  const projectRoot = nonEmpty(options.projectRoot);
  const paths = [];
  const errors = [];
  let firstCode = '';
  for (const item of raw) {
    const normalized = normalizeManifestEntry(item);
    if (!normalized.ok) {
      errors.push(normalized.message);
      if (firstCode === '') firstCode = normalized.code;
      continue;
    }
    const relLower = normalizePath(normalized.rel);
    if (relLower === '') {
      errors.push(`写路径无效：${String(item)}`);
      if (firstCode === '') firstCode = WRITE_ERROR_CODES.invalid;
      continue;
    }
    const ownLower = ownStageDir === '' ? '' : normalizePath(`员工资料\\${ownStageDir}`);
    const isOwnStage = ownLower !== '' && (relLower === ownLower || relLower.startsWith(`${ownLower}\\`));
    if (!isOwnStage) {
      const why = protectedPathReason(relLower, { ownStageDir });
      if (why !== '') {
        errors.push(`写路径受保护（${why}）：${normalized.rel}`);
        if (firstCode === '') firstCode = WRITE_ERROR_CODES.protected;
        continue;
      }
    }
    if (!realParentInsideProject(projectRoot, normalized.rel)) {
      errors.push(`写路径经符号链接逃出工程根：${normalized.rel}`);
      if (firstCode === '') firstCode = WRITE_ERROR_CODES.invalid;
      continue;
    }
    const stored = normalized.isPrefix && !normalized.rel.endsWith('\\') ? `${normalized.rel}\\` : normalized.rel;
    if (!paths.some(existing => normalizePath(existing) === normalizePath(stored))) paths.push(stored);
  }
  if (errors.length > 0) return { ok: false, code: firstCode || WRITE_ERROR_CODES.invalid, errors, paths: [] };
  return { ok: true, code: '', errors: [], paths };
}

function readProjectLedger(project, explicitLedger, ledgers, loadLedger) {
  if (explicitLedger !== undefined) {
    if (explicitLedger === null) return { status: 'unreadable', value: null };
    return { status: 'ok', value: explicitLedger };
  }
  if (project === null || typeof project !== 'object') return { status: 'none', value: null };
  const file = nonEmpty(project['账本']);
  if (file === '') return { status: 'none', value: null };
  if (typeof loadLedger === 'function') {
    let loaded;
    try {
      loaded = loadLedger(file);
    } catch {
      return { status: 'unreadable', value: null };
    }
    if (loaded !== null && typeof loaded === 'object' && typeof loaded.status === 'string'
      && Object.prototype.hasOwnProperty.call(loaded, 'value')) {
      if (loaded.status === 'ok') return { status: 'ok', value: loaded.value };
      if (loaded.status === 'missing') return { status: 'missing', value: null };
      return { status: 'unreadable', value: null };
    }
    if (loaded === null || loaded === undefined) return { status: 'missing', value: null };
    return { status: 'ok', value: loaded };
  }
  if (ledgers !== null && ledgers !== undefined && typeof ledgers === 'object') {
    const key = normalizePath(file);
    if (Object.prototype.hasOwnProperty.call(ledgers, key)) {
      const value = ledgers[key];
      return value === null || value === undefined
        ? { status: 'missing', value: null }
        : { status: 'ok', value };
    }
  }
  const read = readJsonFile(file);
  if (!read.exists) return { status: 'missing', value: null };
  if (read.error !== undefined) return { status: 'unreadable', value: null };
  return { status: 'ok', value: read.value };
}

function findStageOfWindow(ledger, sessionId) {
  if (ledger === null || typeof ledger !== 'object' || Array.isArray(ledger)) return null;
  const stages = Array.isArray(ledger['环节']) ? ledger['环节'] : [];
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    if (nonEmpty(stage['员工窗口']) === sessionId) return stage;
  }
  return null;
}

/**
 * 唯一身份/任务模式/受众解析。
 * @param options.registry 已读 canonical 登记表（优先；否则用 options.registryFile 现读）
 * @param options.registryFile 登记表路径
 * @param options.sessionId 会话 id
 * @param options.cwd 会话工作目录
 * @param options.headerPreset 会话头 agentPreset（可选）
 * @param options.ledger 显式账本值（单账本判角色用，如 board.switchGate）
 * @param options.ledgerFile 显式账本路径（与 ledger 配套）
 * @param options.loadLedger 可选只读注入：file => {status:'ok'|'missing'|'unreadable'|'broken', value}
 *   （提示装配传装配内共享读取器；执行守卫不传，保持每次现读）
 * @param options.project 显式项目对象（可空；用于无 cwd 但已知项目）
 * @param options.projectRoot 显式工程根（可空）
 * @returns 结构化解析结果，不抛异常
 */
export function resolveWindowIdentity(options = {}) {
  const sessionId = nonEmpty(options.sessionId);
  const cwd = nonEmpty(options.cwd);
  const headerPreset = nonEmpty(options.headerPreset ?? options.header?.agentPreset ?? options.preset);
  let registry = options.registry;
  if (registry === undefined || registry === null) {
    registry = options.registryFile !== undefined && options.registryFile !== null
      ? readRegistry(options.registryFile)
      : readRegistry(defaultRegistryFile());
  }
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  const singleLedger = options.ledger !== undefined;
  let project = options.project !== undefined ? options.project : null;
  if (project === null && projects.length > 0 && cwd !== '') project = matchProject(registry, cwd);
  if (project === null && singleLedger) {
    project = {
      名: nonEmpty(options.projectName),
      根: nonEmpty(options.projectRoot),
      账本: nonEmpty(options.ledgerFile),
    };
  }
  const matchedRead = readProjectLedger(project, singleLedger ? options.ledger : undefined, options.ledgers, options.loadLedger);
  const matchedLedger = matchedRead.value;
  const matchedOrchestrator = orchestratorIdOfLedger(matchedLedger);

  const base = {
    ok: false,
    reason: '',
    role: 'unregistered',
    mode: 'unknown',
    audience: null,
    project: null,
    ledgerFile: null,
    ledger: null,
    stage: null,
    writePaths: [],
    manifest: { ok: true, code: '', errors: [], raw: null },
    identity: {
      sessionId,
      cwd,
      headerPreset,
      orchestrator: '',
      employeeWindow: false,
      byWorkerPreset: false,
      inheritedIgnored: true,
      registered: false,
    },
  };

  if (sessionId === '') return { ...base, reason: 'no_session', project: project ?? null, ledger: matchedLedger ?? null, ledgerFile: nonEmpty(project?.['账本']) || null };

  // ① 本会话 == 命中项目账本 总控.sessionId → orchestrator
  if (project !== null && sessionId !== '' && matchedOrchestrator === sessionId) {
    return {
      ...base,
      ok: matchedRead.status === 'ok',
      reason: matchedRead.status === 'ok' ? '' : `ledger_${matchedRead.status}`,
      role: 'orchestrator',
      mode: 'unknown',
      audience: '总控',
      project,
      ledgerFile: nonEmpty(project['账本']) || null,
      ledger: matchedLedger,
      identity: {
        ...base.identity,
        orchestrator: matchedOrchestrator,
        employeeWindow: false,
        registered: false,
      },
    };
  }

  // ② 会话在任一已登记项目账本的 环节[].员工窗口（或环节绑定）→ employee
  let hitProject = null;
  let hitLedger = null;
  let hitStage = null;
  let hitLedgerStatus = 'none';
  const scanProjects = singleLedger ? [project] : projects;
  for (const item of scanProjects) {
    if (item === null || typeof item !== 'object') continue;
    let ledgerValue;
    let status;
    if (singleLedger && item === project) {
      status = options.ledger === null ? 'unreadable' : 'ok';
      ledgerValue = options.ledger;
    } else {
      const read = readProjectLedger(item, undefined, options.ledgers, options.loadLedger);
      status = read.status;
      ledgerValue = read.value;
    }
    const stage = findStageOfWindow(ledgerValue, sessionId);
    if (stage !== null) {
      hitProject = item;
      hitLedger = ledgerValue;
      hitStage = stage;
      hitLedgerStatus = status;
      break;
    }
  }
  if (hitStage === null && !singleLedger && project !== null && matchedLedger !== null) {
    // 显式 project（未出现在 registry 项目列表里）也算一次本账本判定。
    const stage = findStageOfWindow(matchedLedger, sessionId);
    if (stage !== null) {
      hitProject = project;
      hitLedger = matchedLedger;
      hitStage = stage;
      hitLedgerStatus = matchedRead.status;
    }
  }
  const byWorkerPreset = isEmployeePreset(headerPreset);
  if (hitStage !== null) {
    const owningProject = hitProject;
    const dirName = stageDirNameOf(hitStage);
    const taskMode = modeOfStage(hitStage);
    const rawPaths = hitStage[WRITE_PATHS_FIELD];
    const manifestCheck = taskMode === 'implement'
      ? validateWritePaths(rawPaths, {
        projectRoot: nonEmpty(options.projectRoot) || nonEmpty(owningProject?.['根']),
        ownStageDir: dirName,
        taskType: '实施',
      })
      : (taskMode === 'inspect'
        ? validateWritePaths(rawPaths, {
          projectRoot: nonEmpty(options.projectRoot) || nonEmpty(owningProject?.['根']),
          ownStageDir: dirName,
          taskType: '只读探查',
        })
        : { ok: Array.isArray(rawPaths) || rawPaths === undefined || rawPaths === null, code: '', errors: [], paths: [] });
    const audience = isDiscussPreset(headerPreset)
      ? '商讨窗'
      : '员工';
    return {
      ...base,
      ok: hitLedgerStatus === 'ok',
      reason: hitLedgerStatus === 'ok' ? '' : (hitLedgerStatus === 'none' ? '' : `ledger_${hitLedgerStatus}`),
      role: 'employee',
      mode: taskMode,
      audience,
      project: owningProject,
      ledgerFile: nonEmpty(owningProject?.['账本']) || null,
      ledger: hitLedger,
      stage: {
        id: nonEmpty(hitStage['id']),
        名称: nonEmpty(hitStage['名称']),
        目录: nonEmpty(hitStage['目录']),
        dirName,
        状态: nonEmpty(hitStage['状态']),
        任务模式: nonEmpty(hitStage[TASK_MODE_FIELD]),
        授权写路径: Array.isArray(rawPaths) ? rawPaths.slice() : rawPaths ?? null,
      },
      writePaths: taskMode === 'implement' && manifestCheck.ok ? manifestCheck.paths : [],
      manifest: {
        ok: manifestCheck.ok,
        code: manifestCheck.code || '',
        errors: manifestCheck.errors || [],
        raw: rawPaths ?? null,
      },
      identity: {
        ...base.identity,
        orchestrator: orchestratorIdOfLedger(hitLedger),
        employeeWindow: true,
        byWorkerPreset,
        registered: true,
      },
    };
  }

  // ③ 未登记但会话头预设为 worker* 或 explorer 的在途员工 → employee（按 cwd 命中项目）
  if (byWorkerPreset) {
    const projectStatus = project === null ? 'not_registered' : (cwd === '' ? 'no_cwd' : '');
    return {
      ...base,
      ok: matchedRead.status === 'ok',
      reason: projectStatus !== '' ? projectStatus : (matchedRead.status === 'ok' ? '' : `ledger_${matchedRead.status}`),
      role: 'employee',
      mode: 'unknown',
      audience: isDiscussPreset(headerPreset) ? '商讨窗' : '员工',
      project: project ?? null,
      ledgerFile: nonEmpty(project?.['账本']) || null,
      ledger: matchedLedger,
      identity: {
        ...base.identity,
        orchestrator: matchedOrchestrator,
        employeeWindow: false,
        byWorkerPreset: true,
        registered: false,
      },
    };
  }

  // ④ cwd 命中已登记项目 → normal；未命中或未登记 → unregistered
  if (project !== null) {
    const discuss = isDiscussPreset(headerPreset);
    return {
      ...base,
      ok: matchedRead.status === 'ok',
      reason: matchedRead.status === 'ok' ? '' : (matchedRead.status === 'none' ? '' : `ledger_${matchedRead.status}`),
      role: 'normal',
      mode: discuss ? 'discuss' : 'unknown',
      audience: discuss ? '商讨窗' : audienceOfPresetName(headerPreset),
      project,
      ledgerFile: nonEmpty(project['账本']) || null,
      ledger: matchedLedger,
      identity: {
        ...base.identity,
        orchestrator: matchedOrchestrator,
        employeeWindow: false,
        byWorkerPreset: false,
        registered: false,
      },
    };
  }
  return { ...base, reason: 'no_cwd', project: null, ledger: null };
}

/** 与 resolveWindowIdentity 配套：找总控所在项目（只读旧兼容演示用）。 */
export function findOrchestratorProjectOf(registry, sessionId) {
  return findOrchestratorProject(registry, sessionId);
}

/** 账本员工窗口名单薄封装（旧调用方兼容）。 */
export function employeeWindowIdsOf(ledger) {
  return employeeWindowIds(ledger);
}

/** 账本总控 id 薄封装。 */
export function orchestratorOfLedger(ledger) {
  return ledgerOrchestratorId(ledger);
}

export { defaultRegistryFile, dshHome };
