/**
 * P295 员工专用回报工具 report_result（只挂在 worker 预设作用域）。
 *
 * worker 预设的 plugins 子行加载本文件；总控（standard）、普通窗、商讨窗的工具表不加载它，
 * 因此看不到 report_result。执行时仍由 dispatch 的共享回执服务逐次校验身份/账本/环节/任务模式，
 * 伪造调用、越权调用一律结构化拒绝且零写入。
 */
import { getReceiptService } from '../../dispatch/receipt.js';
import {
  REPORT_EVIDENCE_MAX_ITEMS,
  REPORT_STATUSES,
  REPORT_TEXT_MAX_CHARS,
  REPORT_TEXT_MIN_CHARS,
} from '../../common/工具契约.js';
// 说明与参数 schema 的上限/枚举来自 common/工具契约.js（F9 单源），与 receipt.js 校验共用。

export const name = 'dsh-report-tools';

export const inject = ['tools'];

export const REPORT_RESULT_DESCRIPTION = [
  '向本项目总控回报员工结果（worker 预设专用，员工/只读探查统一入口）。',
  'status 必填：completed=实施单完成；finding=只读探查结论（仅任务模式=只读探查的环节）；',
  `blocked=卡住/缺前置条件；question=质疑。text 必填（去首尾空白后 ${REPORT_TEXT_MIN_CHARS}–${REPORT_TEXT_MAX_CHARS} 字）；`,
  `blocked/question 必填非空 reason；evidence 可选，最多 ${REPORT_EVIDENCE_MAX_ITEMS} 条非空路径。`,
  '不用填总控 sessionId 或收件对象：收件人由插件每次现读账本解析为当前项目总控。',
  'completed/finding 为完成类：登记完成信号，正常结束确认后幂等转待验收一次并投总控；',
  'blocked/question 不推进待验收，立即优先转达总控。同一环节本轮重复回报返回 duplicate:true。',
  '只接受 status/text/reason/evidence，未知参数直接拒绝且零副作用。',
  '返回 {ok,status,stageId,round,receiptId?,queued?,duplicate?,held?,next?} 或 {ok:false,error:{name,code,message}}。',
].join('');

function define(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: options.execute,
  };
}

export function reportResultDefinition(getService) {
  return define({
    name: 'report_result',
    description: REPORT_RESULT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: [...REPORT_STATUSES],
          description: '必填：completed=实施完成；finding=只读探查结论（仅只读探查环节）；blocked=卡住；question=质疑。',
        },
        text: {
          type: 'string',
          description: `必填：结论/说明摘要，去首尾空白后 ${REPORT_TEXT_MIN_CHARS}–${REPORT_TEXT_MAX_CHARS} 字，可含证据路径。`,
        },
        reason: {
          type: 'string',
          description: 'blocked/question 必填且非空：卡点或缺什么决定；其余状态可省略。',
        },
        evidence: {
          type: 'array',
          items: { type: 'string' },
          maxItems: REPORT_EVIDENCE_MAX_ITEMS,
          description: `可选：证据路径列表，最多 ${REPORT_EVIDENCE_MAX_ITEMS} 条，每条非空。`,
        },
      },
      required: ['status', 'text'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const service = getService();
      if (service === null || service === undefined || typeof service.deliverReport !== 'function') {
        return {
          ok: false,
          error: {
            name: 'ReportResultUnavailable',
            code: 'receipt_service_unavailable',
            message: '员工回报服务尚未装载（dispatch 插件未运行），本次没有投递。',
          },
        };
      }
      return service.deliverReport(args, exec);
    },
  });
}

/**
 * @param ctx 预设作用域上下文（只需 tools.register）
 * @param config patch 行 config（本工具不取配置）
 * @param deps 自测可注入 { receiptService }
 */
export function apply(ctx, config, deps) {
  const injected = deps !== null && typeof deps === 'object' && deps.receiptService !== undefined
    ? deps.receiptService
    : null;
  const getService = () => injected ?? getReceiptService();
  const definition = reportResultDefinition(getService);
  if (ctx !== null && typeof ctx === 'object' && ctx.tools !== undefined && ctx.tools !== null
    && typeof ctx.tools.register === 'function') {
    return ctx.tools.register(definition);
  }
  return definition;
}
