/**
 * 项目上下文与会话身份共用实现（P271，依据插件精简最终修改方案 #31）。
 *
 * 集中提供四类只读能力，供 dispatch / git / switch / board 四个调用方共用，
 * 各调用方自己的动作守卫、权限判断、错误码、返回形状与面向用户的文案仍留在原处：
 *   1. 登记表路径与读取：DSH_HOME、DSH_PROJECT_REGISTRY、显式 registryFile 覆盖；失败不抛异常。
 *   2. 路径归一与最长前缀工程匹配：统一斜杠、盘符大小写、尾分隔符与 . / .. 段。
 *   3. 账本身份原语：总控 sessionId、员工窗口名单、按会话找总控项目 / 员工窗项目。
 *   4. 基本角色（orchestrator / employee / normal / unregistered）与工程上下文组合。
 *
 * 本文件纯 Node（fs / os / path），不引入新依赖，不写任何文件；无法确认时返回空值或
 * `{ ok:false, reason }`，由调用方按旧代码各自的失败码与文案处理。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 去首尾空白的字符串；非字符串一律当作空串。
 * @param value 任意值
 * @returns {string}
 */
export function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 宿主数据目录：读 DSH_HOME，缺省 ~/.dsh-new；运行期算，不写死任何机器的绝对路径。
 * @param env 默认 process.env（单测可传对象）
 * @returns {string}
 */
export function dshHome(env = process.env) {
  const configured = nonEmpty(env?.DSH_HOME);
  return configured === '' ? path.join(os.homedir(), '.dsh-new') : configured;
}

/**
 * 项目登记表默认路径：DSH_PROJECT_REGISTRY 优先（与 记账.py / 讨论现状卡同口径），
 * 否则 <DSH_HOME>/storages/指挥项目.json。
 * @param env 默认 process.env
 * @returns {string}
 */
export function defaultRegistryFile(env = process.env) {
  const explicit = nonEmpty(env?.DSH_PROJECT_REGISTRY);
  if (explicit !== '') return explicit;
  return path.join(dshHome(env), 'storages', '指挥项目.json');
}

/**
 * 登记表路径：显式 registryFile（config / 函数参数）优先，空则回落 defaultRegistryFile。
 * @param configured 显式路径
 * @param env 默认 process.env
 * @returns {string}
 */
export function registryFileOf(configured, env = process.env) {
  const explicit = nonEmpty(configured);
  return explicit === '' ? defaultRegistryFile(env) : explicit;
}

/**
 * 读 JSON 文件，不抛异常；去 BOM 后解析。
 * @param file 路径；非字符串或空串按不存在处理
 * @returns {{exists:false} | {exists:true,value:unknown} | {exists:true,error:Error}}
 */
export function readJsonFile(file) {
  if (typeof file !== 'string' || file === '') return { exists: false };
  if (!fs.existsSync(file)) return { exists: false };
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    return { exists: true, value: JSON.parse(text) };
  } catch (error) {
    return { exists: true, error };
  }
}

/**
 * 路径归一（Windows 口径）：斜杠统一为反斜杠并折叠重复分隔符、去掉尾分隔符、
 * 消解 . 与 .. 段（绝对路径不越过根）、全部小写。空串返回空串。
 * @param value 路径文本；非字符串按空串
 * @returns {string}
 */
export function normalizePath(value) {
  const raw = nonEmpty(value);
  if (raw === '') return '';
  let unified = raw.replace(/[\\/]+/gu, '\\');
  const drive = /^([A-Za-z]:)(?=\\|$)/u.exec(unified);
  const prefix = drive === null ? '' : drive[1];
  if (prefix !== '') unified = unified.slice(prefix.length);
  const absolute = unified.startsWith('\\');
  const segments = unified.split('\\').filter(segment => segment !== '');
  const stack = [];
  for (const segment of segments) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
        continue;
      }
      if (absolute || prefix !== '') continue;
      stack.push(segment);
      continue;
    }
    stack.push(segment);
  }
  const body = stack.join('\\');
  const joined = prefix !== ''
    ? `${prefix}${absolute ? '\\' : ''}${body}`
    : `${absolute ? '\\' : ''}${body}`;
  return joined.toLowerCase();
}

/**
 * target 是否落在 root 之下（含 root 本身），两边先 normalizePath。
 * @param target 目标路径
 * @param root 根路径
 * @returns {boolean} 任一边为空或不是字符串时 false
 */
export function isInsidePath(target, root) {
  const base = normalizePath(root);
  if (base === '') return false;
  const key = normalizePath(target);
  if (key === '') return false;
  return key === base || key.startsWith(`${base}\\`);
}

/**
 * 最长前缀工程匹配（通用条目）：按 rootOf(item) 取根，归一后比较，
 * cwd 必须等于根或在其下（边界必须是分隔符，避免 A 吃掉 A-子工程）。同长取登记表先出现的。
 * @param entries 条目数组（任意形状，由 rootOf 取根）
 * @param cwd 调用方工作目录
 * @param rootOf 取根函数，默认 item['根']
 * @returns {{item:object, root:string, length:number}|null} 无命中或 cwd 为空时 null
 */
export function matchProjectByRoot(entries, cwd, rootOf = item => item?.['根']) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return null;
  const target = normalizePath(cwd);
  if (target === '') return null;
  const list = Array.isArray(entries) ? entries : [];
  let best = null;
  let bestLength = -1;
  for (const item of list) {
    let rootValue = '';
    try {
      rootValue = rootOf(item);
    } catch {
      rootValue = '';
    }
    const root = normalizePath(rootValue);
    if (root === '') continue;
    if (target !== root && !target.startsWith(`${root}\\`)) continue;
    if (root.length > bestLength) {
      best = { item, root, length: root.length };
      bestLength = root.length;
    }
  }
  return best;
}

/**
 * 最长前缀工程匹配（canonical 登记表：{ 项目: [{根, 账本, 名}] } 或项目数组）。
 * @param registry readRegistry 回包或项目数组
 * @param cwd 工作目录
 * @returns {object|null} 命中的项目条目（原对象）；无命中 null
 */
export function matchProject(registry, cwd) {
  const projects = Array.isArray(registry) ? registry : (Array.isArray(registry?.['项目']) ? registry['项目'] : []);
  const hit = matchProjectByRoot(projects, cwd, item => item?.['根']);
  return hit === null ? null : hit.item;
}

/**
 * 根与 cwd 逐字相等（归一后）的项目；接管建档的「已登记且精确命中」只看这一条。
 * @param registry canonical 登记表
 * @param cwd 工作目录
 * @returns {object|null}
 */
export function exactProject(registry, cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return null;
  const target = normalizePath(cwd);
  if (target === '') return null;
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  return projects.find(project => normalizePath(project?.['根']) === target) ?? null;
}

/**
 * 控制账本所属项目：登记表「默认」那条优先，其次第一条项目；没有项目返回 null。
 * @param registry canonical 登记表
 * @returns {object|null}
 */
export function controlProject(registry) {
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  if (projects.length === 0) return null;
  const wanted = normalizePath(registry?.['默认根'] ?? '');
  if (wanted !== '') {
    const hit = projects.find(project => normalizePath(project?.['根']) === wanted);
    if (hit !== undefined) return hit;
  }
  return projects[0] ?? null;
}

/**
 * 读项目登记表（canonical 形状：{file, 默认根, 项目:[{名,根,账本}], ok, reason}）。
 * 失败语义：文件不存在 → reason 'missing'；JSON 坏了或顶层不是对象 → 'broken'；
 * 没有一条同时带非空 根 与 账本 的有效项目 → 'empty'；以上 ok:false、项目:[]，不抛异常。
 * @param file 登记表路径；空则用 defaultRegistryFile()
 * @returns {{file:string, 默认根:string|null, 项目:Array<{名:string,根:string,账本:string}>, ok:boolean, reason:'ok'|'missing'|'broken'|'empty'}}
 */
export function readRegistry(file) {
  const target = nonEmpty(file) === '' ? defaultRegistryFile() : file;
  const base = { file: target, 默认根: null, 项目: [] };
  const read = readJsonFile(target);
  if (!read.exists) return { ...base, ok: false, reason: 'missing' };
  if (read.error !== undefined) return { ...base, ok: false, reason: 'broken' };
  const raw = read.value;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...base, ok: false, reason: 'broken' };
  }
  const list = Array.isArray(raw['项目']) ? raw['项目'] : [];
  const projects = [];
  for (const item of list) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const root = nonEmpty(item['根']);
    const ledger = nonEmpty(item['账本']);
    if (root === '' || ledger === '') continue;
    projects.push({ 名: nonEmpty(item['名']) || root, 根: root, 账本: ledger });
  }
  return {
    file: target,
    默认根: nonEmpty(raw['默认']) || null,
    项目: projects,
    ok: projects.length > 0,
    reason: projects.length > 0 ? 'ok' : 'empty',
  };
}

/**
 * 账本里 总控.sessionId 的原值（不 trim）；不是字符串按空串。
 * @param ledger 账本 JSON 值
 * @returns {string}
 */
export function ledgerOrchestratorId(ledger) {
  const id = ledger !== null && typeof ledger === 'object' ? ledger['总控']?.sessionId : undefined;
  return typeof id === 'string' ? id : '';
}

/**
 * 账本里 总控.sessionId（去首尾空白）；没有/非字符串为空串。
 * @param ledger 账本 JSON 值
 * @returns {string}
 */
export function orchestratorIdOfLedger(ledger) {
  return nonEmpty(ledgerOrchestratorId(ledger));
}

/**
 * 读账本文件里的 总控.sessionId 原值；文件不存在、坏 JSON 或字段非字符串都返回空串，不抛异常。
 * 需要「null 表示不可用」的调用方自行把空串转成 null。
 * @param file 账本路径
 * @returns {string}
 */
export function readOrchestrator(file) {
  const read = readJsonFile(file);
  if (!read.exists || read.error !== undefined) return '';
  return ledgerOrchestratorId(read.value);
}

/**
 * 账本 `环节[].员工窗口` 里的会话 id：去空白、跳过空值与非对象环节、去重。
 * 结构不对（环节不是数组、账本不是对象）按「没有」处理，不抛异常。
 * @param ledger 账本 JSON 值
 * @returns {string[]}
 */
export function employeeWindowIds(ledger) {
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const ids = [];
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    const id = nonEmpty(stage['员工窗口']);
    if (id !== '') ids.push(id);
  }
  return [...new Set(ids)];
}

/**
 * 读账本文件并取员工窗口名单；文件不存在 / 坏 JSON 返回空数组，不抛异常。
 * @param file 账本路径
 * @returns {string[]}
 */
export function readEmployeeWindowIds(file) {
  const read = readJsonFile(file);
  if (!read.exists || read.error !== undefined) return [];
  return employeeWindowIds(read.value);
}

/**
 * 登记表里全部项目账本的员工窗口并集（跨项目员工窗判定用；坏账本跳过）。
 * @param registry canonical 登记表
 * @returns {string[]} 去重后的会话 id
 */
export function registeredEmployeeWindowIds(registry) {
  const ids = [];
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  for (const project of projects) {
    ids.push(...readEmployeeWindowIds(project?.['账本']));
  }
  return [...new Set(ids)];
}

/**
 * 登记表里哪些项目的账本把某会话记成员工窗（跨项目也认）。
 * @param registry canonical 登记表
 * @param sessionId 会话 id（去空白）
 * @returns {object[]} 命中的项目条目，按登记表顺序
 */
export function employeeWindowProjects(registry, sessionId) {
  const id = nonEmpty(sessionId);
  if (id === '') return [];
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  return projects.filter(project => readEmployeeWindowIds(project?.['账本']).includes(id));
}

/**
 * 登记表里哪个项目账本的 总控.sessionId 等于本会话（按登记表顺序取第一个）。
 * @param registry canonical 登记表
 * @param sessionId 会话 id（去空白）
 * @returns {object|null}
 */
export function findOrchestratorProject(registry, sessionId) {
  const id = nonEmpty(sessionId);
  if (id === '') return null;
  const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : [];
  for (const project of projects) {
    if (project === null || typeof project !== 'object' || Array.isArray(project)) continue;
    if (nonEmpty(readOrchestrator(project?.['账本'])) === id) return project;
  }
  return null;
}

/**
 * 员工窗口径（P284 起与唯一身份解析一致）：
 * 只认账本登记/结构绑定的员工窗；「继承」不再是身份来源（只留 UI 与旧兼容读取）。
 * @param judged { employeeWindow }（其余旧字段忽略）
 * @returns {boolean}
 */
export function countsAsEmployee(judged) {
  const source = judged !== null && typeof judged === 'object' ? judged : {};
  return source.employeeWindow === true;
}

/**
 * 基本角色：orchestrator > employee > normal / unregistered。
 * 总控最优先；命中不到项目（project 为 null/undefined）且不是总控/员工时为 unregistered。
 * @param judged { sessionId, orchestrator, inherited, employeeWindow, project }
 * @returns {'orchestrator'|'employee'|'normal'|'unregistered'}
 */
export function roleOf(judged) {
  const source = judged !== null && typeof judged === 'object' ? judged : {};
  const sessionId = nonEmpty(source.sessionId);
  const orchestrator = nonEmpty(source.orchestrator);
  if (sessionId !== '' && orchestrator !== '' && sessionId === orchestrator) return 'orchestrator';
  if (countsAsEmployee(source)) return 'employee';
  if (source.project === null || source.project === undefined) return 'unregistered';
  return 'normal';
}

/**
 * 从一本账本取身份快照：总控（去空白）、员工窗口名单（去空白去重）、本会话是否在名单里。
 * @param ledger 账本 JSON 值
 * @param sessionId 会话 id
 * @returns {{orchestrator:string, employeeWindows:string[], employeeWindow:boolean}}
 */
export function ledgerIdentityOf(ledger, sessionId) {
  const orchestrator = orchestratorIdOfLedger(ledger);
  const employeeWindows = employeeWindowIds(ledger);
  const sid = nonEmpty(sessionId);
  return {
    orchestrator,
    employeeWindows,
    employeeWindow: sid !== '' && employeeWindows.includes(sid),
  };
}

/**
 * 工程上下文：登记表 + cwd → 命中项目并从该项目账本读值。
 * reason：'ok' | 'missing' | 'broken' | 'empty' | 'no_cwd' | 'not_registered' |
 *         'ledger_missing' | 'ledger_unreadable'；任何失败都不抛异常。
 * @param options.registry 已读 canonical 登记表（优先）
 * @param options.registryFile 登记表路径（没有 registry 时现读）
 * @param options.cwd 工作目录
 * @returns {{ok:boolean, reason:string, registry:object|null, project:object|null, ledger:unknown, ledgerFile:string|null}}
 */
export function projectContextOf(options = {}) {
  const registry = options.registry !== undefined && options.registry !== null
    ? options.registry
    : readRegistry(options.registryFile);
  const base = { registry, project: null, ledger: null, ledgerFile: null };
  if (registry === null || typeof registry !== 'object' || registry.ok !== true) {
    return { ok: false, reason: registry?.reason ?? 'missing', ...base };
  }
  const cwd = nonEmpty(options.cwd);
  if (cwd === '') return { ok: false, reason: 'no_cwd', ...base };
  const project = matchProject(registry, cwd);
  if (project === null) return { ok: false, reason: 'not_registered', ...base };
  const ledgerFile = project['账本'];
  const read = readJsonFile(ledgerFile);
  if (!read.exists) return { ok: false, reason: 'ledger_missing', ...base, project, ledgerFile };
  if (read.error !== undefined) return { ok: false, reason: 'ledger_unreadable', ...base, project, ledgerFile };
  return { ok: true, reason: 'ok', ...base, project, ledger: read.value, ledgerFile };
}

/**
 * 会话身份上下文：工程命中（可空）+ 账本 + 总控 + 员工窗 + 基本角色。
 * 工程 / 账本无法确认时 project / ledger / orchestrator 为空、role 退回 unregistered（除非 opts.ledger 已给出），
 * 不抛异常；调用方按自己的错误码与返回形状消费结果。
 * @param options.registry / options.registryFile / options.cwd / options.sessionId
 * @param options.ledger 显式账本值（不传就用 cwd 命中项目账本）
 * @param options.inherited 本会话是否在指挥开关「继承」里（布尔，缺省 false）
 * @returns {{ok:boolean, reason:string, registry:object|null, sessionId:string, cwd:string,
 *   project:object|null, ledgerFile:string|null, ledger:unknown, orchestrator:string,
 *   employeeWindows:string[], employeeWindow:boolean, inherited:boolean, role:string}}
 */
export function identityContextOf(options = {}) {
  const registry = options.registry !== undefined && options.registry !== null
    ? options.registry
    : readRegistry(options.registryFile);
  const sessionId = nonEmpty(options.sessionId);
  const context = projectContextOf({ registry, cwd: options.cwd });
  const project = context.project ?? null;
  const ledger = options.ledger !== undefined ? options.ledger : context.ledger;
  const identity = ledgerIdentityOf(ledger, sessionId);
  const registered = registry?.ok === true ? registeredEmployeeWindowIds(registry) : identity.employeeWindows;
  const employeeWindows = [...new Set([...identity.employeeWindows, ...registered])];
  const employeeWindow = sessionId !== '' && (identity.employeeWindow || registered.includes(sessionId));
  const inherited = options.inherited === true;
  const role = roleOf({
    sessionId,
    orchestrator: identity.orchestrator,
    inherited,
    employeeWindow,
    project,
  });
  return {
    ok: context.ok,
    reason: context.reason,
    registry,
    sessionId,
    cwd: nonEmpty(options.cwd),
    project,
    ledgerFile: context.ledgerFile,
    ledger,
    orchestrator: identity.orchestrator,
    employeeWindows,
    employeeWindow,
    inherited,
    role,
  };
}

/**
 * P298：要求范围过滤的上下文（只读、纯函数）。
 * 只认可靠来源：账本 `环节[].员工窗口` 命中本会话 → stageIds（多环节取并集，不改原数组）；
 * 目标树 confirmed+active 目标的 stageIds 与这些环节有交集 → goalIds。
 * 无可靠映射（本会话不是任何环节的员工窗口：无映射 / 总控多目标未列明）→ null，表示上下文未知，
 * 调用方只做受众与全局过滤，不排除目标/任务条（宁多不漏）。
 * 命中环节但没有任何 confirmed+active 目标关联这些环节 → goalIds=[]（上下文已确定且为空）。
 * @param ledger 账本 JSON 值（读 `环节`）
 * @param goals 归一后的目标列表（读 `source/status/stageIds/internalId`）
 * @param sessionId 本会话 id
 * @returns {{stageIds:string[], goalIds:string[]}|null}
 */
export function requirementScopeContextOf(ledger, goals, sessionId) {
  const sid = nonEmpty(sessionId);
  if (sid === '') return null;
  const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
  const stageIds = [];
  for (const stage of stages) {
    if (stage === null || typeof stage !== 'object' || Array.isArray(stage)) continue;
    if (nonEmpty(stage['员工窗口']) !== sid) continue;
    const id = nonEmpty(stage.id);
    if (id !== '' && !stageIds.includes(id)) stageIds.push(id);
  }
  if (stageIds.length === 0) return null;
  const goalIds = [];
  for (const goal of Array.isArray(goals) ? goals : []) {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) continue;
    if (goal.source !== 'confirmed' || goal.status !== 'active') continue;
    const linked = Array.isArray(goal.stageIds) ? goal.stageIds.map(nonEmpty) : [];
    if (!linked.some(id => stageIds.includes(id))) continue;
    const gid = nonEmpty(goal.internalId);
    if (gid !== '' && !goalIds.includes(gid)) goalIds.push(gid);
  }
  return { stageIds, goalIds };
}
