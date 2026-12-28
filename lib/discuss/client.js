/**
 * @local/dsh-discuss — 浏览器半侧（商讨）。
 *
 * 在会话列表每一行的「⋯」菜单里加一项「商讨」。点一下：
 *   1. 在该行所属工作区开一个新会话（预设 discuss，标题 `商讨·<源标题>`）；
 *   2. 把「子会话 → 源会话」写进 storages\discuss-links.json（走宿主路由 /api/dsh-discuss-links）；
 *   3. 切到新窗。
 *
 * 工作区必须对得上：先用这一行在 workspaces 列表里找到所属工作区，优先用该行的 cwd 建窗；
 * 拿不到 cwd 时退回「先打开源窗、再 startSession(undefined)」，让新窗继承源窗的工作区。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-discuss',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** 与 Host 半侧约定的通道。 */
    const CHANNEL = '/api';
    const ENDPOINT = 'dsh-discuss-links';

    /** 商讨窗用的预设 id。 */
    const PRESET = 'discuss';

    /** 标题前缀。 */
    const TITLE_PREFIX = '商讨·';

    const NS = 'discuss';

    /** 文案表：中文缺省，英文兜底。 */
    const TEXT = {
      zh: {
        label: '商讨',
        busy: '开窗中',
        failed: '开窗失败',
        hint: '为这个会话开一个新的商讨窗',
        missing: '宿主缺少 sessions / uiWorkspace 服务',
        no_id: '建窗后拿不到新会话 id',
        link_failed: '链接表没写成',
        preset_not_applied: '商讨预设没生效，已放弃改名与登记',
      },
      en: {
        label: 'Discuss',
        busy: 'Opening',
        failed: 'Failed to open',
        hint: 'Open a discussion window for this session',
        missing: 'Host is missing the sessions / uiWorkspace service',
        no_id: 'The new session id could not be resolved',
        link_failed: 'Could not record the discussion link',
        preset_not_applied: 'The discuss preset was not applied; rename and link were skipped',
      },
    };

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

    /** 只接受非空字符串 cwd。 */
    function pickCwd(value) {
      return typeof value === 'string' && value.trim() !== '' ? value : '';
    }

    function messageOf(error) {
      if (error === undefined || error === null) return 'unknown error';
      if (typeof error === 'string') return error;
      if (typeof error.message === 'string') return error.message;
      return String(error);
    }

    function delay(ms) {
      return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * 记一条链接：失败只提示，不打断切窗口。
     * cwd 只作新窗现状卡的 cwd 提示；Host 在活服务 agent 出现后优先读会话头的真实 cwd。
     */
    async function saveLink(ctx, parent, child, title, cwd) {
      const connection = serviceOf(ctx, 'connection');
      if (!connection || typeof connection.rpc?.call !== 'function') throw new Error('connection.rpc 不可用');
      const result = await connection.rpc.call(CHANNEL, ENDPOINT, { op: 'link', parent, child, title, cwd });
      if (result?.ok !== true) throw new Error(result?.error?.message ?? 'link rejected');
      KNOWN_DISCUSS.add(child);
      return result.value;
    }

    /** 改名：走 sessions.using，退回 remote.session.rename。 */
    async function renameSession(ctx, sessionId, title) {
      const sessions = serviceOf(ctx, 'sessions');
      if (sessions && typeof sessions.using === 'function') {
        const result = await sessions.using(sessionId, { source: 'workspaceOperation' }, reference => reference.binding.session.rename(title));
        if (result?.ok === false) throw new Error(messageOf(result.error));
        return true;
      }
      const remote = serviceOf(ctx, 'remote');
      if (remote && typeof remote.session?.rename === 'function') {
        const result = await remote.session.rename({ sessionId, title });
        if (result?.ok === false) throw new Error(messageOf(result.error));
        return true;
      }
      return false;
    }

    /** 带错误码的失败：菜单据此报「开窗失败」，不留下任何半截。 */
    function discussError(code, message) {
      const error = new Error(message);
      error.code = code;
      return error;
    }

    /** 宿主明确拒绝预设：换哪条建窗路都一样失败。 */
    function isPresetRefusal(error) {
      const code = typeof error?.code === 'string' ? error.code : '';
      return code === 'agent-preset/not-found' || code === 'agent-preset/invalid';
    }

    /**
     * 回读会话的 agentPreset 投影。
     * 先请求刷新该会话的投影，再轮询会话列表快照；读不到返回空串。
     */
    async function readPreset(sessions, sessionId) {
      try {
        if (typeof sessions.refreshProjections === 'function') await sessions.refreshProjections(sessionId);
      } catch (error) {
        console.warn('[dsh-discuss] refreshProjections failed:', error);
      }
      for (let index = 0; index < 10; index += 1) {
        const summary = sessions.list?.getSnapshot?.()?.byId?.[sessionId];
        const value = summary?.projectionValues?.agentPreset;
        if (typeof value === 'string' && value.trim() !== '') return value;
        if (index < 9) await delay(100);
      }
      return '';
    }

    /**
     * 建一个已核对过预设的商讨窗。
     * 预设没落地（宿主拒绝、拿不到 id、回读不是 discuss）一律抛出
     * `discuss_preset_not_applied`：调用方不得改名、登记、切窗口。
     */
    async function createVerified(sessions, request, label) {
      let childId;
      try {
        childId = await sessions.create(request);
      } catch (error) {
        if (isPresetRefusal(error)) {
          throw discussError(
            'discuss_preset_not_applied',
            `${TEXT.zh.preset_not_applied}（${label}：${messageOf(error)}）`,
          );
        }
        throw error;
      }
      if (typeof childId !== 'string' || childId.trim() === '') {
        throw discussError('discuss_preset_not_applied', `${TEXT.zh.preset_not_applied}（${label}：${TEXT.zh.no_id}）`);
      }
      const preset = await readPreset(sessions, childId);
      if (preset !== PRESET) {
        throw discussError(
          'discuss_preset_not_applied',
          `${TEXT.zh.preset_not_applied}（${label}：回读预设=${preset === '' ? '空' : preset}）`,
        );
      }
      return childId;
    }

    /**
     * 建商讨窗 → 写链接表 → 切过去。
     * 只走可回读核对的两条建窗路：先按源会话所在工作区，其次按源会话 cwd。
     * 预设核对不通过就整单失败，不改名、不登记、不切窗口。
     * @returns {childId, title}
     */
    async function openDiscuss(ctx, sourceId, displayTitle) {
      // 每次点「商讨」都补装一次护栏（幂等）：宿主重建 sessions 服务后也还在。
      installReuseGuard(ctx);
      const sessions = serviceOf(ctx, 'sessions');
      const uiWorkspace = serviceOf(ctx, 'uiWorkspace');
      const workspaces = serviceOf(ctx, 'workspaces');
      if (!sessions || typeof sessions.create !== 'function' || !uiWorkspace) {
        throw new Error(TEXT.zh.missing);
      }

      const list = sessions.list?.getSnapshot?.() ?? {};
      const summary = list?.byId?.[sourceId];
      const items = workspaces?.list?.getSnapshot?.()?.items ?? [];
      const workspace = Array.isArray(items)
        ? items.find(item => Array.isArray(item?.sessionIds) && item.sessionIds.includes(sourceId))
        : undefined;
      const workspaceId = pickCwd(workspace?.workspaceId ?? workspace?.id);
      const sourceCwd = pickCwd(summary?.cwd) || pickCwd(workspace?.path) || pickCwd(workspace?.cwd);

      const attempts = [];
      // 第一条路：按源会话所在工作区建窗，新窗就是该工作区的成员（会出现在侧边栏这一组里）。
      if (workspaceId !== '') attempts.push({ label: '按工作区', request: { workspaceId, agentPreset: PRESET } });
      // 第二条路：查不到工作区、或按工作区建窗失败时，退回按源会话 cwd 建窗。
      if (sourceCwd !== '') attempts.push({ label: '按 cwd', request: { cwd: sourceCwd, agentPreset: PRESET } });
      if (attempts.length === 0) throw discussionNoTarget(sourceId);

      let childId = '';
      let lastError = null;
      for (const attempt of attempts) {
        try {
          childId = await createVerified(sessions, attempt.request, attempt.label);
          break;
        } catch (error) {
          lastError = error;
          if (isPresetRefusal(error) || error?.code === 'discuss_preset_not_applied') break;
        }
      }
      if (childId === '') throw lastError ?? discussionNoTarget(sourceId);

      const sourceTitle = typeof displayTitle === 'string' && displayTitle.trim() !== ''
        ? displayTitle.trim()
        : (typeof summary?.title === 'string' ? summary.title.trim() : '');
      const title = `${TITLE_PREFIX}${sourceTitle === '' ? sourceId.slice(0, 18) : sourceTitle}`.slice(0, 80);
      try {
        await renameSession(ctx, childId, title);
      } catch (error) {
        console.warn('[dsh-discuss] rename failed:', error);
      }

      let linkError = null;
      try {
        await saveLink(ctx, sourceId, childId, title, sourceCwd);
      } catch (error) {
        linkError = messageOf(error);
        console.warn('[dsh-discuss] link failed:', error);
      }

      uiWorkspace.openSession(childId);
      return { childId, title, linkError };
    }

    /** 源会话既没有 cwd、也不在任何工作区：没有可靠的建窗参数。 */
    function discussionNoTarget(sourceId) {
      return discussError(
        'discuss_preset_not_applied',
        `${TEXT.zh.preset_not_applied}（源会话 ${sourceId} 既没有 cwd 也不在任何工作区）`,
      );
    }

    /**
     * G27 护栏：商讨窗不能成为宿主「新会话」的复用候选。
     *
     * 宿主 ui-workspace 的 `createInWorkspace` 在新建会话没有指明预设时，会挑工作区里
     * 第一个空白成员（含空白商讨窗）交给 `sessions.create` 复用；被复用的空窗改跑默认
     * 预设，发出第一条消息时写入 `agent-preset/selected=standard`，标题却还留着
     * `商讨·…`，用户看到「新建的对话全是商讨、预设却是标准」。
     * 那段代码在 asar 里改不了，所以在本插件能碰到的唯一入口——客户端的
     * `sessions.create`——把「指名复用商讨窗」改成「复用别的空窗，没有就让宿主新建」。
     */

    /** 链接表里登记过的商讨窗：会话投影缺值时的兜底判据。 */
    const KNOWN_DISCUSS = new Set();

    /** 装过护栏的标记（挂在包装函数上，同一页面只装一次）。 */
    const GUARD_FLAG = '__dshDiscussReuseGuardV1__';

    /** 对外诊断口：装着没有、拦过几次、最近一次换成谁、当前构建标记。 */
    const GUARD_STATE = { 版本: 1, 构建: 'g27-1', 装: false, 拦截次数: 0, 最近: null };

    /** 读会话列表投影里的预设；读不到返回空串。 */
    function presetOf(sessions, sessionId) {
      const summary = sessions?.list?.getSnapshot?.()?.byId?.[sessionId];
      const value = summary?.projectionValues?.agentPreset;
      return typeof value === 'string' ? value : '';
    }

    /** 这个会话是不是商讨窗：投影优先，投影缺值退回链接表。 */
    function isDiscussSession(sessions, sessionId) {
      const listed = presetOf(sessions, sessionId);
      if (listed !== '') return listed === PRESET;
      return KNOWN_DISCUSS.has(sessionId);
    }

    /**
     * 在同一工作区里找另一个可复用的空窗（与宿主 `createInWorkspace` 的判定同构，
     * 只是额外排除商讨窗）。找不到返回空串，让宿主直接新建。
     */
    function alternativeBlank(ctx, sessions, workspaceId, named) {
      try {
        if (typeof workspaceId !== 'string' || workspaceId === '') return '';
        const view = ctx.get('workspaces')?.list?.getSnapshot?.();
        const workspace = Array.isArray(view?.items)
          ? view.items.find(item => item?.workspaceId === workspaceId)
          : undefined;
        if (workspace === undefined || !Array.isArray(workspace.sessionIds)) return '';
        const archived = Array.isArray(view.archivedSessionIds) ? view.archivedSessionIds : [];
        const list = sessions?.list?.getSnapshot?.();
        const ids = Array.isArray(list?.ids) ? list.ids : [];
        for (const id of ids) {
          if (id === named) continue;
          const summary = list?.byId?.[id];
          if (summary === undefined || summary.blank !== true) continue;
          if (summary.cwd !== workspace.path) continue;
          if (!workspace.sessionIds.includes(id)) continue;
          if (archived.includes(id)) continue;
          if (isDiscussSession(sessions, id)) continue;
          return id;
        }
      } catch (error) {
        console.warn('[dsh-discuss] 找备用空窗失败:', error);
      }
      return '';
    }

    /**
     * 复用护栏：只拦「指名复用商讨窗」这一种调用。
     * 明确要 discuss 预设的（宿主重开上次选中的商讨窗）原样放行。
     */
    function guardNamedReuse(ctx, sessions, request) {
      if (request === null || typeof request !== 'object') return request;
      const named = request.sessionId;
      if (typeof named !== 'string' || named === '') return request;
      if (request.agentPreset === PRESET) return request;
      if (!isDiscussSession(sessions, named)) return request;
      const next = alternativeBlank(ctx, sessions, request.workspaceId, named);
      GUARD_STATE.拦截次数 += 1;
      GUARD_STATE.最近 = { 原名: named, 换成: next === '' ? '(新建)' : next, 时刻: new Date().toISOString() };
      console.info('[dsh-discuss] 「新会话」不复用商讨窗：', named, '→', next === '' ? '(新建)' : next);
      const { sessionId: dropped, ...rest } = request;
      if (next !== '') rest.sessionId = next;
      return rest;
    }

    /** 给 `sessions.create` 装护栏（幂等）。服务还没到就等注入，到了再装。 */
    function installReuseGuard(ctx) {
      const sessions = serviceOf(ctx, 'sessions');
      if (sessions === undefined || sessions === null || typeof sessions.create !== 'function') return false;
      if (sessions.create[GUARD_FLAG] === true) {
        GUARD_STATE.装 = true;
        return true;
      }
      const original = sessions.create;
      const guarded = function create(request, ...rest) {
        return original.call(this ?? sessions, guardNamedReuse(ctx, sessions, request), ...rest);
      };
      try {
        Object.defineProperty(guarded, GUARD_FLAG, { value: true });
        sessions.create = guarded;
      } catch (error) {
        console.warn('[dsh-discuss] 复用护栏装不上:', error);
        return false;
      }
      GUARD_STATE.装 = true;
      try {
        window.__dshDiscussGuard = GUARD_STATE;
      } catch {
        // 没有 window 的环境（测试）就算了
      }
      console.info('[dsh-discuss] 空窗复用护栏已装：商讨窗不会被「新会话」接管');
      return true;
    }

    /** 把链接表里的商讨窗灌进兜底集合；读不到就只按投影判定。 */
    async function seedKnownDiscuss(ctx) {
      try {
        const connection = serviceOf(ctx, 'connection');
        if (!connection || typeof connection.rpc?.call !== 'function') return;
        const result = await connection.rpc.call(CHANNEL, ENDPOINT, { op: 'list' });
        const table = result?.ok === true ? result.value?.links : undefined;
        if (table !== null && typeof table === 'object') {
          for (const id of Object.keys(table)) KNOWN_DISCUSS.add(id);
        }
      } catch (error) {
        console.warn('[dsh-discuss] 读链接表失败（护栏仍按投影判定）:', error);
      }
    }

    return {
      inject: ['slots', 'connection', 'locale'],
      apply(ctx) {
        let translate;
        try {
          ctx.locale.register(NS, TEXT);
          translate = ctx.locale.bind(NS);
        } catch (error) {
          console.warn('[dsh-discuss] locale dictionary not registered:', error);
          translate = key => TEXT.zh[key] ?? key;
        }
        const t = key => {
          try {
            const value = translate(key);
            return typeof value === 'string' && value !== '' ? value : (TEXT.zh[key] ?? key);
          } catch {
            return TEXT.zh[key] ?? key;
          }
        };

        // G27：拦住宿主「新会话」复用商讨窗。服务注入到了就立刻装，链接表顺手灌兜底集合。
        ctx.inject(['sessions'], injected => {
          installReuseGuard(injected);
        });
        void seedKnownDiscuss(ctx);

        /** 会话行「⋯」菜单里的一项「商讨」。 */
        function DiscussRow(props) {
          const [phase, setPhase] = React.useState('idle');
          const [problem, setProblem] = React.useState('');
          const [hover, setHover] = React.useState(false);
          const menuState = typeof props.useMenuOpenState === 'function' ? props.useMenuOpenState() : null;
          const setMenuOpen = Array.isArray(menuState) && typeof menuState[1] === 'function' ? menuState[1] : null;
          const busy = phase === 'busy';

          const run = () => {
            if (busy) return;
            if (setMenuOpen !== null) {
              try {
                setMenuOpen(false);
              } catch {
                // 菜单关不掉不影响建窗
              }
            }
            setPhase('busy');
            setProblem('');
            openDiscuss(ctx, props.sessionId, props.displayTitle).then(result => {
              if (result?.linkError) console.warn('[dsh-discuss] link not recorded:', result.linkError);
            }).catch(error => {
              console.warn('[dsh-discuss] open failed:', error);
              setPhase('error');
              setProblem(messageOf(error));
            });
          };

          const color = phase === 'error' ? 'var(--dsw-alias-state-error-primary, #c0392b)' : 'inherit';
          const label = phase === 'error' ? t('failed') : busy ? t('busy') : t('label');

          return h('button', {
            type: 'button',
            role: 'menuitem',
            'data-dsh-discuss-menu-item': '',
            'data-phase': phase,
            title: problem === '' ? t('hint') : problem,
            'aria-label': t('label'),
            disabled: busy,
            onClick: run,
            onMouseEnter: () => setHover(true),
            onMouseLeave: () => setHover(false),
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              width: '100%',
              minHeight: '32px',
              padding: '0 10px',
              margin: 0,
              border: 'none',
              borderRadius: '6px',
              background: hover ? 'var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.14))' : 'transparent',
              color,
              font: 'inherit',
              fontSize: '13px',
              lineHeight: '20px',
              textAlign: 'left',
              cursor: busy ? 'default' : 'pointer',
              opacity: busy ? 0.6 : 1,
            },
          },
          h('svg', {
            width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
            'aria-hidden': true, style: { flex: '0 0 auto' },
          },
          h('path', {
            d: 'M2.5 3.5h7a1.5 1.5 0 0 1 1.5 1.5v3.5a1.5 1.5 0 0 1-1.5 1.5H6L3.5 12.5V10h-.99A1.5 1.5 0 0 1 1 8.5V5a1.5 1.5 0 0 1 1.5-1.5Z',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round',
          }),
          h('path', {
            d: 'M11.5 6.5h1A1.5 1.5 0 0 1 14 8v3a1.5 1.5 0 0 1-1.5 1.5H12v2l-2.2-2H9',
            stroke: 'currentColor', strokeWidth: 1.2, strokeLinejoin: 'round', opacity: 0.75,
          })),
          h('span', { style: { whiteSpace: 'nowrap' } }, label));
        }

        /**
         * 先试「菜单动作」注册：这样能落在 order 350，
         * 也就是「分叉会话」之后、「复制 Session ID」之前。
         * 宿主没有 contextMenus 时退回 sidebar.workspaces.session.menu.item 插槽。
         */
        const menus = serviceOf(ctx, 'contextMenus');
        if (menus !== undefined && menus !== null && typeof menus.register === 'function') {
          try {
            const dispose = menus.register({
              id: 'session.discuss',
              target: 'session',
              order: 350,
              resolve: target => [{
                id: 'discuss',
                label: t('label'),
                failureLabel: t('failed'),
                run: () => openDiscuss(ctx, target?.sessionId, target?.displayTitle).catch(error => {
                  // 菜单动作失败时把原因和错误码一起报出来，而不是只报「开窗失败」。
                  const message = `${t('failed')}（${error?.code ?? 'unknown'}）：${messageOf(error)}`;
                  if (typeof menus.notify === 'function') {
                    try {
                      menus.notify(message, false);
                      return;
                    } catch (notifyError) {
                      console.warn('[dsh-discuss] notify failed:', notifyError);
                    }
                  }
                  throw error;
                }),
              }],
            });
            ctx.effect(() => dispose, 'dsh-discuss: session menu action');
            return;
          } catch (error) {
            console.warn('[dsh-discuss] contextMenus.register failed, falling back to slot:', error);
          }
        }

        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.menu.item',
          id: 'discuss.open',
          order: 350,
          locale: NS,
        }, DiscussRow));
      },
    };
  },
});
