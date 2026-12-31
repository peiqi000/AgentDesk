/**
 * P7（F9）工具上限与枚举单源契约。
 *
 * dispatch、report_result 的模型可见 description、参数 schema 与执行校验都从这里取值；
 * 调整上限或枚举只改本文件，避免说明按旧值诱导模型而被隐藏校验拒绝。
 */

/** dispatch 单批 targets 最多项数。 */
export const DISPATCH_MAX_BATCH_TARGETS = 50;

/** dispatch 新窗模型路由：provider 与 model 必须成对，reasoningEffort 需要二者之一组合。 */
export const DISPATCH_ROUTE_PAIR_FIELDS = Object.freeze(['provider', 'model']);
export const DISPATCH_REASONING_FIELD = 'reasoningEffort';

/** report_result 接受的全部入参字段。 */
export const REPORT_FIELDS = Object.freeze(['status', 'text', 'reason', 'evidence']);

/** report_result 的 status 枚举与需带非空 reason 的状态。 */
export const REPORT_STATUSES = Object.freeze(['completed', 'blocked', 'question', 'finding']);
export const REPORT_STATUSES_REQUIRING_REASON = Object.freeze(['blocked', 'question']);
export const COMPLETION_REPORT_STATUSES = Object.freeze(['completed', 'finding']);

/** report_result 的 text / evidence 上限（去首尾空白后按码点计）。 */
export const REPORT_TEXT_MIN_CHARS = 1;
export const REPORT_TEXT_MAX_CHARS = 2000;
export const REPORT_EVIDENCE_MAX_ITEMS = 3;
