/**
 * P292：统一收工与完成判定的唯一待验收写入口（有状态服务）。
 *
 * - 持有与验收引擎开关无关的运行结束跟踪器（createRunEndTracker）。
 * - 收完成类回报信号与经验证的等价交付记录，按 stageId|windowId|round 关联。
 * - tryAdvance 现读账本 → 判完成 → 调 `记账.py set-state --to 待验收 --by completion-gate`
 *   → 回读账本与 环节事件.jsonl 确认恰好一条本入口记录；同 deliveryRoundKey 只推进一次。
 * - 人工/旧路径已先动时让位不覆盖；失败只写日志、可重试，不改状态。
 * - 释放收件箱 held 条目（成功释放投递；异常释放但前置诊断标记、不推进）。
 * - 持久方式最小化：优先复用收件箱 held 条目回放，另提供 snapshot/load 供测试或将来使用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRunEndTracker } from '../common/run-end.js';
import {
  decideCompletion,
  deliveryRoundKey,
  isActiveStatus,
  isTerminalStatus,
} from '../common/completion-gate.js';

export const COMPLETION_GATE_ACTOR = 'completion-gate';
export const PENDING_OWNED_ACTORS = Object.freeze(['completion-gate', 'idle-auto-pending', 'acceptance-engine']);
const PENDING_OWNED_SET = new Set(PENDING_OWNED_ACTORS);
const RUN_ID_PATTERN = /^run-[a-f0-9]{32}$/u;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function ledgerPathKey(value) {
  const raw = nonEmpty(value);
  if (raw === '') return '';
  let resolved = raw;
  try { resolved = path.resolve(raw); } catch { resolved = raw; }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sameLedgerFile(left, right) {
  const a = ledgerPathKey(left);
  const b = ledgerPathKey(right);
  return a !== '' && b !== '' && a === b;
}

function toIso(now) {
  try {
    const value = typeof now === 'function' ? now() : now;
    const date = value instanceof Date ? value : new Date(value ?? Date.now());
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function parseLedgerFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return null;
  }
}

function readEventsOf(ledgerDir) {
  try {
    const file = path.join(ledgerDir, '环节事件.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/u).filter(line => line.trim() !== '').map(line => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * 现读登记表与账本的只读查询（index.js 与 shadow-engine 的 enforce 默认入口共用）。
 * readLedger({ stageId?, windowId?, events? }) → { ok, matches: [{ stageId,name,status,round,windowId,ledgerFile,ledgerDir,root,projectName,events }] }
 */
export function createRegistryLedgerReader({ registryFile } = {}) {
  return function readLedger(query = {}) {
    if (typeof registryFile !== 'string' || registryFile.trim() === '') {
      return { ok: false, error: 'registry_unavailable', matches: [] };
    }
    const registry = parseLedgerFile(registryFile);
    const projects = Array.isArray(registry?.['项目']) ? registry['项目'] : null;
    if (projects === null) return { ok: false, error: 'registry_unavailable', matches: [] };
    const stageIdQuery = nonEmpty(query?.stageId);
    const windowQuery = nonEmpty(query?.windowId) || nonEmpty(query?.sessionId);
    const ledgerQuery = nonEmpty(query?.ledgerFile);
    if (stageIdQuery === '' && windowQuery === '') return { ok: true, matches: [] };
    const matches = [];
    for (const project of projects) {
      const ledgerFile = nonEmpty(project?.['账本']);
      if (ledgerFile === '') continue;
      if (ledgerQuery !== '' && !sameLedgerFile(ledgerFile, ledgerQuery)) continue;
      const ledger = parseLedgerFile(ledgerFile);
      if (ledger === null || typeof ledger !== 'object' || !Array.isArray(ledger['环节'])) continue;
      const rawRound = (stage) => {
        const value = Number(stage?.['退回次数'] ?? 0);
        return Number.isFinite(value) ? Math.trunc(value) : 0;
      };
      for (const stage of ledger['环节']) {
        if (stage === null || typeof stage !== 'object') continue;
        const stageId = nonEmpty(stage['id']);
        if (stageIdQuery !== '' && stageId !== stageIdQuery) continue;
        if (windowQuery !== '' && stage['员工窗口'] !== windowQuery) continue;
        const ledgerDir = path.dirname(ledgerFile);
        matches.push({
          stageId,
          name: typeof stage['名称'] === 'string' ? stage['名称'] : '',
          status: typeof stage['状态'] === 'string' ? stage['状态'] : '',
          round: rawRound(stage),
          windowId: typeof stage['员工窗口'] === 'string' ? stage['员工窗口'] : '',
          ledgerFile,
          ledgerDir,
          root: nonEmpty(project?.['根']),
          projectName: typeof project?.['名'] === 'string' ? project['名'] : '',
          events: query?.events === true ? readEventsOf(ledgerDir) : [],
        });
      }
    }
    return { ok: true, matches };
  };
}

function latestPendingEvent(events, stageId) {
  let hit = null;
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind !== 'stage' || event.id !== stageId || event.to !== '待验收') continue;
    hit = {
      by: typeof event.by === 'string' ? event.by : '',
      from: typeof event.from === 'string' ? event.from : '',
      round: Number(event.round ?? 0),
      at: typeof event.at === 'string' ? event.at : '',
    };
  }
  return hit;
}

function pendingOwnedEvent(events, stageId, round) {
  const hit = latestPendingEvent(events, stageId);
  if (hit === null) return null;
  if (hit.from !== '已发' && hit.from !== '进行中') return null;
  if (!Number.isFinite(Number(round)) || hit.round !== Number(round)) return null;
  if (!PENDING_OWNED_SET.has(hit.by)) return null;
  return hit;
}

/**
 * @param deps.readLedger ({stageId?,windowId?,events?}) => { ok, matches }
 * @param deps.runLedger async ({argv,cwd,ledgerDir,ledgerFile}) => { ok,status,stdout,stderr }
 * @param deps.writeLog (entry) => void
 * @param deps.now () => Date|number
 * @param deps.inbox { release({stageId,windowId,round,advance,endCode,review,reasons}), heldEntries() }
 */
export function createCompletionGate(deps = {}) {
  const readLedgerFn = typeof deps.readLedger === 'function' ? deps.readLedger : null;
  const runLedgerFn = typeof deps.runLedger === 'function' ? deps.runLedger : null;
  const writeLogFn = typeof deps.writeLog === 'function' ? deps.writeLog : null;
  const nowFn = typeof deps.now === 'function' ? deps.now : () => new Date();
  const inbox = deps.inbox !== null && typeof deps.inbox === 'object' ? deps.inbox : null;

  const tracker = createRunEndTracker();
  const signals = new Map();
  const equivalents = new Map();
  const rejectedEquivalents = new Map();
  const roundMeta = new Map();
  const advanced = new Map();
  const normalEndConfirmed = new Map();
  const lastAgents = new Map();
  const diagnosticsSeen = new Set();
  const alreadyLogged = new Set();

  const iso = () => toIso(nowFn);
  const log = (entry) => {
    try {
      if (writeLogFn !== null) writeLogFn({ tool: 'completion_gate', ...entry });
    } catch { /* 日志写失败不影响判定 */ }
  };

  function roundKeyOf(input = {}) {
    const rawRound = Number(input.round);
    const round = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
    return deliveryRoundKey({
      stageId: nonEmpty(input.stageId),
      windowId: nonEmpty(input.windowId) || nonEmpty(input.sessionId),
      round,
    });
  }

  function normalizeTarget(target) {
    if (typeof target === 'string') {
      const parts = target.split('|');
      if (parts.length >= 3) {
        const round = Number(parts[2]);
        return {
          stageId: nonEmpty(parts[0]),
          windowId: nonEmpty(parts[1]),
          round: Number.isFinite(round) ? Math.trunc(round) : 0,
        };
      }
      return { stageId: nonEmpty(target), windowId: '', round: 0 };
    }
    const rawRound = Number(target?.round);
    return {
      stageId: nonEmpty(target?.stageId),
      windowId: nonEmpty(target?.windowId) || nonEmpty(target?.sessionId),
      round: Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0,
    };
  }

  function rememberMeta(key, input = {}) {
    const rawRound = Number(input.round);
    const patch = {
      stageId: nonEmpty(input.stageId),
      windowId: nonEmpty(input.windowId),
      round: Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0,
      ledgerFile: nonEmpty(input.ledgerFile),
      ledgerDir: nonEmpty(input.ledgerDir),
      root: nonEmpty(input.root),
      name: typeof input.name === 'string' ? input.name : '',
    };
    const existing = roundMeta.get(key);
    if (existing !== undefined) {
      // P8：补齐已知的项目账本等上下文字段，不覆盖首次记录的轮次元数据。
      for (const field of ['stageId', 'windowId', 'ledgerFile', 'ledgerDir', 'root', 'name']) {
        if (nonEmpty(existing[field]) === '' && nonEmpty(patch[field]) !== '') existing[field] = patch[field];
      }
      return;
    }
    roundMeta.set(key, patch);
  }

  function readLedger(query) {
    if (readLedgerFn === null) return { ok: false, error: 'read_ledger_unavailable', matches: [] };
    try {
      const result = readLedgerFn(query);
      return result !== null && typeof result === 'object'
        ? result : { ok: false, error: 'read_ledger_invalid', matches: [] };
    } catch (error) {
      return { ok: false, error: error?.message ?? String(error), matches: [] };
    }
  }

  function chooseWindowStage(matches) {
    const list = Array.isArray(matches) ? matches : [];
    if (list.length === 0) return { ok: false, reason: 'not_employee_window' };
    const live = list.filter(item => !isTerminalStatus(item.status));
    if (live.length > 1) return { ok: false, reason: 'ambiguous_employee_window', matches: list };
    if (live.length === 1) return { ok: true, stage: live[0], matches: list };
    if (list.length === 1) return { ok: true, stage: list[0], matches: list };
    return { ok: false, reason: 'ambiguous_employee_window', matches: list };
  }

  function stateFor(sessionId) {
    const agent = lastAgents.get(sessionId) ?? null;
    return tracker.stateOf({ sessionId, agent });
  }

  function signalFresh(signal, endState) {
    if (typeof signal?.turnBoundary !== 'number') return true;
    if (!endState || typeof endState.turnStartSeq !== 'number' || endState.turnStartSeq < 0) return true;
    return signal.turnBoundary >= endState.turnStartSeq;
  }

  function diagnostic(stageInfo, endState, reasons, trigger) {
    const key = `${stageInfo?.stageId ?? ''}|${stageInfo?.windowId ?? ''}|${stageInfo?.round ?? ''}|${endState?.turnSeq ?? ''}|${endState?.endCode ?? ''}|${(reasons ?? []).join(',')}`;
    if (diagnosticsSeen.has(key)) return;
    diagnosticsSeen.add(key);
    log({
      step: 'completion-gate-diagnostic',
      ok: true,
      stageId: stageInfo?.stageId ?? null,
      windowId: stageInfo?.windowId ?? null,
      round: stageInfo?.round ?? null,
      endCode: endState?.endCode ?? null,
      phase: endState?.phase ?? null,
      waiting: endState?.waiting ?? null,
      inboxBusy: endState?.inboxBusy ?? null,
      postEndActivity: endState?.postEndActivity === true,
      reasons: Array.isArray(reasons) ? reasons : [],
      trigger: trigger ?? null,
    });
  }

  async function releaseHeld(target, options = {}) {
    const normalized = normalizeTarget(target);
    let result = { ok: true, released: 0 };
    if (inbox !== null && typeof inbox.release === 'function') {
      try {
        const out = await inbox.release({
          stageId: normalized.stageId,
          windowId: normalized.windowId,
          round: normalized.round,
          advance: options.advance === true,
          review: options.review ?? 'none',
          reasons: Array.isArray(options.reasons) ? options.reasons : [],
          endCode: nonEmpty(options.endCode),
        });
        if (out !== null && typeof out === 'object') result = out;
      } catch (error) {
        log({
          step: 'held-release-failed',
          ok: false,
          stageId: normalized.stageId,
          windowId: normalized.windowId,
          round: normalized.round,
          error: error?.message ?? String(error),
        });
      }
    }
    log({
      step: 'held-release',
      ok: true,
      stageId: normalized.stageId,
      windowId: normalized.windowId,
      round: normalized.round,
      advance: options.advance === true,
      endCode: nonEmpty(options.endCode) || null,
      review: options.review ?? 'none',
      reasons: Array.isArray(options.reasons) ? options.reasons : [],
      released: result?.released ?? result?.count ?? 0,
    });
    return result;
  }

  async function lookupWindow(sessionId) {
    const windowId = nonEmpty(sessionId);
    if (windowId === '') return { ok: false, reason: 'no_window' };
    const read = readLedger({ windowId, events: true });
    if (read.ok !== true) return { ok: false, reason: 'ledger_unavailable' };
    const chosen = chooseWindowStage(read.matches);
    return chosen.ok === true ? { ok: true, stage: chosen.stage, matches: chosen.matches } : chosen;
  }

  async function invokeLedger(stage, argv) {
    if (runLedgerFn === null) {
      return { ok: false, status: 1, stdout: '', stderr: 'runLedger 未注入', code: 'run_ledger_unavailable' };
    }
    try {
      const out = await runLedgerFn({
        argv,
        cwd: stage.root || stage.ledgerDir,
        ledgerDir: stage.ledgerDir,
        ledgerFile: stage.ledgerFile,
        stageId: stage.stageId,
      });
      const value = out !== null && typeof out === 'object'
        ? out : { ok: false, status: 1, stdout: '', stderr: 'runLedger 无返回' };
      const ok = value.ok === true || (value.ok === undefined && value.status === 0);
      return {
        ok,
        status: value.status ?? (ok ? 0 : 1),
        stdout: typeof value.stdout === 'string' ? value.stdout : '',
        stderr: typeof value.stderr === 'string' ? value.stderr : (value.error ? String(value.error) : ''),
        ...(nonEmpty(value.code) === '' ? {} : { code: value.code }),
      };
    } catch (error) {
      return { ok: false, status: 1, stdout: '', stderr: error?.message ?? String(error), code: 'spawn_failed' };
    }
  }

  // P8：回读限定到本环节所属项目账本；同项目内不唯一/缺失时返回原因，由调用方让位不推进。
  function freshStageById(stageId, selector = {}) {
    const wantedLedger = nonEmpty(selector.ledgerFile);
    const query = { stageId, events: true };
    if (wantedLedger !== '') query.ledgerFile = wantedLedger;
    const read = readLedger(query);
    if (read.ok !== true) {
      return { ok: false, code: 'ledger_unavailable', ambiguous: false, stage: null, events: [], candidates: 0 };
    }
    const all = Array.isArray(read.matches) ? read.matches : [];
    const matches = wantedLedger !== ''
      ? all.filter(item => sameLedgerFile(item?.ledgerFile, wantedLedger))
      : all;
    if (matches.length > 1) {
      return {
        ok: true, code: 'stage_lookup_ambiguous', ambiguous: true, stage: null, events: [], candidates: matches.length,
      };
    }
    if (matches.length === 0) {
      return { ok: true, code: 'stage_missing', ambiguous: false, stage: null, events: [], candidates: 0 };
    }
    return { ok: true, code: 'ok', ambiguous: false, stage: matches[0], events: matches[0].events ?? [], candidates: 1 };
  }

  async function tryAdvance(target = {}) {
    const requestedStageId = nonEmpty(target.stageId);
    const requestedWindow = nonEmpty(target.windowId) || nonEmpty(target.sessionId);
    const requestedLedgerFile = nonEmpty(target.ledgerFile);
    const rawRequestedRound = Number(target.round);
    const hasRound = target.round !== undefined && target.round !== null && Number.isFinite(rawRequestedRound);
    const requestedRound = hasRound ? Math.trunc(rawRequestedRound) : null;

    if (requestedStageId === '' && requestedWindow === '') {
      return { ok: false, advanced: false, code: 'stage_missing', reasons: ['stage_missing'] };
    }
    let read;
    if (requestedStageId !== '') {
      read = readLedger({
        stageId: requestedStageId,
        events: true,
        ...(requestedLedgerFile === '' ? {} : { ledgerFile: requestedLedgerFile }),
      });
    } else {
      read = readLedger({
        windowId: requestedWindow,
        events: true,
        ...(requestedLedgerFile === '' ? {} : { ledgerFile: requestedLedgerFile }),
      });
    }
    if (read.ok !== true) {
      log({ step: 'completion-gate-fail', ok: false, stageId: requestedStageId || null, windowId: requestedWindow || null, code: 'ledger_unavailable', error: String(read.error ?? '账本不可读') });
      return { ok: false, advanced: false, code: 'ledger_unavailable', reasons: ['ledger_unavailable'] };
    }
    let matches = Array.isArray(read.matches) ? read.matches : [];
    if (requestedLedgerFile !== '') {
      matches = matches.filter(item => sameLedgerFile(item?.ledgerFile, requestedLedgerFile));
    }
    if (requestedStageId !== '' && requestedWindow !== '') {
      const sameWindow = matches.filter(item => item.windowId === requestedWindow);
      if (sameWindow.length > 0) matches = sameWindow;
    }
    if (matches.length === 0) {
      log({
        step: 'completion-gate-noop', ok: true, code: 'stage_missing',
        stageId: requestedStageId || null, windowId: requestedWindow || null,
        ledgerFile: requestedLedgerFile || null,
      });
      return { ok: true, advanced: false, yielded: false, code: 'stage_missing', reasons: ['stage_missing'] };
    }
    if (requestedStageId === '') {
      const chosen = chooseWindowStage(matches);
      if (chosen.ok !== true) {
        log({ step: 'completion-gate-noop', ok: true, code: chosen.reason, windowId: requestedWindow, count: matches.length });
        diagnostic({ stageId: null, windowId: requestedWindow, round: null }, stateFor(requestedWindow), [chosen.reason], target.trigger);
        return { ok: true, advanced: false, yielded: true, code: chosen.reason, reasons: [chosen.reason] };
      }
      matches = [chosen.stage];
    }
    if (matches.length > 1) {
      log({ step: 'completion-gate-noop', ok: true, code: 'ambiguous_employee_window', stageId: requestedStageId, windowId: requestedWindow || null, count: matches.length });
      return { ok: true, advanced: false, yielded: true, code: 'ambiguous_employee_window', reasons: ['ambiguous_employee_window'] };
    }
    const stage = matches[0];
    const stageWindow = nonEmpty(stage.windowId);
    if (requestedStageId !== '' && requestedWindow !== '' && stageWindow !== requestedWindow) {
      log({ step: 'completion-gate-noop', ok: true, code: 'window_mismatch', stageId: stage.stageId, windowId: requestedWindow, ledgerWindow: stageWindow });
      return { ok: true, advanced: false, yielded: true, code: 'window_mismatch', reasons: ['window_mismatch'] };
    }
    const effectiveWindow = requestedWindow || stageWindow;
    const round = requestedRound !== null ? requestedRound : stage.round;
    const key = deliveryRoundKey({ stageId: stage.stageId, windowId: stageWindow || effectiveWindow, round });
    rememberMeta(key, {
      stageId: stage.stageId,
      windowId: stageWindow || effectiveWindow,
      round,
      ledgerFile: stage.ledgerFile,
      ledgerDir: stage.ledgerDir,
      root: stage.root,
      name: stage.name,
    });
    const stageInfo = { stageId: stage.stageId, windowId: stageWindow || effectiveWindow, round };

    // 退回轮次已变：旧轮信号作废，不推进；释放 held 让 flush 按 round_changed 丢弃。
    if (requestedRound !== null && stage.round !== requestedRound) {
      log({ step: 'completion-gate-noop', ok: true, code: 'round_changed', stageId: stage.stageId, windowId: stageInfo.windowId, round, stageRound: stage.round });
      for (const [metaKey, meta] of [...roundMeta.entries()]) {
        if (meta.stageId === stage.stageId && meta.round !== stage.round) {
          signals.delete(metaKey);
          equivalents.delete(metaKey);
          rejectedEquivalents.delete(metaKey);
          roundMeta.delete(metaKey);
        }
      }
      await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, { advance: false, endCode: 'round_changed', reasons: ['round_changed'] });
      return { ok: true, advanced: false, yielded: true, conflict: true, code: 'round_changed', reasons: ['round_changed'] };
    }

    if (isTerminalStatus(stage.status)) {
      log({ step: 'completion-gate-noop', ok: true, code: 'stage_terminal', stageId: stage.stageId, windowId: stageInfo.windowId, round, status: stage.status });
      await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, { advance: false, endCode: 'stage_terminal', reasons: ['stage_terminal'] });
      return { ok: true, advanced: false, yielded: true, conflict: true, code: 'stage_terminal', reasons: ['stage_terminal'] };
    }

    if (stage.status === '待验收') {
      const owned = pendingOwnedEvent(stage.events, stage.stageId, round);
      if (owned !== null) {
        if (!alreadyLogged.has(key)) {
          alreadyLogged.add(key);
          log({
            step: 'already-pending',
            ok: true,
            stageId: stage.stageId,
            windowId: stageInfo.windowId,
            round,
            by: owned.by,
            review: advanced.get(key)?.review ?? 'none',
            reasons: ['already_pending'],
          });
        }
        await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
          advance: true, review: advanced.get(key)?.review ?? 'none', reasons: ['already_pending'],
        });
        return {
          ok: true,
          advanced: false,
          already: true,
          yielded: false,
          review: advanced.get(key)?.review ?? 'none',
          code: 'already_pending',
          reasons: ['already_pending'],
          by: owned.by,
        };
      }
      if (!alreadyLogged.has(`${key}|manual`)) {
        alreadyLogged.add(`${key}|manual`);
        log({ step: 'yielded', ok: true, code: 'manual_pending', stageId: stage.stageId, windowId: stageInfo.windowId, round });
      }
      await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
        advance: true, review: 'none', reasons: ['manual_pending'],
      });
      return {
        ok: true,
        advanced: false,
        already: false,
        yielded: true,
        conflict: true,
        code: 'manual_pending',
        reasons: ['manual_pending'],
      };
    }

    if (!isActiveStatus(stage.status)) {
      log({ step: 'completion-gate-noop', ok: true, code: 'stage_changed_by_other', stageId: stage.stageId, windowId: stageInfo.windowId, round, status: stage.status });
      await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
        advance: false, endCode: 'stage_changed_by_other', reasons: ['stage_changed_by_other'],
      });
      return {
        ok: true,
        advanced: false,
        yielded: true,
        conflict: true,
        code: 'stage_changed_by_other',
        reasons: ['stage_changed_by_other'],
      };
    }

    if (advanced.has(key)) {
      log({ step: 'already-advanced', ok: true, stageId: stage.stageId, windowId: stageInfo.windowId, round, reasons: ['already_advanced'] });
      return {
        ok: true,
        advanced: false,
        already: true,
        review: advanced.get(key)?.review ?? 'none',
        code: 'already_advanced',
        reasons: ['already_advanced'],
      };
    }

    const endBase = stateFor(stageWindow || effectiveWindow);
    const validEquivalent = equivalents.get(key) ?? null;
    const rejected = rejectedEquivalents.get(key) ?? null;
    let endState = endBase;
    const engineNormalEnd = normalEndConfirmed.get(key);
    if (engineNormalEnd !== undefined && endState.normalEndCandidate !== true) {
      endState = {
        ...endState,
        normalEndCandidate: true,
        endCode: 'completed',
        phase: 'ended',
        equivalentNormalEnd: true,
        equivalentRunId: engineNormalEnd.runId ?? null,
      };
    }
    const allSignals = signals.get(key) ?? [];
    const freshSignals = allSignals.filter(signal => signalFresh(signal, endState));
    const staleCount = allSignals.length - freshSignals.length;
    if (staleCount > 0) {
      log({ step: 'signal-stale', stageId: stage.stageId, windowId: stageInfo.windowId, round, stale: staleCount });
      if (freshSignals.length === 0) {
        signals.delete(key);
        await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
          advance: false, endCode: 'turn_changed', reasons: ['turn_changed'],
        });
      } else {
        signals.set(key, freshSignals);
      }
    }
    const decisionInput = {
      end: endState,
      signals: freshSignals,
      equivalent: validEquivalent !== null
        ? validEquivalent
        : (rejected !== null ? { source: 'sealed-evidence', integrityOk: false, reason: rejected.reason } : null),
      stage: { id: stage.stageId, status: stage.status, round, windowId: stageInfo.windowId },
    };
    const decision = decideCompletion(decisionInput);
    if (decision.advance !== true) {
      diagnostic(stageInfo, endState, decision.reasons, target.trigger);
      log({
        step: 'completion-gate-noop',
        ok: true,
        code: decision.reasons[0] ?? 'no_advance',
        stageId: stage.stageId,
        windowId: stageInfo.windowId,
        round,
        endCode: endState.endCode ?? null,
        reasons: decision.reasons,
        trigger: target.trigger ?? null,
      });
      return {
        ok: true,
        advanced: false,
        pending: !decision.reasons.includes('stage_terminal') && !decision.reasons.includes('round_changed'),
        yielded: false,
        review: 'none',
        review_decision: decision.review,
        code: decision.reasons[0] ?? 'no_advance',
        reasons: decision.reasons,
      };
    }

    // 落账前重读一次：人工/其他路径已动、状态或轮次已变则让位不覆盖。
    const pre = freshStageById(stage.stageId, { ledgerFile: stage.ledgerFile });
    const preStage = pre.stage;
    if (pre.ok !== true || preStage === null) {
      const preCode = pre.ok !== true
        ? 'ledger_unavailable'
        : (pre.ambiguous === true ? 'stage_lookup_ambiguous' : 'stage_missing');
      log({
        step: 'completion-gate-noop', ok: true, code: preCode,
        stageId: stage.stageId, windowId: stageInfo.windowId, round,
        ledgerFile: stage.ledgerFile || null,
        ...(pre.ambiguous === true ? { candidates: pre.candidates } : {}),
        reasons: [preCode],
      });
      return { ok: true, advanced: false, yielded: true, code: preCode, reasons: [preCode] };
    }
    if (preStage.windowId !== stageInfo.windowId || preStage.round !== round || !isActiveStatus(preStage.status)) {
      log({
        step: 'completion-gate-noop', ok: true, code: 'stage_changed_by_other',
        stageId: stage.stageId, windowId: stageInfo.windowId, round,
        ledgerFile: stage.ledgerFile || null, status: preStage.status, stageRound: preStage.round,
      });
      await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
        advance: preStage.status === '待验收', endCode: preStage.status === '待验收' ? '' : 'stage_changed_by_other',
        reasons: ['stage_changed_by_other'],
      });
      return { ok: true, advanced: false, yielded: true, conflict: true, code: 'stage_changed_by_other', reasons: ['stage_changed_by_other'] };
    }

    const argv = ['set-state', '--id', stage.stageId, '--to', '待验收', '--by', COMPLETION_GATE_ACTOR];
    const targetStage = { ...stage, ...preStage };
    let ran = await invokeLedger(targetStage, argv);
    if (ran.ok !== true) {
      log({
        step: 'completion-gate-attempt-failed',
        ok: false,
        stageId: stage.stageId,
        windowId: stageInfo.windowId,
        round,
        attempt: 1,
        status: ran.status,
        error: (ran.stderr || ran.stdout || `退出码 ${ran.status}`).trim().slice(0, 400),
      });
      const afterFirst = freshStageById(stage.stageId, { ledgerFile: stage.ledgerFile });
      const firstStage = afterFirst.stage;
      if (!(afterFirst.ok === true && firstStage !== null && firstStage.status === '待验收')) {
        ran = await invokeLedger(targetStage, argv);
        if (ran.ok !== true) {
          const errorText = (ran.stderr || ran.stdout || `退出码 ${ran.status}`).trim().slice(0, 400);
          log({
            step: 'completion-gate-fail',
            ok: false,
            code: ran.code || `exit_${String(ran.status)}`,
            stageId: stage.stageId,
            windowId: stageInfo.windowId,
            round,
            ledgerFile: stage.ledgerFile,
            status: ran.status,
            error: `收工自动置待验收失败：${errorText}`,
            fix: `手工执行 记账.py set-state --id ${stage.stageId} --to 待验收；若状态已被人工改走，按账本现状处理，不覆盖人工动作。`,
            output: ran.stdout.trim().slice(0, 400),
            stderr: ran.stderr.trim().slice(0, 400),
          });
        }
      }
    }

    const check = freshStageById(stage.stageId, { ledgerFile: stage.ledgerFile });
    const nowStage = check.stage;
    if (check.ok !== true || nowStage === null) {
      const lookupCode = check.ok !== true
        ? 'ledger_unavailable'
        : (check.ambiguous === true ? 'stage_lookup_ambiguous' : 'stage_missing');
      log({
        step: 'completion-gate-fail', ok: false, code: 'unconfirmed_after_write', lookupCode,
        stageId: stage.stageId, windowId: stageInfo.windowId, round,
        ledgerFile: stage.ledgerFile || null,
        candidates: check.candidates ?? 0,
        error: lookupCode === 'stage_lookup_ambiguous'
          ? `回读本环节所属项目账本存在 ${check.candidates} 个同名环节，无法唯一确认`
          : '回读本环节所属项目账本找不到环节',
      });
      return { ok: false, advanced: false, failed: true, retryable: true, code: 'ledger_write_failed', reasons: ['ledger_write_failed'] };
    }
    const events = Array.isArray(nowStage.events) ? nowStage.events : [];
    if (nowStage.windowId !== stageInfo.windowId || nowStage.status !== '待验收' || nowStage.round !== round) {
      // 写入未生效时可能是其他路径抢先改走：按当前账本事实让位。
      const owned = nowStage.status === '待验收' ? pendingOwnedEvent(events, stage.stageId, round) : null;
      if (owned !== null) {
        log({ step: 'already-pending', ok: true, stageId: stage.stageId, windowId: stageInfo.windowId, round, by: owned.by, reasons: ['already_pending'] });
        await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, { advance: true, review: 'none', reasons: ['already_pending'] });
        return { ok: true, advanced: false, already: true, code: 'already_pending', reasons: ['already_pending'], by: owned.by };
      }
      const errorText = `写后账本为「${nowStage.status || '不可读'}」/退回 ${nowStage.round ?? '?'}，预期待验收/退回 ${round}；不改状态，可重试`;
      log({
        step: 'completion-gate-fail',
        ok: false,
        code: nowStage.status === '待验收' ? 'round_changed_after_write' : 'ledger_write_failed',
        stageId: stage.stageId,
        windowId: stageInfo.windowId,
        round,
        ledgerFile: stage.ledgerFile,
        status: nowStage.status,
        error: `收工自动置待验收失败：${errorText}`,
        fix: `手工执行 记账.py set-state --id ${stage.stageId} --to 待验收；若状态已被人工改走，按账本现状处理，不覆盖人工动作。`,
        output: ran.stdout.trim().slice(0, 400),
        stderr: ran.stderr.trim().slice(0, 400),
      });
      return {
        ok: false,
        advanced: false,
        failed: true,
        retryable: true,
        conflict: nowStage.status !== '已发' && nowStage.status !== '进行中',
        code: 'ledger_write_failed',
        reasons: ['ledger_write_failed'],
      };
    }
    const gateEvents = events.filter(event => event?.kind === 'stage'
      && event.id === stage.stageId
      && event.to === '待验收'
      && event.by === COMPLETION_GATE_ACTOR
      && (event.from === '已发' || event.from === '进行中')
      && Number(event.round ?? 0) === round);
    if (gateEvents.length !== 1) {
      log({
        step: 'completion-gate-fail',
        ok: false,
        code: 'unconfirmed_event_count',
        stageId: stage.stageId,
        windowId: stageInfo.windowId,
        round,
        ledgerFile: stage.ledgerFile,
        status: nowStage.status,
        eventCount: gateEvents.length,
        error: `收工自动置待验收后回读事件确认失败：本入口 ${COMPLETION_GATE_ACTOR} 的同轮待验收记录为 ${gateEvents.length} 条（应恰好 1 条）`,
        fix: `核对 环节事件.jsonl 中环节 ${stage.stageId} 退回 ${round} 的待验收记录；不改回状态以免覆盖其他写入者。`,
      });
      return {
        ok: false,
        advanced: false,
        failed: true,
        code: 'unconfirmed_event_count',
        reasons: ['unconfirmed_event_count'],
      };
    }

    const record = {
      at: iso(),
      review: decision.review,
      reasons: decision.reasons,
      by: COMPLETION_GATE_ACTOR,
      ledgerFile: stage.ledgerFile,
      eventAt: typeof gateEvents[0].at === 'string' ? gateEvents[0].at : null,
    };
    advanced.set(key, record);
    signals.delete(key);
    rejectedEquivalents.delete(key);
    log({
      step: 'advanced',
      ok: true,
      stageId: stage.stageId,
      windowId: stageInfo.windowId,
      round,
      review: decision.review,
      reasons: decision.reasons,
      by: COMPLETION_GATE_ACTOR,
      ledgerFile: stage.ledgerFile,
      eventAt: record.eventAt,
    });
    await releaseHeld({ stageId: stage.stageId, windowId: stageInfo.windowId, round }, {
      advance: true,
      review: decision.review,
      reasons: decision.reasons,
    });
    return {
      ok: true,
      advanced: true,
      already: false,
      yielded: false,
      review: decision.review,
      reasons: decision.reasons,
      code: decision.review === 'manual' ? 'advanced_manual' : 'advanced_auto',
      eventAt: record.eventAt,
    };
  }

  async function recordCompletionSignal(input = {}) {
    const stageId = nonEmpty(input.stageId);
    const windowId = nonEmpty(input.windowId) || nonEmpty(input.sessionId);
    const ledgerFile = nonEmpty(input.ledgerFile);
    const rawRound = Number(input.round);
    const round = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
    const status = nonEmpty(input.status) || 'completed';
    const source = nonEmpty(input.source) || 'dispatch_legacy';
    const receiptId = typeof input.receiptId === 'string' && input.receiptId.trim() !== '' ? input.receiptId.trim() : null;
    const turnBoundary = typeof input.turnBoundary === 'number' ? input.turnBoundary : null;
    if (stageId === '' || windowId === '') {
      log({ step: 'signal-rejected', ok: false, code: 'signal_incomplete', stageId: stageId || null, windowId: windowId || null });
      return { ok: false, advanced: false, recorded: false, code: 'signal_incomplete', reasons: ['signal_incomplete'] };
    }
    const key = deliveryRoundKey({ stageId, windowId, round });
    rememberMeta(key, { stageId, windowId, round, ledgerFile });
    const list = signals.get(key) ?? [];
    const duplicate = list.some(signal => signal.status === status
      && signal.source === source
      && (receiptId !== null && signal.receiptId === receiptId
        ? true
        : (signal.turnBoundary === turnBoundary && signal.turnBoundary !== null)));
    if (duplicate) {
      log({
        step: 'duplicate-signal',
        ok: true,
        stageId,
        windowId,
        round,
        source,
        status,
        turnBoundary,
        receiptId,
      });
    } else {
      list.push({
        stageId,
        windowId,
        round,
        status,
        source,
        receiptId,
        turnBoundary,
        at: iso(),
      });
      signals.set(key, list);
      log({
        step: 'signal-recorded',
        ok: true,
        stageId,
        windowId,
        round,
        source,
        status,
        turnBoundary,
        receiptId,
      });
    }
    const result = await tryAdvance({
      stageId, round, windowId, trigger: 'completion-signal',
      ...(ledgerFile === '' ? {} : { ledgerFile }),
    });
    return { ok: true, recorded: !duplicate, duplicate, ...result };
  }

  async function notifyEquivalentRecord(input = {}) {
    const stageId = nonEmpty(input.stageId);
    const windowId = nonEmpty(input.windowId);
    const ledgerFile = nonEmpty(input.ledgerFile);
    const rawRound = Number(input.round);
    const round = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
    const source = nonEmpty(input.source) || 'sealed-evidence';
    const runId = nonEmpty(input.runId);
    const phase = nonEmpty(input.phase) || 'evidence_ready';
    const integrityOk = input.integrityOk === true;
    const autoPending = input.autoPending === true;
    const specSha = typeof input.specSha === 'string' ? input.specSha.trim() : '';
    const baselineSha = typeof input.baselineSha === 'string' ? input.baselineSha.trim() : '';
    const candidateManifestSha256 = typeof input.candidateManifestSha256 === 'string' && input.candidateManifestSha256.trim() !== ''
      ? input.candidateManifestSha256.trim() : null;
    if (stageId === '' || windowId === '') {
      return { ok: false, advanced: false, recorded: false, code: 'equivalent_incomplete', reasons: ['equivalent_incomplete'], review: 'none' };
    }
    const key = deliveryRoundKey({ stageId, windowId, round });
    let reason = '';
    if (source !== 'sealed-evidence') reason = 'equivalent_source_invalid';
    else if (phase !== 'evidence_ready') reason = 'evidence_not_ready';
    else if (!RUN_ID_PATTERN.test(runId)) reason = 'runid_invalid';
    else if (input.normalEnd !== true) reason = 'normal_end_unconfirmed';
    else if (!SHA256_PATTERN.test(specSha) || !SHA256_PATTERN.test(baselineSha)) reason = 'seal_identity_missing';
    else if (input.sealOk === false) reason = 'seal_mismatch';
    else if (integrityOk !== true) reason = 'evidence_missing';
    if (reason !== '' && !(integrityOk !== true && autoPending && reason === 'evidence_missing' && input.sealOk !== false)) {
      // 非「等价记录」：拒收；enforce autoPending 显式授权的 sealed-evidence 确定性失败例外见下。
      rejectedEquivalents.set(key, { reason, runId: runId || null, at: iso() });
      log({
        step: 'equivalent-rejected',
        ok: false,
        code: reason,
        reason,
        stageId,
        windowId,
        round,
        runId: runId || null,
        phase,
        integrityOk,
      });
      return { ok: false, advanced: false, recorded: false, code: reason, reasons: [reason], review: 'none' };
    }
    rememberMeta(key, { stageId, windowId, round, ledgerFile });
    if (!integrityOk) {
      // enforce 显式 autoPending：sealed evidence_ready 但 integrity.ok=false（如 PROTECT_MODIFIED 确定性失败）
      // 不是「等价交付记录」，而作为引擎完成信号交给入口收拢到待验收（review=manual, evidence_missing），
      // 让既有 autoVerdict 状态机仍按确定性失败自动退回；唯一写入仍在本入口。
      rejectedEquivalents.set(key, { reason: 'evidence_missing', runId, at: iso() });
      normalEndConfirmed.set(key, { runId, at: iso() });
      const list = signals.get(key) ?? [];
      const marker = `equiv:${runId}`;
      if (!list.some(signal => signal.source === 'sealed-evidence' && signal.receiptId === marker)) {
        list.push({
          stageId, windowId, round, status: 'completed', source: 'sealed-evidence',
          receiptId: marker, turnBoundary: null, at: iso(),
        });
        signals.set(key, list);
      }
      log({
        step: 'engine-completion-recorded',
        ok: true,
        stageId, windowId, round, runId, integrityOk: false,
        reason: 'auto_pending_deterministic_failure',
      });
      const result = await tryAdvance({
        stageId, round, windowId, trigger: 'engine-auto-pending',
        ...(ledgerFile === '' ? {} : { ledgerFile }),
      });
      return { ok: true, recorded: true, equivalent: false, ...result };
    }
    equivalents.set(key, {
      source: 'sealed-evidence',
      stageId,
      round,
      windowId,
      runId,
      integrityOk: true,
      phase: 'evidence_ready',
      candidateManifestSha256,
      specSha,
      baselineSha,
      normalEndConfirmed: true,
      at: iso(),
    });
    normalEndConfirmed.set(key, { runId, at: iso() });
    rejectedEquivalents.delete(key);
    log({
      step: 'equivalent-recorded',
      ok: true,
      stageId,
      windowId,
      round,
      runId,
      integrityOk: true,
      candidateManifestSha256,
    });
    const result = await tryAdvance({
      stageId, round, windowId, trigger: 'equivalent-record',
      ...(ledgerFile === '' ? {} : { ledgerFile }),
    });
    return { ok: true, recorded: true, ...result };
  }

  function keysOfWindow(sessionId) {
    const out = [];
    for (const [key, meta] of roundMeta.entries()) {
      if (meta.windowId === sessionId) out.push({ key, ...meta });
    }
    return out;
  }

  async function evaluateWindow(sessionId, trigger) {
    const windowId = nonEmpty(sessionId);
    if (windowId === '') return { ok: false, skipped: true, reason: 'no_window' };
    const endState = stateFor(windowId);
    if (endState.agentStatus !== 'idle') return { ok: true, skipped: true, reason: 'not_idle' };
    if (endState.lastTurnEnd === null) return { ok: true, skipped: true, reason: 'no_turn_end' };
    const keys = keysOfWindow(windowId);
    const noteLookupFailure = (lookup) => {
      if (lookup?.ok === true) return;
      const reason = nonEmpty(lookup?.reason) || 'window_unavailable';
      if (reason !== 'ambiguous_employee_window' && reason !== 'ledger_unavailable') return;
      diagnostic({ stageId: null, windowId, round: null }, endState, [reason], trigger);
      log({
        step: 'completion-gate-noop',
        ok: true,
        code: reason,
        windowId,
        reasons: [reason],
        trigger,
      });
    };
    if (endState.endCode === 'completed' && endState.normalEndCandidate === true) {
      const results = [];
      for (const meta of keys) {
        results.push(await tryAdvance({
          stageId: meta.stageId, round: meta.round, windowId, trigger,
          ...(nonEmpty(meta.ledgerFile) === '' ? {} : { ledgerFile: meta.ledgerFile }),
        }));
      }
      const lookup = await lookupWindow(windowId);
      noteLookupFailure(lookup);
      if (lookup.ok === true && lookup.stage) {
        const stage = lookup.stage;
        const key = deliveryRoundKey({ stageId: stage.stageId, windowId, round: stage.round });
        const hasKey = keys.some(meta => meta.stageId === stage.stageId && meta.round === stage.round);
        if (!hasKey && !advanced.has(key) && isActiveStatus(stage.status)) {
          const reasons = ['no_completion_signal'];
          diagnostic({ stageId: stage.stageId, windowId, round: stage.round }, endState, reasons, trigger);
          log({
            step: 'completion-gate-noop',
            ok: true,
            code: 'no_completion_signal',
            stageId: stage.stageId,
            windowId,
            round: stage.round,
            endCode: endState.endCode,
            reasons,
            trigger,
          });
        }
      }
      return { ok: true, normalEnd: true, results };
    }
    if (endState.endCode !== 'completed') {
      const reasons = ['not_normal_end', `end_${String(endState.endCode ?? 'unknown')}`];
      const lookup = await lookupWindow(windowId);
      noteLookupFailure(lookup);
      const stageForLog = lookup.ok === true ? lookup.stage : null;
      for (const meta of keys) {
        diagnostic(meta, endState, reasons, trigger);
        log({
          step: 'completion-gate-noop',
          ok: true,
          code: reasons[1],
          stageId: meta.stageId,
          windowId,
          round: meta.round,
          endCode: endState.endCode,
          reasons,
          trigger,
        });
        await releaseHeld({ stageId: meta.stageId, windowId, round: meta.round }, {
          advance: false, endCode: String(endState.endCode ?? 'unknown'), reasons,
        });
        signals.delete(meta.key);
      }
      if (stageForLog && isActiveStatus(stageForLog.status) && keys.length === 0) {
        diagnostic({ stageId: stageForLog.stageId, windowId, round: stageForLog.round }, endState, reasons, trigger);
        log({
          step: 'completion-gate-noop',
          ok: true,
          code: reasons[1],
          stageId: stageForLog.stageId,
          windowId,
          round: stageForLog.round,
          endCode: endState.endCode,
          reasons,
          trigger,
        });
      }
      return { ok: true, abnormal: true, released: keys.length, reasons };
    }
    const reasons = ['not_normal_end'];
    if (endState.waiting.user === true) reasons.push('waiting_user');
    if (endState.waiting.approval === true) reasons.push('waiting_approval');
    if (endState.inboxBusy === true) reasons.push('inbox_busy');
    if (endState.inboxBusy === null) reasons.push('inbox_unavailable');
    if (endState.postEndActivity === true) reasons.push('post_end_activity');
    const lookup = await lookupWindow(windowId);
    noteLookupFailure(lookup);
    const stageForLog = lookup.ok === true ? lookup.stage : null;
    for (const meta of keys) diagnostic(meta, endState, reasons, trigger);
    if (stageForLog && isActiveStatus(stageForLog.status) && keys.length === 0) {
      diagnostic({ stageId: stageForLog.stageId, windowId, round: stageForLog.round }, endState, reasons, trigger);
      log({
        step: 'completion-gate-noop',
        ok: true,
        code: reasons.find(item => item !== 'not_normal_end') ?? 'not_normal_end',
        stageId: stageForLog.stageId,
        windowId,
        round: stageForLog.round,
        endCode: endState.endCode,
        reasons,
        trigger,
      });
    }
    return { ok: true, waiting: true, reasons };
  }

  async function onAgentStatus(payload = {}) {
    const agent = payload?.agent;
    const sessionId = nonEmpty(agent?.session?.id) || nonEmpty(agent?.id);
    const status = typeof payload?.status === 'string' ? payload.status : '';
    if (sessionId === '' || status === '') return { ok: false, skipped: true, reason: 'invalid_payload' };
    if (agent !== null && typeof agent === 'object') lastAgents.set(sessionId, agent);
    tracker.agentStatus({ sessionId, status });
    return evaluateWindow(sessionId, 'agent/status');
  }

  async function onSessionEvent(session, event) {
    const sessionId = typeof session === 'string' ? nonEmpty(session) : nonEmpty(session?.id);
    if (sessionId === '' || event === null || typeof event !== 'object' || typeof event.type !== 'string') {
      return { ok: false, skipped: true, reason: 'invalid_event' };
    }
    tracker.sessionEvent({
      sessionId,
      seq: typeof event.seq === 'number' ? event.seq : null,
      type: event.type,
      data: event.data,
    });
    if (event.type === 'turn/start') {
      const turnStart = typeof event.seq === 'number' ? event.seq : -1;
      for (const meta of keysOfWindow(sessionId)) {
        const list = signals.get(meta.key) ?? [];
        const stale = list.filter(signal => typeof signal.turnBoundary === 'number'
          && turnStart >= 0 && signal.turnBoundary >= 0 && signal.turnBoundary < turnStart);
        if (stale.length === 0) continue;
        const fresh = list.filter(signal => !stale.includes(signal));
        if (fresh.length === 0) signals.delete(meta.key);
        else signals.set(meta.key, fresh);
        log({
          step: 'signal-stale',
          ok: true,
          stageId: meta.stageId,
          windowId: sessionId,
          round: meta.round,
          stale: stale.length,
          reason: 'new_turn',
        });
        await releaseHeld({ stageId: meta.stageId, windowId: sessionId, round: meta.round }, {
          advance: false, endCode: 'turn_changed', reasons: ['turn_changed'],
        });
      }
      return { ok: true, turnStart: true };
    }
    if (event.type === 'turn/end' || event.type === 'tool/call' || event.type === 'tool/result'
      || event.type === 'approval/asked' || event.type === 'approval/decided' || event.type === 'user/message') {
      const endState = stateFor(sessionId);
      if (endState.agentStatus === 'idle' && endState.lastTurnEnd !== null) {
        return evaluateWindow(sessionId, `session:${event.type}`);
      }
      if (event.type === 'turn/end' && endState.endCode !== 'completed') {
        const lookup = await lookupWindow(sessionId);
        if (lookup.ok === true && lookup.stage && isActiveStatus(lookup.stage.status)) {
          diagnostic(
            { stageId: lookup.stage.stageId, windowId: sessionId, round: lookup.stage.round },
            endState,
            ['not_normal_end', `end_${String(endState.endCode ?? 'unknown')}`],
            'session:turn/end',
          );
        }
      }
    }
    return { ok: true };
  }

  async function onIdle(sessionId) {
    return evaluateWindow(sessionId, 'auto-receipt-idle');
  }

  function turnBoundaryOf(sessionId) {
    const state = stateFor(nonEmpty(sessionId));
    const seqs = [state.turnStartSeq, state.lastEventSeq]
      .filter(value => typeof value === 'number' && Number.isFinite(value));
    return seqs.length > 0 ? Math.max(...seqs) : -1;
  }

  async function replayHeld() {
    const items = inbox !== null && typeof inbox.heldEntries === 'function' ? inbox.heldEntries() : [];
    let replayed = 0;
    for (const item of Array.isArray(items) ? items : []) {
      if (item === null || typeof item !== 'object' || item.complete !== true) continue;
      const windowId = nonEmpty(item.fromSessionId);
      let stageId = nonEmpty(item.stageId);
      let round = Number.isInteger(item.round) ? item.round : null;
      if (windowId === '') continue;
      if (stageId === '' || round === null) {
        const lookup = await lookupWindow(windowId);
        if (lookup.ok !== true || !lookup.stage) continue;
        stageId = lookup.stage.stageId;
        round = lookup.stage.round;
      }
      const key = deliveryRoundKey({ stageId, windowId, round });
      const list = signals.get(key) ?? [];
      if (!list.some(signal => signal.receiptId === item.id)) {
        list.push({
          stageId,
          windowId,
          round,
          status: nonEmpty(item.status) || 'completed',
          source: 'dispatch_legacy',
          receiptId: typeof item.id === 'string' ? item.id : null,
          turnBoundary: typeof item.turnBoundary === 'number' ? item.turnBoundary : null,
          at: iso(),
          replay: true,
        });
        signals.set(key, list);
        rememberMeta(key, { stageId, windowId, round, ledgerFile: nonEmpty(item.ledgerFile) });
        replayed += 1;
      }
      const meta = roundMeta.get(key);
      const ledgerFile = nonEmpty(item.ledgerFile) || nonEmpty(meta?.ledgerFile);
      await tryAdvance({
        stageId, round, windowId, trigger: 'replay-held',
        ...(ledgerFile === '' ? {} : { ledgerFile }),
      });
    }
    if (replayed > 0) log({ step: 'held-replayed', ok: true, count: replayed });
    return { ok: true, replayed };
  }

  function snapshot() {
    return {
      version: 1,
      signals: [...signals.entries()].map(([key, list]) => ({ key, list: list.map(item => ({ ...item })) })),
      equivalents: [...equivalents.entries()].map(([key, record]) => ({ key, record: { ...record } })),
      rejected: [...rejectedEquivalents.entries()].map(([key, record]) => ({ key, ...record })),
      normalEndConfirmed: [...normalEndConfirmed.entries()].map(([key, record]) => ({ key, ...record })),
      advanced: [...advanced.entries()].map(([key, record]) => ({ key, ...record })),
    };
  }

  function load(input) {
    if (input === null || typeof input !== 'object') return { ok: true, restored: 0 };
    let restored = 0;
    for (const entry of Array.isArray(input.signals) ? input.signals : []) {
      if (typeof entry?.key !== 'string' || !Array.isArray(entry.list)) continue;
      const list = entry.list.filter(item => item !== null && typeof item === 'object').map(item => ({ ...item }));
      if (list.length === 0) continue;
      signals.set(entry.key, list);
      const parts = entry.key.split('|');
      const round = Number(parts[2]);
      rememberMeta(entry.key, {
        stageId: parts[0] ?? '',
        windowId: parts[1] ?? '',
        round: Number.isFinite(round) ? round : 0,
      });
      restored += list.length;
    }
    for (const entry of Array.isArray(input.equivalents) ? input.equivalents : []) {
      if (typeof entry?.key !== 'string' || entry.record === null || typeof entry.record !== 'object') continue;
      equivalents.set(entry.key, { ...entry.record });
      const parts = entry.key.split('|');
      const round = Number(parts[2]);
      rememberMeta(entry.key, {
        stageId: parts[0] ?? '',
        windowId: parts[1] ?? '',
        round: Number.isFinite(round) ? round : 0,
      });
      restored += 1;
    }
    for (const entry of Array.isArray(input.rejected) ? input.rejected : []) {
      if (typeof entry?.key !== 'string') continue;
      rejectedEquivalents.set(entry.key, { reason: nonEmpty(entry.reason) || 'evidence_missing', runId: entry.runId ?? null, at: entry.at ?? iso() });
    }
    for (const entry of Array.isArray(input.normalEndConfirmed) ? input.normalEndConfirmed : []) {
      if (typeof entry?.key !== 'string') continue;
      normalEndConfirmed.set(entry.key, { runId: entry.runId ?? null, at: entry.at ?? iso() });
    }
    for (const entry of Array.isArray(input.advanced) ? input.advanced : []) {
      if (typeof entry?.key !== 'string') continue;
      advanced.set(entry.key, {
        at: entry.at ?? iso(),
        review: entry.review ?? 'none',
        reasons: Array.isArray(entry.reasons) ? entry.reasons : [],
        by: entry.by ?? COMPLETION_GATE_ACTOR,
        ledgerFile: entry.ledgerFile ?? '',
        eventAt: entry.eventAt ?? null,
      });
      restored += 1;
    }
    return { ok: true, restored };
  }

  return {
    actor: COMPLETION_GATE_ACTOR,
    onAgentStatus,
    onSessionEvent,
    onIdle,
    recordCompletionSignal,
    notifyEquivalentRecord,
    tryAdvance,
    releaseHeld,
    lookupWindow,
    turnBoundaryOf,
    replayHeld,
    snapshot,
    load,
    stateOf: sessionId => stateFor(nonEmpty(sessionId)),
  };
}
