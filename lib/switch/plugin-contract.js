/**
 * P245：插件契约与项目适配的唯一运行期来源。
 *
 * - 插件版本、当前契约版本、最低支持契约只从包内 package.json 读取（version / dsh.contract），
 *   这里不写死任何版本数字；更新指南入口按插件安装位置在运行期推导。
 * - 项目适配记录是项目 账本\插件适配.json，只由该项目 记账.py set-adapter 写入；本模块只读，
 *   不改项目文件、不写账本。
 * - 兼容区间 [minSupportedContract, currentContract]：
 *   项目契约在区间内正常；低于 current 进入兼容模式（依赖新契约的动作拒绝或禁用，其余照常）；
 *   低于 minSupported 拒绝动作并给出更新指南入口，不写账本、不改/删项目文件；
 *   高于 current（插件回退）拒绝动作并明确提示「项目契约版本高于本插件」，不改文件、不删数据。
 * - 文件缺失视为旧项目未登记；按契约 1 运行只是现在能跑，未登记≠无需适配。
 *   总控提示写明最短适配步骤与「改项目规则/脚本先列文件与命令请用户确认」的边界，
 *   现状卡状态行用同一口径；登记到当前契约后提示消失。
 * - 所有判定都是纯读：门控只返回结论，不写任何文件；迁移工具先全部暂存、校验通过才原子替换，
 *   任一步失败按原字节回滚，不覆盖原文件、不写半完成状态。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 旧项目没有 插件适配.json 时按首个契约基线运行。 */
export const LEGACY_CONTRACT_VERSION = 1;

/** 适配记录文件名（位于项目 账本\ 下）。 */
export const ADAPTER_FILE_NAME = '插件适配.json';

/** 插件包根与入口：按当前模块安装位置推导，不写死盘符。 */
export const PLUGIN_PACKAGE_FILE = fileURLToPath(new URL('../../package.json', import.meta.url));
export const PLUGIN_GUIDE_FILE = fileURLToPath(new URL('../../更新指南.md', import.meta.url));

/** 与 记账.py 同口径的字段形状。 */
export const ADAPTER_VERSION_RE = /^[0-9]+(?:\.[0-9]+)+(?:[-+][0-9A-Za-z.-]+)?$/;
export const ADAPTER_ORDER_RE = /^P[0-9]{1,4}$/;
const ISO_WITH_ZONE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error) {
  const raw = error instanceof Error ? error.message : String(error ?? '未知原因');
  return raw.replace(/\s+/gu, ' ').trim().slice(0, 180);
}

function isIsoWithZone(value) {
  if (typeof value !== 'string' || value === '' || value !== value.trim()) return false;
  if (!ISO_WITH_ZONE_RE.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

/**
 * 读插件包 package.json 的版本与契约声明。
 * @param {string} packageFile 包内 package.json 路径（缺省按安装位置推导）
 * @returns {{ok:true, version:string, currentContract:number, minSupportedContract:number,
 *   packageFile:string, guideFile:string} | {ok:false, reason:string, packageFile:string, guideFile:string}}
 */
export function readPluginContract(packageFile = PLUGIN_PACKAGE_FILE) {
  const file = typeof packageFile === 'string' && packageFile.trim() !== ''
    ? path.resolve(packageFile)
    : PLUGIN_PACKAGE_FILE;
  const guide = path.join(path.dirname(file), '更新指南.md');
  let data;
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    data = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `读插件 package.json 失败：${messageOf(error)}`, packageFile: file, guideFile: guide };
  }
  if (!isRecord(data)) {
    return { ok: false, reason: '插件 package.json 顶层不是对象', packageFile: file, guideFile: guide };
  }
  const version = typeof data.version === 'string' ? data.version.trim() : '';
  if (version === '' || !ADAPTER_VERSION_RE.test(version)) {
    return { ok: false, reason: '插件 package.json 缺少合法 version', packageFile: file, guideFile: guide };
  }
  const contract = isRecord(data.dsh) && isRecord(data.dsh.contract) ? data.dsh.contract : null;
  if (contract === null) {
    return { ok: false, reason: '插件 package.json 缺少 dsh.contract', packageFile: file, guideFile: guide };
  }
  const current = contract.current;
  const min = contract.minSupported;
  if (!Number.isInteger(current) || current < 1 || !Number.isInteger(min) || min < 1 || min > current) {
    return { ok: false, reason: '插件 dsh.contract.current/minSupported 非法', packageFile: file, guideFile: guide };
  }
  return {
    ok: true,
    version,
    currentContract: current,
    minSupportedContract: min,
    packageFile: file,
    guideFile: guide,
  };
}

/**
 * 读项目 账本\插件适配.json。文件缺失是正常状态（未登记）；损坏或字段非法给出 valid:false。
 * @param {string} adapterFile 适配记录绝对路径
 */
export function readAdapterFile(adapterFile) {
  const base = {
    exists: false,
    valid: false,
    registered: false,
    contract: null,
    adaptedVersion: '',
    adaptedAt: '',
    lastOrder: '',
    reason: 'missing',
  };
  let text;
  try {
    text = fs.readFileSync(adapterFile, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    if (error?.code === 'ENOENT') return base;
    return { ...base, exists: true, reason: `读插件适配.json 失败：${messageOf(error)}` };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ...base, exists: true, reason: `插件适配.json 不是合法 JSON：${messageOf(error)}` };
  }
  if (!isRecord(value)) {
    return { ...base, exists: true, reason: '插件适配.json 顶层不是对象' };
  }
  const contract = value['契约版本'];
  const version = value['已适配插件版本'];
  const adaptedAt = value['适配时间'];
  const order = value['最近适配单号'] === undefined ? '' : value['最近适配单号'];
  if (!Number.isInteger(contract) || contract < 1) {
    return { ...base, exists: true, reason: '插件适配.json 的 契约版本 不是 >=1 的整数' };
  }
  if (typeof version !== 'string' || !ADAPTER_VERSION_RE.test(version)) {
    return { ...base, exists: true, reason: '插件适配.json 的 已适配插件版本 不合法' };
  }
  if (!isIsoWithZone(adaptedAt)) {
    return { ...base, exists: true, reason: '插件适配.json 的 适配时间 不是带时区 ISO' };
  }
  if (typeof order !== 'string' || (order !== '' && !ADAPTER_ORDER_RE.test(order))) {
    return { ...base, exists: true, reason: '插件适配.json 的 最近适配单号 不合法' };
  }
  return {
    exists: true,
    valid: true,
    registered: true,
    contract,
    adaptedVersion: version,
    adaptedAt,
    lastOrder: order,
    reason: '',
  };
}

/**
 * 把插件契约与项目适配状态比对成结构化结论。
 * @returns 结构化状态；插件契约无效时返回 null。
 */
export function classifyProjectContract(plugin, adapter) {
  if (plugin === null || typeof plugin !== 'object' || plugin.ok !== true) return null;
  const source = adapter !== null && typeof adapter === 'object' ? adapter : {};
  const registered = source.valid === true && source.exists === true;
  const projectContract = registered ? source.contract : LEGACY_CONTRACT_VERSION;
  const current = plugin.currentContract;
  const min = plugin.minSupportedContract;
  let relation = 'current';
  if (projectContract > current) relation = 'plugin-older';
  else if (projectContract < min) relation = 'below-min';
  else if (projectContract < current) relation = 'compatible';
  const needsAdaptation = relation !== 'current' || !registered;
  const versionMismatchOnly = registered && relation === 'current'
    && source.adaptedVersion !== plugin.version;
  return {
    registered,
    adapterExists: source.exists === true,
    adapterValid: source.valid === true,
    adapterReason: source.reason ?? '',
    projectContract,
    implicitContract: !registered,
    relation,
    needsAdaptation,
    showPrompt: !(registered && relation === 'current'),
    versionMismatchOnly,
    pluginVersion: plugin.version,
    currentContract: current,
    minSupportedContract: min,
    adaptedVersion: registered ? source.adaptedVersion : '',
    adaptedAt: registered ? source.adaptedAt : '',
    lastOrder: registered ? source.lastOrder : '',
  };
}

const UNREGISTERED_NOTE = `未登记≠无需适配；按契约${LEGACY_CONTRACT_VERSION}只是现在能跑，仍需按指南适配并登记`;

function adapterStepsText(status) {
  return `最短步骤：①备份项目文件（账本\\脚本、AGENTS.md、员工资料\\AGENTS.md）；②对齐账本脚本（新包安装\\账本\\的现状生成.py、记账.py、交接包生成.py、简报生成.py、摘要索引生成.py、复盘生成.py →账本\\，先落 现状生成.py 再落交接包生成.py/简报生成.py）；③补规则文件与标记（工程根AGENTS.md、员工资料\\AGENTS.md、员工资料\\.dsh-root）；④验证（记账.py --help/show/show-adapter）；⑤用记账.py set-adapter --契约版本 ${status.currentContract} --已适配插件版本 ${status.pluginVersion} --by <本项目总控sessionId> 登记`;
}

function adapterActionText(status) {
  const confirm = '需改规则/脚本：当场列将改文件与命令给用户确认，确认后按指南完成';
  const unregistered = status.registered ? '' : `${UNREGISTERED_NOTE}；`;
  if (status.relation === 'plugin-older') {
    return `${unregistered}项目契约高于本插件：新动作被拒，不改文件、不删数据；按指南升级插件，或经用户确认回退契约并登记；${confirm}`;
  }
  if (status.relation === 'below-min') {
    return `${unregistered}项目契约低于最低支持：动作被拒，不写账本、不改项目文件；${adapterStepsText(status)}；${confirm}`;
  }
  if (status.relation === 'compatible') {
    return `${unregistered}兼容模式：依赖新契约的动作不可用，其余功能照常；${adapterStepsText(status)}；${confirm}`;
  }
  return `${unregistered}${adapterStepsText(status)}；${confirm}`;
}

/**
 * 总控窗每轮注入的一条短提示；不需要提示（已登记且契约在 current）返回空串。
 * @param {{plugin:object, adapter:object, adapterFile?:string}} input
 */
export function adapterPromptText(input) {
  const plugin = input?.plugin;
  const status = classifyProjectContract(plugin, input?.adapter);
  if (status === null || status.showPrompt !== true) return '';
  const guide = typeof plugin.guideFile === 'string' && plugin.guideFile !== '' ? plugin.guideFile : PLUGIN_GUIDE_FILE;
  const projectText = status.registered ? String(status.projectContract) : '未登记';
  const parts = [
    `〔多智能体工作台｜插件适配提醒〕插件${status.pluginVersion}`,
    `当前契约${status.currentContract}`,
    `最低支持${status.minSupportedContract}`,
    `项目契约${projectText}`,
    `是否需要适配：${status.needsAdaptation ? '是' : '否'}`,
    `行动：${adapterActionText(status)}`,
  ];
  if (typeof input?.adapterFile === 'string' && input.adapterFile !== '') {
    parts.push(`适配记录${input.adapterFile}`);
  }
  parts.push(`更新指南${guide}`);
  return parts.join('；');
}

/** 现状卡里的一行适配状态（总是有字，正常时也显示已适配与插件版本信息）。 */
export function adapterStatusLine(input) {
  const plugin = input?.plugin;
  const status = classifyProjectContract(plugin, input?.adapter);
  if (status === null) return '插件适配：插件契约读不到（package.json 的 version / dsh.contract 无效），请检查插件安装并按更新指南核对登记';
  if (status.relation === 'plugin-older') {
    return `插件适配：项目契约版本高于本插件（项目契约 ${status.projectContract}，当前契约 ${status.currentContract}；新动作被拒绝，不改文件、不删数据；按更新指南升级插件，或经用户确认后回退项目契约并登记）`;
  }
  if (status.relation === 'below-min') {
    if (!status.registered) {
      return `插件适配：未登记（${UNREGISTERED_NOTE}），项目契约 ${status.projectContract} 低于最低支持契约 ${status.minSupportedContract}（动作被拒绝、不写账本、不改项目文件；按更新指南完成适配并登记）`;
    }
    return `插件适配：项目契约 ${status.projectContract} 低于最低支持契约 ${status.minSupportedContract}（动作被拒绝、不写账本、不改项目文件；按更新指南完成适配并登记）`;
  }
  if (status.relation === 'compatible') {
    const prefix = status.registered ? '' : `未登记（${UNREGISTERED_NOTE}）；`;
    return `插件适配：${prefix}兼容模式（项目契约 ${status.projectContract}，当前契约 ${status.currentContract}，最低支持 ${status.minSupportedContract}；依赖新契约的动作不可用，其余功能照常；按更新指南完成适配并登记）`;
  }
  if (status.registered) {
    if (status.adaptedVersion !== status.pluginVersion) {
      return `插件适配：已适配契约 ${status.projectContract}（已适配插件版本 ${status.adaptedVersion} 与当前插件版本 ${status.pluginVersion} 不同，契约一致，无需适配）`;
    }
    return `插件适配：已适配契约 ${status.projectContract}（已适配插件版本 ${status.adaptedVersion}；当前插件版本 ${status.pluginVersion}）`;
  }
  if (status.adapterExists && !status.adapterValid) {
    return `插件适配：未登记（插件适配.json 记录无效：${status.adapterReason || '结构不对'}；${UNREGISTERED_NOTE}；按更新指南核对并重新登记）`;
  }
  return `插件适配：未登记（${UNREGISTERED_NOTE}；当前插件版本 ${status.pluginVersion}，当前契约 ${status.currentContract}，最低支持 ${status.minSupportedContract}）`;
}

/**
 * 动作入口的契约门控（纯函数）：返回 allowed / mode / code / message，不写任何文件。
 * - 项目契约 > current：拒绝并提示「项目契约版本高于本插件」；
 * - 项目契约 < minSupported：拒绝并给出更新指南入口；
 * - 兼容模式（minSupported <= 项目契约 < current）：动作要求的契约高于项目契约时拒绝，其余照常；
 * - 区间内当前契约 / 未登记但仍在区间内：允许（未登记只提示，不阻断旧功能）。
 * @param {{plugin:object, adapter:object, requiredContract?:number}} input
 */
export function evaluateContractGate(input) {
  const plugin = input?.plugin;
  const status = classifyProjectContract(plugin, input?.adapter);
  if (status === null) {
    return { allowed: true, mode: 'unknown', code: 'plugin_contract_unreadable', message: '', guideFile: PLUGIN_GUIDE_FILE };
  }
  const required = Number.isInteger(input?.requiredContract) && input.requiredContract >= 1
    ? input.requiredContract
    : LEGACY_CONTRACT_VERSION;
  const guide = typeof plugin.guideFile === 'string' && plugin.guideFile !== '' ? plugin.guideFile : PLUGIN_GUIDE_FILE;
  if (status.relation === 'plugin-older') {
    return {
      allowed: false,
      mode: 'plugin-older',
      code: 'project_contract_newer_than_plugin',
      message: `拒绝：项目契约版本高于本插件（项目契约 ${status.projectContract}，当前契约 ${status.currentContract}）；不改项目文件、不删除数据。更新指南：${guide}`,
      guideFile: guide,
      status,
    };
  }
  if (status.relation === 'below-min') {
    return {
      allowed: false,
      mode: 'below-min',
      code: 'project_contract_below_minimum',
      message: `拒绝：项目契约 ${status.projectContract} 低于本插件最低支持契约 ${status.minSupportedContract}；不写账本、不改项目文件，请按更新指南适配。更新指南：${guide}`,
      guideFile: guide,
      status,
    };
  }
  if (status.relation === 'compatible' && required > status.projectContract) {
    return {
      allowed: false,
      mode: 'compatible',
      code: 'contract_action_unavailable',
      message: `拒绝：兼容模式下该动作需要契约 ${required}，本项目契约为 ${status.projectContract}；其余功能照常，请按更新指南适配。更新指南：${guide}`,
      guideFile: guide,
      status,
    };
  }
  const note = status.relation === 'compatible'
    ? `兼容模式：项目契约 ${status.projectContract} 低于当前契约 ${status.currentContract}，依赖新契约的动作不可用`
    : '';
  return {
    allowed: true,
    mode: status.relation,
    code: 'ok',
    message: '',
    note,
    guideFile: guide,
    status,
  };
}

/** 读项目账本同目录的 插件适配.json 后做门控。 */
export function evaluateProjectContractGate(input) {
  const ledgerFile = input?.ledgerFile;
  const folder = typeof ledgerFile === 'string' && ledgerFile !== '' ? path.dirname(path.resolve(ledgerFile)) : '';
  const adapterFile = typeof input?.adapterFile === 'string' && input.adapterFile !== ''
    ? input.adapterFile
    : path.join(folder, ADAPTER_FILE_NAME);
  const adapter = folder === '' && (typeof input?.adapterFile !== 'string' || input.adapterFile === '')
    ? { exists: false, valid: false, registered: false, contract: null, adaptedVersion: '', adaptedAt: '', lastOrder: '', reason: 'missing' }
    : readAdapterFile(adapterFile);
  const plugin = input?.plugin ?? readPluginContract();
  const decision = evaluateContractGate({ plugin, adapter, requiredContract: input?.requiredContract });
  return { ...decision, adapterFile };
}

function safeRelative(root, rel) {
  const text = String(rel ?? '').replace(/\\/gu, '/');
  if (text === '' || text.startsWith('/') || /^[A-Za-z]:/u.test(text)) {
    throw new Error(`迁移路径必须是工程根内相对路径：${text}`);
  }
  const parts = text.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`迁移路径含空段、单点或 ..：${text}`);
  }
  const target = path.resolve(root, ...parts);
  const rootWithSep = path.resolve(root) + path.sep;
  const fold = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  if (!fold(target).startsWith(fold(rootWithSep))) {
    throw new Error(`迁移路径越出工程根：${text}`);
  }
  return { rel: text, target };
}

/**
 * 事务式迁移工具：先读原文件，迁移步骤只在内存里改稿，校验通过才写临时文件并原子替换；
 * 迁移步骤抛错、校验失败或替换中途失败都回滚到调用前原字节，不写半完成状态。
 * @param {{root:string, files:string[], migrate:Function, verify?:Function, fsOps?:object}} options
 *   migrate(api)：api.get(rel) 读草稿文本，api.set(rel, text) 改草稿文本
 *   verify(api)：返回 false 或抛错视为迁移校验失败
 * @returns {{ok:boolean, wrote:boolean, changed?:string[], error?:string, rolledBack?:boolean}}
 */
export function runContractMigration(options = {}) {
  const root = typeof options.root === 'string' && options.root !== '' ? path.resolve(options.root) : '';
  if (root === '') return { ok: false, wrote: false, error: '迁移缺少工程根', rolledBack: true };
  const names = Array.isArray(options.files) ? options.files : [];
  const entries = [];
  try {
    for (const name of names) entries.push(safeRelative(root, name));
  } catch (error) {
    return { ok: false, wrote: false, error: messageOf(error), rolledBack: true };
  }
  const originals = new Map();
  const draft = new Map();
  for (const entry of entries) {
    let raw = null;
    try {
      raw = fs.readFileSync(entry.target);
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        return { ok: false, wrote: false, error: messageOf(error), rolledBack: true };
      }
    }
    originals.set(entry.rel, raw);
    draft.set(entry.rel, raw === null ? null : raw.toString('utf8'));
  }
  const api = {
    get: (rel) => {
      const key = String(rel ?? '').replace(/\\/gu, '/');
      if (!draft.has(key)) throw new Error(`迁移读写未声明的文件：${key}`);
      return draft.get(key);
    },
    set: (rel, text) => {
      const key = String(rel ?? '').replace(/\\/gu, '/');
      if (!draft.has(key)) throw new Error(`迁移读写未声明的文件：${key}`);
      if (typeof text !== 'string') throw new Error(`迁移写入内容必须是文本：${key}`);
      draft.set(key, text);
    },
  };
  if (typeof options.migrate !== 'function') {
    return { ok: false, wrote: false, error: '迁移缺少 migrate 步骤', rolledBack: true };
  }
  try {
    options.migrate(api);
    if (typeof options.verify === 'function' && options.verify(api) === false) {
      throw new Error('迁移校验未通过');
    }
  } catch (error) {
    return { ok: false, wrote: false, error: messageOf(error), rolledBack: true };
  }
  const changed = entries.filter((entry) => {
    const before = originals.get(entry.rel);
    const after = draft.get(entry.rel);
    if (before === null && after === null) return false;
    if (before === null || after === null) return true;
    return !before.equals(Buffer.from(after, 'utf8'));
  });
  if (changed.length === 0) return { ok: true, wrote: false, changed: [] };
  const rename = options.fsOps?.renameSync ?? fs.renameSync;
  const temps = [];
  const done = [];
  try {
    for (const entry of changed) {
      const folder = path.dirname(entry.target);
      const temp = path.join(folder, `.${path.basename(entry.target)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
      const fd = fs.openSync(temp, 'wx');
      try {
        fs.writeFileSync(fd, Buffer.from(draft.get(entry.rel), 'utf8'));
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      temps.push({ entry, temp });
    }
    for (const item of temps) {
      rename(item.temp, item.entry.target);
      done.push(item.entry);
    }
  } catch (error) {
    for (const temp of temps) {
      try { fs.unlinkSync(temp.temp); } catch { /* 已替换或已清理 */ }
    }
    for (const entry of done.reverse()) {
      const raw = originals.get(entry.rel);
      try {
        if (raw === null) {
          if (fs.existsSync(entry.target)) fs.unlinkSync(entry.target);
        } else {
          fs.writeFileSync(entry.target, raw);
        }
      } catch { /* 还原尽力而为，下面仍报告迁移失败 */ }
    }
    return { ok: false, wrote: false, error: messageOf(error), rolledBack: true };
  }
  return { ok: true, wrote: true, changed: changed.map(entry => entry.rel) };
}
