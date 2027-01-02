/**
 * @local/dsh-discuss/preset — 「商讨」预设专用的两个工具（只在商讨窗里存在）。
 *
 * 挂在预设 plugins 里的同一作用域，所以：
 * - 普通窗的工具表里根本没有 read_source / sync_to_source；
 * - 商讨窗里除了本文件注册的两个工具，就是预设自己挂的工具（联网、浏览器、office、jobs、
 *   schedule、todo、present、ask_user、skill、子代理）与文件读写、搜索；
 * - 宿主全局工具按白名单摘：名字不以 ALLOW_PREFIXES 里任一前缀开头的，一律从本作用域摘掉，
 *   用的是宿主 ctx.tools.restrict({deny}) 的语义。唯一发送工具 dispatch、交接 handoff、
 *   建目标、装插件都在白名单之外，所以照旧拿不到；摘的是宿主全局工具，
 *   预设子树自己挂的工具（文件读写、tool-schedule 的排期工具等）不受影响。
 *
 * 权限：read_source 目标会话的 cwd 必须与调用方 exec.agent.session.header.cwd
 * 字符串完全相等，否则只返回 discuss_source_forbidden，不含一个字的正文。
 */

import {
  DEFAULT_LINKS_FILE,
  SUMMARY_DEFAULT,
  SUMMARY_DETAIL,
  SYNC_DOC_FULLTEXT_CODE,
  SYNC_DOC_FULLTEXT_EMBEDDED_CODE,
  addLink,
  clipTitle,
  deliverToSession,
  documentPathOf,
  inlineFullTextOf,
  inspectSyncCopy,
  nonEmpty,
  parentOf,
  readLinks,
  resolveSyncDocument,
  sameCwd,
  summarize,
  syncPrompt,
  takeCwd,
  takeSessionId,
  textOf,
} from './guard.js';

import fs from 'node:fs';

export const name = 'dsh-discuss-preset';

export const inject = ['tools', 'sessionQuery', 'schedule'];

/** 两个工具的统一首句。 */
const READ_SOURCE_DESCRIPTION = [
  '读源会话的对话内容（只给商讨窗用，涉及源对话细节时按需调用）。',
  '什么时候用：本窗已随启准备《项目现状卡》，先按它理解和回答项目全局；需要核对源会话原话或近期讨论时再调它，源窗刚说过新东西时也可再调一次。',
  '《项目现状卡》由插件随启从本项目正式账本确定性生成，无模型、无网络、无后台摘要、不写账本；不是真人发言，也不进入本工具的摘要。',
  '参数：sessionId 省略时用本窗在 discuss-links.json 里登记的父会话；详细 true 时放宽到最近 30 轮、总量 20000 字。',
  '默认返回最近 8 轮的用户消息与助手回复正文，每条截到 400 字，总量不超过 6000 字。',
  '权限：目标会话的 cwd 必须与本窗 cwd 完全相同，否则返回错误码 discuss_source_forbidden，不含任何正文。',
].join('');

/**
 * P201 投递口径的三句硬话：提示、同意段、参数说明与 persona/docs 共用同一措辞，避免各自改口。
 * 默认摘要+路径；禁止把已有文档全文当总结；只有三种例外才内嵌全文。
 */
const SYNC_DOC_RULE_DEFAULT = '已有文档或方案原文时默认投「可独立阅读的结论摘要+该文档绝对路径+请总控做什么」：总结写关键结论与请对方做的事，路径填绝对路径，细节对方读。';
const SYNC_DOC_RULE_FORBID = '禁止把已有文档全文当总结——不把整份文档（或略改/截短的近似全文）复制进总结';
const SYNC_DOC_RULE_INLINE = '只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文';

const SYNC_TO_SOURCE_DESCRIPTION = [
  '把结论投回源会话（只给商讨窗用）。',
  '什么时候用：用户明确说「同步给主窗口 / 总控」并且已经认可你给用户看过的总结之后，才调它。只在聊天里给用户看总结时不要调这个工具——调了就会真的投出去。',
  `投递口径：${SYNC_DOC_RULE_DEFAULT}${SYNC_DOC_RULE_FORBID}；细节由总控按路径读。`,
  `${SYNC_DOC_RULE_INLINE}；后者且仍带文档路径时，设 内嵌全文: true（放行并告警），不得为绕过检查而设。`,
  '参数：总结（同义参数名 summary 也认）放可独立阅读的摘要正文；文档路径（同义 documentPath / docPath 也认）可选，填已有文档的绝对路径，必须在本窗工作目录内且是可读的 UTF-8 文本文件。工具会把文档指针和摘要一起写进投递正文。',
  '防全文复制：带文档路径时，工具会把总结与该文档做归一化比较；总结等于或几乎等于文档全文会被拒绝且不投递（discuss_doc_fulltext_copy），并提示改为短摘要+路径。未带文档路径时不比对。',
  '投递正文第一行固定是〔商讨｜来自 <本窗标题>〕，其后是你的总结；带文档路径时末尾由工具附上「文档：<绝对路径>」与按摘要请求处理的提示。只传摘要正文，不要自己加〔商讨｜来自 …〕前缀。',
  '返回 messageId；带文档路径时成功另有 document 与 copyCheck。失败返回 { ok:false, code, error:{ name, code, message } }，message 保持宿主原文；文档路径问题另带 hint，不产生投递。',
  '本工具的 schedule 任务在返回前已删除。',
].join('');

/** 行为约定里「什么时候才允许投递」的硬口径，作为系统提示词补一段。 */
const CONSENT_SECTION = [
  '## 商讨窗的硬规矩',
  '',
  '1. 临时讨论/过程意见/总结直接写聊天回复给用户看，不为「展示」调sync_to_source或别的工具。定稿方案按角色说明「方案文档」写/更新Markdown：只写商讨自产方案文档，落点`总控\\成品\\商讨-<主题>\\成品\\NN_<名称>.md`；不写产品代码/配置/规则/账本，不改/不删/不移别人文件或环节目录；写入后对话里一句话说明路径与变更。',
  '2. sync_to_source只在用户明确说「同步」并认可总结后调；「给我看」「先总结一下」一律不调；调了即投进源窗口、收不回。',
  `3. 投递口径：${SYNC_DOC_RULE_DEFAULT}${SYNC_DOC_RULE_FORBID}；细节由总控按路径读。`,
  `4. ${SYNC_DOC_RULE_INLINE}；后者且仍带文档路径时设内嵌全文: true（放行并告警），不得为绕过检查而设；无文档或读不到路径时不传文档路径，直接写进总结。`,
  '5. 工具参数：`总结`（别名`summary`）放可独立阅读的摘要正文；`文档路径`（别名`documentPath`/`docPath`）放绝对路径，限本窗工作目录内可读UTF-8文本。带`文档路径`时确定性比对总结与文档，疑似整文复制拒绝且不投递（discuss_doc_fulltext_copy）；不存在/不可读/越界/非文本也明确拒绝，不假成功。只传摘要，不自加〔商讨｜来自…〕前缀。',
  '',
  '商讨窗可用 `pwsh`/`bash` 做查证与最小诊断；shell 写入无法按路径清单约束、属已知残余，不得借它写产品、规则、配置、账本、别人目录或越出商讨方案文档范围。',
].join('\n');

/** 从入参里取要投递的正文：总结 → summary → text → content，全空就是空。 */
function summaryOf(args) {
  if (args === null || typeof args !== 'object') return '';
  for (const key of ['总结', 'summary', 'text', 'content', '正文']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return '';
}

/** 模型常把中文参数名写成英文：详细 / detailed / detail 都当成「要详细口径」。 */
function detailOf(args) {
  if (args === null || typeof args !== 'object') return false;
  for (const key of ['详细', 'detailed', 'detail', 'full', 'verbose']) {
    const value = args[key];
    if (value === true) return true;
    if (typeof value === 'string' && ['true', 'yes', '1', '详细'].includes(value.trim().toLowerCase())) return true;
  }
  return false;
}

/** 会话 id：sessionId / session_id / id 都认。 */
function sessionIdOf(args) {
  if (args === null || typeof args !== 'object') return '';
  for (const key of ['sessionId', 'session_id', 'id']) {
    const value = nonEmpty(args[key]);
    if (value !== '') return value;
  }
  return '';
}

/** 组装一个工具定义（本包不引用宿主包，手写最小契约）。 */
function define(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: options.execute,
  };
}

/** 把任意异常压成一行原文。 */
function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/**
 * 读宿主全局工具名（宿主 0.3.0-rc.5 的公开读取口是 getAll()）。
 * 读不到时把原因带出来，调用方必须按 fail-closed 兜底，不能把空名单当成「没有全局工具」。
 */
function readGlobalToolNames(ctx) {
  if (typeof ctx?.tools?.getAll !== 'function') {
    return { names: [], error: 'getAll unavailable' };
  }
  try {
    const listed = ctx.tools.getAll();
    if (!Array.isArray(listed)) {
      return { names: [], error: 'getAll returned non-array' };
    }
    return {
      names: listed.map(item => item?.name).filter(name => typeof name === 'string'),
      error: null,
    };
  } catch (error) {
    return { names: [], error: errorText(error) };
  }
}

/**
 * 找当前上下文的预设作用域键（宿主自己写下的 Symbol('dsh.scope')）。
 * 找不到时说明当前上下文不能靠 restrict 作用到本预设，白名单只能走显式兜底。
 */
const SCOPE_KEY_DESCRIPTION = 'dsh.scope';

function scopeKeyOf(ctx) {
  try {
    for (let cursor = ctx; cursor; cursor = Object.getPrototypeOf(cursor)) {
      for (const symbol of Object.getOwnPropertySymbols(cursor)) {
        if (symbol.description === SCOPE_KEY_DESCRIPTION) return cursor[symbol];
      }
    }
  } catch {
    // 读不到作用域按无作用域处理（fail-closed）。
  }
  return undefined;
}

/**
 * getAll 读不到全局工具表时仍要摘掉的已知工作台全局工具（静态兜底，绝不放进白名单）。
 * 宿主新加的未知全局工具在 getAll 恢复后由白名单路径按名摘除。
 */
export const FALLBACK_DENY_TOOLS = Object.freeze([
  'dispatch',
  'report_progress',
  'handoff',
  'dispatch_stage',
  'accept_stage',
  'goal_event',
  'git_status',
  'git_begin',
  'git_accept',
  'git_rollback',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
  'timeline_tasks',
  'timeline_tree',
]);

/**
 * 商讨窗放行的宿主工具前缀（白名单）。
 *
 * 为什么用白名单而不是黑名单：黑名单每来一个新工具就得补一条，等于把安全押在「记得住」上；
 * 宿主将来新加的全局工具默认不在这里，就会被自动摘掉（fail-closed），不必逐个拉黑。
 * 白名单只收「查资料 / 开浏览器 / 出文档 / 跑命令 / 子代理」这类：唯一发送工具 dispatch、
 * handoff、建目标、装插件、改排期一律不在列。
 */
export const ALLOW_PREFIXES = [
  'web_',
  'browser_',
  'office_',
  'present',
  'ask_user',
  'todo_',
  'job',
  'skill',
  'subagent',
  'read_source',
  'sync_to_source',
];

/** 工具名是否在白名单内：前缀匹配，名字按小写比；空名字与空串一律不放行。 */
export function isAllowedTool(name) {
  if (typeof name !== 'string' || name === '') return false;
  const lower = name.toLowerCase();
  return ALLOW_PREFIXES.some(prefix => lower.startsWith(prefix));
}

/**
 * 按白名单摘宿主全局工具：不在 ALLOW_PREFIXES 里的，一律从本预设作用域摘掉。
 * 注册顺序不保证：全局工具晚一步注册时，'tools/change' 会再补一次；那时新工具同样按白名单判，
 * 不在名单里就被摘——宿主以后新加的全局工具默认拿不到。
 */
function denyHostTools(ctx) {
  const denied = new Set();
  let warnedSignature = null;

  const warn = message => {
    try {
      if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(message);
      else console.warn(message);
    } catch {
      // 告警写不出去不影响白名单摘除。
    }
  };

  /** 登记一批需要摘掉的全局工具；已被摘过的与白名单内的一律跳过。 */
  const denyNames = (names, label) => {
    const fresh = names.filter(name => !denied.has(name) && !isAllowedTool(name));
    if (fresh.length === 0) return true;
    try {
      const dispose = ctx.tools.restrict({ deny: fresh });
      for (const name of fresh) denied.add(name);
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => dispose, `dsh-discuss: deny ${fresh.length} host tool(s)`);
      }
      return true;
    } catch (error) {
      warn(`[dsh-discuss] 摘除宿主工具失败（${label}）：${errorText(error)}；已摘 ${denied.size} 项，显式 deny 仍保留。`);
      return false;
    }
  };

  /** getAll 缺失/抛错/无作用域时的 fail-closed 兜底：保留显式 deny，再补已知全局工具 deny。 */
  const fallback = reason => {
    if (warnedSignature !== reason) {
      warnedSignature = reason;
      warn(`[dsh-discuss] 读不到全局工具表（${reason}），白名单无法按名判定；转为 fail-closed：保留显式 deny，并对 ${FALLBACK_DENY_TOOLS.length} 项已知工作台全局工具追加 restrict deny 兜底（${FALLBACK_DENY_TOOLS.join(', ')}）。白名单内工具与商讨专属工具不受影响。`);
    }
    denyNames(FALLBACK_DENY_TOOLS, `兜底：${reason}`);
  };

  const applyOnce = () => {
    if (scopeKeyOf(ctx) === undefined) {
      fallback('当前上下文无预设作用域');
      return;
    }
    const read = readGlobalToolNames(ctx);
    if (read.error !== null) {
      fallback(`getAll 不可用：${read.error}`);
      return;
    }
    const fresh = read.names.filter(name => !denied.has(name) && !isAllowedTool(name));
    if (fresh.length === 0) return;
    if (!denyNames(fresh, '白名单')) {
      fallback('白名单摘除登记失败');
    }
  };
  applyOnce();
  ctx.on('tools/change', applyOnce);
}

/**
 * 注册两个工具并摘掉宿主全局工具。
 * @param ctx 预设作用域上下文（需要 tools / sessionQuery / schedule）
 * @param config patch 行里的 config，取 linksFile 与 toolAuditFile
 */
export function apply(ctx, config) {
  const linksFile = nonEmpty(config?.linksFile) || DEFAULT_LINKS_FILE;
  const auditFile = nonEmpty(config?.toolAuditFile);

  /**
   * 诊断：把本次调用方会话真正能看到的工具名记一行，用来核对「商讨窗工具集」。
   * 没配 toolAuditFile 就完全不写。
   */
  const audit = (tool, exec) => {
    if (auditFile === '') return;
    try {
      let tools = [];
      let readError = '';
      try {
        const listed = ctx.tools.getAll(exec?.agent);
        if (!Array.isArray(listed)) {
          readError = 'getAll returned non-array';
        } else {
          tools = listed.map(definition => definition?.name).filter(name => typeof name === 'string').sort();
        }
      } catch (error) {
        tools = [];
        readError = errorText(error);
      }
      const row = {
        at: new Date().toISOString(),
        tool,
        sessionId: takeSessionId(exec),
        cwd: takeCwd(exec),
        tools,
      };
      if (readError !== '') row.readError = readError;
      fs.appendFileSync(auditFile, `${JSON.stringify(row)}\n`, 'utf8');
    } catch {
      // 诊断写不进去不影响工具本身
    }
  };

  /** 本窗对应的父会话 id：没有登记就返回空串。 */
  const parentOfCaller = exec => {
    const callerId = takeSessionId(exec);
    if (callerId === '') return { callerId: '', parent: '' };
    return { callerId, parent: parentOf(readLinks(linksFile), callerId) };
  };

  /** 目标会话的 cwd：从 readSurface 的会话头取；读不到就返回空串。 */
  const cwdOfSession = async sessionId => {
    try {
      const surface = await ctx.sessionQuery.readSurface(sessionId);
      const cwd = surface?.session?.cwd;
      return typeof cwd === 'string' ? cwd : '';
    } catch {
      return null;
    }
  };

  ctx.tools.register(define({
    name: 'read_source',
    description: READ_SOURCE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '可选。源会话 id；省略时用本窗在 discuss-links.json 里登记的父会话。' },
        详细: { type: 'boolean', description: '可选。true 放宽到最近 30 轮、总量 20000 字。同义参数名 detailed 也认。' },
        detailed: { type: 'boolean', description: '详细 的英文别名，和 详细 二选一。' },
      },
      additionalProperties: true,
    },
    async execute(args, exec) {
      audit('read_source', exec);
      const requested = sessionIdOf(args);
      let target = requested;
      if (target === '') {
        const { parent } = parentOfCaller(exec);
        if (parent === '') {
          return {
            ok: false,
            code: 'discuss_no_source',
            error: {
              name: 'DiscussError',
              code: 'discuss_no_source',
              message: '本窗没有登记源会话；请显式传 sessionId。',
            },
          };
        }
        target = parent;
      }

      const sourceCwd = await cwdOfSession(target);
      if (sourceCwd === null) {
        return {
          ok: false,
          code: 'discuss_source_not_found',
          error: { name: 'DiscussError', code: 'discuss_source_not_found', message: `读不到会话 ${target}。` },
        };
      }

      const callerCwd = takeCwd(exec);
      if (!sameCwd(sourceCwd, callerCwd)) {
        return {
          ok: false,
          code: 'discuss_source_forbidden',
          error: {
            name: 'DiscussError',
            code: 'discuss_source_forbidden',
            message: `目标会话的 cwd 与本窗 cwd 不相同，拒绝读取。本窗 cwd=${callerCwd === '' ? '（空）' : callerCwd}，目标 cwd=${sourceCwd === '' ? '（空）' : sourceCwd}。`,
          },
        };
      }

      let surface;
      try {
        surface = await ctx.sessionQuery.readSurface(target);
      } catch (error) {
        return {
          ok: false,
          code: 'discuss_source_unreadable',
          error: {
            name: 'DiscussError',
            code: 'discuss_source_unreadable',
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }

      const detail = detailOf(args);
      const window = detail ? SUMMARY_DETAIL : SUMMARY_DEFAULT;
      const summary = summarize(surface?.events, window);

      let title = '';
      try {
        const snapshot = await ctx.sessionQuery.readTitle(target);
        title = typeof snapshot?.title === 'string' ? snapshot.title : '';
      } catch {
        title = '';
      }

      const body = summary.lines.length === 0
        ? '（源会话里还没有可供摘要的用户消息与助手回复）'
        : summary.lines.join('\n');

      return {
        ok: true,
        源会话: { sessionId: target, title, cwd: sourceCwd },
        口径: { 轮数: summary.turns, 条数: summary.lines.length, 字数: summary.chars, 每条上限: window.perItem, 总上限: window.total },
        content: body,
      };
    },
  }));

  ctx.tools.register(define({
    name: 'sync_to_source',
    description: SYNC_TO_SOURCE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        总结: {
          type: 'string',
          description: '要投回源会话的摘要文字：写可独立阅读的关键结论 + 请总控做什么，不要自己加前缀，工具会加。已有文档或方案原文时只写短结论摘要，配合 文档路径 发出（可独立阅读的结论摘要+该文档绝对路径+请总控做什么）；禁止把已有文档全文当总结。只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文。同义参数名 summary 也认。',
        },
        summary: {
          type: 'string',
          description: '总结 的英文别名，和 总结 二选一。已有文档或方案原文时只写可独立阅读的短结论摘要，配合 documentPath 发出（可独立阅读的结论摘要+该文档绝对路径+请总控做什么）；禁止把已有文档全文当总结；只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文。',
        },
        文档路径: {
          type: 'string',
          description: '可选。交付物已有 md 文档或方案原文时，填该文档的绝对路径（必须在本窗工作目录内、可读的 UTF-8 文本文件）；工具会校验并把文档指针与摘要一起写进投递正文。默认口径是 可独立阅读的结论摘要+该文档绝对路径+请总控做什么：总结只写短结论摘要和请对方做的事，禁止把已有文档全文当总结，细节由对方读文档。只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文（后一种且仍带路径时另设 内嵌全文: true）。文件不存在、不可读、越界或非文本会明确拒绝且不投递。同义参数名 documentPath / docPath 也认。',
        },
        documentPath: {
          type: 'string',
          description: '文档路径 的英文别名，填已有文档的绝对路径（本窗工作目录内可读的 UTF-8 文本），和 文档路径 二选一。口径同 文档路径：可独立阅读的结论摘要+该文档绝对路径+请总控做什么；禁止把已有文档全文当总结；只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文。',
        },
        docPath: {
          type: 'string',
          description: '文档路径 的英文短别名，同 documentPath：填已有文档的绝对路径，可独立阅读的结论摘要+该文档绝对路径+请总控做什么；禁止把已有文档全文当总结；只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文。',
        },
        内嵌全文: {
          type: 'boolean',
          description: '可选布尔，默认 false。只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文；本参数仅用于第三种情况且仍带 文档路径 时设 true：总结与文档全文或近似全文相同时会放行投递，并在结果里返回 warning（discuss_doc_fulltext_embedded）。普通投递用默认的 可独立阅读的结论摘要+该文档绝对路径+请总控做什么，禁止把已有文档全文当总结，不得为绕过防复制检查而设；未设时疑似整文复制会被拒绝（discuss_doc_fulltext_copy）。',
        },
        inlineFullText: {
          type: 'boolean',
          description: '内嵌全文 的英文别名，仅在用户明确要求内嵌全文时设 true；普通投递不要设，用默认的 可独立阅读的结论摘要+该文档绝对路径+请总控做什么。禁止把已有文档全文当总结；只有无文档、对方读不到路径，或用户明确要求内嵌全文时才写全文。',
        },
      },
      additionalProperties: true,
    },
    async execute(args, exec) {
      audit('sync_to_source', exec);
      const summary = summaryOf(args);
      if (summary.trim() === '') {
        return {
          ok: false,
          code: 'discuss_empty_summary',
          error: {
            name: 'DiscussError',
            code: 'discuss_empty_summary',
            message: '总结不能为空。参数名用 总结（summary 也认），把要投递的正文放进去。',
          },
        };
      }

      const { callerId, parent } = parentOfCaller(exec);
      if (callerId === '') {
        return {
          ok: false,
          code: 'discuss_no_caller',
          error: { name: 'DiscussError', code: 'discuss_no_caller', message: '拿不到本窗会话 id，投不了。' },
        };
      }
      if (parent === '') {
        return {
          ok: false,
          code: 'discuss_no_source',
          error: { name: 'DiscussError', code: 'discuss_no_source', message: '本窗没有登记源会话，投不了。' },
        };
      }

      // P201：文档指针校验与防全文复制检查都在投递之前完成；被拒绝时 schedule 一次都不调。
      let document = null;
      let copyCheck = null;
      let warning = null;
      let documentPath = '';
      const pointer = documentPathOf(args);
      if (pointer.present) {
        if (pointer.invalid === true) {
          return {
            ok: false,
            code: 'discuss_doc_invalid_path',
            error: {
              name: 'DiscussError',
              code: 'discuss_doc_invalid_path',
              message: pointer.conflict === true
                ? '文档路径的多个别名给了互相矛盾的路径，无法判断要投哪份文档。只保留一个 文档路径（或 documentPath / docPath），填本窗工作目录内文本文件的绝对路径。'
                : '文档路径非法：必须是本窗工作目录内某个文本文件的绝对路径（从盘符或根目录 / 开始），且只能是字符串；相对路径、空值、数字或含非法字符都不行。',
            },
            document: { path: typeof pointer.raw === 'string' ? pointer.raw : null },
            hint: '本次未投递。请改传正确的文档绝对路径，或不要传 文档路径 而只投可独立阅读的摘要。',
          };
        }
        const resolved = resolveSyncDocument(pointer.raw, takeCwd(exec));
        if (resolved.ok !== true) {
          const { text: _text, ...failure } = resolved;
          return failure;
        }
        documentPath = resolved.path;
        const copy = inspectSyncCopy(summary, resolved.text);
        const inlineFullText = inlineFullTextOf(args);
        document = { path: resolved.path, bytes: resolved.bytes, chars: resolved.chars };
        if (copy.blocked === true && inlineFullText !== true) {
          const reasonText = copy.reason === 'near_full_copy'
            ? `有 ${Math.round((copy.metrics.coverage ?? 0) * 100)}% 的内容与文档连续重合（阈值 85%）`
            : (copy.reason === 'exact_whole_copy' ? '归一化后与文档全文逐字相同' : '去掉空白、标点和格式后与文档全文内容相同');
          const message = `总结与文档 ${resolved.path} 的正文${reasonText}，属于把已有文档全文当总结重复投递，已拒绝且未投递。请把 总结 改成可独立阅读的短结论摘要（关键结论 + 请总控做什么），保留 文档路径 指向该文档，让总控按路径读细节。只有用户明确要求内嵌全文时才设 内嵌全文: true 重新调用。`;
          return {
            ok: false,
            code: SYNC_DOC_FULLTEXT_CODE,
            error: { name: 'DiscussError', code: SYNC_DOC_FULLTEXT_CODE, message },
            hint: '改为「短摘要 + 文档绝对路径 + 请总控做什么」后重试；不需要、也不要在 总结 里复制文档正文。',
            document,
            copyCheck: { verdict: 'rejected_full_text', blocked: true, reason: copy.reason, ...copy.metrics },
          };
        }
        if (copy.blocked === true) {
          warning = {
            code: SYNC_DOC_FULLTEXT_EMBEDDED_CODE,
            message: '总结与文档正文几乎相同；因调用参数声明用户明确要求内嵌全文（内嵌全文=true）而放行投递。此开关仅限用户明确要求内嵌全文时使用，否则应改为短摘要+文档路径。',
          };
          copyCheck = { verdict: 'allowed_explicit_full_text', blocked: true, reason: copy.reason, ...copy.metrics };
        } else {
          copyCheck = { verdict: 'pass', blocked: false, reason: copy.reason, ...copy.metrics };
        }
      }

      let childTitle = '';
      try {
        const snapshot = await ctx.sessionQuery.readTitle(callerId);
        childTitle = typeof snapshot?.title === 'string' ? snapshot.title : '';
      } catch {
        childTitle = '';
      }
      if (childTitle === '') {
        // 标题还没落盘时用会话 id 兜底，保证第一行永远认得出来自哪个商讨窗
        childTitle = `商讨窗 ${callerId}`;
      }

      const delivered = await deliverToSession(ctx, {
        title: clipTitle(`〔商讨投递〕${childTitle}`, 120),
        prompt: syncPrompt(childTitle, summary, documentPath),
        targetSessionId: parent,
      });
      if (delivered.ok !== true) {
        return { ok: false, code: delivered.error.code, error: delivered.error };
      }
      const result = {
        ok: true,
        messageId: delivered.messageId,
        targetSessionId: delivered.targetSessionId,
        taskId: delivered.taskId,
      };
      if (document !== null) {
        result.document = document;
        result.copyCheck = copyCheck;
        if (warning !== null) result.warning = warning;
      }
      return result;
    },
  }));

  denyHostTools(ctx);

  // 行为约定的「投递口径」补一段系统提示词：只在商讨预设作用域里生效。
  // 用 ctx.inject 软依赖，拿不到 systemPrompt 也不影响两个工具。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      promptCtx.effect(function* discussConsentSection() {
        yield promptCtx.systemPrompt.section({
          name: 'discuss-consent',
          order: 40,
          text: CONSENT_SECTION,
        });
      }, 'dsh-discuss: consent section');
    });
  }
}

/** 兜底导出：测试里直接拿摘要口径用。 */
export { DEFAULT_LINKS_FILE, addLink, textOf };
