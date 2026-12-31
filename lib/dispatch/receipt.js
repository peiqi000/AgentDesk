/**
 * P295 共享回执投递（方案 #05）：员工完成/探查结论/阻塞/质疑统一走这里。
 *
 * 一份实现供三个入口共用：
 *   - worker 预设作用域的 `report_result`（lib/presets/lib/report-tools.js 通过进程内服务句柄调用）；
 *   - 旧 `dispatch` 员工 kind:'session' 兼容分支（dispatch/index.js 的 dispatchOne 调用）；
 *   - 自动回执/收件箱链路继续共用 guard.js 的 resolveReceiptRoute() 与同一个 receiptInbox。
 *
 * 每次调用现读登记表/账本：身份与收件人只用 resolveReceiptRoute()；环节按 员工窗口=sessionId
 * 在派活项目账本找唯一在办环节（已发/进行中/待验收），多环节或无环节返回结构化错误、不猜。
 * 完成类（completed/finding）登记 completion-gate 完成信号（status:'completed'）并按既有收件箱
 * 规则 held/释放；blocked/question 不登记完成信号、不推进待验收，标 priority 立即转达。
 * 去重键持久化在收件箱文件同一份 JSON 的 dedupe 字段里，不新增工程内磁盘文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  DEFAULT_REGISTRY_FILE,
  controlFiles,
  masterSwitchOff,
  nonEmpty,
  readRegistry,
  resolveReceiptRoute,
  takeCwd,
  takeSessionId,
} from './guard.js';
import {
  COMPLETION_REPORT_STATUSES,
  REPORT_EVIDENCE_MAX_ITEMS,
  REPORT_FIELDS,
  REPORT_STATUSES,
  REPORT_STATUSES_REQUIRING_REASON,
  REPORT_TEXT_MAX_CHARS,
} from '../common/工具契约.js';
// 上限、枚举与必填关系统一来自 common/工具契约.js（F9 单源），report_result 说明/schema 同源引用。

/** 进程内服务句柄：dispatch.apply 写入，report_result 执行时读取（同一 Node 进程）。 */
export const RECEIPT_SERVICE_KEY = Symbol.for('dsh.superagent.receipt-service');

export { COMPLETION_REPORT_STATUSES, REPORT_STATUSES };
export const REPORT_STATUS_LABELS = Object.freeze({
  completed: '员工完成回报',
  finding: '探查结论',
  blocked: '员工阻塞回报',
  question: '员工质疑回报',
  message: '员工回执',
});

const ACTIVE_STAGE_STATUSES = new Set(['已发', '进行中', '待验收']);
const TERMINAL_STAGE_STATUSES = new Set(['pass', 'conditional', 'reject', '作废']);
const INSPECT_MODE = '只读探查';

export function setReceiptService(service) {
  try {
    globalThis[RECEIPT_SERVICE_KEY] = service;
  } catch {
    // 全局句柄写不进去不影响本进程内的直接调用
  }
  return service;
}

export function getReceiptService() {
  try {
    const service = globalThis[RECEIPT_SERVICE_KEY];
    return service !== null && typeof service === 'object' ? service : null;
  } catch {
    return null;
  }
}

function codePointLength(text) {
  return Array.from(text).length;
}

export function hashText(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function receiptLabelOf(status) {
  return REPORT_STATUS_LABELS[nonEmpty(status)] ?? REPORT_STATUS_LABELS.message;
}

/** 带类型的前缀：〔员工完成回报｜来自 session-x〕/〔探查结论｜来自 …〕… */
export function receiptPrefixOf(status, sessionId) {
  const who = nonEmpty(sessionId) || '未知会话';
  return `〔${receiptLabelOf(status)}｜来自 ${who}〕`;
}

function inputFail(code, message) {
  return { ok: false, error: { name: 'ReportResultInputError', code, message } };
}

function guardFail(code, message, name = 'ReportResultGuard') {
  return { ok: false, error: { name, code, message } };
}

/**
 * report_result 入参校验：只认 status/text/reason/evidence；未知字段直接拒绝且零副作用。
 * @returns {ok:true, value:{status,text,reason,evidence}} 或 {ok:false,error:{name,code,message}}
 */
export function normalizeReportInput(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return inputFail('invalid_input', '参数必须是对象，只接受 status、text、reason、evidence。');
  }
  const unknown = Object.keys(args).filter(key => !REPORT_FIELDS.includes(key));
  if (unknown.length > 0) {
    return inputFail(
      'unknown_field',
      `不接受未知参数 ${unknown.join('、')}；只传 status、text、reason、evidence，收件人与收件对象由插件按账本实时解析。`,
    );
  }
  const status = nonEmpty(args.status);
  if (!REPORT_STATUSES.includes(status)) {
    return inputFail(
      'invalid_status',
      `status 必填，且只能是 ${REPORT_STATUSES.join(' / ')}；收到 ${JSON.stringify(args.status)}。`,
    );
  }
  if (typeof args.text !== 'string') {
    return inputFail('invalid_text', 'text 必填，且必须是字符串。');
  }
  const text = args.text.trim();
  if (text === '') return inputFail('invalid_text', 'text 去掉首尾空白后不能为空。');
  const textLength = codePointLength(text);
  if (textLength > REPORT_TEXT_MAX_CHARS) {
    return inputFail('invalid_text', `text 去掉首尾空白后 ${textLength} 字，超过上限 ${REPORT_TEXT_MAX_CHARS} 字。`);
  }
  let reason = '';
  if (args.reason !== undefined && args.reason !== null) {
    if (typeof args.reason !== 'string') return inputFail('invalid_reason', 'reason 必须是字符串。');
    reason = args.reason.trim();
  }
  if (REPORT_STATUSES_REQUIRING_REASON.includes(status) && reason === '') {
    return inputFail('reason_required', `${status} 必须写非空的 reason（卡点或疑问）。`);
  }
  let evidence = [];
  if (args.evidence !== undefined && args.evidence !== null) {
    if (!Array.isArray(args.evidence)) return inputFail('invalid_evidence', 'evidence 必须是字符串数组。');
    if (args.evidence.length > REPORT_EVIDENCE_MAX_ITEMS) {
      return inputFail('invalid_evidence', `evidence 最多 ${REPORT_EVIDENCE_MAX_ITEMS} 条，收到 ${args.evidence.length} 条。`);
    }
    for (let index = 0; index < args.evidence.length; index += 1) {
      const item = args.evidence[index];
      if (typeof item !== 'string') return inputFail('invalid_evidence', `evidence 第 ${index + 1} 条必须是字符串。`);
      const trimmed = item.trim();
      if (trimmed === '') return inputFail('invalid_evidence', `evidence 第 ${index + 1} 条去掉首尾空白后不能为空。`);
      evidence.push(trimmed);
    }
  }
  return { ok: true, value: { status, text, reason, evidence } };
}

/**
 * 旧员工短回执文本兼容为完成类（「Pxx 完成」）或普通消息；只有明确「完成」且不是否定表述才算 completed。
 */
export function employeeCompletionOf(text) {
  const compact = String(text ?? '').replace(/\s+/gu, '');
  const completed = /完成/u.test(compact) && !/(未完成|没完成|不完成|无法完成)/u.test(compact);
  return completed ? 'completed' : 'message';
}

function roundOf(stage) {
  const value = Number(stage?.['退回次数'] ?? 0);
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function stageInfoOf(stage, ledgerFile) {
  return {
    id: nonEmpty(stage?.['id']),
    name: nonEmpty(stage?.['名称']),
    status: nonEmpty(stage?.['状态']),
    round: roundOf(stage),
    mode: nonEmpty(stage?.['任务模式']),
    ledgerFile,
  };
}

/** 在派活项目账本里按 员工窗口 找唯一在办环节（已发/进行中/待验收）；不猜。 */
function findUniqueStage(ledgerFile, windowId) {
  const read = ledgerFile === '' ? { exists: false } : readJson(ledgerFile);
  if (!read.ok) return { ok: false, code: 'ledger_unreadable', message: `当前项目的归属账本读不出（${ledgerFile || '空路径'}），不能回报。` };
  const list = Array.isArray(read.value?.['环节']) ? read.value['环节'] : [];
  const own = list.filter(stage => stage !== null && typeof stage === 'object' && !Array.isArray(stage)
    && stage['员工窗口'] === windowId);
  const live = own.filter(stage => ACTIVE_STAGE_STATUSES.has(nonEmpty(stage['状态'])));
  if (live.length === 1) return { ok: true, stage: stageInfoOf(live[0], ledgerFile) };
  if (live.length > 1) {
    return {
      ok: false,
      code: 'ambiguous_employee_window',
      message: `本窗在账本里有 ${live.length} 个在办环节（${live.map(item => nonEmpty(item['id'])).filter(Boolean).join('、')}），不能猜该回报哪一个。`,
    };
  }
  if (own.some(stage => TERMINAL_STAGE_STATUSES.has(nonEmpty(stage['状态'])))) {
    return { ok: false, code: 'stage_terminal', message: '本窗登记的环节已终态，不再接收回报。' };
  }
  return { ok: false, code: 'stage_missing', message: '账本里找不到登记给本窗的在办环节，不能回报。' };
}

function readJson(file) {
  try {
    if (!fs.existsSync(file)) return { ok: false };
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')) };
  } catch {
    return { ok: false };
  }
}

function transitionReason(route) {
  const reason = nonEmpty(route?.reason);
  if (reason === 'ledger_missing' || reason === 'ledger_unreadable' || reason === 'registry_unavailable'
    || reason === 'no_cwd' || reason === 'project_not_registered') {
    return `当前项目的归属账本读不出（${reason}），不能投递回执。`;
  }
  return '当前项目的账本里还没有总控（总控为空），不能投递回执；等总控接管后再报。';
}

function routeReject(route, sessionId) {
  if (!route || route.employee !== true) {
    return guardFail('not_employee_window', 'report_result 只给在册员工/只读探查窗用；总控、普通窗、商讨窗和未登记会话不能调用。');
  }
  if (route.registered !== true) {
    return guardFail('not_registered', '本窗没有在账本里登记为任何项目的员工窗口，不能回报。');
  }
  if (nonEmpty(route.reason) !== '' || route.ok !== true) {
    return guardFail(nonEmpty(route.reason) || 'route_unavailable', transitionReason(route));
  }
  const recipient = nonEmpty(route.orchestrator);
  if (recipient === '') return guardFail('orchestrator_empty', transitionReason(route));
  if (recipient === sessionId) {
    return guardFail('self_delivery_forbidden', '当前项目的总控就是本窗，员工回报不投给自己。');
  }
  return null;
}

function dedupeKeyOfReport({ windowId, stageId, round, status, textHash }) {
  if (COMPLETION_REPORT_STATUSES.includes(status)) return `report|${windowId}|${stageId}|${round}|${status}`;
  return `report|${windowId}|${stageId}|${round}|${status}|${textHash}`;
}

function dedupeKeyOfLegacy({ windowId, stageId, round, status, textHash }) {
  return `legacy|${windowId}|${stageId}|${round}|${status}|${textHash}`;
}

/**
 * 构建共享回执服务。dispatch.apply 在收件箱与 completionGate 就绪后创建并 setReceiptService。
 * @param deps.registryFile 项目登记表
 * @param deps.inbox 收件箱实例（含 enqueue / dedupePeek / dedupeClaim / dedupeUpdate / dedupeRelease）
 * @param deps.completionGate completion-gate 实例
 * @param deps.writeLog 投递日志写入
 * @param deps.resolveReceipt 收件人解析（缺省 resolveReceiptRoute；每次调用现读）
 * @param deps.makeRequest ({title, prefix, body, recipient}) => schedule 投递请求
 */
export function createReceiptService(deps = {}) {
  const registryFile = nonEmpty(deps.registryFile) || DEFAULT_REGISTRY_FILE;
  const inbox = deps.inbox;
  const completionGate = deps.completionGate;
  const writeLog = typeof deps.writeLog === 'function' ? deps.writeLog : () => {};
  const resolveReceipt = typeof deps.resolveReceipt === 'function' ? deps.resolveReceipt : resolveReceiptRoute;
  const makeRequest = typeof deps.makeRequest === 'function' ? deps.makeRequest : null;

  const log = (entry) => {
    try {
      writeLog({ tool: 'receipt', ...entry });
    } catch {
      // 日志写失败不影响回报
    }
  };

  function masterSwitchBlock(registry) {
    const control = controlFiles(registry);
    const off = masterSwitchOff([control.masterSwitchFile, control.legacyMasterSwitchFile]);
    return off === null ? null : guardFail('dispatch_disabled', `指挥总开关关着（${off} 里 enabled:false），不能回报。`);
  }

  async function deliverReport(args, exec) {
    try {
      const normalized = normalizeReportInput(args);
      if (!normalized.ok) return normalized;
      const { status, text, reason, evidence } = normalized.value;
      const sessionId = takeSessionId(exec) ?? '';
      const cwd = takeCwd(exec);
      const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
      const registry = readRegistry(registryFile);
      if (inbox === null || typeof inbox !== 'object') {
        return guardFail('receipt_service_unavailable', '员工回报服务未装载，不能回报。');
      }
      const route = resolveReceipt({ registry, sessionId, cwd, headerPreset });
      const rejected = routeReject(route, sessionId);
      if (rejected !== null) return rejected;
      const switchBlocked = masterSwitchBlock(registry);
      if (switchBlocked !== null) return switchBlocked;
      const ledgerFile = nonEmpty(route.ledgerFile);
      const found = findUniqueStage(ledgerFile, sessionId);
      if (found.ok !== true) return guardFail(found.code, found.message);
      const stage = found.stage;
      if (stage.id === '') return guardFail('stage_incomplete', '在办环节缺少 id，不能回报。');
      if (status === 'finding' && stage.mode !== INSPECT_MODE) {
        return guardFail(
          'status_not_allowed_for_mode',
          `finding 只给只读探查环节用；本环节任务模式=${stage.mode || '未登记（未知）'}，实施单完成请用 completed，卡住/质疑用 blocked/question。`,
        );
      }
      const recipient = nonEmpty(route.orchestrator);
      const completionClass = COMPLETION_REPORT_STATUSES.includes(status);
      const textHash = hashText(text);
      const key = dedupeKeyOfReport({ windowId: sessionId, stageId: stage.id, round: stage.round, status, textHash });
      const existing = inbox.dedupePeek(key);
      if (existing !== null) {
        log({
          step: 'receipt-duplicate', ok: true, source: 'report_result', sessionId, stageId: stage.id,
          round: stage.round, status, receiptId: existing.receiptId ?? null,
        });
        return {
          ok: true,
          status,
          stageId: stage.id,
          round: stage.round,
          ...(nonEmpty(existing.receiptId) === '' ? {} : { receiptId: existing.receiptId }),
          duplicate: true,
          next: '同一环节同一轮这类型已回报过，没有重复投递或推进。',
        };
      }
      const claim = inbox.dedupeClaim(key, {
        source: 'report_result', windowId: sessionId, stageId: stage.id, round: stage.round, status,
        textHash: COMPLETION_REPORT_STATUSES.includes(status) ? '' : textHash,
      });
      if (claim.ok !== true) {
        return {
          ok: true, status, stageId: stage.id, round: stage.round,
          ...(nonEmpty(claim.existing?.receiptId) === '' ? {} : { receiptId: claim.existing.receiptId }),
          duplicate: true, next: '同一环节同一轮这类型已回报过，没有重复投递或推进。',
        };
      }
      let held = false;
      let turnBoundary;
      let signal = null;
      if (completionClass) {
        const boundary = typeof completionGate?.turnBoundaryOf === 'function'
          ? completionGate.turnBoundaryOf(sessionId)
          : 0;
        turnBoundary = typeof boundary === 'number' ? boundary : 0;
        signal = await completionGate.recordCompletionSignal({
          stageId: stage.id,
          round: stage.round,
          windowId: sessionId,
          status: 'completed',
          source: 'report_result',
          turnBoundary,
        });
        const confirmed = signal?.advanced === true || signal?.already === true || signal?.yielded === true;
        held = !confirmed;
      }
      if (typeof makeRequest !== 'function') {
        inbox.dedupeRelease(key);
        return guardFail('receipt_service_unavailable', '回执请求构造器未装载，不能回报。');
      }
      const label = receiptLabelOf(status);
      const prefix = receiptPrefixOf(status, sessionId);
      const bodyLines = [
        `环节：${stage.id}${stage.name === '' ? '' : ` ${stage.name}`}（第 ${stage.round} 轮）`,
        `类型：${status}（${label}）`,
        `摘要：${text}`,
      ];
      if (reason !== '') bodyLines.push(`原因：${reason}`);
      if (evidence.length > 0) {
        bodyLines.push('证据：');
        for (const item of evidence) bodyLines.push(`- ${item}`);
      }
      const request = makeRequest({
        title: `员工回报·${stage.id}·${label}`,
        prefix,
        body: bodyLines.join('\n'),
        recipient,
      });
      const delivered = inbox.enqueue('report_result', request, {
        fromSessionId: sessionId,
        stageId: stage.id,
        round: stage.round,
        status,
        complete: completionClass,
        ...(held ? { held: true } : {}),
        ...(Number.isInteger(turnBoundary) ? { turnBoundary } : {}),
        ...(completionClass ? {} : { priority: true }),
        cwd: cwd === null ? '' : cwd,
      });
      if (delivered?.ok !== true) {
        inbox.dedupeRelease(key);
        return guardFail(
          nonEmpty(delivered?.error?.code) || 'receipt_enqueue_failed',
          nonEmpty(delivered?.error?.message) || '回执入队失败，未投递。',
        );
      }
      if (delivered.dropped === true) {
        inbox.dedupeRelease(key);
        return guardFail('stage_terminal', '环节已不在可回报状态或已换轮，本次回报被丢弃、未投递。');
      }
      inbox.dedupeUpdate(key, { receiptId: delivered.id ?? '' });
      log({
        step: 'receipt-delivered', ok: true, source: 'report_result', sessionId, stageId: stage.id,
        round: stage.round, status, complete: completionClass, held, receiptId: delivered.id ?? null,
        signal: signal === null ? null : { ok: signal.ok === true, advanced: signal.advanced === true, already: signal.already === true },
      });
      return {
        ok: true,
        status,
        stageId: stage.id,
        round: stage.round,
        ...(nonEmpty(delivered.id) === '' ? {} : { receiptId: delivered.id }),
        ...(delivered.queued === true ? { queued: true } : {}),
        ...(held ? { held: true } : {}),
        next: completionClass
          ? (held ? '已记录完成回报；等本轮正常结束确认后转待验收并投给总控。' : '已回报总控，等待验收；不要重复调用。')
          : '已即时转达总控，等待指示；环节状态未变。',
      };
    } catch (error) {
      return guardFail('unexpected', `员工回报处理异常：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * 旧 dispatch 员工 kind:'session' 兼容分支：共用同一守卫/路由结果/收件箱/完成信号，
   * 文本完成类按 (stageId, round, 'completed', hash(text)) 去重；普通消息不在此去重。
   */
  async function deliverLegacyEmployeeReceipt(options = {}) {
    try {
      const exec = options.exec;
      const sessionId = takeSessionId(exec) ?? '';
      const cwd = takeCwd(exec);
      const headerPreset = nonEmpty(exec?.agent?.session?.header?.agentPreset);
      const text = typeof options.text === 'string' ? options.text : '';
      const request = options.request;
      const recipient = nonEmpty(options.recipient);
      if (recipient === '') {
        return { ok: false, error: { name: 'DispatchGuard', code: 'target_not_orchestrator', message: '当前项目的账本里还没有总控（总控为空），不能投递回执。' } };
      }
      if (recipient === sessionId) {
        return { ok: false, error: { name: 'DispatchGuard', code: 'target_not_orchestrator', message: '当前项目的总控就是本窗，员工回执不投给自己。' } };
      }
      const route = options.route && typeof options.route === 'object'
        ? options.route
        : resolveReceipt({ registry: readRegistry(registryFile), sessionId, cwd, headerPreset });
      if (route?.employee !== true) {
        return { ok: false, error: { name: 'DispatchGuard', code: 'not_orchestrator', message: 'dispatch 只给总控和在册员工/只读探查用；普通窗、商讨窗和未登记会话不能调用。' } };
      }
      const completion = employeeCompletionOf(text);
      const complete = completion === 'completed';
      let receiptFields = { status: completion, complete };
      let stageId = '';
      let round = 0;
      let dedupeKey = '';
      let turnBoundary;
      if (completionGate !== null && typeof completionGate.lookupWindow === 'function') {
        const lookup = await completionGate.lookupWindow(sessionId);
        if (lookup.ok === true && lookup.stage) {
          const stage = lookup.stage;
          stageId = nonEmpty(stage.stageId);
          round = Number.isFinite(Number(stage.round)) ? Math.trunc(Number(stage.round)) : 0;
          receiptFields = { stageId, round, status: completion, complete };
        }
      }
      if (complete) {
        const textHash = hashText(text);
        dedupeKey = dedupeKeyOfLegacy({ windowId: sessionId, stageId, round, status: 'completed', textHash });
        const existing = inbox.dedupePeek(dedupeKey);
        if (existing !== null) {
          log({
            step: 'receipt-duplicate', ok: true, source: 'dispatch_legacy', sessionId, stageId, round,
            status: completion, textHash, receiptId: existing.receiptId ?? null,
          });
          return {
            ok: true, queued: true, inbox: true, duplicate: true,
            targetSessionId: recipient, messageId: null, taskId: null,
            ...(nonEmpty(existing.receiptId) === '' ? {} : { id: existing.receiptId }),
          };
        }
        inbox.dedupeClaim(dedupeKey, {
          source: 'dispatch_legacy', windowId: sessionId, stageId, round, status: 'completed', textHash,
        });
        if (stageId !== '' && completionGate !== null && typeof completionGate.recordCompletionSignal === 'function') {
          const boundary = typeof completionGate.turnBoundaryOf === 'function'
            ? completionGate.turnBoundaryOf(sessionId)
            : 0;
          turnBoundary = typeof boundary === 'number' ? boundary : 0;
          const signal = await completionGate.recordCompletionSignal({
            stageId,
            round,
            windowId: sessionId,
            status: 'completed',
            source: 'dispatch_legacy',
            turnBoundary,
          });
          receiptFields.turnBoundary = turnBoundary;
          const confirmed = signal?.advanced === true || signal?.already === true || signal?.yielded === true;
          receiptFields.held = !confirmed;
        }
      }
      const delivered = inbox.enqueue('dispatch', request, {
        ...(options.context ?? {}),
        ...receiptFields,
        cwd: cwd === null ? '' : cwd,
      });
      if (dedupeKey !== '' && delivered?.ok === true && delivered.dropped !== true) {
        inbox.dedupeUpdate(dedupeKey, { receiptId: delivered.id ?? '' });
      } else if (dedupeKey !== '' && (delivered?.ok !== true || delivered.dropped === true)) {
        inbox.dedupeRelease(dedupeKey);
      }
      log({
        step: 'receipt-delivered',
        ok: delivered?.ok === true,
        source: 'dispatch_legacy',
        sessionId,
        stageId,
        round,
        status: completion,
        complete,
        held: receiptFields.held === true,
        receiptId: delivered?.id ?? delivered?.receiptId ?? null,
      });
      return delivered;
    } catch (error) {
      return { ok: false, error: { name: 'ReceiptError', code: 'unexpected', message: `员工回执处理异常：${error instanceof Error ? error.message : String(error)}` } };
    }
  }

  return {
    deliverReport,
    deliverLegacyEmployeeReceipt,
    dedupeKeyOfReport,
    dedupeKeyOfLegacy,
  };
}
