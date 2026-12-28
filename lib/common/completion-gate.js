/**
 * P292：完成判定的纯函数（无 I/O、无定时器、无宿主依赖）。
 *
 * 只有「正常结束 + 本轮有明确完成回报或经验证等价交付记录 + 账本环节仍在同轮 已发/进行中」才推进待验收；
 * 无封存/证据不足时推进但标 review='manual' 附原因码；等待/异常/中止/未知不判成功。
 */

const TERMINAL_STAGE_STATUSES = new Set(['pass', 'conditional', 'reject', '作废']);
const ACTIVE_STAGE_STATUSES = new Set(['已发', '进行中']);

export function isTerminalStatus(status) {
  return TERMINAL_STAGE_STATUSES.has(String(status ?? ''));
}

export function isActiveStatus(status) {
  return ACTIVE_STAGE_STATUSES.has(String(status ?? ''));
}

/** 交付轮次键：stageId|windowId|round（同一轮只允许入口推进一次）。 */
export function deliveryRoundKey(input = {}) {
  const stageId = String(input?.stageId ?? '').trim();
  const windowId = String(input?.windowId ?? '').trim();
  const rawRound = Number(input?.round);
  const round = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
  return `${stageId}|${windowId}|${round}`;
}

/** 运行/证据键：交付轮次 + turnSeq + specSha（与引擎 runId 同含义，额外包含 round）。 */
export function runKey(input = {}) {
  const rawRound = Number(input?.round);
  const round = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
  const turnSeq = typeof input?.turnSeq === 'number' && Number.isFinite(input.turnSeq) ? String(input.turnSeq) : '';
  const specSha = typeof input?.specSha === 'string' ? input.specSha : '';
  return `${deliveryRoundKey({ ...input, round })}|${turnSeq}|${specSha}`;
}

export function sameDeliveryRound(a, b) {
  if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object') return false;
  if (String(a.stageId ?? '').trim() === '' || String(b.stageId ?? '').trim() === '') return false;
  if (String(a.windowId ?? '').trim() === '' || String(b.windowId ?? '').trim() === '') return false;
  return deliveryRoundKey(a) === deliveryRoundKey(b);
}

function validEquivalentOf(equivalent, stage) {
  if (equivalent === null || typeof equivalent !== 'object') {
    return { valid: false, reason: '', absent: true };
  }
  const eStage = typeof equivalent.stageId === 'string' && equivalent.stageId.trim() !== ''
    ? equivalent.stageId.trim() : stage.id;
  const eWindow = typeof equivalent.windowId === 'string' && equivalent.windowId.trim() !== ''
    ? equivalent.windowId.trim() : stage.windowId;
  const rawRound = Number(equivalent.round);
  const eRound = Number.isFinite(rawRound) && equivalent.round !== undefined && equivalent.round !== null
    ? Math.trunc(rawRound) : stage.round;
  const phase = equivalent.phase === undefined ? 'evidence_ready' : String(equivalent.phase);
  const identityOk = eStage === stage.id && eWindow === stage.windowId && eRound === stage.round;
  if (!identityOk) return { valid: false, reason: 'equivalent_identity_mismatch' };
  if (equivalent.source !== undefined && equivalent.source !== 'sealed-evidence') {
    return { valid: false, reason: 'equivalent_source_invalid' };
  }
  if (phase !== 'evidence_ready') return { valid: false, reason: 'evidence_not_ready' };
  if (equivalent.integrityOk !== true) return { valid: false, reason: 'evidence_missing' };
  if (typeof equivalent.runId !== 'string' || equivalent.runId.trim() === '') {
    return { valid: false, reason: 'evidence_missing' };
  }
  return { valid: true, reason: '' };
}

/**
 * 判定「是否推进到待验收」。
 * @param {object} input
 * @param {object} input.end 运行结束状态（tracker.stateOf 输出；至少含 normalEndCandidate / endCode）
 * @param {Array|object} input.signals 本轮已暂存的完成回报
 * @param {object|null} input.equivalent 经验证的等价交付记录
 * @param {object} input.stage 现读账本环节 { id, status, round, windowId }
 * @param {string} [input.evidenceReason] 等价记录缺失时的原因码（缺省 no_sealed_spec）
 * @returns {{advance:boolean, review:'none'|'auto'|'manual', reasons:string[]}}
 */
export function decideCompletion(input = {}) {
  const { end = null, signals = [], equivalent = null, stage = null } = input;
  const reasons = [];
  if (stage === null || typeof stage !== 'object') {
    return { advance: false, review: 'none', reasons: ['stage_missing'] };
  }
  const status = String(stage.status ?? '');
  if (isTerminalStatus(status)) return { advance: false, review: 'none', reasons: ['stage_terminal'] };
  if (!isActiveStatus(status)) return { advance: false, review: 'none', reasons: ['stage_not_active'] };
  const stageId = String(stage.id ?? stage.stageId ?? '').trim();
  const windowId = String(stage.windowId ?? '').trim();
  const rawRound = Number(stage.round);
  const stageRound = Number.isFinite(rawRound) ? Math.trunc(rawRound) : 0;
  if (stageId === '' || windowId === '') {
    return { advance: false, review: 'none', reasons: ['stage_incomplete'] };
  }
  const normalStage = { id: stageId, status, round: stageRound, windowId };

  const list = Array.isArray(signals) ? signals : (signals !== null && typeof signals === 'object' ? [signals] : []);
  let matchedCompleted = false;
  let roundMismatch = false;
  for (const signal of list) {
    if (signal === null || typeof signal !== 'object') continue;
    const sStage = typeof signal.stageId === 'string' && signal.stageId.trim() !== '' ? signal.stageId.trim() : stageId;
    const sWindow = typeof signal.windowId === 'string' && signal.windowId.trim() !== '' ? signal.windowId.trim() : windowId;
    const sRawRound = Number(signal.round);
    const sRound = Number.isFinite(sRawRound) ? Math.trunc(sRawRound) : stageRound;
    if (sStage !== stageId || sWindow !== windowId || sRound !== stageRound) {
      roundMismatch = true;
      continue;
    }
    if ((signal.status ?? 'completed') === 'completed') matchedCompleted = true;
    else reasons.push(`signal_${String(signal.status)}`);
  }
  if (roundMismatch) reasons.push('round_changed');

  const equivalentCheck = validEquivalentOf(equivalent, normalStage);
  if (!equivalentCheck.valid && !equivalentCheck.absent) reasons.push(equivalentCheck.reason);
  const evidenceReason = equivalentCheck.valid ? ''
    : (equivalentCheck.reason
      || (typeof input.evidenceReason === 'string' && input.evidenceReason.trim() !== ''
        ? input.evidenceReason.trim() : 'no_sealed_spec'));

  if (end === null || typeof end !== 'object' || end.normalEndCandidate !== true) {
    reasons.push('not_normal_end');
    if (end !== null && typeof end === 'object') {
      const code = typeof end.endCode === 'string' ? end.endCode : '';
      if (code !== '' && code !== 'completed') reasons.push(`end_${code}`);
      else if (code === '') reasons.push('end_unknown');
      if (end.waiting?.user === true) reasons.push('waiting_user');
      if (end.waiting?.approval === true) reasons.push('waiting_approval');
      if (end.inboxBusy === true) reasons.push('inbox_busy');
      if (end.inboxBusy === null || end.inboxBusy === undefined) reasons.push('inbox_unavailable');
      if (end.postEndActivity === true) reasons.push('post_end_activity');
      if (typeof end.agentStatus === 'string' && end.agentStatus !== 'idle') reasons.push('not_idle');
    }
    return { advance: false, review: 'none', reasons: [...new Set(reasons)] };
  }
  if (!matchedCompleted && !equivalentCheck.valid) {
    if (list.length === 0) reasons.push('no_completion_signal');
    else if (!roundMismatch) reasons.push('no_completion_signal');
    return { advance: false, review: 'none', reasons: [...new Set(reasons)] };
  }
  if (equivalentCheck.valid) {
    reasons.push('equivalent_verified');
    return { advance: true, review: 'auto', reasons: [...new Set(reasons)] };
  }
  reasons.push(evidenceReason || 'no_sealed_spec');
  return { advance: true, review: 'manual', reasons: [...new Set(reasons)] };
}
