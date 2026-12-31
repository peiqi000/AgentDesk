/**
 * P13 F1 只读探查发单摘要（共享单一来源）。
 *
 * 定义探3八项字段名与一行权限/回执摘要；总控提示工2只消费这里的文本，
 * 不复制员工资料\AGENTS.md 探1–探8 的完整正文（完整规则仍以该文件为准）。
 */

export const EXPLORE_BRIEF_FIELDS = Object.freeze([
  '单一边界清楚的问题',
  '已知症状与证据',
  '要判定的根因或方案候选',
  '允许读的范围',
  '可运行的复现命令',
  '什么结果算回答',
  '证据落点',
  '回执长度要求',
]);

const FIELD_NUMBERS = Object.freeze(['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧']);

/** 探3八项的一行编号列表（按固定顺序，始终从共享字段表生成）。 */
export function exploreBriefFieldsText() {
  return EXPLORE_BRIEF_FIELDS.map((name, index) => `${FIELD_NUMBERS[index]}${name}`).join('；');
}

/**
 * 工2 消费的探查发单摘要：探3八项字段名 + 一行权限/回执摘要。
 * 权限按探4、回执按探5，只保留要点；完整正文见 员工资料\AGENTS.md 探1–探8。
 */
export function exploreBriefSummaryText() {
  return `探查发单摘要：探3八项=${exploreBriefFieldsText()}；权限按探4（只读查证、最小诊断，只写本环节目录；不改产品/规则/正式配置/账本/用户文件；不调用发单/记账/交接工具与report_progress，不派生任务）；回执按探5（短结论：已验证事实与证据路径、可复跑命令与关键读数、根因或剩余候选、建议下一单、未解项）。`;
}
