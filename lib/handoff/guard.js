/**
 * 指挥守卫（交接侧薄壳，P48 清偿 G62）：判据只有一份，实现在 dsh-bridge\guard.js。
 *
 * 本文件不再自带任何判据、开关读写或首任登记，只把桥接侧那一份原样再导出；
 * handoff 的 index.js 仍从 './guard.js' 取 evaluateGuard / markInherited / controlFiles /
 * matchProject / readRegistry / takeCwd / takeSessionId，调用处一个字都不用改。
 *
 * 合并后的口径（与桥接侧逐条相同）：
 *   ⓪ 项目登记表不存在 / 坏掉 / 空 → not_registered
 *   ① 总开关关着 → 与桥接侧同一个码（只有总开关能给这一个）
 *   ③ cwd 不在任何已登记工程根下 → not_registered，文案与桥接侧同一句
 *   ④ 账本不存在 / 读不出来 → not_registered；账本里没有总控、或有总控而调用方不是它 → not_orchestrator
 *      （首任登记与它带来的几个码在交接侧已不存在；接管只走输入框开关）
 *   ⑤ handoff 的 confirm 必须逐字「交接」：缺参 → need_confirm，给错 → confirm_mismatch
 *
 * 为什么是相对路径：两个模块在本包内仍是兄弟目录（本文件在 lib\handoff，实现在 lib\dispatch），
 * 所以 ../dispatch/guard.js 直接找得到那一份实现，本包之外不依赖任何目录。
 * 交接锁语义（D29）在 index.js，不在守卫里。
 */

export * from '../dispatch/guard.js';
