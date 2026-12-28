/**
 * P221/P222 自动验收配置归一与运行期路径推导。
 *
 * - 默认关闭（mode:'off'）；shadow 只记录；enforce 在显式开关下自动收拢/机械裁决。
 * - 非法配置或未知模式一律 fail-closed 为 off，并由适配层记录原因。
 * - autoVerdict 生效还须 autoPending:true 且 rulesRevision 非空；资格在落账前另行复核。
 * - 所有路径运行期按 DSH_HOME 推导（缺省 ~/.dsh-new），不写死盘符或用户名。
 */
import os from 'node:os';
import path from 'node:path';

export const SHADOW_CONFIG_SCHEMA = 'dsh-acceptance-shadow-config/v1';
export const ACCEPTANCE_MODES = Object.freeze(['off', 'shadow', 'enforce']);

/** 缺省配置：off 时不注册监听、不起定时器、不写任何文件。 */
export const DEFAULT_ACCEPTANCE_CONFIG = Object.freeze({
  mode: 'off',
  notify: false,
  storeDir: '',
  stopFile: '',
  debounceMs: 1200,
  maxAttempts: 2,
  stopPollMs: 100,
  autoPending: false,
  autoVerdict: false,
  rulesRevision: '',
});

const KNOWN_KEYS = new Set(Object.keys(DEFAULT_ACCEPTANCE_CONFIG));

function invalid(raw, reason) {
  const rawMode = raw !== null && typeof raw === 'object' && typeof raw.mode === 'string' ? raw.mode : null;
  return {
    ...DEFAULT_ACCEPTANCE_CONFIG,
    valid: false,
    invalid: true,
    reason,
    rawMode,
    unknownKeys: [],
  };
}

function intInRange(value, min, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * 把 dsh-dispatch.config.acceptance 归一成安全配置；绝不抛异常。
 * @returns { mode, notify, storeDir, stopFile, debounceMs, maxAttempts, stopPollMs, valid, invalid, reason, rawMode, unknownKeys }
 */
export function normalizeAcceptanceConfig(raw) {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_ACCEPTANCE_CONFIG, valid: true, invalid: false, reason: null, rawMode: 'off', unknownKeys: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return invalid(null, `acceptance 配置必须是对象（收到 ${Array.isArray(raw) ? '数组' : typeof raw}）；fail-closed 为 off`);
  }
  const rawMode = raw.mode === undefined ? 'off' : raw.mode;
  if (typeof rawMode !== 'string' || !ACCEPTANCE_MODES.includes(rawMode)) {
    return invalid({ ...raw, mode: rawMode }, `acceptance.mode=${JSON.stringify(rawMode)} 未启用：只支持 off / shadow / enforce，fail-closed 为 off`);
  }
  if (raw.notify !== undefined && typeof raw.notify !== 'boolean') {
    return invalid(raw, 'acceptance.notify 必须是布尔值；fail-closed 为 off');
  }
  for (const key of ['storeDir', 'stopFile']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') {
      return invalid(raw, `acceptance.${key} 必须是字符串；fail-closed 为 off`);
    }
  }
  if (raw.debounceMs !== undefined && !intInRange(raw.debounceMs, 0, 60000)) {
    return invalid(raw, 'acceptance.debounceMs 必须是 0–60000 的整数；fail-closed 为 off');
  }
  if (raw.maxAttempts !== undefined && !intInRange(raw.maxAttempts, 1, 5)) {
    return invalid(raw, 'acceptance.maxAttempts 必须是 1–5 的整数；fail-closed 为 off');
  }
  if (raw.stopPollMs !== undefined && !intInRange(raw.stopPollMs, 5, 10000)) {
    return invalid(raw, 'acceptance.stopPollMs 必须是 5–10000 的整数；fail-closed 为 off');
  }
  for (const key of ['autoPending', 'autoVerdict']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') {
      return invalid(raw, `acceptance.${key} 必须是布尔值；fail-closed 为 off`);
    }
  }
  if (raw.rulesRevision !== undefined && (typeof raw.rulesRevision !== 'string' || raw.rulesRevision.trim().length > 200)) {
    return invalid(raw, 'acceptance.rulesRevision 必须是不超过 200 字符的字符串；fail-closed 为 off');
  }
  const unknownKeys = Object.keys(raw).filter(key => !KNOWN_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return { ...invalid(raw, `acceptance 含未知字段 ${unknownKeys.join(', ')}；fail-closed 为 off`), unknownKeys };
  }
  return {
    mode: rawMode,
    notify: raw.notify === true,
    storeDir: (raw.storeDir ?? '').trim(),
    stopFile: (raw.stopFile ?? '').trim(),
    debounceMs: raw.debounceMs ?? DEFAULT_ACCEPTANCE_CONFIG.debounceMs,
    maxAttempts: raw.maxAttempts ?? DEFAULT_ACCEPTANCE_CONFIG.maxAttempts,
    stopPollMs: raw.stopPollMs ?? DEFAULT_ACCEPTANCE_CONFIG.stopPollMs,
    autoPending: raw.autoPending === true,
    autoVerdict: raw.autoVerdict === true,
    rulesRevision: (raw.rulesRevision ?? '').trim(),
    valid: true,
    invalid: false,
    reason: null,
    rawMode,
    unknownKeys,
  };
}

/**
 * 工程外验收目录（运行期推导）：
 *   <DSH_HOME>\acceptance\store            封存基线/运行证据（storeDir 可覆盖）
 *   <DSH_HOME>\acceptance\journal.jsonl    追加审计流水
 *   <DSH_HOME>\acceptance\state\*.json     每 run 原子状态快照
 *   <DSH_HOME>\acceptance\seals\*.json     投递前封存记录（spec + 基线锚点）
 *   <DSH_HOME>\acceptance\receipts\<runId>\ 六段自动回执 JSON + Markdown
 *   <DSH_HOME>\storages\acceptance.stop    热熔断（存在即停；stopFile 可覆盖）
 */
export function resolveAcceptancePaths(config, env = process.env) {
  const envHome = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  const homeDir = envHome !== '' ? path.resolve(envHome) : path.join(os.homedir(), '.dsh-new');
  const rootDir = path.join(homeDir, 'acceptance');
  const storeConfigured = typeof config?.storeDir === 'string' ? config.storeDir.trim() : '';
  const stopConfigured = typeof config?.stopFile === 'string' ? config.stopFile.trim() : '';
  const storeDir = storeConfigured !== '' ? path.resolve(storeConfigured) : path.join(rootDir, 'store');
  const stopFile = stopConfigured !== '' ? path.resolve(stopConfigured) : path.join(homeDir, 'storages', 'acceptance.stop');
  return {
    homeDir,
    rootDir,
    storeDir,
    stopFile,
    journalFile: path.join(rootDir, 'journal.jsonl'),
    stateDir: path.join(rootDir, 'state'),
    sealDir: path.join(rootDir, 'seals'),
    receiptsDir: path.join(rootDir, 'receipts'),
  };
}
