/**
 * P245：总控窗每轮装配时的插件适配短提示。
 *
 * 按会话 cwd 最长前缀命中登记项目，读该项目 账本\插件适配.json，与包内 package.json 的
 * 版本 / 契约比对：只在总控窗（本会话等于项目账本 总控.sessionId）出字；提示保留关键字段并
 * 自带行动指令与最短步骤（含「未登记 ≠ 无需适配」和改规则/脚本先请用户确认的边界）；
 * 已登记且契约等于当前契约时返回空串（提示自动消失）；员工窗、商讨窗、普通窗一律空串。
 * 只读：不写项目文件、不写账本；读不到任何一处都静默回空串，不阻断装配。
 */

import { readSettings } from './index.js';
import {
  PROMPT_CONTEXT_FLAG,
  promptContextForWindow,
  windowPresetOf,
} from '../common/prompt-context.js';
import {
  adapterPromptText,
} from './plugin-contract.js';

export const ADAPTER_SECTION_NAME = 'command-deck:adapter';
export const ADAPTER_SECTION_ORDER = 9002;

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function contextOf(context, sessionId, cwd, headerPreset) {
  if (context !== null && typeof context === 'object' && context.__promptContext === PROMPT_CONTEXT_FLAG) {
    return context;
  }
  return promptContextForWindow({
    sessionId,
    cwd,
    headerPreset,
    registryFile: context?.registryFile,
    settingsFile: context?.settingsPaths?.file,
    settingsLogFile: context?.settingsPaths?.log,
    settingsReader: readSettings,
  });
}

/**
 * 一扇窗这一刻该出的适配短提示（每轮现算，纯读）。
 * 不是总控、未命中项目、插件契约读不到、项目已登记到当前契约 → 空串。
 * @param context {{registryFile:string}} 或 PromptContext
 * @param sessionId 本会话 id
 * @param cwd 本会话工作目录
 * @param headerPreset 会话头 agentPreset（可缺）
 */
export function adapterSectionFor(context, sessionId, cwd, headerPreset = '') {
  try {
    const session = nonEmpty(sessionId);
    if (session === '') return '';
    const ctx = contextOf(context, session, cwd, nonEmpty(headerPreset));
    if (ctx.identityGap() !== null) return '';
    const identity = ctx.identity();
    if (identity.role !== 'orchestrator') return '';
    const pluginSnap = ctx.pluginContract();
    if (pluginSnap.status !== 'ok' || pluginSnap.value?.ok !== true) return '';
    const adapterSnap = ctx.adapterRecord();
    return adapterPromptText({
      plugin: pluginSnap.value,
      adapter: adapterSnap.value ?? { exists: false, valid: false, registered: false, reason: 'missing' },
      adapterFile: adapterSnap.path,
    });
  } catch {
    return '';
  }
}

function registerForAgent(agent, context, pluginCtx) {
  if (agent === null || typeof agent !== 'object') return;
  const sessionId = nonEmpty(agent.session?.id);
  if (sessionId === '') return;
  const cwd = nonEmpty(agent.session?.header?.cwd);
  const agentCtx = agent.ctx;
  if (agentCtx === null || typeof agentCtx !== 'object' || typeof agentCtx.inject !== 'function') return;
  try {
    agentCtx.inject(['systemPrompt'], (promptCtx) => {
      if (promptCtx === null || typeof promptCtx !== 'object' || promptCtx.systemPrompt === null
        || typeof promptCtx.systemPrompt !== 'object' || typeof promptCtx.systemPrompt.section !== 'function'
        || typeof promptCtx.effect !== 'function') return;
      try {
        promptCtx.effect(function* commandDeckAdapterSection() {
          yield promptCtx.systemPrompt.section({
            name: ADAPTER_SECTION_NAME,
            order: ADAPTER_SECTION_ORDER,
            interpolate: false,
            text: () => adapterSectionFor(context, sessionId, cwd, windowPresetOf(agent, pluginCtx, sessionId)),
          });
        }, 'dsh-input-switch: 插件适配系统提示段');
      } catch {
        // 注册失败只影响这一段：宿主其余提示段与插件功能照常
      }
    });
  } catch {
    // inject 抛错（服务不可用、作用域已销毁）同样只跳过这一段
  }
}

/**
 * 插件装载处调一次：监听 agent/created，对每扇窗注册适配提示段（只有总控有文字）。
 * @param ctx 插件上下文（要有 on）
 * @param context {{registryFile:string}}
 * @returns () => void
 */
export function registerAdapterSection(ctx, context) {
  try {
    if (ctx === null || typeof ctx !== 'object' || typeof ctx.on !== 'function') return () => {};
    const dispose = ctx.on('agent/created', (payload) => {
      try {
        registerForAgent(payload?.agent, context ?? {}, ctx);
      } catch {
        // 单扇窗注册失败不拖累其它窗
      }
    });
    return typeof dispose === 'function' ? dispose : () => {};
  } catch {
    return () => {};
  }
}
