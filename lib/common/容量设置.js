/**
 * P301 执行容量设置与进程内共用容量池（唯一实现）。
 *
 * 这个模块只依赖语言本身：设置常量、读取优先级、写入载荷、内部调优归整，
 * 以及普通派发/事件派发共用的容量池都在这里。不 import `node:` 或宿主服务。
 *
 * 容量读取口径（resolveCapacity）：
 * - 文件不存在（rawSettings 为 null/undefined）→ 1，source=new-install；
 * - corrupt=true → 1 + 提示，source=corrupt；
 * - 含 capacityVersion：只按新格式。版本 2 且 maxRunningWindows 为 1–8 整数
 *   （读取兼容纯整数字符串）→ 该值；其余 → 1 + 提示；未知版本 → 1 + 提示；
 * - 无 capacityVersion（旧格式）：allowParallelDispatch=true 时，缺上限=6、
 *   合法上限=该值、上限存在但非法=1+提示；false/缺失=1；非布尔=1+提示。
 * 读取不写盘、不迁移、不补键。
 *
 * 写入口径（capacityWritePatch）：
 * - 仅显式容量写入才生成 capacityVersion:2、maxRunningWindows:N、镜像旧开关 N>1；
 * - isCapacityValue 只认 1–8 的 number（写入不接受布尔、字符串、小数、0/9）。
 */

export const CAPACITY_VERSION_KEY = 'capacityVersion';
export const CAPACITY_VERSION = 2;
export const CAPACITY_KEY = 'maxRunningWindows';
export const LEGACY_SWITCH_KEY = 'allowParallelDispatch';
export const CAPACITY_MIN = 1;
export const CAPACITY_MAX = 8;
export const NEW_INSTALL_CAPACITY = 1;
export const LEGACY_ENABLED_MISSING_LIMIT = 6;

export const RECEIPT_BATCH_SIZE_KEY = 'receiptBatchSize';
export const RECEIPT_BATCH_SIZE_MIN = 1;
export const RECEIPT_BATCH_SIZE_MAX = 4;
export const RECEIPT_BATCH_SIZE_DEFAULT = 2;

export const MAX_CONCURRENT_MIN = 1;
export const MAX_CONCURRENT_MAX = 8;
export const DEFAULT_MAX_CONCURRENT = 4;

export const CAPACITY_CHOICES = Object.freeze(Array.from(
  { length: CAPACITY_MAX - CAPACITY_MIN + 1 },
  (_, index) => CAPACITY_MIN + index,
));

export const CAPACITY_NOTICES = Object.freeze({
  corrupt: '设置文件损坏，无法确认并行授权，已按串行（容量 1）执行；请在设置页确认后重新保存。',
  invalidNew: '执行容量设置无效：capacityVersion=2 但 maxRunningWindows 不是 1–8 的整数，已按串行（容量 1）执行；请在设置页重新保存。',
  unknownVersion: '执行容量设置版本无法识别，已按串行（容量 1）执行；请在设置页重新保存。',
  legacyOnInvalidLimit: '旧文件开启了并行派单，但 maxRunningWindows 不是 1–8 的整数，已按串行（容量 1）执行；请在设置页重新保存。',
  legacySwitchInvalid: '旧文件 allowParallelDispatch 不是布尔值，已按串行（容量 1）执行；请在设置页重新保存。',
});

/**
 * 容量与内部调优的统一说明表。容量相关默认值/范围只在这里写一次；
 * 设置页、提示、派发、队列、事件与文档校验都引用这里。
 */
export const SETTINGS_SPEC = Object.freeze({
  [LEGACY_SWITCH_KEY]: Object.freeze({
    key: LEGACY_SWITCH_KEY,
    type: 'boolean',
    range: null,
    default: false,
    legacy: true,
    legacyRule: '仅在没有 capacityVersion 的旧文件里参与容量解析；写入旧格式时仍可单独写布尔值，不触发格式升级。',
    public: true,
    internalTuning: false,
  }),
  [CAPACITY_KEY]: Object.freeze({
    key: CAPACITY_KEY,
    type: 'integer',
    range: Object.freeze([CAPACITY_MIN, CAPACITY_MAX]),
    default: NEW_INSTALL_CAPACITY,
    legacyDefault: LEGACY_ENABLED_MISSING_LIMIT,
    legacy: true,
    legacyRule: '旧格式且 allowParallelDispatch=true 时缺上限按 6；旧开关关/缺失按 1；显式容量写入升级到 capacityVersion=2。',
    public: true,
    internalTuning: false,
  }),
  maxConcurrent: Object.freeze({
    key: 'maxConcurrent',
    type: 'integer',
    range: Object.freeze([MAX_CONCURRENT_MIN, MAX_CONCURRENT_MAX]),
    default: DEFAULT_MAX_CONCURRENT,
    legacy: false,
    legacyRule: 'dispatch 单批调用并发参数；非数字按缺省 4，数字夹到 1–8。',
    public: false,
    internalTuning: true,
  }),
  [RECEIPT_BATCH_SIZE_KEY]: Object.freeze({
    key: RECEIPT_BATCH_SIZE_KEY,
    type: 'integer',
    range: Object.freeze([RECEIPT_BATCH_SIZE_MIN, RECEIPT_BATCH_SIZE_MAX]),
    default: RECEIPT_BATCH_SIZE_DEFAULT,
    legacy: false,
    legacyRule: '总控回执收件箱每批条数；缺省 2，认 1–4，其余落回 2。',
    public: false,
    internalTuning: true,
  }),
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(source, key) {
  return isPlainObject(source) && Object.prototype.hasOwnProperty.call(source, key);
}

/** 读取侧整数：1–8 的整数，或纯整数字符串（兼容手改文件）。非法回 null。 */
function readCapacityInteger(value) {
  const number = typeof value === 'number'
    ? value
    : (typeof value === 'string' && /^-?\d+$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN);
  return Number.isInteger(number) && number >= CAPACITY_MIN && number <= CAPACITY_MAX ? number : null;
}

/** 写入侧严格校验：只认 1–8 的整数 number；布尔、字符串、小数、0/9 全部不认。 */
export function isCapacityValue(value) {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= CAPACITY_MIN && value <= CAPACITY_MAX;
}

function capacityResult(effective, source, extra = {}) {
  return {
    effective,
    source,
    version: extra.version ?? null,
    rawCapacity: extra.rawCapacity,
    legacySwitch: extra.legacySwitch,
    notice: extra.notice ?? null,
  };
}

/**
 * 唯一读取解析器。rawSettings 为 null/undefined 表示设置文件不存在。
 * @param rawSettings 文件里的原始对象（或 null/undefined 表示不存在）
 * @param options { corrupt?: boolean }
 * @returns {{effective:number, source:string, version:*|null, rawCapacity:*, legacySwitch:*, notice:string|null}}
 */
export function resolveCapacity(rawSettings, options = {}) {
  if (options?.corrupt === true) {
    return capacityResult(NEW_INSTALL_CAPACITY, 'corrupt', {
      version: null,
      rawCapacity: undefined,
      legacySwitch: undefined,
      notice: CAPACITY_NOTICES.corrupt,
    });
  }
  if (rawSettings === undefined || rawSettings === null) {
    return capacityResult(NEW_INSTALL_CAPACITY, 'new-install');
  }
  if (!isPlainObject(rawSettings)) {
    return capacityResult(NEW_INSTALL_CAPACITY, 'corrupt', {
      version: null,
      rawCapacity: undefined,
      legacySwitch: undefined,
      notice: CAPACITY_NOTICES.corrupt,
    });
  }
  const rawCapacity = hasOwn(rawSettings, CAPACITY_KEY) ? rawSettings[CAPACITY_KEY] : undefined;
  const legacySwitch = hasOwn(rawSettings, LEGACY_SWITCH_KEY) ? rawSettings[LEGACY_SWITCH_KEY] : undefined;
  const version = hasOwn(rawSettings, CAPACITY_VERSION_KEY) ? rawSettings[CAPACITY_VERSION_KEY] : undefined;
  if (hasOwn(rawSettings, CAPACITY_VERSION_KEY)) {
    if (version !== CAPACITY_VERSION) {
      return capacityResult(NEW_INSTALL_CAPACITY, 'unknown-version', {
        version,
        rawCapacity,
        legacySwitch,
        notice: CAPACITY_NOTICES.unknownVersion,
      });
    }
    const value = readCapacityInteger(rawCapacity);
    if (value === null) {
      return capacityResult(NEW_INSTALL_CAPACITY, 'invalid-new', {
        version,
        rawCapacity,
        legacySwitch,
        notice: CAPACITY_NOTICES.invalidNew,
      });
    }
    return capacityResult(value, 'new', { version, rawCapacity, legacySwitch });
  }
  if (legacySwitch === true) {
    if (!hasOwn(rawSettings, CAPACITY_KEY) || rawCapacity === undefined) {
      return capacityResult(LEGACY_ENABLED_MISSING_LIMIT, 'legacy-on-missing-limit', {
        version: null,
        rawCapacity,
        legacySwitch,
      });
    }
    const value = readCapacityInteger(rawCapacity);
    if (value !== null) {
      return capacityResult(value, 'legacy-on', { version: null, rawCapacity, legacySwitch });
    }
    return capacityResult(NEW_INSTALL_CAPACITY, 'legacy-on-invalid-limit', {
      version: null,
      rawCapacity,
      legacySwitch,
      notice: CAPACITY_NOTICES.legacyOnInvalidLimit,
    });
  }
  if (legacySwitch === false) {
    return capacityResult(NEW_INSTALL_CAPACITY, 'legacy-off', {
      version: null,
      rawCapacity,
      legacySwitch,
    });
  }
  if (!hasOwn(rawSettings, LEGACY_SWITCH_KEY)) {
    return capacityResult(NEW_INSTALL_CAPACITY, 'legacy-missing-switch', {
      version: null,
      rawCapacity,
      legacySwitch: undefined,
    });
  }
  return capacityResult(NEW_INSTALL_CAPACITY, 'legacy-invalid-switch', {
    version: null,
    rawCapacity,
    legacySwitch,
    notice: CAPACITY_NOTICES.legacySwitchInvalid,
  });
}

/**
 * 显式容量写入载荷：版本键由服务端生成，同时镜像旧开关（N>1）。
 * @param value 1–8 的整数 number
 * @returns {{capacityVersion:2, maxRunningWindows:number, allowParallelDispatch:boolean}}
 */
export function capacityWritePatch(value) {
  if (!isCapacityValue(value)) {
    throw new RangeError(`maxRunningWindows 要在 ${CAPACITY_MIN}–${CAPACITY_MAX} 之间的整数，收到 ${JSON.stringify(value)}；设置文件没改。`);
  }
  return {
    [CAPACITY_VERSION_KEY]: CAPACITY_VERSION,
    [CAPACITY_KEY]: value,
    [LEGACY_SWITCH_KEY]: value > 1,
  };
}

/** P248：receiptBatchSize 归整。整数或纯整数字符串 1–4 原样；其余落回 2。 */
export function parseReceiptBatchSize(value) {
  const number = typeof value === 'number'
    ? value
    : (typeof value === 'string' && /^-?\d+$/u.test(value.trim()) ? Number(value.trim()) : Number.NaN);
  return Number.isInteger(number) && number >= RECEIPT_BATCH_SIZE_MIN && number <= RECEIPT_BATCH_SIZE_MAX
    ? number
    : RECEIPT_BATCH_SIZE_DEFAULT;
}

/** dispatch 单批调用并发参数：非有限数字按 4，数字向下取整后夹到 1–8。 */
export function parseMaxConcurrent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT;
  const requested = Math.floor(value);
  return Math.min(MAX_CONCURRENT_MAX, Math.max(MAX_CONCURRENT_MIN, requested));
}

/** 兼容旧导出名：maxRunningWindows 的“可展示值”，严格 1–8，其余给新安装缺省 1。 */
export function parseCapacityOrNewInstall(value) {
  const parsed = readCapacityInteger(value);
  return parsed === null ? NEW_INSTALL_CAPACITY : parsed;
}

// ─────────────────────────── 同进程设置保存事件（P302） ───────────────────────────

/**
 * 服务端（Host）同进程的设置保存事件订阅注册表。
 * - switch 的 op=settings 只在 writeSettings 成功并回读成功后调用 publishServerSettingsChanged；
 * - Git 工具可见性等进程内订阅者用 onServerSettingsChanged 注册，返回取消函数；
 * - 注册表挂在 globalThis 的 Symbol.for 键上：同一进程里模块被加载多次也共用一份；
 * - 只依赖语言本身，不 import 任何 node: 模块或宿主服务。
 */
export const SERVER_SETTINGS_CHANGED_GLOBAL_KEY = 'dsh.superagent.server-settings-changed';
const SERVER_SETTINGS_CHANGED_KEY = Symbol.for(SERVER_SETTINGS_CHANGED_GLOBAL_KEY);
let fallbackServerSettingsRegistry = null;

function serverSettingsRegistry() {
  try {
    const existing = globalThis[SERVER_SETTINGS_CHANGED_KEY];
    if (existing !== null && typeof existing === 'object' && existing.listeners instanceof Set) return existing;
    const created = { listeners: new Set() };
    globalThis[SERVER_SETTINGS_CHANGED_KEY] = created;
    return created;
  } catch {
    if (fallbackServerSettingsRegistry === null) fallbackServerSettingsRegistry = { listeners: new Set() };
    return fallbackServerSettingsRegistry;
  }
}

/** 订阅同进程设置保存事件；返回取消函数。 */
export function onServerSettingsChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  const registry = serverSettingsRegistry();
  registry.listeners.add(listener);
  return () => {
    registry.listeners.delete(listener);
  };
}

/** 通知同进程订阅者；单个订阅者抛错只吞掉，不影响其余订阅者与设置保存结果。 */
export function publishServerSettingsChanged(payload = {}) {
  const event = payload !== null && typeof payload === 'object' ? payload : {};
  const registry = serverSettingsRegistry();
  for (const listener of [...registry.listeners]) {
    try {
      listener(event);
    } catch {
      // 单个订阅者失败不影响其余订阅者，也不向设置保存接口抛出
    }
  }
}

// ─────────────────────────── 进程内共用容量池 ───────────────────────────

/**
 * 进程内队列挂在 globalThis 上的键。
 * 用 Symbol.for（全局符号注册表）而不是普通字符串键：本模块即使被加载两次，
 * 两个实例拿到的也是同一份队列。
 */
export const WINDOW_QUEUE_GLOBAL_KEY = 'dsh.superagent.window-queue';
const WINDOW_QUEUE_KEY = Symbol.for(WINDOW_QUEUE_GLOBAL_KEY);

/** P293：进程内单调递增的票据序号（reset 也不回退）；与时间、PID 一起构成跨进程/重启唯一票据。 */
let windowTicketSeq = 0;

function ticketProcessId() {
  const value = globalThis?.process?.pid;
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function nextWindowTicketId() {
  windowTicketSeq += 1;
  const d = new Date();
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
    + `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `t-${stamp}-${ticketProcessId()}-${windowTicketSeq}`;
}

function holdScope(scope) {
  return String(scope ?? '');
}

function holdKey(scope, key) {
  return `${holdScope(scope)}\u0000${String(key ?? '')}`;
}

/**
 * 进程内容量池 + 普通派发 FIFO 队列。
 *
 * 普通派发占一个槽的边界保持「开窗操作并发」：begin 拿到槽，dispatch 操作结束 release。
 * 事件派发（dispatch_stage）按活跃环节长期持有：acquireEventHold / syncEventHolds / releaseEventHold。
 * 两者共用同一个「普通操作运行数 + 活跃事件持有数」占用上限与同一个 FIFO 队列。
 * 调低上限不终止已占用；出队时现读上限，仍然超限就继续等待。
 *
 * @param options { now, limitOf, timeoutSecondsOf, log, autoTimer, ticketIds }
 * @returns 队列实例（含普通与事件容量 API、snapshot、configure、reset）
 */
export function createWindowQueue(options = {}) {
  let opts = options !== null && typeof options === 'object' ? { ...options } : {};
  /** 普通派发正在进行的开窗操作数。 */
  let running = 0;
  /** 活跃事件（dispatch_stage）持有数；key = scope + NUL + requestId。 */
  const eventHolds = new Map();
  /** 等槽的作业（dispatch 里排进来的新窗）：先进先出。 */
  let tickets = [];
  let legacySeq = 0;
  let timer = null;
  let pumping = false;

  const clockNow = () => {
    const fn = opts.now;
    if (typeof fn !== 'function') return Date.now();
    const value = Number(fn());
    return Number.isFinite(value) ? value : Date.now();
  };
  const limitNow = () => {
    if (typeof opts.limitOf !== 'function') return NEW_INSTALL_CAPACITY;
    const parsed = readCapacityInteger(opts.limitOf());
    return parsed === null ? NEW_INSTALL_CAPACITY : parsed;
  };
  const timeoutSecondsNow = () => {
    if (typeof opts.timeoutSecondsOf !== 'function') return 600;
    const value = Number(opts.timeoutSecondsOf());
    return Number.isFinite(value) && value >= 0 ? value : 600;
  };
  const occupiedNow = () => running + eventHolds.size;
  const logEvent = (entry) => {
    if (typeof opts.log !== 'function') return;
    try {
      opts.log(entry);
    } catch {
      // 日志写不出去也到此为止
    }
  };

  function clearTimer() {
    if (timer === null) return;
    try {
      clearInterval(timer);
    } catch {
      // 清不掉也不影响：下一次 ensureTimer 会重挂
    }
    timer = null;
  }

  function ensureTimer() {
    if (opts.autoTimer === false || timer !== null || tickets.length === 0) return;
    timer = setInterval(() => {
      sweep();
      pump();
    }, 1000);
    if (timer !== null && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
  }

  /** 扫一遍队列：排太久的标 skipped、写原因，然后移出队列。回移走了几条。 */
  function sweep() {
    if (tickets.length === 0) return 0;
    const timeoutMs = timeoutSecondsNow() * 1000;
    if (timeoutMs <= 0) return 0;
    const nowMs = clockNow();
    const expired = [];
    const kept = [];
    for (const ticket of tickets) {
      const waitedMs = Math.max(0, nowMs - ticket.at);
      if (waitedMs >= timeoutMs) expired.push({ ticket, waitedMs }); else kept.push(ticket);
    }
    if (expired.length === 0) return 0;
    const positionOf = new Map(tickets.map((ticket, index) => [ticket.ticketId, index + 1]));
    tickets = kept;
    for (const { ticket, waitedMs } of expired) {
      logEvent({
        tool: ticket.tool,
        step: 'queue-skip',
        queue: 'skipped',
        queuePosition: positionOf.get(ticket.ticketId) ?? null,
        ticketId: ticket.ticketId,
        batch: ticket.batchId || null,
        batchId: ticket.batchId || null,
        index: Number.isInteger(ticket.index) ? ticket.index : 0,
        kind: ticket.kind,
        title: ticket.title,
        queueWaitMs: waitedMs,
        ok: false,
        reason: '排队超时',
        error: `排队超时：等了 ${Math.round(waitedMs / 1000)} 秒还没有空槽（执行容量上限 ${limitNow()}），这一项没执行。`,
        requestId: ticket.requestId === '' ? null : ticket.requestId,
        stageId: ticket.stageId === '' ? null : ticket.stageId,
      });
      if (typeof ticket.onSkip === 'function') {
        try {
          ticket.onSkip({
            ticketId: ticket.ticketId,
            position: positionOf.get(ticket.ticketId) ?? null,
            waitedMs,
            reason: '排队超时',
            error: `排队超时：等了 ${Math.round(waitedMs / 1000)} 秒还没有空槽（执行容量上限 ${limitNow()}），这一项没执行。`,
          });
        } catch {
          // 回写预留失败不影响队列继续清理超时项
        }
      }
    }
    return expired.length;
  }

  /** 槽一空就按先进先出把队首拉起来；一个作业跑完（finally）再让下一个。 */
  function pumpBody() {
    while (tickets.length > 0 && occupiedNow() < limitNow()) {
      const head = tickets[0];
      let gate = null;
      if (typeof head?.precheck === 'function') {
        try {
          gate = head.precheck();
        } catch (error) {
          gate = { ok: false, reason: 'precheck_error', error: `出队重验异常：${error instanceof Error ? error.message : String(error)}` };
        }
      }
      if (gate !== null && gate !== undefined && gate.ok === false) {
        tickets.shift();
        logEvent({
          tool: head.tool,
          step: 'queue-blocked',
          queue: 'blocked',
          queuePosition: 1,
          ticketId: head.ticketId,
          batch: head.batchId || null,
          batchId: head.batchId || null,
          index: Number.isInteger(head.index) ? head.index : 0,
          kind: head.kind,
          title: head.title,
          queueWaitMs: Math.max(0, clockNow() - head.at),
          ok: false,
          reason: gate.reason ?? 'blocked',
          error: gate.error ?? '出队重验失败',
          requestId: head.requestId ?? null,
          stageId: head.stageId ?? null,
        });
        Promise.resolve()
          .then(() => (typeof head.run === 'function'
            ? head.run({
              ticketId: head.ticketId, position: 1, waitedMs: Math.max(0, clockNow() - head.at),
              blocked: true, reason: gate.reason ?? 'blocked', error: gate.error ?? '出队重验失败',
              batchId: head.batchId || null, index: Number.isInteger(head.index) ? head.index : 0,
              requestId: head.requestId || null, stageId: head.stageId || null,
            })
            : undefined))
          .catch((error) => {
            if (typeof head.onError === 'function') {
              try {
                head.onError({
                  ticketId: head.ticketId,
                  position: 1,
                  waitedMs: Math.max(0, clockNow() - head.at),
                  blocked: true,
                  reason: gate.reason ?? 'blocked',
                  error: gate.error ?? '出队重验失败',
                  batchId: head.batchId || null,
                  index: Number.isInteger(head.index) ? head.index : 0,
                  requestId: head.requestId || null,
                  stageId: head.stageId || null,
                }, error);
              } catch {
                // 回写预留失败不覆盖队列错误日志
              }
            }
            logEvent({
              tool: head.tool,
              step: 'queue-fail',
              queue: 'blocked',
              queuePosition: 1,
              ticketId: head.ticketId,
              batch: head.batchId || null,
              batchId: head.batchId || null,
              index: Number.isInteger(head.index) ? head.index : 0,
              kind: head.kind,
              title: head.title,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
              requestId: head.requestId === '' ? null : head.requestId,
              stageId: head.stageId === '' ? null : head.stageId,
            });
          });
        continue;
      }
      const ticket = tickets.shift();
      running += 1;
      const waitedMs = Math.max(0, clockNow() - ticket.at);
      logEvent({
        tool: ticket.tool,
        step: 'queue-start',
        queue: 'started',
        queuePosition: 1,
        ticketId: ticket.ticketId,
        batch: ticket.batchId || null,
        batchId: ticket.batchId || null,
        index: Number.isInteger(ticket.index) ? ticket.index : 0,
        kind: ticket.kind,
        title: ticket.title,
        queueWaitMs: waitedMs,
        ok: true,
        requestId: ticket.requestId ?? null,
        stageId: ticket.stageId ?? null,
      });
      Promise.resolve()
        .then(() => (typeof ticket.run === 'function'
          ? ticket.run({ ticketId: ticket.ticketId, position: 1, waitedMs })
          : undefined))
        .catch((error) => {
          if (typeof ticket.onError === 'function') {
            try {
              ticket.onError({
                ticketId: ticket.ticketId,
                position: 1,
                waitedMs,
                batchId: ticket.batchId || null,
                index: Number.isInteger(ticket.index) ? ticket.index : 0,
                requestId: ticket.requestId || null,
                stageId: ticket.stageId || null,
              }, error);
            } catch {
              // 回写预留失败不覆盖队列错误日志
            }
          }
          logEvent({
            tool: ticket.tool,
            step: 'queue-fail',
            queue: 'started',
            queuePosition: 1,
            ticketId: ticket.ticketId,
            batch: ticket.batchId || null,
            batchId: ticket.batchId || null,
            index: Number.isInteger(ticket.index) ? ticket.index : 0,
            kind: ticket.kind,
            title: ticket.title,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            requestId: ticket.requestId === '' ? null : ticket.requestId,
            stageId: ticket.stageId === '' ? null : ticket.stageId,
          });
        })
        .finally(() => {
          running = Math.max(0, running - 1);
          pump();
        });
    }
    if (tickets.length === 0) clearTimer(); else ensureTimer();
  }

  /** 出队前可先让调用方对账活跃事件；重入时直接让外层循环处理最新占用。 */
  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      if (tickets.length > 0 && typeof opts.reconcile === 'function') {
        try {
          opts.reconcile();
        } catch {
          // 对账失败沿用当前池状态；不阻断已在队列里的普通派发按现有占用重试
        }
      }
      pumpBody();
    } finally {
      pumping = false;
    }
  }

  /** 普通派发：有空槽就占一个（running+1）；没有就回 acquired:false。 */
  function begin(kind, title) {
    if (occupiedNow() < limitNow()) {
      running += 1;
      return { acquired: true, running: occupiedNow(), limit: limitNow() };
    }
    sweep();
    if (occupiedNow() < limitNow()) {
      running += 1;
      return { acquired: true, running: occupiedNow(), limit: limitNow() };
    }
    return {
      acquired: false,
      running: occupiedNow(),
      limit: limitNow(),
      queued: tickets.length,
    };
  }

  /** 普通派发释放一个槽；多调一次也不会把 running 弄成负数。 */
  function release() {
    running = Math.max(0, running - 1);
    pump();
  }

  /**
   * 事件派发申请一个长期持有槽（按活跃环节）。同一 (scope,key) 幂等。
   * @returns {{acquired:boolean, existing?:boolean, occupied:number, limit:number}}
   */
  function acquireEventHold(scope, key, meta = {}) {
    const id = holdKey(scope, key);
    if (eventHolds.has(id)) {
      return { acquired: true, existing: true, occupied: occupiedNow(), limit: limitNow() };
    }
    if (occupiedNow() >= limitNow()) {
      return { acquired: false, occupied: occupiedNow(), limit: limitNow() };
    }
    eventHolds.set(id, {
      scope: holdScope(scope),
      key: String(key ?? ''),
      source: String(meta?.source ?? 'dispatch_stage'),
      title: String(meta?.title ?? ''),
      at: clockNow(),
    });
    ensureTimer();
    return { acquired: true, occupied: occupiedNow(), limit: limitNow() };
  }

  function releaseEventHold(scope, key) {
    const id = holdKey(scope, key);
    if (!eventHolds.has(id)) return false;
    eventHolds.delete(id);
    pump();
    return true;
  }

  /**
   * 按某个项目/范围对账活跃事件持有：只替换该 scope 的持有集合。
   * 账本/事件日志里已终态或消失的释放；活跃但恢复时缺失的补回（即使超过当前上限，也不终止活跃事件）。
   */
  function syncEventHolds(scope, keys) {
    const scopeText = holdScope(scope);
    const wanted = new Map();
    for (const raw of Array.isArray(keys) ? keys : []) {
      const key = String(raw ?? '');
      if (key === '') continue;
      wanted.set(holdKey(scopeText, key), key);
    }
    let removed = false;
    for (const [id, hold] of [...eventHolds]) {
      if (hold.scope !== scopeText) continue;
      if (!wanted.has(id)) {
        eventHolds.delete(id);
        removed = true;
      }
    }
    let added = 0;
    for (const [id, key] of wanted) {
      if (eventHolds.has(id)) continue;
      eventHolds.set(id, { scope: scopeText, key, source: 'dispatch_stage', title: '', at: clockNow() });
      added += 1;
    }
    if (removed) pump();
    return { held: wanted.size, added, removed };
  }

  /** 进队列，返回排队凭条 { ticketId, position }。槽一空由 pump 自动拉起。 */
  function enqueue(job) {
    let ticketId;
    if (opts.ticketIds === 'unique') {
      ticketId = nextWindowTicketId();
    } else {
      legacySeq += 1;
      ticketId = `ticket-${legacySeq}`;
    }
    const ticket = {
      ticketId,
      position: tickets.length + 1,
      kind: typeof job?.kind === 'string' && job.kind.trim() !== '' ? job.kind.trim() : 'new',
      title: typeof job?.title === 'string' ? job.title.trim() : '',
      tool: typeof job?.tool === 'string' && job.tool.trim() !== '' ? job.tool.trim() : 'dispatch',
      goalId: typeof job?.goalId === 'string' ? job.goalId.trim() : '',
      requestId: typeof job?.requestId === 'string' ? job.requestId.trim() : '',
      itemKey: typeof job?.itemKey === 'string' ? job.itemKey.trim() : '',
      stageId: typeof job?.stageId === 'string' ? job.stageId.trim() : '',
      batchId: typeof job?.batchId === 'string' ? job.batchId.trim() : '',
      index: Number.isInteger(job?.index) ? job.index : 0,
      precheck: job?.precheck,
      onSkip: job?.onSkip,
      onError: job?.onError,
      at: clockNow(),
      run: job?.run,
    };
    tickets.push(ticket);
    logEvent({
      tool: ticket.tool,
      step: 'queue-add',
      queue: 'queued',
      queuePosition: ticket.position,
      ticketId: ticket.ticketId,
      batch: ticket.batchId || null,
      batchId: ticket.batchId || null,
      index: ticket.index,
      kind: ticket.kind,
      title: ticket.title,
      ok: true,
      reason: `执行容量已占用（${occupiedNow()}/${limitNow()}），这一项进队列`,
      requestId: ticket.requestId === '' ? null : ticket.requestId,
      stageId: ticket.stageId === '' ? null : ticket.stageId,
    });
    ensureTimer();
    return { ticketId: ticket.ticketId, position: ticket.position };
  }

  /** 现在的排队状况（保持普通 running/queued/tickets 语义，另给总占用与事件持有数）。 */
  function snapshot() {
    const nowMs = clockNow();
    const rows = tickets.map((ticket, index) => ({
      ticketId: ticket.ticketId,
      position: index + 1,
      kind: ticket.kind,
      title: ticket.title,
      waitedMs: Math.max(0, nowMs - ticket.at),
      goalId: ticket.goalId,
      ...(ticket.requestId === '' ? {} : { requestId: ticket.requestId }),
      ...(ticket.stageId === '' ? {} : { stageId: ticket.stageId }),
    }));
    return {
      running,
      queued: rows.length,
      limit: limitNow(),
      timeout: timeoutSecondsNow(),
      tickets: rows,
      occupied: occupiedNow(),
      eventHolds: eventHolds.size,
    };
  }

  return {
    begin,
    enqueue,
    release,
    pump,
    sweep,
    tick() {
      sweep();
      pump();
    },
    snapshot,
    acquireEventHold,
    releaseEventHold,
    syncEventHolds,
    eventHoldCount: () => eventHolds.size,
    configure(next) {
      if (next !== null && typeof next === 'object') opts = { ...opts, ...next };
      ensureTimer();
    },
    reset() {
      clearTimer();
      running = 0;
      eventHolds.clear();
      tickets = [];
      legacySeq = 0;
    },
  };
}

/** 进程内唯一容量池。已经挂在 globalThis 上就复用它。 */
export function sharedWindowQueue() {
  try {
    const existing = globalThis[WINDOW_QUEUE_KEY];
    if (existing !== null && existing !== undefined
      && typeof existing === 'object' && typeof existing.snapshot === 'function'
      && typeof existing.acquireEventHold === 'function' && typeof existing.syncEventHolds === 'function') {
      return existing;
    }
  } catch {
    // 读不到就新建一份
  }
  const queue = createWindowQueue({ ticketIds: 'unique' });
  try {
    globalThis[WINDOW_QUEUE_KEY] = queue;
  } catch {
    // 挂不上就只在本模块里用
  }
  return queue;
}
