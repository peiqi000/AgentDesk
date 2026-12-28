/**
 * @local/dsh-discuss — 宿主半侧（商讨）。
 *
 * 只做一件事：给浏览器半侧开一条本地通道 `/api/dsh-discuss-links`，
 * 让它把「新开的商讨窗 → 源会话」这条关系写进 `storages\discuss-links.json`。
 *
 * 通道协议照 P9 的 Connection 信封：POST 进来
 *   { type:'client-request', rpcId, method:'dsh-discuss-links', payload:{ op:'link', parent, child, title? } }
 * 回去 server-response 信封，result 为 { ok:true, value } 或 { ok:false, error:{ code, message, details } }。
 *
 * 两个宿主工具（read_source / sync_to_source）不在这里注册：它们只属于「商讨」预设，
 * 由 ./preset.js 在预设作用域里注册，普通窗的工具表里根本不存在。
 *
 * P198 起登记「新商讨窗 → 源会话」时只投一份《项目现状卡》：按新窗 cwd 只读本项目正式账本，
 * 同步现算后走 `agent.inject` + `sessions.flush` 写进新窗；不自动注入源会话正文或摘要。
 */

import {
  DEFAULT_LINKS_FILE,
  SESSION_ID,
  addLink,
  nonEmpty,
  readLinks,
  textOf,
} from './guard.js';

import { injectContextForLink } from './ctx-inject.js';

export const name = 'dsh-discuss';

/** 依赖 Host 的 connection 服务（Fetch 路由注册点）。 */
export const inject = ['connection'];

/** 路由路径（共享 /api 通道下的精确路径）。 */
const ROUTE_PATH = '/api/dsh-discuss-links';

/** 失败结果：Connection 要求 code / message / details 三者齐备。 */
function fail(code, message) {
  return { ok: false, error: { code, message, details: {} } };
}

/** 统一 JSON 响应。 */
function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/**
 * 注册链接通道。
 * @param ctx 宿主上下文（需要 connection 服务）
 * @param config patch 行里的 config，取 linksFile
 */
export function apply(ctx, config) {
  const file = nonEmpty(config?.linksFile) || DEFAULT_LINKS_FILE;

  const handle = (op, payload) => {
    const request = payload !== null && typeof payload === 'object' ? payload : {};
    if (op === 'link') {
      const parent = nonEmpty(request.parent);
      const child = nonEmpty(request.child);
      if (!SESSION_ID.test(parent) || !SESSION_ID.test(child)) {
        return fail('discuss/bad-request', 'parent 与 child 都必须是会话 id（session- 开头）。');
      }
      try {
        const links = addLink(file, child, parent);
        // P198：登记成功后只把本项目《项目现状卡》排进新窗（不阻塞链接回执——
        // 客户端拿到回执才 openSession，新窗的活服务 agent 那时才建出来）。
        // cwd 仅作提示；真正取数优先用新窗 agent 会话头里的 cwd。
        startContextInjection(ctx, child, parent, config, nonEmpty(request.cwd));
        return { ok: true, value: { child, parent, 建于: links[child]['建于'], file, 现状卡注入: '已排入' } };
      } catch (error) {
        return fail('discuss/write-failed', `写 discuss-links.json 失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (op === 'list') {
      return { ok: true, value: { file, links: readLinks(file) } };
    }
    return fail('discuss/unknown-op', `未知操作：${String(op)}`);
  };

  const dispose = ctx.connection.fetch.register({
    path: ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let envelope;
      try {
        envelope = await request.json();
      } catch {
        return json(400, { error: 'invalid json' });
      }
      const rpcId = typeof envelope?.rpcId === 'string' ? envelope.rpcId : '';
      const payload = envelope?.payload;
      const op = payload !== null && typeof payload === 'object' ? payload.op : undefined;
      return json(200, { type: 'server-response', rpcId, result: handle(op, payload) });
    },
  });
  ctx.effect(() => dispose, 'dsh-discuss: /api/dsh-discuss-links route');

  registerForkProbe(ctx);
}

/* ─────────────────────── 开窗衔接：只注入项目现状卡（只写新窗） ─────────────────────── */

/** 已经排过现状卡注入的子会话：同一个商讨窗只投一次。 */
const INJECTED_CHILDREN = new Set();

/**
 * 把本项目《项目现状卡》投进刚登记的商讨窗。
 *
 * - 只写 `child`（新窗）；不读 `parent`（源会话）的任何消息，只把它记入日志关联。
 * - 本地现算与投递异步收口：失败由注入模块向新窗写「项目现状卡未生成：原因」，
 *   不重试、不在源窗补投、不影响开窗。
 *
 * @param ctx 宿主上下文
 * @param child 新商讨窗 sessionId
 * @param parent 源会话 sessionId
 * @param config patch 里的 config（可给 registryFile / generatorPath / python / agentWaitMs / cardTimeoutMs）
 * @param cwdHint 登记时带上的新窗 cwd 提示；agent 出现后优先用其会话头 cwd
 */
function startContextInjection(ctx, child, parent, config, cwdHint = '') {
  if (INJECTED_CHILDREN.has(child)) {
    ctx.logger?.info?.(`dsh-discuss: 项目现状卡注入跳过（该窗已投过）新窗=${child}`);
    return;
  }
  INJECTED_CHILDREN.add(child);
  void injectContextForLink({ ctx, childId: child, sourceId: parent, config, cwd: cwdHint }).catch(() => {
    // 注入模块自己收口并记日志；这里只保证不冒出未处理的 Promise 拒绝
  });
}

/* ─────────────────────── fork 探针（只读诊断） ─────────────────────── */

/** 探针路由：GET /api/discuss-fork-probe?sessionId=<id>。 */
const PROBE_PATH = '/api/discuss-fork-probe';

/** 探针认的方法；非 GET 由自己回 405 中文报错，不交给宿主兜底。 */
const PROBE_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

/** token 折算口径（写进返回体，避免下游自己猜）。 */
const TOKEN_METHOD = '汉字×1 + 其余/3.5，四舍五入（估算值，不是分词器计数）';

/** 汉字/全角符号的判定（只用于折算，不影响字符数）。 */
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/u;

/** 估算 token 数。 */
function estimateTokens(parts) {
  let han = 0;
  let rest = 0;
  for (const part of parts) {
    if (typeof part !== 'string' || part === '') continue;
    for (const ch of part) {
      if (HAN.test(ch)) han += 1;
      else rest += 1;
    }
  }
  return Math.round(han + rest / 3.5);
}

/** Host 头里的主机名（去掉端口；IPv6 保留方括号）。 */
function hostnameOf(hostHeader) {
  if (typeof hostHeader !== 'string') return '';
  const raw = hostHeader.trim().toLowerCase();
  if (raw === '') return '';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end === -1 ? raw : raw.slice(0, end + 1);
  }
  const colon = raw.lastIndexOf(':');
  return colon === -1 ? raw : raw.slice(0, colon);
}

/** 只收本机直连请求：Host 是回环地址，且没有经代理转发。 */
function isLoopback(request) {
  const hostname = hostnameOf(request.headers.get('host') ?? '');
  const local = hostname === '127.0.0.1'
    || hostname === 'localhost'
    || hostname === '[::1]'
    || hostname === '::1';
  if (!local) return false;
  return nonEmpty(request.headers.get('x-forwarded-for') ?? '') === '';
}

/** 事件数组：raw log / surface 都按这个口径取。 */
function eventList(value) {
  if (Array.isArray(value)) return value;
  if (value === null || typeof value !== 'object') return null;
  for (const key of ['events', 'entries', 'log', 'records', 'items']) {
    if (Array.isArray(value[key])) return value[key];
  }
  return null;
}

/** 事件的序（拿不到返回 null）。 */
function seqOf(event) {
  if (event === null || typeof event !== 'object') return null;
  for (const value of [event.seq, event.data?.seq, event.meta?.seq, event.index]) {
    if (Number.isSafeInteger(value)) return value;
  }
  return null;
}

/** 事件正文：沿用 guard.textOf 口径（只算 text 块）。 */
function bodyOf(event) {
  if (typeof event === 'string') return event;
  if (event === null || typeof event !== 'object') return '';
  const data = event.data;
  const direct = textOf(data?.message ?? data);
  if (direct !== '') return direct;
  if (typeof data?.text === 'string') return data.text;
  if (typeof event.text === 'string') return event.text;
  return '';
}

/** 摘要节点判定：source.kind === 'compact-checkpoint'（兼容几种挂载位置）。 */
function isCheckpoint(event) {
  if (event === null || typeof event !== 'object') return false;
  const kinds = [event.source?.kind, event.data?.source?.kind, event.meta?.source?.kind, event.kind];
  if (kinds.some(kind => kind === 'compact-checkpoint')) return true;
  return [event.type, event.data?.type]
    .some(type => typeof type === 'string' && type.includes('compact-checkpoint'));
}

/** 形状描述：读不到时告诉调用方拿回来的到底是什么。 */
function shapeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `数组(${value.length})`;
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    return `对象{${keys.slice(0, 8).join(',')}}`;
  }
  return typeof value;
}

/** 把异常压成一句话。 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/** 探针主体：只读数，不建会话、不投递、不写盘。 */
async function probeFork(ctx, request) {
  if (request.method !== 'GET') {
    return json(405, { ok: false, error: `探针只接受 GET，收到 ${String(request.method)}。` });
  }

  const host = request.headers.get('host') ?? '（空）';
  if (!isLoopback(request)) {
    return json(403, { ok: false, error: `探针只接受本机请求：Host=${host}，x-forwarded-for=${nonEmpty(request.headers.get('x-forwarded-for') ?? '') || '（无）'}。` });
  }

  let sessionId = '';
  try {
    sessionId = nonEmpty(new URL(request.url).searchParams.get('sessionId') ?? '');
  } catch {
    sessionId = '';
  }
  if (sessionId === '') {
    return json(400, { ok: false, error: '缺少查询参数 sessionId（形如 session-xxxx）。' });
  }
  if (!SESSION_ID.test(sessionId)) {
    return json(400, { ok: false, error: `sessionId 形状不对：${sessionId}（应形如 session-xxxx）。` });
  }

  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined;
  if (query === undefined || query === null) {
    return json(503, { ok: false, error: '宿主没有 sessionQuery 服务，取不到会话数据面。' });
  }

  let rawOk = true;
  let rawList = null;
  let rawError = '';
  if (typeof query.readSession !== 'function') {
    rawOk = false;
    rawError = 'sessionQuery 上没有 readSession 方法（试过 query.readSession）：拿不到全量事件。';
  } else {
    try {
      const raw = await query.readSession(sessionId);
      rawList = eventList(raw);
      if (rawList === null) {
        rawOk = false;
        rawError = `readSession 返回的形状认不出（试过 .events/.entries/.log/.records/.items，实得 ${shapeOf(raw)}）。`;
      }
    } catch (error) {
      rawOk = false;
      rawError = `readSession 抛错：${messageOf(error)}`;
    }
  }

  let surface = null;
  let surfaceList = null;
  let surfaceError = '';
  try {
    surface = await query.readSurface(sessionId);
    surfaceList = eventList(surface);
    if (surfaceList === null) surfaceError = `readSurface 返回的形状认不出（实得 ${shapeOf(surface)}）。`;
  } catch (error) {
    surfaceError = `readSurface 抛错：${messageOf(error)}`;
  }

  const events = surfaceList ?? [];
  const bodies = [];
  const checkpoints = [];
  let surfaceChars = 0;
  let capturedThroughSeq = null;
  let maxSeq = null;
  for (const event of events) {
    const body = bodyOf(event);
    bodies.push(body);
    surfaceChars += body.length;
    const seq = seqOf(event);
    if (seq !== null && (maxSeq === null || seq > maxSeq)) maxSeq = seq;
    if (isCheckpoint(event)) checkpoints.push({ seq, chars: body.length });
  }
  // 已覆盖到的位置：取 surface 里最大的 seq；没有 seq 就退到事件条数。
  capturedThroughSeq = maxSeq !== null ? maxSeq : (events.length === 0 ? null : events.length);

  const body = {
    ok: true,
    sessionId,
    inheritedEventCount: rawList === null ? null : rawList.length,
    rawEvents: rawList === null ? null : rawList.length,
    surfaceEvents: surfaceList === null ? null : surfaceList.length,
    surfaceChars,
    surfaceTokensEst: estimateTokens(bodies),
    tokenMethod: TOKEN_METHOD,
    capturedThroughSeq,
    checkpoints,
    at: new Date().toISOString(),
  };
  if (rawOk === false) body.rawError = rawError;
  if (surfaceError !== '') body.surfaceError = surfaceError;
  return json(200, body);
}

/** 注册探针路由；没有 connection 服务就只记一条告警（不影响链接通道）。 */
function registerForkProbe(ctx) {
  if (ctx?.connection?.fetch?.register === undefined) {
    ctx?.logger?.warn?.('dsh-discuss: fork probe 跳过：ctx.connection.fetch.register 不可用');
    return false;
  }
  ctx.logger?.info?.(`dsh-discuss: fork probe 注册中 path=${PROBE_PATH} methods=${PROBE_METHODS.join(',')} requestBody=buffered`);
  const dispose = ctx.connection.fetch.register({
    path: PROBE_PATH,
    methods: PROBE_METHODS,
    /* 必须与 dsh-board 同口径：缺这一项时宿主的 requestBodyMode 返回 undefined，
       桥会把 GET 当流式请求体处理，new Request() 对 GET 带 body 抛错，兜底成空体 400。 */
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        return await probeFork(ctx, request);
      } catch (error) {
        return json(500, { ok: false, error: `探针内部异常：${messageOf(error)}` });
      }
    },
  });
  ctx.effect(() => dispose, 'dsh-discuss: /api/discuss-fork-probe route');
  ctx.logger?.info?.(`dsh-discuss: fork probe 已注册 path=${PROBE_PATH}`);
  return true;
}
