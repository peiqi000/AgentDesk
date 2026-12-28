/**
 * 总控工具的统一准入：项目登记表 + cwd 命中 + 账本级总控身份 + Git 设置开关。
 * 这一层只读文件，不调用任何 git；关闭/未登记/非总控在这里直接拒绝。
 */
import fs from 'node:fs';
import path from 'node:path';
import { RECORD_FILE_NAME } from './record.js';
import {
  dshHome,
  defaultRegistryFile,
  matchProjectByRoot,
  nonEmpty,
  orchestratorIdOfLedger,
  readJsonFile,
  readRegistry as readSharedRegistry,
} from '../common/project-context.js';
import { resolveWindowIdentity } from '../common/window-identity.js';

export { dshHome, defaultRegistryFile, nonEmpty };

export const SETTINGS_FILE_NAME = '超级智能体-设置.json';
export const REGISTRY_FILE_NAME = '指挥项目.json';

export function defaultSettingsFile() {
  return path.join(dshHome(), 'storages', SETTINGS_FILE_NAME);
}

export function readRegistry(file) {
  const read = readSharedRegistry(file);
  if (!read.ok) {
    if (read.reason === 'missing') {
      return { ok: false, code: 'registry_missing', message: `项目登记表不存在：${read.file}。无法确认调用方所属项目，拒绝且未运行任何 Git 命令。`, projects: [] };
    }
    if (read.reason === 'broken') {
      return { ok: false, code: 'registry_broken', message: `项目登记表损坏或不可读：${read.file}。拒绝且未运行任何 Git 命令。`, projects: [] };
    }
    return { ok: false, code: 'registry_empty', message: `项目登记表里没有有效项目：${read.file}。拒绝且未运行任何 Git 命令。`, projects: [] };
  }
  const projects = read['项目'].map(item => ({ name: item['名'], root: item['根'], ledger: item['账本'] }));
  return { ok: true, projects };
}

export function matchProject(registry, cwd) {
  if (!registry?.ok || typeof cwd !== 'string' || cwd.trim() === '') return null;
  const hit = matchProjectByRoot(registry.projects, cwd, project => project?.root);
  return hit === null ? null : hit.item;
}

/** 工具调用方会话与 cwd：exec.agent.session.id / exec.agent.session.header.cwd。 */
export function callerOf(exec) {
  return {
    sessionId: nonEmpty(exec?.agent?.session?.id),
    cwd: nonEmpty(exec?.agent?.session?.header?.cwd),
  };
}

/**
 * 只认当前项目账本 总控.sessionId === 调用会话；普通窗、员工窗、商讨窗、无 cwd 全拒。
 */
export function resolveCaller({ sessionId, cwd, registryFile = defaultRegistryFile() } = {}) {
  if (nonEmpty(sessionId) === '') {
    return { ok: false, code: 'no_session', message: '拿不到调用方会话 id，不能确认总控身份；拒绝且未运行任何 Git 命令。' };
  }
  if (nonEmpty(cwd) === '') {
    return { ok: false, code: 'no_cwd', message: '拿不到调用方工作目录（cwd），无法定位项目；拒绝且未运行任何 Git 命令。' };
  }
  const registry = readRegistry(registryFile);
  if (!registry.ok) return registry;
  const project = matchProject(registry, cwd);
  if (project === null) {
    return { ok: false, code: 'not_registered', message: `当前目录未登记为任何项目：${cwd}。拒绝且未运行任何 Git 命令。` };
  }
  let rootStat;
  try {
    rootStat = fs.statSync(project.root);
  } catch {
    rootStat = null;
  }
  if (rootStat === null || !rootStat.isDirectory()) {
    return { ok: false, code: 'project_root_missing', message: `登记的项目根不存在或不是目录：${project.root}。拒绝且未运行任何 Git 命令。` };
  }
  const ledgerRead = readJsonFile(project.ledger);
  if (!ledgerRead.exists) {
    return { ok: false, code: 'ledger_missing', message: `项目账本不存在：${project.ledger}。无法核实总控身份，拒绝且未运行任何 Git 命令。` };
  }
  if (ledgerRead.error !== undefined || ledgerRead.value === null || typeof ledgerRead.value !== 'object' || Array.isArray(ledgerRead.value)) {
    return { ok: false, code: 'ledger_broken', message: `项目账本损坏或不可读：${project.ledger}。无法核实总控身份，拒绝且未运行任何 Git 命令。` };
  }
  const holder = orchestratorIdOfLedger(ledgerRead.value);
  const canonical = readSharedRegistry(registryFile);
  const resolved = resolveWindowIdentity({ registry: canonical, cwd, sessionId });
  if (holder === '' || holder !== sessionId || resolved.role !== 'orchestrator') {
    return {
      ok: false,
      code: 'not_orchestrator',
      message: `只有本项目账本登记的总控可以调用 Git 工具（账本当前总控=${holder === '' ? '（空）' : holder}，调用方=${sessionId}）。拒绝且未运行任何 Git 命令。`,
    };
  }
  const stages = Array.isArray(ledgerRead.value?.['环节']) ? ledgerRead.value['环节'] : [];
  return {
    ok: true,
    sessionId,
    cwd: path.resolve(cwd),
    project,
    ledger: ledgerRead.value,
    stages,
    recordFile: path.join(path.dirname(project.ledger), RECORD_FILE_NAME),
  };
}

/** 仅解析项目设置里的 Git 四键；缺开关=关，坏文件=拒绝。 */
export function readGitSettings({ settingsFile = defaultSettingsFile() } = {}) {
  const read = readJsonFile(settingsFile);
  if (!read.exists) {
    return { ok: false, code: 'git_disabled', message: 'Git 管理默认关闭（设置文件不存在或没有 gitEnabled:true）。拒绝且未运行任何 Git 命令。' };
  }
  if (read.error !== undefined || read.value === null || typeof read.value !== 'object' || Array.isArray(read.value)) {
    return { ok: false, code: 'settings_invalid', message: `Git 管理设置损坏或不可读：${settingsFile}。拒绝且未运行任何 Git 命令。` };
  }
  const raw = read.value;
  if (raw.gitEnabled !== true) {
    return { ok: false, code: 'git_disabled', message: 'Git 管理未启用（gitEnabled 不是 true）。拒绝且未运行任何 Git 命令。' };
  }
  if (raw.gitMode !== undefined && raw.gitMode !== 'acceptance') {
    return { ok: false, code: 'unsupported_mode', message: `第一版只支持验收点提交模式 acceptance，收到 gitMode=${JSON.stringify(raw.gitMode)}。拒绝且未运行任何 Git 命令。` };
  }
  if (!Array.isArray(raw.gitManagedPaths) || raw.gitManagedPaths.some(item => typeof item !== 'string')) {
    return { ok: false, code: 'settings_invalid', message: 'gitManagedPaths 必须是字符串数组。拒绝且未运行任何 Git 命令。' };
  }
  const paths = [...new Set(raw.gitManagedPaths.map(item => item.trim()).filter(Boolean))];
  if (paths.length === 0) {
    return { ok: false, code: 'settings_invalid', message: '已启用 Git 管理但没有受管目录。拒绝且未运行任何 Git 命令。' };
  }
  return {
    ok: true,
    settingsFile,
    gitEnabled: true,
    gitManagedPaths: paths,
    gitMode: 'acceptance',
    gitAutoPush: false,
  };
}

/** 四工具共用：先身份，再开关；全程零 git。 */
export function prepareCall({ sessionId, cwd, registryFile = defaultRegistryFile(), settingsFile = defaultSettingsFile() } = {}) {
  const caller = resolveCaller({ sessionId, cwd, registryFile });
  if (!caller.ok) return caller;
  const settings = readGitSettings({ settingsFile });
  if (!settings.ok) return settings;
  return { ...caller, settings, registryFile, settingsFile };
}
