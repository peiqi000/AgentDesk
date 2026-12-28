/**
 * P292：运行结束的纯判断与跟踪（与验收引擎开关无关，无 I/O、无定时器、无宿主依赖）。
 *
 * 语义来自 P221/P222 影子引擎：只有 turn/end 的 completed 才是结束候选；
 * 只有 completed + agent idle + inbox 两队列为空 + 无待答问题/待审批 + 结束后无新活动，
 * 才是 normalEndCandidate。等待、异常、中止、未知原因都只记诊断，不判正常结束。
 */

/**
 * 只有 completed 是完成候选；error/aborted/interrupted/blocked/max-tokens/unknown 全部不是。
 * 兼容对象形态 { kind, error?, reason? } 与字符串 kind 两种入参。
 * @returns { candidate:boolean, code:string }
 */
export function classifyTurnEnd(reason) {
  let value = reason;
  if (typeof reason === 'string') value = { kind: reason };
  if (value === null || typeof value !== 'object' || typeof value.kind !== 'string') {
    return { candidate: false, code: 'reason_unknown' };
  }
  if (value.kind === 'completed') return { candidate: true, code: 'completed' };
  if (value.kind === 'error') {
    const error = value.error;
    const detail = (typeof error?.code === 'string' && error.code !== '')
      ? error.code
      : (typeof error?.failure?.code === 'string' && error.failure.code !== '' ? error.failure.code : 'UNKNOWN');
    return { candidate: false, code: `error:${detail}` };
  }
  if (value.kind === 'aborted') {
    const cause = typeof value.reason?.kind === 'string' ? value.reason.kind : 'unknown';
    return { candidate: false, code: `aborted:${cause}` };
  }
  if (value.kind === 'blocked' || value.kind === 'max-tokens' || value.kind === 'interrupted' || value.kind === 'forked') {
    return { candidate: false, code: value.kind };
  }
  return { candidate: false, code: `unknown:${value.kind}` };
}

function askQuestionName(name) {
  return /ask_user_question|user.?questions|ask/iu.test(String(name ?? ''));
}

function callIdOf(data) {
  if (typeof data?.callId === 'string') return data.callId;
  if (typeof data?.id === 'string') return data.id;
  return null;
}

function blankSession() {
  return {
    status: null,
    lastTurnEnd: null,
    lastTurnStartSeq: -1,
    lastEventSeq: -1,
    postEndActivity: false,
    pendingTools: new Set(),
    continuedQuestions: new Set(),
    pendingApprovals: new Set(),
  };
}

/**
 * 每会话的运行结束跟踪器。喂入归一化事件，输出统一状态：
 * phase / endCode / turnSeq / turnNo / waiting / inboxBusy / pending* / postEndActivity / lastTurnEnd / normalEndCandidate。
 */
export function createRunEndTracker() {
  const sessions = new Map();
  const ensure = (sessionId) => {
    let state = sessions.get(sessionId);
    if (state === undefined) {
      state = blankSession();
      sessions.set(sessionId, state);
    }
    return state;
  };

  function agentStatus(input = {}) {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
    const status = typeof input?.status === 'string' ? input.status : '';
    if (sessionId === '' || status === '') return null;
    const state = ensure(sessionId);
    state.status = status;
    return sessionId;
  }

  function sessionEvent(input = {}) {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
    if (sessionId === '' || typeof input?.type !== 'string') return null;
    const state = ensure(sessionId);
    const seq = typeof input.seq === 'number' ? input.seq : null;
    if (seq !== null && seq > state.lastEventSeq) state.lastEventSeq = seq;
    const data = input.data !== null && typeof input.data === 'object' ? input.data : {};
    if (input.type === 'turn/start') {
      if (seq !== null) state.lastTurnStartSeq = seq;
      return sessionId;
    }
    if (input.type === 'turn/end') {
      const reason = data.reason !== undefined ? data.reason : { kind: 'unknown' };
      state.lastTurnEnd = { seq, turn: data.turn ?? null, reason };
      state.postEndActivity = false;
      return sessionId;
    }
    // 以下事件发生在 turn 内；若出现在最后 completed 之后则是新消息/新活动。
    if (state.lastTurnEnd !== null && seq !== null && typeof state.lastTurnEnd.seq === 'number'
      && state.lastTurnEnd.seq !== null && seq > state.lastTurnEnd.seq && state.postEndActivity !== true) {
      state.postEndActivity = true;
    }
    const callId = callIdOf(data);
    if (input.type === 'tool/call') {
      const name = data.name ?? data.tool ?? data.toolName ?? '';
      if (callId !== null && askQuestionName(name)) state.pendingTools.add(callId);
    } else if (input.type === 'tool/result') {
      if (callId !== null && state.pendingTools.has(callId)) {
        state.pendingTools.delete(callId);
        let serialized = '';
        try { serialized = JSON.stringify(data); } catch { serialized = ''; }
        if (/"pending"\s*:\s*true/u.test(serialized)) state.continuedQuestions.add(callId);
      }
    } else if (input.type === 'approval/asked') {
      if (callId !== null) state.pendingApprovals.add(callId);
    } else if (input.type === 'approval/decided') {
      if (callId !== null) state.pendingApprovals.delete(callId);
    } else if (input.type === 'user/message') {
      const replyCall = data?.source?.callId;
      if (typeof replyCall === 'string') {
        state.continuedQuestions.delete(replyCall);
        state.pendingApprovals.delete(replyCall);
      }
    }
    return sessionId;
  }

  /**
   * 计算某一会话此刻的状态。agent 可选：活 Agent 的 status / inbox / pendingQuestions 字段优先。
   */
  function stateOf(input = {}) {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId : '';
    const agent = input?.agent !== null && typeof input?.agent === 'object' ? input.agent : null;
    const state = sessionId === '' ? null : (sessions.get(sessionId) ?? null);
    const status = agent !== null && typeof agent.status === 'string'
      ? agent.status
      : (state?.status ?? null);
    const inbox = agent?.inbox;
    let inboxBusy = null;
    if (inbox !== null && typeof inbox === 'object' && Array.isArray(inbox.nextTurn) && Array.isArray(inbox.nextStep)) {
      inboxBusy = inbox.nextTurn.length > 0 || inbox.nextStep.length > 0;
    }
    const pendingTools = state === null ? 0 : state.pendingTools.size;
    const continuedQuestions = state === null ? 0 : state.continuedQuestions.size;
    const pendingApprovals = state === null ? 0 : state.pendingApprovals.size;
    let agentQuestions = 0;
    if (agent !== null) {
      for (const key of ['pendingQuestions', 'questions', 'pendingUserQuestions']) {
        const value = agent[key];
        if (Array.isArray(value) && value.length > 0) agentQuestions += value.length;
      }
    }
    const pendingQuestions = pendingTools + continuedQuestions + agentQuestions;
    const waiting = { user: pendingQuestions > 0, approval: pendingApprovals > 0 };
    const lastTurnEnd = state?.lastTurnEnd ?? null;
    const cls = lastTurnEnd === null ? { candidate: false, code: null } : classifyTurnEnd(lastTurnEnd.reason);
    const postEndActivity = state?.postEndActivity === true;
    const turnSeq = lastTurnEnd !== null && typeof lastTurnEnd.seq === 'number' ? lastTurnEnd.seq : null;
    const turnNo = lastTurnEnd !== null && lastTurnEnd.turn !== undefined ? lastTurnEnd.turn : null;
    let phase = 'unknown';
    if (waiting.user) phase = 'waiting_user';
    else if (waiting.approval) phase = 'waiting_approval';
    else if (inboxBusy === true) phase = 'inbox_pending';
    else if (status === 'running') phase = 'running';
    else if (lastTurnEnd !== null) phase = 'ended';
    const normalEndCandidate = lastTurnEnd !== null
      && cls.candidate === true
      && status === 'idle'
      && inboxBusy === false
      && waiting.user !== true
      && waiting.approval !== true
      && postEndActivity !== true;
    return {
      sessionId,
      agentStatus: status,
      status,
      phase,
      endCode: lastTurnEnd === null ? null : cls.code,
      turnSeq,
      turnNo,
      turnStartSeq: state?.lastTurnStartSeq ?? -1,
      lastEventSeq: state?.lastEventSeq ?? -1,
      waiting,
      inboxBusy,
      pendingTools,
      pendingQuestions,
      pendingApprovals,
      postEndActivity,
      lastTurnEnd: lastTurnEnd === null ? null : {
        seq: turnSeq,
        turn: turnNo,
        reason: lastTurnEnd.reason,
        code: cls.code,
      },
      normalEndCandidate,
    };
  }

  return { agentStatus, sessionEvent, stateOf };
}
