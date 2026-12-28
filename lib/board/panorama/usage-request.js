/**
 * P319/P320：全景用量视图按需取数的进程内短 TTL 缓存与 in-flight 去重。
 *
 * 边界：
 * - 只存内存，不落盘、不写设置、不新增持久化；
 * - 只缓存 state:'ok' 的结果，降级/失败不缓存，用户重试会立即重新计算；
 * - 每个项目独立 key（名称 + 归一工程根 + 总控会话 + 环节与员工窗口），不同项目不串；
 * - 同一项目并发请求复用同一个 Promise（同一 key 只计算一次）；
 * - 逐会话聚合结果按持久层版本或短 TTL 复用，失败/未读完的会话不缓存；
 * - 实际取数走 usage.js 的 sessionQuery 只读方法与内嵌价表。
 */
import {
  USAGE_CACHE_TTL_MS,
  collectProjectUsages,
  createSessionUsageCache,
  normalizeUsageProjects,
} from './usage.js';
export { unavailableProjectUsages } from './usage.js';

function nowMsOf(now) {
  const value = typeof now === 'function' ? now() : Date.now();
  if (value instanceof Date) return value.getTime();
  const number = Number(value);
  return Number.isFinite(number) ? number : Date.now();
}

export function usageCacheKey(project) {
  const normalized = normalizeUsageProjects([project])[0];
  return JSON.stringify([normalized.name, normalized.root, normalized.controller, normalized.stages]);
}

/**
 * @param ctx 宿主上下文（ctx.get('sessionQuery')）
 * @param options { ttlMs?, now?, collectOptions?, sessionCache? }
 * @returns {{getUsage:Function, keyOf:Function, clear:Function, stats:object, ttlMs:number, sessionCache:object}}
 */
export function createUsageService(ctx, options = {}) {
  const ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : USAGE_CACHE_TTL_MS;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const baseCollectOptions = options.collectOptions !== null && typeof options.collectOptions === 'object'
    ? options.collectOptions
    : {};
  const sessionCache = options.sessionCache !== null && typeof options.sessionCache === 'object'
    ? options.sessionCache
    : createSessionUsageCache({ ttlMs, now });
  const cache = new Map();
  const inflight = new Map();
  const activeReads = new Set();
  const stats = { computes: 0, cacheHits: 0, inflightHits: 0 };

  /**
   * 取指定项目的 usage。projects 是所有登记项目的描述（用于准确归属与隔离），
   * targetIndex 指向请求项目；只读取该项目归属的会话。
   */
  function getUsage(projects, targetIndex = 0, callOptions = {}) {
    const list = Array.isArray(projects) ? projects : [projects];
    const index = Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex < list.length ? targetIndex : 0;
    const normalized = normalizeUsageProjects(list);
    const key = JSON.stringify([
      normalized[index].name,
      normalized[index].root,
      normalized[index].controller,
      normalized[index].stages,
    ]);
    const force = callOptions.force === true;
    const time = nowMsOf(now);
    const cached = cache.get(key);
    if (!force && cached !== undefined && time < cached.expiresAt) {
      stats.cacheHits += 1;
      return Promise.resolve(cached.value);
    }
    if (inflight.has(key)) {
      stats.inflightHits += 1;
      return inflight.get(key);
    }
    if (cached !== undefined) cache.delete(key);
    const promise = (async () => {
      stats.computes += 1;
      const result = await collectProjectUsages(ctx, normalized, {
        ...baseCollectOptions,
        ...(callOptions.collectOptions !== null && typeof callOptions.collectOptions === 'object'
          ? callOptions.collectOptions
          : {}),
        targetProjectIndex: index,
        now: new Date(nowMsOf(now)),
        sessionCache,
        activeReads,
      });
      const value = Array.isArray(result) ? result[0] : null;
      if (value?.state === 'ok' && value.skippedSessions === 0) {
        cache.set(key, { value, expiresAt: nowMsOf(now) + ttlMs });
      }
      return value;
    })();
    inflight.set(key, promise);
    const cleanup = () => {
      if (inflight.get(key) === promise) inflight.delete(key);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  return {
    getUsage,
    keyOf(projects, targetIndex = 0) {
      const list = Array.isArray(projects) ? projects : [projects];
      const index = Number.isInteger(targetIndex) && targetIndex >= 0 && targetIndex < list.length ? targetIndex : 0;
      return usageCacheKey(list[index]);
    },
    clear() {
      cache.clear();
      inflight.clear();
      sessionCache.clear();
    },
    stats,
    ttlMs,
    sessionCache,
  };
}
