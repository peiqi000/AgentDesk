/**
 * P13 F4 要求短规则上限契约生成器。
 *
 * 唯一权威：<工程根>\账本\记账.py 的 REQ_SHORT_RULE_MAX（此处以本文件位置推导工程根）。
 * 生成/更新：
 * - lib/common/要求短规则契约.json（Node 侧 requirements-section.js / board/index.js 读取）；
 * - lib/board/panorama/assets/script.js 的 `/* @generated 要求短规则 begin/end *\/` 常量块（浏览器侧读取）。
 * 全景模板 template.html 只写占位符 __REQ_SHORT_RULE_LIMIT__，由 panorama/page.js 用同一契约替换。
 *
 * 用法（工程根）：
 *   node 成品/dsh-command-deck/lib/common/生成要求短规则契约.mjs
 *   node 成品/dsh-command-deck/lib/common/生成要求短规则契约.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(HERE, '..', '..');
const PROJECT_ROOT = path.resolve(PLUGIN_DIR, '..', '..');
export const AUTHORITY_ACCOUNTING_PY = path.join(PROJECT_ROOT, '账本', '记账.py');
export const CONTRACT_FILE = path.join(HERE, '要求短规则契约.json');
export const SCRIPT_FILE = path.join(PLUGIN_DIR, 'lib', 'board', 'panorama', 'assets', 'script.js');
export const TEMPLATE_FILE = path.join(PLUGIN_DIR, 'lib', 'board', 'panorama', 'assets', 'template.html');

export const REQUIREMENT_SHORT_RULE_BLOCK_BEGIN = '/* @generated 要求短规则 begin';
export const REQUIREMENT_SHORT_RULE_BLOCK_END = '/* @generated 要求短规则 end */';
export const REQUIREMENT_SHORT_RULE_BLOCK_MARKER = /\/\* @generated 要求短规则 begin[^\n]*\n[\s\S]*?\/\* @generated 要求短规则 end \*\//u;
export const TEMPLATE_PLACEHOLDER = '__REQ_SHORT_RULE_LIMIT__';

/** 从 记账.py 源文本读出 REQ_SHORT_RULE_MAX（有且只有一处赋值）。 */
export function parseShortRuleLimit(source) {
  const matches = [...String(source ?? '').matchAll(/^REQ_SHORT_RULE_MAX\s*=\s*(\d+)\s*$/gmu)];
  if (matches.length !== 1) {
    throw new Error(`账本/记账.py 的 REQ_SHORT_RULE_MAX 应有且只有一处赋值，实际 ${matches.length} 处`);
  }
  const value = Number(matches[0][1]);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`REQ_SHORT_RULE_MAX 非法：${matches[0][1]}`);
  return value;
}

/** 读唯一权威（可注入源文本，测试用于临时变异）。 */
export function readAuthorityLimit(source = null) {
  const text = typeof source === 'string' ? source : fs.readFileSync(AUTHORITY_ACCOUNTING_PY, 'utf8');
  return parseShortRuleLimit(text);
}

export function renderContractJson(limit) {
  return `${JSON.stringify({ 来源: '账本/记账.py REQ_SHORT_RULE_MAX', 上限: limit }, null, 2)}\n`;
}

export function renderShortRuleBlock(limit) {
  return [
    `${REQUIREMENT_SHORT_RULE_BLOCK_BEGIN} —— 勿手改；改 账本/记账.py 的 REQ_SHORT_RULE_MAX 后运行 node lib/common/生成要求短规则契约.mjs */`,
    `const REQ_SHORT_LIMIT=${limit};`,
    REQUIREMENT_SHORT_RULE_BLOCK_END,
  ].join('\n');
}

export function applyShortRuleBlock(source, limit) {
  const matches = source.match(new RegExp(REQUIREMENT_SHORT_RULE_BLOCK_MARKER.source, 'gu')) ?? [];
  if (matches.length !== 1) {
    throw new Error(`script.js 的要求短规则生成块必须有且只有一处，实际 ${matches.length} 处`);
  }
  return source.replace(REQUIREMENT_SHORT_RULE_BLOCK_MARKER, renderShortRuleBlock(limit));
}

export function shortRuleBlockOf(source) {
  const match = source.match(REQUIREMENT_SHORT_RULE_BLOCK_MARKER);
  return match === null ? null : match[0];
}

/** 检查两份生成物与权威一致；返回 { ok, limit, problems }。 */
export function checkGenerated(limit = readAuthorityLimit()) {
  const problems = [];
  const contractText = fs.readFileSync(CONTRACT_FILE, 'utf8');
  if (contractText !== renderContractJson(limit)) problems.push('要求短规则契约.json 与 记账.py 不一致');
  const scriptText = fs.readFileSync(SCRIPT_FILE, 'utf8');
  if (shortRuleBlockOf(scriptText) !== renderShortRuleBlock(limit)) problems.push('script.js 生成块与 记账.py 不一致');
  const templateText = fs.readFileSync(TEMPLATE_FILE, 'utf8');
  if (!templateText.includes(TEMPLATE_PLACEHOLDER)) problems.push('template.html 缺少 __REQ_SHORT_RULE_LIMIT__ 占位符');
  return { ok: problems.length === 0, limit, problems };
}

function main() {
  const check = process.argv.includes('--check');
  const limit = readAuthorityLimit();
  if (check) {
    const result = checkGenerated(limit);
    if (result.ok) {
      process.stdout.write(`OK：要求短规则上限 ${limit} 与 记账.py、契约、script.js 生成块一致\n`);
      process.exitCode = 0;
    } else {
      process.stdout.write(`FAIL：${result.problems.join('；')}\n`);
      process.exitCode = 1;
    }
    return;
  }
  fs.writeFileSync(CONTRACT_FILE, renderContractJson(limit), 'utf8');
  const before = fs.readFileSync(SCRIPT_FILE, 'utf8');
  const after = applyShortRuleBlock(before, limit);
  if (after !== before) fs.writeFileSync(SCRIPT_FILE, after, 'utf8');
  process.stdout.write(`已更新：要求短规则契约.json 与 script.js 生成块（上限 ${limit}）\n`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`生成要求短规则契约失败：${error.message}\n`);
    process.exitCode = 1;
  }
}
