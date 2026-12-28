/**
 * 预设级工具闸：在选中本预设的会话里屏蔽指定的宿主级工具。
 *
 * 为什么需要它：派活、交接与流程事件等宿主级工具由本包顶层的宿主行注册进**全局**
 * tools 注册表，预设只能声明自己的子插件，声明不了「不要某个宿主级工具」。DSH 为此提供了作用于
 * 作用域的 `ctx.tools.restrict({ deny })`：预设子树挂在自己的 scope 下，选中该预设的 Agent 以它
 * 为父作用域，于是这里登记的屏蔽只对本预设生效，`standard` 与其他预设不受影响。
 *
 * 为什么不能「挂载时调一次 restrict」：宿主 `ToolsService.restrict()` 拿**调用那一刻**的全局工具
 * 名做校验，名单里只要有一个还没注册的名字就整单抛错（`dsh-tools/src/index.ts` 的
 * `const known = this.view(scope).restrictableNames` 与 `unknown.length > 0` 分支），一条屏蔽都
 * 不登记。而预设子树与注册这些宿主工具的宿主行在启动时是**并行**挂载的
 * （`cordis-plugin-loader/src/config/group.ts` 的 `Promise.all`），谁先跑到没有保证。旧实现
 * 一次性递交整批、整段 try/catch 只留一行 console.warn：只要一个名字晚到，闸就整单空转，
 * 还把原因咽在进程 stderr 里（桌面端由 VBS 静默启动，stderr 没有落点）。
 *
 * 现在的做法：
 * 1. 逐个名字登记屏蔽——一个名字不在不影响其余工具；
 * 2. 没登上的名字留在 pending 里，宿主每次 `tools/change` 再试一次，直到登齐；
 * 3. 每次状态变化把「全局工具数 / 各名字状态 / restrict 结果原文」追加到落盘诊断，重启后一眼
 *    看出卡在哪；诊断写失败只吞自己，绝不影响预设挂载。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'preset-deny-tools'

/** 只在 tools 服务就绪后挂载。 */
export const inject = ['tools']

/**
 * 宿主数据目录：DSH_HOME 优先，缺省 <用户目录>/.dsh-new。
 * 与根 cordis.patch.yml 的 logFile 同一口径（P111）：源码自己现算，同步只复制、不改语义。
 */
function dshHome() {
  const configured = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return configured === '' ? join(homedir(), '.dsh-new') : configured
}

/** 诊断文件默认落点：<DSH_HOME>\logs\preset-deny-tools.log；config.logFile 可覆盖（单测用它换临时目录）。 */
export const DEFAULT_LOG_FILE = join(dshHome(), 'logs', 'preset-deny-tools.log')

/** restrict 报「名字还不认识」时不必永久放弃：等宿主再注册一次就重试。 */
function isUnknownNameError(message) {
  return /names unknown global tool|unknown global tool/.test(message)
}

/** 把任意异常压成一行原文。 */
function errorText(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

/**
 * 追加一行 JSON 诊断；任何失败都只吞掉自己。
 * @param file 诊断文件绝对路径。
 * @param fields 这一行的字段。
 */
function appendDiagnostic(file, fields) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...fields })}\n`)
  } catch {
    // 落盘诊断是辅助手段：写不进去不影响闸与预设。
  }
}

/**
 * 读已注册工具的名字；可指定作用域键（不传即全局视图）。
 * 宿主 0.3.0-rc.5 的公开读取口是 getAll(scope?)；definitions() 已不存在。
 * 读不到时返回空名单并带出原因：只影响诊断读数，显式 deny 照旧逐个登记。
 */
function readToolNames(tools, scope) {
  if (typeof tools?.getAll !== 'function') {
    return { names: [], error: 'getAll unavailable' }
  }
  try {
    const listed = tools.getAll(scope)
    if (!Array.isArray(listed)) {
      return { names: [], error: 'getAll returned non-array' }
    }
    return {
      names: listed.map(item => item?.name).filter(name => typeof name === 'string'),
      error: null,
    }
  } catch (error) {
    return { names: [], error: errorText(error) }
  }
}

/**
 * 找本上下文的预设作用域键。
 *
 * 宿主没给插件公开读取作用域键的 API，这里只沿上下文原型链找宿主自己写下的
 * `Symbol('dsh.scope')`；找不到就返回 undefined，诊断退化成只记全局数，绝不影响登记。
 */
const SCOPE_KEY_DESCRIPTION = 'dsh.scope'

function scopeKeyOf(ctx) {
  try {
    for (let cursor = ctx; cursor; cursor = Object.getPrototypeOf(cursor)) {
      for (const symbol of Object.getOwnPropertySymbols(cursor)) {
        if (symbol.description === SCOPE_KEY_DESCRIPTION) return cursor[symbol]
      }
    }
  } catch {
    // 读不到作用域只影响诊断的精度。
  }
  return undefined
}

/**
 * 登记本预设作用域的工具屏蔽，并在宿主工具晚到时补齐。
 * @param ctx 预设作用域的上下文。
 * @param config 行配置：`{ deny?: string[], logFile?: string }`。
 * @returns 撤销本次登记（含监听器）的函数。
 */
export function apply(ctx, config = {}) {
  const deny = Array.isArray(config?.deny)
    ? [...new Set(
        config.deny
          .filter(item => typeof item === 'string')
          .map(item => item.trim())
          .filter(item => item !== ''),
      )]
    : []
  if (deny.length === 0) return undefined

  const logFile = typeof config?.logFile === 'string' && config.logFile.trim() !== ''
    ? config.logFile.trim()
    : DEFAULT_LOG_FILE

  const pending = new Set(deny)
  const restricted = new Set()
  const failures = new Map()
  const disposers = []
  let unsupported = false
  let scheduled = false
  let lastKey = ''
  let lastReadWarning = ''

  /** 读不到工具表时留一行可读告警（同一原因只告一次），不影响显式 deny 登记。 */
  const warnReadFailure = (globalError, scopeError) => {
    if (globalError === null && scopeError === null) return
    const signature = `${globalError ?? ''}|${scopeError ?? ''}`
    if (signature === lastReadWarning) return
    lastReadWarning = signature
    const text = `[preset-deny-tools] 读不到工具表，诊断读数降级：global=${globalError ?? 'ok'} scope=${scopeError ?? 'ok'}；显式 deny 仍按配置逐名字登记。`
    try {
      if (typeof ctx?.logger?.warn === 'function') ctx.logger.warn(text)
      else console.warn(text)
    } catch {
      // 告警写不出去也不影响闸。
    }
  }

  /** 写一行诊断；同一状态不重复刷屏。 */
  const report = (trigger) => {
    const scope = scopeKeyOf(ctx)
    const globalRead = readToolNames(ctx.tools)
    const scopedRead = scope === undefined ? null : readToolNames(ctx.tools, scope)
    const names = globalRead.names
    const scopedVisible = scopedRead === null || scopedRead.error !== null ? null : scopedRead.names.length
    const known = new Set(names)
    const trio = {}
    for (const name of deny) {
      if (restricted.has(name)) trio[name] = 'restricted'
      else if (failures.has(name)) trio[name] = `failed: ${failures.get(name)}`
      else if (known.has(name)) trio[name] = 'known-not-restricted'
      else trio[name] = 'not-registered'
    }
    const readError = {}
    if (globalRead.error !== null) readError.global = globalRead.error
    if (scopedRead !== null && scopedRead.error !== null) readError.scope = scopedRead.error
    const fields = {
      event: trigger,
      scope: scope === undefined ? 'unknown' : 'preset',
      // 全局已注册数：restrict 校验用的就是这张表。
      globalTools: names.length,
      // 本预设作用域此刻真正看得见的工具数（含还没被摘掉的工具）；读不到作用域时为 null。
      visibleTools: scopedVisible,
      // 作用域读不到时，再用「全局数 − 已摘除数」给一个可核对的推算值。
      visibleEstimate: scopedVisible === null ? Math.max(names.length - restricted.size, 0) : scopedVisible,
      ...(Object.keys(readError).length > 0 ? { readError } : {}),
      trio,
      restricted: [...restricted],
      pending: [...pending],
      unsupported,
    }
    const key = JSON.stringify(fields)
    if (key === lastKey) return
    lastKey = key
    warnReadFailure(globalRead.error, scopedRead === null ? null : scopedRead.error)
    appendDiagnostic(logFile, fields)
  }

  /** 试一轮：逐个 pending 名字登记，成功即移出 pending。 */
  const attempt = (trigger) => {
    if (unsupported) return
    let changed = false
    for (const name of [...pending]) {
      try {
        disposers.push(ctx.tools.restrict({ deny: [name] }))
        pending.delete(name)
        restricted.add(name)
        failures.delete(name)
        changed = true
      } catch (error) {
        const message = errorText(error)
        if (failures.get(name) !== message) changed = true
        failures.set(name, message)
        if (!isUnknownNameError(message)) {
          // 不是「名字还没到」而是宿主根本不支持这种登记：不再重试，但别让预设挂载失败。
          unsupported = true
          changed = true
          break
        }
      }
    }
    if (trigger === 'apply' || changed) report(trigger)
  }

  /** tools/change 可能连发多次：合并到下一轮微任务再试。 */
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      attempt('tools/change')
    })
  }

  attempt('apply')
  if (pending.size > 0 && !unsupported && typeof ctx.on === 'function') {
    ctx.on('tools/change', schedule)
  }

  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // 撤销失败不该影响预设卸载。
      }
    }
  }
}
