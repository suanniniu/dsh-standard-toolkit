// hooks/match.js —— pre-step 工具匹配判定
// 职责：输入“用户文本 + 候选工具列表”，按 metadata.triggerKeywords / strongKeywords 规则
//       输出命中的工具名（供 index.js 的 tryRegister 复用）。
// 规则（勘察纪要 B2）：
//   - strongKeywords：命中 ≥1 即触发（优先级最高）
//   - triggerKeywords：命中 ≥2 触发
// 纯逻辑、无副作用；工厂函数由 index.js 在 apply 时实例化并注册到 agent/pre-step。

/**
 * 从候选工具列表按关键词规则匹配用户文本。
 * @param {string} text 用户文本（原始文本，内部做小写归一）
 * @param {Array<{name: string, metadata?: {triggerKeywords?: string[], strongKeywords?: string[]}}>} candidates 候选工具（含 metadata）
 * @returns {string[]} 命中工具名数组，按 strong 优先、命中数降序；无命中返回 []
 */
export function matchTool(text, candidates) {
  const input = String(text ?? '')
  if (!input || !Array.isArray(candidates) || candidates.length === 0) return []

  const hits = []
  for (const tool of candidates) {
    if (!tool || typeof tool.name !== 'string') continue
    const md = tool.metadata
    if (!md) continue

    const strong = (Array.isArray(md.strongKeywords) ? md.strongKeywords : [])
      .filter((k) => typeof k === 'string' && k && input.toLowerCase().includes(k.toLowerCase()))
    if (strong.length >= 1) {
      hits.push({ name: tool.name, score: 100 + strong.length, kind: 'strong' })
      continue
    }

    const trig = (Array.isArray(md.triggerKeywords) ? md.triggerKeywords : [])
      .filter((k) => typeof k === 'string' && k && input.toLowerCase().includes(k.toLowerCase()))
    if (trig.length >= 2) {
      hits.push({ name: tool.name, score: trig.length, kind: 'trigger' })
    }
  }

  hits.sort((a, b) => b.score - a.score)
  return hits.map((h) => h.name)
}

// 从 pre-step 消息对象中尽力提取用户文本（S2 未定消息结构，做防御式提取）
export function extractUserText(msg) {
  if (!msg) return ''
  if (typeof msg.text === 'string') return msg.text
  if (typeof msg.content === 'string') return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((c) => (typeof c === 'string' ? c : c && typeof c.text === 'string' ? c.text : ''))
      .join(' ')
      .trim()
  }
  return ''
}

// 从 deps.stash 提取候选工具列表（兼容 C 节约定 stash: Map<`${name}@v1`, { schema, executor, metadata }>）
export function candidatesFromStash(stash) {
  const out = []
  if (!stash || typeof stash.values !== 'function') return out
  for (const v of stash.values()) {
    if (!v) continue
    // 兼容两种存法：{ schema:{name}, metadata } 或直接 { name, metadata }
    const name = typeof v.name === 'string' ? v.name : v.schema && typeof v.schema.name === 'string' ? v.schema.name : null
    if (!name) continue
    out.push({ name, metadata: v.metadata || {} })
  }
  return out
}

/**
 * 工厂：订阅 agent/pre-step，命中则调用 deps.tryRegister(name)。
 * @param {import('cordis').Context} ctx
 * @param {{ tryRegister?: (name: string) => unknown, stash?: Map<string, any>, logger?: any }} deps
 * @returns {() => void} disposer
 */
export default function createMatchHook(ctx, deps) {
  if (!ctx || typeof ctx.on !== 'function') {
    throw new Error('match hook requires a cordis ctx')
  }

  const onPreStep = (payload, next) => {
    try {
      const messages = payload && Array.isArray(payload.messages) ? payload.messages : []
      const last = messages[messages.length - 1]
      const text = extractUserText(last)
      if (text) {
        const candidates = deps && deps.stash ? candidatesFromStash(deps.stash) : []
        const names = matchTool(text, candidates)
        if (names.length > 0 && deps && typeof deps.tryRegister === 'function') {
          for (const name of names) {
            try {
              deps.tryRegister(name)
            } catch (e) {
              if (deps.logger && typeof deps.logger.warn === 'function') {
                deps.logger.warn(`[standard-toolkit] tryRegister(${name}) failed: ${e instanceof Error ? e.message : e}`)
              }
            }
          }
        }
      }
    } catch (e) {
      if (deps && deps.logger && typeof deps.logger.warn === 'function') {
        deps.logger.warn(`[standard-toolkit] pre-step match error: ${e instanceof Error ? e.stack || e.message : e}`)
      }
    }
    // waterfall 协议：必须继续
    return typeof next === 'function' ? next() : undefined
  }

  const off = ctx.on('agent/pre-step', onPreStep)
  return () => {
    if (typeof off === 'function') off()
  }
}
