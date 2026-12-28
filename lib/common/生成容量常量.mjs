/**
 * P301 前端容量常量生成器。
 *
 * 唯一来源：lib/common/容量设置.js。生成结果嵌入 lib/switch/client.js 的
 * `/* @generated 容量设置 begin/end *\/` 标记块；浏览器半侧不 import 宿主 ESM。
 *
 * 直接运行：
 *   node lib/common/生成容量常量.mjs
 * 只更新 client.js 中的标记块；测试另用 renderCapacityConstantBlock() 比对文本。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAPACITY_MAX,
  CAPACITY_MIN,
  CAPACITY_VERSION,
  CAPACITY_VERSION_KEY,
  CAPACITY_KEY,
  LEGACY_SWITCH_KEY,
  LEGACY_ENABLED_MISSING_LIMIT,
  NEW_INSTALL_CAPACITY,
} from './容量设置.js';

export const CAPACITY_BLOCK_BEGIN = '/* @generated 容量设置 begin';
export const CAPACITY_BLOCK_END = '/* @generated 容量设置 end */';
export const CAPACITY_BLOCK_MARKER = /\/\* @generated 容量设置 begin[^\n]*\n[\s\S]*?\/\* @generated 容量设置 end \*\//u;

/** 生成唯一常量块（不含首尾换行，便于嵌入）。 */
export function renderCapacityConstantBlock() {
  const choices = Array.from(
    { length: CAPACITY_MAX - CAPACITY_MIN + 1 },
    (_, index) => CAPACITY_MIN + index,
  ).join(', ');
  return [
    `${CAPACITY_BLOCK_BEGIN} —— 勿手改；改 lib/common/容量设置.js 后运行 node lib/common/生成容量常量.mjs */`,
    `    const CAPACITY_VERSION_KEY = ${JSON.stringify(CAPACITY_VERSION_KEY)};`,
    `    const CAPACITY_VERSION = ${CAPACITY_VERSION};`,
    `    const CAPACITY_KEY = ${JSON.stringify(CAPACITY_KEY)};`,
    `    const LEGACY_SWITCH_KEY = ${JSON.stringify(LEGACY_SWITCH_KEY)};`,
    `    const CAPACITY_MIN = ${CAPACITY_MIN};`,
    `    const CAPACITY_MAX = ${CAPACITY_MAX};`,
    `    const NEW_INSTALL_CAPACITY = ${NEW_INSTALL_CAPACITY};`,
    `    const LEGACY_ENABLED_MISSING_LIMIT = ${LEGACY_ENABLED_MISSING_LIMIT};`,
    `    const RUNNING_WINDOWS_CHOICES = Object.freeze([${choices}]);`,
    `    const RUNNING_WINDOWS_DEFAULT = NEW_INSTALL_CAPACITY;`,
    CAPACITY_BLOCK_END,
  ].join('\n');
}

/** 把源码里的旧标记块替换为最新生成块；标记缺失或重复直接抛错。 */
export function applyCapacityConstantBlock(source) {
  const matches = source.match(new RegExp(CAPACITY_BLOCK_MARKER.source, 'gu')) ?? [];
  if (matches.length !== 1) {
    throw new Error(`client.js 的容量设置生成块必须有且只有一处，实际 ${matches.length} 处`);
  }
  return source.replace(CAPACITY_BLOCK_MARKER, renderCapacityConstantBlock());
}

/** 从源码里取出实际块（比对用）；没有返回 null。 */
export function capacityBlockOf(source) {
  const match = source.match(CAPACITY_BLOCK_MARKER);
  return match === null ? null : match[0];
}

export function defaultClientFile() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'switch', 'client.js');
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = defaultClientFile();
  const before = fs.readFileSync(file, 'utf8');
  const after = applyCapacityConstantBlock(before);
  if (after !== before) fs.writeFileSync(file, after, 'utf8');
  process.stdout.write(`${after === before ? '未变化' : '已更新'} ${file}\n`);
}
