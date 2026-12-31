#!/usr/bin/env node
/**
 * P22 发单原料：按目标 id 从统一现状（project-state 接口 + 现状生成器）现算的只读裁剪视图。
 *
 * 用法（cwd 工程根）：
 *   node 成品\dsh-command-deck\lib\common\发单原料.mjs --目标 goal-xxxxxxxxxxxx
 * 可选：--根 <工程根>（缺省 cwd）；--账本 <账本目录>（缺省 <工程根>\账本）。
 *
 * 不变量：
 * - 只读：不写账本/目标/要求/挂账/发单，不占号，不新增真相源，不调模型；
 * - stdout 只输出原料文本（≤1500 字符）；错误写 stderr 并非 0 退出，不输出半截原料；
 * - 同输入重复生成逐字节一致：快照时间取现状数据里的时间值，输入哈希取现状 inputs.hash，不取墙上时钟；
 * - 超出 1500 字符按「目标口径 > 适用要求 > 相关事实 > 执行约束（索引）」的保留优先级确定性裁剪，
 *   每组保留总数与来源指针（账本\要求.json / 账本\挂账.json / 账本\决策.json / 证据路径）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureState, nonEmpty } from './project-state.js';
import { evaluateRequirements } from '../switch/requirements-section.js';

export const DISPATCH_MATERIAL_MAX_CHARS = 1500;
export const DISPATCH_MATERIAL_HEADER = '发单原料';

function charCount(text) {
  return Array.from(String(text)).length;
}

function oneLine(value, max = 0) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (max > 0) {
    const chars = Array.from(text);
    if (chars.length > max) return `${chars.slice(0, max).join('')}…`;
  }
  return text;
}

function parseArgs(argv) {
  const args = { goalId: '', root: '', ledgerDir: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--目标' || arg === '--goal') {
      args.goalId = argv[++i] ?? '';
    } else if (arg.startsWith('--目标=')) {
      args.goalId = arg.slice('--目标='.length);
    } else if (arg.startsWith('--goal=')) {
      args.goalId = arg.slice('--goal='.length);
    } else if (arg === '--根' || arg === '--root') {
      args.root = argv[++i] ?? '';
    } else if (arg.startsWith('--根=')) {
      args.root = arg.slice('--根='.length);
    } else if (arg.startsWith('--root=')) {
      args.root = arg.slice('--root='.length);
    } else if (arg === '--账本' || arg === '--ledger') {
      args.ledgerDir = argv[++i] ?? '';
    } else if (arg.startsWith('--账本=')) {
      args.ledgerDir = arg.slice('--账本='.length);
    } else if (arg === '--帮助' || arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '') {
      continue;
    } else {
      args.unknown = arg;
      break;
    }
  }
  return args;
}

function pluginRootOfThisFile() {
  // <plugin>/lib/common/发单原料.mjs → <plugin>
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** 统一现状生成器路径：优先工程自己的 账本\现状生成.py，其次插件所在开发树/安装树里的同一生成器。 */
function resolveStateGenerator(ledgerDir) {
  const pluginRoot = pluginRootOfThisFile();
  const candidates = [
    path.join(ledgerDir, '现状生成.py'),
    path.join(ledgerDir, '交接包生成.py'),
    path.resolve(pluginRoot, '安装', '账本', '现状生成.py'),
    path.resolve(pluginRoot, '..', '..', '账本', '现状生成.py'),
  ];
  const usable = [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const base = path.basename(candidate);
    // 旧 交接包生成.py 不支持 --json 时不选它。
    if (base === '交接包生成.py' && fs.readFileSync(candidate, 'utf8').includes('--json') !== true) continue;
    usable.push(candidate);
  }
  return usable;
}

function goalMapOf(state) {
  const map = new Map();
  const add = (item, origin) => {
    if (item === null || typeof item !== 'object' || nonEmpty(item.id) === '') return;
    const id = nonEmpty(item.id);
    const prev = map.get(id);
    if (prev === undefined) {
      map.set(id, {
        raw: { ...item },
        origin,
        id,
        number: nonEmpty(item.number),
        title: nonEmpty(item.title) || nonEmpty(item.标题),
        acceptance: nonEmpty(item['验收口径']) || nonEmpty(item.acceptance),
        status: nonEmpty(item.status) || nonEmpty(item['状态']),
        parentId: nonEmpty(item.parentId) || nonEmpty(item['父目标id']) || nonEmpty(item.parent),
        stageIds: Array.isArray(item.stageIds) ? item.stageIds.filter(one => nonEmpty(one) !== '') : [],
      });
      return;
    }
    // 目标树（含 验收口径/source/status）与 goals.ordered（含 number/acceptance）互补合并。
    const next = prev;
    if (next.number === '') next.number = nonEmpty(item.number);
    if (next.title === '') next.title = nonEmpty(item.title) || nonEmpty(item.标题);
    if (next.acceptance === '') next.acceptance = nonEmpty(item['验收口径']) || nonEmpty(item.acceptance);
    if (next.status === '') next.status = nonEmpty(item.status) || nonEmpty(item['状态']);
    if (next.parentId === '') next.parentId = nonEmpty(item.parentId) || nonEmpty(item['父目标id']) || nonEmpty(item.parent);
    if (next.stageIds.length === 0 && Array.isArray(item.stageIds)) next.stageIds = item.stageIds.filter(one => nonEmpty(one) !== '');
    next.raw = { ...next.raw, ...item };
  };
  for (const item of Array.isArray(state?.goalTree?.goals) ? state.goalTree.goals : []) add(item, 'goalTree');
  for (const item of Array.isArray(state?.goals?.ordered) ? state.goals.ordered : []) add(item, 'goals.ordered');
  return map;
}

function snapshotTimeOf(state) {
  const times = [];
  for (const stage of Array.isArray(state?.stages?.items) ? state.stages.items : []) {
    for (const field of ['最近动作', '开窗时间', '收工时间', '验收时间', 'idleSince']) {
      if (typeof stage?.[field] === 'string' && stage[field].trim() !== '') times.push(stage[field].trim());
    }
  }
  for (const item of Array.isArray(state?.acceptance) ? state.acceptance : []) {
    if (typeof item?.at === 'string' && item.at.trim() !== '') times.push(item.at.trim());
  }
  for (const item of Array.isArray(state?.goalTree?.goals) ? state.goalTree.goals : []) {
    if (typeof item?.createdAt === 'string' && item.createdAt.trim() !== '') times.push(item.createdAt.trim());
  }
  const parsed = times
    .map(value => ({ value, ms: Date.parse(value) }))
    .filter(item => Number.isFinite(item.ms));
  if (parsed.length === 0) return times.length > 0 ? times.sort()[times.length - 1] : '未记录';
  parsed.sort((a, b) => (b.ms - a.ms) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  return parsed[0].value;
}

function inputHashOf(state) {
  return nonEmpty(state?.inputs?.hash) || nonEmpty(state?.inputHash);
}

function mentionToken(regex, text) {
  return regex.test(text);
}

function tokenRegex(token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:$|[^A-Za-z0-9])`, 'u');
}

function decisionMatches(decision, tokenMatchers) {
  // 完整文本比较（不截断）：结论 / 影响面 / 标题 / 来源。
  const fields = [decision?.结论, decision?.影响面, decision?.标题, decision?.来源]
    .map(value => String(value ?? ''))
    .join('\n');
  if (fields === '') return false;
  return tokenMatchers.some(regex => mentionToken(regex, fields));
}

function decisionNumber(id) {
  const match = /^D(\d+)$/u.exec(nonEmpty(id));
  return match === null ? 0 : Number(match[1]);
}

function buildModel({ state, goalId, allGoals }) {
  const goal = allGoals.get(goalId);
  const stageIds = [...new Set(goal.stageIds.map(one => nonEmpty(one)).filter(one => one !== ''))];
  const stageItems = Array.isArray(state?.stages?.items) ? state.stages.items : [];
  const relatedStages = stageItems.filter(stage => stageIds.includes(nonEmpty(stage?.id)));
  const activeStages = relatedStages.filter(stage => ['已发', '进行中', '待验收'].includes(nonEmpty(stage?.['状态'])));

  const parent = goal.parentId === '' ? null : (allGoals.get(goal.parentId) ?? { id: goal.parentId, title: '', number: '' });
  const activeChildren = [...allGoals.values()]
    .filter(item => item.parentId === goal.id && item.status === 'active');
  const constraints = [];
  if (parent !== null) {
    constraints.push(`父目标 ${parent.number === '' ? '' : `${parent.number} `}${parent.id}${parent.title === '' ? '' : `（${oneLine(parent.title, 40)}）`}`);
  }
  if (activeChildren.length > 0) {
    constraints.push(`进行中子目标 ${activeChildren.map(child => `${child.number === '' ? '' : `${child.number} `}${child.id}${child.title === '' ? '' : `（${oneLine(child.title, 40)}）`}`).join('、')}`);
  }

  const requirements = evaluateRequirements({
    requirements: state?.requirements?.items ?? state?.requirements?.effective ?? [],
    audience: '总控',
    context: { goalIds: [goalId], stageIds },
  });
  const applicableRequirements = (Array.isArray(requirements?.active) ? requirements.active : [])
    .filter(entry => entry.status === 'inject' && entry.inScope && entry.visibleTo.includes('总控'))
    .map(entry => ({ id: nonEmpty(entry.id), rule: oneLine(entry.shortRule) }));

  const debtsAll = Array.isArray(state?.debts?.items) ? state.debts.items : [];
  const openDebts = debtsAll.filter(item => item?.['状态'] === '未清'
    && (nonEmpty(item['关联目标']) === goalId || stageIds.includes(nonEmpty(item['关联环节'])) || stageIds.includes(nonEmpty(item['来源环节']))))
    .map(item => ({ id: nonEmpty(item['编号']), type: oneLine(item['类型']) || '未分类', title: oneLine(item['标题']) }));

  // 目标 G 编号与旧待处理 G# 同名，不能无歧义区分，故不作为匹配 token；
  // 决策相关性只认唯一标识：目标稳定 id（goal-…）与关联环节编号（P#），按完整 token 边界匹配。
  const tokens = [goalId, ...stageIds].map(value => oneLine(value)).filter(one => one !== '');
  const tokenMatchers = tokens.map(token => tokenRegex(token));
  const decisionItems = Array.isArray(state?.decisions?.items) ? state.decisions.items : [];
  const relatedDecisions = decisionItems
    .filter(item => decisionMatches(item, tokenMatchers))
    .map(item => ({ id: nonEmpty(item.id), excerpt: oneLine(item['结论'], 60) }))
    .sort((a, b) => (decisionNumber(b.id) - decisionNumber(a.id)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 3);

  const evidenceEntries = Array.isArray(state?.evidence?.entries) ? state.evidence.entries : [];
  const evidencePaths = [];
  const pushPath = (raw) => {
    const value = oneLine(raw);
    if (value === '' || evidencePaths.includes(value)) return;
    evidencePaths.push(value);
  };
  for (const entry of evidenceEntries) {
    if (!stageIds.includes(nonEmpty(entry?.stageId))) continue;
    pushPath(entry?.raw);
  }
  if (evidencePaths.length === 0) {
    for (const stage of relatedStages) {
      pushPath(stage?.['回执']);
      pushPath(stage?.['验收判定']);
    }
  }
  const recentEvidence = evidencePaths.slice(-4);

  return {
    goal,
    parent,
    activeChildren,
    constraints,
    stageIds,
    activeStages,
    requirements: applicableRequirements,
    openDebts,
    relatedDecisions,
    recentEvidence,
    snapshotTime: snapshotTimeOf(state),
    inputHash: inputHashOf(state),
  };
}

function renderMaterial(model, limits) {
  const { goal } = model;
  const lines = [];
  const numberPrefix = goal.number === '' ? '' : `${goal.number} `;
  lines.push(`【${DISPATCH_MATERIAL_HEADER}】${goal.id}`);
  lines.push(`快照：${model.snapshotTime}｜输入哈希：${model.inputHash === '' ? '未记录' : model.inputHash}`);
  lines.push(`【目标】${numberPrefix}${goal.title === '' ? '（无标题）' : goal.title}｜状态：${goal.status === '' ? '未记录' : goal.status}`);
  const acceptanceChars = Array.from(goal.acceptance === '' ? '无' : goal.acceptance);
  const acceptanceText = acceptanceChars.length > limits.acceptanceCap
    ? `${acceptanceChars.slice(0, Math.max(1, limits.acceptanceCap)).join('')}…`
    : acceptanceChars.join('');
  lines.push(`验收口径：${acceptanceText}`);
  lines.push(`目标约束：${model.constraints.length > 0 ? model.constraints.join('；') : '无'}`);

  const reqTotal = model.requirements.length;
  lines.push(`【适用要求】共${reqTotal}条（来源：账本\\要求.json）`);
  const reqShown = model.requirements.slice(0, limits.req);
  for (const item of reqShown) lines.push(`${item.id}｜${item.rule}`);
  if (limits.req < reqTotal) lines.push(`……另${reqTotal - limits.req}条未列（账本\\要求.json）`);

  lines.push('【相关事实】');
  const stageTotal = model.activeStages.length;
  const stageShown = model.activeStages.slice(0, limits.stages);
  if (stageTotal === 0) lines.push('环节：无');
  else if (limits.stages === 0) lines.push(`环节：……另${stageTotal}条未列（账本\\账本.json）`);
  else {
    const body = stageShown.map(stage => `${nonEmpty(stage.id)}（${nonEmpty(stage['状态'])}）`).join('；');
    lines.push(`环节：${body}${limits.stages < stageTotal ? `；……另${stageTotal - limits.stages}条未列（账本\\账本.json）` : ''}`);
  }
  const debtTotal = model.openDebts.length;
  const debtShown = model.openDebts.slice(0, limits.debts);
  if (debtTotal === 0) lines.push('待处理：无');
  else if (limits.debts === 0) lines.push(`待处理：……另${debtTotal}条未列（账本\\挂账.json）`);
  else {
    const body = debtShown.map(item => `${item.id}｜${item.type}｜${item.title}`).join('；');
    lines.push(`待处理：${body}${limits.debts < debtTotal ? `；……另${debtTotal - limits.debts}条未列（账本\\挂账.json）` : ''}`);
  }
  const decisionTotal = model.relatedDecisions.length;
  if (decisionTotal === 0) lines.push('决策：无');
  else if (limits.decisions === 0) lines.push(`决策：……另${decisionTotal}条未列（账本\\决策.json）`);
  else {
    const shown = model.relatedDecisions.slice(0, limits.decisions);
    const body = shown.map(item => `${item.id}｜${item.excerpt}`).join('；');
    lines.push(`决策：${body}${limits.decisions < decisionTotal ? `；……另${decisionTotal - limits.decisions}条未列（账本\\决策.json）` : ''}`);
  }
  const evidenceTotal = model.recentEvidence.length;
  if (evidenceTotal === 0) lines.push('证据：无');
  else if (limits.evidence === 0) lines.push(`证据：……另${evidenceTotal}条未列（总控\\发单、员工资料\\回执、总控\\回执）`);
  else {
    const shown = model.recentEvidence.slice(0, limits.evidence);
    lines.push(`证据：${shown.join('；')}${limits.evidence < evidenceTotal ? `；……另${evidenceTotal - limits.evidence}条未列` : ''}`);
  }

  if (limits.execFull) {
    lines.push('【执行约束】');
    lines.push('- 六字段/发单规则：lib\\switch\\settings-section.js、lib\\dispatch\\flow.js、AGENTS.md');
    lines.push('- 只读探查模板：lib\\dispatch\\只读探查发单模板.md');
    lines.push('- dsh-checks 预检：dispatch kind:new 内置预检（lib\\dispatch\\index.js、lib\\acceptance\\shadow-engine.mjs）；发单带 v2 dsh-checks 块；integrity 字段 protect/deliverables/exclude（lib\\acceptance\\v2\\validate.mjs）');
  } else {
    lines.push('【执行约束】六字段/发单规则 lib\\switch\\settings-section.js、lib\\dispatch\\flow.js、AGENTS.md；只读探查模板 lib\\dispatch\\只读探查发单模板.md；dsh-checks 预检 dispatch kind:new（lib\\dispatch\\index.js）、v2 块与 integrity protect/deliverables/exclude（lib\\acceptance\\v2\\validate.mjs）');
  }
  return lines.join('\n');
}

/**
 * 由统一现状或给定 state 生成发单原料。
 * @returns {{ok:true, text:string, chars:number, goalId:string, snapshotTime:string, inputHash:string}|{ok:false, error:{code:string,message:string}}}
 */
export function buildDispatchMaterial({ root = process.cwd(), goalId = '', state = null, ledgerDir = '', generatorPath = '' } = {}) {
  const goal = nonEmpty(goalId);
  if (goal === '') return { ok: false, error: { code: 'goal_required', message: '缺少 --目标 <目标id>（形如 goal-…）。' } };
  const rootAbs = path.resolve(nonEmpty(root) || process.cwd());
  const ledgerDirAbs = path.resolve(nonEmpty(ledgerDir) || path.join(rootAbs, '账本'));
  let current = state;
  if (current === null || typeof current !== 'object') {
    const candidates = resolveStateGenerator(ledgerDirAbs);
    const chosen = nonEmpty(generatorPath) || candidates[0] || '';
    const ensured = ensureState({
      ledgerDir: ledgerDirAbs,
      root: rootAbs,
      allowRefresh: true,
      ...(chosen === '' ? {} : { generatorPath: chosen }),
      cwd: rootAbs,
      timeoutMs: 30000,
    });
    if (ensured.ok !== true) {
      return { ok: false, error: { code: 'state_unavailable', message: `读不到统一现状：${nonEmpty(ensured.reason) || '现状不可用'}` } };
    }
    current = ensured.state;
  }
  const allGoals = goalMapOf(current);
  if (!allGoals.has(goal)) {
    return { ok: false, error: { code: 'goal_not_found', message: `目标不存在：${goal}（账本\\目标树.json）` } };
  }
  const model = buildModel({ state: current, goalId: goal, allGoals });
  const maxChars = DISPATCH_MATERIAL_MAX_CHARS;
  const limits = {
    execFull: true,
    evidence: model.recentEvidence.length,
    decisions: model.relatedDecisions.length,
    debts: model.openDebts.length,
    stages: model.activeStages.length,
    req: model.requirements.length,
    acceptanceCap: 400,
  };
  let text = renderMaterial(model, limits);
  const fits = value => charCount(value) <= maxChars;
  // 删减顺序（保留优先级）：目标口径 > 适用要求 > 相关事实 > 执行约束（索引）。
  // 超预算时先压缩执行约束，再依次裁证据、决策、待处理、环节，再裁适用要求，最后才截短目标验收口径。
  while (!fits(text)) {
    if (limits.execFull) { limits.execFull = false; text = renderMaterial(model, limits); continue; }
    if (limits.evidence > 0) { limits.evidence -= 1; text = renderMaterial(model, limits); continue; }
    if (limits.decisions > 0) { limits.decisions -= 1; text = renderMaterial(model, limits); continue; }
    if (limits.debts > 0) { limits.debts -= 1; text = renderMaterial(model, limits); continue; }
    if (limits.stages > 0) { limits.stages -= 1; text = renderMaterial(model, limits); continue; }
    if (limits.req > 0) { limits.req -= 1; text = renderMaterial(model, limits); continue; }
    if (limits.acceptanceCap > 1) {
      limits.acceptanceCap = Math.max(1, Math.floor(limits.acceptanceCap / 2));
      text = renderMaterial(model, limits);
      continue;
    }
    break;
  }
  if (!fits(text)) {
    return { ok: false, error: { code: 'budget_exceeded', message: `发单原料仍超过 ${maxChars} 字符，无法在不丢必需组的情况下裁剪。` } };
  }
  return {
    ok: true,
    text,
    chars: charCount(text),
    goalId: goal,
    snapshotTime: model.snapshotTime,
    inputHash: model.inputHash,
  };
}

function isMainModule() {
  if (typeof process.argv[1] !== 'string' || process.argv[1] === '') return false;
  try {
    return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help === true) {
    process.stdout.write('用法：node 发单原料.mjs --目标 <goal-…> [--根 <工程根>] [--账本 <账本目录>]\n');
    return 0;
  }
  if (args.unknown !== undefined) {
    process.stderr.write(`错误：不认识的参数 ${args.unknown}。用法：--目标 <goal-…> [--根 <工程根>] [--账本 <账本目录>]\n`);
    return 2;
  }
  if (nonEmpty(args.goalId) === '') {
    process.stderr.write('错误：缺少 --目标 <goal-…>。用法：node 发单原料.mjs --目标 <goal-…> [--根 <工程根>]\n');
    return 2;
  }
  const result = buildDispatchMaterial({
    root: nonEmpty(args.root) || process.cwd(),
    ledgerDir: nonEmpty(args.ledgerDir),
    goalId: args.goalId,
  });
  if (result.ok !== true) {
    process.stderr.write(`错误：${result.error.message}\n`);
    return result.error.code === 'state_unavailable' ? 1 : 2;
  }
  process.stdout.write(`${result.text}\n`);
  return 0;
}

if (isMainModule()) {
  process.exitCode = main();
}
