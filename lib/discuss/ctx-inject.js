/**
 * @local/dsh-discuss — 商讨窗开窗衔接（P198）。
 *
 * 每个新商讨窗只注入一份《项目现状卡》：等新窗的活服务 agent 出现后，按该窗 cwd
 * 只读本项目正式账本现算，再走 `agent.inject(message)` 放进 next-step 队列（不唤醒），
 * 用 `ctx.sessions.flush(agent.session)` 取得落盘承认。首次开窗衔接不读源会话消息、
 * 不调用辅助模型、不联网、不等待摘要，也不起后台生成任务；现状卡的本地计算由
 * `./现状卡.js` 同步收口。
 *
 * 消息来源用生产者自有的 `{kind:'discuss'}`（非 user、非退役的 plugin）：
 * - 宿主的上下文节点识别（source.kind !== 'user'）把它渲染成默认折叠的上下文行，
 *   不冒充真人发言，不铺满首屏；
 * - `read_source` 的 `dialogOf` 只收 source.kind='user'，这张卡天然不进入源会话摘要。
 *
 * 失败不阻断开窗：建卡/登记/账本出错时往同一新窗写一份带同样标识的「项目现状卡未生成：
 * <原因>」，仍可 flush；同一个窗只处理一次，重复 link、并发 link、同窗复用都不会重复注入。
 * 旧窗已落盘的卡不被改写，下一次新开窗才按最新账本重算。
 */

import { randomUUID } from 'node:crypto';
import { CARD_MARKER, CARD_SOURCE_KIND, FAIL_PREFIX, buildProjectCard, failureText } from './现状卡.js';

export { CARD_MARKER, CARD_SOURCE_KIND, FAIL_PREFIX };

/** 等新窗 agent 出现的轮询：间隔 / 总时长。只等本地活服务，不等模型。 */
export const POLL_INTERVAL_MS = 200;
export const POLL_TIMEOUT_MS = 8000;

/** 已经处理过开窗衔接的窗：同一窗只投一份卡或一份失败说明。 */
const HANDLED_CHILDREN = new Set();

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function loggerOf(logger) {
  const warn = typeof logger?.warn === 'function' ? logger.warn.bind(logger) : (...args) => console.warn(...args);
  const info = typeof logger?.info === 'function' ? logger.info.bind(logger) : (...args) => console.info(...args);
  return { warn, info };
}

/** 新窗要投的现状卡消息：每条有独立 id 供宿主 inbox 投影校验，source 标明是商讨生产者写入的上下文。 */
export function cardMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: CARD_SOURCE_KIND },
  };
}

/** 取一个宿主服务：先 ctx.get，退回直接属性。 */
export function serviceOf(ctx, name) {
  try {
    if (typeof ctx?.get === 'function') {
      const found = ctx.get(name);
      if (found !== undefined && found !== null) return found;
    }
  } catch {
    // 服务不存在就当没有
  }
  return ctx?.[name];
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等新窗的活服务 agent 出现（窗口打开后宿主才建 agent）。 */
async function waitAgent(agents, targetId, timeoutMs, intervalMs, sleep) {
  const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : POLL_TIMEOUT_MS;
  const step = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : POLL_INTERVAL_MS;
  const started = Date.now();
  for (;;) {
    let agent;
    try {
      agent = typeof agents?.get === 'function' ? agents.get(targetId) : undefined;
    } catch {
      agent = undefined;
    }
    if (agent !== undefined && agent !== null) return agent;
    if (Date.now() - started >= timeout) return undefined;
    await sleep(step);
  }
}

function cwdOfAgent(agent, fallback) {
  const headerCwd = nonEmpty(agent?.session?.header?.cwd);
  if (headerCwd !== '') return headerCwd;
  const direct = nonEmpty(agent?.session?.cwd);
  return direct !== '' ? direct : nonEmpty(fallback);
}

function baseResult(started, extra = {}) {
  return {
    ok: false,
    mode: '项目现状卡',
    reason: '',
    marker: CARD_MARKER,
    sourceKind: CARD_SOURCE_KIND,
    字数: 0,
    flush: false,
    回退: false,
    用时毫秒: Date.now() - started,
    ...extra,
  };
}

/**
 * 把一份文本投进新窗并拿 flush 承认。只写 targetId，不碰源会话。
 * @returns {Promise<{ok:boolean, reason:string, flush:boolean}>}
 */
async function deliver(agent, sessions, text) {
  try {
    if (typeof agent?.inject !== 'function') throw new Error('新窗 agent 上没有 inject 方法');
    await agent.inject(cardMessage(text));
  } catch (error) {
    return { ok: false, flush: false, reason: `投递抛错：${messageOf(error)}` };
  }
  try {
    if (typeof sessions?.flush !== 'function') throw new Error('宿主没有 sessions.flush');
    const flushed = (await sessions.flush(agent.session)) === true;
    return flushed
      ? { ok: true, flush: true, reason: '' }
      : { ok: false, flush: false, reason: 'flush 返回 false（未获落盘承认）' };
  } catch (error) {
    return { ok: false, flush: false, reason: `flush 抛错：${messageOf(error)}` };
  }
}

/**
 * 开窗衔接主体。每个 targetId 只处理一次；失败只往新窗留原因，不向外抛。
 *
 * @param options {{targetId:string, sourceId?:string, cwd?:string, agents:object, sessions:object,
 *   logger?:object, registryFile?:string, generatorPath?:string, python?:string, now?:number,
 *   idleEvents?:object[], idleEventFile?:string, runningEvents?:object[], runningEventFile?:string,
 *   timeoutMs?:number,
 *   pollTimeoutMs?:number, pollIntervalMs?:number, sleep?:Function}}
 */
export async function injectContext(options = {}) {
  const started = Date.now();
  const log = loggerOf(options.logger);
  const targetId = nonEmpty(options.targetId);
  const sourceId = nonEmpty(options.sourceId);

  if (targetId === '') {
    const reason = '新窗 id 缺失';
    log.warn(`dsh-discuss: 项目现状卡未注入 新窗=（空） 原因=${reason}`);
    return baseResult(started, { reason, skipped: false });
  }
  if (HANDLED_CHILDREN.has(targetId)) {
    log.info(`dsh-discuss: 项目现状卡注入跳过（该窗已处理过，不重复注入）新窗=${targetId}`);
    return baseResult(started, { reason: '该窗已处理过现状卡注入', skipped: true });
  }
  HANDLED_CHILDREN.add(targetId);

  const agent = await waitAgent(
    options.agents,
    targetId,
    options.pollTimeoutMs,
    options.pollIntervalMs,
    typeof options.sleep === 'function' ? options.sleep : defaultSleep,
  );
  if (agent === undefined) {
    const reason = `新窗没有活服务 agent（轮询 ${options.pollTimeoutMs ?? POLL_TIMEOUT_MS}ms 未出现）`;
    log.warn(`dsh-discuss: 项目现状卡未注入 新窗=${targetId} 原因=${reason}`);
    return baseResult(started, { reason, skipped: false });
  }

  const cwd = cwdOfAgent(agent, options.cwd);
  let built;
  if (cwd === '') {
    built = { ok: false, reason: '新窗没有工作目录', text: failureText('新窗没有工作目录'), chars: 0 };
  } else {
    try {
      built = buildProjectCard({
        cwd,
        registryFile: options.registryFile,
        generatorPath: options.generatorPath,
        python: options.python,
        now: options.now,
        timeoutMs: options.timeoutMs,
        idleEvents: options.idleEvents,
        idleEventFile: options.idleEventFile,
        runningEvents: options.runningEvents,
        runningEventFile: options.runningEventFile,
        sessionId: targetId,
      });
    } catch (error) {
      const reason = `建卡异常：${messageOf(error)}`;
      built = { ok: false, reason, text: failureText(reason), chars: 0 };
    }
  }

  if (built.ok === true) {
    const delivered = await deliver(agent, options.sessions, built.text);
    if (delivered.ok) {
      log.info(`dsh-discuss: 项目现状卡已注入 新窗=${targetId} 源=${sourceId || '（未记）'} cwd=${cwd} 字数=${built.chars} 截短=${built.truncated === true} flush=true 用时=${Date.now() - started}ms`);
      return baseResult(started, {
        ok: true,
        reason: '',
        chars: built.chars,
        字数: built.chars,
        截短: built.truncated === true,
        快照时间: built.snapshotAt,
        flush: true,
        回退: false,
        cwd,
      });
    }
    log.warn(`dsh-discuss: 项目现状卡投递失败 新窗=${targetId} 原因=${delivered.reason}`);
    return baseResult(started, {
      reason: delivered.reason,
      chars: built.chars,
      字数: built.chars,
      flush: false,
      回退: true,
      cwd,
    });
  }

  // 建卡失败：不阻断开窗，仍在新窗首轮写入带同一标识的短说明并 flush。
  const reason = nonEmpty(built.reason) || '未知原因';
  log.warn(`dsh-discuss: 项目现状卡未生成 新窗=${targetId} cwd=${cwd || '（空）'} 原因=${reason}`);
  const note = nonEmpty(built.text) ? built.text : failureText(reason);
  const delivered = await deliver(agent, options.sessions, note);
  if (delivered.ok) {
    log.info(`dsh-discuss: 项目现状卡未生成说明已注入 新窗=${targetId} flush=true 用时=${Date.now() - started}ms`);
    return baseResult(started, {
      reason,
      chars: Array.from(note).length,
      字数: Array.from(note).length,
      flush: true,
      noteDelivered: true,
      回退: true,
      cwd,
    });
  }
  log.warn(`dsh-discuss: 项目现状卡未生成说明也未能投递 新窗=${targetId} 原因=${delivered.reason}`);
  return baseResult(started, {
    reason,
    flush: false,
    noteDelivered: false,
    回退: true,
    cwd,
  });
}

/**
 * 宿主侧入口：从活服务取依赖，异常一律收口成返回值，绝不向外抛。
 * 每次点「商讨」只调一次；失败不影响开窗与链接登记。
 */
export async function injectContextForLink({ ctx, childId, sourceId, config, cwd }) {
  const started = Date.now();
  try {
    return await injectContext({
      targetId: childId,
      sourceId,
      cwd: nonEmpty(cwd) || nonEmpty(config?.cwd),
      agents: serviceOf(ctx, 'agents'),
      sessions: serviceOf(ctx, 'sessions'),
      logger: ctx?.logger,
      registryFile: nonEmpty(config?.registryFile) || undefined,
      generatorPath: nonEmpty(config?.generatorPath) || undefined,
      python: nonEmpty(config?.python) || undefined,
      timeoutMs: Number.isFinite(config?.cardTimeoutMs) ? config.cardTimeoutMs : undefined,
      idleEventFile: nonEmpty(config?.idleEventFile) || undefined,
      runningEventFile: nonEmpty(config?.runningEventFile) || undefined,
      now: Number.isFinite(config?.now) ? config.now : undefined,
      pollTimeoutMs: Number.isFinite(config?.agentWaitMs) ? config.agentWaitMs : POLL_TIMEOUT_MS,
    });
  } catch (error) {
    const reason = `内部异常：${messageOf(error)}`;
    try {
      ctx?.logger?.warn?.(`dsh-discuss: 项目现状卡注入失败 新窗=${childId} 原因=${reason}`);
    } catch {
      // 日志都写不了也绝不影响开窗
    }
    return baseResult(started, { reason, 回退: true });
  }
}
