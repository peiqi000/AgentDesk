/**
 * P221 自动验收影子接入：工程外文件 store / 追加 journal / 原子状态快照。
 *
 * 只用 Node 内置能力；所有写入都在调用方推导出的工程外目录（DSH_HOME\acceptance 或注入的临时
 * store 目录）。任何方法都不改工程根、账本、设置或产品文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ACCEPTANCE_SUMMARY_FILENAME } from './acceptance-summary.mjs';

export const JOURNAL_SCHEMA = 'dsh-acceptance-shadow-journal/v1';
export const STATE_SCHEMA = 'dsh-acceptance-shadow-state/v1';
export const SEAL_SCHEMA = 'dsh-acceptance-shadow-seal/v1';

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

let tmpCounter = 0;
function tmpName(file) {
  tmpCounter += 1;
  return `${file}.tmp-${process.pid}-${tmpCounter}`;
}

/** 原子写字节：临时文件 → fsync → rename；失败清理临时文件并抛出。 */
export function writeFileAtomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = tmpName(file);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, bytes, 0, bytes.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw error;
  }
}

export function writeJsonAtomic(file, value) {
  writeFileAtomic(file, Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'));
}

/** 追加一行 JSON 并 fsync；只追加不改旧行。 */
export function appendLineDurable(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const bytes = Buffer.from(`${line}\n`, 'utf8');
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, bytes, 0, bytes.length, null);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function readJsonSafe(file) {
  try {
    if (!fs.existsSync(file)) return { exists: false, value: null, error: null };
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    return { exists: true, value: JSON.parse(text), error: null };
  } catch (error) {
    return { exists: true, value: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function safeName(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9._-]/gu, '_');
}

/**
 * @param paths resolveAcceptancePaths() 的返回
 */
export function createShadowStore(paths) {
  const stateFile = runId => path.join(paths.stateDir, `${safeName(runId)}.json`);
  const sealFile = (stageId, windowId) => path.join(paths.sealDir, `${safeName(stageId)}__${safeName(windowId)}.json`);
  return {
    paths,

    appendJournal(entry) {
      appendLineDurable(paths.journalFile, JSON.stringify(entry));
    },

    readJournal() {
      try {
        if (!fs.existsSync(paths.journalFile)) return [];
        return fs.readFileSync(paths.journalFile, 'utf8')
          .split(/\r?\n/u)
          .filter(line => line.trim() !== '')
          .map(line => {
            try { return JSON.parse(line); } catch { return { parseError: true, raw: line }; }
          });
      } catch {
        return [];
      }
    },

    stateFile,

    writeState(state) {
      writeJsonAtomic(stateFile(state.runId), state);
    },

    readState(runId) {
      const read = readJsonSafe(stateFile(runId));
      return read.exists && read.error === null ? read.value : null;
    },

    listStates() {
      try {
        if (!fs.existsSync(paths.stateDir)) return [];
        return fs.readdirSync(paths.stateDir)
          .filter(name => name.endsWith('.json') && !name.includes('.tmp-'))
          .sort()
          .map(name => {
            const read = readJsonSafe(path.join(paths.stateDir, name));
            return read.exists && read.error === null ? read.value : null;
          })
          .filter(value => value !== null && typeof value === 'object' && typeof value.runId === 'string');
      } catch {
        return [];
      }
    },

    sealFile,

    saveSeal(record) {
      writeJsonAtomic(sealFile(record.stageId, record.windowId), record);
    },

    readSeal(stageId, windowId) {
      const read = readJsonSafe(sealFile(stageId, windowId));
      return read.exists && read.error === null ? read.value : null;
    },

    writeReceipts(runId, rendered) {
      const dir = path.join(paths.receiptsDir, safeName(runId));
      const jsonPath = path.join(dir, '自动回执.json');
      const mdPath = path.join(dir, '自动回执.md');
      const jsonBytes = Buffer.from(`${JSON.stringify(rendered.receipt, null, 2)}\n`, 'utf8');
      const mdBytes = Buffer.from(rendered.markdown, 'utf8');
      for (const [file, bytes] of [[jsonPath, jsonBytes], [mdPath, mdBytes]]) {
        if (fs.existsSync(file)) {
          const existing = fs.readFileSync(file);
          if (sha256Hex(existing) !== sha256Hex(bytes)) {
            const error = new Error(`回执已存在且内容不同，拒绝覆盖：${file}`);
            error.code = 'RECEIPT_CONFLICT';
            throw error;
          }
        } else {
          writeFileAtomic(file, bytes);
        }
      }
      return { jsonPath, mdPath, jsonSha256: sha256Hex(jsonBytes), mdSha256: sha256Hex(mdBytes) };
    },

    /** 验收摘要.md 与自动回执同目录落盘；已有文件内容相同则复用，不同则拒绝覆盖。 */
    writeSummary(runId, text) {
      if (typeof text !== 'string' || text === '') {
        const error = new Error('验收摘要文本不能为空');
        error.code = 'SUMMARY_INVALID';
        throw error;
      }
      const dir = path.join(paths.receiptsDir, safeName(runId));
      const file = path.join(dir, ACCEPTANCE_SUMMARY_FILENAME);
      const bytes = Buffer.from(text, 'utf8');
      if (fs.existsSync(file)) {
        const existing = fs.readFileSync(file);
        if (sha256Hex(existing) !== sha256Hex(bytes)) {
          const error = new Error(`验收摘要已存在且内容不同，拒绝覆盖：${file}`);
          error.code = 'SUMMARY_CONFLICT';
          throw error;
        }
      } else {
        writeFileAtomic(file, bytes);
      }
      return { path: file, sha256: sha256Hex(bytes) };
    },

    /** 热读熔断文件；不存在返回 null。存在即停：支持空文件、纯文本或 {actor, reason} JSON。 */
    readStop() {
      let stat;
      try {
        stat = fs.statSync(paths.stopFile);
      } catch {
        return null;
      }
      if (!stat.isFile()) return { present: true, actor: 'kill-switch', reason: 'acceptance.stop', raw: '' };
      let raw = '';
      try { raw = fs.readFileSync(paths.stopFile, 'utf8').trim(); } catch { /* ignore */ }
      let actor = 'kill-switch';
      let reason = 'acceptance.stop';
      if (raw !== '') {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (typeof parsed.actor === 'string' && parsed.actor.trim() !== '') actor = parsed.actor.trim().slice(0, 200);
          if (typeof parsed.reason === 'string' && parsed.reason.trim() !== '') reason = parsed.reason.trim().slice(0, 500);
        } else {
          reason = raw.slice(0, 500);
        }
      }
      return { present: true, actor, reason, raw };
    },
  };
}
