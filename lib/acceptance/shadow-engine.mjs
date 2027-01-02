/**
 * P221 自动验收影子事件接点（适配层；宿主无关，可由 dispatch apply 或单测直接创建）。
 *
 * 边界（本轮只实现 off / shadow）：
 * - off：不注册监听、不起定时器、不写外部 store/journal。
 * - shadow：投递首条启动指令前封存 v2 清单与基线；监听 agent/status 与 session/event；
 *   只有「员工窗 + 最后持久 turn/end 为 completed + agent idle + inbox 两队列空 + 无待答问题」
 *   经过去抖复核才生成候选，用 P220 内核在隔离副本跑 v2，外部 store 落证据与六段回执，
 *   只记录 wouldVerdict 等机器建议；绝不写账本、决策、挂账、要求或目标，不自动裁决。
 * - 热熔断：每阶段读 <DSH_HOME>\storages\acceptance.stop；存在即停并取消在跑 v2。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as defaultKernel from './runner-v2.mjs';
import { normalizeAcceptanceConfig, resolveAcceptancePaths } from './shadow-config.mjs';
import { createAutoController } from './auto-verdict.mjs';
import {
  createShadowStore,
  readJsonSafe,
  sha256Hex,
  JOURNAL_SCHEMA,
  STATE_SCHEMA,
  SEAL_SCHEMA,
} from './shadow-store.mjs';
import {
  ACCEPTANCE_SUMMARY_FILENAME,
  buildAcceptanceSummary,
  readLedgerStageSnapshot,
  resolveStoredSummaryNotice,
  snapshotFromAcceptanceState,
} from './acceptance-summary.mjs';
import { globToRegExp } from './v2/util.mjs';
import { classifyTurnEnd, createRunEndTracker } from '../common/run-end.js';
import { createCompletionGate, createRegistryLedgerReader } from '../dispatch/completion-gate.js';

export { JOURNAL_SCHEMA, STATE_SCHEMA, SEAL_SCHEMA };
export { classifyTurnEnd };

const LOG_ACTOR = 'acceptance-shadow';
// P266：员工收工自动置待验收的固定操作者（与 dispatch/flow.js 的 IDLE_PENDING_ACTOR 同值）。
const IDLE_PENDING_ACTOR = 'idle-auto-pending';
// P292：统一入口操作者与旧自动操作者都认作「待验收由自动路径置的」（兼容旧记录）。
const AUTO_PENDING_OWNED_ACTORS = new Set([IDLE_PENDING_ACTOR, 'completion-gate', 'acceptance-engine']);
const TITLE_PREFIX = '〔dispatch〕';
const STAGE_TITLE = /^([A-Z]{1,2}\d{1,4})\s+(.+)$/u;
const STAGE_TITLE_TAIL = /\s*[·•・]\s*\d{4}-\d{1,2}-\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*$/u;
const TERMINAL_PHASES = new Set(['done', 'inconclusive', 'cancelled', 'superseded']);

/** P249/P250：封存前预检 —— 找出 protect/deliverables 与 exclude 冲突、protect 在基线里不存在的项，以及 protect 与 deliverables 重叠。 */
function listFilesUnder(rootAbs, relDir) {
  const out = [];
  const startRel = relDir;
  const startAbs = startRel === '' ? rootAbs : path.join(rootAbs, ...startRel.split('/'));
  let stat;
  try { stat = fs.lstatSync(startAbs); } catch { return out; }
  if (stat.isSymbolicLink()) return out;
  if (stat.isFile()) { out.push(startRel); return out; }
  if (!stat.isDirectory()) return out;
  const stack = [startRel];
  while (stack.length > 0 && out.length < 20000) {
    const dir = stack.pop();
    const abs = dir === '' ? rootAbs : path.join(rootAbs, ...dir.split('/'));
    let entries = [];
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(rel);
      else if (entry.isFile()) out.push(rel);
      if (out.length >= 20000) break;
    }
  }
  return out;
}

function staticPrefixOfPattern(pattern) {
  const segments = String(pattern).split('/');
  const kept = [];
  for (const segment of segments) {
    if (/[*?]/u.test(segment)) break;
    kept.push(segment);
  }
  if (kept.length === segments.length) return kept.slice(0, -1).join('/');
  return kept.join('/');
}

function excludeEntryOf(rel, excludeEntries) {
  for (const entry of excludeEntries) {
    if (entry.regex.test(rel)) return entry;
  }
  return null;
}

/** P250：模式是否含 * 或 ? 通配符（与 globToRegExp 的特殊字符口径一致）。 */
function hasGlobWildcard(pattern) {
  return /[*?]/u.test(pattern);
}

/** P250：把 glob 模式按 globToRegExp 的语义编译成 NFA（单星不跨斜杠，双星跨斜杠，双星加斜杠可匹配零段）。 */
function compileGlobNfa(pattern) {
  const eps = [];
  const edges = [];
  const newState = () => {
    eps.push([]);
    edges.push([]);
    return eps.length - 1;
  };
  const start = newState();
  let cur = start;
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    const next = newState();
    if (ch === '*') {
      let end = i;
      while (pattern[end] === '*') end += 1;
      if (end - i >= 2) {
        if (pattern[end] === '/') {
          // **/ → (?:.*/)?：可跳过，或任意字符后跟一个斜杠
          eps[cur].push(next);
          const mid = newState();
          edges[cur].push({ kind: 'any', to: mid });
          edges[mid].push({ kind: 'any', to: mid });
          edges[mid].push({ kind: 'char', char: '/', to: next });
          i = end + 1;
        } else {
          // ** → .*
          eps[cur].push(next);
          edges[cur].push({ kind: 'any', to: cur });
          i = end;
        }
      } else {
        // * → [^/]*
        eps[cur].push(next);
        edges[cur].push({ kind: 'nonSlash', to: cur });
        i += 1;
      }
    } else if (ch === '?') {
      edges[cur].push({ kind: 'nonSlash', to: next });
      i += 1;
    } else {
      edges[cur].push({ kind: 'char', char: ch, to: next });
      i += 1;
    }
    cur = next;
  }
  return { eps, edges, start, accept: cur };
}

/** P250：两条 NFA 边的字符集合是否有交集（字母表为任意字符）。 */
function edgeLabelsIntersect(a, b) {
  if (a.kind === 'char' && b.kind === 'char') return a.char === b.char;
  if (a.kind === 'char') return b.kind === 'any' || (b.kind === 'nonSlash' && a.char !== '/');
  if (b.kind === 'char') return a.kind === 'any' || (a.kind === 'nonSlash' && b.char !== '/');
  return true;
}

/**
 * P250：两个 glob 模式的匹配路径集合是否相交。
 * 用两条 NFA 的积可达性判定（覆盖字面量与含 * / ? / ** 的模式）；模式都来自已校验规范化的 dsh-checks。
 */
function globPatternsIntersect(patternA, patternB) {
  const a = compileGlobNfa(patternA);
  const b = compileGlobNfa(patternB);
  const closuresOf = (nfa) => {
    const cache = new Map();
    return (state) => {
      if (cache.has(state)) return cache.get(state);
      const seen = new Set([state]);
      const stack = [state];
      while (stack.length > 0) {
        const current = stack.pop();
        for (const target of nfa.eps[current]) {
          if (!seen.has(target)) {
            seen.add(target);
            stack.push(target);
          }
        }
      }
      const list = [...seen];
      cache.set(state, list);
      return list;
    };
  };
  const closureA = closuresOf(a);
  const closureB = closuresOf(b);
  const seen = new Set();
  const queue = [];
  const enqueue = (stateA, stateB) => {
    for (const nextA of closureA(stateA)) {
      for (const nextB of closureB(stateB)) {
        const key = `${nextA}|${nextB}`;
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push([nextA, nextB]);
      }
    }
  };
  enqueue(a.start, b.start);
  while (queue.length > 0) {
    const [stateA, stateB] = queue.pop();
    if (stateA === a.accept && stateB === b.accept) return true;
    for (const edgeA of a.edges[stateA]) {
      for (const edgeB of b.edges[stateB]) {
        if (edgeLabelsIntersect(edgeA, edgeB)) enqueue(edgeA.to, edgeB.to);
      }
    }
  }
  return false;
}

/**
 * P249/P250：封存前预检 integrity.protect 与 integrity.deliverables。
 * - protect：字面量必须在封存基线中存在且未被 exclude 排除；通配符必须至少命中一个基线文件（否则给出原因/修法）。
 * - deliverables：允许是尚未创建的新文件，但不得被 exclude 排除（否则验收时观察不到）。
 * - 重叠：字面量 protect 与字面量 deliverable 同一路径，或 protect 通配模式与任一 deliverable（字面量/通配模式）相交；
 *   这种签名封存后改交付文件必触发 PROTECT_MODIFIED，封存前拦截并给修法。
 * 返回 { ok: true } 或 { ok: false, detail: "逐项原因与修法" }。
 */
function precheckIntegrityTargets(spec, root, snapshotTree) {
  const integrity = spec?.integrity ?? {};
  const protect = Array.isArray(integrity.protect) ? integrity.protect : [];
  const deliverables = Array.isArray(integrity.deliverables) ? integrity.deliverables : [];
  const exclude = Array.isArray(integrity.exclude) ? integrity.exclude : [];
  if (protect.length === 0 && deliverables.length === 0) return { ok: true };
  const excludeEntries = exclude.map((pattern, index) => ({ index, pattern, regex: globToRegExp(pattern) }));
  const baseline = snapshotTree(root, { excludePatterns: exclude, skipDirectoryLinks: true });
  const baselinePaths = baseline.manifest.files.map(entry => entry.path);
  const problems = [];
  const diskCache = new Map();
  const diskMatches = (pattern, regex) => {
    const prefix = staticPrefixOfPattern(pattern);
    if (!diskCache.has(prefix)) diskCache.set(prefix, listFilesUnder(path.resolve(root), prefix));
    return diskCache.get(prefix).filter(rel => regex.test(rel));
  };
  const exclusionDetail = (hits) => {
    for (const hit of hits) {
      const excludedBy = excludeEntryOf(hit, excludeEntries);
      if (excludedBy !== null) {
        return { pattern: excludedBy.pattern, index: excludedBy.index, example: hit };
      }
    }
    return null;
  };

  protect.forEach((pattern, index) => {
    const field = `integrity.protect[${index}]=${pattern}`;
    const regex = globToRegExp(pattern);
    const hits = baselinePaths.filter(rel => regex.test(rel));
    if (hits.length > 0) return;
    const literal = !/[*?]/u.test(pattern);
    if (literal) {
      const excludedBy = excludeEntryOf(pattern, excludeEntries);
      if (excludedBy !== null) {
        problems.push(`${field} 被 integrity.exclude[${excludedBy.index}]=${excludedBy.pattern} 排除，封存基线不会收录该文件；修法：删掉该 protect 项，或把该路径移出 exclude（或收窄 exclude 模式）。`);
        return;
      }
      const abs = path.resolve(root, ...pattern.split('/'));
      let state = 'missing';
      try {
        const stat = fs.lstatSync(abs);
        state = stat.isDirectory() ? 'directory' : (stat.isFile() ? 'not-in-baseline' : 'special');
      } catch { state = 'missing'; }
      const why = state === 'directory' ? '是目录不是文件'
        : state === 'not-in-baseline' ? '工程里存在但没有进入封存基线'
          : state === 'special' ? '不是普通文件'
            : '工程里没有这个文件';
      problems.push(`${field} 在封存基线中不存在（${why}）；修法：删掉该 protect 项，或改正路径/补上该文件。`);
      return;
    }
    const onDisk = diskMatches(pattern, regex);
    const exclusion = exclusionDetail(onDisk);
    if (exclusion !== null) {
      problems.push(`${field} 匹配的文件被 integrity.exclude[${exclusion.index}]=${exclusion.pattern} 排除（例如 ${exclusion.example}），封存基线不会收录；修法：删掉该 protect 项，或把该路径移出 exclude（或收窄 exclude 模式）。`);
      return;
    }
    problems.push(`${field} 没有命中任何工程文件（封存基线里不存在匹配文件）；修法：删掉该 protect 项，或改正模式/补上文件。`);
  });

  deliverables.forEach((pattern, index) => {
    const field = `integrity.deliverables[${index}]=${pattern}`;
    const regex = globToRegExp(pattern);
    const hits = baselinePaths.filter(rel => regex.test(rel));
    if (hits.length > 0) return;
    const literal = !/[*?]/u.test(pattern);
    if (literal) {
      const excludedBy = excludeEntryOf(pattern, excludeEntries);
      if (excludedBy !== null) {
        problems.push(`${field} 被 integrity.exclude[${excludedBy.index}]=${excludedBy.pattern} 排除，验收时观察不到它的改动；修法：把该路径移出 exclude，或从 deliverables 删掉该项（改用观察范围内的路径）。`);
      }
      return;
    }
    const onDisk = diskMatches(pattern, regex);
    const exclusion = exclusionDetail(onDisk);
    if (exclusion !== null) {
      problems.push(`${field} 匹配的文件被 integrity.exclude[${exclusion.index}]=${exclusion.pattern} 排除（例如 ${exclusion.example}），验收时观察不到它们的改动；修法：把该路径移出 exclude，或从 deliverables 删掉该项（改用观察范围内的路径）。`);
    }
  });

  // P250：protect 与 deliverables 重叠（同一路径，或 protect 通配符与 deliverable 路径/通配符相交）。
  protect.forEach((protectPattern, protectIndex) => {
    const protectField = `integrity.protect[${protectIndex}]=${protectPattern}`;
    const protectWildcard = hasGlobWildcard(protectPattern);
    deliverables.forEach((deliverablePattern, deliverableIndex) => {
      const deliverableField = `integrity.deliverables[${deliverableIndex}]=${deliverablePattern}`;
      let overlapKind = '';
      if (protectWildcard) {
        if (globPatternsIntersect(protectPattern, deliverablePattern)) overlapKind = '模式相交';
      } else if (!hasGlobWildcard(deliverablePattern) && protectPattern === deliverablePattern) {
        overlapKind = '同一路径';
      }
      if (overlapKind === '') return;
      problems.push(`${protectField} 与 ${deliverableField} ${overlapKind}：交付路径同时受 protect 保护，封存后改交付文件会触发 PROTECT_MODIFIED；修法：把该 protect 项删掉（protect 只写不改的规则/脚本/运行时代码），或把该路径移出 deliverables。`);
    });
  });

  if (problems.length === 0) return { ok: true };
  return { ok: false, detail: `dsh-checks 预检失败（封存未执行）：${problems.join('\n')}` };
}

/**
 * P22：发单 dsh-checks 统一预检（纯函数，不写盘）。
 * 与封存共用 parseV2Checks + validateV2Spec + precheckIntegrityTargets：
 * - 无 dsh-checks 块 → { ok:true, skipped:true, reason:'no-dsh-checks' }（放行，不阻断）；
 * - 块存在但非 v2 / JSON 或 schema 错 / 完整性冲突（含账本数据文件进 protect）→
 *   { ok:false, block:true, code:'DSH_CHECKS_PRECHECK_FAILED', mode, field, reason, detail, fix }；
 * - 基础设施失败（快照/文件系统异常）→ { ok:true, degraded:true, reason:'infra-error', ... }（降级放行，不阻断）；
 * - 合法 → { ok:true, status:'valid', spec }。
 */
export function precheckDshChecks(orderText, options = {}) {
  const root = nonEmpty(options.root);
  const parseV2Checks = typeof options.parseV2Checks === 'function'
    ? options.parseV2Checks
    : defaultKernel.parseV2Checks;
  const snapshotTree = typeof options.snapshotTree === 'function'
    ? options.snapshotTree
    : defaultKernel.snapshotTree;
  let spec;
  try {
    spec = parseV2Checks(orderText);
  } catch (error) {
    const message = error?.message ?? String(error);
    if (message.includes('找不到 dsh-checks')) {
      return { ok: true, status: 'no-dsh-checks', skipped: true, reason: 'no-dsh-checks' };
    }
    const field = nonEmpty(error?.field) || 'dsh-checks';
    if (message.includes('version:1')) {
      return {
        ok: false,
        block: true,
        status: 'not-v2-checks',
        code: 'DSH_CHECKS_PRECHECK_FAILED',
        mode: 'not-v2-checks',
        field,
        reason: message,
        detail: `dsh-checks 预检失败（not-v2-checks）：${message}`,
        fix: 'dsh-checks 只接受 v2：把 version 改为 2 并按 v2 schema 补齐 checks；字段见 lib/acceptance/v2/validate.mjs。',
      };
    }
    return {
      ok: false,
      block: true,
      status: 'invalid-v2-checks',
      code: 'DSH_CHECKS_PRECHECK_FAILED',
      mode: 'invalid-v2-checks',
      field,
      reason: message,
      detail: `dsh-checks 预检失败（invalid-v2-checks）：${message}`,
      fix: `按字段 ${field} 修正 dsh-checks 块（合法 JSON 与 v2 schema）后重试；字段定义见 lib/acceptance/v2/validate.mjs。`,
    };
  }
  let precheck;
  try {
    precheck = precheckIntegrityTargets(spec, root, snapshotTree);
  } catch (error) {
    return {
      ok: true,
      degraded: true,
      status: 'infra-error',
      reason: 'infra-error',
      detail: `dsh-checks 完整性预检基础设施失败（已降级放行）：${error?.message ?? String(error)}`,
      spec,
    };
  }
  if (precheck.ok !== true) {
    const detail = String(precheck.detail ?? '');
    const field = /integrity\.[A-Za-z]+\[\d+\]/u.exec(detail)?.[0] ?? 'integrity';
    return {
      ok: false,
      block: true,
      status: 'integrity',
      code: 'DSH_CHECKS_PRECHECK_FAILED',
      mode: 'integrity',
      field,
      reason: detail,
      detail,
      fix: '按 detail 中逐项给出的修法修正 integrity.protect / deliverables / exclude 后重试。',
      spec,
    };
  }
  return { ok: true, status: 'valid', spec };
}

/** P22：按 orderPathHint / brief / 目录唯一文件定位发单 markdown（与封存同一口径）。 */
export function locateAcceptanceOrderFile({ root, stageId, brief, orderPathHint }) {
  const orderDir = path.join(root, '总控', '发单');
  const accept = (candidate, requireOrderDir) => {
    if (!fs.existsSync(candidate)) return null;
    let stat;
    try { stat = fs.statSync(candidate); } catch { return null; }
    if (!stat.isFile()) return null;
    try {
      const real = fs.realpathSync(candidate);
      const realRoot = fs.realpathSync(root);
      const realOrderDir = fs.existsSync(orderDir) ? fs.realpathSync(orderDir) : orderDir;
      if (!isInsideDir(realRoot, real)) return null;
      if (requireOrderDir && !isInsideDir(realOrderDir, real)) return null;
      return real;
    } catch {
      return null;
    }
  };
  const hint = nonEmpty(orderPathHint);
  if (hint !== '') {
    const abs = path.isAbsolute(hint) ? hint : path.resolve(root, hint);
    const ok = accept(abs, false);
    if (ok !== null) return { ok: true, file: ok, source: 'orderPath' };
    return { ok: false, reason: 'order_path_invalid' };
  }
  if (typeof brief === 'string' && brief.trim() !== '') {
    const re = /(?:[A-Za-z]:[\\/])?[^\s`"'<>|*?()（）\[\]{}，,;；:：]*总控[\\/]+发单[\\/]+[^\s`"'<>|*?()（）\[\]{}，,;；]+\.md/gu;
    const found = new Map();
    for (const match of brief.matchAll(re)) {
      let raw = match[0].trim();
      if (!path.isAbsolute(raw)) {
        const idx = raw.lastIndexOf('总控');
        if (idx > 0) raw = raw.slice(idx);
      }
      const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
      const ok = accept(abs, true);
      if (ok !== null) found.set(process.platform === 'win32' ? ok.toLowerCase() : ok, ok);
    }
    if (found.size > 1) return { ok: false, reason: 'order_ambiguous_in_brief' };
    if (found.size === 1) return { ok: true, file: [...found.values()][0], source: 'brief' };
  }
  if (!fs.existsSync(orderDir)) return { ok: false, reason: 'order_not_found' };
  let names = [];
  try { names = fs.readdirSync(orderDir); } catch { return { ok: false, reason: 'order_unreadable' }; }
  if (nonEmpty(stageId) === '') return { ok: false, reason: 'order_not_found' };
  const idRe = new RegExp(`^${stageId}(?:[-_\\s．.]|$)`, 'u');
  const matches = [];
  for (const name of names.sort()) {
    if (!name.toLowerCase().endsWith('.md') || !idRe.test(name)) continue;
    const ok = accept(path.join(orderDir, name), true);
    if (ok !== null) matches.push(ok);
  }
  if (matches.length === 0) return { ok: false, reason: 'order_not_found' };
  if (matches.length > 1) return { ok: false, reason: 'order_ambiguous' };
  return { ok: true, file: matches[0], source: 'directory' };
}

/**
 * P22：派发前（开窗/占号/登记/投递之前）对发单文件执行 dsh-checks 预检。
 * 发单文件定位失败、读不出、无编号等按基础设施降级放行（ok:true + skipped/degraded），
 * 只有块存在且解析/完整性不合法时返回 ok:false + block:true。
 */
export function precheckDispatchOrder(options = {}) {
  const root = nonEmpty(options.root);
  if (root === '' || !fs.existsSync(root)) {
    return { ok: true, skipped: true, reason: 'project_not_registered' };
  }
  const title = typeof options.title === 'string' ? options.title : '';
  const parsedTitle = parseAcceptanceStageTitle(title);
  const explicitStageId = nonEmpty(options.stageId);
  const stageId = /^[A-Z]{1,2}\d{1,4}$/u.test(explicitStageId)
    ? explicitStageId
    : (parsedTitle === null ? '' : parsedTitle.id);
  const orderPathHint = nonEmpty(options.orderPath);
  if (orderPathHint === '' && stageId === '') {
    return { ok: true, skipped: true, reason: 'no_stage_id' };
  }
  const located = locateAcceptanceOrderFile({
    root,
    stageId,
    brief: typeof options.brief === 'string' ? options.brief : '',
    orderPathHint,
  });
  if (located.ok !== true) {
    return { ok: true, skipped: true, reason: located.reason };
  }
  let orderText = '';
  try {
    orderText = fs.readFileSync(located.file, 'utf8');
  } catch (error) {
    return {
      ok: true,
      degraded: true,
      reason: 'order_unreadable',
      detail: error?.message ?? String(error),
      file: located.file,
    };
  }
  const checked = precheckDshChecks(orderText, { root });
  return { ...checked, file: located.file, source: located.source, stageId };
}

/** 与 lib\dispatch\index.js 的 parseStageTitle 同一口径（模块独立，不反向 import 宿主插件）。 */
export function parseAcceptanceStageTitle(title) {
  let text = typeof title === 'string' ? title.trim() : '';
  if (text === '') return null;
  if (text.startsWith(TITLE_PREFIX)) text = text.slice(TITLE_PREFIX.length).trim();
  for (;;) {
    const cut = text.replace(STAGE_TITLE_TAIL, '').trim();
    if (cut === text) break;
    text = cut;
  }
  const match = STAGE_TITLE.exec(text);
  if (match === null) return null;
  const name = match[2].trim();
  if (name === '') return null;
  return { id: match[1], name };
}

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isInsideDir(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function samePath(a, b) {
  const left = path.resolve(String(a ?? ''));
  const right = path.resolve(String(b ?? ''));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function disabledFacade(config, paths) {
  return {
    enabled: false,
    config,
    paths,
    store: null,
    beforeDeliver() { return { sealed: false, skipped: true, reason: 'acceptance-off' }; },
    observeAgentStatus() {},
    observeSessionEvent() {},
    recover: async () => ({ enabled: false, total: 0, finalized: 0, requeued: 0, inconclusive: 0, cancelled: 0, skipped: 0, handles: [] }),
    whenSettled: async () => true,
    close() {},
  };
}

/**
 * 创建影子验收适配层。
 * @param deps.ctx 宿主 ctx（ctx.get('agents') 取活 Agent）
 * @param deps.registryFile 项目登记表（%DSH_HOME%\storages\指挥项目.json）
 * @param deps.rawConfig 根配置 dsh-dispatch.config.acceptance 原值
 * @param deps.env 推导 DSH_HOME 的环境（缺省 process.env）
 * @param deps.kernel 内核 API 覆盖（单测故障注入；缺省为真实 runner-v2.mjs）
 * @param deps.notify 可选诊断通知回调（notify:true 且回执就绪/不确定时调用）
 * @param deps.hasPendingQuestions 可选待答问题探针覆盖（单测）
 * @param deps.clock 可选时钟
 */
export function createAcceptanceShadow(deps = {}) {
  const rawConfig = Object.prototype.hasOwnProperty.call(deps, 'rawConfig') ? deps.rawConfig : deps.config;
  const cfg = normalizeAcceptanceConfig(rawConfig);
  const env = deps.env ?? process.env;
  const clock = typeof deps.clock === 'function' ? deps.clock : () => new Date();
  const paths = resolveAcceptancePaths(cfg, env);
  const store = createShadowStore(paths);

  const at = () => {
    try {
      const value = clock();
      return (value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date()).toISOString();
    } catch {
      return new Date().toISOString();
    }
  };

  if (cfg.mode !== 'shadow' && cfg.mode !== 'enforce') {
    // 默认 off 是正常缺省：零监听、零定时器、零写盘。
    // 非法/未知模式（含 enforce）fail-closed 为 off，并把原因记进外部 journal。
    if (cfg.invalid === true) {
      try {
        store.appendJournal({
          schema: JOURNAL_SCHEMA,
          at: at(),
          runId: null,
          stageId: null,
          windowId: null,
          turnSeq: null,
          specSha: null,
          baselineSha: null,
          phase: 'config-invalid',
          prevPhase: null,
          actor: LOG_ACTOR,
          reason: cfg.reason,
          evidenceHash: null,
          error: cfg.reason,
          cancelled: null,
          attempt: null,
        });
      } catch {
        // 记录失败也不能抛回宿主启动流程
      }
    }
    return disabledFacade(cfg, paths);
  }

  const kernel = deps.kernel ? { ...defaultKernel, ...deps.kernel } : defaultKernel;
  const ctx = deps.ctx;
  const registryFile = typeof deps.registryFile === 'string' ? deps.registryFile : '';
  const notifyFn = typeof deps.notify === 'function' ? deps.notify : null;
  const hasPendingOverride = typeof deps.hasPendingQuestions === 'function' ? deps.hasPendingQuestions : null;
  const autoBackend = deps.backend !== null && typeof deps.backend === 'object' ? deps.backend : null;

  let closed = false;
  const sessions = new Map();
  // P292：与引擎开关无关的运行结束跟踪语义（与 dispatch 统一入口共用 lib/common/run-end.js）。
  const runEnd = createRunEndTracker();
  const skipLogged = new Set();
  const queue = [];
  const activeRuns = new Map();
  const runControls = new Map();
  const runSupersedeReasons = new Map();
  let pumpingPromise = null;
  let recoverPromise = null;

  function journal(entry = {}) {
    const now = at();
    const base = {
      schema: JOURNAL_SCHEMA,
      at: now,
      runId: null,
      stageId: null,
      windowId: null,
      turnSeq: null,
      specSha: null,
      baselineSha: null,
      phase: null,
      prevPhase: null,
      actor: LOG_ACTOR,
      reason: null,
      evidenceHash: null,
      error: null,
      cancelled: null,
      attempt: null,
    };
    const merged = { ...base, ...entry };
    if (entry.at === undefined) merged.at = now;
    try { store.appendJournal(merged); } catch { /* 审计写失败不抛回宿主事件 */ }
    return merged;
  }

  /**
   * P292：等价交付记录交统一入口推进。
   * - dispatch 装配时注入 deps.advancePending（唯一写入口 completion-gate）。
   * - 单测/独立 enforce 机（未注入时）在 enforce 且后端可用时自建同源入口，仍经 completion-gate 写待验收。
   * - shadow 未注入时不写账本（无入口钩子，保持影子只读）。
   */
  let advancePending = null;
  if (typeof deps.advancePending === 'function') {
    advancePending = deps.advancePending;
  } else if (cfg.mode === 'enforce' && deps.backend !== null && typeof deps.backend === 'object'
    && typeof deps.backend.runLedger === 'function') {
    const localGate = createCompletionGate({
      readLedger: createRegistryLedgerReader({ registryFile }),
      runLedger: async ({ argv, cwd, ledgerDir }) => {
        try {
          const out = await deps.backend.runLedger({ argv, cwd, ledgerDir });
          return out !== null && typeof out === 'object'
            ? out : { ok: false, status: 1, stdout: '', stderr: 'backend.runLedger 无返回' };
        } catch (error) {
          return { ok: false, status: 1, stdout: '', stderr: error?.message ?? String(error) };
        }
      },
      writeLog: (entry) => {
        journal({
          actor: 'completion-gate',
          phase: `gate-${entry?.step ?? 'log'}`,
          stageId: nonEmpty(entry?.stageId) || null,
          windowId: nonEmpty(entry?.windowId) || null,
          reason: typeof entry?.code === 'string' ? entry.code : (typeof entry?.reason === 'string' ? entry.reason : null),
          error: typeof entry?.error === 'string' ? entry.error : null,
        });
      },
      now: () => at(),
    });
    advancePending = input => localGate.notifyEquivalentRecord(input);
  } else {
    advancePending = async () => ({ ok: false, advanced: false, already: false, skipped: true, code: 'advance_unavailable', review: 'none', reasons: ['advance_unavailable'] });
  }

  function saveState(state) {
    state.updatedAt = at();
    store.writeState(state);
  }

  function projectForPath(target) {
    const targetAbs = nonEmpty(target);
    if (targetAbs === '') return null;
    const registry = readJsonSafe(registryFile).value;
    if (registry === null || typeof registry !== 'object' || !Array.isArray(registry['项目'])) return null;
    let best = null;
    const abs = path.resolve(targetAbs);
    for (const project of registry['项目']) {
      const rootRaw = nonEmpty(project?.['根']);
      if (rootRaw === '') continue;
      const root = path.resolve(rootRaw);
      const rel = path.relative(root, abs);
      const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      if (!inside) continue;
      if (best === null || root.length > best.root.length) {
        best = {
          root,
          ledgerFile: nonEmpty(project?.['账本']),
          name: typeof project?.['名'] === 'string' ? project['名'] : '',
        };
      }
    }
    return best;
  }

  function resolveEmployeeWindow(sessionId) {
    if (registryFile === '') return { ok: false, reason: 'registry_unavailable' };
    const registry = readJsonSafe(registryFile).value;
    if (registry === null || typeof registry !== 'object' || !Array.isArray(registry['项目'])) {
      return { ok: false, reason: 'registry_unavailable' };
    }
    const hits = [];
    for (const project of registry['项目']) {
      const ledgerFile = nonEmpty(project?.['账本']);
      if (ledgerFile === '') continue;
      const ledger = readJsonSafe(ledgerFile).value;
      if (ledger === null || typeof ledger !== 'object' || !Array.isArray(ledger['环节'])) continue;
      for (const stage of ledger['环节']) {
        if (stage?.['员工窗口'] !== sessionId) continue;
        hits.push({
          projectName: typeof project?.['名'] === 'string' ? project['名'] : '',
          root: nonEmpty(project?.['根']),
          ledgerFile,
          stageId: nonEmpty(stage?.['id']),
          stageName: typeof stage?.['名称'] === 'string' ? stage['名称'] : '',
          status: typeof stage?.['状态'] === 'string' ? stage['状态'] : '',
          round: Number(stage?.['退回次数'] ?? 0),
        });
      }
    }
    if (hits.length === 0) return { ok: false, reason: 'not_employee_window' };
    if (hits.length > 1) return { ok: false, reason: 'ambiguous_employee_window' };
    const hit = hits[0];
    if (hit.status === '待验收' && idlePendingOwned(path.dirname(hit.ledgerFile), hit.stageId, hit.round)) {
      return { ok: true, ...hit, pendingByIdle: true };
    }
    if (hit.status !== '已发' && hit.status !== '进行中') {
      return { ok: false, reason: `stage_status_${hit.status || 'unknown'}` };
    }
    if (hit.stageId === '' || hit.root === '') return { ok: false, reason: 'stage_incomplete' };
    return { ok: true, ...hit };
  }

  /** P266/P292：环节的 待验收 是不是自动路径（统一入口或旧操作者）置的；人工作过账返回 false。 */
  function idlePendingOwned(ledgerDir, stageId, round) {
    try {
      const file = path.join(ledgerDir, '环节事件.jsonl');
      if (!fs.existsSync(file)) return false;
      let owned = false;
      for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/u)) {
        if (line.trim() === '') continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event?.kind !== 'stage' || event.id !== stageId || event.to !== '待验收') continue;
        owned = AUTO_PENDING_OWNED_ACTORS.has(event.by)
          && (event.from === '已发' || event.from === '进行中')
          && Number(event.round ?? 0) === Number(round ?? 0);
      }
      return owned;
    } catch {
      return false;
    }
  }

  /**
   * 投递前封存（同步、绝不抛给调用方）。返回 { sealed, skipped?, reason?, ...锚点 }。
   */
  function beforeDeliver(options = {}) {
    if (closed) return { sealed: false, skipped: true, reason: 'engine-closed' };
    try {
      const title = typeof options.title === 'string' ? options.title : '';
      const sessionId = nonEmpty(options.sessionId) || nonEmpty(options.windowId);
      if (sessionId === '') return { sealed: false, skipped: true, reason: 'no_window' };
      const parsedTitle = parseAcceptanceStageTitle(title);
      const explicitStageId = nonEmpty(options.stageId);
      const parsed = /^[A-Z]{1,2}\d{1,4}$/u.test(explicitStageId)
        ? { id: explicitStageId, name: parsedTitle === null ? '' : parsedTitle.name }
        : parsedTitle;
      if (parsed === null) {
        journal({ phase: 'seal-skipped', prevPhase: 'seal', windowId: sessionId, reason: 'no_stage_id' });
        return { sealed: false, skipped: true, reason: 'no_stage_id' };
      }
      const hintRoot = nonEmpty(options.root);
      const project = projectForPath(hintRoot !== '' ? hintRoot : nonEmpty(options.cwd));
      const root = project !== null ? project.root : hintRoot;
      if (root === '' || !fs.existsSync(root)) {
        journal({ phase: 'seal-skipped', prevPhase: 'seal', stageId: parsed.id, windowId: sessionId, reason: 'project_not_registered' });
        return { sealed: false, skipped: true, reason: 'project_not_registered' };
      }
      const stop = store.readStop();
      if (stop !== null) {
        journal({
          phase: 'cancelled',
          prevPhase: 'seal',
          stageId: parsed.id,
          windowId: sessionId,
          reason: `seal: ${stop.reason}`,
          actor: stop.actor,
          cancelled: { actor: stop.actor, reason: stop.reason, at: at(), where: 'seal' },
        });
        return { sealed: false, skipped: true, reason: 'acceptance-stop' };
      }
      const existing = store.readSeal(parsed.id, sessionId);
      if (existing !== null && existing.schema === SEAL_SCHEMA) {
        return {
          sealed: true,
          reused: true,
          stageId: parsed.id,
          specSha256: existing.specSha256,
          baselineManifestSha256: existing.baselineManifestSha256,
          storeDir: existing.storeDir,
        };
      }
      const located = locateAcceptanceOrderFile({
        root,
        stageId: parsed.id,
        brief: options.brief,
        orderPathHint: options.orderPath,
      });
      if (located.ok !== true) {
        journal({ phase: 'seal-skipped', prevPhase: 'seal', stageId: parsed.id, windowId: sessionId, reason: located.reason });
        return { sealed: false, skipped: true, reason: located.reason };
      }
      let orderText = '';
      try { orderText = fs.readFileSync(located.file, 'utf8'); } catch (error) {
        const reason = `order_unreadable: ${error?.message ?? String(error)}`;
        journal({ phase: 'seal-failed', prevPhase: 'seal', stageId: parsed.id, windowId: sessionId, reason, error: reason });
        return { sealed: false, skipped: true, reason: 'seal-failed', detail: reason };
      }
      // P22：解析与完整性预检和派发前预检共用同一个 precheckDshChecks。
      const checked = precheckDshChecks(orderText, {
        root,
        parseV2Checks: kernel.parseV2Checks,
        snapshotTree: kernel.snapshotTree,
      });
      if (checked.ok !== true) {
        if (checked.mode === 'integrity') {
          const reason = `V2_VALIDATION_FAILED: ${checked.reason}`;
          journal({
            phase: 'seal-failed',
            prevPhase: 'seal',
            stageId: parsed.id,
            windowId: sessionId,
            reason,
            error: reason,
          });
          return {
            sealed: false,
            skipped: true,
            failed: true,
            reason: 'seal-failed',
            code: 'DSH_CHECKS_PRECHECK_FAILED',
            detail: checked.detail,
            checksPresent: true,
            fix: checked.fix,
            mode: checked.mode,
          };
        }
        const reason = checked.status;
        journal({
          phase: 'seal-skipped',
          prevPhase: 'seal',
          stageId: parsed.id,
          windowId: sessionId,
          reason,
          error: checked.reason,
        });
        return {
          sealed: false,
          skipped: true,
          reason,
          detail: checked.reason,
          checksPresent: true,
          fix: checked.fix,
          mode: checked.mode || checked.status,
        };
      }
      if (checked.skipped === true) {
        const reason = checked.reason;
        journal({
          phase: 'seal-skipped',
          prevPhase: 'seal',
          stageId: parsed.id,
          windowId: sessionId,
          reason,
          error: reason,
        });
        return { sealed: false, skipped: true, reason };
      }
      const spec = checked.spec;
      const sealed = kernel.sealV2({ root, spec, storeDir: paths.storeDir });
      const record = {
        schema: SEAL_SCHEMA,
        stageId: parsed.id,
        stageName: parsed.name,
        windowId: sessionId,
        title,
        root: sealed.sourceRoot,
        ledgerFile: project?.ledgerFile ?? '',
        orderPath: located.file,
        orderSource: located.source,
        orderSha256: sha256Hex(Buffer.from(orderText, 'utf8')),
        spec: sealed.spec,
        specSha256: sealed.specSha256,
        baselineManifestSha256: sealed.baselineManifestSha256,
        storeDir: sealed.storeDir,
        sourceRoot: sealed.sourceRoot,
        baselineFileCount: sealed.baselineFileCount,
        baselineBytes: sealed.baselineBytes,
        trustedCount: Array.isArray(sealed.trusted) ? sealed.trusted.length : 0,
        protectedCount: Array.isArray(sealed.protected) ? sealed.protected.length : 0,
        rulesRevision: cfg.rulesRevision,
        sealedAt: at(),
      };
      store.saveSeal(record);
      journal({
        phase: 'sealed',
        prevPhase: 'seal',
        stageId: parsed.id,
        windowId: sessionId,
        specSha: sealed.specSha256,
        baselineSha: sealed.baselineManifestSha256,
        attempt: 0,
        reason: `pre-delivery:${located.source}`,
      });
      return {
        sealed: true,
        stageId: parsed.id,
        specSha256: sealed.specSha256,
        baselineManifestSha256: sealed.baselineManifestSha256,
        storeDir: sealed.storeDir,
        baselineFileCount: sealed.baselineFileCount,
      };
    } catch (error) {
      const message = error?.message ?? String(error);
      const code = error?.code ? `${error.code}: ` : '';
      const reason = `${code}${message}`;
      try {
        journal({ phase: 'seal-failed', prevPhase: 'seal', windowId: nonEmpty(options.sessionId) || null, reason, error: reason });
      } catch { /* ignore */ }
      return { sealed: false, skipped: true, reason: 'seal-failed', detail: reason };
    }
  }

  function sessionState(sessionId) {
    let state = sessions.get(sessionId);
    if (state === undefined) {
      state = {
        status: null,
        agent: null,
        lastTurnEnd: null,
        lastTurnStartSeq: -1,
        lastEventSeq: -1,
        postEndActivity: false,
        timer: null,
        pendingTools: new Set(),
        continuedQuestions: new Set(),
        pendingApprovals: new Set(),
      };
      sessions.set(sessionId, state);
    }
    return state;
  }

  function cancelTimer(s) {
    if (s.timer !== null) {
      clearTimeout(s.timer);
      s.timer = null;
    }
  }

  function noteSkip(sessionId, turnSeq, code, extra = {}) {
    const key = `${sessionId}|${String(turnSeq)}|${code}`;
    if (skipLogged.has(key)) return;
    skipLogged.add(key);
    journal({
      phase: 'candidate-skipped',
      prevPhase: null,
      windowId: sessionId,
      turnSeq: typeof turnSeq === 'number' ? turnSeq : null,
      reason: code,
      ...extra,
    });
  }

  /**
   * P266（6b）：封存缺失/不一致/spec 不合法等跳过，除 journal 外经既有通知通道给总控
   * 发一条可读说明（受 cfg.notify 开关约束，不阻断收工与投递、不改账本）。
   */
  const SKIP_NOTICE_CODES = new Set(['no-sealed-spec', 'seal-identity-mismatch', 'seal-spec-invalid', 'seal-spec-mismatch']);
  function notifySkip(sessionId, turnSeq, code, extra = {}) {
    if (cfg.notify !== true || notifyFn === null || !SKIP_NOTICE_CODES.has(code)) return;
    const record = {
      mode: cfg.mode === 'enforce' ? 'enforce' : 'shadow',
      phase: 'candidate-skipped',
      skipReason: code,
      windowId: sessionId,
      turnSeq: typeof turnSeq === 'number' ? turnSeq : null,
      stageId: nonEmpty(extra.stageId) || null,
      stageName: '',
      root: nonEmpty(extra.root),
      ledgerFile: nonEmpty(extra.ledgerFile),
      detail: nonEmpty(extra.error) || nonEmpty(extra.detail) || null,
    };
    void (async () => {
      let result;
      try {
        result = await notifyFn(record);
      } catch (error) {
        result = { ok: false, error: error?.message ?? String(error) };
      }
      journal({
        phase: result?.ok === true ? 'skip-notify-sent' : 'skip-notify-failed',
        stageId: record.stageId,
        windowId: sessionId,
        turnSeq: record.turnSeq,
        reason: code,
        error: result?.ok === true ? null : String(result?.error ?? 'skip-notify failed'),
      });
    })();
  }

  function markSuperseded(state, reason) {
    const prev = state.phase;
    state.phase = 'superseded';
    state.prevPhase = prev;
    state.superseded = { reason: String(reason ?? 'new-activity'), at: at() };
    state.endedAt = at();
    try { saveState(state); } catch { /* ignore */ }
    journal({
      phase: 'superseded',
      prevPhase: prev,
      runId: state.runId ?? null,
      stageId: state.stageId ?? null,
      windowId: state.windowId ?? null,
      turnSeq: state.turnSeq ?? null,
      specSha: state.specSha ?? null,
      baselineSha: state.baselineSha ?? null,
      attempt: state.attempt ?? null,
      evidenceHash: state.evidenceHash ?? null,
      reason: state.superseded.reason,
    });
  }

  function markCancelled(state, stop, where) {
    const prev = state.phase;
    state.phase = 'cancelled';
    state.prevPhase = prev;
    state.cancelled = {
      actor: stop?.actor || 'kill-switch',
      reason: stop?.reason || 'acceptance.stop',
      at: at(),
      where,
    };
    state.endedAt = at();
    try { saveState(state); } catch { /* ignore */ }
    journal({
      phase: 'cancelled',
      prevPhase: prev,
      runId: state.runId ?? null,
      stageId: state.stageId ?? null,
      windowId: state.windowId ?? null,
      turnSeq: state.turnSeq ?? null,
      specSha: state.specSha ?? null,
      baselineSha: state.baselineSha ?? null,
      attempt: state.attempt ?? null,
      evidenceHash: state.evidenceHash ?? null,
      actor: state.cancelled.actor,
      reason: `${where}: ${state.cancelled.reason}`,
      cancelled: state.cancelled,
    });
  }

  async function markInconclusive(state, error) {
    const prev = state.phase;
    state.phase = 'inconclusive';
    state.prevPhase = prev;
    state.machineSuggestion = 'needs_human';
    state.error = {
      code: error?.code || 'INCONCLUSIVE',
      message: error?.message || String(error ?? 'inconclusive'),
    };
    state.endedAt = at();
    try { saveState(state); } catch { /* ignore */ }
    journal({
      phase: 'inconclusive',
      prevPhase: prev,
      runId: state.runId ?? null,
      stageId: state.stageId ?? null,
      windowId: state.windowId ?? null,
      turnSeq: state.turnSeq ?? null,
      specSha: state.specSha ?? null,
      baselineSha: state.baselineSha ?? null,
      attempt: state.attempt ?? null,
      evidenceHash: state.evidenceHash ?? null,
      reason: state.error.code,
      error: state.error.message,
    });
    await notifyOnce(state);
  }

  function summaryNoticeOf(state) {
    return resolveStoredSummaryNotice(
      state.acceptanceSummary,
      snapshotFromAcceptanceState(
        state,
        store.readSeal(state.stageId, state.windowId),
        readLedgerStageSnapshot(state.ledgerFile, state.stageId),
      ),
    );
  }

  function notifyRecordOf(state) {
    const acceptanceSummary = summaryNoticeOf(state);
    if (cfg.mode === 'enforce') {
      let ledgerStatus = null;
      try {
        const ledger = readJsonSafe(state.ledgerFile).value;
        const stage = (Array.isArray(ledger?.['环节']) ? ledger['环节'] : []).find(item => item?.id === state.stageId);
        ledgerStatus = typeof stage?.['状态'] === 'string' ? stage['状态'] : null;
      } catch { /* ignore */ }
      return {
        runId: state.runId,
        requestId: state.auto?.requestId ?? `accept-auto:${state.runId}`,
        stageId: state.stageId,
        stageName: state.stageName ?? '',
        windowId: state.windowId,
        turnSeq: state.turnSeq,
        mode: 'enforce',
        phase: state.phase,
        autoStatus: state.auto?.status ?? state.phase,
        wouldVerdict: state.wouldVerdict ?? null,
        machineVerdict: state.auto?.machineVerdict ?? state.wouldVerdict ?? null,
        machineSuggestion: state.auto?.machineVerdict ?? state.machineSuggestion ?? state.wouldVerdict ?? 'needs_human',
        ledgerStatus,
        round: state.auto?.round ?? null,
        actualAction: state.auto?.actualAction ?? 'None',
        reasons: Array.isArray(state.auto?.reasons) && state.auto.reasons.length > 0
          ? state.auto.reasons
          : (cfg.mode === 'enforce' ? [state.error?.code ?? state.phase ?? 'needs_human'] : []),
        rulesRevision: state.auto?.rulesRevision ?? cfg.rulesRevision ?? null,
        decisionId: state.auto?.decisionId ?? null,
        derived: state.auto?.derived ?? null,
        stopped: state.auto?.stopped ?? state.cancelled ?? null,
        summary: state.summary ?? null,
        manualChecks: Array.isArray(state.manualChecks) ? state.manualChecks : [],
        unresolved: Array.isArray(state.unresolved) ? state.unresolved : [],
        receiptMdPath: state.receiptMdPath ?? null,
        receiptJsonPath: state.receiptJsonPath ?? null,
        receiptMdSha256: state.receiptMdSha256 ?? null,
        receiptJsonSha256: state.receiptJsonSha256 ?? null,
        evidenceDir: state.evidenceDir ?? null,
        manifestSha256: state.manifestSha256 ?? null,
        evidenceHash: state.evidenceHash ?? null,
        resultSha256: state.resultSha256 ?? null,
        root: state.root ?? '',
        ledgerFile: state.ledgerFile ?? '',
        detail: state.auto?.lastError ?? null,
        error: state.error ?? null,
        acceptanceSummary,
      };
    }
    return {
      runId: state.runId,
      stageId: state.stageId,
      stageName: state.stageName ?? '',
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      mode: 'shadow',
      phase: state.phase,
      wouldVerdict: state.wouldVerdict ?? null,
      machineSuggestion: state.machineSuggestion ?? null,
      summary: state.summary ?? null,
      manualChecks: Array.isArray(state.manualChecks) ? state.manualChecks : [],
      unresolved: Array.isArray(state.unresolved) ? state.unresolved : [],
      receiptMdPath: state.receiptMdPath ?? null,
      receiptJsonPath: state.receiptJsonPath ?? null,
      receiptMdSha256: state.receiptMdSha256 ?? null,
      receiptJsonSha256: state.receiptJsonSha256 ?? null,
      evidenceDir: state.evidenceDir ?? null,
      manifestSha256: state.manifestSha256 ?? null,
      evidenceHash: state.evidenceHash ?? null,
      resultSha256: state.resultSha256 ?? null,
      root: state.root ?? '',
      ledgerFile: state.ledgerFile ?? '',
      error: state.error ?? null,
      acceptanceSummary,
    };
  }

  async function notifyOnce(state) {
    if (cfg.notify !== true || notifyFn === null) return;
    if (state.notify !== null && state.notify !== undefined && typeof state.notify.attemptedAt === 'string') return;
    // 至多一次：先持久 sending 再投递；失败不自动重发，也不改变已落账事实或判读。
    state.notify = { attemptedAt: at(), sending: true };
    try { store.writeState(state); } catch { /* ignore */ }
    let result;
    try {
      result = await notifyFn(notifyRecordOf(state));
    } catch (error) {
      result = { ok: false, error: error?.message ?? String(error) };
    }
    if (result === null || typeof result !== 'object') result = { ok: false, error: 'notify returned no result' };
    state.notify = {
      attemptedAt: at(),
      ok: result.ok === true,
      targetSessionId: typeof result.targetSessionId === 'string' ? result.targetSessionId : null,
      messageId: typeof result.messageId === 'string' ? result.messageId : null,
      taskId: typeof result.taskId === 'string' ? result.taskId : null,
      error: result.ok === true ? null : String(result.error ?? 'notify failed'),
    };
    try { store.writeState(state); } catch { /* ignore */ }
    journal({
      phase: result.ok === true ? 'notify-sent' : 'notify-failed',
      prevPhase: state.phase,
      runId: state.runId,
      stageId: state.stageId,
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      specSha: state.specSha,
      baselineSha: state.baselineSha,
      attempt: state.attempt,
      evidenceHash: state.evidenceHash,
      reason: result.ok === true ? 'diagnostic-notification' : null,
      error: result.ok === true ? null : state.notify.error,
    });
  }

  const autoController = cfg.mode === 'enforce'
    ? createAutoController({
      cfg,
      kernel,
      store,
      backend: autoBackend,
      at,
      journal,
      saveState,
      notifyFn: cfg.notify === true ? notifyFn : null,
      isClosed: () => closed,
      isEnabled: typeof deps.isEnabled === 'function' ? deps.isEnabled : () => true,
      advancePending,
    })
    : null;

  async function commitEvidence(state, attemptDir, verified, manifestSha, control = null) {
    state.evidenceDir = attemptDir;
    state.manifestSha256 = manifestSha;
    state.evidenceHash = manifestSha;
    const resultPath = path.join(attemptDir, 'result.json');
    const resultBytes = fs.readFileSync(resultPath);
    state.resultSha256 = sha256Hex(resultBytes);
    const result = verified.result;
    if (control?.superseded || state.superseded) {
      markSuperseded(state, control?.supersededReason || state.superseded?.reason || 'new-activity');
      return;
    }
    const stopNow = control?.stopInfo ?? store.readStop();
    if (stopNow !== null && stopNow !== undefined) {
      markCancelled(state, stopNow, 'evidence-ready');
      return;
    }
    const rendered = kernel.renderReceiptV2(result, {
      manifestSha256: manifestSha,
      resultSha256: state.resultSha256,
      runDir: attemptDir,
    });
    const receipts = store.writeReceipts(state.runId, rendered);
    state.candidateManifestSha256 = typeof result.candidateManifestSha256 === 'string' ? result.candidateManifestSha256 : null;
    // P21：确定性验收摘要与自动回执同目录落盘；生成/写盘失败只记录状态与日志，不阻断证据与回执。
    try {
      const summaryPath = path.join(path.dirname(receipts.mdPath), ACCEPTANCE_SUMMARY_FILENAME);
      const built = buildAcceptanceSummary({
        result,
        metadata: {
          runId: state.runId,
          stageId: state.stageId,
          stageName: state.stageName ?? '',
          windowId: state.windowId,
          turnSeq: state.turnSeq,
          attempt: state.attempt,
          round: Number.isInteger(state.stageRound) ? state.stageRound : 0,
          evidenceHash: manifestSha,
          resultSha256: state.resultSha256,
          receiptMdPath: receipts.mdPath,
          receiptJsonPath: receipts.jsonPath,
          receiptMdSha256: receipts.mdSha256,
          receiptJsonSha256: receipts.jsonSha256,
          evidenceDir: attemptDir,
          resultPath,
          summaryPath,
        },
        snapshot: snapshotFromAcceptanceState(
          state,
          store.readSeal(state.stageId, state.windowId),
          readLedgerStageSnapshot(state.ledgerFile, state.stageId),
        ),
      });
      if (built.ok !== true) {
        const error = new Error(built.error.message);
        error.code = built.error.code;
        throw error;
      }
      const written = store.writeSummary(state.runId, built.text);
      state.acceptanceSummary = {
        ok: true,
        path: written.path,
        sha256: written.sha256,
        text: built.text,
        fresh: built.fresh,
        staleReasons: built.staleReasons,
        identity: built.identity,
        generatedAt: at(),
      };
    } catch (error) {
      const code = error?.code ?? 'SUMMARY_FAILED';
      const message = error?.message ?? String(error);
      state.acceptanceSummary = { ok: false, error: { code, message }, attemptedAt: at() };
      journal({
        phase: 'summary-failed',
        prevPhase: state.phase ?? null,
        runId: state.runId,
        stageId: state.stageId,
        windowId: state.windowId,
        turnSeq: state.turnSeq,
        specSha: state.specSha,
        baselineSha: state.baselineSha,
        attempt: state.attempt,
        evidenceHash: manifestSha,
        reason: code,
        error: message,
      });
    }
    const enforce = cfg.mode === 'enforce';
    state.phase = enforce ? 'evidence_ready' : 'done';
    state.prevPhase = 'evidence_ready';
    state.wouldVerdict = result.wouldVerdict;
    state.machineSuggestion = result.wouldVerdict;
    state.summary = result.summary ?? null;
    state.manualChecks = Array.isArray(result.manualChecks) ? result.manualChecks : [];
    state.unresolved = Array.isArray(result.unresolved) ? result.unresolved : [];
    state.integrityOk = result.integrity?.ok === true;
    state.candidateStable = result.integrity?.candidateStable === true;
    state.protectOk = result.integrity?.protectOk === true;
    state.receiptJsonPath = receipts.jsonPath;
    state.receiptMdPath = receipts.mdPath;
    state.receiptJsonSha256 = receipts.jsonSha256;
    state.receiptMdSha256 = receipts.mdSha256;
    state.endedAt = enforce ? null : at();
    state.error = null;
    saveState(state);
    journal({
      phase: enforce ? 'auto-evidence-ready' : 'done',
      prevPhase: 'evidence_ready',
      runId: state.runId,
      stageId: state.stageId,
      windowId: state.windowId,
      turnSeq: state.turnSeq,
      specSha: state.specSha,
      baselineSha: state.baselineSha,
      attempt: state.attempt,
      evidenceHash: manifestSha,
      reason: state.wouldVerdict,
    });
    if (enforce && autoController !== null) {
      await autoController.handle(state);
    } else {
      // P292：影子模式的 evidence_ready + integrity.ok 是经验证的等价交付记录；交给统一入口推进（未注入时为空操作）。
      if (state.integrityOk === true && typeof advancePending === 'function') {
        try {
          await advancePending({
            stageId: state.stageId,
            round: Number.isInteger(state.stageRound) ? state.stageRound : 0,
            windowId: state.windowId,
            source: 'sealed-evidence',
            runId: state.runId,
            integrityOk: true,
            candidateManifestSha256: state.candidateManifestSha256 ?? null,
            phase: 'evidence_ready',
            specSha: state.specSha,
            baselineSha: state.baselineSha,
            normalEnd: true,
          });
        } catch { /* 入口失败只写日志，不影响影子证据与通知 */ }
      } else if (state.integrityOk !== true && typeof advancePending === 'function') {
        try {
          await advancePending({
            stageId: state.stageId,
            round: Number.isInteger(state.stageRound) ? state.stageRound : 0,
            windowId: state.windowId,
            source: 'sealed-evidence',
            runId: state.runId,
            integrityOk: false,
            candidateManifestSha256: state.candidateManifestSha256 ?? null,
            phase: 'evidence_ready',
            specSha: state.specSha,
            baselineSha: state.baselineSha,
            normalEnd: true,
          });
        } catch { /* ignore */ }
      }
      await notifyOnce(state);
    }
  }

  /** 已有证据目录 → 复验并收尾；目录缺失或复验失败返回 false。 */
  async function finalizeExisting(state, seal, attemptDir, attemptNo, control = null) {
    if (attemptDir === null || !fs.existsSync(attemptDir)) return false;
    const resultPath = path.join(attemptDir, 'result.json');
    const manifestPath = path.join(attemptDir, 'manifest.json');
    const specPath = path.join(attemptDir, 'spec.json');
    if (!fs.existsSync(resultPath) || !fs.existsSync(manifestPath) || !fs.existsSync(specPath)) return false;
    const manifestSha = sha256Hex(fs.readFileSync(manifestPath));
    const verified = kernel.verifyV2Result(attemptDir, { expectedManifestSha256: manifestSha });
    if (verified.runId !== state.runId || verified.result?.runId !== state.runId) {
      const error = new Error('证据 runId 与状态不一致');
      error.code = 'EVIDENCE_RUN_MISMATCH';
      throw error;
    }
    if (verified.attempt !== attemptNo || verified.result?.attempt !== attemptNo) {
      const error = new Error('证据 attempt 与状态不一致');
      error.code = 'EVIDENCE_ATTEMPT_MISMATCH';
      throw error;
    }
    await commitEvidence(state, attemptDir, verified, manifestSha, control);
    return true;
  }

  async function executeRun(runId) {
    const state = store.readState(runId);
    if (state === null || state.schema !== STATE_SCHEMA || TERMINAL_PHASES.has(state.phase)) return;
    const seal = store.readSeal(state.stageId, state.windowId);
    if (seal === null || seal.schema !== SEAL_SCHEMA || seal.specSha256 !== state.specSha
      || seal.baselineManifestSha256 !== state.baselineSha) {
      await markInconclusive(state, { code: 'SEAL_MISSING', message: '执行时找不到与状态一致的投递前封存记录' });
      return;
    }
    const firstAttempt = (Number.isInteger(state.attempt) && state.attempt > 0 ? state.attempt : 0) + 1;
    for (let n = firstAttempt; n <= cfg.maxAttempts; n += 1) {
      if (closed) return;
      const stopBefore = store.readStop();
      if (stopBefore !== null) {
        markCancelled(state, stopBefore, 'before-attempt');
        return;
      }
      const supersedeBefore = state.superseded?.reason ?? runSupersedeReasons.get(runId);
      if (supersedeBefore !== undefined && supersedeBefore !== null) {
        markSuperseded(state, supersedeBefore);
        return;
      }
      const controller = new AbortController();
      const control = { controller, stopInfo: null, superseded: false, supersededReason: null };
      runControls.set(runId, control);
      const now = at();
      const prevPhase = state.phase;
      state.phase = 'running';
      state.prevPhase = prevPhase;
      state.attempt = n;
      state.startedAt = state.startedAt ?? now;
      state.endedAt = null;
      if (!Array.isArray(state.attempts)) state.attempts = [];
      const attemptRec = {
        attempt: n,
        attemptDir: path.join(seal.storeDir, 'runs', runId, `attempt-${n}`),
        startedAt: now,
        endedAt: null,
        outcome: 'running',
        error: null,
      };
      state.attempts.push(attemptRec);
      saveState(state);
      journal({
        phase: 'running',
        prevPhase,
        runId,
        stageId: state.stageId,
        windowId: state.windowId,
        turnSeq: state.turnSeq,
        specSha: state.specSha,
        baselineSha: state.baselineSha,
        attempt: n,
        evidenceHash: state.evidenceHash,
      });
      let poll = null;
      const checkStop = () => {
        if (controller.signal.aborted) return;
        const supReason = state.superseded?.reason ?? runSupersedeReasons.get(runId);
        if (supReason !== undefined && supReason !== null) {
          control.superseded = true;
          control.supersededReason = supReason;
          controller.abort({ code: 'SUPERSEDED', message: supReason });
          return;
        }
        const stop = store.readStop();
        if (stop !== null) {
          control.stopInfo = stop;
          controller.abort({ code: 'CANCELLED', message: `acceptance.stop: ${stop.reason}` });
        }
      };
      poll = setInterval(checkStop, cfg.stopPollMs);
      if (typeof poll.unref === 'function') poll.unref();
      checkStop();
      try {
        if (controller.signal.aborted) {
          const error = new Error(control.stopInfo !== null ? `acceptance.stop: ${control.stopInfo.reason}` : control.supersededReason);
          error.code = control.stopInfo !== null ? 'CANCELLED' : 'SUPERSEDED';
          throw error;
        }
        const sealedEnv = {
          spec: seal.spec,
          specSha256: seal.specSha256,
          baselineManifestSha256: seal.baselineManifestSha256,
          storeDir: seal.storeDir,
          candidateRoot: state.root,
          stageId: state.stageId,
          windowId: state.windowId,
          turnSeq: state.turnSeq,
          attempt: n,
          mode: cfg.mode === 'enforce' ? 'enforce' : 'shadow',
          signal: controller.signal,
          clock,
        };
        const run = await kernel.runV2(seal.spec, sealedEnv);
        state.phase = 'evidence_ready';
        state.prevPhase = 'running';
        state.evidenceDir = run.attemptDir;
        state.manifestSha256 = run.manifestSha256;
        state.evidenceHash = run.manifestSha256;
        attemptRec.endedAt = at();
        attemptRec.outcome = 'evidence';
        saveState(state);
        journal({
          phase: 'evidence-ready',
          prevPhase: 'running',
          runId,
          stageId: state.stageId,
          windowId: state.windowId,
          turnSeq: state.turnSeq,
          specSha: state.specSha,
          baselineSha: state.baselineSha,
          attempt: n,
          evidenceHash: run.manifestSha256,
        });
        checkStop();
        if (control.superseded) {
          markSuperseded(state, control.supersededReason || 'new-activity');
          return;
        }
        if (control.stopInfo !== null) {
          markCancelled(state, control.stopInfo, 'evidence-ready');
          return;
        }
        const verified = kernel.verifyV2Result(run.attemptDir, { expectedManifestSha256: run.manifestSha256 });
        if (verified.runId !== state.runId || verified.result?.runId !== state.runId || verified.result?.attempt !== n) {
          const error = new Error('核验后的 runId/attempt 与状态不一致');
          error.code = 'EVIDENCE_IDENTITY_MISMATCH';
          throw error;
        }
        await commitEvidence(state, run.attemptDir, verified, run.manifestSha256, control);
        return;
      } catch (error) {
        const code = error?.code || 'RUN_FAILED';
        const message = error?.message || String(error);
        attemptRec.endedAt = at();
        attemptRec.error = `${code}: ${message}`;
        if (control.stopInfo !== null) {
          attemptRec.outcome = 'cancelled';
          markCancelled(state, control.stopInfo, 'running');
          return;
        }
        if (control.superseded || state.superseded) {
          attemptRec.outcome = 'superseded';
          markSuperseded(state, control.supersededReason || state.superseded?.reason || 'new-activity');
          return;
        }
        if (code === 'ATTEMPT_EXISTS') {
          attemptRec.outcome = 'exists';
          try {
            const recovered = await finalizeExisting(state, seal, attemptRec.attemptDir, n, control);
            if (recovered) {
              attemptRec.outcome = 'evidence-reverified';
              return;
            }
          } catch (verifyError) {
            attemptRec.error = `${verifyError?.code || 'VERIFY_FAILED'}: ${verifyError?.message || String(verifyError)}`;
          }
          if (attemptRec.outcome === 'exists') attemptRec.outcome = 'exists-unverifiable';
        } else {
          attemptRec.outcome = 'error';
        }
        state.error = { code, message };
        state.updatedAt = at();
        journal({
          phase: 'attempt-failed',
          prevPhase: state.phase,
          runId,
          stageId: state.stageId,
          windowId: state.windowId,
          turnSeq: state.turnSeq,
          specSha: state.specSha,
          baselineSha: state.baselineSha,
          attempt: n,
          evidenceHash: state.evidenceHash,
          reason: code,
          error: attemptRec.error,
        });
        if (n < cfg.maxAttempts) {
          state.phase = 'queued';
          state.prevPhase = 'running';
          saveState(state);
          journal({
            phase: 'retry',
            prevPhase: 'attempt-failed',
            runId,
            stageId: state.stageId,
            windowId: state.windowId,
            turnSeq: state.turnSeq,
            specSha: state.specSha,
            baselineSha: state.baselineSha,
            attempt: n,
            reason: 'bounded-retry',
            error: attemptRec.error,
          });
          continue;
        }
        saveState(state);
        await markInconclusive(state, { code, message: `第 ${n} 次尝试失败且已达上限 ${cfg.maxAttempts}：${message}` });
        return;
      } finally {
        if (poll !== null) clearInterval(poll);
        runControls.delete(runId);
        runSupersedeReasons.delete(runId);
      }
    }
    await markInconclusive(state, { code: 'ATTEMPTS_EXHAUSTED', message: `达到最大尝试次数 ${cfg.maxAttempts} 仍无可用证据` });
  }

  function pumpQueue() {
    if (pumpingPromise !== null || closed) return;
    pumpingPromise = (async () => {
      try {
        while (queue.length > 0 && !closed) {
          const runId = queue.shift();
          if (activeRuns.has(runId)) continue;
          const state = store.readState(runId);
          if (state === null || state.phase !== 'queued') continue;
          const promise = executeRun(runId).catch(error => {
            journal({ phase: 'engine-error', runId, reason: 'execute-error', error: error?.message ?? String(error) });
          });
          activeRuns.set(runId, promise);
          try { await promise; } finally { activeRuns.delete(runId); }
        }
      } finally {
        pumpingPromise = null;
      }
      if (queue.length > 0 && !closed) pumpQueue();
    })();
  }

  function enqueue(runId) {
    if (!queue.includes(runId)) queue.push(runId);
    pumpQueue();
  }

  function supersedeSession(sessionId, reason, exceptRunId = null) {
    let states = [];
    try { states = store.listStates(); } catch { states = []; }
    for (const state of states) {
      if (state.windowId !== sessionId || TERMINAL_PHASES.has(state.phase)) continue;
      if (exceptRunId !== null && state.runId === exceptRunId) continue;
      if (state.phase === 'queued' || state.phase === 'sealed') {
        markSuperseded(state, reason);
        continue;
      }
      if (state.phase === 'running' || state.phase === 'evidence_ready') {
        runSupersedeReasons.set(state.runId, reason);
        const control = runControls.get(state.runId);
        if (control !== undefined) {
          control.superseded = true;
          control.supersededReason = reason;
          if (!control.controller.signal.aborted) control.controller.abort({ code: 'SUPERSEDED', message: reason });
        }
      }
    }
  }

  function lookupLiveAgent(sessionId) {
    try {
      const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : undefined;
      if (agents !== undefined && agents !== null && typeof agents.get === 'function') {
        const agent = agents.get(sessionId);
        if (agent !== undefined && agent !== null) return agent;
      }
    } catch { /* ignore */ }
    return null;
  }

  function pendingQuestions(sessionId, agent) {
    if (hasPendingOverride !== null) {
      try {
        const result = hasPendingOverride({ sessionId, agent, tracked: sessions.get(sessionId) ?? null });
        if (result === true) return true;
        if (result !== null && typeof result === 'object' && result.pending === true) return true;
      } catch { /* ignore */ }
    }
    // P292：待答/待审批统一取自 common 运行结束跟踪器（含 agent 待答字段）。
    const state = runEnd.stateOf({ sessionId, agent: agent ?? sessions.get(sessionId)?.agent ?? null });
    return state.pendingQuestions > 0 || state.pendingApprovals > 0;
  }

  function scheduleEvaluation(sessionId, trigger) {
    const s = sessionState(sessionId);
    cancelTimer(s);
    s.timer = setTimeout(() => {
      s.timer = null;
      evaluateCandidate(sessionId, trigger).catch(error => {
        journal({ phase: 'engine-error', windowId: sessionId, reason: 'evaluate-error', error: error?.message ?? String(error) });
      });
    }, cfg.debounceMs);
    if (typeof s.timer?.unref === 'function') s.timer.unref();
  }

  async function evaluateCandidate(sessionId, trigger) {
    if (closed) return;
    const s = sessions.get(sessionId);
    if (s === undefined) return;
    const live = lookupLiveAgent(sessionId);
    const agent = live ?? s.agent;
    const runState = runEnd.stateOf({ sessionId, agent });
    if (runState.lastTurnEnd === null) return;
    const turnSeq = runState.turnSeq;
    const cls = classifyTurnEnd(runState.lastTurnEnd.reason);
    if (cls.candidate !== true) {
      noteSkip(sessionId, turnSeq, cls.code, { trigger });
      return;
    }
    if (runState.postEndActivity === true) {
      noteSkip(sessionId, turnSeq, 'new-activity-after-completed', { trigger });
      return;
    }
    const stop = store.readStop();
    if (stop !== null) {
      noteSkip(sessionId, turnSeq, `stop:${stop.reason}`, { trigger });
      journal({
        phase: 'candidate-stopped',
        windowId: sessionId,
        turnSeq,
        reason: stop.reason,
        actor: stop.actor,
      });
      return;
    }
    const status = runState.agentStatus;
    if (status !== 'idle') {
      noteSkip(sessionId, turnSeq, status === 'running' ? 'still-running' : 'status-unknown', { trigger });
      return;
    }
    if (runState.inboxBusy === null) {
      noteSkip(sessionId, turnSeq, 'inbox-unavailable', { trigger });
      return;
    }
    if (runState.inboxBusy === true) {
      noteSkip(sessionId, turnSeq, 'inbox-not-empty', { trigger });
      return;
    }
    if (pendingQuestions(sessionId, agent)) {
      noteSkip(sessionId, turnSeq, 'pending-questions', { trigger });
      return;
    }
    const eligibility = resolveEmployeeWindow(sessionId);
    if (eligibility.ok !== true) {
      noteSkip(sessionId, turnSeq, eligibility.reason, { trigger });
      return;
    }
    const seal = store.readSeal(eligibility.stageId, sessionId);
    if (seal === null || seal.schema !== SEAL_SCHEMA) {
      noteSkip(sessionId, turnSeq, 'no-sealed-spec', { trigger, stageId: eligibility.stageId });
      notifySkip(sessionId, turnSeq, 'no-sealed-spec', { stageId: eligibility.stageId, root: eligibility.root, ledgerFile: eligibility.ledgerFile });
      return;
    }
    if (seal.windowId !== sessionId || seal.stageId !== eligibility.stageId || !samePath(seal.root, eligibility.root)) {
      noteSkip(sessionId, turnSeq, 'seal-identity-mismatch', { trigger, stageId: eligibility.stageId });
      notifySkip(sessionId, turnSeq, 'seal-identity-mismatch', {
        stageId: eligibility.stageId, root: eligibility.root, ledgerFile: eligibility.ledgerFile,
        detail: `封存 stageId=${seal.stageId} windowId=${seal.windowId} root=${seal.root}`,
      });
      return;
    }
    let specSha;
    try {
      const normalized = kernel.validateV2Spec(seal.spec);
      specSha = kernel.normalizedSpecSha256(normalized);
    } catch (error) {
      noteSkip(sessionId, turnSeq, 'seal-spec-invalid', { trigger, stageId: eligibility.stageId, error: error?.message ?? String(error) });
      notifySkip(sessionId, turnSeq, 'seal-spec-invalid', {
        stageId: eligibility.stageId, root: eligibility.root, ledgerFile: eligibility.ledgerFile,
        error: error?.message ?? String(error),
      });
      return;
    }
    if (specSha !== seal.specSha256) {
      noteSkip(sessionId, turnSeq, 'seal-spec-mismatch', { trigger, stageId: eligibility.stageId });
      notifySkip(sessionId, turnSeq, 'seal-spec-mismatch', {
        stageId: eligibility.stageId, root: eligibility.root, ledgerFile: eligibility.ledgerFile,
        detail: `封存 specSha=${seal.specSha256} 现算=${specSha}`,
      });
      return;
    }
    const runId = kernel.computeRunId({
      stageId: eligibility.stageId,
      windowId: sessionId,
      turnSeq,
      specSha256: seal.specSha256,
    });
    // 同 runId 重放 / 重复 idle / 进程内重入：已有记录就跳过（终态不重复执行，也不覆盖）。
    if (activeRuns.has(runId) || queue.includes(runId) || store.readState(runId) !== null) {
      noteSkip(sessionId, turnSeq, 'duplicate-run', { trigger, runId });
      return;
    }
    // 新 completed 到来前若旧候选仍在途（例如漏了 running 事件），旧候选标 superseded，不抢跑。
    supersedeSession(sessionId, 'newer-completed', runId);
    const now = at();
    const state = {
      schema: STATE_SCHEMA,
      runId,
      mode: cfg.mode === 'enforce' ? 'enforce' : 'shadow',
      stageId: eligibility.stageId,
      stageName: eligibility.stageName,
      projectName: eligibility.projectName,
      root: eligibility.root,
      ledgerFile: eligibility.ledgerFile,
      windowId: sessionId,
      turnSeq,
      turnNo: runState.turnNo ?? null,
      specSha: seal.specSha256,
      baselineSha: seal.baselineManifestSha256,
      storeDir: seal.storeDir,
      orderPath: seal.orderPath ?? null,
      title: seal.title ?? null,
      phase: 'queued',
      prevPhase: null,
      attempt: 0,
      attempts: [],
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
      evidenceHash: null,
      evidenceDir: null,
      manifestSha256: null,
      resultSha256: null,
      receiptJsonPath: null,
      receiptMdPath: null,
      receiptJsonSha256: null,
      receiptMdSha256: null,
      wouldVerdict: null,
      machineSuggestion: null,
      summary: null,
      manualChecks: [],
      unresolved: [],
      integrityOk: null,
      error: null,
      cancelled: null,
      superseded: null,
      notify: null,
      auto: null,
      acceptanceSummary: null,
      sealRulesRevision: typeof seal.rulesRevision === 'string' ? seal.rulesRevision : null,
      stageRound: Number.isInteger(eligibility.round) ? eligibility.round : 0,
      stagePendingByIdle: eligibility.pendingByIdle === true,
    };
    store.writeState(state);
    journal({
      phase: 'candidate-accepted',
      prevPhase: null,
      runId,
      stageId: state.stageId,
      windowId: sessionId,
      turnSeq,
      specSha: state.specSha,
      baselineSha: state.baselineSha,
      attempt: 0,
      reason: trigger,
    });
    enqueue(runId);
  }

  function observeAgentStatus(payload) {
    if (closed) return;
    try {
      const agent = payload?.agent;
      const status = payload?.status;
      const sessionId = typeof agent?.session?.id === 'string'
        ? agent.session.id
        : (typeof agent?.id === 'string' ? agent.id : '');
      if (sessionId === '' || typeof status !== 'string') return;
      const s = sessionState(sessionId);
      s.agent = agent;
      s.status = status;
      runEnd.agentStatus({ sessionId, status });
      if (status === 'running') {
        cancelTimer(s);
        supersedeSession(sessionId, 'new-running');
        return;
      }
      if (status !== 'idle') return;
      const runState = runEnd.stateOf({ sessionId, agent });
      if (runState.lastTurnEnd === null) return;
      const cls = classifyTurnEnd(runState.lastTurnEnd.reason);
      if (cls.candidate !== true) {
        noteSkip(sessionId, runState.turnSeq, cls.code, { trigger: 'agent/status' });
        return;
      }
      scheduleEvaluation(sessionId, 'agent/status');
    } catch (error) {
      journal({ phase: 'engine-error', reason: 'agent-status-error', error: error?.message ?? String(error) });
    }
  }

  function observeSessionEvent(session, event) {
    if (closed) return;
    try {
      const sessionId = typeof session?.id === 'string' ? session.id : '';
      if (sessionId === '' || event === null || typeof event !== 'object') return;
      if (typeof event.seq !== 'number' || typeof event.type !== 'string') return;
      const s = sessionState(sessionId);
      if (event.seq > s.lastEventSeq) s.lastEventSeq = event.seq;
      const data = event.data !== null && typeof event.data === 'object' ? event.data : {};
      runEnd.sessionEvent({ sessionId, seq: event.seq, type: event.type, data });
      if (event.type === 'turn/start') {
        s.lastTurnStartSeq = event.seq;
        cancelTimer(s);
        supersedeSession(sessionId, 'new-turn');
        return;
      }
      if (event.type === 'turn/end') {
        const reason = data.reason !== undefined ? data.reason : { kind: 'unknown' };
        s.lastTurnEnd = { seq: event.seq, turn: data.turn ?? null, reason };
        s.postEndActivity = false;
        const cls = classifyTurnEnd(reason);
        journal({
          phase: 'event',
          event: 'turn/end',
          windowId: sessionId,
          turnSeq: event.seq,
          reason: cls.code,
        });
        if (cls.candidate !== true) {
          cancelTimer(s);
          noteSkip(sessionId, event.seq, cls.code, { trigger: 'turn/end' });
          return;
        }
        if (s.status === 'idle' || (s.agent !== null && s.agent?.status === 'idle')) {
          scheduleEvaluation(sessionId, 'turn/end');
        }
        return;
      }
      // 以下事件都发生在 turn 内；若出现在最后 completed 之后则是新消息/新活动。
      if (s.lastTurnEnd !== null && event.seq > s.lastTurnEnd.seq && s.postEndActivity !== true) {
        s.postEndActivity = true;
        cancelTimer(s);
        supersedeSession(sessionId, 'new-message');
      }
      const callId = typeof data.callId === 'string' ? data.callId
        : (typeof data.id === 'string' ? data.id : null);
      if (event.type === 'tool/call') {
        const name = String(data.name ?? data.tool ?? data.toolName ?? '');
        if (callId !== null && /ask_user_question|user.?questions|ask/iu.test(name)) s.pendingTools.add(callId);
      } else if (event.type === 'tool/result') {
        if (callId !== null && s.pendingTools.has(callId)) {
          s.pendingTools.delete(callId);
          let serialized = '';
          try { serialized = JSON.stringify(data); } catch { serialized = ''; }
          if (/"pending"\s*:\s*true/u.test(serialized)) s.continuedQuestions.add(callId);
        }
      } else if (event.type === 'approval/asked') {
        if (callId !== null) s.pendingApprovals.add(callId);
      } else if (event.type === 'approval/decided') {
        if (callId !== null) s.pendingApprovals.delete(callId);
      } else if (event.type === 'user/message') {
        const replyCall = data?.source?.callId;
        if (typeof replyCall === 'string') {
          s.continuedQuestions.delete(replyCall);
          s.pendingApprovals.delete(replyCall);
        }
      }
    } catch (error) {
      journal({ phase: 'engine-error', reason: 'session-event-error', error: error?.message ?? String(error) });
    }
  }

  async function recover() {
    if (recoverPromise !== null) return recoverPromise;
    recoverPromise = (async () => {
      const summary = { enabled: true, total: 0, finalized: 0, requeued: 0, inconclusive: 0, cancelled: 0, skipped: 0, handles: [] };
      let states = [];
      try { states = store.listStates(); } catch { states = []; }
      for (const state of states) {
        if (closed) break;
        if (state === null || typeof state.runId !== 'string') continue;
        summary.total += 1;
        if (state.mode === 'enforce' && autoController !== null && (state.auto || (state.receiptJsonPath && state.evidenceDir))) {
          if (autoController.isSettled(state)) {
            summary.skipped += 1;
            summary.handles.push({ runId: state.runId, action: 'auto-settled', phase: state.phase });
            continue;
          }
          try {
            await autoController.handle(state);
            const latest = store.readState(state.runId) ?? state;
            summary.handles.push({ runId: state.runId, action: 'auto-resumed', phase: latest.phase, autoStatus: latest.auto?.status ?? null });
          } catch (error) {
            journal({ phase: 'auto-recovery-error', runId: state.runId, reason: 'recover-error', error: error?.message ?? String(error) });
          }
          continue;
        }
        if (TERMINAL_PHASES.has(state.phase)) {
          summary.skipped += 1;
          continue;
        }
        const seal = store.readSeal(state.stageId, state.windowId);
        if (seal === null || seal.schema !== SEAL_SCHEMA || seal.specSha256 !== state.specSha) {
          await markInconclusive(state, { code: 'SEAL_MISSING', message: '重启对账：找不到与状态一致的封存记录' });
          summary.inconclusive += 1;
          summary.handles.push({ runId: state.runId, action: 'inconclusive', reason: 'SEAL_MISSING' });
          continue;
        }
        const stop = store.readStop();
        if (stop !== null) {
          markCancelled(state, stop, 'recovery');
          summary.cancelled += 1;
          summary.handles.push({ runId: state.runId, action: 'cancelled', reason: stop.reason });
          continue;
        }
        const attemptNo = Number.isInteger(state.attempt) && state.attempt > 0 ? state.attempt : 0;
        const attemptDir = attemptNo > 0 ? path.join(seal.storeDir, 'runs', state.runId, `attempt-${attemptNo}`) : null;
        let finalized = false;
        if (attemptDir !== null && (state.phase === 'running' || state.phase === 'evidence_ready')) {
          try {
            const ok = await finalizeExisting(state, seal, attemptDir, attemptNo, null);
            if (ok) {
              finalized = true;
              summary.finalized += 1;
              summary.handles.push({ runId: state.runId, action: 'finalized', attempt: attemptNo, phase: state.phase });
              journal({
                phase: 'recovered-finalized',
                prevPhase: 'evidence_ready',
                runId: state.runId,
                stageId: state.stageId,
                windowId: state.windowId,
                turnSeq: state.turnSeq,
                specSha: state.specSha,
                baselineSha: state.baselineSha,
                attempt: attemptNo,
                evidenceHash: state.evidenceHash,
                reason: state.wouldVerdict ?? state.phase,
              });
            }
          } catch (error) {
            state.error = { code: error?.code || 'RECOVERY_VERIFY_FAILED', message: error?.message || String(error) };
            state.updatedAt = at();
            journal({
              phase: 'recovery-verify-failed',
              prevPhase: state.phase,
              runId: state.runId,
              stageId: state.stageId,
              windowId: state.windowId,
              turnSeq: state.turnSeq,
              specSha: state.specSha,
              baselineSha: state.baselineSha,
              attempt: attemptNo,
              error: state.error.message,
            });
          }
        }
        if (finalized) continue;
        const nextAttempt = attemptNo + 1;
        if (nextAttempt <= cfg.maxAttempts && !closed) {
          const prev = state.phase;
          state.phase = 'queued';
          state.prevPhase = prev;
          state.error = state.error ?? { code: 'INTERRUPTED', message: '重启对账：未找到可复验证据，转新 attempt 有限重跑' };
          try { saveState(state); } catch { /* ignore */ }
          journal({
            phase: 'recovered-requeue',
            prevPhase: prev,
            runId: state.runId,
            stageId: state.stageId,
            windowId: state.windowId,
            turnSeq: state.turnSeq,
            specSha: state.specSha,
            baselineSha: state.baselineSha,
            attempt: attemptNo,
            reason: 'recovery-requeue',
            error: state.error.message,
          });
          enqueue(state.runId);
          summary.requeued += 1;
          summary.handles.push({ runId: state.runId, action: 'requeued', nextAttempt });
        } else {
          await markInconclusive(state, { code: 'ATTEMPTS_EXHAUSTED', message: `重启对账：已尝试 ${attemptNo} 次（上限 ${cfg.maxAttempts}）且无可复验证据` });
          summary.inconclusive += 1;
          summary.handles.push({ runId: state.runId, action: 'inconclusive', reason: 'ATTEMPTS_EXHAUSTED' });
        }
      }
      return summary;
    })();
    return recoverPromise;
  }

  async function whenSettled({ timeoutMs = 20000 } = {}) {
    const start = Date.now();
    for (;;) {
      const busy = queue.length > 0 || pumpingPromise !== null || activeRuns.size > 0
        || [...sessions.values()].some(s => s.timer !== null);
      if (!busy) return true;
      if (Date.now() - start > timeoutMs) throw new Error('影子验收引擎等待超时');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  function close() {
    closed = true;
    for (const s of sessions.values()) cancelTimer(s);
    for (const [runId, control] of runControls.entries()) {
      if (control.stopInfo === null) control.stopInfo = { actor: 'engine-close', reason: 'acceptance shadow engine closed' };
      if (!control.controller.signal.aborted) control.controller.abort({ code: 'CANCELLED', message: 'engine closed' });
      runSupersedeReasons.delete(runId);
    }
  }

  return {
    enabled: true,
    config: cfg,
    paths,
    store,
    beforeDeliver,
    observeAgentStatus,
    observeSessionEvent,
    recover,
    whenSettled,
    close,
  };
}
