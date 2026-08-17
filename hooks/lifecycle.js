// hooks/lifecycle.js —— 会话级生命周期钩子
// 职责：会话启动时初始化“会话已加载缓存”，会话销毁时清理该会话缓存并卸载
//       该会话动态注册的工具。onSessionStart / onSessionDisposed 为纯函数（无副作用），
//       工厂函数由 index.js 在 apply 时实例化：订阅 session/disposed，返回 disposer。

// 从 deps 取会话缓存容器（deps.stash 为插件级暂存区，这里在其下挂 sessions Map）
function sessionRegistry(deps) {
  if (!deps || !deps.stash) return null
  if (!deps.stash.sessions || !(deps.stash.sessions instanceof Map)) {
    deps.stash.sessions = new Map()
  }
  return deps.stash.sessions
}

/**
 * 会话启动钩子（纯函数）：初始化会话已加载缓存记录。
 * 由 index.js 在会话创建/恢复后调用（如 agents.create 返回后），或在首个 pre-step 前按需调用。
 * @param {object} deps { stash }
 * @param {{ id?: string }} session 会话对象（可缺省，默认 'default'）
 * @returns {{ registered: Set<Function>, attempted: Set<string> }} 该会话的缓存记录
 */
export function onSessionStart(deps, session) {
  const reg = sessionRegistry(deps)
  const id = session && (session.id || session.sessionId) ? (session.id || session.sessionId) : 'default'
  if (!reg) return { registered: new Set(), attempted: new Set() }
  if (!reg.has(id)) {
    reg.set(id, { registered: new Set(), attempted: new Set() })
  }
  return reg.get(id)
}

/**
 * 会话销毁钩子（纯函数）：清理会话已加载缓存，并执行该会话登记的工具卸载器。
 * @param {import('cordis').Context} ctx 用于日志（可选）
 * @param {object} deps { stash }
 * @param {{ id?: string }} session 被销毁的会话对象
 */
export function onSessionDisposed(ctx, deps, session) {
  const reg = sessionRegistry(deps)
  if (!reg) return
  const id = session && (session.id || session.sessionId) ? (session.id || session.sessionId) : 'default'
  const rec = reg.get(id)
  if (!rec) return
  for (const disposer of rec.registered) {
    try {
      disposer()
    } catch (e) {
      if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn(`[standard-toolkit] unregister tool for session ${id} failed: ${e instanceof Error ? e.message : e}`)
      }
    }
  }
  reg.delete(id)
}

/**
 * 工厂：订阅 session/disposed，会话销毁时清理缓存；返回 disposer（卸载监听）。
 * @param {import('cordis').Context} ctx
 * @param {{ stash?: Map<string, any>, logger?: any }} deps
 * @returns {() => void} disposer
 */
export default function createLifecycleHook(ctx, deps) {
  if (!ctx || typeof ctx.on !== 'function') {
    throw new Error('lifecycle hook requires a cordis ctx')
  }
  const off = ctx.on('session/disposed', (session) => {
    onSessionDisposed(ctx, deps, session)
  })
  return () => {
    if (typeof off === 'function') off()
  }
}
