/**
 * Git记录.json 的读写：Git 模块专用连接表，不是账本状态。
 * 只写这一个记录文件和系统临时索引；原子替换失败不留下半截记录。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const RECORD_VERSION = 1;
export const RECORD_FILE_NAME = 'Git记录.json';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recordError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** 读取记录：缺失不是损坏；损坏/不支持版本返回可恢复错误，绝不自动覆盖。 */
export function readRecord(file) {
  if (typeof file !== 'string' || file === '') {
    return { ok: false, code: 'record_path_missing', message: '缺少 Git记录.json 的位置。' };
  }
  let text;
  try {
    if (!fs.existsSync(file)) return { ok: true, exists: false, record: null };
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    return { ok: false, code: 'record_unreadable', message: `Git记录读不出来（${file}）：${error.message ?? String(error)}。原文件未改动，请检查文件权限后重试。` };
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (error) {
    return { ok: false, code: 'record_corrupt', message: `Git记录损坏（${file}）：${error.message ?? String(error)}。原文件未改动；请先把坏文件移走或修复，再重试。` };
  }
  if (!isPlainObject(record)) {
    return { ok: false, code: 'record_corrupt', message: `Git记录损坏（${file}）：顶层必须是对象。原文件未改动；请先把坏文件移走或修复，再重试。` };
  }
  if (record.version !== RECORD_VERSION) {
    return { ok: false, code: 'record_unsupported', message: `Git记录版本不支持（${file}）：读到 ${JSON.stringify(record.version)}，本版只读 version=${RECORD_VERSION}。原文件未改动。` };
  }
  if (typeof record.repoRoot !== 'string' || record.repoRoot.trim() === ''
    || typeof record.branch !== 'string' || !Array.isArray(record.managedPaths)
    || record.managedPaths.some(item => typeof item !== 'string')
    || !isPlainObject(record.stages)) {
    return { ok: false, code: 'record_corrupt', message: `Git记录损坏（${file}）：缺少 repoRoot / branch / managedPaths / stages。原文件未改动；请先修复或移走坏文件。` };
  }
  return { ok: true, exists: true, record };
}

/**
 * 原子写记录：同目录唯一临时文件 → fsync → rename。beforeRecordWrite 仅测试注入，
 * 用来模拟“提交已成功但记录写失败”；抛错时原记录保持不动。
 */
export function writeRecordAtomic(file, record, deps = {}) {
  if (typeof deps.beforeRecordWrite === 'function') deps.beforeRecordWrite({ file, record });
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* 忽略清理失败 */ }
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* 不掩盖原错 */ }
    throw recordError('record_write_failed', `写 Git记录失败（${file}）：${error.message ?? String(error)}。原记录未替换。`);
  }
}

/** 深拷贝后交给调用方修改，避免失败路径污染内存里的旧记录。 */
export function cloneRecord(record) {
  return JSON.parse(JSON.stringify(record));
}
