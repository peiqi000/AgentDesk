import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { V2ValidationError } from './errors.mjs';
import { isPlainObject } from './util.mjs';

export const RECEIPT_SCHEMA = 'dsh-acceptance-receipt/v2';

function runExpectationText(run) {
  const parts = [`期望退出码=${run.exit}`];
  parts.push(`stdout/stderr 断言=${Array.isArray(run.assertions) ? run.assertions.length : 0} 条`);
  if (run.report) parts.push(`JSON 报告断言=${run.report.assertions.length} 条`);
  return parts.join('；');
}

function expectationText(check) {
  const exp = check.expectation;
  if (!exp) return '（结果未带期望字段）';
  if (exp.type === 'command' || exp.type === 'regression') {
    return `kind=${exp.type}；${runExpectationText(exp)}；重试上限=${exp.retries ?? 0}`;
  }
  if (exp.type === 'mutation') {
    const edits = exp.edits.map(edit => `#${edit.index} occurrences=${edit.occurrences} find=${JSON.stringify(edit.find)} → replace=${JSON.stringify(edit.replace)}`).join('；');
    return `kind=mutation；target=${exp.target}；edits=${edits}；先跑 green（${runExpectationText(exp.greenBefore)}）→ 再跑 red（${runExpectationText(exp.red)}）→ 重建干净副本再跑 green（${runExpectationText(exp.greenAfter)}）`;
  }
  if (exp.type === 'fail_to_pass') {
    const red = exp.red;
    const overlay = red.overlay.length > 0 ? red.overlay.join('、') : '无';
    const target = red.against === 'mutation'
      ? `；target=${red.target}；edits=${red.edits.map(edit => `#${edit.index} occurrences=${edit.occurrences}`).join('、')}`
      : '';
    return `kind=fail_to_pass；red.against=${red.against}；overlay=${overlay}${target}；red（${runExpectationText(red)}）→ green（${runExpectationText(exp.green)}）`;
  }
  return JSON.stringify(exp);
}

function shellishArg(value) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(value) ? value : JSON.stringify(value);
}

function commandText(attempt) {
  const ex = attempt.execution;
  if (ex.mode === 'exec') return `exec ${[ex.file, ...ex.args].map(shellishArg).join(' ')}`;
  return `shell ${JSON.stringify(ex.command)}`;
}

function collectArtifacts(result) {
  const artifacts = [];
  for (const check of result.checks) {
    for (const attempt of check.attempts || []) {
      for (const stream of ['stdout', 'stderr']) {
        const item = attempt[stream];
        if (item) artifacts.push({
          checkId: check.id, phase: attempt.phase, attempt: attempt.attempt,
          kind: stream, path: item.path, sha256: item.sha256, size: item.size,
          truncated: Boolean(item.truncated), observedBytes: item.observedBytes,
        });
      }
      if (attempt.report) artifacts.push({
        checkId: check.id, phase: attempt.phase, attempt: attempt.attempt,
        kind: 'report', path: attempt.report.path, sha256: attempt.report.sha256, size: attempt.report.size,
      });
    }
  }
  return artifacts;
}

function validateResultShape(result) {
  if (!isPlainObject(result)) throw new V2ValidationError('result：renderReceiptV2 需要结果对象');
  if (result.schema !== 'dsh-check-result/v2') throw new V2ValidationError(`result.schema：必须是 dsh-check-result/v2（收到 ${JSON.stringify(result.schema)}）`);
  if (!['pass', 'reject', 'needs_human'].includes(result.wouldVerdict)) {
    throw new V2ValidationError(`result.wouldVerdict：未知枚举 ${JSON.stringify(result.wouldVerdict)}`);
  }
  if (!Array.isArray(result.checks)) throw new V2ValidationError('result.checks：必须是数组');
  if (!Array.isArray(result.manualChecks)) throw new V2ValidationError('result.manualChecks：必须是数组');
  if (!Array.isArray(result.unresolved)) throw new V2ValidationError('result.unresolved：必须是数组');
  if (!isPlainObject(result.integrity)) throw new V2ValidationError('result.integrity：必须是对象');
}

function buildStructuredReceipt(result, options) {
  const artifacts = collectArtifacts(result);
  const checks = result.checks.map(check => ({
    id: check.id,
    name: check.name,
    kind: check.kind,
    verdict: check.verdict,
    machineStatus: check.verdict,
    expectation: check.expectation,
    actual: {
      exitCode: check.exitCode,
      signal: check.signal,
      timedOut: check.timedOut,
      durationMs: check.durationMs,
      error: check.error,
      assertions: check.assertions,
      hashes: check.hashes,
      attempts: check.attempts,
    },
    commands: (check.attempts || []).map(attempt => ({
      phase: attempt.phase,
      attempt: attempt.attempt,
      execution: attempt.execution,
      cwd: attempt.cwd,
      timeoutMs: attempt.timeoutMs,
      expectedExit: attempt.expectedExit,
      verdict: attempt.verdict,
      exitCode: attempt.exitCode,
      durationMs: attempt.durationMs,
    })),
    evidence: artifacts.filter(item => item.checkId === check.id),
  }));
  const verifyCommand = `node ${JSON.stringify(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'runner-v2.mjs'))} verify ${JSON.stringify(options.runDir || '<runDir>')} --manifest-sha256 ${options.manifestSha256 || '<manifestSha256>'}`;
  return {
    schema: RECEIPT_SCHEMA,
    runId: result.runId,
    attempt: result.attempt,
    stageId: result.stageId,
    windowId: result.windowId,
    turnSeq: result.turnSeq,
    mode: result.mode,
    machineSuggestion: result.wouldVerdict,
    finalVerdict: null,
    notice: '机器建议仅供总控验收参考，不是最终裁决；人工项、超时、取消、基础设施错误或不可信输入一律 needs_human。',
    hashes: {
      specSha256: result.specSha256,
      baselineManifestSha256: result.baselineManifestSha256,
      candidateManifestSha256: result.candidateManifestSha256,
      evidenceManifestSha256: options.manifestSha256 || null,
      resultSha256: options.resultSha256 || null,
    },
    conclusion: {
      machineSuggestion: result.wouldVerdict,
      total: result.checks.length,
      passed: result.checks.filter(check => check.verdict === 'pass').length,
      failed: result.checks.filter(check => check.verdict === 'fail').length,
      needsHumanChecks: result.checks.filter(check => ['error', 'timeout', 'cancelled'].includes(check.verdict)).length,
      manualChecks: result.manualChecks.length,
      unresolved: result.unresolved.length,
      integrityOk: result.integrity.ok === true,
    },
    checks,
    reproduction: {
      verifyEvidence: verifyCommand,
      checks: checks.flatMap(check => check.commands.map(command => ({ checkId: check.id, ...command }))),
    },
    evidence: {
      runDir: options.runDir || null,
      manifestPath: options.runDir ? `${options.runDir.replace(/[\\/]$/, '')}/manifest.json` : null,
      manifestSha256: options.manifestSha256 || null,
      resultPath: options.runDir ? `${options.runDir.replace(/[\\/]$/, '')}/result.json` : null,
      resultSha256: options.resultSha256 || null,
      specPath: options.runDir ? `${options.runDir.replace(/[\\/]$/, '')}/spec.json` : null,
      specSha256: result.specSha256,
      baselineManifestSha256: result.baselineManifestSha256,
      candidateManifestSha256: result.candidateManifestSha256,
      artifacts,
    },
    manualChecks: result.manualChecks,
    unresolved: result.unresolved,
    integrity: result.integrity,
    deliverables: result.integrity.deliverables,
  };
}

function renderAssertions(assertions) {
  if (!assertions || assertions.length === 0) return '无';
  return assertions.map((item, index) => {
    const prefix = item.phase ? `[${item.phase}#${item.attempt}] ` : '';
    const actual = item.actual !== undefined ? ` actual=${JSON.stringify(item.actual)}` : '';
    const captured = item.captured !== undefined ? ` captured=${JSON.stringify(item.captured)}` : '';
    return `  ${index + 1}. ${item.ok ? 'OK' : 'FAIL'} ${prefix}${item.kind || ''} ${item.stream || item.path || ''} ${item.op}${actual}${captured}：${item.reason}`;
  }).join('\n');
}

function renderMarkdown(receipt) {
  const lines = [];
  const push = (...items) => lines.push(...items);
  const r = receipt;
  push('# 自动验收回执（v2 内核）');
  push('');
  push(`> ${r.notice}`);
  push('');
  push('## 一、结论');
  push('');
  if (r.machineSuggestion === 'pass') {
    push('- 机器建议：`pass`（所有机器检查均 pass，manualChecks 为空，未发现完整性或不确定项；仍由总控作最终裁决）');
  } else if (r.machineSuggestion === 'reject') {
    push('- 机器建议：`reject`（存在确定性机器失败；最终裁决归总控）');
  } else {
    push('- 机器建议：`needs_human`（存在人工项、超时/取消/错误或不可信输入；本回执不自动放行或退回）');
  }
  push(`- runId：\`${r.runId}\`；attempt：${r.attempt}；mode：\`${r.mode}\`；stageId：\`${r.stageId}\`；windowId：\`${r.windowId}\`；turnSeq：${r.turnSeq}`);
  push(`- 检查统计：总 ${r.conclusion.total}，pass ${r.conclusion.passed}，fail ${r.conclusion.failed}，error/timeout/cancelled ${r.conclusion.needsHumanChecks}；人工项 ${r.conclusion.manualChecks}；未解项 ${r.conclusion.unresolved}`);
  push(`- 输入与完整性：spec SHA256 \`${r.hashes.specSha256}\`；基线清单 SHA256 \`${r.hashes.baselineManifestSha256}\`；候选清单 SHA256 \`${r.hashes.candidateManifestSha256}\`；完整性 ok=${r.conclusion.integrityOk}`);
  push('');
  push('## 二、判据逐条实测');
  push('');
  r.checks.forEach((check, index) => {
    push(`### 2.${index + 1} \`${check.id}\` — ${check.name}`);
    push('');
    push(`- **期望**：${expectationText(check)}`);
    const errorText = check.actual.error ? `${check.actual.error.code}: ${check.actual.error.message}` : '无';
    push(`- **实测**：verdict=\`${check.verdict}\`；exitCode=${check.actual.exitCode === null ? 'null' : check.actual.exitCode}；signal=${check.actual.signal === null ? 'null' : check.actual.signal}；timedOut=${check.actual.timedOut}；durationMs=${check.actual.durationMs}；error=${errorText}`);
    if (check.actual.assertions.length > 0) {
      push('- **断言实测**：');
      push(renderAssertions(check.actual.assertions));
    } else {
      push('- **断言实测**：未声明流/报告断言，按退出码与复合控制流判定');
    }
    if (check.commands.length === 0) {
      push('- **命令**：无（未进入子进程执行阶段）');
    } else {
      push('- **命令**：');
      for (const cmd of check.commands) {
        push(`  - [${cmd.phase} / 第 ${cmd.attempt} 次] \`${commandText({ execution: cmd.execution, phase: cmd.phase, attempt: cmd.attempt })}\`；cwd=\`${cmd.cwd}\`；timeoutMs=${cmd.timeoutMs}；期望退出码=${cmd.expectedExit}；实测 verdict=${cmd.verdict} / exit=${cmd.exitCode === null ? 'null' : cmd.exitCode} / ${cmd.durationMs}ms`);
      }
    }
    if (check.evidence.length === 0) {
      push('- **证据哈希**：无原始输出文件（结果对象记录 error/verdict）');
    } else {
      push('- **证据哈希**：');
      for (const artifact of check.evidence) {
        const extra = artifact.kind === 'report' ? '' : `；storedBytes=${artifact.size}${artifact.truncated ? `；truncated=true；observedBytes=${artifact.observedBytes}` : ''}`;
        push(`  - ${artifact.kind} \`${artifact.path}\`：SHA256 \`${artifact.sha256}\`；size=${artifact.size}${extra}`);
      }
    }
    push(`- **哈希/附加事实**：${JSON.stringify({ hashes: check.actual.hashes, error: check.actual.error })}`);
    push('');
  });
  push('## 三、复现命令');
  push('');
  push('以下命令从结果对象逐条导出；exec 为直接 argv 启动，shell 为受控兼容路径。重放时须使用相同封存上下文调用 `runV2`，不得在原工作区原地跑。');
  push('');
  push(`- 证据复验：\`${r.reproduction.verifyEvidence}\``);
  if (r.reproduction.checks.length === 0) {
    push('- 各检查执行命令：无（未产生 attempt）');
  } else {
    for (const cmd of r.reproduction.checks) {
      push(`- \`${cmd.checkId}\` / ${cmd.phase} / 第 ${cmd.attempt} 次：\`${commandText({ execution: cmd.execution })}\`；cwd=\`${cmd.cwd}\`；timeoutMs=${cmd.timeoutMs}；expectedExit=${cmd.expectedExit}`);
    }
  }
  push('');
  push('## 四、证据路径');
  push('');
  push(`- 运行目录：\`${r.evidence.runDir || '<runDir>'}\``);
  push(`- 清单：\`manifest.json\`；SHA256 \`${r.evidence.manifestSha256 || '<由调用方提供>'}\``);
  push(`- 结果：\`result.json\`；SHA256 \`${r.evidence.resultSha256 || '<见 manifest.json 收录值>'}\``);
  push(`- 输入：\`spec.json\`；SHA256 \`${r.evidence.specSha256}\``);
  push(`- 基线清单 SHA256：\`${r.evidence.baselineManifestSha256}\`；候选清单 SHA256：\`${r.evidence.candidateManifestSha256}\``);
  if (r.evidence.artifacts.length > 0) {
    for (const item of r.evidence.artifacts) {
      push(`- \`${item.path}\`（${item.checkId}/${item.phase}#${item.attempt}/${item.kind}）：SHA256 \`${item.sha256}\`；size=${item.size}`);
    }
  }
  push('');
  push('## 五、未解项');
  push('');
  push(`- 人工项（manualChecks）：${r.manualChecks.length === 0 ? '无' : ''}`);
  for (const item of r.manualChecks) push(`  - \`${item.id}\` ${item.name}：${item.criterion}`);
  push(`- 未解项（unresolved）：${r.unresolved.length === 0 ? '无' : ''}`);
  for (const item of r.unresolved) push(`  - [${item.code}]${item.checkId ? ` \`${item.checkId}\`：` : ' '}${item.message}`);
  push('');
  push('## 六、改动清单');
  push('');
  push(`- 完整性：ok=${r.integrity.ok}；基线可信=${r.integrity.baseline.ok}；受保护文件一致=${r.integrity.protectOk}；候选运行期稳定=${r.integrity.candidateStable}`);
  const overridden = r.integrity.trusted.filter(item => item.overridden);
  push(`- 可信测试覆盖：共 ${r.integrity.trusted.length} 个 trustedPaths，其中候选被覆盖 ${overridden.length} 个${overridden.length ? `（${overridden.map(item => item.path).join('、')}）` : ''}`);
  if (r.integrity.protect.length > 0) {
    push('- 受保护文件：');
    for (const item of r.integrity.protect) {
      push(`  - ${item.ok ? 'OK' : 'FAIL'} \`${item.path}\`：期望 \`${item.expectedSha256 ?? '(不存在)'}\`；实测 \`${item.actualSha256 ?? '(不存在)'}\``);
    }
  } else {
    push('- 受保护文件：清单模式未命中任何文件');
  }
  const diff = r.deliverables;
  const deliverableRows = [
    ...diff.added.map(item => ({ change: 'added', path: item.path, text: `新增 \`${item.path}\`：SHA256 \`${item.sha256}\`` })),
    ...diff.modified.map(item => ({ change: 'modified', path: item.path, text: `修改 \`${item.path}\`：基线 \`${item.baselineSha256}\` → 候选 \`${item.sha256}\`` })),
    ...diff.deleted.map(item => ({ change: 'deleted', path: item.path, text: `删除 \`${item.path}\`：基线 SHA256 \`${item.sha256}\`` })),
  ];
  if (deliverableRows.length === 0) {
    push('- 交付改动（仅 deliverables 范围）：无新增/修改/删除');
  } else {
    push(`- 交付改动（仅 deliverables 范围，共 ${deliverableRows.length} 项）：`);
    for (const row of deliverableRows) push(`  - ${row.text}`);
  }
  if (r.integrity.findings.length > 0) {
    push('- 完整性发现：');
    for (const item of r.integrity.findings) push(`  - [${item.severity}] ${item.code}：${item.message}`);
  }
  push('');
  return lines.join('\n');
}

/**
 * 六段自动回执：结构化 JSON 和中文 Markdown 均完全由 result 与调用方给的证据路径/哈希渲染。
 * wouldVerdict 只作为机器建议，不生成最终裁决；非全绿/有人工项/不确定时不会建议 pass。
 */
export function renderReceiptV2(result, options = {}) {
  validateResultShape(result);
  if (!isPlainObject(options)) throw new V2ValidationError('options：必须是对象');
  for (const key of ['manifestSha256', 'resultSha256']) {
    if (options[key] !== undefined && options[key] !== null && (typeof options[key] !== 'string' || !/^[a-f0-9]{64}$/.test(options[key]))) {
      throw new V2ValidationError(`options.${key}：必须是 64 位小写 SHA256 或省略`);
    }
  }
  const receipt = buildStructuredReceipt(result, options);
  return { receipt, markdown: renderMarkdown(receipt) };
}
