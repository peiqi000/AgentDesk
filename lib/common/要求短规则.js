/**
 * P13 F4 要求短规则上限（JS 侧单一入口）。
 *
 * 唯一权威是 账本\记账.py 的 REQ_SHORT_RULE_MAX；lib/common/生成要求短规则契约.mjs
 * 从该常量生成 要求短规则契约.json 与全景前端生成块。Node 侧模块只读契约，
 * 不再各自写 40 字面量；浏览器侧由生成块与页面占位符替换取同一份值。
 */
import fs from 'node:fs';

const CONTRACT_URL = new URL('./要求短规则契约.json', import.meta.url);

function readContract() {
  const value = JSON.parse(fs.readFileSync(CONTRACT_URL, 'utf8'));
  const limit = value?.['上限'];
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error('要求短规则契约.json 的上限必须是正整数');
  }
  return Object.freeze({ 来源: String(value?.['来源'] ?? ''), 上限: limit });
}

export const REQUIREMENT_SHORT_RULE_CONTRACT = readContract();
export const REQUIREMENT_SHORT_RULE_LIMIT = REQUIREMENT_SHORT_RULE_CONTRACT['上限'];
