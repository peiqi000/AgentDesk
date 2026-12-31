/**
 * P176/P183：组装正式全景 HTML（P183 起长期要求可由总控经账本授权写入）。
 *
 * 模板、样式、脚本均在插件内，不读取 `总控\` 或任何演示目录。
 * 数据只在服务端注入同一份真实 bundle，页面不请求外链。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUIREMENT_SHORT_RULE_LIMIT } from '../../common/要求短规则.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSET_DIR = path.join(HERE, 'assets');

function readAsset(name) {
  return fs.readFileSync(path.join(ASSET_DIR, name), 'utf8');
}

function scriptSafeJson(value) {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029');
}

/**
 * 读取模块内最终前端资产并注入 bundle。
 * @param {object} bundle buildProjectBundle / 路由聚合后的只读 bundle
 */
export function renderPanoramaHtml(bundle) {
  const template = readAsset('template.html');
  const style = readAsset('style.css');
  const script = readAsset('script.js');
  const payload = scriptSafeJson(bundle);
  return template
    .replaceAll('__REQ_SHORT_RULE_LIMIT__', () => String(REQUIREMENT_SHORT_RULE_LIMIT))
    .replace('/*__STYLE__*/', () => style)
    .replace('/*__DATA__*/', () => payload)
    .replace('/*__SCRIPT__*/', () => script);
}

export function panoramaAssetPaths() {
  return {
    dir: ASSET_DIR,
    template: path.join(ASSET_DIR, 'template.html'),
    style: path.join(ASSET_DIR, 'style.css'),
    script: path.join(ASSET_DIR, 'script.js'),
  };
}
