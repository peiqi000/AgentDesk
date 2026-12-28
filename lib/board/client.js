/**
 * @local/dsh-board — 浏览器半侧（桌面端看板入口）。
 *
 * 在 `conversation.session.header.actions`（会话标题那一行，右邻「费用明细」，
 * order 2）挂一个「看板」按钮：
 * - 悬停提示带当前阶段（如 `看板 · P15 插件整体审查`），阶段从
 *   `GET /api/p2-board?format=json` 现取；
 * - 点一下就地浮出覆盖层面板（不跳页、不刷新），内容是宿主路由
 *   `GET /api/p2-board` 现读账本三件套拼出的 HTML（iframe 承载）；
 * - 再点按钮 / 点右上角关闭 / 按 ESC 收起；
 * - 面板每次展开重新取数，展开状态下每 20 秒刷新一次。
 * - 刷新**不重载文档**：取一份新 HTML，只把 body 内容就地换进现有 iframe（`swapBoardContent`），
 *   再按新内容高度钳制滚动（`settleScroll` 按「高度稳定」写，不等固定毫秒）。文档不换，就没有
 *   换文档那一下白屏，滚动位置也不归零。总览页同样带折叠钩子，所以「全部项目」也走就地换内容；
 *   页面上没有钩子（真旧页面）时只换正文体（`swapBoardBody`），不换地址。
 * - P141 不闪：取回的 HTML 先跟上一份比指纹（剔掉顶部「生成时间」那一格）——
 *   内容没变就一个节点都不碰，只把「生成时间」那格的字换掉；变了也只 `replaceChild` 真变了的那几块
 *   （顶层按 `data-board-fold` / `id` / 标签名配对），其余节点连同 `<details>` 的展开状态原地不动，
 *   筛选与搜索由页面钩子 `applyFold` / `applyFilter` 当场重新落位。配对不上才整块换，
 *   整块换之前也把各块开合记下来、换完当场落回。
 * - 取数带 10 秒超时（`BOARD_TIMEOUT_MS`）：超时按失败处理，面板上方出现一句可见提示；
 *   刷新锁 `patching` 在 `refreshOnce` 的 finally 里复位，一次卡住不会永久停刷，20 秒后照常再试。
 *   任何刷新路径收尾都调一次 `healScroll`：`scrollTop` 超出 `scrollHeight - clientHeight`
 *   立刻纠回合法范围。四个区块的展开/收起也各钳一次。
 * - 点面板里某个环节框 → 切到该环节登记的会话窗口：框里的脚本（服务端 HTML 内联）
 *   用 `parent.postMessage({type:'dsh-board:open-session', sessionId})` 把目标交给本文件；
 *   本文件调宿主 `uiWorkspace.openSession(sessionId)` 切过去，成功就收起面板。
 *   会话已经不在了就回一句「该窗口已不存在」，面板不收起、也不抛错。
 *   头部那行「总控会话」走的是同一条消息、同一个 `jumpToSession`（P114 起可点）——
 *   页面侧只负责把目标 id 发过来，切窗口只在这一处实现。
 *   面板里不再挂 fork 探针、会话 id 手填框和那一排调试按钮——只留进度、环节列表与「全部项目」开关。
 *
 * 槽位与位置：
 * - 会话标题行这一排按 order 升序排：费用胶囊 `cost-meter` 是 -5、费用明细
 *   `cost-meter-statistics` 是 1（见 profile 里 `dsh-cost-meter\lib\client.js` 的
 *   `P.register({name:"conversation.session.header.actions", id:"cost-meter-statistics", order:1, ...})`），
 *   所以本按钮用 order 2，落在「费用明细」右边、同一行。
 * - 输入框那一排（`conversation.composer.dock`）不再挂入口：整个插件只有这一处注册。
 * - 槽位契约原文「Title-adjacent Session actions in ascending order; overflow is clipped and faded
 *   before the utilities, so overlays must portal」（app.asar 内
 *   packages/client/ui-conversation/src/client/contract/slots.ts:239）：靠右的位置最后才被裁剪，
 *   所以不抢最左；覆盖层面板一律 portal 到 document.body。
 * - 会话作用域条目的标准 props 里带 `sessionId`（宿主 BUILTIN_SOURCE 的 `props: ['sessionId']`），
 *   组件用它认本会话。`resolveSessionId` 的兜底链（槽位 props → 地址栏参数 → href 里的
 *   `session-…`）必须留着：P45 那次「按钮消失」的真因是这段定义被删、组件一渲染就抛
 *   ReferenceError，不是槽位裁剪。
 *
 * P145 「看板 → 简略版」两级；P189 起简略条不再有「展开详细」入口：
 * - 平时页首只有「看板」按钮（`dsh-board`，order 2）。点它，按钮右边出现一条横向简略版
 *   （`dsh-board-hud`，order 3，`flex: 1 1 auto` 占满空白，不是浮层、不压正文）；再点「看板」
 *   或条上的「收起」就消失。P227 起开合存全局 localStorage 偏好（`dsh-board:hud-open`，不按会话分键），
 *   两个组件经模块级订阅同步；详细面板另存 `dsh-board:panel-open`，都由内容组件读取并跟随当前会话取数。
 * - 简略版只有两块：**总控**（`第 N 任 · 最近动作相对时间`，不写会话号）/ **员工**
 *   （在跑行：`环节号 名称 已跑时长`，最多 3 行，超出写「等 N 个」；没有写「无」）。
 *   两块的小标题 13px 加粗、内容 12px，中间一条竖线；悬停员工行写工作内容
 *   （环节号 + 环节名 + 状态 + 已跑时长），不写窗口号。点行跳对应会话
 *   （先 `uiWorkspace.openSession`，退路 `sessions.open`，两个都没有就只留悬停提示）。
 * - P189：用户真机反馈后，条尾只保留「收起」；「展开详细」按钮及其点击入口已从 HUD 删除。
 *   P317 起「指挥全景」入口就渲染在简略条尾部（「收起」左侧），随简略条开合出现/卸载；
 *   旧 `requestPanelOpen` / `BoardOverlay`
 *   实现保留供内部调用与回归，但不再由 HUD 打开。详细页入口的最终口径见 `docs/DETAIL.md`。
 * - 会话只认槽位 props（`({ ctx, sessionId })`）：会话作用域条目的标准 props 里就带 `sessionId`。
 *   上一版把信息板挂在 root 作用域的浮层上，那一层没有会话级服务、`inject` 也等不到，
 *   所以条上永远「未绑定」——绑定靠槽位直接给，不靠等服务注入。
 *
 * P175 摘要数据流（按会话隔离、取消、短重试、去重）：
 * - 按钮（BoardEntry，2500ms）与简略版（BoardHud，开着时 5000ms）都用 `startMetaPolling({ sid, ... })`
 *   订阅按 sid 共享的通道（模块级 `metaHubs`）：同一 sid 只有一条定时器、一份在途请求、最后一份结果；
 *   同时在线取较短的间隔，一次轮询只发一个请求，回包同时交给按钮和条，后加入者先拿通道里最后一份。
 *   通道只属于本 sid，不会把别的会话的结果交出去。
 * - 组件里的摘要按 sid 分键（`metaBox.sid === sid` 才画）；切 sid 当刻旧项目的行下屏，简略版两块显示
 *   `HUD_LOADING_TEXT = '读取中…'`。只有成功回包且对应块为空才写「无」；已有正常摘要后偶尔失败留着上一份。
 * - `requestWithTimeout` / `readMeta` / `startMetaPolling` 都认外部 AbortSignal；切 sid、收起、卸载、
 *   页面隐藏时退订，通道最后一个订阅者离开就停表并 abort 在途 fetch。旧回包晚到靠 `hub.inflight === job`
 *   与 `metaBox.sid` 丢弃，不写新会话。10 秒超时照旧；abort / 超时的心跳错误不弹「取数失败」。
 * - 心跳失败按 400ms 起指数短退避（最多 3 次：400/800/1600ms，不超过当前轮询间隔），成功后清零回到常规
 *   轮询；不紧循环。面板展开的 20 秒详细页刷新（`refreshOnce`）及它的 10 秒超时提示保持独立。
 *
 * 组件不留第二份账本状态：阶段、面板内容都来自宿主路由。
 *
 * P135：按钮文字前面多一个小圆点（`data-dsh-board-dot`）——蓝＝有环节在跑、红＝有打回、绿＝全部通过，
 * 颜色由 `dotColorOf()` 按 JSON 回包的 `dot` 键决定（`dotText` 同时进悬停提示）；回包不带这两个键（旧宿主）
 * 就不画点，按钮照旧。侧栏会话行上的那一个点在 switch 插件里，读的是同一份回包的 `sessions`。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-board',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    let ReactDOM = null;
    try {
      ReactDOM = require('react-dom');
    } catch (error) {
      console.warn('[dsh-board] react-dom 不可用，面板就地渲染:', error);
    }

    /** 与 Host 半侧约定的只读路由。 */
    const BOARD_PATH = '/api/p2-board';
    const NS = 'dsh-board';

    /** 诊断口（可选）：页面 URL 带 ?boardLedger=<账本路径> 时透传给路由；缺省空，不生效。 */
    const LEDGER_OVERRIDE = (() => {
      try {
        return new URLSearchParams(window.location.search).get('boardLedger') ?? '';
      } catch {
        return '';
      }
    })();

    /** 文案表：中文缺省，英文兜底；locale 服务不可用时直接用这一份。 */
    const TEXT = {
      zh: {
        label: '看板',
        close: '关闭（Esc）',
        loading: '加载中',
        failed: '加载失败',
        allDone: '全部环节已通过',
        open: '打开看板（不跳页）',
      },
      en: {
        label: 'Board',
        close: 'Close (Esc)',
        loading: 'Reading',
        failed: 'Read failed',
        allDone: 'All stages passed',
        open: 'Open the board in place',
      },
    };

    /** 看板取数上限：10 秒没返回就算失败，不把自动刷新卡死。 */
    const BOARD_TIMEOUT_MS = 10000;

    /** 外部传进来的取消信号：认 AbortSignal 本身，也认 `{ signal }`；没有就回 null。 */
    function signalOf(options) {
      if (options === null || options === undefined || typeof options !== 'object') return null;
      const found = typeof options.aborted === 'boolean' && typeof options.addEventListener === 'function'
        ? options
        : options.signal;
      return found !== null && found !== undefined && typeof found === 'object' && typeof found.aborted === 'boolean'
        ? found
        : null;
    }

    /** 主动取消（切会话、收起、卸载、页面隐藏）用的错误：不当成取数失败，不弹提示。 */
    function abortErrorOf(message) {
      const error = new Error(message ?? '看板取数已取消');
      error.name = 'AbortError';
      error.aborted = true;
      return error;
    }

    /** readMeta 的失败回包：形状与成功回包对齐，多带 aborted / timeout 两个标记。 */
    function errorMetaOf(error) {
      const source = error !== null && typeof error === 'object' ? error : {};
      const message = typeof source.message === 'string' ? source.message : String(error);
      return {
        phase: 'error',
        current: null,
        total: 0,
        message,
        project: '',
        how: '',
        dot: '',
        dotText: '',
        batch: '',
        counts: null,
        pct: null,
        generatedAt: '',
        controller: null,
        running: null,
        openDebts: null,
        aborted: source.aborted === true || source.name === 'AbortError',
        timeout: source.timeout === true,
      };
    }

    /** 还没拿到任何回包时的占位摘要：按钮不画点，简略版显示「读取中…」。 */
    const META_LOADING = Object.freeze({
      phase: 'loading',
      current: null,
      total: 0,
      message: '',
      project: '',
      how: '',
      dot: '',
      dotText: '',
      batch: '',
      counts: null,
      pct: null,
      generatedAt: '',
      controller: null,
      running: null,
      openDebts: null,
    });

    /**
     * 给一次取数套超时：超时抛错（`error.timeout = true`），并 abort 掉 fetch。
     * 只等「fetch 和 read 都真正落地」——假 fetch 永不 resolve 时也照常超时。
     * 第四个参数是外部 AbortSignal：触发时立刻让这次取数以 AbortError 结束，
     * 同时 abort 传给 fetch 的 signal，旧请求不再占着连接，晚到的回包也没人接收。
     * @returns {Promise<any>}
     */
    function requestWithTimeout(url, ms, read, signal) {
      const wait = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : BOARD_TIMEOUT_MS;
      const external = signalOf(signal);
      if (external !== null && external.aborted === true) return Promise.reject(abortErrorOf());
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const abortFetch = () => {
        if (controller === null) return;
        try {
          controller.abort();
        } catch {
          // 请求已经结束：abort 失败无所谓
        }
      };
      let timer = 0;
      let onAbort = null;
      const guarded = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
          abortFetch();
          const error = new Error(`看板取数超时：${wait}ms 没返回`);
          error.timeout = true;
          reject(error);
        }, wait);
        if (external !== null && typeof external.addEventListener === 'function') {
          onAbort = () => {
            abortFetch();
            reject(abortErrorOf());
          };
          external.addEventListener('abort', onAbort, { once: true });
        }
      });
      const job = (async () => {
        const init = { cache: 'no-store', credentials: 'same-origin' };
        if (controller !== null) init.signal = controller.signal;
        const response = await fetch(url, init);
        return read(response);
      })();
      return Promise.race([job, guarded]).finally(() => {
        if (timer !== 0) clearTimeout(timer);
        if (onAbort !== null && external !== null && typeof external.removeEventListener === 'function') {
          external.removeEventListener('abort', onAbort);
        }
      });
    }

    /** 取 JSON：HTTP 非 2xx 也算失败；signal 可取消。 */
    function fetchJsonWithTimeout(url, ms, signal) {
      return requestWithTimeout(url, ms, async response => {
        if (response.ok !== true) throw new Error(`HTTP ${response.status}`);
        return response.json();
      }, signal);
    }

    /** 取文本（页面 HTML）：HTTP 非 2xx 也算失败；signal 可取消。 */
    function fetchTextWithTimeout(url, ms, signal) {
      return requestWithTimeout(url, ms, async response => {
        if (response.ok !== true) throw new Error(`HTTP ${response.status}`);
        return response.text();
      }, signal);
    }

    /**
     * 本会话的 sessionId：先吃槽位 props（会话作用域的条目会收到 `sessionId`），再退地址栏兜底链
     * （`?sessionId=` / `?session=` / `?id=` → 地址里任何 `session-<...>`）。都拿不到返回空串。
     * 之前这里只有调用、没有定义，是整个按钮不出现的原因（ReferenceError）。
     * 兜底链沿用 P45 之前那份实现（`P45_看板跳会话\过程稿\改前\client.js:126`）。
     */
    function resolveSessionId(fromProps) {
      const direct = typeof fromProps === 'string' ? fromProps.trim() : '';
      if (direct !== '') return direct;
      try {
        const search = new URLSearchParams(window.location.search);
        for (const key of ['sessionId', 'session', 'id']) {
          const found = (search.get(key) ?? '').trim();
          if (found !== '') return found;
        }
        const hit = /session-[0-9a-z-]{4,}/i.exec(window.location.href);
        if (hit !== null) return hit[0];
      } catch {
        // 地址读不出来就留空，服务端会给「未绑定会话」空页面
      }
      return '';
    }

    /** 取看板摘要：{ phase, current, message, project, how, dot, dotText }。
     *  P142 起多带总览要用的几项（batch / counts / pct / generatedAt / controller / running / openDebts）；
     *  旧宿主回包不带这些键时各回各的空值，按钮与总览都照常能画。
     *  P175：第二个参数可传 AbortSignal 或 `{ signal }`；取消/超时都落成 phase:'error' 并带标记。 */
    async function readMeta(sessionId, options) {
      const signal = signalOf(options);
      const params = new URLSearchParams({ format: 'json', op: 'hud' });
      if (typeof sessionId === 'string' && sessionId !== '') params.set('sessionId', sessionId);
      if (LEDGER_OVERRIDE !== '') params.set('ledger', LEDGER_OVERRIDE);
      try {
        const body = await fetchJsonWithTimeout(`${BOARD_PATH}?${params.toString()}`, BOARD_TIMEOUT_MS, signal);
        if (body?.ok !== true) {
          return errorMetaOf({ message: String(body?.reason ?? '账本读不出来') });
        }
        const total = Number.isFinite(Number(body?.counts?.总数)) ? Number(body.counts.总数) : 0;
        return {
          phase: 'ready',
          current: body.current ?? null,
          total,
          message: '',
          project: String(body?.project?.名 ?? body?.projectName ?? ''),
          how: String(body?.how ?? ''),
          // P135：按钮上的状态点（reject / run / pass / 空），口径在服务端 dotOf()。
          dot: typeof body?.dot === 'string' ? body.dot : '',
          dotText: typeof body?.dotText === 'string' ? body.dotText : '',
          // P142：总览用。认不出形状就置空，不在浏览器侧翻译成「没有」。
          batch: typeof body?.batch === 'string' ? body.batch : '',
          counts: body?.counts !== null && typeof body?.counts === 'object' ? body.counts : null,
          pct: Number.isFinite(Number(body?.pct)) ? Number(body.pct) : null,
          generatedAt: typeof body?.generatedAt === 'string' ? body.generatedAt : '',
          controller: body?.controller !== null && typeof body?.controller === 'object' ? body.controller : null,
          running: Array.isArray(body?.running) ? body.running : null,
          openDebts: Number.isFinite(Number(body?.openDebts)) ? Number(body.openDebts) : null,
        };
      } catch (error) {
        return errorMetaOf(error);
      }
    }

    /**
     * P135：状态点三种颜色——红＝有打回、蓝＝有环节在跑、绿＝全部通过。
     * 键与看板 JSON 回包的 `dot` 一一对应；认不出来（空串 / 旧回包）就不画点。
     */
    const DOT_COLORS = { reject: '#dc2626', run: '#2563eb', pass: '#1f9d55' };

    /** 状态点键 → 颜色；空串或未知键回空串（不画）。 */
    function dotColorOf(dot) {
      const key = typeof dot === 'string' ? dot : '';
      return Object.prototype.hasOwnProperty.call(DOT_COLORS, key) ? DOT_COLORS[key] : '';
    }

    /* ─────────────────── P142 常驻轮询：面板关着也取数（P175 按会话共享） ─────────────────── */

    /** 摘要常驻轮询间隔：2.5 秒一轮——账本里环节状态一变，按钮上的点 3 秒内换色。 */
    const META_POLL_MS = 2500;
    /** 首轮失败后的短退避起点：400ms 后重试，不等下一轮 2.5/5 秒。 */
    const META_RETRY_BASE_MS = 400;
    /** 短退避最多重试 3 次（400 → 800 → 1600ms，且不超过当前轮询间隔），之后回到常规轮询。 */
    const META_RETRY_LIMIT = 3;
    /** 只有这两种状态算「正在运行的员工」。 */
    const RUNNING_STATES = ['已发', '进行中'];

    /**
     * P175 摘要通道：按 sid 共享的一条轮询源（`metaHubs`）。
     *
     * 为什么共享：页首的「看板」按钮（BoardEntry，每 2.5 秒）和简略版（BoardHud，每 5 秒）读的是同一份
     * 摘要。以前各挂一条 startMetaPolling，一次刷新打两份请求；现在同一 sid 的订阅者共用一条通道：
     * - 取数间隔取订阅者里最短的那个（按钮在就 2.5 秒；只有简略版开着就 5 秒）；
     * - 同一时刻只有一份在途请求，回包一次性交给所有订阅者；后加入的订阅者直接拿通道里最后一份结果；
     * - 切 sid / 收起 / 卸载 → 退订；最后一个订阅者走了就停表，并 abort 在途请求；
     * - 失败（网络错、HTTP 非 2xx、ok:false 未绑定、超时）按 400ms 起短退避重试，最多 3 次；
     *   成功后清零，回到常规间隔；不会紧循环；
     * - 页面隐藏时停表并 abort 在途请求，回到前台立刻补一次。
     *
     * 每个通道只认自己的 sid：晚到的旧回包在 `hub.inflight === job` 这道检查上被丢掉，
     * 不会写进新会话的订阅者。
     */
    const metaHubs = new Map();

    /** 建一条会话通道（只由 startMetaPolling 在首次订阅时调用）。 */
    function createMetaHub(key, win, doc) {
      const hub = {
        key,
        win,
        doc,
        subscribers: new Set(),
        stopped: false,
        latest: null,
        hasLatest: false,
        timer: 0,
        timerMs: 0,
        retryTimer: 0,
        retryCount: 0,
        inflight: null,
      };
      const canUseWin = win !== null && win !== undefined;
      const setTimer = (fn, ms) => (canUseWin && typeof win.setTimeout === 'function'
        ? win.setTimeout(fn, ms)
        : setTimeout(fn, ms));
      const clearTimerFn = id => {
        try {
          if (canUseWin && typeof win.clearTimeout === 'function') win.clearTimeout(id);
          else clearTimeout(id);
        } catch {
          // 定时器已经触发或宿主不认这个 id：忽略
        }
      };
      /** 页面在不在前台：读不到 `document.hidden` 就当在前台（老宿主 / 非浏览器环境）。 */
      const visible = () => {
        try {
          return doc === null || doc === undefined ? true : doc.hidden !== true;
        } catch {
          return true;
        }
      };
      /** 当前订阅者里最短的取数间隔；没有订阅者时回默认值。 */
      const minInterval = () => {
        let min = Infinity;
        for (const sub of hub.subscribers) {
          if (sub.active === true && sub.intervalMs < min) min = sub.intervalMs;
        }
        return Number.isFinite(min) ? min : META_POLL_MS;
      };
      const clearNormal = () => {
        if (hub.timer !== 0) clearTimerFn(hub.timer);
        hub.timer = 0;
        hub.timerMs = 0;
      };
      const clearRetry = () => {
        if (hub.retryTimer !== 0) clearTimerFn(hub.retryTimer);
        hub.retryTimer = 0;
      };
      const scheduleNormal = delay => {
        clearNormal();
        if (hub.stopped || hub.subscribers.size === 0) return;
        const ms = Number.isFinite(delay) && delay > 0 ? delay : minInterval();
        hub.timerMs = ms;
        hub.timer = setTimer(() => {
          hub.timer = 0;
          hub.timerMs = 0;
          refresh('normal');
        }, ms);
      };
      const scheduleRetry = () => {
        clearNormal();
        clearRetry();
        if (hub.stopped || hub.subscribers.size === 0) return;
        const interval = minInterval();
        if (hub.retryCount >= META_RETRY_LIMIT) {
          scheduleNormal(interval);
          return;
        }
        const delay = Math.min(META_RETRY_BASE_MS * (2 ** hub.retryCount), interval);
        hub.retryCount += 1;
        hub.retryTimer = setTimer(() => {
          hub.retryTimer = 0;
          refresh('retry');
        }, delay);
      };
      const applyToAll = next => {
        for (const sub of [...hub.subscribers]) {
          if (sub.active !== true) continue;
          try {
            sub.apply(next);
          } catch (error) {
            console.warn('[dsh-board] 摘要订阅回调出错:', error);
          }
        }
      };
      const abortInflight = () => {
        const job = hub.inflight;
        hub.inflight = null;
        if (job === null || job === undefined || job.controller === null) return;
        try {
          job.controller.abort();
        } catch {
          // 请求已经结束：abort 失败无所谓
        }
      };

      /**
       * 跑一轮取数。`kind`：normal＝常规定时/首次；focus＝窗口聚焦；kick＝新订阅补取；
       * retry＝短退避重试（不清零重试计数）。同一时刻只有一份在途请求。
       */
      function refresh(kind) {
        if (hub.stopped || hub.subscribers.size === 0 || !visible()) return Promise.resolve(false);
        if (hub.inflight !== null) return hub.inflight.promise;
        if (kind === 'normal' || kind === 'focus' || kind === 'kick') {
          hub.retryCount = 0;
          clearRetry();
          clearNormal();
        } else if (kind === 'retry') {
          clearNormal();
        }
        const subs = [...hub.subscribers].filter(sub => sub.active === true);
        if (subs.length === 0) return Promise.resolve(false);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const job = { controller, promise: null };
        hub.inflight = job;
        job.promise = (async () => {
          let next;
          try {
            next = await subs[0].read(controller === null ? null : controller.signal);
          } catch (error) {
            next = errorMetaOf(error);
          }
          // 被停表/隐藏/退订取消了，或者已经有更新的一轮在跑：这份回包作废。
          if (hub.inflight !== job || hub.stopped === true) return false;
          hub.inflight = null;
          if (controller !== null && controller.signal.aborted === true) return false;
          if (next === null || typeof next !== 'object') next = errorMetaOf(new Error('摘要回包为空'));
          hub.latest = next;
          hub.hasLatest = true;
          applyToAll(next);
          if (next.phase === 'error') {
            scheduleRetry();
          } else {
            hub.retryCount = 0;
            clearRetry();
            scheduleNormal(minInterval());
          }
          return next.phase !== 'error';
        })().catch(error => {
          if (hub.inflight === job) hub.inflight = null;
          console.warn('[dsh-board] 摘要取数收尾出错:', error);
          return false;
        });
        return job.promise;
      }

      const onFocus = () => {
        refresh('focus');
      };
      const onVisible = () => {
        if (visible()) {
          refresh('normal');
          return;
        }
        hub.retryCount = 0;
        clearNormal();
        clearRetry();
        abortInflight();
      };
      if (canUseWin && typeof win.addEventListener === 'function') {
        win.addEventListener('focus', onFocus);
      }
      if (doc !== null && doc !== undefined && typeof doc.addEventListener === 'function') {
        doc.addEventListener('visibilitychange', onVisible);
      }

      hub.destroy = () => {
        if (hub.stopped === true) return;
        hub.stopped = true;
        if (key !== '' && metaHubs.get(key) === hub) metaHubs.delete(key);
        clearNormal();
        clearRetry();
        abortInflight();
        if (canUseWin && typeof win.removeEventListener === 'function') {
          try {
            win.removeEventListener('focus', onFocus);
          } catch {
            // 宿主不认这个监听：忽略
          }
        }
        if (doc !== null && doc !== undefined && typeof doc.removeEventListener === 'function') {
          try {
            doc.removeEventListener('visibilitychange', onVisible);
          } catch {
            // 宿主不认这个监听：忽略
          }
        }
        for (const sub of hub.subscribers) sub.active = false;
        hub.subscribers.clear();
      };

      hub.add = sub => {
        hub.subscribers.add(sub);
        if (hub.hasLatest === true) {
          try {
            sub.apply(hub.latest);
          } catch (error) {
            console.warn('[dsh-board] 摘要订阅回调出错:', error);
          }
        }
        if (hub.stopped === true) return;
        if (hub.inflight === null && hub.retryTimer === 0) {
          const stale = hub.hasLatest !== true || hub.latest?.phase === 'error';
          if (stale) {
            refresh('kick');
            return;
          }
          const need = minInterval();
          if (hub.timer === 0 || hub.timerMs !== need) scheduleNormal(need);
        }
      };

      hub.remove = sub => {
        if (sub.active !== true) return;
        sub.active = false;
        hub.subscribers.delete(sub);
        if (hub.subscribers.size === 0) {
          hub.destroy();
          return;
        }
        if (hub.stopped === true) return;
        if (hub.inflight === null && hub.retryTimer === 0) {
          const need = minInterval();
          if (hub.timer === 0 || hub.timerMs !== need) scheduleNormal(need);
        }
      };

      return hub;
    }

    /**
     * 订阅某个会话的摘要心跳（P175：同一 sid 的订阅者共用一条通道，不再各挂一条轮询）。
     *
     * - `sid` 给了就进 `metaHubs` 按 sid 共享；不给就是独立通道（老调用方式仍可用）。
     * - `readMeta(signal)` 会拿到这一轮的 AbortSignal；`apply(next)` 收到每轮回包（含失败）。
     * - 挂上就立刻取一次（通道里已有结果则先给最后一份，再按间隔续取）；窗口 `focus`、
     *   页面回到前台都立刻补一次；页面隐藏时停表并取消在途请求。
     * - 返回退订函数：清订阅；最后一个订阅者退订时停表、撤监听、abort 在途请求。
     * - `io.signal` 可传外部 AbortSignal：触发等同退订。
     * @param {{sid?: string, readMeta: Function, apply?: Function, intervalMs?: number, win?: object, doc?: object, signal?: object}} io
     * @returns {Function} 退订函数
     */
    function startMetaPolling(io) {
      const options = io !== null && typeof io === 'object' ? io : {};
      const win = options.win ?? (typeof window === 'undefined' ? null : window);
      const doc = options.doc ?? (typeof document === 'undefined' ? null : document);
      const read = typeof options.readMeta === 'function' ? options.readMeta : null;
      const apply = typeof options.apply === 'function' ? options.apply : () => {};
      const raw = Number(options.intervalMs);
      const intervalMs = Number.isFinite(raw) && raw > 0 ? raw : META_POLL_MS;
      if (read === null) return () => {};
      const external = signalOf(options.signal);
      if (external !== null && external.aborted === true) return () => {};
      const sid = typeof options.sid === 'string' ? options.sid.trim() : '';
      let hub = sid !== '' ? metaHubs.get(sid) : undefined;
      if (hub === undefined || hub.stopped === true) {
        hub = createMetaHub(sid, win, doc);
        if (sid !== '') metaHubs.set(sid, hub);
      }
      const sub = { read, apply, intervalMs, active: true };
      const onAbort = () => {
        stop();
      };
      function stop() {
        if (sub.active !== true) return;
        hub.remove(sub);
        if (external !== null && typeof external.removeEventListener === 'function') {
          try {
            external.removeEventListener('abort', onAbort);
          } catch {
            // 已经撤过：忽略
          }
        }
      }
      if (external !== null && typeof external.addEventListener === 'function') {
        external.addEventListener('abort', onAbort, { once: true });
      }
      hub.add(sub);
      return stop;
    }

    /* ─────────────────── P142 总览：从摘要算出要画的那几块 ─────────────────── */

    /** 短会话号：去掉 `session-` 前缀取前 8 位；空串给「—」。 */
    function shortSessionOf(sessionId) {
      const text = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (text === '') return '—';
      const tail = text.replace(/^session-/iu, '').slice(0, 8);
      return tail === '' ? '—' : tail;
    }

    /** 补两位。 */
    function pad2(value) {
      const n = Math.abs(Math.trunc(Number(value) || 0));
      return n < 10 ? `0${n}` : String(n);
    }

    /** ISO 时间 → 本地 `HH:mm:ss`；读不出来给当时钟。 */
    function clockText(at) {
      const text = typeof at === 'string' ? at.trim() : '';
      const ms = text === '' ? Number.NaN : Date.parse(text);
      const date = Number.isFinite(ms) ? new Date(ms) : new Date();
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
    }

    /** 相对时间：「刚刚」「3 分钟前」「2 小时前」「5 天前」；读不出来给「—」。 */
    function relativeText(at, nowMs) {
      const text = typeof at === 'string' ? at.trim() : '';
      if (text === '') return '—';
      const then = Date.parse(text);
      if (!Number.isFinite(then)) return '—';
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const diff = now - then;
      if (diff < 60000) return '刚刚';
      const minutes = Math.floor(diff / 60000);
      if (minutes < 60) return `${minutes} 分钟前`;
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return `${hours} 小时前`;
      return `${Math.floor(hours / 24)} 天前`;
    }

    /** 已跑时长：「不到 1 分钟」「12 分钟」「2 小时」——与相对时间同口径，去掉「前」。 */
    function elapsedText(at, nowMs) {
      const rel = relativeText(at, nowMs);
      if (rel === '—') return '—';
      if (rel === '刚刚') return '不到 1 分钟';
      return rel.replace(/前$/u, '').trim();
    }

    /**
     * P153：已收工的文案——「待验收 · 已收工 N 分钟」，N 从派活半侧记下的收工时刻算。
     * 摘要是旧宿主回包（没有 idleSince / 待验收）时回空串，行照旧画在跑，一个字都不变。
     * @param {object} row 摘要里的一条在跑行
     * @param {number} nowMs 时间基准（测试可注入）
     */
    function idleTextOf(row, nowMs) {
      const since = typeof row?.idleSince === 'string' ? row.idleSince.trim() : '';
      if (since === '' || row?.['待验收'] !== true) return '';
      const elapsed = elapsedText(since, nowMs);
      return elapsed === '—' ? '待验收 · 已收工' : `待验收 · 已收工 ${elapsed}`;
    }

    /** 批次号 → 人话：`B1` → `第 1 批`；认不出来原样给。 */
    function batchTextOf(value) {
      const raw = typeof value === 'string' ? value.trim() : '';
      if (raw === '') return '—';
      const hit = /^[Bb](\d+)$/u.exec(raw);
      return hit === null ? raw : `第 ${Number(hit[1])} 批`;
    }

    /**
     * 摘要里的在跑环节：只留「已发」「进行中」，按最近动作倒序，必要时截前 N 条。
     * 旧宿主回包没有 `running` → 空数组（不抛错）。
     */
    function runningRowsOf(meta, limit) {
      const list = Array.isArray(meta?.running) ? meta.running : [];
      const rows = [];
      for (const row of list) {
        if (row === null || typeof row !== 'object') continue;
        const state = String(row.state ?? '');
        if (!RUNNING_STATES.includes(state)) continue;
        const idleSince = String(row.idleSince ?? '');
        rows.push({
          id: String(row.id ?? ''),
          name: String(row.name ?? ''),
          state,
          window: String(row.window ?? ''),
          openedAt: String(row.openedAt ?? ''),
          lastAction: String(row.lastAction ?? ''),
          // P153：新字段——已收工待验收的行不画转圈；旧字段一个没动。
          待验收: row['待验收'] === true || idleSince !== '',
          idleSince,
        });
      }
      rows.sort((a, b) => b.lastAction.localeCompare(a.lastAction) || a.id.localeCompare(b.id));
      const cap = Number(limit);
      return Number.isFinite(cap) && cap > 0 ? rows.slice(0, cap) : rows;
    }

    /** 计数兜底：认不出来给 null（页面画「—」）。 */
    function countOf(value) {
      return Number.isFinite(Number(value)) ? Number(value) : null;
    }

    /**
     * 摘要 → 总览要画的数据。旧宿主回包（没有 controller / running）时 `degraded` 为真，
     * 页面只画计数，不抛错、不编造员工行。
     * @param {object} meta readMeta 的回包
     * @param {number} nowMs 相对时间的基准（测试可注入）
     */
    function overviewOf(meta, nowMs) {
      const safe = meta !== null && typeof meta === 'object' ? meta : {};
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const controller = safe.controller !== null && typeof safe.controller === 'object' ? safe.controller : {};
      const counts = safe.counts !== null && typeof safe.counts === 'object' ? safe.counts : {};
      const running = runningRowsOf(safe);
      const hasController = typeof controller.sessionId === 'string' && controller.sessionId.trim() !== '';
      const hasRunning = Array.isArray(safe.running);
      const goals = running.slice(0, 3).map(row => ({ id: row.id, name: row.name, state: row.state }));
      const staff = running.map(row => ({
        id: row.id,
        name: row.name,
        state: row.state,
        windowShort: shortSessionOf(row.window),
        elapsed: elapsedText(row.openedAt !== '' ? row.openedAt : row.lastAction, now),
        // P153：已收工待验收的行——不画转圈，末列换成「待验收 · 已收工 N 分钟」。
        pending: row['待验收'] === true,
        idle: idleTextOf(row, now),
      }));
      const pct = countOf(safe.pct);
      return {
        phase: String(safe.phase ?? ''),
        project: String(safe.project ?? safe.projectName ?? ''),
        batch: batchTextOf(safe.batch),
        updated: clockText(safe.generatedAt),
        controller: {
          round: controller.round === null || controller.round === undefined || String(controller.round).trim() === ''
            ? '—'
            : String(controller.round).trim(),
          short: shortSessionOf(controller.sessionId),
          lastText: relativeText(controller.lastAction, now),
        },
        goals,
        counts: {
          running: countOf(counts['在跑']),
          awaiting: countOf(counts['待验收']),
          pending: countOf(safe.openDebts),
          passRate: pct === null ? '—' : `${pct}%`,
        },
        staff,
        emptyGoal: goals.length === 0,
        emptyStaff: staff.length === 0,
        degraded: !hasController && !hasRunning,
      };
    }

    /* ───────────── P145 页首简略版：会话标题行「看板」右边那一段空白 ───────────── */

    /** 简略版取数间隔：5 秒一轮，窗口 `focus`、页面回到前台都立刻补一次。 */
    const HUD_POLL_MS = 5000;
    /** 「员工」那一块最多列几条在跑行，超出的写「等 N 个」。 */
    const HUD_STAFF_LIMIT = 3;
    /** 没有会话（槽位不给 sessionId、地址里也没有）时条上写的那句话。 */
    const HUD_NO_SESSION_TEXT = '会话未就绪';
    /** 那一块没有内容时写的字。 */
    const HUD_EMPTY_TEXT = '无';
    /** P175：首个结果回来前（以及首轮短暂失败重试中）两块显示的中性状态，不拿「无」冒充空。 */
    const HUD_LOADING_TEXT = '读取中…';
    /**
     * 旧详细面板的打开器登记：会话级面板挂载时登记自己的「打开」动作，面板卸载就撤掉。
     * P189 起 HUD 已没有「展开详细」按钮，`requestPanelOpen` 仅保留为内部/回归接口。
     */
    const panelOpeners = new Set();

    /**
     * 条上的已跑时长：把「12 分钟」「2 小时」压成「12分」「2时」——26px 的条上要放两块，
     * 每个字都要省（连数字与单位之间的空格一起去掉）。语义不变，与看板页里的
     * 「已等 2 分 10 秒」同一种写法；悬停里仍写全称「已跑 12 分钟」。
     */
    function compactElapsed(text) {
      const raw = typeof text === 'string' ? text.trim() : '';
      if (raw === '' || raw === '—') return '—';
      return raw
        .replace(/^不到 1 分钟$/u, '<1分')
        .replace(/\s*分钟$/u, '分')
        .replace(/\s*小时$/u, '时')
        .replace(/\s*天$/u, '天')
        .trim();
    }

    /**
     * 摘要 → 简略版要画的两块。旧宿主回包缺 `controller` / `running` 时各块降级成空态：
     * 不抛错、不编造行。`nowMs` 可注入，测试才比得动相对时间。
     *
     * 条上不写窗口号：`window` 只用来点行跳转；`elapsed` 是悬停里的全称，`elapsedShort` 是条上的简称。
     */
    function hudOf(meta, nowMs) {
      const safe = meta !== null && typeof meta === 'object' ? meta : {};
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const controller = safe.controller !== null && typeof safe.controller === 'object' ? safe.controller : {};
      const rows = runningRowsOf(safe);
      const staff = rows.slice(0, HUD_STAFF_LIMIT).map(row => {
        const elapsed = elapsedText(row.openedAt !== '' ? row.openedAt : row.lastAction, now);
        const idle = idleTextOf(row, now);
        return {
          id: row.id,
          name: row.name,
          state: row.state,
          window: row.window,
          elapsed,
          elapsedShort: compactElapsed(elapsed),
          // P153：已收工待验收的行——条上不画转圈，时长位换成「已收工 12分」，悬停给全称。
          pending: row['待验收'] === true,
          idle,
          idleShort: idle === '' ? '' : `已收工 ${compactElapsed(elapsedText(row.idleSince, now))}`,
        };
      });
      const hasController = typeof controller.sessionId === 'string' && controller.sessionId.trim() !== '';
      const round = controller.round === null || controller.round === undefined || String(controller.round).trim() === ''
        ? '—'
        : String(controller.round).trim();
      return {
        phase: String(safe.phase ?? ''),
        project: String(safe.project ?? safe.projectName ?? ''),
        batch: batchTextOf(safe.batch),
        staff,
        staffMore: Math.max(0, rows.length - staff.length),
        runningCount: rows.length,
        controller: {
          sessionId: hasController ? controller.sessionId.trim() : '',
          round,
          short: hasController ? shortSessionOf(controller.sessionId) : '—',
          lastText: relativeText(controller.lastAction, now),
          lastClock: clockText(controller.lastAction),
        },
        emptyStaff: staff.length === 0,
        degraded: !hasController && !Array.isArray(safe.running),
        failed: String(safe.phase ?? '') === 'error',
        // P175：只有成功回包（phase:'ready'）才算有结果；读取中、首轮失败都还不算「空」。
        loading: String(safe.phase ?? '') !== 'ready',
      };
    }

    /**
     * 信息板点一行 → 跳到那个会话：先走宿主 `uiWorkspace.openSession`，退路 `sessions.open`。
     * 两个服务都没有、或 id 是空的，就只在行上留悬停提示（`title` 里写着会话号），不报错、不抛。
     * @returns {{ok: boolean, how: string}} `how` 只给自查用：`uiWorkspace` / `sessions` / `none` / `empty`
     */
    function jumpToTarget(ctx, sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (id === '') return { ok: false, how: 'empty' };
      const uiWorkspace = serviceOf(ctx, 'uiWorkspace');
      if (uiWorkspace !== null && uiWorkspace !== undefined && typeof uiWorkspace.openSession === 'function') {
        try {
          uiWorkspace.openSession(id);
          return { ok: true, how: 'uiWorkspace' };
        } catch (error) {
          console.warn('[dsh-board] 信息板 openSession 失败:', error);
        }
      }
      const sessions = serviceOf(ctx, 'sessions');
      if (sessions !== null && sessions !== undefined && typeof sessions.open === 'function') {
        try {
          sessions.open(id);
          return { ok: true, how: 'sessions' };
        } catch (error) {
          console.warn('[dsh-board] 信息板 sessions.open 失败:', error);
        }
      }
      return { ok: false, how: 'none' };
    }

    /**
     * 请当前会话的旧看板面板打开（`detail`，直接是详细页）。
     * 面板已经开着就只再写一次「打开」——不换地址、不重载文档，等于把它带到前面。
     * P189 起 HUD 不再渲染「展开详细」按钮，这里保留为内部/回归接口，不再由 HUD 入口调用。
     * @returns {number} 叫应了几个面板（0 = 当前会话的面板没挂载）
     */
    function requestPanelOpen(sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : '';
      let opened = 0;
      for (const opener of panelOpeners) {
        if (opener === null || typeof opener !== 'object') continue;
        if (id !== '' && opener.sessionId !== '' && opener.sessionId !== id) continue;
        try {
          opener.open();
          opened += 1;
        } catch (error) {
          console.warn('[dsh-board] 打开看板面板失败:', error);
        }
      }
      return opened;
    }

    /** 简略版样式：一条横排的行内块，两块之间一条竖线；`prefers-reduced-motion: reduce` 下停转。 */
    const HUD_CSS = `[data-dsh-board-hud]{font:12px/18px "Microsoft YaHei",system-ui,sans-serif;color:var(--dsw-alias-label-primary,#0f1115)}
[data-dsh-board-hud] .dsh-hud-muted{color:var(--dsw-alias-label-secondary,#6b7280)}
[data-dsh-board-hud] .dsh-hud-label{flex:0 0 auto;font-size:13px;font-weight:700;color:var(--dsw-alias-label-primary,#0f1115)}
[data-dsh-board-hud] .dsh-hud-divider{flex:0 0 auto;display:inline-block;width:1px;height:14px;background:var(--dsw-alias-border-l2,rgba(0,0,0,0.12))}
[data-dsh-board-hud] .dsh-hud-id{flex:0 0 auto;font-weight:700}
[data-dsh-board-hud] .dsh-hud-spin{flex:0 0 auto;display:inline-block;width:8px;height:8px;box-sizing:border-box;border:2px solid var(--dsw-alias-brand-primary,#2563eb);border-right-color:var(--dsw-alias-border-l2,rgba(0,0,0,0.12));border-radius:50%;animation:dsh-hud-spin 1s linear infinite}
[data-dsh-board-hud] .dsh-hud-item{display:flex;align-items:center;gap:4px;flex:0 0 auto;min-width:0;height:20px;padding:0 4px;margin:0;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:pointer}
[data-dsh-board-hud] .dsh-hud-small{flex:0 0 auto;height:20px;padding:0 6px;margin:0;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,0.12));border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);font:11px/18px "Microsoft YaHei",system-ui,sans-serif;white-space:nowrap;cursor:pointer}
[data-dsh-board-hud] [data-dsh-board-hud-controller-block],[data-dsh-board-hud] [data-dsh-board-hud-staff]{overflow:hidden}
[data-dsh-board-hud] .dsh-hud-item:hover,[data-dsh-board-hud] .dsh-hud-small:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,0.05));border-color:var(--dsw-alias-border-l2,rgba(0,0,0,0.12))}
@keyframes dsh-hud-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){[data-dsh-board-hud] .dsh-hud-spin{animation:none}}`;

    /**
     * P227：页首简略条与详细面板开合都是全局偏好（不按会话分键），localStorage 是真相源：
     * - `dsh-board:hud-open`：点「看板」开合的那一条；首次无偏好＝收起。
     * - `dsh-board:panel-open`：详细看板面板开关；首次无偏好＝收起。
     * 读写全程 try/catch；存储不可用时就地回落内存、默认仍收起，不抛错。两个组件用各自的订阅集合
     * 在同一模块实例里同步；切会话/重挂载只换数据，不清偏好。
     */
    const BOARD_HUD_OPEN_KEY = 'dsh-board:hud-open';
    const BOARD_PANEL_OPEN_KEY = 'dsh-board:panel-open';
    const prefMemory = new Map();

    function prefStorage() {
      try {
        const box = window.localStorage;
        return box !== null && box !== undefined && typeof box.getItem === 'function' ? box : null;
      } catch {
        return null;
      }
    }

    /** 读全局开合偏好；没有值、值不认识或拿不到存储都按收起。 */
    function readOpenPref(key) {
      const box = prefStorage();
      if (box !== null) {
        try {
          const raw = box.getItem(key);
          const open = raw === '1';
          prefMemory.set(key, open);
          return open;
        } catch {
          return prefMemory.get(key) === true;
        }
      }
      return prefMemory.get(key) === true;
    }

    /** 写全局开合偏好并保留本模块内存兜底；写失败不抛。 */
    function writeOpenPref(key, open) {
      const value = open === true;
      prefMemory.set(key, value);
      const box = prefStorage();
      if (box === null) return;
      try {
        if (typeof box.setItem === 'function') box.setItem(key, value ? '1' : '0');
      } catch {
        // 存储报错：当前模块内存仍记住这次选择，新开页回到默认收起
      }
    }

    const hudOpenListeners = new Set();
    const panelOpenListeners = new Set();

    function notifyOpenListeners(listeners, label) {
      for (const fn of [...listeners]) {
        try {
          fn();
        } catch (error) {
          console.warn(`[dsh-board] ${label}开合订阅出错:`, error);
        }
      }
    }

    /** 简略版开着没有（全局一份，默认关；sessionId 仅为兼容旧调用保留）。 */
    function hudOpenOf(sessionId) {
      void sessionId;
      return readOpenPref(BOARD_HUD_OPEN_KEY);
    }

    /** 写简略版全局偏好并通知按钮/条；订阅者出错不影响别的订阅者。 */
    function setHudOpen(sessionId, open) {
      void sessionId;
      writeOpenPref(BOARD_HUD_OPEN_KEY, open === true);
      notifyOpenListeners(hudOpenListeners, '简略版');
    }

    /** 切换开合（「看板」按钮与条上「收起」都走这一处）。 */
    function toggleHudOpen(sessionId) {
      setHudOpen(sessionId, hudOpenOf(sessionId) !== true);
    }

    /** 订阅开合变化；返回值是退订函数（组件在 useEffect 里撤）。 */
    function subscribeHudOpen(fn) {
      hudOpenListeners.add(fn);
      return () => {
        hudOpenListeners.delete(fn);
      };
    }

    /** 详细看板面板开着没有（全局一份，默认关；sessionId 仅为兼容旧调用保留）。 */
    function panelOpenOf(sessionId) {
      void sessionId;
      return readOpenPref(BOARD_PANEL_OPEN_KEY);
    }

    /** 写详细面板全局偏好并通知挂载的 BoardEntry；重挂载/切会话仍读同一份。 */
    function setPanelOpen(sessionId, open) {
      void sessionId;
      writeOpenPref(BOARD_PANEL_OPEN_KEY, open === true);
      notifyOpenListeners(panelOpenListeners, '看板面板');
    }

    function togglePanelOpen(sessionId) {
      setPanelOpen(sessionId, !panelOpenOf(sessionId));
    }

    function subscribePanelOpen(fn) {
      panelOpenListeners.add(fn);
      return () => {
        panelOpenListeners.delete(fn);
      };
    }

    /** 条上一块的排法：横向排、放不下就截断。 */
    const HUD_GROUP_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      flex: '0 1 auto',
      minWidth: '0',
      overflow: 'hidden',
    };

    /**
     * 页首简略版（注册在 `conversation.session.header.actions` 的 order 3，紧挨「看板」按钮）。
     *
     * 默认**不渲染**：点「看板」才出现，再点「看板」或条上「收起」消失（开合在全局 `dsh-board:hud-open` 偏好）。
     * P317：条尾在「收起」左侧直接渲染「指挥全景」入口（BoardPanoramaEntry），只在展开时出现，身份传槽位原始 sessionId。
     * 条上两块：总控（第 N 任 · 最近动作相对时间，不写会话号）/ 员工（在跑行：转圈 + 环节号 + 已跑时长，
     * 名称不进条面、只写在悬停里；最多 3 行，超出写「等 N 个」；没有写「无」）。
     * P189：条尾只留「收起」一颗小按钮；用户明确要求删掉的「展开详细」不再渲染。
     *
     * P175：摘要按 sid 分键（`metaBox.sid === sid` 才拿来画），切会话那一刻旧项目的行就下屏、显示
     * 「读取中…」；订阅走 `startMetaPolling` 的按 sid 共享通道，切走后旧请求被 abort，晚到的旧回包不会写进来。
     * 首个结果回来前和首轮短暂失败重试中都显示 `HUD_LOADING_TEXT`，只有成功回包且对应块为空才显示「无」。
     *
     * 会话只认槽位 props（`({ ctx, sessionId })`）；空串时退回 `resolveSessionId('')` 的地址兜底链。
     * 不再碰 `sessions` 服务——上一版挂在 root 作用域的浮层上，那一层没有会话级服务、注入也等不到。
     */
    function BoardHud({ ctx, sessionId }) {
      const sid = resolveSessionId(sessionId);
      const [open, setOpenState] = React.useState(() => hudOpenOf(sid));
      /** 摘要连同它所属的 sid 一起存：只认当前 sid 的那一份，旧项目的回包进不了这一页。 */
      const [metaBox, setMetaBox] = React.useState({ sid: '', meta: null });
      const alive = React.useRef(true);

      React.useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
        };
      }, []);

      // 跟着「看板」按钮走：同一个模块级状态，两边一起变。
      React.useEffect(() => {
        setOpenState(hudOpenOf(sid));
        return subscribeHudOpen(() => setOpenState(hudOpenOf(sid)));
      }, [sid]);

      // 关着就不取数（条上没东西可画）；开着时订阅这个 sid 的共享摘要通道：挂上立刻取一次，
      // 之后按 HUD_POLL_MS（与按钮同一 sid 时由共享通道取更短的 2.5 秒）走；切 sid / 收起 / 卸载即退订并取消在途请求。
      React.useEffect(() => {
        if (open !== true || sid === '') return undefined;
        return startMetaPolling({
          sid,
          readMeta: signal => readMeta(sid, { signal }),
          apply: next => {
            if (!alive.current) return;
            setMetaBox(prev => {
              const current = prev.sid === sid ? prev.meta : null;
              // 取数失败：这个会话已经有过正常摘要就留着上一份（空条比旧数据更误导），等重试/下一轮恢复。
              if (next.phase === 'error' && current !== null && current.phase === 'ready') return prev;
              return { sid, meta: next };
            });
          },
          intervalMs: HUD_POLL_MS,
        });
      }, [sid, open]);

      // 默认不渲染：开合由「看板」按钮决定。
      if (open !== true) return null;

      // 只画属于当前 sid 的摘要；切到新会话时旧项目那份直接视为还没有结果（读取中）。
      const meta = metaBox.sid === sid ? metaBox.meta : null;
      const board = hudOf(meta, Date.now());
      const bound = sid !== '';
      const go = target => () => {
        jumpToTarget(ctx, target);
      };

      /** 一块的小标题：「总控」「员工」13px 加粗，比内容醒目。 */
      const label = text => h('span', { className: 'dsh-hud-label' }, text);

      const loadingSpan = (attr, key) => h('span', {
        [attr]: '',
        'data-dsh-board-hud-loading': '',
        key,
        className: 'dsh-hud-muted',
        title: '正在读取这个会话的看板摘要',
      }, HUD_LOADING_TEXT);

      const controllerRow = board.loading === true
        ? loadingSpan('data-dsh-board-hud-controller-loading', 'hud-controller-loading')
        : board.controller.sessionId === ''
        ? h('span', {
          'data-dsh-board-hud-controller-empty': '',
          'data-dsh-board-hud-empty': '',
          className: 'dsh-hud-muted',
          title: '账本里还没有总控会话',
        }, HUD_EMPTY_TEXT)
        : h('button', {
          type: 'button',
          className: 'dsh-hud-item',
          'data-dsh-board-hud-controller': '',
          title: `第 ${board.controller.round} 任 · 最近动作 ${board.controller.lastClock}`,
          onClick: go(board.controller.sessionId),
        },
        h('span', { style: { flex: '0 0 auto' } }, `第 ${board.controller.round} 任`),
        h('span', { className: 'dsh-hud-muted', style: { flex: '0 0 auto' } }, '·'),
        h('span', { 'data-dsh-board-hud-controller-last': '', className: 'dsh-hud-muted', style: { flex: '0 0 auto' } }, board.controller.lastText));

      const staffRows = board.staff.map(row => h('button', {
        type: 'button',
        className: 'dsh-hud-item',
        key: `hud-staff-${row.id}`,
        'data-dsh-board-hud-staff-row': row.id,
        // 悬停写工作内容：环节号 + 环节名 + 状态 + 已跑时长；窗口号只用来跳转，不进文案。
        // P153：已收工的行不写在跑，写「待验收 · 已收工 N 分钟」。
        title: row.idle !== ''
          ? `${row.id} ${row.name} · ${row.idle}`
          : `${row.id} ${row.name} · ${row.state} · 已跑 ${row.elapsed}`,
        onClick: go(row.window),
      },
      // 在跑标记：8px 圆环，1 秒一圈；`prefers-reduced-motion: reduce` 下停转、圆环留着。
      // P153：已收工的环节不再画转圈——它已经不在跑，只等验收。
      row.pending === true
        ? null
        : h('span', { 'data-dsh-board-hud-spin': '', className: 'dsh-hud-spin', 'aria-hidden': 'true' }),
      h('b', { className: 'dsh-hud-id', style: { flex: '0 0 auto' } }, row.id),
      h('span', { 'data-dsh-board-hud-elapsed': '', className: 'dsh-hud-muted', style: { flex: '0 0 auto' } }, row.pending === true ? row.idleShort : row.elapsedShort)));

      const staffBlock = board.loading === true
        ? loadingSpan('data-dsh-board-hud-staff-loading', 'hud-staff-loading')
        : board.emptyStaff
        ? h('span', {
          'data-dsh-board-hud-staff-empty': '',
          'data-dsh-board-hud-empty': '',
          className: 'dsh-hud-muted',
          title: '当前没有在跑的环节',
        }, HUD_EMPTY_TEXT)
        : [
          ...staffRows,
          board.staffMore > 0
            ? h('span', {
              'data-dsh-board-hud-more': '',
              className: 'dsh-hud-muted',
              key: 'hud-more',
              style: { flex: '0 0 auto' },
            }, `等 ${board.staffMore} 个`)
            : null,
        ];

      const smallButton = (attrs, text) => h('button', {
        type: 'button',
        className: 'dsh-hud-small',
        ...attrs,
      }, text);

      return h('div', {
        'data-dsh-board-hud': '',
        'data-dsh-board-hud-bar': '',
        'data-dsh-board-hud-bound': bound ? 'true' : 'false',
        'aria-label': '多智能体工作台简略版',
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          flex: '1 1 auto',
          minWidth: '360px',
          height: '26px',
          minHeight: '26px',
          maxWidth: '100%',
          overflow: 'hidden',
          font: '12px/18px "Microsoft YaHei", system-ui, sans-serif',
          color: 'var(--dsw-alias-label-primary, #0f1115)',
        },
      },
      h('style', { 'data-dsh-board-hud-style': '' }, HUD_CSS),
      bound
        ? h('div', { 'data-dsh-board-hud-controller-block': '', key: 'hud-controller', style: HUD_GROUP_STYLE },
          label('总控'),
          controllerRow)
        : null,
      bound ? h('span', {
        'data-dsh-board-hud-divider': '',
        key: 'hud-divider',
        className: 'dsh-hud-divider',
        'aria-hidden': 'true',
      }, '') : null,
      h('div', { 'data-dsh-board-hud-staff': '', key: 'hud-staff', style: HUD_GROUP_STYLE },
        bound ? label('员工') : null,
        bound ? staffBlock : h('span', {
          'data-dsh-board-hud-empty': '',
          className: 'dsh-hud-muted',
          key: 'hud-unbound',
        }, HUD_NO_SESSION_TEXT)),
      h(BoardPanoramaEntry, {
        key: 'hud-panorama',
        ctx,
        // P317：指挥全景随简略条开合；身份只传槽位原始 sessionId，不借 resolveSessionId 的地址兜底。
        sessionId: typeof sessionId === 'string' ? sessionId : '',
      }),
      smallButton({
        'data-dsh-board-hud-collapse': '',
        title: '收起简略版（也可以再点一下「看板」）',
        onClick: () => {
          setHudOpen(sid, false);
        },
      }, '收起'));
    }

    /* ─────────────────────── 点环节框 → 切到该环节的会话窗口 ─────────────────────── */

    /** 面板 iframe 里点环节框发来的指令；回话用 RESULT_CHANNEL。 */
    const OPEN_CHANNEL = 'dsh-board:open-session';
    const RESULT_CHANNEL = 'dsh-board:open-session-result';

    /** 切不过去时给用户看的话。 */
    const JUMP_TEXT = {
      gone: '该窗口已不存在',
      empty: '该环节没登记员工窗口',
      noApi: '宿主的会话导航不可用（缺 uiWorkspace 服务）',
    };

    /** 跳转成功后收起面板：面板挂载时登记，卸载时撤掉。 */
    let closePanel = null;

    /** 取一个客户端服务：优先 ctx.get，退回直接属性。 */
    function serviceOf(ctx, name) {
      try {
        if (typeof ctx.get === 'function') {
          const found = ctx.get(name);
          if (found !== undefined && found !== null) return found;
        }
      } catch {
        // 服务不存在就当没有
      }
      return ctx[name];
    }

    /** 会话列表里列着这个 id 没有；列表还没就绪时返回 true（不挡跳转）。 */
    function sessionKnown(sessions, sessionId) {
      const snapshot = sessions?.list?.getSnapshot?.();
      const byId = snapshot?.byId;
      if (byId === null || typeof byId !== 'object' || Array.isArray(byId)) return true;
      if (snapshot.phase !== undefined && snapshot.phase !== 'ready') return true;
      return byId[sessionId] !== undefined;
    }

    /**
     * 按 sessionId 切到该会话（宿主 uiWorkspace.openSession）。
     * 不抛错：会话没了 / 宿主没这个服务，都返回一句给用户看的话。
     * @returns {Promise<{ok:boolean, reason:string, message:string}>}
     */
    async function jumpToSession(ctx, sessionId) {
      const id = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (id === '') return { ok: false, reason: 'empty', message: JUMP_TEXT.empty };
      const uiWorkspace = serviceOf(ctx, 'uiWorkspace');
      if (uiWorkspace === null || uiWorkspace === undefined || typeof uiWorkspace.openSession !== 'function') {
        return { ok: false, reason: 'no-api', message: JUMP_TEXT.noApi };
      }
      if (!sessionKnown(serviceOf(ctx, 'sessions'), id)) {
        return { ok: false, reason: 'gone', message: JUMP_TEXT.gone };
      }
      try {
        uiWorkspace.openSession(id);
      } catch (error) {
        console.warn('[dsh-board] openSession 失败:', error);
        return { ok: false, reason: 'gone', message: JUMP_TEXT.gone };
      }
      return { ok: true, reason: 'ok', message: '' };
    }

    /** iframe 的点框指令：切会话 → 回话给 iframe → 成功就收起面板。 */
    async function onOpenMessage(ctx, event) {
      const data = event === null || event === undefined ? null : event.data;
      if (data === null || typeof data !== 'object' || data.type !== OPEN_CHANNEL) return undefined;
      if (event.origin !== window.location.origin) return undefined;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId.trim() : '';
      const result = await jumpToSession(ctx, sessionId);
      const reply = {
        type: RESULT_CHANNEL,
        sessionId,
        ok: result.ok === true,
        reason: result.reason,
        message: result.message,
      };
      const source = event.source;
      if (source !== null && source !== undefined && typeof source.postMessage === 'function') {
        try {
          source.postMessage(reply, event.origin);
        } catch (error) {
          console.warn('[dsh-board] 回话失败:', error);
        }
      }
      if (result.ok === true) {
        if (typeof closePanel === 'function') {
          try {
            closePanel();
          } catch {
            // 面板已经收起 / 还没挂载，不影响切窗口
          }
        }
        // P187：从指挥全景整页里点员工会话跳转成功，也收起整页承载面。
        closePanoramaOverlays();
      }
      return result;
    }

    /* ───────────────────── 自动刷新：换内容，不换文档 ───────────────────── */

    /**
     * iframe 里那个可滚动节点：先找 `document.scrollingElement`，读不到再退 `documentElement`、`body`。
     * 跨域 / 文档还没就位时读不到就返回 null（不抛错）。面板 iframe 与父页同源（同一个
     * `127.0.0.1:<port>`），所以父页能直接摸 `contentWindow.document`，不用加 postMessage 协议。
     */
    function scrollNodeOf(win) {
      try {
        const doc = win === null || win === undefined ? null : win.document;
        if (doc === null || doc === undefined) return null;
        for (const key of ['scrollingElement', 'documentElement', 'body']) {
          const node = doc[key];
          if (node !== null && node !== undefined && typeof node.scrollTop === 'number') return node;
        }
      } catch {
        // 跨域或文档已销毁：读不到就当没有
      }
      return null;
    }

    /** 读 iframe 的滚动位置：`{ top, left }`；读不到返回 null。 */
    function readScroll(win) {
      const node = scrollNodeOf(win);
      if (node === null) return null;
      const top = Number(node.scrollTop);
      const left = Number(node.scrollLeft);
      return { top: Number.isFinite(top) ? top : 0, left: Number.isFinite(left) ? left : 0 };
    }

    /** 某个方向能写到多大：`max(0, scrollHeight - clientHeight)`；读不到返回 null（不夹）。 */
    function capacityOf(node, axis) {
      try {
        const size = axis === 'x'
          ? Number(node.scrollWidth) - Number(node.clientWidth)
          : Number(node.scrollHeight) - Number(node.clientHeight);
        return Number.isFinite(size) ? Math.max(0, size) : null;
      } catch {
        return null;
      }
    }

    /**
     * 把要写的位置夹进当前文档能写的范围：上限是 `max(0, scrollHeight - clientHeight)`（横向同理）。
     * 高度读不到就不夹。刷新时 load 刚触发、字体还没排完，`scrollHeight` 往往比最终的短；
     * 不夹就会把 480 写进只有 200 的文档里，视口落到底下的空白区，用户一滚布局才补上、内容才出现。
     */
    function clampScroll(node, position) {
      const source = position === null || position === undefined ? {} : position;
      const top = Number.isFinite(Number(source.top)) ? Number(source.top) : 0;
      const left = Number.isFinite(Number(source.left)) ? Number(source.left) : 0;
      const capTop = capacityOf(node, 'y');
      const capLeft = capacityOf(node, 'x');
      return {
        top: capTop === null ? top : Math.min(Math.max(0, top), capTop),
        left: capLeft === null ? left : Math.min(Math.max(0, left), capLeft),
      };
    }

    /** 量一次内容尺寸：只读 `scrollHeight/scrollWidth`，用来判断「高度还在不在变」。 */
    function sizeOf(win) {
      const node = scrollNodeOf(win);
      if (node === null) return null;
      try {
        const top = Number(node.scrollHeight);
        const left = Number(node.scrollWidth);
        if (!Number.isFinite(top) || !Number.isFinite(left)) return null;
        return { top, left };
      } catch {
        return null;
      }
    }

    /**
     * 写完补一次重绘：优先 `win.scrollTo({ behavior: 'instant' })`——Chromium 里从父页跨文档
     * 直接写 `scrollTop`，偶尔要等下一次输入事件才合成出画面；`scrollTo` 走滚动 API，会当场重绘。
     * 拿不到 `scrollTo`（或它不认 options）就再直接赋一次。一律 instant，不用 smooth：这里要的是
     * 画面就位，不是动画。
     */
    function paintScroll(win, node, target) {
      try {
        if (win !== null && win !== undefined && typeof win.scrollTo === 'function') {
          win.scrollTo({ top: target.top, left: target.left, behavior: 'instant' });
          return true;
        }
      } catch {
        // 老实现不认 options：落到下面再赋一次
      }
      try {
        node.scrollTop = target.top;
        node.scrollLeft = target.left;
        return true;
      } catch {
        return false;
      }
    }

    /** 把滚动位置夹住后写回 iframe，并补一次重绘；写成功返回 true。 */
    function writeScroll(win, position) {
      if (position === null || position === undefined) return false;
      const node = scrollNodeOf(win);
      if (node === null) return false;
      const target = clampScroll(node, position);
      try {
        node.scrollTop = target.top;
        node.scrollLeft = target.left;
      } catch {
        return false;
      }
      paintScroll(win, node, target);
      return true;
    }

    /**
     * 自愈：当前位置超出合法范围（`scrollTop > scrollHeight - clientHeight`，横向同理）就立刻纠回。
     * 任何刷新路径（就地换内容 / 换地址 / 首帧 load）收尾都要调它：内容一矮下来，视口就落在白区，
     * 而浏览器只负责把值夹回上限、不负责让你看见内容。
     * @returns {{healed:boolean, top:number|null, cap:number|null}}
     */
    function healScroll(win) {
      const node = scrollNodeOf(win);
      if (node === null) return { healed: false, top: null, cap: null };
      const current = readScroll(win);
      if (current === null) return { healed: false, top: null, cap: null };
      const legal = clampScroll(node, current);
      const out = Math.abs(legal.top - current.top) > 0.5 || Math.abs(legal.left - current.left) > 0.5;
      if (!out) return { healed: false, top: current.top, cap: capacityOf(node, 'y') };
      writeScroll(win, legal);
      return { healed: true, from: current.top, top: legal.top, cap: capacityOf(node, 'y') };
    }

    /**
     * 等 `count` 帧再执行回调：优先用 iframe 自己的 `requestAnimationFrame`（跟那个文档的重绘同一拍），
     * 拿不到再退父页的，最后退 16ms 定时器。回调一定异步，不会在 load 回调里同步写。
     */
    function afterFrames(win, count, callback) {
      let left = Math.max(1, Math.trunc(count));
      const step = () => {
        left -= 1;
        if (left <= 0) {
          callback();
          return;
        }
        next();
      };
      const next = () => {
        try {
          if (win !== null && win !== undefined && typeof win.requestAnimationFrame === 'function') {
            win.requestAnimationFrame(step);
            return;
          }
        } catch {
          // 跨域：往下退
        }
        try {
          if (typeof window !== 'undefined' && window !== null && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(step);
            return;
          }
        } catch {
          // 没有 rAF：往下退
        }
        setTimeout(step, 16);
      };
      next();
    }

    /** 连续两帧量到同一个高度，才算「高度稳定」；这个上限只防 rAF 不回调时不收尾，不参与时机判断。 */
    const MAX_SETTLE_FRAMES = 120;

    /**
     * 按当前文档高度夹一遍再写；已经就在那儿就不写（免得来回抖）。
     * `run` 可为 null（就地换内容那条路不需要「用户滚过就撒手」的判定，它的窗口只有一两帧）。
     */
    function writeClamped(win, want, run) {
      if (run !== null && run !== undefined && run.cancelled === true) return null;
      const node = scrollNodeOf(win);
      if (node === null) return null;
      const target = clampScroll(node, want);
      const before = readScroll(win);
      const inPlace = before !== null
        && Math.abs(before.top - target.top) <= 1
        && Math.abs(before.left - target.left) <= 1;
      if (!inPlace) writeScroll(win, target);
      if (run !== null && run !== undefined) {
        run.wrote = true;
        run.lastTop = target.top;
        run.lastLeft = target.left;
      }
      return { target, inPlace };
    }

    /**
     * 等「内容高度稳定」再写回——不是等固定毫秒。
     *
     * 每帧量一次 `scrollHeight/scrollWidth`：还在变就只记下来、先不写（写早了一定会落在错的位置）；
     * 连续两帧不变才算稳定，这时按最终高度钳制写回，再自愈一次。
     * 换地址那条退路上，高度从 0 长到 4000、折叠一个区块后变矮、字体晚排完，都走同一条路。
     * 用户的滚动由 `run.userScrolled` 判（`watchUserScroll`），他接手后这轮立刻撒手。
     * @returns {() => void} 取消函数
     */
    function settleScroll(win, want, run) {
      const position = want === null || want === undefined ? { top: 0, left: 0 } : want;
      let last = sizeOf(win);
      let stable = 0;
      let frames = 0;
      let stopped = false;
      const stop = () => {
        stopped = true;
      };
      const finish = () => {
        if (stopped) return;
        stop();
        writeClamped(win, position, run);
        healScroll(win);
      };
      const step = () => {
        if (stopped) return;
        if (run !== null && run !== undefined && (run.cancelled === true || run.userScrolled === true)) {
          stop();
          return;
        }
        const size = sizeOf(win);
        const moved = size === null || last === null || size.top !== last.top || size.left !== last.left;
        last = size;
        frames += 1;
        if (moved) {
          // 高度还在变：写早了必然写错位置，等它稳。
          stable = 0;
          if (frames >= MAX_SETTLE_FRAMES) {
            finish();
            return;
          }
          afterFrames(win, 1, step);
          return;
        }
        stable += 1;
        if (stable >= 2 || frames >= MAX_SETTLE_FRAMES) {
          finish();
          return;
        }
        afterFrames(win, 1, step);
      };
      afterFrames(win, 1, step);
      return stop;
    }

    /**
     * 「生成时间」那一格：每次刷新都会变（秒级），比对内容时先剔掉。
     * 口径与自检里的 `comparable()` 同一处，剔掉之后剩下的才是「内容」。
     */
    const STAMP_CELL = /<div><span class="muted">生成时间<\/span><br><b[^>]*>[^<]*<\/b><\/div>/u;
    const STAMP_VALUE = /<div><span class="muted">生成时间<\/span><br><b[^>]*>([^<]*)<\/b><\/div>/u;

    /** 页面内容指纹：剔掉生成时间那一格。两次取回同一份内容，指纹逐字相等。 */
    function contentFingerprint(html) {
      return String(html === null || html === undefined ? '' : html).replace(STAMP_CELL, '');
    }

    /** 从一份 HTML 里抠出「生成时间」那格的字；没有就空串。 */
    function stampTextOf(html) {
      const hit = STAMP_VALUE.exec(String(html === null || html === undefined ? '' : html));
      return hit === null ? '' : hit[1];
    }

    /**
     * 内容没变时唯一要动的地方：把顶部「生成时间」那格的小字换成新的。
     * 按结构找而不是加标记——服务端那份 HTML 里有别的自检在逐字比，不多挂属性。
     * @returns {boolean} 是否真的改了一个字
     */
    function writeStamp(doc, text) {
      const value = String(text === null || text === undefined ? '' : text);
      if (value === '' || doc === null || doc === undefined) return false;
      let cells = [];
      try {
        cells = Array.from(doc.querySelectorAll('.top > div'));
      } catch {
        return false;
      }
      for (const cell of cells) {
        const head = cell === null || cell === undefined ? null : cell.firstElementChild;
        if (head === null || head === undefined) continue;
        if (String(head.textContent ?? '').trim() !== '生成时间') continue;
        const bold = typeof cell.querySelector === 'function' ? cell.querySelector('b') : null;
        if (bold === null || bold === undefined) return false;
        if (String(bold.textContent ?? '') === value) return false;
        bold.textContent = value;
        return true;
      }
      return false;
    }

    /** 一块的身份（诊断用）：`data-board-fold` → `id` → `class` → 标签名。 */
    function blockKeyOf(node) {
      if (node === null || node === undefined) return '';
      const attr = name => {
        try {
          const value = typeof node.getAttribute === 'function' ? node.getAttribute(name) : null;
          return value === null || value === undefined ? '' : String(value).trim();
        } catch {
          return '';
        }
      };
      const fold = attr('data-board-fold');
      if (fold !== '') return `fold:${fold}`;
      const id = attr('id');
      if (id !== '') return `id:${id}`;
      const cls = attr('class').replace(/\s+/gu, ' ').trim();
      if (cls !== '') return `class:${cls}`;
      return `tag:${String(node.tagName ?? node.nodeName ?? '').toUpperCase()}`;
    }

    /** 正文里的 `<script>` 一律不搬（页面脚本已经跑过，搬进来也不会执行）。 */
    function isScriptNode(node) {
      return node !== null && node !== undefined && node.nodeType === 1
        && String(node.tagName ?? node.nodeName ?? '').toUpperCase() === 'SCRIPT';
    }

    /** 一块里每个 `<details>` 的身份：折叠名或环节 id；认不出返回空串（不冒充展开/收起）。 */
    function detailsKeyOf(node) {
      if (node === null || node === undefined) return '';
      const attr = name => {
        try {
          const value = typeof node.getAttribute === 'function' ? node.getAttribute(name) : null;
          return value === null || value === undefined ? '' : String(value).trim();
        } catch {
          return '';
        }
      };
      const fold = attr('data-board-fold');
      if (fold !== '') return `fold:${fold}`;
      const timeline = attr('data-stage-timeline');
      if (timeline !== '') return `tl:${timeline}`;
      return '';
    }

    /** 记一块里 `<details>` 的开合（折叠名 / 环节 id 作键），换块后照原样落回去。 */
    function foldStateOf(root) {
      const state = new Map();
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return state;
      let list = [];
      try {
        list = Array.from(root.querySelectorAll('details'));
        // 根节点自己就是个 `<details>`（「环节明细」那块就是）：querySelectorAll 不含它自己，单列一次。
        if (detailsKeyOf(root) !== '') list.unshift(root);
      } catch {
        return state;
      }
      for (const node of list) {
        const key = detailsKeyOf(node);
        if (key === '') continue;
        state.set(key, node.open === true);
      }
      return state;
    }

    /** 把记下来的开合落回一块新节点；返回改动条数。 */
    function restoreFolds(root, state) {
      if (state === null || state === undefined || typeof state.size !== 'number' || state.size === 0) return 0;
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return 0;
      let list = [];
      try {
        list = Array.from(root.querySelectorAll('details'));
        if (detailsKeyOf(root) !== '') list.unshift(root);
      } catch {
        return 0;
      }
      let changed = 0;
      for (const node of list) {
        const key = detailsKeyOf(node);
        if (key === '' || state.has(key) !== true) continue;
        const open = state.get(key) === true;
        if (open === true && node.open !== true) {
          node.open = true;
          changed += 1;
        } else if (open !== true && node.open === true) {
          node.open = false;
          changed += 1;
        }
      }
      return changed;
    }

    /**
     * 一块内容的「长相」：比对时把运行时才有的东西剔掉——
     * `<details open>`（用户点的）、`data-*-bound`（我们挂监听留的标记）。剩下不一样的才算内容变了。
     */
    function blockSignature(node) {
      if (node === null || node === undefined) return '';
      const raw = typeof node.outerHTML === 'string'
        ? node.outerHTML
        : String(node.textContent ?? '');
      return raw
        .replace(/\s(?:open|data-board-fold-bound|data-dsh-filter-bound)="[^"]*"/gu, '')
        .replace(/\sopen(?=[\s>/])/gu, '');
    }

    /**
     * 就地换内容：把新 HTML 的 body 子节点搬进现有 iframe 文档，不导航、不重载。
     *
     * P141 改了两件事，都是为了「刷新不闪」：
     * 1. **内容没变就一个节点都不碰**：先比指纹（剔掉生成时间那一格），相等就只改「生成时间」的小字，
     *    20 秒一次的空转不再重画，也就没有闪。
     * 2. **变了只换真变了的那几块**：顶层区块按位置配对（两边块数一样、每块标签类型一样），
     *    只 `replaceChild` 内容不一样的那块，其余节点连同展开状态原地不动；配不上（块数变了）才退回整块换——
     *    整块换前也把每块的 `<details>` 开合记下来，换完当场落回。
     * 不论走哪条，都在同一个任务里落位 + 写回滚动，浏览器只画一帧，看到的是「新内容 + 原位置」。
     * @param win iframe 的 contentWindow
     * @param html 新页面 HTML
     * @param parse 可选：`html => Document`；缺省用父页的 `DOMParser`（自检时可注入假的）
     * @param memory 可选：`{last, blocks}`——上一份的指纹与各区块长相；给了才做「内容没变就不碰 DOM」
     *   与「只换真变了的块」（`blocks` 缺省时退回跟现文档逐块比）
     * @returns {{ok:boolean, reason:string, unchanged?:boolean, replaced?:number, before:object|null, after:object|null}}
     */
    function swapBoardContent(win, html, parse, memory) {
      const doc = win === null || win === undefined ? null : win.document;
      if (doc === null || doc === undefined || doc.body === null || doc.body === undefined) {
        return { ok: false, reason: 'iframe 文档还没就位', before: null, after: null };
      }
      const hook = win.__dshBoard;
      if (hook === null || hook === undefined || typeof hook.applyFold !== 'function') {
        return { ok: false, reason: '页面没有折叠恢复钩子（旧页面）', before: null, after: null };
      }
      const next = String(html === null || html === undefined ? '' : html);
      const fingerprint = contentFingerprint(next);
      const remember = memory !== null && typeof memory === 'object' ? memory : null;
      // ① 内容没变：不解析、不换节点，只把「生成时间」那格的字换掉。
      if (remember !== null && typeof remember.last === 'string' && remember.last !== ''
        && remember.last === fingerprint) {
        writeStamp(doc, stampTextOf(next));
        return {
          ok: true,
          reason: '',
          unchanged: true,
          replaced: 0,
          before: readScroll(win),
          after: readScroll(win),
          cap: capacityOf(scrollNodeOf(win), 'y'),
        };
      }
      let parsed = null;
      try {
        const parser = typeof parse === 'function'
          ? parse
          : text => new DOMParser().parseFromString(text, 'text/html');
        parsed = parser(next);
      } catch (error) {
        return { ok: false, reason: `解析失败：${error instanceof Error ? error.message : String(error)}`, before: null, after: null };
      }
      if (parsed === null || parsed === undefined || parsed.body === null || parsed.body === undefined) {
        return { ok: false, reason: '新 HTML 没有 body', before: null, after: null };
      }
      const before = readScroll(win);
      let dropped = 0;
      const olds = [];
      for (const node of Array.from(doc.body.childNodes ?? doc.body.children ?? [])) {
        if (isScriptNode(node)) {
          dropped += 1;
          continue;
        }
        olds.push(node);
      }
      const news = [];
      for (const child of Array.from(parsed.body.childNodes ?? parsed.body.children ?? [])) {
        if (isScriptNode(child)) continue;
        news.push(child);
      }
      // ② 变了：按位置配对（两边块数一样、每块标签类型一样），只换真变了的那几块；
      //    配不上才整块换。
      //    比对用的是「上一份取回的 HTML 里那几块的长相」（`remember.blocks`），不是现文档里的节点——
      //    现文档被页面脚本改过（筛掉了行、排队条刷了字），拿它比会把没改内容的区块也算成变了。
      //    没有记录时（第一次刷新）才退回跟现文档比。
      const stored = remember !== null && Array.isArray(remember.blocks) ? remember.blocks : null;
      const shapes = news.map(node => blockSignature(node));
      const changedAt = index => (stored !== null && stored.length === shapes.length
        ? stored[index] !== shapes[index]
        : blockSignature(olds[index]) !== shapes[index]);
      const sameTag = (left, right) => String(left.tagName ?? '').toUpperCase() === String(right.tagName ?? '').toUpperCase();
      const paired = olds.length === news.length
        && news.every((node, index) => sameTag(olds[index], node));
      let replaced = 0;
      if (paired) {
        for (let index = 0; index < news.length; index += 1) {
          if (!changedAt(index)) continue;
          const oldNode = olds[index];
          const folds = foldStateOf(oldNode);
          const imported = doc.importNode(news[index], true);
          restoreFolds(imported, folds);
          doc.body.replaceChild(imported, oldNode);
          replaced += 1;
        }
      } else {
        const folds = new Map();
        for (const node of olds) {
          for (const [key, open] of foldStateOf(node)) folds.set(key, open);
        }
        const fragment = doc.createDocumentFragment();
        for (const child of news) fragment.appendChild(doc.importNode(child, true));
        doc.body.replaceChildren(fragment);
        restoreFolds(doc.body, folds);
        replaced = news.length;
      }
      if (remember !== null) {
        remember.last = fingerprint;
        remember.blocks = shapes;
      }
      // 折叠 / 筛选 / 排队条 / 变更记录展开，全在同一个任务里落位，再按新高度钳回滚动位置。
      hook.applyFold();
      if (typeof hook.applyTimeline === 'function') hook.applyTimeline();
      // 「生成时间」那格所在的那一块没被换掉时，补一次小字更新（换了就已经是新的了）。
      writeStamp(doc, stampTextOf(next));
      if (before !== null) writeScroll(win, before);
      return {
        ok: true,
        reason: '',
        unchanged: false,
        replaced,
        droppedScripts: dropped,
        before,
        after: readScroll(win),
        cap: capacityOf(scrollNodeOf(win), 'y'),
      };
    }

    /**
     * 没有折叠钩子的旧页面：只换正文体，不换地址。
     * 新页面里的 `<script>` 用 importNode 搬进来也不会执行，所以这里没有「装钩子」这一步；
     * 目的只是让 20 秒刷新不再整页导航。下一份如果带了钩子，就回到 `swapBoardContent`。
     * @returns {{ok:boolean, reason:string}}
     */
    function swapBoardBody(win, html, parse) {
      const doc = win === null || win === undefined ? null : win.document;
      if (doc === null || doc === undefined || doc.body === null || doc.body === undefined) {
        return { ok: false, reason: 'iframe 文档还没就位' };
      }
      let parsed = null;
      try {
        const parser = typeof parse === 'function'
          ? parse
          : text => new DOMParser().parseFromString(text, 'text/html');
        parsed = parser(html);
      } catch (error) {
        return { ok: false, reason: `解析失败：${error instanceof Error ? error.message : String(error)}` };
      }
      if (parsed === null || parsed === undefined || parsed.body === null || parsed.body === undefined) {
        return { ok: false, reason: '新 HTML 没有 body' };
      }
      const fragment = doc.createDocumentFragment();
      for (const child of Array.from(parsed.body.childNodes)) {
        fragment.appendChild(doc.importNode(child, true));
      }
      doc.body.replaceChildren(fragment);
      return { ok: true, reason: '' };
    }

    /**
     * 跑一轮 20 秒刷新：先取摘要，再就地换内容；失败只写一句可见提示，不换地址。
     * `patching` 一定在 finally 里复位——超时、抛错、提前 return 都不会把它留在 true。
     * @returns {Promise<boolean>} true = 就地刷新成功
     */
    async function refreshOnce(io) {
      if (io.patching.current === true) return false;
      io.patching.current = true;
      const stale = () => io.cancelled() || io.alive.current !== true;
      try {
        const next = await io.readMeta();
        if (stale()) return false;
        io.setMeta(next);
        if (next.phase === 'error') io.setNotice(`取数失败：${next.message}；20 秒后再试`);
        else io.setNotice('');
        const done = await io.patchBoard();
        if (stale()) return false;
        if (done === true) return true;
        // 退路：文档不可写 / 取数失败时，换地址重载，load 之后按新内容高度钳制写回。
        io.captureScroll();
        io.setNonce(Date.now());
        return false;
      } catch (error) {
        if (!stale()) {
          io.setNotice(`刷新没成功：${error instanceof Error ? error.message : String(error)}；20 秒后再试`);
        }
        return false;
      } finally {
        io.patching.current = false;
      }
    }

    /**
     * P142 总览样式：转圈只在在跑行出现；`prefers-reduced-motion: reduce` 下停转（不转但仍在）。
     */
    const OVERVIEW_CSS = `@keyframes dsh-board-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
[data-dsh-board-spin]{display:inline-block;width:11px;height:11px;margin-right:6px;vertical-align:middle;border:2px solid #2563eb;border-right-color:transparent;border-radius:50%;animation:dsh-board-spin .9s linear infinite}
@media (prefers-reduced-motion: reduce){[data-dsh-board-spin]{animation:none}}`;

    /** 状态徽标配色（与看板同一套口径）。 */
    const STATE_TINT = { 已发: '#0891b2', 进行中: '#2563eb', 待验收: '#7c3aed', reject: '#dc2626', pass: '#1f9d55' };

    /** 总览里那块小标题。 */
    function overviewTitle(text) {
      return h('div', {
        style: { fontSize: '12px', color: '#6b7280', margin: '0 0 4px' },
      }, text);
    }

    /** 一个小徽标（状态）。 */
    function stateBadge(state) {
      const tint = Object.prototype.hasOwnProperty.call(STATE_TINT, state) ? STATE_TINT[state] : '#6b7280';
      return h('span', {
        'data-dsh-board-state': state,
        style: {
          display: 'inline-block',
          marginLeft: '6px',
          padding: '0 6px',
          borderRadius: '8px',
          background: `${tint}1a`,
          color: tint,
          fontSize: '11px',
          lineHeight: '17px',
          whiteSpace: 'nowrap',
        },
      }, state === '' ? '未发' : state);
    }

    /** 一格计数：「在跑 3」。 */
    function countCell(label, value) {
      return h('div', {
        'data-dsh-board-count': label,
        style: { minWidth: '86px', marginRight: '22px' },
      },
      h('div', { style: { fontSize: '12px', color: '#6b7280' } }, label),
      h('b', { style: { fontSize: '17px' } }, value === null || value === undefined ? '—' : String(value)));
    }

    /**
     * 总览卡片（打开面板默认看到这一页，不渲染 iframe）：
     * 顶部「项目名 · 第 N 批 · 更新时间 + 展开完整看板」→ 当前目标 → 主控 → 计数 → 正在运行的员工。
     * 旧宿主回包缺 `controller` / `running` 时 `overview.degraded` 为真：只画计数 + 一句说明。
     */
    function BoardOverview({ overview, onExpand }) {
      const o = overview === null || typeof overview !== 'object' ? overviewOf(null) : overview;
      const top = h('div', {
        'data-dsh-board-overview-top': '',
        style: {
          display: 'flex',
          alignItems: 'baseline',
          gap: '8px',
          padding: '2px 0 12px',
          borderBottom: '1px solid #eef0f3',
        },
      },
      h('b', { style: { fontSize: '15px' } }, o.project === '' ? '（没有项目名）' : o.project),
      h('span', { style: { fontSize: '12px', color: '#6b7280' } }, `· ${o.batch} · 更新 ${o.updated}`),
      h('span', { style: { flex: '1 1 auto' } }, ''),
      h('button', {
        type: 'button',
        'data-dsh-board-expand': '',
        title: '展开现有的详细看板（明细、筛选、流水、变更记录）',
        onClick: onExpand,
        style: {
          flex: '0 0 auto',
          height: '26px',
          padding: '0 12px',
          border: '1px solid #2563eb',
          borderRadius: '6px',
          background: 'rgba(37, 99, 235, 0.10)',
          color: '#1d4ed8',
          fontSize: '12px',
          lineHeight: '24px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        },
      }, '展开完整看板'));

      const blocks = [top];
      if (o.degraded) {
        blocks.push(h('div', {
          'data-dsh-board-overview-note': '',
          style: { margin: '10px 0 0', fontSize: '12px', color: '#9a3412' },
        }, '宿主回包没有总览字段（旧版本），先只显示计数。'));
      }

      // 当前目标：在跑环节最多 3 个。
      if (!o.degraded) {
        const goalRows = o.emptyGoal
          ? [h('div', {
            'data-dsh-board-goal-empty': '',
            style: { fontSize: '13px', color: '#6b7280' },
          }, '当前没有在跑的环节')]
          : o.goals.map(goal => h('div', {
            'data-dsh-board-goal': goal.id,
            key: `goal-${goal.id}`,
            style: { fontSize: '13px', lineHeight: '22px' },
          },
          h('b', null, goal.id),
          h('span', { style: { marginLeft: '6px' } }, goal.name),
          stateBadge(goal.state)));
        blocks.push(h('div', {
          'data-dsh-board-goals': '',
          style: { margin: '12px 0 0' },
        }, overviewTitle('当前目标'), ...goalRows));

        // 主控：第 N 任 · 短会话号 · 最近动作相对时间。
        blocks.push(h('div', {
          'data-dsh-board-controller': '',
          style: { margin: '12px 0 0' },
        },
        overviewTitle('主控'),
        h('div', { style: { fontSize: '13px', lineHeight: '22px' } },
          `第 ${o.controller.round} 任`,
          h('span', { style: { color: '#9ca3af' } }, ' · '),
          h('span', { 'data-dsh-board-controller-id': '', style: { fontFamily: 'Consolas,monospace' } }, o.controller.short),
          h('span', { style: { color: '#9ca3af' } }, ' · '),
          h('span', { 'data-dsh-board-controller-last': '' }, o.controller.lastText))));
      }

      // 计数：在跑 / 待验收 / 待处理 / 已通过率。
      blocks.push(h('div', {
        'data-dsh-board-counts': '',
        style: { display: 'flex', flexWrap: 'wrap', margin: '12px 0 0' },
      },
      countCell('在跑', o.counts.running),
      countCell('待验收', o.counts.awaiting),
      countCell('待处理', o.counts.pending),
      countCell('已通过率', o.counts.passRate)));

      // 正在运行的员工：转圈 + 环节号与名称 + 短窗口号 + 状态 + 已跑时长。
      if (!o.degraded) {
        const staffRows = o.emptyStaff
          ? [h('div', {
            'data-dsh-board-staff-empty': '',
            style: { fontSize: '13px', color: '#6b7280' },
          }, '当前没有正在运行的员工')]
          : o.staff.map(row => h('div', {
            'data-dsh-board-staff-row': row.id,
            key: `staff-${row.id}`,
            style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', lineHeight: '22px' },
          },
          // P153：已收工的环节不画转圈——它不在跑，只等验收。
          row.pending === true
            ? null
            : RUNNING_STATES.includes(row.state)
            ? h('span', { 'data-dsh-board-spin': '', 'aria-hidden': 'true', title: '正在运行' }, '')
            : null,
          h('b', null, row.id),
          h('span', null, row.name),
          h('span', { style: { fontFamily: 'Consolas,monospace', color: '#6b7280' } }, row.windowShort),
          stateBadge(row.state),
          row.pending === true
            ? h('span', { 'data-dsh-board-idle': '', style: { color: '#b45309' } }, row.idle)
            : h('span', { 'data-dsh-board-elapsed': '', style: { color: '#6b7280' } }, `已跑 ${row.elapsed}`)));
        blocks.push(h('div', {
          'data-dsh-board-staff': '',
          style: { margin: '14px 0 0' },
        }, overviewTitle('正在运行的员工'), ...staffRows));
      }

      return h('div', {
        'data-dsh-board-overview': '',
        style: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '14px 18px', background: '#ffffff' },
      },
      h('style', { 'data-dsh-board-style': '' }, OVERVIEW_CSS),
      ...blocks);
    }

    /**
     * 覆盖层面板：固定定位，正文就是详细页（iframe 承载宿主返回的看板页面）。
     * P143：总览卡片撤出面板——简略信息在常驻信息板上，面板一打开就是详细页。
     */
    function BoardOverlay({ src, subtitle, title, onClose, scope, onScope, frameRef, onFrameLoad, notice }) {
      return h('div', {
        'data-dsh-board-overlay': '',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '3vh 2vw',
          background: 'rgba(17,24,39,0.42)',
          // 遮罩不吃鼠标：下面的「看板」按钮仍可点（再点一下收起）。
          pointerEvents: 'none',
        },
      },
      h('div', {
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '看板',
        'data-dsh-board-panel': '',
        'data-dsh-board-pane': 'detail',
        style: {
          width: 'min(1180px, 96vw)',
          height: 'min(820px, 92vh)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          background: '#ffffff',
          borderRadius: '12px',
          boxShadow: '0 24px 70px rgba(0,0,0,0.38)',
          pointerEvents: 'auto',
        },
      },
      h('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          padding: '9px 14px',
          borderBottom: '1px solid #e5e7eb',
          background: '#fafafa',
        },
      },
      h('b', { style: { fontSize: '14px', whiteSpace: 'nowrap' } }, title),
      h('span', {
        'data-dsh-board-subtitle': '',
        style: {
          flex: '1 1 auto',
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          fontSize: '12px',
          color: '#6b7280',
        },
      }, subtitle),
      h('button', {
        type: 'button',
        'data-dsh-board-all': '',
        'data-view': scope,
        title: scope === 'all' ? '收起总览，只看当前项目的看板' : '总览：按登记表顺序列出全部项目（默认折叠）',
        onClick: () => onScope(scope === 'all' ? 'current' : 'all'),
        style: {
          flex: '0 0 auto',
          height: '24px',
          padding: '0 8px',
          border: '1px solid rgba(128,128,128,0.35)',
          borderRadius: '6px',
          background: scope === 'all' ? 'rgba(37, 99, 235, 0.10)' : '#ffffff',
          color: '#374151',
          fontSize: '12px',
          lineHeight: '20px',
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        },
      }, scope === 'all' ? '只看当前项目' : '全部项目'),
      h('button', {
        type: 'button',
        'data-dsh-board-close': '',
        title: '关闭（Esc）',
        'aria-label': '关闭看板',
        onClick: onClose,
        style: {
          flex: '0 0 auto',
          width: '28px',
          height: '24px',
          padding: 0,
          border: '1px solid rgba(128,128,128,0.35)',
          borderRadius: '6px',
          background: '#ffffff',
          color: '#374151',
          fontSize: '16px',
          lineHeight: '20px',
          cursor: 'pointer',
        },
      }, '×')),
      notice === null || notice === undefined || notice === ''
        ? null
        : h('div', {
          'data-dsh-board-notice': '',
          style: {
            flex: '0 0 auto',
            padding: '6px 14px',
            background: '#fff7ed',
            borderBottom: '1px solid #fdba74',
            color: '#9a3412',
            fontSize: '12px',
            lineHeight: '18px',
          },
        }, notice),
      h('iframe', {
        'data-dsh-board-frame': '',
        ref: frameRef,
        onLoad: onFrameLoad,
        src,
        title: '看板',
        style: {
          flex: '1 1 auto',
          minHeight: '0',
          width: '100%',
          border: '0',
          background: '#f6f7f9',
        },
      })));
    }

    /** 会话标题行的「看板」按钮（右邻「费用明细」）：只管简略版的开合（P189 起 HUD 无「展开详细」）。 */
    function BoardEntry({ sessionId }) {
      // 槽位 props → 地址栏 / href 的兜底链；拿不到就是空串，服务端会给「未绑定会话」空页面。
      const sid = resolveSessionId(sessionId);
      // P227：详细面板开合来自全局持久偏好；默认收起，重挂载/切会话仍沿用已存选择。
      const [open, setOpenState] = React.useState(() => panelOpenOf(sid));
      const setOpen = next => {
        const value = typeof next === 'function' ? next(panelOpenOf(sid)) : next;
        setPanelOpen(sid, value === true);
      };
      /** P145/P227：简略版开着没有——与 `BoardHud` 共用全局持久偏好，两边订阅同步。 */
      const [hudOpen, setHudOpenState] = React.useState(() => hudOpenOf(sid));
      /** 详细页的显示范围：`current`＝当前项目，`all`＝全部项目（原来的「全部项目」开关）。 */
      const [scope, setScope] = React.useState('current');
      const [nonce, setNonce] = React.useState(0);
      /** P175：摘要按 sid 分键存，只认当前会话那一份；旧项目的点色/项目名不会画到新会话下。 */
      const [metaBox, setMetaBox] = React.useState({ sid: '', meta: null });
      /** 取数失败 / 超时的一句话提示：显示在面板正文上方，不换地址。 */
      const [notice, setNotice] = React.useState('');
      const alive = React.useRef(true);
      /** iframe 引用：就地换内容 / 换地址取数 / 读滚动位置都用它。 */
      const frameRef = React.useRef(null);
      /** 这一次刷新要写回的位置；null = 这次不恢复（手动开面板、或已经被取走过）。 */
      const pendingScroll = React.useRef(null);
      /** 正在进行的那一轮「按高度稳定钳制」：拿它作废旧轮、以及判断用户有没有自己滚过。 */
      const restoreRun = React.useRef(null);
      /** 折叠监听（toggle）的撤销函数：文档换了要重挂。 */
      const foldWatch = React.useRef(null);
      /** 一次刷新只跑一份取数；上一份没回来就不叠第二份。 */
      const patching = React.useRef(false);
      /** P141：上一份内容的指纹与各区块长相（剔掉生成时间）。内容没变时靠它判定「不碰 DOM」。 */
      const contentMemory = React.useRef({ last: '', blocks: new Map() });

      /** 换 src 之前记下当前位置（读不到记 null，load 后什么都不写）。 */
      const captureScroll = () => {
        const frame = frameRef.current;
        pendingScroll.current = frame === null || frame === undefined ? null : readScroll(frame.contentWindow);
      };

      /** 收掉一轮钳制：撤掉滚动监听、停掉按帧推进的循环。 */
      const endRestore = run => {
        if (run === null || run === undefined) return;
        run.cancelled = true;
        if (typeof run.stop === 'function') {
          try {
            run.stop();
          } catch {
            // 循环已经自己收尾
          }
          run.stop = null;
        }
        if (typeof run.detach === 'function') {
          try {
            run.detach();
          } catch {
            // 文档已经换了，移除监听失败也无所谓
          }
          run.detach = null;
        }
        if (restoreRun.current === run) restoreRun.current = null;
      };

      /**
       * 盯住「用户自己滚」：我们写过第一次之后，只要当前位置跟写进去的不一样，就算他接手了，
       * 这一轮立刻撒手，不再往回拽。
       */
      const watchUserScroll = (run, win) => {
        const onScroll = () => {
          if (run.cancelled || run.wrote !== true) return;
          const current = readScroll(win);
          if (current === null) return;
          if (Math.abs(current.top - run.lastTop) > 1 || Math.abs(current.left - run.lastLeft) > 1) {
            run.userScrolled = true;
            endRestore(run);
          }
        };
        const targets = [];
        try {
          if (win !== null && win !== undefined && typeof win.addEventListener === 'function') targets.push(win);
          const doc = win === null || win === undefined ? null : win.document;
          if (doc !== null && doc !== undefined && typeof doc.addEventListener === 'function') targets.push(doc);
        } catch {
          // 跨域：读不到就只挂在能挂的那几个上
        }
        for (const target of targets) {
          try {
            target.addEventListener('scroll', onScroll, { passive: true });
          } catch {
            // 老实现不认 options：不加也不报错，只是少了「用户滚过就撒手」这一层
          }
        }
        return () => {
          for (const target of targets) {
            try {
              target.removeEventListener('scroll', onScroll, { passive: true });
            } catch {
              // 文档已经换了
            }
          }
        };
      };

      /** 开一轮「按高度稳定钳制」；同一时刻只留一轮，旧轮先撤。 */
      const startSettle = (win, want) => {
        endRestore(restoreRun.current);
        const position = want === null || want === undefined ? { top: 0, left: 0 } : want;
        const run = {
          position,
          cancelled: false,
          wrote: false,
          userScrolled: false,
          lastTop: position.top,
          lastLeft: position.left,
          detach: null,
          stop: null,
        };
        restoreRun.current = run;
        run.detach = watchUserScroll(run, win);
        run.stop = settleScroll(win, position, run);
        return run;
      };

      /**
       * 折叠/展开会改内容高度：任何一次 `toggle` 之后都重新钳制，免得视口落在内容外。
       * 文档换了（首帧 / 换地址的退路）要重挂；就地换内容不换文档，钩子一直有效。
       */
      const watchFolds = win => {
        if (typeof foldWatch.current === 'function') {
          try {
            foldWatch.current();
          } catch {
            // 旧文档已经销毁
          }
          foldWatch.current = null;
        }
        const doc = win === null || win === undefined ? null : win.document;
        if (doc === null || doc === undefined || typeof doc.addEventListener !== 'function') return;
        const onToggle = () => {
          afterFrames(win, 1, () => {
            if (!alive.current) return;
            const running = restoreRun.current;
            if (running !== null && running.cancelled !== true) return;  // 正有一轮在按高度稳定写回，交给它
            healScroll(win);
          });
        };
        try {
          doc.addEventListener('toggle', onToggle, true);
        } catch {
          return;
        }
        foldWatch.current = () => {
          try {
            doc.removeEventListener('toggle', onToggle, true);
          } catch {
            // 文档已经换了
          }
        };
      };

      /**
       * iframe 每次 load（首次打开、换地址的退路）都走这里：
       * 1. 重挂折叠监听；
       * 2. 有待写回的位置就按「高度稳定」钳制写回；没有（首次打开 / 手动重开）就只自愈一次。
       */
      const handleFrameLoad = () => {
        const frame = frameRef.current;
        const win = frame === null || frame === undefined ? undefined : frame.contentWindow;
        watchFolds(win);
        const restored = restoreScrollOnce();
        if (restored !== true) healScroll(win);
      };

      /**
       * load 之后恢复一次滚动位置（只给「换地址」那条退路用；就地换内容不走这里）：
       * 1. 先取走 `pendingScroll` 并立刻清空——一次刷新只恢复一次；
       * 2. 交给 `settleScroll`：按高度稳定写回，不是等固定毫秒；
       * 3. 收尾再自愈一次（`scrollTop` 超界就纠回）。
       */
      const restoreScrollOnce = () => {
        const position = pendingScroll.current;
        pendingScroll.current = null;
        endRestore(restoreRun.current);
        if (position === null || position === undefined) return false;
        const frame = frameRef.current;
        const win = frame === null || frame === undefined ? undefined : frame.contentWindow;
        if (win === null || win === undefined) return false;
        startSettle(win, position);
        return true;
      };

      /**
       * 取一份新页面就地换进现文档；返回 false 表示要走「换地址」的退路。
       * 取数地址就是 iframe 自己当前的地址（sessionId / view / ledger 都在里面），只换缓存戳，
       * 所以「全部项目」看到的还是「全部项目」。
       * P141：`contentMemory` 记住上一份内容的指纹，内容没变时 `swapBoardContent` 一个节点都不碰，
       * 连滚动钳制都不用跑——没有 DOM 变化，位置本来就在那儿。
       */
      const patchBoard = async () => {
        const frame = frameRef.current;
        const win = frame === null || frame === undefined ? undefined : frame.contentWindow;
        if (win === null || win === undefined) return false;
        const hook = win.__dshBoard;
        if (hook === null || hook === undefined || typeof hook.applyFold !== 'function') return false;
        let url = '';
        try {
          const current = new URL(win.location.href);
          current.searchParams.set('_', String(Date.now()));
          url = `${current.pathname}?${current.searchParams.toString()}`;
        } catch {
          return false;
        }
        // 超时会抛错，交给 refreshOnce：写一句可见提示，finally 里复位 patching。
        const html = await fetchTextWithTimeout(url, BOARD_TIMEOUT_MS);
        if (!alive.current) return false;
        const before = readScroll(win);
        const result = swapBoardContent(win, html, undefined, contentMemory.current);
        if (result.ok !== true) {
          // 旧页面没有折叠钩子：只换正文体，不换地址。
          const plain = swapBoardBody(win, html);
          if (plain.ok !== true) return false;
          startSettle(win, before ?? readScroll(win) ?? { top: 0, left: 0 });
          return true;
        }
        if (result.unchanged === true) return true;
        // 换完立刻按新高度钳一遍，再按「高度稳定」确认（下一帧高度一致就收尾）。
        startSettle(win, before ?? readScroll(win) ?? { top: 0, left: 0 });
        return true;
      };

      React.useEffect(() => {
        alive.current = true;
        return () => {
          alive.current = false;
          endRestore(restoreRun.current);
          if (typeof foldWatch.current === 'function') {
            try {
              foldWatch.current();
            } catch {
              // 文档已经销毁
            }
            foldWatch.current = null;
          }
        };
      }, []);

      // P145：跟着简略版的开合走（模块级状态，点击「看板」或条上「收起」两边一起变）。
      React.useEffect(() => {
        setHudOpenState(hudOpenOf(sid));
        return subscribeHudOpen(() => setHudOpenState(hudOpenOf(sid)));
      }, [sid]);

      // P227：详细面板也跟同一份全局偏好走；订阅由 setPanelOpen 通知，关闭/重挂载不写回默认值。
      React.useEffect(() => {
        setOpenState(panelOpenOf(sid));
        return subscribePanelOpen(() => setOpenState(panelOpenOf(sid)));
      }, [sid]);

      // P142/P175：摘要常驻轮询——跟面板开关无关。订阅当前 sid 的共享摘要通道（与简略版同一份）：
      // 挂载就取一次，之后每 `META_POLL_MS`（2.5 秒）一次，窗口 focus / 页面回前台立刻补一次；
      // 切 sid / 卸载即退订并取消在途请求。按钮点色、dotText、悬停提示都跟这份按 sid 分键的 meta 走。
      React.useEffect(() => {
        setNotice('');
        return startMetaPolling({
          sid,
          readMeta: signal => readMeta(sid, { signal }),
          apply: next => {
            if (!alive.current) return;
            if (next.phase === 'error') {
              // 取消 / 超时是心跳自己的事：不弹「取数失败」，等短退避或下一轮自己恢复。
              if (next.aborted === true || next.timeout === true) return;
              setNotice(`取数失败：${next.message}；稍后自动重试`);
              setMetaBox(prev => {
                const current = prev.sid === sid ? prev.meta : null;
                // 这个会话已经拿到过正常摘要：失败只留提示，点色与提示文字保持上一份，不清空。
                if (current !== null && current.phase === 'ready') return prev;
                return { sid, meta: next };
              });
              return;
            }
            setMetaBox({ sid, meta: next });
            setNotice('');
          },
          intervalMs: META_POLL_MS,
        });
      }, [sid]);

      // 展开后每 20 秒刷新一次详细页（就地换内容，不换文档），并把 ESC 挂到 document。
      // 与上面那一轮常驻取数各管各：这一轮只负责详细页正文，不影响按钮点色。
      React.useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        const tick = () => {
          refreshOnce({
            patching,
            alive,
            cancelled: () => cancelled,
            readMeta: () => readMeta(sid),
            patchBoard,
            captureScroll,
            setNonce,
            setMeta: next => setMetaBox({ sid, meta: next }),
            setNotice,
          }).catch(error => {
            // refreshOnce 自己兜错；这里只防它之外的异常，绝不让 20 秒定时器停掉。
            if (!cancelled && alive.current) {
              setNotice(`刷新没成功：${error instanceof Error ? error.message : String(error)}；20 秒后再试`);
            }
          });
        };
        const timer = window.setInterval(tick, 20000);
        const onKey = event => {
          if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('keydown', onKey);
        return () => {
          cancelled = true;
          window.clearInterval(timer);
          document.removeEventListener('keydown', onKey);
        };
      }, [open, sid]);

      // P143：信息板点「展开详细」时把本会话的面板叫出来——面板挂载时登记打开器，卸载时撤掉。
      // 面板已经开着就只再写一次「打开」：不换地址、不重载文档，等于把它带到前面。
      React.useEffect(() => {
        const opener = { sessionId: sid, open: () => setOpen(true) };
        panelOpeners.add(opener);
        return () => { panelOpeners.delete(opener); };
      }, [sid]);

      // 点环节框跳会话成功后要把面板收起来：面板开着时登记关闭器，收起/卸载时撤掉。
      React.useEffect(() => {
        if (!open) return undefined;
        closePanel = () => setOpen(false);
        return () => { closePanel = null; };
      }, [open]);

      // 只认当前 sid 的那一份摘要；刚切到新会话时是 loading，不拿旧项目的点色/项目名顶替。
      const meta = metaBox.sid === sid && metaBox.meta !== null ? metaBox.meta : META_LOADING;
      let tooltip = '看板';
      if (meta.phase === 'ready' && meta.current !== null) {
        const id = String(meta.current.id ?? '');
        const name = String(meta.current.name ?? '');
        tooltip = `看板 · ${id}${name === '' ? '' : ` ${name}`}`;
      } else if (meta.phase === 'ready') {
        tooltip = meta.total === 0 ? '看板 · 账本里没有环节' : '看板 · 全部环节已通过';
      } else if (meta.phase === 'error') {
        tooltip = `看板 · ${meta.message}`;
      }
      if (meta.project !== '') tooltip = `${tooltip}｜当前项目 ${meta.project}`;
      // P135：状态点的人话也进悬停提示（有打回 / 有环节在跑 / 全部通过）。
      if (meta.dotText !== '') tooltip = `${tooltip}｜${meta.dotText}`;
      // P145：按钮管的是简略版的开合；P189 起提示只说简略版，不再提已删除的「展开详细」。
      const hudTooltip = `${tooltip}｜${hudOpen ? '再点一下收起简略版' : '点一下展开简略版'}`;

      const src = (() => {
        const params = new URLSearchParams();
        if (sid !== '') params.set('sessionId', sid);
        if (LEDGER_OVERRIDE !== '') params.set('ledger', LEDGER_OVERRIDE);
        if (scope === 'all') params.set('view', 'all');
        params.set('_', String(nonce));
        return `${BOARD_PATH}?${params.toString()}`;
      })();

      const toggle = () => {
        // P145：「看板」只开合简略版；P189 起 HUD 尾部没有「展开详细」入口。
        toggleHudOpen(sid);
      };

      // P135：「看板」两个字前面加一个状态点（蓝=有环节在跑 / 红=有打回 / 绿=全部通过；认不出来就不画）。
      const dotColor = meta.phase === 'ready' ? dotColorOf(meta.dot) : '';
      const dotNode = dotColor === '' ? null : h('span', {
        'data-dsh-board-dot': meta.dot,
        'aria-hidden': 'true',
        title: meta.dotText,
        style: {
          display: 'inline-block',
          width: '7px',
          height: '7px',
          borderRadius: '50%',
          marginRight: '5px',
          verticalAlign: 'middle',
          background: dotColor,
        },
      }, '');

      const button = h('button', {
        type: 'button',
        'data-dsh-board': '',
        'data-dsh-board-button': '',
        'data-open': hudOpen ? 'true' : 'false',
        'aria-expanded': hudOpen ? 'true' : 'false',
        'aria-label': hudTooltip,
        title: hudTooltip,
        onClick: toggle,
        style: {
          flex: '0 0 auto',
          height: '22px',
          padding: '0 6px',
          border: '1px solid rgba(0, 0, 0, 0.04)',
          borderRadius: '8px',
          background: hudOpen ? 'rgba(37, 99, 235, 0.10)' : '#ffffff',
          color: '#0f1115',
          fontSize: '12px',
          lineHeight: '20px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        },
      }, dotNode, TEXT.zh.label);

      if (!open) return button;

      const owner = meta.project === '' ? '' : `当前项目：${meta.project} · `;
      // P143：面板只有详细页，工具条写「项目名 · 当前环节 / 全部项目」。
      const subtitle = scope === 'all'
        ? `${owner}全部项目（按登记表顺序，默认折叠）`
        : meta.phase === 'ready' && meta.current !== null
          ? `${owner}${meta.current.id} ${meta.current.name ?? ''} · ${meta.current.state ?? ''}`
          : meta.phase === 'error' ? `${owner}${meta.message}` : `${owner}${TEXT.zh.loading}`;

      const panel = h(BoardOverlay, {
        src,
        subtitle,
        notice,
        title: '看板',
        scope,
        onScope: setScope,
        onClose: () => setOpen(false),
        frameRef,
        onFrameLoad: handleFrameLoad,
      });

      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') {
        return h(React.Fragment, null, button, ReactDOM.createPortal(panel, document.body));
      }
      return h(React.Fragment, null, button, panel);
    }

    /* ───────────── P187 指挥全景：会话标题行整页入口 + 全视口承载面 ───────────── */

    /**
     * P187：整页承载面用既有 portal 方式挂到 document.body，而不是注册宿主 `shell.overlay`。
     * 理由：`shell.overlay` 是 root 作用域槽位，条目本身拿不到会话级 `sessionId`；本入口注册在
     * session 作用域的 `conversation.session.header.actions`，身份只来自槽位 props，打开后把
     * 全视口承载面 portal 出去，关闭/切会话/卸载即卸载，不新增第二套身份，也不改宿主安装目录。
     */
    const PANORAMA_ENTRY_ID = 'dsh-board-panorama';
    const PANORAMA_ENTRY_LABEL = '指挥全景';
    const PANORAMA_ENTRY_TITLE = '在本会话打开指挥全景（整页，不跳新窗）';
    /** 当前已打开的整页承载面关闭器：一次只留一个，全部卸载时撤掉引用。 */
    const panoramaControllers = new Set();

    /**
     * 整页 iframe 的同源地址：只认槽位 props 给的真实 sessionId（trim 后原样 encode），
     * 不回退地址栏 / 账本 / 本地存储 / 演示快照；没有会话时只给只读入口。
     */
    function panoramaSrcOf(sessionId) {
      const params = new URLSearchParams();
      params.set('view', 'panorama');
      const id = typeof sessionId === 'string' ? sessionId.trim() : '';
      if (id !== '') params.set('sessionId', id);
      if (LEDGER_OVERRIDE !== '') params.set('ledger', LEDGER_OVERRIDE);
      return `${BOARD_PATH}?${params.toString()}`;
    }

    /** 收起所有指挥全景整页承载面（点环节框跳会话成功时用）；出错不影响别的关闭器。 */
    function closePanoramaOverlays() {
      for (const controller of [...panoramaControllers]) {
        try {
          controller.close();
        } catch (error) {
          console.warn('[dsh-board] 关闭指挥全景承载面失败:', error);
        }
      }
    }

    /**
     * 全视口承载面：iframe 宽高 100% 填满整页（固定定位、盖住宿主侧栏与顶栏），
     * 只叠一个宿主提供的「返回 DSH」按钮（可聚焦、可 Enter/空格触发，Esc 也关闭）。
     * P189：按钮从右上角挪到顶部居中——右上角是宿主桌面窗口最小化/最大化/关闭按钮区，
     * 原落点被压住点不到。顶部居中让出整条右侧窗口按钮安全区，同时不挡全景左侧项目切换。
     * P196：DSH Windows 桌面窗口顶部有宿主的 -webkit-app-region: drag 标题栏带（原生几何命中，
     * 不受 z-index 影响）。整屏根显式 no-drag，让固定承载面（含 iframe 顶栏的项目切换与父层返回按钮）
     * 整体从拖拽带中减除；关闭时随承载面一起卸载，不改宿主窗口行为。
     */
    function PanoramaOverlay({ src, onClose, frameRef, closeRef, onFrameLoad }) {
      return h('div', {
        'data-dsh-board-panorama': '',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '指挥全景整页',
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: 2147483500,
          width: '100vw',
          height: '100vh',
          margin: 0,
          padding: 0,
          background: '#f6f7f9',
          overflow: 'hidden',
          WebkitAppRegion: 'no-drag',
        },
      },
      h('iframe', {
        'data-dsh-board-panorama-frame': '',
        ref: frameRef,
        src,
        title: '指挥全景',
        onLoad: onFrameLoad,
        style: {
          position: 'absolute',
          inset: 0,
          display: 'block',
          width: '100%',
          height: '100%',
          border: '0',
          background: '#f6f7f9',
        },
      }),
      h('button', {
        type: 'button',
        'data-dsh-board-panorama-close': '',
        'data-dsh-board-panorama-back': '',
        ref: closeRef,
        'aria-label': '返回 DSH',
        title: '返回 DSH（Esc）',
        onClick: onClose,
        style: {
          position: 'absolute',
          top: '10px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 2,
          height: '30px',
          padding: '0 12px',
          border: '1px solid rgba(15, 23, 42, 0.25)',
          borderRadius: '999px',
          background: 'rgba(15, 23, 42, 0.86)',
          color: '#ffffff',
          font: '12px/28px "Microsoft YaHei", system-ui, sans-serif',
          cursor: 'pointer',
          boxShadow: '0 2px 8px rgba(0, 0, 0, 0.25)',
          whiteSpace: 'nowrap',
        },
      }, '← 返回 DSH'));
    }

    /**
     * 「指挥全景」入口（P187；P317 起渲染在 BoardHud 简略条尾部「收起」左侧，不再单独注册标题行 order 4）。
     * 只认槽位 props.sessionId；打开的全视口承载面绑定触发它的那个会话号，
     * 切会话（props 变）立即销毁旧承载面并在下一次点击时用新会话号；
     * 关闭/卸载时移除承载面、Esc 监听与 iframe 内监听，焦点回到入口按钮。
     */
    function BoardPanoramaEntry({ ctx, sessionId }) {
      const slotSid = typeof sessionId === 'string' ? sessionId.trim() : '';
      const [panorama, setPanorama] = React.useState(null);
      const entryRef = React.useRef(null);
      const closeRef = React.useRef(null);
      const frameRef = React.useRef(null);
      const controllerRef = React.useRef(null);
      const wasOpen = React.useRef(false);
      const prevSidRef = React.useRef(slotSid);
      const frameKeyCleanup = React.useRef(null);

      const active = panorama !== null && panorama.sid === slotSid ? panorama : null;
      const open = active !== null;
      const activeSid = active === null ? '' : active.sid;

      const close = () => setPanorama(null);

      const detachFrameKey = () => {
        if (typeof frameKeyCleanup.current === 'function') {
          try {
            frameKeyCleanup.current();
          } catch {
            // iframe 文档已经销毁：监听随之消失
          }
          frameKeyCleanup.current = null;
        }
      };

      /** Esc 在 iframe 里按下时也要收起整页：同源文档的捕获监听随 load 重挂。 */
      const attachFrameKey = () => {
        detachFrameKey();
        const frame = frameRef.current;
        if (frame === null || frame === undefined) return;
        let doc = null;
        try {
          doc = frame.contentWindow?.document ?? null;
        } catch {
          doc = null;
        }
        if (doc === null || doc === undefined || typeof doc.addEventListener !== 'function') return;
        const onKey = event => {
          if (event.key !== 'Escape') return;
          // 页内已有弹窗/项目菜单打开时，Esc 先交给页面自己关它，不把整个承载面一起收掉。
          try {
            if (typeof doc.querySelector === 'function' && doc.querySelector('dialog[open]') !== null) return;
            const menu = typeof doc.getElementById === 'function' ? doc.getElementById('projectMenu') : null;
            if (menu !== null && menu !== undefined && menu.hidden === false) return;
          } catch {
            // 读不到页内状态就按无弹窗处理
          }
          try {
            event.preventDefault();
          } catch {
            // 阻止默认关闭行为失败不影响收起承载面
          }
          setPanorama(null);
        };
        try {
          doc.addEventListener('keydown', onKey, true);
        } catch {
          return;
        }
        frameKeyCleanup.current = () => {
          try {
            doc.removeEventListener('keydown', onKey, true);
          } catch {
            // 文档已经换了
          }
        };
      };

      const handleFrameLoad = () => {
        attachFrameKey();
      };

      const openPanorama = () => {
        // 同一个会话重复点只保留一个承载面；不重载已在的 iframe。
        if (panorama !== null && panorama.sid === slotSid) return;
        for (const other of [...panoramaControllers]) {
          if (other !== controllerRef.current) {
            try {
              other.close();
            } catch (error) {
              console.warn('[dsh-board] 关闭另一指挥全景承载面失败:', error);
            }
          }
        }
        // 只取槽位 props 此刻给的真实会话号，不缓存到全局、不向别的会话借用。
        setPanorama({ sid: slotSid, openedAt: Date.now() });
      };

      // 槽位会话变了：旧承载面对应的状态清掉，下一次打开一定用新会话号新开 iframe。
      React.useEffect(() => {
        if (prevSidRef.current !== slotSid) {
          prevSidRef.current = slotSid;
          setPanorama(prev => (prev === null ? prev : null));
        }
      }, [slotSid]);

      // 打开时登记关闭器，关闭/切会话/卸载时撤掉；同一时刻只保留一个满载面。
      React.useEffect(() => {
        if (!open) return undefined;
        const controller = { sid: activeSid, close: () => setPanorama(null) };
        controllerRef.current = controller;
        panoramaControllers.add(controller);
        return () => {
          panoramaControllers.delete(controller);
          if (controllerRef.current === controller) controllerRef.current = null;
        };
      }, [open, activeSid]);

      // Esc + iframe 文档内 Esc；关闭/卸载时撤掉全部监听，不留定时器。
      React.useEffect(() => {
        if (!open) return undefined;
        const doc = typeof document === 'undefined' ? null : document;
        const onKey = event => {
          if (event.key !== 'Escape') return;
          try {
            event.preventDefault();
          } catch {
            // 阻止默认行为失败不影响收起承载面
          }
          setPanorama(null);
        };
        if (doc !== null && typeof doc.addEventListener === 'function') {
          doc.addEventListener('keydown', onKey, true);
        }
        attachFrameKey();
        return () => {
          if (doc !== null && typeof doc.removeEventListener === 'function') {
            try {
              doc.removeEventListener('keydown', onKey, true);
            } catch {
              // 文档已经销毁
            }
          }
          detachFrameKey();
        };
      }, [open, activeSid]);

      // 焦点：打开后进入承载面的返回控件；关闭后回到入口按钮。
      React.useEffect(() => {
        if (open) {
          wasOpen.current = true;
          const button = closeRef.current;
          if (button !== null && button !== undefined && typeof button.focus === 'function') {
            try {
              button.focus();
            } catch {
              // 宿主不认焦点就保持现状
            }
          }
          return;
        }
        if (wasOpen.current) {
          wasOpen.current = false;
          const entry = entryRef.current;
          if (entry !== null && entry !== undefined && typeof entry.focus === 'function') {
            try {
              entry.focus();
            } catch {
              // 入口已经随宿主卸载：不抛错
            }
          }
        }
      }, [open]);

      const entryButton = h('button', {
        type: 'button',
        ref: entryRef,
        'data-dsh-board-panorama-entry': '',
        'data-dsh-board-panorama-button': '',
        'data-bound': slotSid !== '' ? 'true' : 'false',
        'aria-label': PANORAMA_ENTRY_TITLE,
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : 'false',
        title: PANORAMA_ENTRY_TITLE,
        onClick: openPanorama,
        style: {
          flex: '0 0 auto',
          height: '22px',
          padding: '0 7px',
          border: '1px solid rgba(0, 0, 0, 0.08)',
          borderRadius: '8px',
          background: open ? 'rgba(37, 99, 235, 0.10)' : '#ffffff',
          color: '#0f1115',
          fontSize: '12px',
          lineHeight: '20px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        },
      }, PANORAMA_ENTRY_LABEL);

      if (!open) return entryButton;

      const src = panoramaSrcOf(active.sid);
      const overlay = h(PanoramaOverlay, {
        src,
        onClose: close,
        frameRef,
        closeRef,
        onFrameLoad: handleFrameLoad,
      });

      if (ReactDOM !== null && typeof ReactDOM.createPortal === 'function') {
        return h(React.Fragment, null, entryButton, ReactDOM.createPortal(overlay, document.body));
      }
      return h(React.Fragment, null, entryButton, overlay);
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      /** P135 自查用：按钮上状态点的三种颜色，以及「点键 → 颜色」的收口（认不出来回空串，不画点）。 */
      dotColorOf,
      DOT_COLORS,
      /** P142 自查用：常驻轮询、总览取数、短会话号与相对时间这些纯逻辑；宿主不读这几个键。 */
      startMetaPolling,
      overviewOf,
      runningRowsOf,
      shortSessionOf,
      relativeText,
      elapsedText,
      clockText,
      batchTextOf,
      META_POLL_MS,
      META_RETRY_BASE_MS,
      META_RETRY_LIMIT,
      RUNNING_STATES,
      BoardEntry,
      /** P187 自查用：指挥全景整页入口、承载面地址与关闭器；宿主不读这几个键。 */
      BoardPanoramaEntry,
      panoramaSrcOf,
      closePanoramaOverlays,
      PANORAMA_ENTRY_ID,
      /** P145 自查用：页首简略版的开合、取数、跳会话；P189 起没有 HUD 展开入口，宿主不读这几个键。 */
      BoardHud,
      hudOf,
      compactElapsed,
      hudOpenOf,
      setHudOpen,
      toggleHudOpen,
      subscribeHudOpen,
      panelOpenOf,
      setPanelOpen,
      togglePanelOpen,
      subscribePanelOpen,
      BOARD_HUD_OPEN_KEY,
      BOARD_PANEL_OPEN_KEY,
      jumpToTarget,
      requestPanelOpen,
      HUD_POLL_MS,
      HUD_STAFF_LIMIT,
      HUD_NO_SESSION_TEXT,
      HUD_EMPTY_TEXT,
      HUD_LOADING_TEXT,
      HUD_CSS,
      /** 自查用：宿主不读这几个键，只为自检查脚本能直接调滚动读写与就地换内容这些纯逻辑。 */
      scrollNodeOf,
      readScroll,
      writeScroll,
      clampScroll,
      healScroll,
      sizeOf,
      settleScroll,
      swapBoardContent,
      swapBoardBody,
      contentFingerprint,
      stampTextOf,
      writeStamp,
      blockKeyOf,
      blockSignature,
      foldStateOf,
      restoreFolds,
      refreshOnce,
      readMeta,
      requestWithTimeout,
      fetchJsonWithTimeout,
      fetchTextWithTimeout,
      BOARD_TIMEOUT_MS,
      apply(ctx) {
        try {
          ctx.locale.register(NS, TEXT);
        } catch (error) {
          console.warn('[dsh-board] locale dictionary not registered:', error);
        }

        // P145：页首那一行两条注册——「看板」按钮（order 2，右邻「费用明细」）与它右边的
        // 页首信息条（order 3）。P317 起「指挥全景」不再单独注册标题行 order 4，改在 BoardHud 条内渲染。
        // 两条一起注册：槽位不在就一起跳过，不抛错、不写日志。
        // 信息条的会话来自槽位 props（宿主 BUILTIN_SOURCE `props: ['sessionId']`），
        // 不再去等 root 那一层拿不到的 `sessions` 服务。
        try {
          ctx.slots.inject('conversation.session.header.actions', () => {
            const disposers = [
              ctx.slots.register({
                name: 'conversation.session.header.actions',
                id: 'dsh-board',
                order: 2,
                locale: NS,
              }, BoardEntry),
              ctx.slots.register({
                name: 'conversation.session.header.actions',
                id: 'dsh-board-hud',
                order: 3,
              }, props => h(BoardHud, {
                ctx,
                sessionId: props !== null && props !== undefined && typeof props.sessionId === 'string'
                  ? props.sessionId
                  : '',
              })),
            ];
            return () => {
              for (const dispose of disposers) {
                if (typeof dispose === 'function') dispose();
              }
            };
          });
        } catch {
          // 老宿主没有这个槽位：入口与信息条都不出现，界面其余部分照常
        }

        // 面板 iframe 里点环节框 → 本窗口收指令、切会话、回话。
        const onMessage = event => onOpenMessage(ctx, event);
        window.addEventListener('message', onMessage);
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => window.removeEventListener('message', onMessage), 'dsh-board: 点环节框跳会话');
        }
      },
    };
  },
});
