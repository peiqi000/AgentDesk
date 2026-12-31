/**
 * P14 总控预设白名单闸：只放行 9 个精确名字的宿主全局工具。
 *
 * 为什么需要它：总控预设（preset-orchestrator）只保留总控需要的工具面。宿主全局行注册的
 * 浏览器、时间线、子代理、排期、present、skill、document、插件管理、MCP 等工具不在预设
 * plugins 里声明，预设自己的插件行管不到它们；这里用 `ctx.tools.restrict({ deny })` 摘除。
 *
 * 口径：
 * - 精确名字白名单，不做前缀匹配：恰好这 9 个名字可用
 *   （dispatch、handoff、dispatch_stage、accept_stage、goal_event、git_status、git_begin、
 *   git_accept、git_rollback），其余宿主全局工具一律摘除；未知/新出现的宿主工具默认摘。
 * - fail-closed：读不到全局工具表（getAll 缺失/抛错/非数组）时，对已知宿主全局工具静态名单
 *   里不在白名单内的名字逐个 restrict deny，并留诊断告警；表恢复后经 `tools/change` 补齐。
 * - 晚到/新出现的工具：每次 `tools/change` 合并到下一轮微任务重算一次；已摘过的不重复 restrict。
 * - 预设自带插件工具（read/write/edit/apply_patch/glob/grep/pwsh/read_image、job_*、todo_write、
 *   web_*、ask_user_question）不属于宿主全局工具，不进入摘除名单，保持可用。
 * - 诊断日志写 `<DSH_HOME>\logs\orchestrator-tools.log`（config.logFile 可覆盖）；写失败只吞自己，
 *   不影响预设挂载。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'orchestrator-tools'

/** 只在 tools 服务就绪后挂载。 */
export const inject = ['tools']

/** 精确名字白名单：9 个，不做前缀匹配，也不允许配置放宽。 */
export const ALLOWED_GLOBAL_TOOLS = Object.freeze([
  'dispatch',
  'handoff',
  'dispatch_stage',
  'accept_stage',
  'goal_event',
  'git_status',
  'git_begin',
  'git_accept',
  'git_rollback',
])

const ALLOWED_SET = new Set(ALLOWED_GLOBAL_TOOLS)

/**
 * 预设自带插件工具名：由本预设自己的插件行注册，不吃 restrict 的全局白名单。
 * getAll 返回它们时跳过，避免把作用域内工具误送 restrict 校验。
 */
export const PRESET_LOCAL_TOOLS = Object.freeze(new Set([
  'read',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'glob',
  'grep',
  'pwsh',
  'bash',
  'job_list',
  'job_output',
  'job_kill',
  'ask_user_question',
  'todo_write',
  'web_search',
  'web_fetch',
]))

/**
 * 读不到全局工具表时的静态 fail-closed 名单：已知宿主全局工具里不在白名单内的名字。
 * 只用于 getAll 不可用的兜底；表恢复后仍按 getAll 的全量名字取差集。
 */
export const FALLBACK_DENY_TOOLS = Object.freeze([
  'report_progress',
  'report_result',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
  'timeline_tasks',
  'timeline_tree',
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_eval',
  'browser_get_html',
  'browser_get_text',
  'browser_screenshot',
  'browser_wait',
  'browser_open',
  'browser_install',
  'browser_select',
  'browser_close',
  'subagent',
  'subagent_fork',
  'subagent_codex',
  'subagent_claude_code',
  'list_agents',
  'list_subagent_models',
  'send_message',
  'wait_agent',
  'schedule_create',
  'schedule_edit',
  'schedule_list',
  'schedule_view',
  'create_goal',
  'get_goal',
  'update_goal',
  'exit_plan_mode',
  'cordis_inspect',
  'plugin_manager',
  'present',
  'skill',
  'document_convert',
  'document_recalculate',
  'load_workspace_dependencies',
])

/** 宿主数据目录：DSH_HOME 优先，缺省 <用户目录>/.dsh-new（与 deny-tools 同一口径）。 */
function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured === '' ? join(homedir(), '.dsh-new') : configured
}

/** 诊断文件默认落点：<DSH_HOME>\logs\orchestrator-tools.log。 */
export const DEFAULT_LOG_FILE = join(dshHome(), 'logs', 'orchestrator-tools.log')

/** 精确名字判定：只认白名单里的 9 个名字，不按前缀、不改大小写。 */
export function isAllowedGlobalTool(toolName) {
  return typeof toolName === 'string' && ALLOWED_SET.has(toolName)
}

/** 预设自带工具不摘。 */
export function isPresetLocalTool(toolName) {
  return typeof toolName === 'string' && PRESET_LOCAL_TOOLS.has(toolName)
}

/** restrict 报「名字还不认识」时不必永久放弃：等宿主再注册一次就重试。 */
function isUnknownNameError(message) {
  return /names unknown global tool|unknown global tool/.test(message)
}

/** 把任意异常压成一行原文。 */
function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/** 追加一行 JSON 诊断；任何失败都只吞掉自己。 */
function appendDiagnostic(file, fields) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...fields })}\n`)
  } catch {
    // 落盘诊断是辅助手段：写不进去不影响闸与预设。
  }
}

/**
 * 读宿主全局工具名；取不到时带出原因，调用方走 fail-closed 静态名单。
 * 宿主新版本的公开读取口是 getAll()；返回值必须为数组。
 */
function readGlobalToolNames(tools) {
  if (typeof tools?.getAll !== 'function') {
    return { names: [], error: 'getAll unavailable' }
  }
  try {
    const listed = tools.getAll()
    if (!Array.isArray(listed)) {
      return { names: [], error: 'getAll returned non-array' }
    }
    return {
      names: listed.map(item => item?.name).filter(item => typeof item === 'string' && item !== ''),
      error: null,
    }
  } catch (error) {
    return { names: [], error: errorText(error) }
  }
}

/** 归一化配置：非法配置不崩，logFile 只认非空字符串，其余一律默认。 */
function logFileOf(config) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return DEFAULT_LOG_FILE
  const raw = config.logFile
  if (typeof raw !== 'string') return DEFAULT_LOG_FILE
  const trimmed = raw.trim()
  return trimmed === '' ? DEFAULT_LOG_FILE : trimmed
}

/**
 * 安装白名单闸。
 * @param ctx 预设作用域上下文（需要 tools；可选 logger / on）。
 * @param config patch 行配置：`{ logFile?: string }`；其他字段忽略、不能放宽白名单。
 * @returns 撤销本次闸（含监听器与 restrict 登记）的函数。
 */
export function apply(ctx, config = {}) {
  const logFile = logFileOf(config)
  const pending = new Set()
  const restricted = new Set()
  const failures = new Map()
  const disposers = []
  let unsupported = false
  let scheduled = false
  let lastKey = ''
  let lastWarnSignature = ''

  const warn = message => {
    try {
      if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(message)
      else console.warn(message)
    } catch {
      // 告警写不出去不影响闸。
    }
  }

  /** 写一行诊断；同一状态不重复刷屏。 */
  const report = (trigger, extra = {}) => {
    const fields = {
      event: trigger,
      allowed: [...ALLOWED_GLOBAL_TOOLS],
      restricted: [...restricted].sort(),
      pending: [...pending].sort(),
      failures: Object.fromEntries([...failures].sort(([a], [b]) => a.localeCompare(b))),
      unsupported,
      ...extra,
    }
    const key = JSON.stringify(fields)
    if (key === lastKey) return
    lastKey = key
    appendDiagnostic(logFile, fields)
  }

  /** 把名字加入 pending（跳过白名单、预设自带与已摘的）。 */
  const queue = names => {
    for (const raw of Array.isArray(names) ? names : []) {
      if (typeof raw !== 'string' || raw === '') continue
      if (isAllowedGlobalTool(raw) || isPresetLocalTool(raw) || restricted.has(raw)) continue
      pending.add(raw)
    }
  }

  /** 逐个 pending 名字登记 restrict deny；已摘过的跳过，名字未知的留在 pending 等 tools/change。 */
  const attempt = (trigger, extra = {}) => {
    if (unsupported) {
      report(trigger, extra)
      return
    }
    for (const toolName of [...pending]) {
      pending.delete(toolName)
      try {
        if (typeof ctx?.tools?.restrict !== 'function') {
          throw new Error('tools.restrict unavailable')
        }
        const dispose = ctx.tools.restrict({ deny: [toolName] })
        if (typeof dispose === 'function') disposers.push(dispose)
        restricted.add(toolName)
        failures.delete(toolName)
      } catch (error) {
        const message = errorText(error)
        failures.set(toolName, message)
        if (isUnknownNameError(message)) {
          // 名字还没注册：留在 pending，等下一次 tools/change 再试。
          pending.add(toolName)
        } else {
          // 宿主不支持这种登记或上下文无作用域：不再重试，但不让预设挂载失败。
          unsupported = true
          pending.add(toolName)
          warn(`[orchestrator-tools] restrict 登记失败（${trigger}）：${message}；已摘 ${restricted.size} 项，其余保持未摘并停止重试。`)
          break
        }
      }
    }
    report(trigger, extra)
  }

  /** 读全局工具表并排队；读不到走静态 fail-closed 名单。 */
  const evaluate = (trigger) => {
    const read = readGlobalToolNames(ctx?.tools)
    let extra = {}
    let names = []
    if (read.error === null) {
      names = read.names
      extra = { globalTools: names.length, mode: 'whitelist' }
    } else {
      names = [...FALLBACK_DENY_TOOLS]
      extra = { globalTools: 0, mode: 'fail-closed', readError: read.error }
      const signature = `${trigger}|${read.error}`
      if (lastWarnSignature !== signature) {
        lastWarnSignature = signature
        warn(`[orchestrator-tools] 读不到全局工具表（${read.error}），白名单无法按名判定；转为 fail-closed：对 ${FALLBACK_DENY_TOOLS.length} 项已知宿主全局工具逐个 restrict deny（只放行 9 个精确名字）。`)
      }
    }
    queue(names)
    attempt(trigger, extra)
  }

  /** tools/change 可能连发多次：合并到下一轮微任务再试。 */
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      evaluate('tools/change')
    })
  }

  evaluate('apply')

  let offChange = null
  if (typeof ctx?.on === 'function') {
    try {
      const off = ctx.on('tools/change', schedule)
      if (typeof off === 'function') offChange = off
    } catch {
      // 挂不上监听不影响本次已登记的摘除。
    }
  }

  return () => {
    if (typeof offChange === 'function') {
      try {
        offChange()
      } catch {
        // 撤销失败不该影响预设卸载。
      }
      offChange = null
    }
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 撤销失败不该影响预设卸载。
      }
    }
  }
}
