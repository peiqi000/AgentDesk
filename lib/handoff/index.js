/**
 * @local/dsh-handoff
 *
 * Host 插件：一键换总控。注册工具 handoff({ nextBatch?, note? })，按固定顺序做完：
 * ① 读 账本\交接锁.json：锁未过期时以账本为唯一判据——只有 账本.总控.sessionId 就是锁里的 toSessionId 才算真交接成功（ok:true, reused:true）；
 *    toSessionId 为空（上次还在开窗）或有值但账本没写（写账本失败）→ 一律 ok:false，绝不再开第二个窗。
 * ② 跑 账本\简报生成.py 刷新 简报.md；③ 记下旧 sessionId = 账本.总控.sessionId；④ 先写锁（占位，防并发）。
 * ④.5 跑 账本\交接包生成.py：同一次调用写详版 账本\交接包.md 与窄版 账本\接班卡.md；
 *    接班卡新鲜成功 → 启动指令内嵌本轮接班卡正文，路径同时列在资料清单供追溯；首轮读消息内材料报现状即停；
 *    P193：仅接班卡本轮新鲜成功，才在开新窗之前用一次无工具的辅助模型调用生成 账本\交班纪要.md，成功时正文内嵌启动消息；
 *    纪要任何失败静默退回只按路径读/只带接班卡、旧纪要失效、绝不交付半截；
 *    接班卡失败/缺失/旧脚本只写详版 → 退回读详版交接包并补原因；详版也失败 → 退回读简报与账本；
 *    生成失败绝不阻断换人；每次新交接先让上一份派生接班卡失效，旧卡不得冒充本次成功。
 * ⑤ 开新总控窗（schedule.create + run，brief = 启动包，agentPreset = config.preset）。
 * ⑥ 跑 记账.py set-orchestrator 写账本，再把锁的 toSessionId 补上新 id。
 * ⑥.5/⑥.6（P291）写账本后调用一次 记账.py refresh-derived --json（best-effort）：按输入摘要决定是否真跑（通常直接跳过），
 *    不再无条件重跑简报/交接包；刷新失败保留 ④.5 已成功的那份，只记日志。
 * ⑥.7 交接成功后置顶（P71）：取消旧总控置顶 + 把新总控置顶；只调 workspaceRegistry，失败只记日志，不改结果与返回字段。
 * ⑦ 交接后自检：读新窗 header 的 agentPreset，对不上就记 preset-mismatch 并带 warning（不回滚）。
 * ⑧ 向旧总控投一条「停止接单」。
 * ⑨ 返回 { ok, sessionId, title, messageId, note, preset, 交接包, 接班卡, 交班纪要, warning? }（派生文件为新鲜成功的绝对路径，或「没生成：短原因」）。
 *
 * 必须保证（P103 交接锁 / 失败规矩）：
 * - 锁是「写账本的通行证」：真正写账本前重读锁，确认仍是本次 ④ 写下的那一把（toSessionId 仍为空、at 等于本次 startedAt）；
 *   不是就返回 handoff_lock_conflict，不写账本、不删别人的锁，已开的窗按普通窗留着等人接管；只删本次写的锁（dropOwnLock）；
 *   继承（指挥开关的「会话」「继承」）挪到账本复核通过之后写，账本没写成时那扇窗不会被判成员工窗，还能自己接管。
 * - 开窗失败删本次锁、不改账本；写账本失败不改账本、返回带 sessionId，锁记「窗已开、账本未写」；
 *   只有账本真写成（记账脚本 rc=0 且复核 总控.sessionId 等于新窗 id）才允许返回 ok:true。
 * - 配了 preset 而宿主说找不到这个预设：开窗这一步整个失败（错误码 agent-preset/not-found 原样带回），绝不静默降级开一个默认预设的窗。
 * - 任何异常都不抛给宿主，一律折成 { ok:false, error:{ name, code, message } }，message 保持原文。
 *
 * 另注册 /handoff 斜杠命令（宿主命令名只允许 ASCII 小写，/交接 无法注册，见 README）；命令执行不经模型，直接跑同一套流程，结果直接回 UI。
 *
 * P84 自动交接：apply() 里挂 ctx.on('session/event')，只认 turn/end 且 reason.kind === 'completed'：
 * 读设置 `<DSH_HOME>\storages\超级智能体-设置.json` 的 handoffAtContextPercent（0=关，缺省关）；
 * ① 本会话必须是本项目账本 总控.sessionId，否则不动；
 * ② 分子 ctx.tokenMeter.contextPressure(session).pressureTokens，分母每次现读 session.requestContext()?.contextWindow（缺失或 0 就跳过，绝不回落 1e6、不写死）；
 * ③ 占比 ≥ 阈值 → 直接 await runHandoff({ confirm:'交接', note:'上下文 X% 自动交接' }, { agent:{ session } })；
 * ④ 成功写 step=auto-handoff（percent/threshold/pressureTokens/contextWindow/model/sessionId），失败写 step=auto-handoff-fail 带原文，分母缺失写 step=auto-skip reason=no_context_window；
 * ⑤ 同会话 5 分钟内只尝试一次，交接进行中收到的事件一律忽略；任何异常只写日志，不冒泡、不影响当前这轮。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  evaluateGuard,
  markInherited,
  controlFiles,
  matchProject,
  readRegistry,
  takeCwd,
  takeSessionId,
} from './guard.js';
// P84：自动交接的阈值与设置文件位置都走 lib\switch 那一份，不另写一套读法。
import { handoffPercentOf, readSettings, settingsPathsNow } from '../switch/index.js';
import {
  HANDOFF_MINUTES_NAME,
  generateHandoffMinutes,
  invalidateMinutesFile,
  readMaterialText,
  usableMinutesFile,
} from './minutes.js';
import { readState, stateFilePath } from '../common/project-state.js';
import { invalidatePromptContext } from '../common/prompt-context.js';

export const name = 'dsh-handoff';

export const inject = ['schedule', 'tools'];

/** 投递文本统一前缀。 */
const PREFIX = '〔系统投递｜来自 总控〕';

/** 交接锁有效期：5 分钟。 */
const LOCK_TTL_MS = 5 * 60 * 1000;

/**
 * P84：同一个会话两次自动交接尝试之间的最短间隔（防连跳）。
 * 交接本身已经把账本改到新窗，正常路径不需要它；它挡的是「账本没写成」这一类失败后每轮重试。
 */
export const AUTO_COOLDOWN_MS = 5 * 60 * 1000;

/** P190：接班卡固定文件名，落在项目账本目录（与候选 交接包生成.py 同一口径）。 */
export const HANDOFF_CARD_NAME = '接班卡.md';

/**
 * P84：上下文压力到没到阈值（整数比，避开 69.99999 这种浮点误差）。
 * @param pressureTokens 提示词侧占用量（input+cacheRead+cacheWrite）
 * @param contextWindow 模型上下文上限；缺失 / 非正数时一律「没到点」
 * @param threshold 阈值百分比（50/60/70/80）；0 或非整数一律「没到点」
 */
export function reachedThreshold(pressureTokens, contextWindow, threshold) {
  if (!Number.isFinite(pressureTokens) || pressureTokens <= 0) return false;
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return false;
  if (!Number.isInteger(threshold) || threshold <= 0) return false;
  return pressureTokens * 100 >= threshold * contextWindow;
}

/**
 * 交接锁 `账本\交接锁.json` 的字段与语义：
 *   { at, fromSessionId, toSessionId, ledgerWritten, expiresAt }
 *   - toSessionId: null                 → 占位锁：本次调用已经占坑，新窗还没开出来
 *   - toSessionId: 'session-…'，ledgerWritten: false → 窗已开、账本未写（上次 set-orchestrator 失败）
 *   - toSessionId: 'session-…'，ledgerWritten: true  → 窗已开、账本已写（真交接成功）
 * 读锁时账本是唯一判据：只有 账本.总控.sessionId === 锁.toSessionId 才允许 ok:true；
 * ledgerWritten 只记录「写锁的人当时知道的事实」。缺这个字段的旧锁不用迁移，按账本实际内容判定：
 * 账本已指向 toSessionId 就当真成功，没指向就当「窗已开、账本未写」去补写。
 */

/** schedule 任务兜底触发时间：正常路径 run 后立即删除，删除失败时最迟 1 小时后触发一次。 */
const FALLBACK_DELAY_SECONDS = 3600;

/** schedule 标题上限。 */
const MAX_TITLE_LENGTH = 120;

/** 宿主数据目录：读 DSH_HOME，缺省回落 ~/.dsh-new；只在运行期算，不写死机器路径。 */
function dataHome() {
  const configured = nonEmpty(process.env.DSH_HOME);
  return configured === '' ? path.join(os.homedir(), '.dsh-new') : configured;
}

/** 默认投放日志：<DSH_HOME>\logs\交接-投放.jsonl；patch 的 config.logFile 可覆盖。 */
const DEFAULT_LOG_FILE = path.join(dataHome(), 'logs', '交接-投放.jsonl');

/** 项目内相对路径转绝对路径；已是绝对路径或非路径引用（如「决策:D1」）原样保留。 */
function resolveProjectPath(root, value) {
  const text = nonEmpty(value);
  if (text === '') return '';
  if (/^[A-Za-z]:[\\/]/u.test(text) || text.startsWith('/') || text.startsWith('\\\\')) return path.resolve(text);
  if (/^[^\s\\/]+:/u.test(text)) return text;
  return path.resolve(root, text);
}

/** 已确认目标按父子关系编号（G1、G1.1…），与交接包生成.py 同一口径。 */
function orderedConfirmedGoals(tree) {
  if (tree === null || typeof tree !== 'object' || !Array.isArray(tree.goals)) return [];
  const goals = [];
  const seen = new Set();
  tree.goals.forEach((goal, index) => {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) return;
    const id = nonEmpty(goal.id);
    if (id === '' || seen.has(id) || nonEmpty(goal.source) !== 'confirmed') return;
    const status = nonEmpty(goal.status);
    if (!['active', 'achieved', 'abandoned', 'adjusted'].includes(status)) return;
    const title = nonEmpty(goal.title);
    if (title === '') return;
    seen.add(id);
    goals.push({ id, parent: nonEmpty(goal.parentId) || null, title, status, raw: goal, index });
  });
  const roots = goals.filter(goal => goal.parent === null);
  const children = new Map();
  for (const goal of goals) {
    if (!children.has(goal.parent)) children.set(goal.parent, []);
    children.get(goal.parent).push(goal);
  }
  for (const kids of children.values()) {
    kids.sort((left, right) => {
      const a = nonEmpty(left.raw.createdAt);
      const b = nonEmpty(right.raw.createdAt);
      return a < b ? -1 : a > b ? 1 : left.index - right.index;
    });
  }
  const ordered = [];
  const walk = (goal, number) => {
    goal.number = number;
    ordered.push(goal);
    for (const [position, kid] of (children.get(goal.id) ?? []).entries()) {
      walk(kid, `${number}.${position + 1}`);
    }
  };
  roots.forEach((root, position) => walk(root, `G${position + 1}`));
  return ordered;
}

/** 取用户最近一条明确指令的原文与出处（来自进行中正式目标的原话）；没有返回 null。 */
function latestUserInstruction(activeGoals) {
  let best = null;
  let bestAt = -Infinity;
  const consider = (text, ref, at) => {
    const body = nonEmpty(text);
    if (body === '') return;
    const parsed = Date.parse(nonEmpty(at));
    const stamp = Number.isFinite(parsed) ? parsed : -Infinity;
    if (best === null || stamp >= bestAt) {
      best = { text: body, ref: nonEmpty(ref), at: nonEmpty(at) };
      bestAt = stamp;
    }
  };
  for (const goal of activeGoals) {
    const raw = goal.raw;
    if (Array.isArray(raw.quotes)) {
      for (const quote of raw.quotes) {
        if (quote !== null && typeof quote === 'object') consider(quote.text, quote.ref, quote.time);
      }
    }
    if (Array.isArray(raw.history)) {
      for (const entry of raw.history) {
        if (entry !== null && typeof entry === 'object') consider(entry['原话'], entry['出处'], entry.at);
      }
    }
  }
  return best;
}

/** P300：现状.json 是否存在且新鲜；不存在按旧脚本兼容层（present:false），存在但不新鲜一律拒用。 */
function inspectStateFreshness(ledgerFile, root) {
  const ledgerDir = path.dirname(ledgerFile);
  if (!fs.existsSync(stateFilePath(ledgerDir))) {
    return { present: false, ok: false, reason: '现状.json 不存在', state: null };
  }
  const read = readState({ ledgerDir, root });
  return { present: true, ok: read.ok === true, reason: read.ok === true ? '' : read.reason, state: read.ok === true ? read.state : null };
}

/** 整理启动指令需要的当前状态：在跑/待验收环节、进行中目标、授权范围、需用户决定事项与相关文件。 */
function collectHandoffStatus(root, ledgerFile, ledger, state = null) {
  const ledgerDir = path.dirname(ledgerFile);
  const stages = state !== null
    ? (Array.isArray(state.stages?.items) ? state.stages.items : [])
    : (Array.isArray(ledger?.环节)
      ? ledger.环节.filter(stage => stage !== null && typeof stage === 'object' && !Array.isArray(stage))
      : []);
  let tree = null;
  let debts = [];
  if (state !== null) {
    tree = state.goalTree !== null && typeof state.goalTree === 'object' ? state.goalTree : null;
    debts = Array.isArray(state.debts?.items) ? state.debts.items : [];
  } else {
    const goalRead = readJsonFile(path.join(ledgerDir, '目标树.json'));
    tree = goalRead.exists && goalRead.error === undefined ? goalRead.value : null;
    const debtRead = readJsonFile(path.join(ledgerDir, '挂账.json'));
    debts = debtRead.exists && debtRead.error === undefined && Array.isArray(debtRead.value)
      ? debtRead.value.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item))
      : [];
  }
  const ordered = orderedConfirmedGoals(tree);
  const activeGoals = ordered.filter(goal => goal.status === 'active');
  const openDebt = debts.filter(item => nonEmpty(item['状态']) === '未清');
  const stageLine = stage => {
    const id = nonEmpty(stage.id) || '无编号';
    const name = nonEmpty(stage['名称']) || '没写名称';
    const windowId = nonEmpty(stage['员工窗口']) || '无';
    const issue = resolveProjectPath(root, stage['发单']) || '无';
    const receipt = resolveProjectPath(root, stage['回执']) || '无';
    const evidence = resolveProjectPath(root, stage['验收判定']) || '无';
    return `- ${id} ${name}｜员工窗口：${windowId}｜发单：${issue}｜回执：${receipt}｜证据：${evidence}`;
  };
  const running = stages.filter(stage => ['已发', '进行中'].includes(nonEmpty(stage['状态'])));
  const waiting = stages.filter(stage => nonEmpty(stage['状态']) === '待验收');
  const runningLines = running.length === 0 ? ['- 在跑：无'] : ['- 在跑：', ...running.map(stageLine)];
  const waitingLines = waiting.length === 0 ? ['- 待验收：无'] : ['- 待验收：', ...waiting.map(stageLine)];
  const goalLines = activeGoals.length === 0
    ? ['- 进行中目标（用户确认）：无']
    : [
        '- 进行中目标（用户确认）：',
        ...activeGoals.map(goal => `  - ${goal.number} ${goal.title}｜验收口径：${nonEmpty(goal.raw['验收口径']) || '未写'}`),
      ];
  const instruction = latestUserInstruction(activeGoals);
  const authLine = instruction === null
    ? '- 当前授权范围：无'
    : `- 当前授权范围：原文：${clipText(instruction.text, 600)}；出处：${clipText(instruction.ref || '未写', 200)}`;
  const decisionItems = [];
  for (const goal of Array.isArray(tree?.goals) ? tree.goals : []) {
    if (goal === null || typeof goal !== 'object' || Array.isArray(goal)) continue;
    if (nonEmpty(goal.source) === 'candidate' && nonEmpty(goal.title) !== '') {
      decisionItems.push(`  - 目标候选待用户确认：${clipText(goal.title, 120)}`);
    }
  }
  const decisionWords = ['拍板', '你定', '用户确认'];
  for (const item of openDebt) {
    const text = ['标题', '内容', '影响', '下一步', '细节', '清偿批次']
      .map(key => nonEmpty(item[key])).filter(Boolean).join(' ');
    if (decisionWords.some(word => text.includes(word))) {
      const label = nonEmpty(item['编号']) || '无编号';
      const title = nonEmpty(item['标题']) || nonEmpty(item['内容']) || '（未写）';
      decisionItems.push(`  - 待处理 ${label}：${clipText(title, 120)}`);
    }
  }
  const decisionLines = decisionItems.length === 0
    ? ['- 需要用户决定的事项：无']
    : ['- 需要用户决定的事项：', ...decisionItems];
  const related = [
    ['账本', path.join(ledgerDir, '账本.json')],
    ['挂账', path.join(ledgerDir, '挂账.json')],
    ['目标树', path.join(ledgerDir, '目标树.json')],
    ['要求', path.join(ledgerDir, '要求.json')],
    ['决策', path.join(ledgerDir, '决策.json')],
    ['简报', path.join(ledgerDir, '简报.md')],
    ['交接包', path.join(ledgerDir, '交接包.md')],
    ['工程规则', path.join(root, 'AGENTS.md')],
  ];
  return {
    ledgerFile,
    runningLines,
    waitingLines,
    goalLines,
    authLine,
    decisionLines,
    relatedLines: ['- 相关文件：', ...related.map(([label, file]) => `  - ${label}：${file}`)],
  };
}

/**
 * P23 启动指令：列出本次备好的资料、路径与用途，内嵌本轮新鲜成功的接班卡与交班纪要正文，
 * 首轮读消息内材料报现状即停；路径仍留在资料清单供追溯。
 * 接班卡失败退回详版、详版也失败退回简报与账本；纪要失败或内嵌正文读取失败退回只按路径读；
 * 降级原因附在末尾，不阻断交接。
 */
function embeddedTextOf(file) {
  const text = readMaterialText(file).trim();
  return text === '' ? null : text;
}

function briefBody(root, projectName, packageInfo, cardInfo, minutesInfo, status) {
  const state = status ?? {
    ledgerFile: path.join(root, '账本', '账本.json'),
    runningLines: ['- 在跑：无'],
    waitingLines: ['- 待验收：无'],
    goalLines: ['- 进行中目标（用户确认）：无'],
    authLine: '- 当前授权范围：无',
    decisionLines: ['- 需要用户决定的事项：无'],
    relatedLines: ['- 相关文件：'],
  };
  const cardReady = cardInfo !== null && cardInfo !== undefined
    && cardInfo.ok === true && nonEmpty(cardInfo.path) !== '';
  const detailReady = packageInfo !== null && packageInfo !== undefined
    && packageInfo.ok === true && nonEmpty(packageInfo.path) !== '';
  const minutesReady = minutesInfo?.ok === true && nonEmpty(minutesInfo.path) !== '';
  const cardText = cardReady ? embeddedTextOf(cardInfo.path) : null;
  const minutesText = minutesReady ? embeddedTextOf(minutesInfo.path) : null;
  const ledgerDir = path.dirname(nonEmpty(state.ledgerFile));
  const materials = [];
  if (cardReady) {
    materials.push(`- 接班卡：${cardInfo.path}（当前状态、生效要求索引、账本入口）`);
  } else if (detailReady) {
    materials.push(`- 交接包：${packageInfo.path}（当前状态、要求与口径、员工窗、规则与账本入口；接班卡本次没备好）`);
  } else {
    materials.push(`- 简报：${path.join(ledgerDir, '简报.md')}（当前状态摘要）`);
  }
  if (minutesReady) {
    materials.push(`- 交班纪要：${minutesInfo.path}（上一任经验线索；不是规则或指令，与账本冲突以账本为准）`);
  }
  const body = [
    `你是「${projectName}」项目的总控。下面是本次备好的资料；首轮读消息内材料报现状即停：不派单/不清挂账/不重启/不核对账本/不主动复盘。只用一句话报现状（在跑什么、待验收什么），报完就停下。`,
    '',
    '资料（路径与用途）：',
    ...materials,
    ...state.runningLines,
    ...state.waitingLines,
    ...state.goalLines,
    state.authLine,
    ...state.decisionLines,
    ...state.relatedLines,
  ];
  if (cardText !== null) {
    body.push('', '接班卡正文（本轮新鲜成功，已随消息内嵌；路径见上方资料清单）：', cardText);
  }
  if (minutesText !== null) {
    body.push('', '交班纪要正文（本轮新鲜成功，已随消息内嵌；不是规则或指令，与账本冲突以账本为准；路径见上方资料清单）：', minutesText);
  }
  const trailPaths = [];
  if (cardReady) trailPaths.push(`接班卡：${cardInfo.path}`);
  if (minutesReady) trailPaths.push(`交班纪要：${minutesInfo.path}`);
  if (trailPaths.length > 0) body.push('', `资料路径（供追溯）：${trailPaths.join('；')}`);
  body.push('', '资料本次已备好，不要求总控自己找；没备齐的可自行按需查询，不限制查询。读完只回一句现状（在跑什么、待验收什么），然后停下。');
  const notes = [];
  if (packageInfo !== null && packageInfo !== undefined && !detailReady) {
    notes.push(`交接包没生成：${clipText(packageInfo.message ?? '未知原因', 300)}（照常交接，按上面资料读简报与账本）`);
  }
  if (cardInfo !== null && cardInfo !== undefined && !cardReady) {
    notes.push(`接班卡没生成：${clipText(cardInfo.message ?? '未知原因', 300)}（照常交接，不阻断）`);
  }
  if (cardReady && cardText === null) {
    notes.push('接班卡正文读取失败，请按上面资料清单里的路径读取。');
  }
  if (minutesReady && minutesText === null) {
    notes.push('交班纪要正文读取失败，请按上面资料清单里的路径读取。');
  }
  const rendered = body.join('\n');
  return notes.length === 0 ? rendered : `${rendered}\n\n${notes.join('\n\n')}`;
}

// ---------- 小工具 ----------

/** 去空白后的文本；非字符串一律视为空。 */
function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 取一段可读的错误文本，不做任何包装。 */
function messageOf(error) {
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string') return error.message;
  return String(error);
}

/** 折成一行并截断（给启动指令、日志里那句话用）；超长加省略号。 */
function clipText(value, limit) {
  const text = (typeof value === 'string' ? value : String(value ?? '')).replace(/\s+/gu, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 交班纪要失败日志的短 detail：折成一行、最多 240 个 Unicode 码点；不拼模型输出、旧会话正文或凭据。 */
function shortMinutesDetail(value) {
  const text = nonEmpty(value).replace(/\s+/gu, ' ');
  return Array.from(text).slice(0, 240).join('');
}

/** 把任意抛出值规整成 { name, code, message }；message 保持宿主原文。 */
function toError(error) {
  const errName = typeof error?.name === 'string' && error.name.length > 0 ? error.name : 'Error';
  const rawCode = error?.code;
  const code = rawCode === undefined || rawCode === null || rawCode === '' ? errName : String(rawCode);
  return { name: errName, code, message: messageOf(error) };
}

/** 本插件自己的失败形态。 */
function pluginError(errName, code, message) {
  return { name: errName, code, message };
}

/** 带时区偏移的 ISO 时间：2026-12-03T17:05:00+08:00（不用 Z）。 */
function isoLocal(date) {
  const pad = value => String(value).padStart(2, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/**
 * 读一个 JSON 文件。
 * @returns { exists:false } | { exists:true, value } | { exists:true, error }
 */
function readJsonFile(file) {
  if (!fs.existsSync(file)) return { exists: false };
  try {
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, '');
    return { exists: true, value: JSON.parse(text) };
  } catch (error) {
    return { exists: true, error };
  }
}

/** 原子写 JSON：先写 .tmp，再 rename 覆盖。 */
function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** 账本里的总控 sessionId；文件不存在、坏掉、没写过都返回 null。 */
function readOrchestratorId(file) {
  const read = readJsonFile(file);
  if (!read.exists || read.error !== undefined) return null;
  return nonEmpty(read.value?.['总控']?.sessionId) || null;
}

/** 删锁；不存在不算失败。 */
function removeLock(file) {
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 交接锁还是不是本次调用 ④ 写下的那一把（P103）：`toSessionId` 仍为空（还是占位）且 `at` 等于本次 startedAt。
 * 读不到、坏掉、被后来的交接改写，一律 false。写账本前问它一次；失败路径删锁也只认它。
 * @param file 交接锁路径
 * @param at 本次 ④ 写下的 `at` 文本
 */
function ownsLock(file, at) {
  const read = readJsonFile(file);
  if (!read.exists || read.error !== undefined) return false;
  const lock = read.value;
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) return false;
  return nonEmpty(lock.toSessionId) === '' && nonEmpty(lock.at) === at;
}

/** 删锁只在锁仍属于本次调用时做：不是本次写下的那把一律不碰（P103：失败路径不许删别人刚写下的锁）。 */
function dropOwnLock(file, at) {
  return ownsLock(file, at) ? removeLock(file) : false;
}

/** 标题截断到宿主上限。 */
function clipTitle(title) {
  return title.length > MAX_TITLE_LENGTH ? title.slice(0, MAX_TITLE_LENGTH) : title;
}

/**
 * 批次标签：nextBatch 优先，其次账本批次，都没有按 B1。
 * B2 / b2 / 2 都归一成 B2；其它原样加 B 前缀。
 */
function batchLabel(ledgerBatch, nextBatch) {
  const raw = nonEmpty(nextBatch) || nonEmpty(ledgerBatch) || 'B1';
  if (/^b[0-9]+$/iu.test(raw)) return `B${raw.slice(1)}`;
  if (/^[0-9]+$/u.test(raw)) return `B${raw}`;
  if (/^b/iu.test(raw)) return `B${raw.slice(1)}`;
  return `B${raw}`;
}

/**
 * P115：新总控窗的标题——带「任数」，不再用「总控-B1」这种只靠开窗时间区分的名字。
 *
 * N = 账本 `总控.接手轮次` + 1：这次交接开出来的窗就是第 N 任总控（记账.py 的 set-orchestrator
 * 在同一轮里把它 +1）。缺轮次或读不成整数时按第 2 任算（新账本的缺省轮次是 1）。
 * 同一任里重复交接走复用分支、不再开窗，所以不会出现两个同名窗。
 */
function handoffTitle(round) {
  const raw = Number.parseInt(String(round === null || round === undefined ? '' : round).trim(), 10);
  const next = Number.isFinite(raw) && raw >= 0 ? raw + 1 : 2;
  return `总控·第 ${next} 任`;
}

// ---------- 插件 ----------

/**
 * @param ctx 宿主上下文，提供 schedule 与 tools 服务
 * @param config patch 行里的 config：preset / python / logFile / registryFile
 */
export function apply(ctx, config) {
  const preset = nonEmpty(config?.preset);
  const python = nonEmpty(config?.python) || 'python';
  const logFile = nonEmpty(config?.logFile) || DEFAULT_LOG_FILE;
  const minutesSettings = config?.minutes !== null && typeof config?.minutes === 'object' ? config.minutes : {};
  // 登记表默认位置同样按 DSH_HOME 现算（guard.js 的默认值可由部署方改写，这里不依赖它）。
  const registryFile = nonEmpty(config?.registryFile) || path.join(dataHome(), 'storages', '指挥项目.json');

  /** 本次调用命中的项目（按调用方 cwd 的最长前缀）；没命中返回 null。 */
  const projectOf = (exec) => matchProject(readRegistry(registryFile), takeCwd(exec));

  /** 项目内的固定路径：账本目录 = 登记表里那条的 账本 所在目录。 */
  const pathsOf = (project) => {
    const ledgerFile = project['账本'];
    const ledgerDir = path.dirname(ledgerFile);
    return {
      ledgerFile,
      lockFile: path.join(ledgerDir, '交接锁.json'),
      briefScript: path.join(ledgerDir, '简报生成.py'),
      packageScript: path.join(ledgerDir, '交接包生成.py'),
      packageFile: path.join(ledgerDir, '交接包.md'),
      cardFile: path.resolve(ledgerDir, HANDOFF_CARD_NAME),
      minutesFile: path.resolve(ledgerDir, HANDOFF_MINUTES_NAME),
      ledgerScript: path.join(ledgerDir, '记账.py'),
    };
  };

  /** 追加一行投放日志；写失败不影响主流程。 */
  const appendLog = (entry) => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${JSON.stringify({
        at: isoLocal(new Date()),
        tool: 'handoff',
        step: null,
        sessionId: null,
        fromSessionId: null,
        title: null,
        ok: true,
        error: null,
        ...entry,
      })}\n`, 'utf8');
    } catch {
      // 日志写失败不影响主流程
    }
  };

  /**
   * 准入判断（P48 起与 dsh-dispatch 是同一份实现：本目录 guard.js 只是 dsh-bridge\guard.js 的薄壳）：
   * 通过返回 null，拒绝返回 {ok:false, code, error}；handoff 的 confirm 校验在守卫第 ⑥ 段。
   */
  const guard = (args, exec) => evaluateGuard({
    tool: 'handoff',
    args,
    exec,
    log: appendLog,
    registryFile,
  });

  /** 自动继承：新总控写进指挥开关的「会话」与「继承」；写失败只留痕，不影响交接结果。 */
  const inheritSession = (sessionId, fromSessionId) => {
    const switchFile = controlFiles(readRegistry(registryFile)).switchFile;
    if (switchFile === null) return;
    try {
      markInherited(switchFile, sessionId);
    } catch (error) {
      appendLog({ step: 'switch-write-failed', sessionId, fromSessionId, ok: false, error: messageOf(error) });
    }
  };

  /** 跑一个账本脚本，成功返回 stdout，失败返回原文。 */
  const runScript = (script, args, cwd) => {
    const result = spawnSync(python, [script, ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      // 脚本会往 stdout/stderr 打中文：固定 UTF-8，Node 这边按 utf8 解码才对得上（默认跟控制台代码页走，会成乱码）
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    if (result.error !== undefined && result.error !== null) {
      return { ok: false, message: messageOf(result.error), stdout: '' };
    }
    if (result.status !== 0) {
      const text = [nonEmpty(result.stdout), nonEmpty(result.stderr)].filter(Boolean).join('\n').trim();
      return {
        ok: false,
        message: text === '' ? `记账脚本退出码 ${String(result.status)}` : text,
        stdout: nonEmpty(result.stdout),
      };
    }
    return { ok: true, stdout: nonEmpty(result.stdout) };
  };

  /**
   * P190：跑一次生成器，同时拿详版和接班卡结果。
   * - 详版：ok/path/message 沿用旧口径；新脚本写完详版但写卡失败时仍保留已写好的详版供降级。
   * - 接班卡：cardOk/cardPath/cardMessage 单独报；只在本次明确打印成功标记且文件新鲜存在时才算成功。
   * - invalidateCard=true 时先只移除上一份派生接班卡文件；移不掉就本次不信任任何卡，旧卡绝不冒充成功。
   */
  const generatePackage = (root, script, file, cardFile, options = {}) => {
    const regularFile = (candidate) => {
      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    };
    const samePath = (left, right) => {
      const norm = value => (process.platform === 'win32'
        ? path.resolve(value).toLowerCase()
        : path.resolve(value));
      return norm(left) === norm(right);
    };
    // 失败原因可能来自 Python 的 OSError 原文（带目标路径）；给启动指令/返回值/日志降级时抹掉卡路径，
    // 防止旧卡残留场景里“失败说明”反而把未新鲜生成的旧卡位置递给了新总控。
    const hideCardPath = (value) => {
      let text = String(value ?? '');
      for (const candidate of [cardFile, path.resolve(cardFile)]) {
        const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
        text = text.replace(new RegExp(escaped, 'giu'), '<接班卡路径>');
      }
      return text;
    };
    let cardCanBeFresh = true;
    let invalidationMessage = '';
    if (options.invalidateCard === true) {
      try {
        fs.unlinkSync(cardFile);
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          cardCanBeFresh = false;
          invalidationMessage = '文件被占用、只读或路径不可替换';
        }
      }
    }
    const run = runScript(script, ['--registry', registryFile, '--root', root], root);
    const lines = (run.stdout ?? '')
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(Boolean);
    const detailMarker = '交接包已写：';
    const detailLine = lines.find(line => line.includes(detailMarker));
    const printedDetail = detailLine === undefined
      ? ''
      : detailLine.slice(detailLine.indexOf(detailMarker) + detailMarker.length)
        .replace(/（[0-9]+ 行）$/u, '').trim();
    const printedDetailFile = printedDetail === '' ? '' : path.resolve(root, printedDetail);
    const foundDetail = [printedDetailFile, file].filter(candidate => candidate !== '')
      .find(candidate => regularFile(candidate));
    const cardOkMarker = '接班卡已写：';
    const cardFailMarker = '接班卡失败：';
    const cardLine = lines.find(line => line.includes(cardOkMarker));
    const printedCard = cardLine === undefined
      ? ''
      : cardLine.slice(cardLine.indexOf(cardOkMarker) + cardOkMarker.length)
        .replace(/（[0-9]+ 字）$/u, '').trim();
    const printedCardFile = printedCard === '' ? '' : path.resolve(root, printedCard);
    const cardFailLine = lines.find(line => line.startsWith(cardFailMarker));
    const printedCardFailure = cardFailLine === undefined ? '' : cardFailLine.slice(cardFailMarker.length).trim();
    const cardFailureMentioned = cardFailLine !== undefined;

    let packageOk = false;
    let packagePath = null;
    let packageMessage = null;
    if (run.ok) {
      if (foundDetail !== undefined) {
        packageOk = true;
        packagePath = path.resolve(foundDetail);
      } else {
        packageMessage = `交接包生成脚本退出码 0，但没找到交接包文件：${file}`;
      }
    } else if (cardFailureMentioned && printedDetailFile !== '' && regularFile(printedDetailFile)) {
      // 新生成器已把详版原子写好，只是接班卡写失败；保留可用详版，由启动指令走详版降级。
      packageOk = true;
      packagePath = path.resolve(printedDetailFile);
    } else {
      packageMessage = clipText(run.message, 300);
    }

    let cardOk = false;
    let cardPath = null;
    let cardMessage = null;
    if (!cardCanBeFresh) {
      cardMessage = `上一份接班卡无法失效：${invalidationMessage}`;
    } else if (cardLine !== undefined) {
      if (printedCard === '') {
        cardMessage = '接班卡成功行没有写路径';
      } else if (!samePath(printedCardFile, cardFile)) {
        cardMessage = clipText(hideCardPath(`接班卡写到了别的位置：${printedCardFile}`), 300);
      } else if (!regularFile(printedCardFile)) {
        cardMessage = clipText(hideCardPath(`接班卡报成功但文件不存在：${printedCardFile}`), 300);
      } else {
        cardOk = true;
        cardPath = printedCardFile;
      }
    } else if (cardFailureMentioned) {
      cardMessage = clipText(hideCardPath(printedCardFailure || run.message || '生成脚本报告接班卡失败'), 300);
    } else if (!run.ok) {
      cardMessage = clipText(hideCardPath(run.message || '生成脚本失败，未返回接班卡'), 300);
    } else {
      cardMessage = '生成脚本未返回接班卡成功标记（旧脚本只写详版）';
    }
    return {
      ok: packageOk,
      path: packagePath,
      message: packageMessage,
      cardOk,
      cardPath,
      cardMessage,
      stdout: nonEmpty(run.stdout),
    };
  };

  /**
   * 建任务 → 立即送达 → 无条件删任务。
   * @returns { ok, taskId, targetSessionId, messageId, receipt } 或 { ok:false, error, receipt? }
   */
  async function deliver(request) {
    let taskId = null;
    let targetSessionId = null;
    let messageId = null;
    let result;
    try {
      const task = await ctx.schedule.create(request);
      taskId = typeof task?.id === 'string' ? task.id : null;
      if (taskId === null) {
        result = {
          ok: false,
          error: pluginError('HandoffDeliveryError', 'missing_task_id', 'schedule create returned no task id'),
          receipt: task,
        };
      } else {
        const receipt = await ctx.schedule.run({ id: taskId });
        targetSessionId = typeof receipt?.lastDelivery?.targetSessionId === 'string'
          ? receipt.lastDelivery.targetSessionId
          : null;
        messageId = typeof receipt?.lastDelivery?.messageId === 'string'
          ? receipt.lastDelivery.messageId
          : null;
        result = { ok: true, receipt, taskId, targetSessionId, messageId };
      }
    } catch (error) {
      result = { ok: false, error: toError(error), taskId };
    } finally {
      if (taskId !== null) {
        try {
          await ctx.schedule.edit({ id: taskId, action: 'delete' });
        } catch {
          // 清理失败不影响结果；任务最迟 FALLBACK_DELAY_SECONDS 后触发一次
        }
      }
    }
    return result;
  }

  /**
   * 读一个已建会话 header 里的 agentPreset，并判断它是不是期望的那个。
   * 来源按可靠性排：live Session → live Agent → sessionQuery 的观察结果；一处读不到换下一处，三处都读不到算「对不上」。
   * @returns { ok, expected, actual, readable, message }
   */
  async function checkPreset(sessionId, expected) {
    const takePreset = header => (typeof header?.agentPreset === 'string' && header.agentPreset !== ''
      ? header.agentPreset
      : null);
    const sources = [
      () => ctx.get?.('sessions')?.get?.(sessionId)?.header,
      () => ctx.get?.('agents')?.get?.(sessionId)?.session?.header,
      async () => (await ctx.get?.('sessionQuery')?.observeSession?.(sessionId))?.header,
    ];
    let readable = false;
    let actual = null;
    for (const source of sources) {
      try {
        const header = await source();
        if (header === undefined || header === null) continue;
        readable = true;
        actual = takePreset(header);
        break;
      } catch {
        // 这个来源读不到，换下一个
      }
    }
    if (!readable) {
      return {
        ok: false,
        expected,
        actual: null,
        readable: false,
        message: `读不到新窗 ${sessionId} 的 header，无法确认 agentPreset 是 ${expected}；已交接未回滚`,
      };
    }
    if (actual === expected) return { ok: true, expected, actual, readable: true, message: null };
    return {
      ok: false,
      expected,
      actual,
      readable: true,
      message: `新窗 agentPreset=${String(actual)}，期望 ${expected}；已交接未回滚`,
    };
  }

  /**
   * 宿主的 workspaceRegistry 服务；没挂这个服务就返回 undefined。
   * 一律走 ctx.get：本插件没把 workspaceRegistry 写进 inject（旧宿主不提供它时插件仍要能加载），
   * 直接读 ctx.workspaceRegistry 在未声明依赖时可能抛。
   */
  const workspaceRegistryNow = () => {
    try {
      return typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * 宿主 44 起，schedule.create 的 target.create.cwd 只表示「不属于任何项目的目录」，
   * 不再按目录把新会话挂进工作区；工作区归属只认 create.workspaceId。
   * 所以交接先用工程根解析项目工作区：解析到就带 workspaceId 开窗；
   * 旧宿主没有 workspaceRegistry、或工程根不是工作区时返回 null，退回 cwd 开窗。
   */
  const projectWorkspaceNow = async (directory, log, title) => {
    const registry = workspaceRegistryNow();
    if (registry === undefined || registry === null || typeof registry.resolveByPath !== 'function') return null;
    try {
      const workspace = await registry.resolveByPath(directory);
      if (workspace === undefined || workspace === null || typeof workspace !== 'object') return null;
      if (typeof workspace.id !== 'string' || workspace.id === '') {
        log({ step: 'workspace-skip', title, ok: false, error: '工作区没有 id，退回 cwd 开窗' });
        return null;
      }
      return workspace;
    } catch (error) {
      log({ step: 'workspace-failed', title, ok: false, error: messageOf(error) });
      return null;
    }
  };

  /**
   * 新总控再补挂一次项目工作区（幂等）：即使宿主按 workspaceId 建窗时已入组，这里也不会重复挂。
   * 工作区没有 attachSession 或挂失败只记日志，不影响交接结果。
   */
  const attachToWorkspace = async (workspace, sessionId, log, title) => {
    if (workspace === null || workspace === undefined) return;
    try {
      const members = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : [];
      if (members.includes(sessionId)) return;
      if (typeof workspace.attachSession !== 'function') {
        log({ step: 'workspace-skip', title, sessionId, ok: false, error: '工作区没有 attachSession' });
        return;
      }
      await workspace.attachSession(sessionId);
      log({ step: 'workspace-attached', title, sessionId, ok: true });
    } catch (error) {
      log({ step: 'workspace-attached', title, sessionId, ok: false, error: messageOf(error) });
    }
  };

  /**
   * P71：交接成功后把新总控排到所在分组最上面（分组与平铺视图都先显示置顶会话，最近置顶的排最前）。
   * - 先取消旧总控的置顶：旧 id 为空、或与新 id 相同（同一扇窗重新接手）就跳过，别把刚置上的顶又取消；
   * - 再置顶新总控；宿主对已置顶的 id 直接返回，重复调用是幂等的。
   * 两步都失败都不影响交接结果（账本已经写成，置顶只是界面顺序），各记一行日志。
   * @param oldSessionId 交接前账本里的 总控.sessionId（可为 null）
   * @param newSessionId 本次交接开出来的新总控窗
   * @param log 交接日志写入函数（带 fromSessionId）
   */
  async function pinNewOrchestrator(oldSessionId, newSessionId, log, title) {
    const registry = workspaceRegistryNow();
    if (registry === undefined || typeof registry !== 'object') {
      log({ step: 'pin-skipped', title, sessionId: newSessionId, ok: false, error: '宿主没有 workspaceRegistry 服务，跳过置顶' });
      return;
    }
    if (oldSessionId !== null && oldSessionId !== newSessionId && typeof registry.unpinSession === 'function') {
      try {
        await registry.unpinSession(oldSessionId);
        log({ step: 'unpin-old', title, sessionId: oldSessionId, ok: true });
      } catch (error) {
        log({ step: 'unpin-old', title, sessionId: oldSessionId, ok: false, error: messageOf(error) });
      }
    }
    if (typeof registry.pinSession !== 'function') {
      log({ step: 'pin-skipped', title, sessionId: newSessionId, ok: false, error: 'workspaceRegistry 没有 pinSession，跳过置顶' });
      return;
    }
    try {
      await registry.pinSession(newSessionId);
      log({ step: 'pinned', title, sessionId: newSessionId, ok: true });
    } catch (error) {
      log({ step: 'pinned', title, sessionId: newSessionId, ok: false, error: messageOf(error) });
    }
  }

  /** 交接主流程：固定顺序，任何失败都折成 { ok:false, ... }，不抛给宿主。 */
  async function runHandoff(args, exec) {
    const rejected = guard(args, exec);
    if (rejected !== null) return rejected;
    // 守卫已确认调用方 cwd 命中某个已登记项目；本次交接只动这个项目的账本
    const project = projectOf(exec);
    if (project === null) {
      // 守卫已按登记表判过 cwd；走到这里只剩「拿不到 cwd」一种（cwd 为空时守卫放行）。
      // 码与文案跟 dsh-bridge\guard.js 的 cwd 越界那句保持一致（P48 清偿 G62）。
      const roots = readRegistry(registryFile)['项目'].map(item => item['根']).join('、');
      return {
        ok: false,
        error: pluginError(
          'HandoffProjectError',
          'not_registered',
          `指挥工具只在已登记的工程根下用；当前 cwd=${String(takeCwd(exec))}；已登记的根：${roots}。要在这个目录用，把它的根与账本写进 ${registryFile}。`,
        ),
      };
    }
    const root = project['根'];
    // 项目名：登记表命中的那条的「名」；没写就用工程根目录名。
    const projectName = nonEmpty(project['名']) || path.basename(root) || root;
    const { ledgerFile, lockFile, briefScript, packageScript, packageFile, cardFile, minutesFile, ledgerScript } = pathsOf(project);
    const openCwd = root;
    const note = nonEmpty(args?.note);
    const nextBatch = nonEmpty(args?.nextBatch);
    const startedAt = new Date();
    // 本调用方：成功行也记，出了事能查出「谁发起的」。
    const fromSessionId = takeSessionId(exec);
    const writeLog = (entry) => appendLog({ fromSessionId, ...entry });
    // 生成后进入的任何失败/中间态分支都同步带「接班卡」；生成前失败不带这个字段。
    let lastCardField;
    // P193：首轮接班卡新鲜成功后尝试纪要；生成后进入的返回分支同步带「交班纪要」。
    let lastMinutesField;

    try {
      // ① 锁：未过期时先对账本——只有账本真的写成，才允许返回 ok:true
      const lockRead = readJsonFile(lockFile);
      if (lockRead.exists && lockRead.value !== null && typeof lockRead.value === 'object') {
        const lock = lockRead.value;
        const expiresAt = Date.parse(nonEmpty(lock.expiresAt));
        if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
          const existing = nonEmpty(lock.toSessionId);
          const ledgerSessionId = readOrchestratorId(ledgerFile);

          // 真成功：账本.总控.sessionId 就是锁里那个新窗 → 一个字节都不改，直接复用
          if (existing !== '' && ledgerSessionId === existing) {
            // P300：复用前先验 state 新鲜度；存在但不新鲜/版本不符/批次不符时不把旧卡旧纪要当本次成果。
            const reuseState = inspectStateFreshness(ledgerFile, root);
            const reuseStateBlocked = reuseState.present && !reuseState.ok;
            let existingCard = null;
            if (!reuseStateBlocked) {
              try {
                if (fs.statSync(cardFile).isFile()) existingCard = cardFile;
              } catch {
                existingCard = null;
              }
            }
            const lockStartedMs = Date.parse(nonEmpty(lock.at));
            const existingMinutes = reuseStateBlocked
              ? null
              : usableMinutesFile(minutesFile, Number.isFinite(lockStartedMs) ? lockStartedMs : undefined);
            const staleNote = `没生成：状态过期（${reuseState.reason}）`;
            writeLog({
              step: 'lock-reused',
              sessionId: existing,
              ok: true,
              ledgerWritten: true,
              接班卡: reuseStateBlocked ? staleNote : existingCard,
              交班纪要: existingMinutes,
              ...(reuseStateBlocked ? { 状态过期: reuseState.reason } : {}),
            });
            // 复用也是「交接成功」：顺手补一次置顶（幂等），上次置顶失败时这次能补上
            await pinNewOrchestrator(nonEmpty(lock.fromSessionId) || null, existing, writeLog, null);
            // 复用分支同样补挂项目工作区：旧版本交接出来的总控窗可能还在「未分组」。
            const reusedWorkspace = await projectWorkspaceNow(root, writeLog, null);
            await attachToWorkspace(reusedWorkspace, existing, writeLog, null);
            return {
              ok: true,
              reused: true,
              pending: false,
              ledgerWritten: true,
              sessionId: existing,
              title: null,
              note: null,
              // 复用分支不重跑脚本：上次交接已经生成过，文件在就报路径
              交接包: reuseStateBlocked ? staleNote : (fs.existsSync(packageFile) ? packageFile : null),
              接班卡: reuseStateBlocked ? staleNote : existingCard,
              交班纪要: reuseStateBlocked ? staleNote : existingMinutes,
              ...(reuseStateBlocked ? { 状态过期: reuseState.reason } : {}),
              lock,
            };
          }

          // 占位锁（toSessionId 为空）：上一次调用还在开窗，或开窗中途崩了。不报成功、不开第二个窗
          if (existing === '') {
            writeLog({ step: 'lock-pending', ok: false, error: 'toSessionId 为空' });
            return {
              ok: false,
              reused: true,
              pending: true,
              step: 'lock-pending',
              sessionId: null,
              title: null,
              error: pluginError(
                'HandoffLockError',
                'handoff_in_progress',
                `上一次交接还在进行中（锁已写、新窗还没开出来），本次没再开窗；等那一次返回，或锁过期（${nonEmpty(lock.expiresAt) || '时间未知'}）后再试。`,
              ),
              lock,
            };
          }

          // 账本还停在「上一次交接的旧总控」（或账本本来就没有总控）→ 中间态：
          // 窗已开、账本没写。下面先排掉「账本已被第三个总控接手」，其余一律按中间态返回。
          const lockFrom = nonEmpty(lock.fromSessionId) || null;
          if (ledgerSessionId !== null && ledgerSessionId !== lockFrom) {
            // 账本里已经是第三个总控：这把锁被后来的交接取代了，不补写、不重开
            writeLog({
              step: 'lock-ledger-mismatch',
              sessionId: existing,
              ok: false,
              error: `账本 总控.sessionId=${ledgerSessionId}`,
            });
            return {
              ok: false,
              reused: true,
              pending: true,
              step: 'lock-ledger-mismatch',
              sessionId: existing,
              title: null,
              error: pluginError(
                'HandoffLockError',
                'lock_ledger_mismatch',
                `锁里的新窗是 ${existing}，账本里的总控却是 ${ledgerSessionId}：这把锁已被别的交接取代，本次不动账本、不再开窗。`,
              ),
              lock,
            };
          }

          // 中间态：窗已开、账本没写（上次 set-orchestrator 失败）。不报成功、不重开窗，也不替人改账本
          writeLog({ step: 'lock-ledger-pending', sessionId: existing, ok: false, error: '账本未写' });
          return {
            ok: false,
            reused: true,
            pending: true,
            step: 'ledger-write',
            sessionId: existing,
            title: null,
            error: pluginError(
              'HandoffLedgerError',
              'ledger_write_pending',
              `上次交接已开出新窗 ${existing}（锁 expiresAt=${nonEmpty(lock.expiresAt) || '时间未知'}），但账本没写成：本次没有重开窗，也不会当成功返回。`
                + `修法：手工跑 记账.py set-orchestrator --session ${existing} 补写账本，再调 handoff 就会走「账本已写」的复用分支；或等锁过期后重新交接。`,
            ),
            lock,
          };
        }
        writeLog({ step: 'lock-expired', ok: true, error: null });
      } else if (lockRead.exists) {
        writeLog({ step: 'lock-unreadable', ok: false, error: messageOf(lockRead.error) });
      }

      // P193：已经越过锁复用分支，这是一次新交接。简报刷新前先让上一份派生纪要失效；
      //      即使随后简报失败、接班卡失败或模型失败，也不把上一任的经验当成这一轮的材料。
      // P23：失效前先读旧纪要正文，作为本轮生成时“合并上一份仍成立事实”的输入。
      const previousMinutes = readMaterialText(minutesFile);
      const minutesInvalidation = invalidateMinutesFile(minutesFile);

      // ② 刷新简报：失败即返回，不写锁、不动账本
      const briefRun = runScript(briefScript, [], root);
      if (!briefRun.ok) {
        writeLog({ step: 'brief', ok: false, error: briefRun.message });
        return {
          ok: false,
          step: 'brief',
          error: pluginError('HandoffBriefError', 'brief_failed', briefRun.message),
        };
      }

      // ③ 旧总控 sessionId 与前缀：账本读不出来就停手
      const ledgerRead = readJsonFile(ledgerFile);
      if (!ledgerRead.exists || ledgerRead.value === null || typeof ledgerRead.value !== 'object') {
        const message = ledgerRead.exists
          ? messageOf(ledgerRead.error)
          : `账本不存在：${ledgerFile}`;
        writeLog({ step: 'ledger-read', ok: false, error: message });
        return {
          ok: false,
          step: 'ledger-read',
          error: pluginError('HandoffLedgerError', 'ledger_unreadable', message),
        };
      }
      const ledger = ledgerRead.value;
      const oldSessionId = nonEmpty(ledger?.总控?.sessionId) || null;

      const label = batchLabel(nonEmpty(ledger?.批次), nextBatch);
      // P115：标题写「总控·第 N 任」（N = 账本接手轮次 + 1），新总控窗一眼能和上一任区分开。
      const title = clipTitle(handoffTitle(ledger?.总控?.接手轮次));
      const extras = [];
      // 下一批名照 batchLabel 归一后再写进备注（nextBatch 给 "2" / "b2" 都写 B2）。
      if (nextBatch !== '') extras.push(`下一批：${label}`);
      if (note !== '') extras.push(`交接备注：${note}`);

      // ④ 先写锁占位：此后任何并发调用都只会看到「交接进行中」，不会再开一个窗
      const lock = {
        at: isoLocal(startedAt),
        fromSessionId: oldSessionId,
        toSessionId: null,
        ledgerWritten: false,
        expiresAt: isoLocal(new Date(startedAt.getTime() + LOCK_TTL_MS)),
      };
      try {
        writeJsonAtomic(lockFile, lock);
      } catch (error) {
        const message = messageOf(error);
        writeLog({ step: 'lock-write', ok: false, error: message });
        return {
          ok: false,
          step: 'lock-write',
          error: pluginError('HandoffLockError', 'lock_write_failed', message),
        };
      }
      writeLog({ step: 'lock-written', title, ok: true, fromSessionId: oldSessionId });
      // 本次 ④ 写下的 at：写账本前用它认「锁还是不是我的」。
      const lockAt = lock.at;

      // ④.5 同一次生成调用拿详版与接班卡：必须在开窗之前跑完，启动指令只引用本次新鲜写出的材料。
      //      接班卡先让上一份派生文件失效；详版/接班卡各自失败都不阻断交接，交给 briefBody 分级降级。
      const packageRun = generatePackage(root, packageScript, packageFile, cardFile, { invalidateCard: true });
      // P300：新状态生成器同笔写 现状.json；存在但不新鲜（输入/版本/批次/根不符）时本次卡与详版都不算新鲜。
      const stateAfterPackage = inspectStateFreshness(ledgerFile, root);
      if (stateAfterPackage.present && !stateAfterPackage.ok) {
        const staleReason = `状态过期：${stateAfterPackage.reason}`;
        packageRun.ok = false;
        packageRun.path = null;
        packageRun.message = staleReason;
        packageRun.cardOk = false;
        packageRun.cardPath = null;
        packageRun.cardMessage = staleReason;
      }
      writeLog({
        step: 'package',
        title,
        ok: packageRun.ok,
        error: packageRun.ok ? null : packageRun.message,
      });
      writeLog({
        step: '接班卡',
        title,
        attempt: 'initial',
        ok: packageRun.cardOk,
        ...(packageRun.cardOk ? { path: packageRun.cardPath } : { error: packageRun.cardMessage }),
      });
      lastCardField = packageRun.cardOk
        ? packageRun.cardPath
        : `没生成：${packageRun.cardMessage || '未知原因'}`;
      let minutesRun = { ok: false, reason: 'card_unavailable', durationMs: 0 };
      if (packageRun.cardOk === true) {
        if (minutesInvalidation.ok !== true) {
          minutesRun = {
            ok: false,
            reason: 'write_error',
            durationMs: 0,
            detail: `上一份交班纪要无法失效：${minutesInvalidation.detail ?? '路径不可替换'}`,
          };
        } else {
          try {
            const cardTextForMinutes = readMaterialText(packageRun.cardPath);
            minutesRun = await generateHandoffMinutes({
              ctx,
              oldSessionId,
              hintSession: exec?.agent?.session ?? null,
              hintAgent: exec?.agent ?? null,
              file: minutesFile,
              settings: minutesSettings,
              previousMinutes,
              cardText: cardTextForMinutes,
            });
          } catch (error) {
            minutesRun = { ok: false, reason: 'model_error', durationMs: 0, detail: messageOf(error) };
          }
        }
        const minutesLogDetail = minutesRun.ok === true ? '' : shortMinutesDetail(minutesRun.detail);
        writeLog({
          step: '交班纪要',
          title,
          attempt: 'initial',
          ok: minutesRun.ok === true,
          ...(minutesRun.ok === true
            ? { path: minutesRun.path, chars: minutesRun.chars }
            : {
                reason: minutesRun.reason,
                error: minutesRun.reason,
                ...(minutesLogDetail === '' ? {} : { detail: minutesLogDetail }),
              }),
          durationMs: Number.isFinite(minutesRun.durationMs) ? minutesRun.durationMs : 0,
          ...(nonEmpty(minutesRun.provider) === '' ? {} : { provider: minutesRun.provider }),
          ...(nonEmpty(minutesRun.model) === '' ? {} : { model: minutesRun.model }),
          ...(nonEmpty(minutesRun.finishReason) === '' ? {} : { finishReason: minutesRun.finishReason }),
        });
        lastMinutesField = minutesRun.ok === true
          ? minutesRun.path
          : `没生成：${nonEmpty(minutesRun.reason) || 'model_error'}`;
      } else {
        // 卡没有新鲜成功：不拿旧会话去调纪要模型，启动指令走原详版/简报降级。
        lastMinutesField = '没生成：card_unavailable';
      }
      const statusState = inspectStateFreshness(ledgerFile, root);
      const handoffStatus = collectHandoffStatus(
        root, ledgerFile,
        statusState.ok ? statusState.state.ledger : ledger,
        statusState.ok ? statusState.state : null,
      );
      const starting = briefBody(root, projectName, packageRun, {
        ok: packageRun.cardOk === true,
        path: packageRun.cardPath,
        message: packageRun.cardMessage,
      }, {
        ok: minutesRun.ok === true,
        path: minutesRun.ok === true ? minutesRun.path : null,
      }, handoffStatus);
      const prompt = `${PREFIX}\n${extras.length === 0 ? starting : `${starting}\n\n${extras.join('\n')}`}`;
      // 宿主 44：工作区归属只认 workspaceId；解析不到（旧宿主/根不是工作区）退回 cwd。
      const workspace = await projectWorkspaceNow(openCwd, writeLog, title);
      const createTarget = {
        ...(workspace === null ? { cwd: openCwd } : { workspaceId: workspace.id }),
        ...(preset === '' ? {} : { agentPreset: preset }),
      };
      const opened = await deliver({
        title,
        prompt,
        timing: { kind: 'after', after_seconds: FALLBACK_DELAY_SECONDS },
        target: { kind: 'new', create: createTarget },
      });
      if (!opened.ok) {
        dropOwnLock(lockFile, lockAt);
        writeLog({ step: 'open', title, ok: false, error: opened.error?.message ?? null });
        return {
          ok: false,
          step: 'open',
          error: opened.error ?? pluginError('HandoffDeliveryError', 'open_failed', 'open window failed'),
          接班卡: lastCardField,
          交班纪要: lastMinutesField,
          ...(opened.receipt === undefined ? {} : { receipt: opened.receipt }),
        };
      }
      if (opened.targetSessionId === null) {
        dropOwnLock(lockFile, lockAt);
        writeLog({ step: 'open', title, ok: false, error: 'no targetSessionId' });
        return {
          ok: false,
          step: 'open',
          error: pluginError(
            'HandoffDeliveryError',
            'missing_target_session',
            'schedule run returned no lastDelivery.targetSessionId',
          ),
          接班卡: lastCardField,
          交班纪要: lastMinutesField,
          receipt: opened.receipt,
        };
      }
      const newSessionId = opened.targetSessionId;
      writeLog({ step: 'opened', title, sessionId: newSessionId, ok: true });
      // 建窗后补挂并复核：宿主按 workspaceId 建窗会自己入组，这里只兜底没有入组的情况。
      await attachToWorkspace(workspace, newSessionId, writeLog, title);

      // ⑤.5 写账本前再核一次锁（P103 主修）：锁必须是本次 ④ 写下、仍是占位的那一把。
      //      不是 → 这期间另一次交接已经接手（并发，或本单跑过了锁的 5 分钟有效期）：
      //      放弃写账本，返回冲突码；不删别人的锁，也绝不把账本改成自己这扇窗。
      if (!ownsLock(lockFile, lockAt)) {
        writeLog({ step: 'lock-conflict', title, sessionId: newSessionId, ok: false, error: '写账本前锁已被接手' });
        return {
          ok: false,
          reused: false,
          pending: true,
          step: 'lock-conflict',
          sessionId: newSessionId,
          title,
          messageId: opened.messageId,
          交接包: packageRun.ok ? packageRun.path : `没生成：${packageRun.message}`,
          接班卡: lastCardField,
          交班纪要: lastMinutesField,
          error: pluginError(
            'HandoffLockError',
            'handoff_lock_conflict',
            `交接锁已被另一次交接接手（本次 at=${lockAt}），本次没有写账本，账本仍是别人的总控。`
              + `本次开出来的窗 ${newSessionId} 没被记成总控；要用它就在那扇窗点接管。`,
          ),
        };
      }

      // ⑥ 写账本；失败或复核不过时窗口已开，人不丢：带 sessionId 返回，锁记「窗已开、账本未写」防再开窗
      const setRun = runScript(ledgerScript, ['set-orchestrator', '--session', newSessionId], root);
      const ledgerNow = setRun.ok ? readOrchestratorId(ledgerFile) : null;
      if (!setRun.ok || ledgerNow !== newSessionId) {
        const message = setRun.ok
          ? `记账.py set-orchestrator 退出码 0，但复核 账本.总控.sessionId=${String(ledgerNow)}，不是 ${newSessionId}`
          : setRun.message;
        // 补锁前再看一眼：跑记账脚本这几秒里锁若已被别人接手，不覆盖它的锁（本次失败只留日志与返回值）
        if (ownsLock(lockFile, lockAt)) {
          try {
            writeJsonAtomic(lockFile, { ...lock, toSessionId: newSessionId, ledgerWritten: false });
          } catch {
            // 锁补写失败不改变返回内容
          }
        }
        writeLog({ step: 'ledger-write', title, sessionId: newSessionId, ok: false, error: message });
        return {
          ok: false,
          reused: false,
          pending: true,
          step: 'ledger-write',
          sessionId: newSessionId,
          title,
          messageId: opened.messageId,
          // 窗已开、账本没写：交接包照旧报给调用方（启动指令已经带着它投出去了）
          交接包: packageRun.ok ? packageRun.path : `没生成：${packageRun.message}`,
          接班卡: lastCardField,
          交班纪要: lastMinutesField,
          error: pluginError(
            'HandoffLedgerError',
            setRun.ok ? 'ledger_verify_failed' : 'ledger_write_failed',
            message,
          ),
        };
      }
      // P305：set-orchestrator 回读确认成功后才发统一失效（失败路径已在上方返回）。
      invalidatePromptContext([ledgerFile]);

      // ⑥.2 账本复核通过才记继承（P103）：写账本失败时这扇窗不进「会话」「继承」，
      //      switch 就不会按「账本总控非空 + 在继承里」把它判成员工窗；它仍是普通窗，可以自己接管。
      inheritSession(newSessionId, fromSessionId);

      const finalLock = { ...lock, toSessionId: newSessionId, ledgerWritten: true };
      // 锁补写成「账本已写」：写失败只留日志痕（账本已经写成，下次调用按账本判定，不会假成功）
      let lockWriteError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          writeJsonAtomic(lockFile, finalLock);
          lockWriteError = null;
          break;
        } catch (error) {
          lockWriteError = error;
        }
      }
      if (lockWriteError !== null) {
        writeLog({ step: 'lock-update', title, sessionId: newSessionId, ok: false, error: messageOf(lockWriteError) });
      }
      writeLog({ step: 'ledger-written', title, sessionId: newSessionId, ok: true });

      // ⑥.7 置顶（P71）：新总控排到分组最上面，旧总控的置顶取消。
      //      账本已经写成，置顶只是界面顺序：两步失败都只记日志，不改交接结果，也不新增返回字段。
      await pinNewOrchestrator(oldSessionId, newSessionId, writeLog, title);

      // ⑥.5/⑥.6（P291）：不再无条件重跑简报与交接包生成器；统一调 记账.py refresh-derived --json，
      //      由输入摘要 stamp 决定是否真跑（set-orchestrator 成功时通常已刷新过 → 跳过）。失败只降级、不改交接结果。
      const derivedRun = runScript(ledgerScript, ['refresh-derived', '--json'], root);
      let derivedResult = null;
      {
        const lines = String(derivedRun.stdout ?? '').trim().split(/\r?\n/u).filter(Boolean);
        for (let index = lines.length - 1; index >= 0 && derivedResult === null; index -= 1) {
          try {
            const value = JSON.parse(lines[index]);
            if (value !== null && typeof value === 'object' && Array.isArray(value.refreshed)) derivedResult = value;
          } catch { /* 忽略非 JSON 行 */ }
        }
      }
      const derivedPending = derivedResult !== null && Array.isArray(derivedResult.pending) ? derivedResult.pending : [];
      const briefRefreshOk = derivedResult !== null && derivedRun.ok && !derivedPending.includes('简报');
      const packageRefreshOk = derivedResult !== null && derivedRun.ok && !derivedPending.includes('交接包');
      const derivedErrorOf = () => {
        if (derivedResult === null || !derivedRun.ok) return clipText(derivedRun.message || 'refresh-derived 失败', 300);
        return `派生待刷新（${derivedPending.join('、') || '未知'}）`;
      };
      writeLog({
        step: 'brief-refreshed',
        title,
        sessionId: newSessionId,
        ok: briefRefreshOk,
        error: briefRefreshOk ? null : derivedErrorOf(),
      });
      writeLog({
        step: 'package-refreshed',
        title,
        sessionId: newSessionId,
        ok: packageRefreshOk,
        error: packageRefreshOk ? null : derivedErrorOf(),
      });
      // P300：⑥.6 后按 state 的 inputs.hash/版本/批次/根再核一次新鲜度；失配且重跑失败 → 不把旧卡当本次成果。
      const stateAfterRefresh = inspectStateFreshness(ledgerFile, root);
      const stateFreshAfterRefresh = !stateAfterRefresh.present || stateAfterRefresh.ok;
      const cardAfterRefreshOk = packageRefreshOk && fs.existsSync(cardFile) && stateFreshAfterRefresh;
      const cardAfterRefreshError = !stateFreshAfterRefresh
        ? `状态过期：${stateAfterRefresh.reason}`
        : (packageRefreshOk
          ? (packageRun.cardMessage || '接班卡未生成')
          : derivedErrorOf());
      writeLog({
        step: '接班卡',
        title,
        sessionId: newSessionId,
        attempt: 'refreshed',
        ok: cardAfterRefreshOk,
        ...(cardAfterRefreshOk ? { path: cardFile } : { error: cardAfterRefreshError }),
      });
      // 交接包结果：④.5 成功就以它为准；④.5 失败而刷新后文件已新鲜存在才改用刷新结果；都不行报首次原因。
      const packageResult = !stateFreshAfterRefresh
        ? { ok: false, path: null, message: `状态过期：${stateAfterRefresh.reason}` }
        : (packageRun.ok
          ? packageRun
          : (packageRefreshOk && fs.existsSync(packageFile)
            ? { ok: true, path: packageFile, message: null }
            : packageRun));
      // 接班卡同理：首次新鲜成功优先；首次失败而刷新后卡文件存在才报刷新路径；否则报首次原因。
      const cardResult = !stateFreshAfterRefresh
        ? { cardOk: false, cardPath: null, cardMessage: `状态过期：${stateAfterRefresh.reason}` }
        : (packageRun.cardOk
          ? packageRun
          : (packageRefreshOk && fs.existsSync(cardFile)
            ? { cardOk: true, cardPath: cardFile, cardMessage: null }
            : packageRun));
      const finalCardField = cardResult.cardOk
        ? cardResult.cardPath
        : `没生成：${cardResult.cardMessage || '未知原因'}`;
      lastCardField = finalCardField;

      // ⑦ 交接后自检：新窗必须跑在配的预设上。不是就记 preset-mismatch、返回里带 warning，
      //    但不回滚——总控已经换过去了，回滚比带着告警继续更糟，让新总控自己知道。
      //    config.preset 为空表示不指定预设（落回宿主默认），此时不自检。
      const presetCheck = preset === '' ? null : await checkPreset(newSessionId, preset);
      if (presetCheck === null) {
        writeLog({ step: 'preset-skipped', title, sessionId: newSessionId, ok: true, error: 'config.preset 为空' });
      } else if (presetCheck.ok) {
        writeLog({ step: 'preset-ok', title, sessionId: newSessionId, ok: true });
      } else {
        writeLog({ step: 'preset-mismatch', title, sessionId: newSessionId, ok: false, error: presetCheck.message });
      }

      // ⑧ 旧总控停单
      let stopOld;
      if (oldSessionId === null) {
        stopOld = { ok: false, skipped: true, reason: '账本里没有旧总控 sessionId' };
        writeLog({ step: 'stop-old', title, ok: false, error: stopOld.reason });
      } else {
        const sent = await deliver({
          title: '交接停单',
          prompt: `${PREFIX}你已交接给 ${newSessionId}，本轮起不再接单。`,
          timing: { kind: 'after', after_seconds: FALLBACK_DELAY_SECONDS },
          target: { kind: 'session', sessionId: oldSessionId },
        });
        stopOld = sent.ok
          ? { ok: true, messageId: sent.messageId, targetSessionId: sent.targetSessionId }
          : { ok: false, error: sent.error };
        writeLog({
          step: 'stop-old',
          title,
          sessionId: oldSessionId,
          ok: sent.ok,
          error: sent.ok ? null : sent.error?.message ?? null,
        });
      }

      // ⑨ 返回
      return {
        ok: true,
        reused: false,
        ledgerWritten: true,
        sessionId: newSessionId,
        title,
        messageId: opened.messageId,
        note: note === '' ? null : note,
        fromSessionId: oldSessionId,
        stopOld,
        lock: finalLock,
        preset: presetCheck,
        // 交接包：成功是绝对路径，失败是「没生成：原因」。失败不影响 ok:true（交接照常完成）。
        交接包: packageResult.ok ? packageResult.path : `没生成：${packageResult.message}`,
        // P190：接班卡新鲜成功的绝对路径；缺失/失败是「没生成：短原因」。失败不影响 ok:true。
        接班卡: finalCardField,
        // P193：交班纪要成功为绝对路径；任何失败是「没生成：短原因」，不影响交接结果与启动指令降级。
        交班纪要: lastMinutesField,
        ...(presetCheck === null || presetCheck.ok === true ? {} : { warning: presetCheck.message }),
      };
    } catch (error) {
      // 兜底：任何意外都不抛给宿主
      writeLog({ step: 'unexpected', ok: false, error: messageOf(error) });
      return {
        ok: false,
        step: 'unexpected',
        error: toError(error),
        ...(lastCardField === undefined ? {} : { 接班卡: lastCardField }),
        ...(lastMinutesField === undefined ? {} : { 交班纪要: lastMinutesField }),
      };
    }
  }

  // ---------- P84：上下文到阈值自动交接 ----------

  /** 自动交接的运行态：busy 防重入（交接进行中收到的事件一律忽略），lastAttempt 防连跳（同会话 5 分钟一次）。 */
  const autoState = { busy: false, lastAttempt: new Map() };

  /** 自测注入的假时钟；正式运行（config 里没有 now）走 Date.now。 */
  const clockNow = () => {
    try {
      return typeof config?.now === 'function' ? Number(config.now()) : Date.now();
    } catch {
      return Date.now();
    }
  };

  /** 会话 cwd：`session.header.cwd`（与 guard.takeCwd 同一字段）；读不到返回 null。 */
  const cwdOfSession = (session) => {
    const cwd = session?.header?.cwd;
    return typeof cwd === 'string' && cwd !== '' ? cwd : null;
  };

  /**
   * 设置里的自动交接阈值：每次收尾现读（改设置不用重启宿主）。
   * 文件不存在 / 坏了 / 值非法都按 0（关）——读不出设置时宁可不交接。
   */
  const autoThresholdNow = () => {
    try {
      const paths = settingsPathsNow(config);
      return handoffPercentOf(readSettings(paths.file, paths.log).settings.handoffAtContextPercent);
    } catch {
      return 0;
    }
  };

  /** 宿主的 tokenMeter 服务（contextPressure 的提供方）；没挂这个服务就返回 undefined，不抛。 */
  const tokenMeterNow = () => {
    try {
      const service = typeof ctx.get === 'function' ? ctx.get('tokenMeter') : undefined;
      if (service !== undefined && service !== null) return service;
    } catch {
      // 服务不存在就当没有
    }
    try {
      return ctx?.tokenMeter;
    } catch {
      return undefined;
    }
  };

  /** `session.requestContext()` 的现值（分母与 model 的唯一来源）；没有这个方法 / 抛错都返回 null。 */
  const requestContextOf = (session) => {
    try {
      const value = typeof session?.requestContext === 'function' ? session.requestContext() : null;
      return value !== null && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * 本会话是不是某个项目账本的总控（身份只看账本 总控.sessionId，与工具守卫同一口径）。
   * 先按 cwd 命中项目再比账本；读不到 cwd 才扫全部项目的账本。登记表 / 账本读不出一律当「不是」。
   */
  const orchestratorProjectOf = (sessionId, cwd) => {
    let registry;
    try {
      registry = readRegistry(registryFile);
    } catch {
      return null;
    }
    if (!registry.ok) return null;
    const byCwd = matchProject(registry, cwd);
    if (byCwd !== null) return readOrchestratorId(byCwd['账本']) === sessionId ? byCwd : null;
    for (const project of registry['项目']) {
      if (readOrchestratorId(project['账本']) === sessionId) return project;
    }
    return null;
  };

  /**
   * 一轮收尾后的自动交接判定与执行。返回 { action, reason, ... } 只用于自测与日志，不返回给宿主。
   * - 只认 turn/end + reason.kind === 'completed'；
   * - 阈值 0（关）→ 什么都不做，也不写日志（默认关，不刷日志）；
   * - 交接进行中 / 5 分钟内同会话已尝试过 → auto-skip（各一行）；
   * - 不是本项目总控 → 不写日志（员工窗每轮都会收尾，写了就是噪音）；
   * - 分母缺失 → auto-skip reason=no_context_window；没到点 → 不写日志；
   * - 到点 → 真交接：成功 auto-handoff、失败 auto-handoff-fail（带原文）。
   * 任何异常都在这里收住，绝不冒泡。
   */
  async function autoHandoffOnTurnEnd(session, event) {
    if (event?.type !== 'turn/end' || event?.data?.reason?.kind !== 'completed') {
      return { action: 'none', reason: 'not-completed-turn-end' };
    }
    const sessionId = nonEmpty(session?.id);
    if (sessionId === '') return { action: 'none', reason: 'no_session' };
    const threshold = autoThresholdNow();
    if (threshold <= 0) return { action: 'none', reason: 'off' };
    // 先认身份再谈冷却：交接成功后旧窗就不再是总控，它后面每轮的收尾应该在「不是总控」这一支静默掉，
    // 不能落成一行 cooldown 跳过（那会是交接后 5 分钟里每轮一行的噪音）。
    if (orchestratorProjectOf(sessionId, cwdOfSession(session)) === null) {
      return { action: 'none', reason: 'not_orchestrator' };
    }
    if (autoState.busy === true) {
      appendLog({ step: 'auto-skip', sessionId, reason: 'in_progress', threshold, ok: true });
      return { action: 'skip', reason: 'in_progress' };
    }
    const now = clockNow();
    const last = autoState.lastAttempt.get(sessionId) ?? 0;
    if (Number.isFinite(last) && last > 0 && now - last < AUTO_COOLDOWN_MS) {
      appendLog({ step: 'auto-skip', sessionId, reason: 'cooldown', threshold, waitedMs: now - last, ok: true });
      return { action: 'skip', reason: 'cooldown' };
    }

    // 分子：tokenMeter 的上下文压力；分母：requestContext 的 contextWindow（每次现读，不写死、不回落 1e6）
    let pressureTokens = Number.NaN;
    try {
      const meter = tokenMeterNow();
      const pressure = typeof meter?.contextPressure === 'function' ? meter.contextPressure(session) : null;
      pressureTokens = pressure === null || pressure === undefined ? Number.NaN : Number(pressure.pressureTokens);
    } catch (error) {
      appendLog({ step: 'auto-skip', sessionId, reason: 'no_pressure', threshold, error: messageOf(error), ok: false });
      return { action: 'skip', reason: 'no_pressure' };
    }
    const context = requestContextOf(session);
    const model = typeof context?.model === 'string' && context.model !== '' ? context.model : null;
    const contextWindow = context === null ? Number.NaN : Number(context.contextWindow);
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
      appendLog({
        step: 'auto-skip',
        sessionId,
        reason: 'no_context_window',
        threshold,
        pressureTokens: Number.isFinite(pressureTokens) ? pressureTokens : null,
        contextWindow: null,
        model,
        ok: false,
      });
      return { action: 'skip', reason: 'no_context_window' };
    }
    if (!Number.isFinite(pressureTokens) || pressureTokens <= 0) {
      appendLog({
        step: 'auto-skip',
        sessionId,
        reason: 'no_pressure',
        threshold,
        contextWindow,
        model,
        ok: false,
      });
      return { action: 'skip', reason: 'no_pressure' };
    }
    if (!reachedThreshold(pressureTokens, contextWindow, threshold)) {
      return { action: 'none', reason: 'below', percent: Math.round((pressureTokens / contextWindow) * 100) };
    }

    const percent = Math.round((pressureTokens / contextWindow) * 100);
    const note = `上下文 ${percent}% 自动交接`;
    // 先记「尝试过」再真交：交接失败（比如账本没写成）也不会在 5 分钟内被每轮重试一次。
    autoState.lastAttempt.set(sessionId, now);
    autoState.busy = true;
    try {
      const result = await runHandoff({ confirm: '交接', note }, { agent: { session } });
      if (result !== null && typeof result === 'object' && result.ok === true) {
        appendLog({
          step: 'auto-handoff',
          sessionId,
          title: nonEmpty(result.title) || null,
          toSessionId: nonEmpty(result.sessionId) || null,
          ok: true,
          percent,
          threshold,
          pressureTokens,
          contextWindow,
          model,
          note,
        });
        return { action: 'handoff', ok: true, percent, threshold, pressureTokens, contextWindow, model };
      }
      const message = messageOf(result?.error?.message ?? result?.error ?? result);
      appendLog({
        step: 'auto-handoff-fail',
        sessionId,
        ok: false,
        percent,
        threshold,
        pressureTokens,
        contextWindow,
        model,
        note,
        error: message,
      });
      return { action: 'handoff', ok: false, percent, error: message };
    } catch (error) {
      appendLog({
        step: 'auto-handoff-fail',
        sessionId,
        ok: false,
        percent,
        threshold,
        pressureTokens,
        contextWindow,
        model,
        note,
        error: messageOf(error),
      });
      return { action: 'handoff', ok: false, percent, error: messageOf(error) };
    } finally {
      autoState.busy = false;
    }
  }

  /**
   * `session/event` 监听器：把判定整段包住，异常只落一行日志，绝不冒泡到宿主的 append 流程。
   * 返回值是给自测 await 用的；宿主（fire-and-forget）不看它。
   */
  const onSessionEvent = (session, event) => autoHandoffOnTurnEnd(session, event).catch((error) => {
    try {
      appendLog({
        step: 'auto-handoff-fail',
        sessionId: nonEmpty(session?.id) || null,
        ok: false,
        error: messageOf(error),
      });
    } catch {
      // 连日志都写不进去就算了：这一轮照旧跑完
    }
    return { action: 'error', reason: messageOf(error) };
  });

  // 挂在新宿主上：只有 turn/end（且 completed）会走到上面的判定，别的 session/event 一行日志都不写。
  if (typeof ctx.on === 'function') {
    ctx.on('session/event', onSessionEvent);
  }

  /** 工具参数：nextBatch、note，外加守卫要的 confirm（兼容旧的中文写法「确认」）。 */
  ctx.tools.register({
    name: 'handoff',
    description: '只有总控能用；普通任务不要调用，调用会被拒绝（not_registered / not_orchestrator）。'
      + '一键换总控：刷新简报 → 同一次生成详版交接包与窄版接班卡（账本\\接班卡.md，≤4000字）→ 仅在卡本轮新鲜成功后于开窗前用无工具辅助模型生成交班纪要（账本\\交班纪要.md，固定声明与七节，硬上限≤3000字、内容目标≤2000字，只写账本之外；输入含旧会话、工具结果摘录、上一份纪要与当前接班卡，总量≤24000、单条≤6000）→ 按 config.preset 开新总控窗并把本轮新鲜成功的接班卡与交班纪要正文内嵌进启动首条消息，路径同时列在资料清单供追溯，提示「首轮读消息内材料报现状即停：不派单/不清挂账/不重启/不核对账本/不主动复盘」 → 把新 sessionId 写进账本 → 自检新窗预设 → 给旧总控投一条停止接单 → 返回新窗口标签与「接班卡」路径或失败原因。'
      + '纪要与接班卡失败或内嵌正文读取失败时退回只按路径读的现有降级，过期或失败纪要不内嵌；卡缺失或失败不调用纪要模型并退回原详版/简报。两份派生材料都先失效，本次未新鲜写出就不算成功；纪要失败不阻断交接。'
      + '参数必须带 confirm:"交接"（字符串完全相等）：没给返回 need_confirm，给了但不对返回 confirm_mismatch，两种情况都不写锁、不动账本。'
      + '5 分钟内的重复调用：账本已写成 → ok:true, reused:true；账本没写成（上次写账本失败）→ ok:false, code:"ledger_write_pending"，不会重开窗。'
      + '写账本前锁已被另一次交接接手 → ok:false, code:"handoff_lock_conflict"：本次不写账本、不删别人的锁。',
    parameters: {
      type: 'object',
      properties: {
        nextBatch: {
          type: 'string',
          description: '下一批次名，如 B2；只影响启动指令尾部那行备注，不改账本、也不再进新会话标题（标题是「总控·第 N 任」）。',
        },
        note: {
          type: 'string',
          description: '交接备注，附在新总控启动指令之后投递。省略则不附。',
        },
        confirm: {
          type: 'string',
          description: '逐字 `交接`；这是换人的显式确认。缺了返回 need_confirm，值不对返回 confirm_mismatch。',
        },
        '确认': {
          type: 'string',
          description: 'confirm 的中文别名；confirm 优先，两个都给时只看 confirm。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute(args, exec) {
      return runHandoff(args, exec);
    },
  });

  // 可选：斜杠命令。宿主命令名文法只允许 ASCII 小写，故注册 /handoff（`/交接` 无法解析）。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], (commandCtx) => {
      commandCtx.effect(function* registerHandoffCommand() {
        yield commandCtx.commands.register({
          name: 'handoff',
          description: '一键换总控：刷新简报、按卡新鲜成功生成交班纪要、开新总控窗、写账本、给旧总控发停单通知',
          input: { hint: '[B2] [备注]' },
          handler: async (invocation) => {
            const raw = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : '';
            const parts = raw === '' ? [] : raw.split(/\s+/u).filter(Boolean);
            const executed = await runHandoff({
              ...(parts.length === 0 ? {} : { nextBatch: parts[0] }),
              ...(parts.length <= 1 ? {} : { note: parts.slice(1).join(' ') }),
              confirm: '交接',
            }, { agent: invocation?.agent });
            if (executed.ok === true && executed.reused === true) {
              const label = nonEmpty(executed.title);
              return {
                kind: 'success',
                text: label === ''
                  ? `已有交接：${String(executed.sessionId)}`
                  : `已有交接：${String(executed.sessionId)}（${label}）`,
              };
            }
            if (executed.ok !== true) {
              return {
                kind: 'error',
                text: `交接失败（${String(executed.step ?? 'unknown')}）：${String(executed.error?.message ?? 'unknown error')}`,
              };
            }
            return {
              kind: 'success',
              text: `已交接 → ${String(executed.title)}（${String(executed.sessionId)}）`,
            };
          },
        });
      }, 'handoff command');
    });
  }
}
