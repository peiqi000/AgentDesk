/**
 * P222 自动验收 enforce 状态机（默认关闭）。
 *
 * 证据、自动回执、机器建议全部来自 P220/现有影子上游；本模块只在 enforce + 显式开关下，
 * 把已复验的封存结果交受限落账入口。所有账本写入只经 flow.runAutoAccept → 注入 backend
 * → 临时/候选 记账.py；本模块只读账本/要求/决策并写外部 state/journal。
 *
 * 状态：evidence_ready → pending_intent → pending_landed → verdict_intent → verdict_landed；
 * 旁支 awaiting_human / cancelled。任何不确定、人工先行、规则门槛不符、kill switch 都留人工。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './shadow-store.mjs';
import {
  readLedgerStageSnapshot,
  resolveStoredSummaryNotice,
  snapshotFromAcceptanceState,
} from './acceptance-summary.mjs';
import {
  runAutoAccept,
  AUTO_ACCEPTANCE_SCHEMA,
  AUTO_ACCEPTANCE_ACTOR,
} from '../dispatch/flow.js';

export const AUTO_STATE_SCHEMA = 'dsh-acceptance-auto-state/v1';
export const AUTO_ACTOR = AUTO_ACCEPTANCE_ACTOR;

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readJson(file, fallback = null) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function unique(list) {
  return [...new Set(list.filter(item => typeof item === 'string' && item !== ''))];
}

function safeReason(error) {
  return `${error?.code ? `${error.code}: ` : ''}${error instanceof Error ? error.message : String(error ?? 'unknown')}`.slice(0, 800);
}

function assessResult(result) {
  const checks = Array.isArray(result?.checks) ? result.checks : [];
  const manualChecks = Array.isArray(result?.manualChecks) ? result.manualChecks : [];
  const unresolved = Array.isArray(result?.unresolved) ? result.unresolved : [];
  const integrity = result?.integrity !== null && typeof result?.integrity === 'object' ? result.integrity : {};
  const summary = result?.summary !== null && typeof result?.summary === 'object' ? result.summary : {};
  const findings = Array.isArray(integrity.findings) ? integrity.findings : [];
  const deterministicFindings = findings.filter(item => item?.severity === 'deterministic');
  const uncertainFindings = findings.filter(item => item?.severity !== 'deterministic');
  const counts = { pass: 0, fail: 0, error: 0, timeout: 0, cancelled: 0 };
  for (const check of checks) if (Object.hasOwn(counts, check?.verdict)) counts[check.verdict] += 1;
  const countsMatch = ['pass', 'fail', 'error', 'timeout', 'cancelled'].every(key => summary[key] === counts[key]);
  const terminalChecks = checks.length > 0 && checks.every(check => check?.verdict === 'pass' || check?.verdict === 'fail');
  const noInfrastructure = counts.error === 0 && counts.timeout === 0 && counts.cancelled === 0
    && (summary.error ?? 0) === 0 && (summary.timeout ?? 0) === 0 && (summary.cancelled ?? 0) === 0;
  const baselineOk = integrity.baseline === undefined || integrity.baseline?.ok === true;
  const candidateStable = integrity.candidateStable === true;
  const pass = result?.wouldVerdict === 'pass'
    && checks.length > 0 && checks.every(check => check?.verdict === 'pass')
    && counts.pass === checks.length && counts.fail === 0 && countsMatch && noInfrastructure
    && manualChecks.length === 0 && unresolved.length === 0
    && integrity.ok === true && integrity.protectOk === true && baselineOk && candidateStable
    && findings.length === 0;
  const reject = result?.wouldVerdict === 'reject'
    && terminalChecks && countsMatch && noInfrastructure
    && manualChecks.length === 0 && unresolved.length === 0
    && baselineOk && candidateStable && uncertainFindings.length === 0
    && (counts.fail > 0 || deterministicFindings.length > 0);
  const reasons = [];
  if (!result || !['pass', 'reject', 'needs_human'].includes(result.wouldVerdict)) reasons.push('machine_verdict_unknown');
  if (manualChecks.length > 0) reasons.push('manualChecks');
  if (unresolved.length > 0) reasons.push(`unresolved:${unresolved.map(item => item?.code ?? 'unknown').slice(0, 8).join(',')}`);
  if (!noInfrastructure) reasons.push('infrastructure_timeout_cancelled');
  if (!baselineOk) reasons.push('baseline_invalid');
  if (!candidateStable) reasons.push('candidate_unstable');
  if (!countsMatch) reasons.push('summary_mismatch');
  if (result?.wouldVerdict === 'needs_human') reasons.push('machine_needs_human');
  if (result?.wouldVerdict === 'pass' && !pass) {
    if (checks.length === 0 || !checks.every(check => check?.verdict === 'pass')) reasons.push('checks_not_all_pass');
    if (integrity.ok !== true || integrity.protectOk !== true) reasons.push('integrity_not_ok');
    if (findings.length > 0) reasons.push('integrity_findings');
  }
  if (result?.wouldVerdict === 'reject' && !reject) {
    if (!terminalChecks) reasons.push('nonterminal_checks');
    if (uncertainFindings.length > 0) reasons.push('uncertain_findings');
    if (counts.fail === 0 && deterministicFindings.length === 0) reasons.push('no_deterministic_failure');
    if (manualChecks.length > 0 || unresolved.length > 0) reasons.push('reject_not_machine_only');
  }
  return {
    pass,
    reject,
    reasons: unique(reasons),
    counts,
    passed: checks.length,
    total: checks.length,
  };
}

function compact(value, max = 160) {
  return String(value ?? '').replace(/[\r\n\t]+/gu, ' ').replace(/\s{2,}/gu, ' ').trim().slice(0, max);
}

function summarizeFailures(result) {
  const failures = [];
  for (const check of Array.isArray(result?.checks) ? result.checks : []) {
    if (check?.verdict !== 'fail') continue;
    const exp = check.expectation !== null && typeof check.expectation === 'object' ? check.expectation : {};
    let expected = '确定性硬检查通过';
    if (exp.type === 'command' || exp.type === 'regression') {
      expected = `exit=${exp.exit}；断言=${Array.isArray(exp.assertions) ? exp.assertions.length : 0}条`
        + (exp.report ? `；报告断言=${Array.isArray(exp.report.assertions) ? exp.report.assertions.length : 0}条` : '');
    } else if (exp.type === 'mutation') {
      expected = `mutation=${exp.target ?? '?'}；green→red→green 控制成立`;
    } else if (exp.type === 'fail_to_pass') {
      expected = `fail_to_pass；red.against=${exp.red?.against ?? '?'}；red→green 控制成立`;
    } else if (Object.keys(exp).length > 0) {
      expected = `期望=${compact(JSON.stringify(exp), 120)}`;
    }
    const actualParts = [`verdict=fail`, `exitCode=${check.exitCode ?? 'null'}`];
    const failedAssertions = (Array.isArray(check.assertions) ? check.assertions : []).filter(item => item?.ok === false);
    if (failedAssertions.length > 0) {
      actualParts.push(`失败断言=${failedAssertions.slice(0, 2).map(item => compact(item.reason ?? JSON.stringify(item), 60)).join('/')}`);
    }
    if (check.error?.message) actualParts.push(`error=${compact(check.error.message, 80)}`);
    if (check.timedOut) actualParts.push('timedOut=true');
    if (check.signal) actualParts.push(`signal=${check.signal}`);
    failures.push({ id: compact(check.id, 64), expected: compact(expected, 140), actual: compact(actualParts.join('；'), 180) });
  }
  for (const finding of Array.isArray(result?.integrity?.findings) ? result.integrity.findings : []) {
    if (finding?.severity !== 'deterministic') continue;
    failures.push({
      id: compact(`${finding.code ?? 'INTEGRITY'}${finding.path ? `:${finding.path}` : ''}`, 80),
      expected: '受保护路径/完整性基线保持一致',
      actual: compact(finding.message ?? finding.code ?? '完整性发现', 180),
    });
  }
  if (failures.length === 0) failures.push({ id: 'deterministic-failure', expected: '机器判据通过', actual: '封存 verifier 报告确定性失败' });
  return failures;
}

/**
 * @param deps {cfg,kernel,store,backend,at,journal,saveState,notifyFn,isClosed,isEnabled?}
 */
export function createAutoController(deps) {
  const { cfg, kernel, store, backend, at, journal, saveState, notifyFn } = deps;
  const isClosed = typeof deps.isClosed === 'function' ? deps.isClosed : () => false;
  const isEnabled = typeof deps.isEnabled === 'function' ? deps.isEnabled : () => true;
  const advancePending = typeof deps.advancePending === 'function' ? deps.advancePending : null;
  const PENDING_OWNED_ACTORS = new Set(['completion-gate', 'idle-auto-pending', 'acceptance-engine']);

  function autoJournal(state, entry = {}) {
    return journal({
      actor: AUTO_ACTOR,
      runId: state.runId,
      stageId: state.stageId,
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      specSha: state.specSha,
      baselineSha: state.baselineSha,
      attempt: state.attempt,
      evidenceHash: state.manifestSha256 ?? state.evidenceHash,
      ...entry,
    });
  }

  function ledgerStage(state) {
    const ledger = readJson(state.ledgerFile, null);
    const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
    const stage = stages.find(item => item?.id === state.stageId) ?? null;
    if (stage === null) return null;
    return {
      id: typeof stage['id'] === 'string' ? stage['id'] : '',
      status: typeof stage['状态'] === 'string' ? stage['状态'] : '',
      round: Number(stage['退回次数'] ?? 0),
      windowId: typeof stage['员工窗口'] === 'string' ? stage['员工窗口'] : '',
    };
  }

  /** P266/P292：该环节最近一次「→待验收」若是自动路径（统一入口或旧操作者）落的，返回 {by, from, round}；否则 null。 */
  function idlePendingEventOf(state) {
    try {
      const file = path.join(path.dirname(state.ledgerFile), '环节事件.jsonl');
      if (!fs.existsSync(file)) return null;
      let hit = null;
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/u)) {
        if (line.trim() === '') continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event?.kind !== 'stage' || event.id !== state.stageId || event.to !== '待验收') continue;
        if (!PENDING_OWNED_ACTORS.has(event.by)) { hit = null; continue; }
        if ((event.from === '已发' || event.from === '进行中')) {
          hit = { by: event.by, from: event.from, round: Number(event.round ?? 0) };
        } else {
          hit = null;
        }
      }
      return hit;
    } catch {
      return null;
    }
  }

  function initAuto(state) {
    if (state.auto !== null && typeof state.auto === 'object' && state.auto.schema === AUTO_STATE_SCHEMA) return state.auto;
    state.auto = {
      schema: AUTO_STATE_SCHEMA,
      status: 'evidence_ready',
      requestId: `accept-auto:${state.runId}`,
      actor: AUTO_ACTOR,
      createdAt: at(),
      rulesRevision: cfg.rulesRevision || null,
      sealRulesRevision: typeof state.sealRulesRevision === 'string' ? state.sealRulesRevision : null,
      actualAction: 'None',
      reasons: [],
      pending: null,
      verdict: null,
      decisionId: null,
      round: null,
      derived: null,
      notify: null,
      stopped: null,
    };
    return state.auto;
  }

  function guard(point) {
    if (isClosed()) return { code: 'engine_closed', closed: true, message: `engine closed at ${point}` };
    if (cfg.mode !== 'enforce' || isEnabled() === false) {
      return { code: 'config_disabled', closed: false, message: `automatic landing disabled at ${point}` };
    }
    const stop = store.readStop();
    if (stop !== null) return { code: 'acceptance_stop', closed: false, stop, message: `acceptance.stop: ${stop.reason}` };
    return null;
  }

  function verifyEvidence(state) {
    try {
      if (typeof state.evidenceDir !== 'string' || state.evidenceDir === '') return { ok: false, reason: 'evidence_missing', detail: '没有证据目录' };
      if (typeof state.manifestSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(state.manifestSha256)) return { ok: false, reason: 'manifest_hash_missing', detail: '没有证据清单哈希' };
      const manifestFile = path.join(state.evidenceDir, 'manifest.json');
      if (!fs.existsSync(manifestFile)) return { ok: false, reason: 'evidence_missing', detail: 'manifest.json 缺失' };
      if (sha256Hex(fs.readFileSync(manifestFile)) !== state.manifestSha256) return { ok: false, reason: 'manifest_hash_mismatch', detail: 'manifest.json 与封存锚点不符' };
      const resultFile = path.join(state.evidenceDir, 'result.json');
      if (!fs.existsSync(resultFile)) return { ok: false, reason: 'evidence_missing', detail: 'result.json 缺失' };
      if (sha256Hex(fs.readFileSync(resultFile)) !== state.resultSha256) return { ok: false, reason: 'result_hash_mismatch', detail: 'result.json 与落证时哈希不符' };
      for (const [kind, fileKey, hashKey] of [['回执 JSON', 'receiptJsonPath', 'receiptJsonSha256'], ['回执 Markdown', 'receiptMdPath', 'receiptMdSha256']]) {
        const file = state[fileKey];
        if (typeof file !== 'string' || file === '' || !fs.existsSync(file)) return { ok: false, reason: 'receipt_missing', detail: `${kind} 缺失` };
        if (sha256Hex(fs.readFileSync(file)) !== state[hashKey]) return { ok: false, reason: 'receipt_hash_mismatch', detail: `${kind} 与落证时哈希不符` };
      }
      const verified = kernel.verifyV2Result(state.evidenceDir, { expectedManifestSha256: state.manifestSha256 });
      const result = verified?.result;
      if (!result || typeof result !== 'object') return { ok: false, reason: 'verify_failed', detail: 'verifier 没有返回 result' };
      if (verified.runId !== state.runId || result.runId !== state.runId) return { ok: false, reason: 'verify_failed', detail: 'runId 与状态不一致' };
      if (result.stageId !== state.stageId || result.windowId !== state.windowId || result.turnSeq !== state.turnSeq) {
        return { ok: false, reason: 'verify_failed', detail: 'stageId/windowId/turnSeq 与状态不一致' };
      }
      if (!Number.isInteger(result.attempt) || result.attempt !== state.attempt) return { ok: false, reason: 'verify_failed', detail: 'attempt 与状态不一致' };
      if (result.specSha256 !== state.specSha || result.baselineManifestSha256 !== state.baselineSha) {
        return { ok: false, reason: 'verify_failed', detail: 'spec/基线哈希与状态不一致' };
      }
      if (sha256Hex(fs.readFileSync(resultFile)) !== state.resultSha256) return { ok: false, reason: 'result_hash_mismatch', detail: '复验后 result.json 哈希变化' };
      try {
        const receipt = JSON.parse(fs.readFileSync(state.receiptJsonPath, 'utf8'));
        if (receipt?.runId !== state.runId) return { ok: false, reason: 'receipt_identity_mismatch', detail: '回执 runId 与状态不一致' };
      } catch {
        return { ok: false, reason: 'receipt_invalid', detail: '回执 JSON 不可解析' };
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, reason: 'verify_failed', detail: safeReason(error) };
    }
  }

  function snapshotSha(state) {
    try {
      if (typeof kernel.snapshotTree !== 'function') return { ok: false, reason: 'snapshot_unavailable' };
      const seal = store.readSeal(state.stageId, state.windowId);
      const exclude = Array.isArray(seal?.spec?.integrity?.exclude) ? seal.spec.integrity.exclude : [];
      const snap = kernel.snapshotTree(state.root, { excludePatterns: exclude });
      return { ok: true, sha: snap.manifestSha256 };
    } catch (error) {
      return { ok: false, reason: 'snapshot_failed', detail: safeReason(error) };
    }
  }

  function makeRecord(state, seal, result, action, extra) {
    return {
      schema: AUTO_ACCEPTANCE_SCHEMA,
      actor: AUTO_ACTOR,
      mode: 'enforce',
      action,
      requestId: `accept-auto:${state.runId}`,
      runId: state.runId,
      stageId: state.stageId,
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      specSha: state.specSha,
      baselineSha: state.baselineSha,
      evidenceHash: state.manifestSha256,
      resultSha: state.resultSha256,
      receiptJsonSha: state.receiptJsonSha256,
      receiptMdSha: state.receiptMdSha256,
      evidenceDir: state.evidenceDir,
      receiptJsonPath: state.receiptJsonPath,
      receiptMdPath: state.receiptMdPath,
      root: state.root,
      ledgerFile: state.ledgerFile,
      rulesRevision: cfg.rulesRevision,
      machineVerdict: result.wouldVerdict,
      intentAt: at(),
      ...extra,
    };
  }

  function autoEnv(state) {
    return {
      root: state.root,
      ledgerFile: state.ledgerFile,
      backend,
      guard: ({ point }) => {
        const g = guard(point);
        return g;
      },
    };
  }

  function notifyRecord(state) {
    const stageNow = ledgerStage(state);
    const acceptanceSummary = resolveStoredSummaryNotice(
      state.acceptanceSummary,
      snapshotFromAcceptanceState(
        state,
        store.readSeal(state.stageId, state.windowId),
        readLedgerStageSnapshot(state.ledgerFile, state.stageId),
      ),
    );
    return {
      runId: state.runId,
      requestId: `accept-auto:${state.runId}`,
      stageId: state.stageId,
      stageName: state.stageName ?? '',
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      mode: 'enforce',
      phase: state.phase,
      autoStatus: state.auto?.status ?? null,
      wouldVerdict: state.wouldVerdict ?? null,
      machineVerdict: state.auto?.machineVerdict ?? state.wouldVerdict ?? null,
      machineSuggestion: state.auto?.machineVerdict ?? state.machineSuggestion ?? null,
      ledgerStatus: stageNow?.status ?? null,
      round: stageNow?.round ?? state.auto?.round ?? null,
      actualAction: state.auto?.actualAction ?? 'None',
      reasons: Array.isArray(state.auto?.reasons) ? state.auto.reasons : [],
      rulesRevision: state.auto?.rulesRevision ?? cfg.rulesRevision ?? null,
      sealRulesRevision: state.auto?.sealRulesRevision ?? null,
      decisionId: state.auto?.decisionId ?? null,
      derived: state.auto?.derived ?? null,
      stopped: state.auto?.stopped ?? null,
      summary: state.summary ?? null,
      manualChecks: Array.isArray(state.manualChecks) ? state.manualChecks : [],
      unresolved: Array.isArray(state.unresolved) ? state.unresolved : [],
      receiptMdPath: state.receiptMdPath ?? null,
      receiptJsonPath: state.receiptJsonPath ?? null,
      receiptMdSha256: state.receiptMdSha256 ?? null,
      receiptJsonSha256: state.receiptJsonSha256 ?? null,
      evidenceDir: state.evidenceDir ?? null,
      manifestSha256: state.manifestSha256 ?? null,
      evidenceHash: state.evidenceHash ?? null,
      resultSha256: state.resultSha256 ?? null,
      root: state.root ?? '',
      ledgerFile: state.ledgerFile ?? '',
      detail: state.auto?.lastError ?? null,
      error: state.error ?? null,
      acceptanceSummary,
    };
  }

  function notificationSettled(state) {
    if (cfg.notify !== true || typeof notifyFn !== 'function') return true;
    return state.auto?.notify !== null && state.auto?.notify !== undefined && typeof state.auto.notify.status === 'string';
  }

  /** 至多一次：先耐久记 sending，再投递；失败只记 journal/state，不重试、不改账本事实。 */
  async function notifyOnce(state) {
    if (cfg.notify !== true || typeof notifyFn !== 'function') return;
    if (state.auto?.notify !== null && state.auto?.notify !== undefined && typeof state.auto.notify.status === 'string') return;
    const attemptedAt = at();
    state.auto.notify = { status: 'sending', attemptedAt };
    try { saveState(state); } catch { /* 记录失败也绝不重复投递 */ }
    autoJournal(state, { phase: 'auto-notify-intent', prevPhase: state.phase, reason: 'enforce-notification', actor: AUTO_ACTOR });
    let result;
    try {
      result = await notifyFn(notifyRecord(state));
    } catch (error) {
      result = { ok: false, error: safeReason(error) };
    }
    if (result === null || typeof result !== 'object') result = { ok: false, error: 'notify returned no result' };
    const ok = result.ok === true;
    state.auto.notify = {
      status: ok ? 'sent' : 'failed',
      attemptedAt,
      finishedAt: at(),
      ok,
      targetSessionId: typeof result.targetSessionId === 'string' ? result.targetSessionId : null,
      messageId: typeof result.messageId === 'string' ? result.messageId : null,
      taskId: typeof result.taskId === 'string' ? result.taskId : null,
      error: ok ? null : String(result.error ?? 'notify failed'),
    };
    try { saveState(state); } catch { /* ignore */ }
    autoJournal(state, {
      phase: ok ? 'notify-sent' : 'notify-failed',
      prevPhase: state.phase,
      actor: AUTO_ACTOR,
      reason: ok ? 'enforce-notification' : null,
      error: ok ? null : state.auto.notify.error,
      targetSessionId: state.auto.notify.targetSessionId,
      messageId: state.auto.notify.messageId,
    });
  }

  async function finalizeAwaiting(state, reasons, actualAction, extra = {}) {
    const auto = state.auto;
    auto.status = 'awaiting_human';
    auto.reasons = unique([...(auto.reasons ?? []), ...reasons]);
    auto.actualAction = actualAction;
    auto.endedAt = at();
    state.phase = 'awaiting_human';
    state.endedAt = at();
    Object.assign(auto, extra);
    try { saveState(state); } catch { /* ignore */ }
    autoJournal(state, {
      phase: 'auto-awaiting-human',
      prevPhase: 'evidence_ready',
      reason: auto.reasons.join(','),
      ledgerBefore: auto.pending?.before ?? auto.verdict?.before ?? null,
      ledgerAfter: ledgerStage(state),
      dId: auto.decisionId,
      round: auto.round,
      error: auto.lastError ?? null,
    });
    await notifyOnce(state);
  }

  function markStop(state, stop, where, actualAction = 'None', extra = {}) {
    const auto = state.auto;
    auto.stopped = { actor: stop?.actor || 'kill-switch', reason: stop?.reason || 'acceptance.stop', at: at(), where };
    auto.reasons = unique([...(auto.reasons ?? []), `stopped:${where}`]);
    auto.actualAction = actualAction;
    auto.status = 'cancelled';
    auto.endedAt = at();
    state.phase = 'cancelled';
    state.prevPhase = state.prevPhase ?? 'evidence_ready';
    state.cancelled = { ...auto.stopped };
    state.endedAt = auto.endedAt;
    Object.assign(auto, extra);
    try { saveState(state); } catch { /* ignore */ }
    autoJournal(state, {
      phase: 'auto-stopped',
      prevPhase: 'evidence_ready',
      actor: auto.stopped.actor,
      reason: `${where}: ${auto.stopped.reason}`,
      cancelled: auto.stopped,
      ledgerAfter: ledgerStage(state),
      dId: auto.decisionId,
      round: auto.round,
    });
  }

  async function finishStopped(state, stop, where) {
    markStop(state, stop, where, 'None');
    await notifyOnce(state);
  }

  async function afterFactsLanded(state, res, target, stopped = false) {
    const auto = state.auto;
    const derived = res.derived ?? { ok: false, refreshed: [], pending: ['派生文件'] };
    if (res.decisionId !== undefined && res.decisionId !== null) auto.decisionId = res.decisionId;
    auto.round = Number.isInteger(res.round) ? res.round : auto.round;
    auto.derived = derived;
    auto.actualAction = target;
    auto.verdict = {
      ...auto.verdict,
      stageBefore: res.stageBefore ?? auto.verdict?.stageBefore ?? null,
      stageAfter: res.stage ?? null,
      landedAt: at(),
      decisionId: auto.decisionId,
      round: auto.round,
      operations: res.operations ?? [],
    };
    auto.reasons = derived.ok === true && !stopped ? [] : [stopped ? 'stopped_before_derived' : 'derived_pending'];
    state.endedAt = at();
    if (stopped) {
      auto.status = 'awaiting_human';
      state.phase = 'awaiting_human';
      auto.stopped = { actor: auto.stopped?.actor || 'kill-switch', reason: auto.stopped?.reason || 'acceptance.stop', at: at(), where: 'verdict-derived' };
    } else {
      auto.status = 'verdict_landed';
      state.phase = 'verdict_landed';
      auto.endedAt = at();
    }
    try { saveState(state); } catch { /* ignore */ }
    autoJournal(state, {
      phase: stopped ? 'auto-awaiting-human' : 'auto-verdict-landed',
      prevPhase: 'verdict_intent',
      reason: `${target};D=${auto.decisionId};round=${auto.round};derived=${derived.ok === true ? 'ok' : 'pending'}`,
      ledgerBefore: auto.verdict.stageBefore ?? null,
      ledgerAfter: ledgerStage(state),
      dId: auto.decisionId,
      round: auto.round,
      requestId: res.requestId ?? auto.requestId,
      derived,
      error: derived.ok === true ? null : derived.error ?? null,
    });
    if (derived.ok !== true && !stopped) autoJournal(state, { phase: 'auto-derived-pending', prevPhase: state.phase, reason: 'derived_pending', derived, requestId: auto.requestId });
    await notifyOnce(state);
  }

  async function handle(state) {
    if (cfg.mode !== 'enforce' || state.mode !== 'enforce') return state;
    if (state.auto === null || typeof state.auto !== 'object') {
      const old = { ...initAuto(state) };
      state.sealRulesRevision = null;
      saveState(state);
      autoJournal(state, { phase: 'auto-initialized', prevPhase: state.prevPhase ?? null, reason: 'enforce-evidence-ready' });
      void old;
    }
    const auto = initAuto(state);
    const sealNow = store.readSeal(state.stageId, state.windowId);
    if (auto.sealRulesRevision === null) auto.sealRulesRevision = typeof sealNow?.rulesRevision === 'string' ? sealNow.rulesRevision : null;

    if (state.phase === 'awaiting_human' || state.phase === 'cancelled') {
      await notifyOnce(state);
      return state;
    }
    if (state.phase === 'verdict_landed') {
      if (auto.derived?.ok === true) {
        await notifyOnce(state);
        return state;
      }
      if (sealNow === null || sealNow.schema !== 'dsh-acceptance-shadow-seal/v1' || sealNow.specSha256 !== state.specSha
        || sealNow.baselineManifestSha256 !== state.baselineSha || sealNow.stageId !== state.stageId || sealNow.windowId !== state.windowId) {
        auto.status = 'awaiting_human';
        state.phase = 'awaiting_human';
        auto.reasons = ['seal_missing'];
        auto.lastError = '派生待刷新时发现封存记录缺失或被改，停止自动续跑';
        auto.endedAt = at();
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, { phase: 'auto-awaiting-human', prevPhase: 'verdict_landed', reason: 'seal_missing', dId: auto.decisionId, round: auto.round });
        await notifyOnce(state);
        return state;
      }
      // 派生失败续跑：账本与 D 条已落，重放同一自动记录只会核对旧事实并再次刷新派生。
      if (isClosed()) return state;
      const stop = store.readStop();
      if (stop !== null) {
        auto.status = 'awaiting_human';
        state.phase = 'awaiting_human';
        auto.reasons = ['stopped_before_derived_retry'];
        auto.stopped = { actor: stop.actor, reason: stop.reason, at: at(), where: 'derived-retry' };
        auto.endedAt = at();
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, { phase: 'auto-awaiting-human', prevPhase: 'verdict_landed', actor: auto.stopped.actor, reason: 'stopped_before_derived_retry' });
        await notifyOnce(state);
        return state;
      }
      const record = auto.verdict?.record;
      if (!record) {
        await finalizeAwaiting(state, ['verdict_record_missing'], 'None');
        return state;
      }
      let res;
      try { res = await runAutoAccept(record, autoEnv(state)); } catch (error) {
        auto.lastError = safeReason(error);
        autoJournal(state, { phase: 'auto-write-failed', prevPhase: state.phase, reason: 'derived-retry-exception', error: auto.lastError });
        try { saveState(state); } catch { /* ignore */ }
        return state;
      }
      if (res.closed === true) return state;
      if (res.derived?.ok === true) {
        auto.derived = res.derived;
        auto.verdict.operations = res.operations ?? auto.verdict.operations;
        auto.reasons = [];
        auto.endedAt = at();
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, { phase: 'auto-derived-refreshed', prevPhase: 'verdict_landed', reason: 'same-requestId-derived-retry', derived: auto.derived, dId: auto.decisionId, round: auto.round, requestId: auto.requestId });
        await notifyOnce(state);
        return state;
      }
      auto.derived = res.derived ?? auto.derived;
      auto.lastError = res.error?.message ?? res.message ?? null;
      try { saveState(state); } catch { /* ignore */ }
      autoJournal(state, { phase: 'auto-derived-pending', prevPhase: 'verdict_landed', reason: 'derived-retry-failed', error: auto.lastError });
      return state;
    }
    if (isClosed()) return state;
    if (sealNow === null || sealNow.schema !== 'dsh-acceptance-shadow-seal/v1' || sealNow.specSha256 !== state.specSha
      || sealNow.baselineManifestSha256 !== state.baselineSha || sealNow.stageId !== state.stageId || sealNow.windowId !== state.windowId) {
      auto.lastError = '封存记录缺失或与状态不一致';
      await finalizeAwaiting(state, ['seal_missing'], auto.actualAction && auto.actualAction !== 'None' ? auto.actualAction : 'None');
      return state;
    }
    if (guard('auto-handle') !== null) {
      const g = guard('auto-handle');
      if (g?.closed === true) return state;
      if (g?.stop) {
        const pendingLanded = auto.status === 'pending_landed';
        if (pendingLanded) {
          auto.stopped = { actor: g.stop.actor, reason: g.stop.reason, at: at(), where: 'after-pending' };
          await finalizeAwaiting(state, ['stopped_after_pending'], '待验收', { stopped: auto.stopped });
          return state;
        }
        await finishStopped(state, g.stop, `before-${auto.status}`);
        return state;
      }
      if (g?.code === 'config_disabled') {
        autoJournal(state, { phase: 'auto-write-blocked', prevPhase: state.phase, reason: 'config_disabled' });
        return state;
      }
    }

    const verified = verifyEvidence(state);
    if (verified.ok !== true) {
      auto.lastError = `${verified.reason}: ${verified.detail ?? ''}`.trim();
      auto.machineVerdict = null;
      await finalizeAwaiting(state, ['evidence_invalid', verified.reason], 'None');
      return state;
    }
    const result = verified.result;
    const assessed = assessResult(result);
    auto.machineVerdict = result.wouldVerdict;
    auto.machineEligible = { pass: assessed.pass, reject: assessed.reject, reasons: assessed.reasons };
    autoJournal(state, {
      phase: 'auto-evidence-verified',
      prevPhase: state.prevPhase ?? null,
      reason: `${result.wouldVerdict};passEligible=${assessed.pass};rejectEligible=${assessed.reject}`,
      receiptJsonSha: state.receiptJsonSha256,
      resultSha: state.resultSha256,
    });
    try { saveState(state); } catch { /* ignore */ }

    if (cfg.autoPending !== true) {
      auto.lastError = 'autoPending_disabled';
      await finalizeAwaiting(state, ['autoPending_disabled'], 'None');
      return state;
    }

    if (auto.status === 'evidence_ready') {
      const stageNow = ledgerStage(state);
      if (stageNow === null) {
        await finalizeAwaiting(state, ['stage_missing'], 'None');
        return state;
      }
      if (stageNow.windowId !== state.windowId) {
        await finalizeAwaiting(state, ['window_mismatch'], 'None');
        return state;
      }
      // P266/P292：已被统一入口或旧自动路径置为待验收时，自动引擎不再误判「让位人工」：按已落待验收继续。
      let pendingBase = stageNow;
      let alreadyIdlePending = false;
      let pendingOwner = null;
      if (stageNow.status === '待验收') {
        const idleEvent = idlePendingEventOf(state);
        if (idleEvent === null || idleEvent.round !== stageNow.round || stageNow.round !== Number(state.stageRound ?? 0)) {
          await finalizeAwaiting(state, ['already_pending_before_auto'], 'None');
          return state;
        }
        pendingBase = { status: idleEvent.from, round: stageNow.round, windowId: stageNow.windowId };
        alreadyIdlePending = true;
        pendingOwner = idleEvent.by;
      } else if (!['已发', '进行中'].includes(stageNow.status) || stageNow.round !== Number(state.stageRound ?? 0)) {
        if (stageNow.status === 'pass' || stageNow.status === 'conditional' || stageNow.status === '作废') {
          await finalizeAwaiting(state, ['manual_decided_before_auto'], 'None');
        } else {
          await finalizeAwaiting(state, ['stage_changed_before_auto'], 'None');
        }
        return state;
      }
      const snap = snapshotSha(state);
      if (snap.ok !== true || snap.sha !== result.candidateManifestSha256) {
        auto.lastError = snap.ok === true ? `candidate_now=${snap.sha};manifest=${result.candidateManifestSha256}` : snap.detail ?? snap.reason;
        await finalizeAwaiting(state, ['candidate_changed_before_landing'], 'None');
        return state;
      }
      const record = makeRecord(state, sealNow, result, 'pending', {
        beforeStatus: pendingBase.status,
        beforeRound: pendingBase.round,
      });
      auto.pending = {
        record,
        requestId: record.requestId,
        intentAt: record.intentAt,
        before: pendingBase,
        after: alreadyIdlePending ? stageNow : null,
        ...(alreadyIdlePending ? { landedAt: at(), operations: [] } : {}),
        lastError: null,
      };
      auto.status = alreadyIdlePending ? 'pending_landed' : 'pending_intent';
      state.phase = auto.status;
      if (alreadyIdlePending) {
        auto.actualAction = '待验收';
        auto.candidateAfterPendingSha = snap.sha;
      }
      try { saveState(state); } catch { /* ignore */ }
      autoJournal(state, {
        phase: alreadyIdlePending ? 'auto-pending-landed' : 'auto-pending-intent',
        prevPhase: 'evidence_ready',
        actor: AUTO_ACTOR,
        reason: alreadyIdlePending
          ? (pendingOwner === 'idle-auto-pending' ? 'idle-auto-pending-already-landed' : `${pendingOwner || 'auto'}-already-landed`)
          : `set-state:${stageNow.status}->待验收`,
        ledgerBefore: pendingBase,
        ledgerAfter: alreadyIdlePending ? stageNow : null,
        requestId: record.requestId,
      });
    }

    if (auto.status === 'pending_intent') {
      // P292：pending 分支只调注入的统一入口（completion-gate），不自行写 set-state。
      let res;
      const pendingRound = Number.isInteger(auto.pending?.before?.round)
        ? auto.pending.before.round
        : (Number.isInteger(state.stageRound) ? state.stageRound : 0);
      if (advancePending === null) {
        res = { ok: false, advanced: false, code: 'advance_unavailable', reasons: ['advance_unavailable'], review: 'none' };
      } else {
        try {
          res = await advancePending({
            stageId: state.stageId,
            round: pendingRound,
            windowId: state.windowId,
            source: 'sealed-evidence',
            runId: state.runId,
            integrityOk: state.integrityOk === true,
            candidateManifestSha256: state.candidateManifestSha256 ?? null,
            phase: 'evidence_ready',
            specSha: state.specSha,
            baselineSha: state.baselineSha,
            normalEnd: true,
            autoPending: true,
          });
        } catch (error) {
          res = { ok: false, advanced: false, code: 'pending-exception', reasons: ['pending-exception'], error: { message: safeReason(error) } };
        }
      }
      if (res === null || typeof res !== 'object') {
        res = { ok: false, advanced: false, code: 'pending_invalid_result', reasons: ['pending_invalid_result'] };
      }
      if (res.advanced === true || res.already === true) {
        const afterStage = ledgerStage(state);
        auto.pending.after = afterStage ?? res.stage ?? null;
        auto.pending.landedAt = at();
        auto.pending.operations = Array.isArray(res.operations) ? res.operations : [];
        auto.pending.lastError = null;
        auto.actualAction = '待验收';
        auto.status = 'pending_landed';
        state.phase = 'pending_landed';
        const snapAfter = snapshotSha(state);
        auto.candidateAfterPendingSha = snapAfter.ok === true ? snapAfter.sha : null;
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, {
          phase: 'auto-pending-landed',
          prevPhase: 'pending_intent',
          actor: AUTO_ACTOR,
          reason: res.already === true
            ? 'same-request-already-landed'
            : (res.review === 'auto' ? 'completion-gate:equivalent' : 'completion-gate:signal'),
          ledgerBefore: auto.pending.before,
          ledgerAfter: auto.pending.after,
          requestId: auto.requestId,
          operations: auto.pending.operations,
        });
      } else if (res.retryable === true) {
        auto.pending.lastError = res.error?.message ?? res.message ?? res.code ?? 'pending_failed';
        auto.lastError = auto.pending.lastError;
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, { phase: 'auto-write-failed', prevPhase: 'pending_intent', reason: res.code || 'pending_failed', error: auto.lastError, requestId: auto.requestId });
        return state;
      } else {
        const reason = res.code || (Array.isArray(res.reasons) && res.reasons[0]) || 'pending_conflict';
        auto.pending.lastError = res.error?.message ?? res.message ?? reason;
        auto.lastError = auto.pending.lastError;
        await finalizeAwaiting(state, [reason], 'None');
        return state;
      }
    }

    if (auto.status === 'pending_landed') {
      const reasons = [];
      if (cfg.autoVerdict !== true) reasons.push('autoVerdict_disabled');
      if (nonEmpty(cfg.rulesRevision) === '') {
        reasons.push('rulesRevision_empty');
      } else if (typeof auto.sealRulesRevision !== 'string' || auto.sealRulesRevision === '') {
        reasons.push('rulesRevision_missing_in_seal');
      } else if (auto.sealRulesRevision !== cfg.rulesRevision) {
        reasons.push('rulesRevision_mismatch');
      }
      if (reasons.length > 0) {
        auto.lastError = reasons.join(';');
        await finalizeAwaiting(state, reasons, '待验收');
        return state;
      }
      if (!assessed.pass && !assessed.reject) {
        auto.lastError = assessed.reasons.join(',');
        await finalizeAwaiting(state, assessed.reasons.length > 0 ? assessed.reasons : ['machine_not_eligible'], '待验收');
        return state;
      }
      const stageBeforeVerdict = ledgerStage(state);
      if (stageBeforeVerdict === null || stageBeforeVerdict.windowId !== state.windowId
        || stageBeforeVerdict.status !== '待验收' || stageBeforeVerdict.round !== auto.pending.before.round) {
        auto.lastError = `ledger changed before verdict: ${JSON.stringify(stageBeforeVerdict)}`;
        await finalizeAwaiting(state, ['manual_first_or_stage_changed'], '待验收');
        return state;
      }
      if (auto.candidateAfterPendingSha !== null && auto.candidateAfterPendingSha !== undefined) {
        const snap = snapshotSha(state);
        if (snap.ok !== true || snap.sha !== auto.candidateAfterPendingSha) {
          auto.lastError = snap.ok === true ? `candidate_now=${snap.sha}` : snap.detail ?? snap.reason;
          await finalizeAwaiting(state, ['candidate_changed_after_pending'], '待验收');
          return state;
        }
      }
      const target = assessed.reject ? 'reject' : 'pass';
      if (target === 'reject' && auto.pending.before.round >= 2) {
        await finalizeAwaiting(state, ['reject_limit_reached'], '待验收');
        return state;
      }
      if (target === 'pass') {
        const reqs = readJson(path.join(path.dirname(state.ledgerFile), '要求.json'), []);
        const linked = (Array.isArray(reqs) ? reqs : []).filter(item => item && item['状态'] === '生效' && item['适用类型'] === '任务'
          && Array.isArray(item['关联环节']) && item['关联环节'].includes(state.stageId));
        if (linked.length > 0) {
          auto.lastError = `active task requirements linked: ${linked.map(item => item.id).join(',')}`;
          await finalizeAwaiting(state, ['requirements_would_change'], '待验收');
          return state;
        }
      }
      const facts = target === 'pass'
        ? { passed: assessed.pass ? assessed.passed : 0, total: assessed.total, passedCount: assessed.counts.pass }
        : { failures: summarizeFailures(result) };
      const record = makeRecord(state, sealNow, result, target, {
        beforeStatus: '待验收',
        beforeRound: auto.pending.before.round,
        facts: target === 'pass' ? { passed: assessed.passed, total: assessed.total } : facts,
      });
      auto.verdict = {
        record,
        target,
        requestId: record.requestId,
        intentAt: record.intentAt,
        before: stageBeforeVerdict,
        lastError: null,
      };
      auto.status = 'verdict_intent';
      state.phase = 'verdict_intent';
      try { saveState(state); } catch { /* ignore */ }
      autoJournal(state, {
        phase: 'auto-verdict-intent',
        prevPhase: 'pending_landed',
        actor: AUTO_ACTOR,
        reason: `${target};requestId=${record.requestId}`,
        ledgerBefore: stageBeforeVerdict,
        ledgerAfter: null,
        requestId: record.requestId,
        rulesRevision: cfg.rulesRevision,
      });
    }

    if (auto.status === 'verdict_intent') {
      const target = auto.verdict?.target;
      const record = auto.verdict?.record;
      if (!record || (target !== 'pass' && target !== 'reject')) {
        await finalizeAwaiting(state, ['verdict_record_missing'], '待验收');
        return state;
      }
      let res;
      try { res = await runAutoAccept(record, autoEnv(state)); } catch (error) {
        auto.verdict.lastError = safeReason(error);
        auto.lastError = auto.verdict.lastError;
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, { phase: 'auto-write-failed', prevPhase: 'verdict_intent', reason: 'verdict-exception', error: auto.lastError, requestId: auto.requestId });
        return state;
      }
      if (res.closed === true) return state;
      if (res.factsLanded === true || res.landed === true) {
        await afterFactsLanded(state, res, target, res.stopped === true);
        return state;
      }
      if (res.stopped === true) {
        if (res.facts?.stage === true) {
          auto.decisionId = res.decisionId ?? null;
          auto.actualAction = target;
          auto.derived = res.derived ?? { ok: false, refreshed: [], pending: ['派生文件'] };
          auto.verdict.partialFacts = res.facts;
          auto.verdict.stageAfter = res.stage ?? null;
          auto.verdict.operations = res.operations ?? [];
          auto.round = res.round ?? auto.round;
          auto.stopped = { actor: res.stop?.actor || 'kill-switch', reason: res.stop?.reason || res.message, at: at(), where: 'verdict-intent' };
          auto.lastError = res.facts.decision === true ? 'stopped_before_derived' : 'stopped_after_stage_before_decision';
          await finalizeAwaiting(state, ['stopped_mid_verdict', res.facts.decision === true ? 'derived_pending' : 'decision_missing'], target, { stopped: auto.stopped });
        } else {
          auto.verdict.lastError = res.message ?? res.code;
          await finishStopped(state, res.stop ?? { actor: 'kill-switch', reason: res.message || res.code }, 'verdict-intent');
        }
        return state;
      }
      if (res.conflict === true || res.facts?.stage === true) {
        auto.verdict.lastError = res.error?.message ?? res.message ?? res.code;
        auto.lastError = auto.verdict.lastError;
        auto.verdict.partialFacts = res.facts ?? null;
        if (res.facts?.stage === true) {
          auto.actualAction = target;
          auto.decisionId = res.decisionId ?? auto.decisionId;
          auto.derived = res.derived ?? auto.derived;
          auto.verdict.stageAfter = res.stage ?? null;
          auto.verdict.operations = res.operations ?? [];
          await finalizeAwaiting(state, [res.code || 'verdict_partial'], target);
        } else {
          await finalizeAwaiting(state, [res.code || 'verdict_conflict'], '待验收');
        }
        return state;
      }
      if (res.retryable === true) {
        auto.verdict.lastError = res.error?.message ?? res.message ?? res.code;
        auto.lastError = auto.verdict.lastError;
        auto.verdict.partialFacts = res.facts ?? null;
        if (res.facts?.stage === true) auto.decisionId = res.decisionId ?? auto.decisionId;
        try { saveState(state); } catch { /* ignore */ }
        autoJournal(state, {
          phase: 'auto-write-failed',
          prevPhase: 'verdict_intent',
          reason: res.code || 'verdict_failed',
          error: auto.lastError,
          requestId: auto.requestId,
          dId: auto.decisionId,
          operations: res.operations ?? [],
        });
        return state;
      }
      auto.verdict.lastError = res.error?.message ?? res.message ?? 'unknown auto verdict result';
      await finalizeAwaiting(state, [res.code || 'verdict_failed'], res.facts?.stage === true ? target : '待验收');
      return state;
    }

    return state;
  }

  return { handle, notifyOnce, verifyEvidence, assessResult, isSettled };

  function isSettled(state) {
    if (cfg.mode !== 'enforce' || !state?.auto) return false;
    if (state.phase === 'awaiting_human' || state.phase === 'cancelled') return notificationSettled(state);
    if (state.phase === 'verdict_landed') return state.auto.derived?.ok === true && notificationSettled(state);
    return false;
  }
}
