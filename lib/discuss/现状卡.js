/**
 * @local/dsh-discuss/现状卡 — 商讨窗随启《项目现状卡》。
 *
 * P300：现状数据只经共享状态接口（`交接包生成.py --json` → `现状生成.py`，不写盘）取结构化 state，
 * 由本模块按字段裁剪渲染；不再读取或解析 `接班卡.md` 的 Markdown 标题/项目符号/字段顺序。
 * 因此改接班卡文案或字段顺序不影响商讨卡输出。
 *
 * 每次新商讨窗开窗前，按该窗 cwd 最长前缀命中登记表里的本项目；只读本项目正式账本，
 * 整卡含固定标识 ≤ 4,000 个 Unicode 字符，超限时按优先级整行移除并显式提示。
 * 本模块只读登记表、项目账本与可选适配记录，不调用模型、不联网、不起后台任务，不写账本或工程目录；
 * 异常一律降级成「项目现状卡未生成：<短原因>」，绝不向开窗流程抛错。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CARD_MARKER, CARD_SOURCE_KIND, dshHome } from './guard.js';
import {
  ADAPTER_FILE_NAME,
  adapterStatusLine,
  readAdapterFile,
  readPluginContract,
} from '../switch/plugin-contract.js';
import { runGeneratorState } from '../common/project-state.js';

export { CARD_MARKER, CARD_SOURCE_KIND };

/** 未生成时的固定前缀。 */
export const FAIL_PREFIX = '项目现状卡未生成：';

/** 整卡硬上限（Unicode 字符，按码点计，与 Python len 同口径）。 */
export const CARD_LIMIT = 4000;

/** 截短提示。 */
export const TRUNCATION_NOTE = '〔已截短：为守住 4000 字上限，部分较早或较低优先级的整行材料未列入；主线、当前停点与待办仍优先保留。〕';

const RUNNING = Object.freeze(['已发', '进行中']);
const ACCEPTED = Object.freeze({ pass: '通过', conditional: '有条件放行', reject: '打回' });
const CHARS = (value) => Array.from(value).length;

function clean(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clipChars(value, max) {
  const chars = Array.from(clean(value));
  if (chars.length <= max) return chars.join('');
  if (max <= 1) return '…';
  return `${chars.slice(0, max - 1).join('')}…`;
}

function clipMarked(value, max) {
  const chars = Array.from(clean(value));
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…（已截短）`;
}

function shortReason(error) {
  const raw = clean(error instanceof Error ? error.message : String(error ?? '未知原因'));
  return clipChars(raw || '未知原因', 180);
}

function messageOf(error) {
  return shortReason(error);
}

/** 项目登记表缺省位置：环境变量指定优先，其次 DSH_HOME。 */
export function defaultRegistryFile(env = process.env) {
  const explicit = clean(env?.DSH_PROJECT_REGISTRY);
  return explicit !== '' ? path.resolve(explicit) : path.join(dshHome(), 'storages', '指挥项目.json');
}

function resolveRegistryFile(options) {
  const configured = clean(options?.registryFile);
  return configured !== '' ? path.resolve(configured) : defaultRegistryFile();
}

function readJsonFile(file, label) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
  } catch (error) {
    throw new Error(`${label}读不了：${messageOf(error)}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label}不是合法 JSON：${messageOf(error)}`);
  }
}

/**
 * 按 cwd 最长前缀命中登记项目。只做路径比较，不读取任何项目文件。
 * @returns {{ok:true, project:object}|{ok:false, error:string}}
 */
export function matchProject(registry, cwd) {
  if (!isRecord(registry) || !Array.isArray(registry['项目'])) {
    return { ok: false, error: '登记表结构不对' };
  }
  const rawCwd = clean(cwd);
  if (rawCwd === '') return { ok: false, error: '新窗没有工作目录' };
  const caseFold = process.platform === 'win32' ? value => value.toLowerCase() : value => value;
  const target = caseFold(path.resolve(rawCwd));
  let best = null;
  registry['项目'].forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const rawRoot = clean(entry['根']);
    if (rawRoot === '') return;
    const root = path.resolve(rawRoot);
    const foldedRoot = caseFold(root);
    const inside = target === foldedRoot
      || target.startsWith(foldedRoot.endsWith(path.sep) ? foldedRoot : `${foldedRoot}${path.sep}`);
    if (!inside) return;
    if (best === null || foldedRoot.length > best.foldedLength) {
      const rawLedger = clean(entry['账本']);
      best = {
        foldedLength: foldedRoot.length,
        project: {
          name: clean(entry['名']) || path.basename(root) || '项目',
          root,
          ledger: rawLedger === '' ? path.join(root, '账本', '账本.json') : path.resolve(rawLedger),
          index,
        },
      };
    }
  });
  if (best === null) return { ok: false, error: `工作目录未登记：${clipChars(rawCwd, 100)}` };
  return { ok: true, project: best.project };
}

/** 状态 coreLines 里的路径占位符 → 实际绝对路径（只用本工程已知位置，状态本身不含本机绝对路径）。 */
function renderCoreLines(coreLines, ledgerDir, root) {
  const replacement = {
    '@@ROOT@@': root,
    '@@LEDGER@@': path.join(ledgerDir, '账本.json'),
    '@@DEBTS@@': path.join(ledgerDir, '挂账.json'),
    '@@DECISIONS@@': path.join(ledgerDir, '决策.json'),
    '@@REQUIREMENTS@@': path.join(ledgerDir, '要求.json'),
    '@@GOALS@@': path.join(ledgerDir, '目标树.json'),
    '@@BRIEF@@': path.join(ledgerDir, '简报.md'),
    '@@INDEX@@': path.join(ledgerDir, '索引', '01_总览.md'),
    '@@DETAIL@@': path.join(ledgerDir, '交接包.md'),
  };
  return coreLines.map((line) => {
    let out = String(line);
    for (const [token, value] of Object.entries(replacement)) out = out.split(token).join(value);
    return out;
  });
}

function statusLabelOf(stage) {
  return clean(stage['状态']) || '状态没写';
}

function stageLabelOf(stage, withState) {
  const ident = clean(stage.id) || '无编号';
  const name = clean(stage['名称']);
  let label = name === '' ? ident : `${ident} ${name}`;
  if (withState) label = `${label} · ${statusLabelOf(stage)}`;
  return label;
}

function joinStagesOf(stages, withState) {
  return stages.map(stage => stageLabelOf(stage, withState)).join('、');
}

function stageWindowLabel(stage) {
  const ident = clean(stage.id) || '无编号';
  const name = clipChars(clean(stage['名称']) || '没写名称', 40);
  const status = clipChars(clean(stage['状态']) || '状态没写', 18);
  const window = clean(stage['员工窗口']);
  return `${ident} ${name}（${status}；员工窗口：${window === '' ? '未登记' : clipChars(window, 80)}）`;
}

function stageFieldOf(label, stages) {
  if (stages.length === 0) return `${label}：无`;
  const limit = 3;
  const shown = stages.slice(0, limit).map(stageWindowLabel).join('；');
  return `${label}：${shown}${stages.length > limit ? `；…另有 ${stages.length - limit} 个（已截短）` : ''}`;
}

function activeGoalStatusTextOf(goalsState) {
  const active = (Array.isArray(goalsState?.ordered) ? goalsState.ordered : [])
    .filter(goal => isRecord(goal) && goal.status === 'active');
  if (active.length === 0) return '无';
  return active.map((goal) => {
    const acceptance = clean(goal.acceptance) || '未写';
    return `${clean(goal.number)} ${clean(goal.title)}（验收口径：${acceptance}）`;
  }).join('；');
}

function openDebtStatusTextOf(state) {
  const open = (Array.isArray(state?.debts?.items) ? state.debts.items : [])
    .filter(item => isRecord(item) && clean(item['状态']) === '未清');
  if (open.length === 0) return '0 笔';
  const labels = new Map();
  for (const goal of (Array.isArray(state?.goals?.ordered) ? state.goals.ordered : [])) {
    if (!isRecord(goal)) continue;
    labels.set(clean(goal.id), `${clean(goal.number)} ${clean(goal.title)}`);
  }
  const order = [];
  const groups = new Map();
  for (const item of open) {
    const target = clean(item['关联目标']);
    const key = labels.has(target) ? target : '';
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    groups.get(key).push(item);
  }
  const parts = order.map((key) => {
    const items = groups.get(key);
    const label = key === '' ? '未归属' : labels.get(key);
    const codes = items.map(item => clean(item['编号']) || '无编号');
    return `${label}：${codes.join('、')}`;
  });
  return `${open.length} 笔（${parts.join('；')}）`;
}

function statusFieldsOfState(state) {
  const stages = Array.isArray(state?.stages?.items) ? state.stages.items.filter(isRecord) : [];
  const running = stages.filter(stage => RUNNING.includes(clean(stage['状态'])));
  const waiting = stages.filter(stage => clean(stage['状态']) === '待验收');
  const fields = [
    ['在跑', joinStagesOf(running, true)],
    ['待验收', joinStagesOf(waiting, false)],
    ['未清待处理', openDebtStatusTextOf(state)],
    ['进行中目标', activeGoalStatusTextOf(state.goals)],
  ];
  return fields.map(([label, value]) => `${label}：${value === '' ? '无' : clipChars(value, 120)}`).join('；');
}

function parseJsonLinesText(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    try {
      const value = JSON.parse(line);
      if (isRecord(value)) rows.push(value);
    } catch {
      // 坏行跳过
    }
  }
  return rows;
}

function eventRowsOf(explicitRows, stateInfo, file) {
  if (Array.isArray(explicitRows)) return explicitRows.filter(isRecord);
  if (Array.isArray(stateInfo?.items)) return stateInfo.items.filter(isRecord);
  const source = clean(file);
  if (source !== '') {
    try {
      return parseJsonLinesText(fs.readFileSync(source, 'utf8'));
    } catch {
      return [];
    }
  }
  return [];
}

/** 事件行 → 会话最后时刻（只认最近 24 小时、同项目；与看板 recentIdleMap/effectiveIdleMap 同口径）。 */
function eventTimeMapOf(rows, projectName, nowMs) {
  const map = new Map();
  const floor = nowMs - 24 * 60 * 60 * 1000;
  for (const row of rows) {
    const project = clean(row.project);
    if (project !== '' && project !== projectName) continue;
    const at = clean(row.at);
    const timestamp = Date.parse(at);
    if (at === '' || Number.isNaN(timestamp) || timestamp < floor) continue;
    const sessionId = clean(row.sessionId);
    if (sessionId === '') continue;
    const previous = map.get(sessionId);
    if (previous !== undefined && timestamp <= previous.timestamp) continue;
    map.set(sessionId, { at, timestamp });
  }
  return map;
}

function loadIdleMapFromState(state, projectName, nowMs, options) {
  const idleRows = eventRowsOf(options?.idleEvents, state?.idleEvents, options?.idleEventFile);
  const runningRows = eventRowsOf(options?.runningEvents, state?.runningEvents, options?.runningEventFile);
  const idleMap = eventTimeMapOf(idleRows, projectName, nowMs);
  const runningMap = eventTimeMapOf(runningRows, projectName, nowMs);
  if (idleMap.size === 0 || runningMap.size === 0) return idleMap;
  let changed = false;
  const effective = new Map();
  for (const [sessionId, idle] of idleMap) {
    const running = runningMap.get(sessionId);
    if (running !== undefined && running.timestamp > idle.timestamp) {
      changed = true;
      continue;
    }
    effective.set(sessionId, idle);
  }
  return changed ? effective : idleMap;
}

function explicitIdleOf(stage) {
  const status = clean(stage['状态']);
  if (status === '已收工待验收' || status === '已收工') return true;
  if (stage['待验收'] === true || stage['已收工'] === true || stage['已收工待验收'] === true) return true;
  return clean(stage.idleSince) !== '' || clean(stage['收工时间']) !== '';
}

function idleAtOf(stage, idleMap) {
  if (!RUNNING.includes(clean(stage['状态']))) return '';
  const window = clean(stage['员工窗口']);
  if (window === '') return '';
  const hit = idleMap.get(window);
  if (hit === undefined) return '';
  const last = clean(stage['最近动作']);
  if (last !== '') {
    const lastMs = Date.parse(last);
    if (Number.isNaN(lastMs) || hit.timestamp <= lastMs) return '';
  }
  return hit.at;
}

function extrasOfState(state, context) {
  const { ledgerDir, projectName, snapshotAt, nowMs, options, sessionId } = context;
  let truncatedByCap = false;
  const extras = [];
  const add = (text, rank = 0) => extras.push({ text, rank });
  const stages = Array.isArray(state?.stages?.items) ? state.stages.items.filter(isRecord) : [];
  const idleMap = loadIdleMapFromState(state, projectName, nowMs, options);
  const running = [];
  const waiting = [];
  const idle = [];
  for (const stage of stages) {
    const status = clean(stage['状态']);
    if (RUNNING.includes(status)) {
      if (explicitIdleOf(stage) || idleAtOf(stage, idleMap) !== '') idle.push(stage);
      else running.push(stage);
    } else if (status === '待验收') {
      waiting.push(stage);
    } else if (status === '已收工待验收' || status === '已收工' || explicitIdleOf(stage)) {
      idle.push(stage);
    }
  }
  const task = (label, list) => {
    if (list.length > 3) truncatedByCap = true;
    return stageFieldOf(label, list);
  };
  add('## 七、商讨补充（快照、停点与入口）');
  add(`- 快照时间（UTC）：${snapshotAt}`);
  try {
    const plugin = readPluginContract();
    const adapter = readAdapterFile(path.join(ledgerDir, ADAPTER_FILE_NAME));
    add(`- ${adapterStatusLine({ plugin, adapter })}`, 95);
  } catch {
    add('- 插件适配：状态读不到（按更新指南核对插件与项目适配记录）', 95);
  }
  add(`- 当前状态：${statusFieldsOfState(state)}`);
  add(`- ${task('在跑（负责窗口）', running)}`);
  add(`- ${task('待验收（负责窗口）', waiting)}`);
  add(`- ${task('已收工待验收（负责窗口）', idle)}`);

  const view = isRecord(state?.views?.discuss) ? state.views.discuss : {};
  if (view.decisionsReadable !== true) {
    const decisions = Array.isArray(state?.decisions?.items) ? state.decisions.items.filter(isRecord) : [];
    if (decisions.length > 0) {
      add('- 近期关键决策（补充，新在前）：');
      decisions.slice(-3).reverse().forEach((item) => {
        const id = clipChars(clean(item.id) || '无编号', 30);
        add(`  - ${id}：${clipMarked(clean(item['结论']) || '（空）', 100)}`);
      });
    }
  }
  if (view.requirementsReadable !== true) {
    const effective = (Array.isArray(state?.requirements?.items) ? state.requirements.items : [])
      .filter(item => isRecord(item) && clean(item['状态']) === '生效')
      .map((item, index) => ({
        item, index, id: clean(item.id),
        number: Number(/^R(\d+)$/iu.exec(clean(item.id))?.[1] ?? Number.POSITIVE_INFINITY),
      }))
      .sort((left, right) => right.number - left.number || right.id.localeCompare(left.id) || right.index - left.index)
      .slice(0, 3);
    if (effective.length > 0) {
      add('- 最近关键要求（补充，正文过长只取短句）：');
      for (const { id, item } of effective) {
        add(`  - ${clipChars(id, 30)}：${clipMarked(clean(item['要求']) || '（正文为空）', 100)}`);
      }
    }
  }

  const goals = isRecord(state?.goals) ? state.goals : {};
  const ordered = Array.isArray(goals.ordered) ? goals.ordered.filter(isRecord) : [];
  const active = ordered.filter(goal => goal.status === 'active');
  const candidates = [];
  if (goals.read !== 'ok' || !Array.isArray(state?.goalTree?.goals)) {
    add('- 进行中目标及直接环节：目标树读不到或尚未建立。');
    add('- 已具备完成条件的目标：无（目标树读不到）。');
  } else if (active.length === 0) {
    add('- 进行中目标及直接环节：无。');
    add('- 已具备完成条件的目标：无。');
  } else {
    add('- 进行中目标及直接环节：');
    active.forEach((goal, index) => {
      const projection = isRecord(goal.projection) ? goal.projection : {};
      if (projection.awaitingCompletionRecord === true) candidates.push({ goal, projection });
      if (index < 6) {
        add(`  - ${clean(goal.number)} ${clipChars(clean(goal.title), 80)}：直接环节 ${Number(projection.total) || 0}（通过 ${Number(projection.passed) || 0}、在跑 ${Number(projection.running) || 0}、待验收 ${Number(projection.pendingAcceptance) || 0}、有退回 ${Number(projection.returned) || 0}）`);
      }
    });
    if (active.length > 6) {
      truncatedByCap = true;
      add(`  - …另有 ${active.length - 6} 个进行中目标未列（已截短）。`);
    }
    if (candidates.length === 0) add('- 已具备完成条件的目标：无。');
    else {
      add('- 已具备完成条件的目标（直接环节已结束，待总控按验收口径核对并登记，不自动达成）：');
      candidates.slice(0, 3).forEach(({ goal, projection }) => {
        add(`  - ${clean(goal.number)} ${clipChars(clean(goal.title), 70)}（直接环节 ${Number(projection.total) || 0}，已结束 ${Number(projection.closed) || 0}）`);
      });
      if (candidates.length > 3) {
        truncatedByCap = true;
        add(`  - …另有 ${candidates.length - 3} 个候选（已截短）。`);
      }
    }
  }

  const current = clean(sessionId);
  const panorama = current === ''
    ? '在 DSH 会话标题行点「看板」展开简略条，再点条内「指挥全景」进入只读全景（/api/p2-board?view=panorama）；'
    : `在 DSH 会话标题行点「看板」展开简略条，再点条内「指挥全景」进入只读全景（/api/p2-board?view=panorama&sessionId=${clipChars(current, 100)}）；`;
  add(`- 查看完整账本与指挥全景：完整账本、挂账、决策、要求、目标树与详版交接包见上列绝对路径；${panorama}本卡不替代账本，冲突时以账本为准。`);
  const acceptance = Array.isArray(state?.acceptance) ? state.acceptance.filter(isRecord) : [];
  if (acceptance.length === 0) {
    add('- 最近验收结果：暂无验收记录。');
  } else {
    add('- 最近验收结果（新在前）：', 30);
    acceptance.forEach((item, index) => {
      const at = clipChars(clean(item.at) || '时间未写', 40);
      const id = clean(item.id) || '无编号';
      const name = clean(item.name) || '名称未在账本';
      const to = clean(item.to);
      const label = clean(item.label) || ACCEPTED[to] || to;
      const line = item.fromEvent === true
        ? `  - ${at} ${id} ${name}：待验收 → ${to}（${label}）`
        : `  - ${at} ${id} ${name}：${to}（${label}）`;
      add(line, 31 + index * 12);
    });
  }
  return { extras, truncatedByCap };
}

function rankCoreLines(lines) {
  const sectionOf = new Array(lines.length).fill('');
  let section = '';
  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^##\s+([一二三四五六七八九十]+)、/u.exec(lines[index]);
    if (heading !== null) {
      section = heading[1];
      continue;
    }
    sectionOf[index] = section;
  }
  const entries = lines.map((text, index) => ({ text, index, section: sectionOf[index], rank: 0 }));
  const content = entries.filter(entry => entry.section !== '' && entry.text.trim() !== '');
  const sectionEntries = (name) => content.filter(entry => entry.section === name);

  let debtOrder = 0;
  for (const entry of sectionEntries('二')) {
    if (entry.text.startsWith('- 共 ') || entry.text.startsWith('- 无未清')) entry.rank = 0;
    else if (/^\s+-\s/u.test(entry.text)) entry.rank = 52 + debtOrder++ * 0.2;
    else if (entry.text.startsWith('- …另有')) entry.rank = 49;
    else entry.rank = 48;
  }

  let inactiveSeen = false;
  let inactiveOrder = 0;
  for (const entry of sectionEntries('三')) {
    if (entry.text.includes('最近非活跃')) inactiveSeen = true;
    if (inactiveSeen && !entry.text.includes('最近非活跃：无')) {
      entry.rank = 100 + inactiveOrder++;
    } else if (!entry.text.startsWith('- 活跃') && /^- /u.test(entry.text)) {
      entry.rank = 35;
    }
  }

  for (const entry of sectionEntries('一')) {
    if (entry.text.startsWith('- 在跑：') || entry.text.startsWith('- 待验收：')) entry.rank = 160;
    else if (entry.text.startsWith('- 未清待处理：') || entry.text.startsWith('- 进行中目标：')) entry.rank = 150;
  }

  const decisions = sectionEntries('四').filter(entry => !entry.text.startsWith('- 暂无'));
  decisions.forEach((entry, order) => {
    entry.rank = order === 0 ? 22 : 78 + order * 8;
  });

  let requirementOrder = 0;
  for (const entry of sectionEntries('五')) {
    if (entry.text.startsWith('- 生效要求索引') || entry.text.startsWith('- 未生效')) entry.rank = 0;
    else if (entry.text.startsWith('- 最近新增')) entry.rank = 20;
    else if (/^\s+-\s/u.test(entry.text)) entry.rank = requirementOrder === 0 ? 21 : 56 + requirementOrder * 8;
    requirementOrder += /^\s+-\s/u.test(entry.text) ? 1 : 0;
  }
  return entries;
}

function makeHeader(projectName, snapshotAt) {
  return [
    CARD_MARKER,
    `# 项目现状卡 · ${clipChars(projectName, 120)}`,
    '',
    `（快照时间 UTC：${snapshotAt}；商讨窗随启从本项目正式账本即时生成，不调模型、不联网、不写账本；账本与正式要求为权威。）`,
    '',
  ];
}

function layoutCard({ coreLines, header, extras, limit, capTruncated, coreTruncated }) {
  const core = rankCoreLines(coreLines);
  const extraEntries = extras.map((entry, index) => ({ ...entry, index, section: 'extra', removed: false }));
  for (const entry of core) entry.removed = false;
  let removedAny = false;

  const render = (piecesOverride = null) => {
    if (piecesOverride !== null) return `${piecesOverride.join('\n').replace(/\n{3,}/gu, '\n\n')}\n\n${TRUNCATION_NOTE}\n`;
    const coreTexts = core.filter(entry => !entry.removed).map(entry => entry.text);
    const extraLines = extraEntries.filter(entry => !entry.removed).map(entry => entry.text);
    const pieces = [...header];
    if (coreTexts.length > 0) pieces.push(...coreTexts, '');
    if (extraLines.length > 0) pieces.push(...extraLines);
    if (removedAny) pieces.push('', TRUNCATION_NOTE);
    return `${pieces.join('\n').replace(/\n{3,}/gu, '\n\n').trimEnd()}\n`;
  };

  let text = render();
  const removable = [...core, ...extraEntries]
    .filter(entry => entry.rank > 0)
    .sort((left, right) => right.rank - left.rank || right.index - left.index);
  let cursor = 0;
  while (CHARS(text) > limit && cursor < removable.length) {
    removable[cursor].removed = true;
    removedAny = true;
    cursor += 1;
    text = render();
  }
  if (CHARS(text) > limit) {
    const pieces = [...header];
    const coreTexts = core.filter(entry => !entry.removed).map(entry => entry.text);
    const extraLines = extraEntries.filter(entry => !entry.removed).map(entry => entry.text);
    if (coreTexts.length > 0) pieces.push(...coreTexts, '');
    pieces.push(...extraLines);
    while (CHARS(render(pieces)) > limit && pieces.length > header.length + 1) {
      pieces.pop();
      removedAny = true;
    }
    text = render(pieces);
  }
  return { text, dropped: removedAny || capTruncated === true || coreTruncated === true, chars: CHARS(text) };
}

/** 失败说明同样作为系统衔接材料落进新窗首轮，带固定标识，不冒充真人。 */
export function failureText(reason) {
  return [
    CARD_MARKER,
    `${FAIL_PREFIX}${clipChars(reason, 180)}`,
    '（商讨窗仍可使用 read_source 与文件工具；涉及源会话细节时按需 read_source，账本或工程细节按需只读查询。）',
    '',
  ].join('\n');
}

/** 仅当调用方使用不认识 `--json` 的旧脚本/测试桩生成器时的兼容分支；新状态生成器不走这里。 */
function legacyGeneratorOnly(generatorPath) {
  try {
    const source = fs.readFileSync(generatorPath, 'utf8');
    // 旧生成器/测试桩同时支持 --card-out 但不认识 --json；新生成器一定声明 --json。
    if (fs.existsSync(path.join(path.dirname(generatorPath), '现状生成.py'))) return false;
    return source.includes('--card-out') && !source.includes('--json');
  } catch {
    return false;
  }
}

function buildLegacyCard(context) {
  const { options, generatorPath, ledgerDir, project, projectName, snapshotAt, nowMs, registryFile } = context;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 10_000;
  const candidates = [];
  const add = (command, prefix = []) => {
    if (command === '' || candidates.some(item => item.command === command && item.prefix.join('\u0000') === prefix.join('\u0000'))) return;
    candidates.push({ command, prefix });
  };
  add(clean(options.python));
  add(clean(process.env.DSH_PYTHON));
  add('python');
  add('python3');
  add('py', ['-3']);
  let tempDir = '';
  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-discuss-card-'));
    const detailOut = path.join(tempDir, '交接包.md');
    const cardOut = path.join(tempDir, '接班卡.md');
    const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' };
    let lastMissing = '';
    for (const candidate of candidates) {
      const completed = spawnSync(candidate.command, [
        ...candidate.prefix, '-B', generatorPath,
        '--registry', registryFile, '--root', project.root,
        '--out', detailOut, '--card-out', cardOut,
      ], { cwd: os.tmpdir(), env, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
      if (completed.error?.code === 'ENOENT') { lastMissing = candidate.command; continue; }
      if (completed.error?.code === 'ETIMEDOUT' || completed.signal === 'SIGTERM') {
        return { ok: false, error: '接班卡生成器超时' };
      }
      if (completed.error) return { ok: false, error: `接班卡生成器启动失败：${completed.error.message}` };
      if (completed.status !== 0) {
        const detail = clean(completed.stderr) || clean(completed.stdout);
        return { ok: false, error: `接班卡生成器退出码 ${String(completed.status)}${detail === '' ? '' : `：${clipChars(detail.split('\n')[0], 140)}`}` };
      }
      let cardText = '';
      try {
        cardText = fs.readFileSync(cardOut, 'utf8').replace(/^\uFEFF/u, '');
      } catch (error) {
        return { ok: false, error: `生成器没有写出接班卡：${messageOf(error)}` };
      }
      if (clean(cardText) === '') return { ok: false, error: '生成器写出的接班卡为空' };
      const coreLines = cardText.replace(/\r\n?/gu, '\n').trimEnd().split('\n');
      const stubState = {
        meta: { project: { name: projectName } },
        goals: { read: 'missing', ordered: [], active: [], achievable: [] },
        stages: { items: [] },
        debts: { items: [] },
        requirements: { items: [] },
        decisions: { items: [] },
        idleEvents: { items: [] },
        runningEvents: { items: [] },
        acceptance: [],
        views: { discuss: { decisionsReadable: true, requirementsReadable: true, truncated: false } },
      };
      const extrasInfo = extrasOfState(stubState, {
        ledgerDir, projectName, snapshotAt, nowMs, options: {}, sessionId: options.sessionId,
      });
      const laidOut = layoutCard({
        coreLines, header: makeHeader(projectName, snapshotAt), extras: extrasInfo.extras,
        limit: CARD_LIMIT, capTruncated: extrasInfo.truncatedByCap, coreTruncated: false,
      });
      return {
        ok: true,
        text: laidOut.text,
        marker: CARD_MARKER,
        sourceKind: CARD_SOURCE_KIND,
        chars: laidOut.chars,
        snapshotAt,
        project: { name: projectName, root: project.root, ledgerDir, ledgerFile: project.ledger },
        baseChars: CHARS(cardText),
        truncated: Boolean(laidOut.dropped),
        droppedByLimit: Boolean(laidOut.dropped && !extrasInfo.truncatedByCap),
        legacyGenerator: true,
      };
    }
    return { ok: false, error: `找不到可用的 Python 解释器${lastMissing === '' ? '' : `（最后尝试 ${lastMissing}）`}` };
  } finally {
    if (tempDir !== '') {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* 清理失败不改变结果 */ }
    }
  }
}

/**
 * 确定性生成现状卡（经状态接口取 state）。给定同一批账本与同一个 now，输出逐字相同；任何失败只降级。
 * @param {{cwd:string, registryFile?:string, generatorPath?:string, python?:string,
 *   now?:number, sessionId?:string, idleEvents?:object[], idleEventFile?:string,
 *   runningEvents?:object[], runningEventFile?:string,
 *   timeoutMs?:number}} options
 */
export function buildProjectCard(options = {}) {
  const fail = (reason, snapshotAt = '') => ({
    ok: false,
    reason: clipChars(reason, 180),
    text: failureText(reason),
    chars: CHARS(failureText(reason)),
    truncated: false,
    snapshotAt,
  });
  try {
    const nowValue = options.now instanceof Date ? options.now.getTime() : options.now;
    const nowMs = Number.isFinite(nowValue) ? nowValue : Date.now();
    const snapshotAt = new Date(nowMs).toISOString();
    const registryFile = resolveRegistryFile(options);
    let registry;
    try {
      registry = readJsonFile(registryFile, '登记表');
    } catch (error) {
      return fail(messageOf(error), snapshotAt);
    }
    const matched = matchProject(registry, options.cwd);
    if (matched.ok !== true) return fail(matched.error, snapshotAt);
    const project = matched.project;
    let ledger;
    try {
      ledger = readJsonFile(project.ledger, '账本.json');
    } catch (error) {
      return fail(messageOf(error), snapshotAt);
    }
    if (!isRecord(ledger)) return fail('账本.json 顶层不是对象', snapshotAt);
    const ledgerDir = path.dirname(project.ledger);
    const projectName = clean(ledger['工程']) || project.name || path.basename(project.root) || '项目';
    const generatorPath = clean(options.generatorPath) || path.join(ledgerDir, '交接包生成.py');
    if (!fs.existsSync(generatorPath) || !fs.statSync(generatorPath).isFile()) {
      return fail('接班卡生成器不存在', snapshotAt);
    }
    const generated = runGeneratorState({
      generatorPath,
      ledgerDir,
      registryFile,
      root: project.root,
      python: options.python,
      timeoutMs: options.timeoutMs,
      idleEventFile: clean(options.idleEventFile) || undefined,
      runningEventFile: clean(options.runningEventFile) || undefined,
    });
    if (generated.ok !== true) {
      if (legacyGeneratorOnly(generatorPath)) {
        const legacy = buildLegacyCard({
          options, generatorPath, ledgerDir, project, projectName, snapshotAt, nowMs, registryFile,
        });
        if (legacy.ok === true) return legacy;
        return fail(legacy.error || generated.error, snapshotAt);
      }
      return fail(generated.error, snapshotAt);
    }
    const state = generated.state;
    const coreLinesRaw = state?.views?.discuss?.coreLines;
    if (!Array.isArray(coreLinesRaw)) return fail('状态缺少商讨视图（views.discuss）', snapshotAt);
    const coreLines = renderCoreLines(coreLinesRaw, ledgerDir, project.root);
    const extrasInfo = extrasOfState(state, {
      ledgerDir, projectName, snapshotAt, nowMs, options, sessionId: options.sessionId,
    });
    const header = makeHeader(projectName, snapshotAt);
    const laidOut = layoutCard({
      coreLines,
      header,
      extras: extrasInfo.extras,
      limit: CARD_LIMIT,
      capTruncated: extrasInfo.truncatedByCap,
      coreTruncated: state.views.discuss.truncated === true,
    });
    if (CHARS(laidOut.text) > CARD_LIMIT) return fail('现状卡超出字数硬上限', snapshotAt);
    return {
      ok: true,
      text: laidOut.text,
      marker: CARD_MARKER,
      sourceKind: CARD_SOURCE_KIND,
      chars: laidOut.chars,
      snapshotAt,
      project: {
        name: projectName,
        root: project.root,
        ledgerDir,
        ledgerFile: project.ledger,
      },
      baseChars: CHARS(coreLines.join('\n')),
      truncated: Boolean(laidOut.dropped || coreLines.join('\n').includes('已截短')),
      droppedByLimit: Boolean(laidOut.dropped && !extrasInfo.truncatedByCap),
      stateInputHash: state.inputHash,
    };
  } catch (error) {
    return fail(`建卡异常：${messageOf(error)}`);
  }
}
