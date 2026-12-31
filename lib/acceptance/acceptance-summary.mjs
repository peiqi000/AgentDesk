/**
 * 验收摘要（P21）：确定性生成 ≤1500 字符的「验收摘要.md」文本，供总控裁决时只读摘要。
 *
 * 边界：
 * - 只读输入：result.json 内容/结果对象、同一次 run 的元数据、当前待验收快照；不调模型、不联网、
 *   不读除输入外的仓库文件（文件读取辅助函数由调用方显式传入路径）。
 * - 全部字段取自 result 与 metadata 源值，不重算判定、不写账本、不改状态。
 * - 同一输入两次生成文本逐字节相同；缺字段/越界返回明确错误，不输出半截内容。
 * - 新鲜度：与当前状态/封存/账本环节的 runId、环节、窗口、轮次、候选哈希、基线哈希比对，不一致标「过期」。
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export const ACCEPTANCE_SUMMARY_FILENAME = '验收摘要.md';
export const ACCEPTANCE_SUMMARY_MAX_CHARS = 1500;
export const ACCEPTANCE_FRESH_STATUSES = Object.freeze(['已发', '进行中', '待验收']);
const SHA256_RE = /^[a-f0-9]{64}$/u;
const DELIVERABLE_LIST_CAP = 20;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function sha256Text(text) {
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function failure(code, message) {
  return { ok: false, error: { code, message } };
}

function clipText(value, max) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

function clipMiddle(value, max) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  const tail = Math.max(0, Math.floor((max - 1) / 2));
  const head = Math.max(0, max - 1 - tail);
  return `${text.slice(0, head)}…${tail > 0 ? text.slice(-tail) : ''}`;
}

function boolText(value) {
  return value === true ? 'true' : 'false';
}

function codeText(value) {
  return value === null || value === undefined ? 'null' : String(value);
}

/** 读取账本环节快照（只读调用方给的账本文件）；缺失/不可读返回 null。 */
export function readLedgerStageSnapshot(ledgerFile, stageId) {
  try {
    if (!nonEmptyString(ledgerFile) || !nonEmptyString(stageId)) return null;
    const raw = fs.readFileSync(ledgerFile, 'utf8').replace(/^\uFEFF/u, '');
    const ledger = JSON.parse(raw);
    const stages = Array.isArray(ledger?.['环节']) ? ledger['环节'] : [];
    const stage = stages.find(item => item?.id === stageId);
    if (!isObject(stage)) return null;
    const round = Number(stage['退回次数'] ?? 0);
    return {
      id: typeof stage.id === 'string' ? stage.id : '',
      windowId: typeof stage['员工窗口'] === 'string' ? stage['员工窗口'] : '',
      round: Number.isFinite(round) ? round : NaN,
      status: typeof stage['状态'] === 'string' ? stage['状态'] : '',
    };
  } catch {
    return null;
  }
}

/** 由引擎 state / seal 记录 / 账本环节记录组装新鲜度快照（纯函数）。 */
export function snapshotFromAcceptanceState(state, seal, ledgerStage) {
  const stateObj = state !== null && typeof state === 'object' ? state : {};
  const sealObj = seal !== null && typeof seal === 'object' ? seal : null;
  const ledgerObj = ledgerStage !== null && typeof ledgerStage === 'object' ? ledgerStage : null;
  return {
    state: {
      runId: stateObj.runId ?? null,
      stageId: stateObj.stageId ?? null,
      windowId: stateObj.windowId ?? null,
      round: Number.isInteger(stateObj.stageRound) ? stateObj.stageRound : 0,
      specSha: stateObj.specSha ?? null,
      baselineSha: stateObj.baselineSha ?? null,
      candidateManifestSha256: stateObj.candidateManifestSha256 ?? null,
    },
    seal: sealObj === null ? null : {
      stageId: sealObj.stageId ?? null,
      windowId: sealObj.windowId ?? null,
      specSha256: sealObj.specSha256 ?? null,
      baselineManifestSha256: sealObj.baselineManifestSha256 ?? null,
    },
    ledgerStage: ledgerObj === null ? null : {
      id: ledgerObj.id ?? null,
      windowId: ledgerObj.windowId ?? null,
      round: Number.isFinite(Number(ledgerObj.round)) ? Number(ledgerObj.round) : NaN,
      status: typeof ledgerObj.status === 'string' ? ledgerObj.status : '',
    },
  };
}

/** 新鲜度比对：返回不一致原因列表（空表示一致）。 */
export function evaluateFreshnessReasons(identity, snapshot) {
  const reasons = [];
  if (!isObject(identity) || !isObject(snapshot)) return ['新鲜度快照缺失'];
  const state = isObject(snapshot.state) ? snapshot.state : null;
  const seal = isObject(snapshot.seal) ? snapshot.seal : null;
  const ledger = isObject(snapshot.ledgerStage) ? snapshot.ledgerStage : null;
  if (state === null) {
    reasons.push('状态快照缺失');
  } else {
    if (state.runId !== identity.runId) reasons.push('状态runId不一致');
    if (state.stageId !== identity.stageId) reasons.push('状态环节不一致');
    if (state.windowId !== identity.windowId) reasons.push('状态窗口不一致');
    if (Number(state.round) !== Number(identity.round)) reasons.push('状态轮次不一致');
    if (state.specSha !== identity.specSha) reasons.push('状态specSha不一致');
    if (state.baselineSha !== identity.baselineSha) reasons.push('状态基线哈希不一致');
    if (state.candidateManifestSha256 !== identity.candidateSha) reasons.push('状态候选哈希不一致');
  }
  if (seal === null) {
    reasons.push('封存记录缺失');
  } else {
    if (seal.stageId !== identity.stageId) reasons.push('封存环节不一致');
    if (seal.windowId !== identity.windowId) reasons.push('封存窗口不一致');
    if (seal.specSha256 !== identity.specSha) reasons.push('封存specSha不一致');
    if (seal.baselineManifestSha256 !== identity.baselineSha) reasons.push('封存基线哈希不一致');
  }
  if (ledger === null) {
    reasons.push('账本环节缺失');
  } else {
    if (ledger.id !== identity.stageId) reasons.push('账本环节不一致');
    if (ledger.windowId !== identity.windowId) reasons.push('账本窗口不一致');
    if (Number(ledger.round) !== Number(identity.round)) reasons.push('账本轮次不一致');
    if (!ACCEPTANCE_FRESH_STATUSES.includes(ledger.status)) reasons.push(`账本状态=${ledger.status || '未知'}`);
  }
  return [...new Set(reasons)];
}

function validateBuildInput(result, metadata, snapshot) {
  const missing = [];
  if (!isObject(result)) missing.push('result');
  if (!isObject(metadata)) missing.push('metadata');
  if (!isObject(snapshot)) missing.push('snapshot');
  if (missing.length > 0) return { missing };
  for (const key of [
    'schema', 'runId', 'stageId', 'windowId', 'turnSeq', 'attempt', 'specSha256',
    'baselineManifestSha256', 'candidateManifestSha256', 'wouldVerdict',
    'checks', 'summary', 'manualChecks', 'unresolved', 'integrity',
  ]) {
    if (result[key] === undefined || result[key] === null) missing.push(`result.${key}`);
  }
  for (const key of [
    'runId', 'stageId', 'windowId', 'turnSeq', 'attempt', 'round',
    'evidenceHash', 'resultSha256', 'receiptMdPath', 'receiptJsonPath',
    'receiptMdSha256', 'receiptJsonSha256', 'evidenceDir', 'resultPath', 'summaryPath',
  ]) {
    if (metadata[key] === undefined || metadata[key] === null) missing.push(`metadata.${key}`);
  }
  if (!isObject(snapshot.state)) missing.push('snapshot.state');
  else {
    for (const key of ['runId', 'stageId', 'windowId', 'round', 'specSha', 'baselineSha', 'candidateManifestSha256']) {
      if (snapshot.state[key] === undefined) missing.push(`snapshot.state.${key}`);
    }
  }
  if (!Object.prototype.hasOwnProperty.call(snapshot, 'seal')) missing.push('snapshot.seal');
  if (!Object.prototype.hasOwnProperty.call(snapshot, 'ledgerStage')) missing.push('snapshot.ledgerStage');
  if (isObject(result)) {
    if (!isObject(result.summary)) missing.push('result.summary');
    else {
      for (const key of ['total', 'pass', 'fail', 'error', 'timeout', 'cancelled']) {
        if (!Number.isFinite(result.summary[key])) missing.push(`result.summary.${key}`);
      }
    }
    if (!Array.isArray(result.checks)) missing.push('result.checks');
    if (!Array.isArray(result.manualChecks)) missing.push('result.manualChecks');
    if (!Array.isArray(result.unresolved)) missing.push('result.unresolved');
    if (!isObject(result.integrity)) missing.push('result.integrity');
    else {
      if (!Array.isArray(result.integrity.findings)) missing.push('result.integrity.findings');
      if (!isObject(result.integrity.deliverables)) missing.push('result.integrity.deliverables');
      else {
        for (const key of ['added', 'modified', 'deleted']) {
          if (!Array.isArray(result.integrity.deliverables[key])) missing.push(`result.integrity.deliverables.${key}`);
        }
        if (!Number.isFinite(result.integrity.deliverables.total)) missing.push('result.integrity.deliverables.total');
      }
    }
  }
  return { missing: [...new Set(missing)] };
}

function invalidField(message) {
  return failure('SUMMARY_FIELD_INVALID', message);
}

function renderSummary(result, metadata, identity, freshness) {
  const stageName = nonEmptyString(metadata.stageName) ? ` ${clipText(metadata.stageName, 40)}` : '';
  const header = [
    `- 环节：${identity.stageId}${stageName}｜轮次：${identity.round}｜runId：${identity.runId}｜turnSeq：${identity.turnSeq}｜机器建议：${result.wouldVerdict}`,
    `- 检查：总${result.summary.total}｜pass${result.summary.pass}｜fail${result.summary.fail}｜error${result.summary.error}｜timeout${result.summary.timeout}｜cancelled${result.summary.cancelled}`,
  ];
  const checkItems = result.checks.map(check => {
    const base = `${clipText(check.id, 40)}｜${clipText(check.name, 40)}｜${check.verdict}/${codeText(check.exitCode)}`;
    if (check.verdict === 'pass') return { required: false, text: base };
    const err = isObject(check.error) ? check.error : null;
    const reason = err === null
      ? `verdict=${check.verdict}`
      : `${clipText(err.code ?? check.verdict, 40)}: ${clipText(err.message ?? '', 80)}`;
    const pointer = checkFailurePointer(check, metadata.resultPath);
    return { required: true, text: `${base}｜原因=${reason}｜证据=${clipText(pointer, 120)}` };
  });
  const passCheckCount = checkItems.filter(item => item.required !== true).length;
  const integrity = result.integrity;
  const findings = integrity.findings;
  const findingEntries = findings.map(item => `[${clipText(item?.code ?? '', 40)}] ${clipText(item?.message ?? '', 80)}`);
  const hashLine = `- 哈希：specSha=${result.specSha256}｜baselineManifestSha=${result.baselineManifestSha256}｜candidateManifestSha=${result.candidateManifestSha256}｜evidenceHash=${metadata.evidenceHash}`;
  const manualEntries = result.manualChecks.map(item => `${clipText(item?.id ?? '', 40)}｜${clipText(item?.name ?? '', 40)}`);
  const unresolvedEntries = result.unresolved.map(item => {
    const checkId = item?.checkId ? `｜${clipText(item.checkId, 40)}` : '';
    return `[${clipText(item?.code ?? '', 40)}]${checkId}｜${clipText(item?.message ?? '', 20)}`;
  });
  const deliverables = integrity.deliverables;
  const deliverableRows = [
    ...deliverables.added.map(item => ({ kind: 'added', path: item?.path, sha256: item?.sha256 })),
    ...deliverables.modified.map(item => ({ kind: 'modified', path: item?.path, sha256: item?.sha256 })),
    ...deliverables.deleted.map(item => ({ kind: 'deleted', path: item?.path, sha256: item?.sha256 })),
  ];
  const deliverableEntries = deliverableRows.slice(0, DELIVERABLE_LIST_CAP).map(row =>
    `${row.kind} ${clipMiddle(row.path ?? '', 90)} sha256=${row.sha256 ?? ''}`);
  const deliverablesTotal = deliverables.total;
  const receiptDir = pathDirname(metadata.receiptMdPath);
  const receiptDirSame = receiptDir !== null
    && receiptDir === pathDirname(metadata.receiptJsonPath)
    && receiptDir === pathDirname(metadata.summaryPath);
  const evidenceParts = [`证据目录=${metadata.evidenceDir}（result.json）`];
  if (receiptDirSame) evidenceParts.push(`回执目录=${receiptDir}（自动回执.md/json、验收摘要.md）`);
  else {
    evidenceParts.push(`自动回执.md=${metadata.receiptMdPath}`);
    evidenceParts.push(`自动回执.json=${metadata.receiptJsonPath}`);
    evidenceParts.push(`验收摘要=${metadata.summaryPath}`);
  }
  const evidenceLine = `- 证据：${evidenceParts.map(part => part.replace(/^证据目录=/, '目录=').replace(/^回执目录=/, '回执=')).join('｜')}`;
  const freshLine = freshness.fresh === true
    ? '- 新鲜度：一致'
    : `- 新鲜度：过期（${freshness.reasons.join('；')}）`;
  const manualLine = result.manualChecks.length === 0 ? '- manualChecks：无' : `- manualChecks：${manualEntries.join('；')}`;
  const unresolvedLine = result.unresolved.length === 0 ? '- unresolved：无' : `- unresolved：${unresolvedEntries.join('；')}`;
  const findingsLine = findings.length === 0 ? null : `- findings：${findingEntries.join('；')}`;
  const deliverableHeader = `- 交付改动：共 ${deliverablesTotal} 项（added ${deliverables.added.length}｜modified ${deliverables.modified.length}｜deleted ${deliverables.deleted.length}；完整清单见自动回执）`;

  const renderWithCounts = counts => {
    const includedCheckTexts = [];
    let passSeen = 0;
    for (const item of checkItems) {
      if (item.required) includedCheckTexts.push(item.text);
      else {
        if (passSeen < counts.pass) includedCheckTexts.push(item.text);
        passSeen += 1;
      }
    }
    const totalChecks = checkItems.length;
    const checkLines = [];
    if (totalChecks === 0) checkLines.push('- 检查项：无');
    else {
      checkLines.push('- 检查项：');
      for (const entry of includedCheckTexts) checkLines.push(`  - ${entry}`);
      if (includedCheckTexts.length < totalChecks) {
        checkLines.push(`  - …（预算截断：仅列 ${includedCheckTexts.length}/${totalChecks} 项，完整见自动回执）`);
      }
    }
    const lines = [
      ...header,
      ...checkLines,
      `- 完整性：ok=${boolText(integrity.ok)}｜protectOk=${boolText(integrity.protectOk)}｜candidateStable=${boolText(integrity.candidateStable)}｜findings=${findings.length}`,
    ];
    if (findingsLine !== null) lines.push(findingsLine);
    lines.push(hashLine, manualLine, unresolvedLine, deliverableHeader);
    if (deliverablesTotal > 0) {
      if (counts.deliverables > 0) {
        for (const entry of deliverableEntries.slice(0, counts.deliverables)) lines.push(`  - ${entry}`);
      }
      const shown = Math.min(counts.deliverables, deliverableEntries.length);
      if (shown < deliverablesTotal) {
        const prefix = shown === 0 ? '  - …（预算截断：未列出' : `  - …（仅列前 ${shown}`;
        lines.push(`${prefix}，共 ${deliverablesTotal} 项${deliverablesTotal > DELIVERABLE_LIST_CAP ? `，最多列前 ${DELIVERABLE_LIST_CAP} 项` : ''}，完整清单见自动回执）`);
      }
    }
    lines.push(evidenceLine, freshLine);
    return lines.join('\n');
  };

  const counts = { pass: 0, deliverables: 0 };
  let text = renderWithCounts(counts);
  if (text.length > ACCEPTANCE_SUMMARY_MAX_CHARS) {
    return failure('SUMMARY_TOO_LONG', `摘要必需部分已超过 ${ACCEPTANCE_SUMMARY_MAX_CHARS} 字符（${text.length}），退回原回执路径`);
  }
  // 必需组（manualChecks/unresolved/findings/非 pass 检查项）已全部在基础渲染中；
  // 余量只填通过项明细与交付改动明细，预算不足时只截断这两类。
  for (let i = 1; i <= passCheckCount; i += 1) {
    const trial = { ...counts, pass: i };
    if (renderWithCounts(trial).length <= ACCEPTANCE_SUMMARY_MAX_CHARS) counts.pass = i;
    else break;
  }
  for (let i = 1; i <= deliverableEntries.length; i += 1) {
    const trial = { ...counts, deliverables: i };
    if (renderWithCounts(trial).length <= ACCEPTANCE_SUMMARY_MAX_CHARS) counts.deliverables = i;
    else break;
  }
  text = renderWithCounts(counts);
  if (text.length > ACCEPTANCE_SUMMARY_MAX_CHARS) {
    return failure('SUMMARY_TOO_LONG', `摘要超过 ${ACCEPTANCE_SUMMARY_MAX_CHARS} 字符（${text.length}），退回原回执路径`);
  }
  return { ok: true, text };
}

function pathDirname(file) {
  if (typeof file !== 'string' || file.trim() === '') return null;
  const index = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  if (index <= 0) return null;
  return file.slice(0, index);
}

function checkFailurePointer(check, resultPath) {
  const attempts = Array.isArray(check.attempts) ? check.attempts : [];
  for (let i = attempts.length - 1; i >= 0; i -= 1) {
    const attempt = attempts[i];
    for (const key of ['stderr', 'stdout', 'report']) {
      const pointer = attempt?.[key]?.path;
      if (nonEmptyString(pointer)) return pointer;
    }
  }
  return resultPath;
}

/**
 * 确定性生成验收摘要文本。
 * @returns {{ok:true,text:string,sha256:string,fresh:boolean,staleReasons:string[],identity:object}|{ok:false,error:{code:string,message:string}}}
 */
export function buildAcceptanceSummary(input = {}) {
  if (!isObject(input)) return failure('SUMMARY_INPUT_INVALID', '需要 {result, metadata, snapshot} 对象');
  let result = input.result;
  if (typeof result === 'string') {
    try { result = JSON.parse(result.replace(/^\uFEFF/u, '')); } catch (error) {
      return failure('SUMMARY_RESULT_INVALID', `result.json 不可解析：${error?.message ?? String(error)}`);
    }
  }
  const metadata = input.metadata;
  const snapshot = input.snapshot;
  const validation = validateBuildInput(result, metadata, snapshot);
  if (validation.missing.length > 0) {
    return failure('SUMMARY_MISSING_FIELD', `缺少字段：${validation.missing.join('、')}`);
  }
  if (result.schema !== 'dsh-check-result/v2') return invalidField('result.schema 必须是 dsh-check-result/v2');
  if (!['pass', 'reject', 'needs_human'].includes(result.wouldVerdict)) return invalidField('result.wouldVerdict 枚举非法');
  for (const [label, value] of [
    ['result.runId', result.runId], ['result.stageId', result.stageId], ['result.windowId', result.windowId],
    ['metadata.runId', metadata.runId], ['metadata.stageId', metadata.stageId], ['metadata.windowId', metadata.windowId],
    ['metadata.receiptMdPath', metadata.receiptMdPath], ['metadata.receiptJsonPath', metadata.receiptJsonPath],
    ['metadata.evidenceDir', metadata.evidenceDir], ['metadata.resultPath', metadata.resultPath],
    ['metadata.summaryPath', metadata.summaryPath],
  ]) {
    if (!nonEmptyString(value)) return invalidField(`${label} 必须是非空字符串`);
  }
  for (const [label, value] of [
    ['result.specSha256', result.specSha256], ['result.baselineManifestSha256', result.baselineManifestSha256],
    ['result.candidateManifestSha256', result.candidateManifestSha256], ['metadata.evidenceHash', metadata.evidenceHash],
    ['metadata.resultSha256', metadata.resultSha256], ['metadata.receiptMdSha256', metadata.receiptMdSha256],
    ['metadata.receiptJsonSha256', metadata.receiptJsonSha256],
  ]) {
    if (typeof value !== 'string' || !SHA256_RE.test(value)) return invalidField(`${label} 必须是 64 位小写 SHA256`);
  }
  if (!Number.isFinite(result.turnSeq) || !Number.isInteger(result.attempt) || result.attempt < 0) {
    return invalidField('result.turnSeq/attempt 必须为数字');
  }
  if (!Number.isInteger(metadata.round) || metadata.round < 0) return invalidField('metadata.round 必须为非负整数');
  if (!Number.isFinite(metadata.turnSeq) || !Number.isInteger(metadata.attempt)) return invalidField('metadata.turnSeq/attempt 必须为数字');
  if (!isObject(result.integrity) || typeof result.integrity.ok !== 'boolean'
    || typeof result.integrity.protectOk !== 'boolean' || typeof result.integrity.candidateStable !== 'boolean') {
    return invalidField('result.integrity.ok/protectOk/candidateStable 必须为布尔值');
  }
  for (const check of result.checks) {
    if (!isObject(check) || !nonEmptyString(check.id) || typeof check.name !== 'string'
      || typeof check.verdict !== 'string' || !(check.exitCode === null || Number.isFinite(check.exitCode))) {
      return invalidField('result.checks 项需要 id/name/verdict/exitCode');
    }
  }
  for (const item of result.manualChecks) {
    if (!isObject(item) || !nonEmptyString(item.id) || typeof item.name !== 'string') {
      return invalidField('result.manualChecks 项需要 id/name');
    }
  }
  for (const item of result.unresolved) {
    if (!isObject(item) || typeof item.code !== 'string' || typeof item.message !== 'string') {
      return invalidField('result.unresolved 项需要 code/message');
    }
  }
  for (const item of result.integrity.findings) {
    if (!isObject(item) || typeof item.code !== 'string' || typeof item.message !== 'string') {
      return invalidField('result.integrity.findings 项需要 code/message');
    }
  }
  for (const key of ['added', 'modified', 'deleted']) {
    for (const item of result.integrity.deliverables[key]) {
      if (!isObject(item) || typeof item.path !== 'string' || typeof item.sha256 !== 'string') {
        return invalidField(`result.integrity.deliverables.${key} 项需要 path/sha256`);
      }
    }
  }
  const identityMismatch = [
    ['runId', result.runId, metadata.runId],
    ['stageId', result.stageId, metadata.stageId],
    ['windowId', result.windowId, metadata.windowId],
    ['turnSeq', result.turnSeq, metadata.turnSeq],
    ['attempt', result.attempt, metadata.attempt],
  ].filter(([, left, right]) => left !== right);
  if (identityMismatch.length > 0) {
    return failure('SUMMARY_IDENTITY_MISMATCH', `result 与 metadata 不一致：${identityMismatch.map(([key]) => key).join('、')}`);
  }
  const identity = {
    runId: result.runId,
    stageId: result.stageId,
    stageName: typeof metadata.stageName === 'string' ? metadata.stageName : '',
    windowId: result.windowId,
    turnSeq: result.turnSeq,
    attempt: result.attempt,
    round: metadata.round,
    machineSuggestion: result.wouldVerdict,
    specSha: result.specSha256,
    baselineSha: result.baselineManifestSha256,
    candidateSha: result.candidateManifestSha256,
    evidenceHash: metadata.evidenceHash,
    resultSha256: metadata.resultSha256,
    receiptMdPath: metadata.receiptMdPath,
    receiptJsonPath: metadata.receiptJsonPath,
    receiptMdSha256: metadata.receiptMdSha256,
    receiptJsonSha256: metadata.receiptJsonSha256,
    evidenceDir: metadata.evidenceDir,
    resultPath: metadata.resultPath,
    summaryPath: metadata.summaryPath,
  };
  const staleReasons = evaluateFreshnessReasons(identity, snapshot);
  const rendered = renderSummary(result, metadata, identity, { fresh: staleReasons.length === 0, reasons: staleReasons });
  if (rendered.ok !== true) return rendered;
  const text = rendered.text;
  if (text.length > ACCEPTANCE_SUMMARY_MAX_CHARS) {
    return failure('SUMMARY_TOO_LONG', `摘要超过 ${ACCEPTANCE_SUMMARY_MAX_CHARS} 字符（${text.length}），退回原回执路径`);
  }
  return {
    ok: true,
    text,
    sha256: sha256Text(text),
    fresh: staleReasons.length === 0,
    staleReasons,
    identity,
  };
}

/**
 * 通知前复核已落盘的摘要：文本/哈希/长度/生成时新鲜/当前快照仍一致。
 * 不可用时只返回原因，不回传过期或矛盾文本。
 */
export function resolveStoredSummaryNotice(stored, snapshot) {
  if (!isObject(stored) || stored.ok !== true) {
    const error = isObject(stored) && isObject(stored.error) ? stored.error : null;
    return { ok: false, reason: error?.code ?? 'summary_unavailable', detail: clipText(error?.message ?? '', 200) || null };
  }
  if (!nonEmptyString(stored.text) || stored.text.length > ACCEPTANCE_SUMMARY_MAX_CHARS) {
    return { ok: false, reason: 'summary_invalid', detail: null };
  }
  if (typeof stored.sha256 !== 'string' || stored.sha256 !== sha256Text(stored.text)) {
    return { ok: false, reason: 'summary_hash_mismatch', detail: null };
  }
  if (stored.fresh !== true) {
    const reasons = Array.isArray(stored.staleReasons) ? stored.staleReasons : [];
    return { ok: false, reason: 'summary_stale', detail: reasons.join('；') || '生成时已过期' };
  }
  if (!isObject(stored.identity)) return { ok: false, reason: 'summary_identity_missing', detail: null };
  const reasons = evaluateFreshnessReasons(stored.identity, snapshot);
  if (reasons.length > 0) return { ok: false, reason: 'summary_stale', detail: reasons.join('；') };
  return {
    ok: true,
    text: stored.text,
    sha256: stored.sha256,
    path: typeof stored.path === 'string' ? stored.path : null,
    freshness: 'fresh',
  };
}
