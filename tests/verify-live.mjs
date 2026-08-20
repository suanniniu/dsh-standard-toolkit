// verify-live.mjs —— 真机路径验证：挂载真实 standard-toolkit 插件，驱动真实 register_new_tool.execute
// 用法：node tests/verify-live.mjs （在插件根目录）
// 说明：用真实插件 apply + 忠实复刻 dsh agent.ctx 的工具表面（register/restrict/schemas/systemPrompt.section），
//       直接调用工具本体 execute，验证 v2.6 新能力（intent 骨架 / dryRun 试制 / 结构化 feedback /
//       扁平 parameters 归一化 / 危险全局拦截 / 命名冲突 / 真实落盘入库）。
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

let pass = 0
let fail = 0
const assert = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`) }
  else { fail++; console.log(`  ❌ ${name} ${extra}`) }
}

const base = new URL('../', import.meta.url) // F:/dsh-remote/runtime/standard-toolkit/
const TOOLBOX_CUSTOM = fileURLToPath(new URL('./toolbox/custom/', base))
const stk = await import(new URL('./index.js', base).href)

// —— 忠实复刻 dsh ctx / agent.ctx 表面（tools.register/restrict/schemas + systemPrompt.section）——
function makeLogger() {
  const noop = () => {}
  return { info: noop, warn: noop, error: noop, debug: noop }
}

function makeCtx() {
  const listeners = new Map()
  const ctx = {
    logger: makeLogger(),
    tools: {
      _schemas: [],
      schemas() { return [...this._schemas] },
      register(def) { this._schemas.push(def); return () => {} },
    },
    systemPrompt: {
      _sections: [],
      section(s) { this._sections.push(s); return () => {} },
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, [])
      listeners.get(ev).push(fn)
      return () => this.off(ev, fn)
    },
    off(ev, fn) {
      const arr = listeners.get(ev)
      if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1) }
    },
    emit(ev, payload) {
      for (const fn of listeners.get(ev) ?? []) {
        const r = fn(payload, () => undefined)
        if (r && typeof r.then === 'function') void r // 不 await，事件式
      }
    },
  }
  return ctx
}

function makeAgentCtx() {
  const registered = []
  const agentCtx = {
    tools: {
      register(def) { registered.push(def); return () => {} },
      restrict({ allow }) { this.allow = allow; return () => {} },
    },
    systemPrompt: {
      _sections: [],
      section(s) { this._sections.push(s); return () => {} },
    },
    _sections: [],
    _registered: registered,
  }
  return agentCtx
}

console.log('━'.repeat(64))
console.log('>> 1. 挂载真实插件 apply（mode=manual）\n')
const tmp = await mkdtemp(join(tmpdir(), 'stk-live-'))
try {
  const ctx = makeCtx()
  await stk.apply(ctx, { mode: 'manual' })

  // —— 模拟一个 agent 会话启动 ——
  const agentCtx = makeAgentCtx()
  const agent = { id: 'session-live-001', ctx: agentCtx }
  await new Promise((r) => setTimeout(r, 10))
  ctx.emit('agent/session-start', { agent })
  await new Promise((r) => setTimeout(r, 10))

  const rnt = agentCtx._registered.find((d) => d.name === 'register_new_tool')
  assert('register_new_tool 已注册到 agent ctx', !!rnt)
  if (!rnt) { process.exit(1) }
  assert('authoring 指引 section 已注入(agent 层)', agentCtx.systemPrompt._sections.some((s) => s.name === 'standard-toolkit:authoring'))
  assert('名录 section 已注入(agent 层)', agentCtx.systemPrompt._sections.some((s) => s.name === 'standard-toolkit:catalog'))
  const exec = { agent, bin: {} }

  console.log('\n>> 2. intent + dryRun：一句话意图自动生成骨架，不落盘')
  {
    const r = await rnt.execute({ intent: '计算两个日期相隔天数', dryRun: true }, exec)
    assert('intent+dryRun 返回 ok', r.ok === true, JSON.stringify(r))
    assert('dryRun=true 且未落盘', r.dryRun === true && r.registered === false)
    assert('返回 draft 草案', typeof r.draft === 'string' && r.draft.includes('export default'))
    assert('返回分类', r.category === 'custom')
    assert('分派到 custom 分类未写盘（无 path）', r.path === undefined)
  }

  console.log('\n>> 3. 危险全局（eval）在 register 路径被拒，返回结构化 feedback')
  {
    const r = await rnt.execute({
      name: 'evil_tool',
      execute: `async (args, exec) => { return { ok: eval('1+1') } }`,
      dryRun: true,
    }, exec)
    assert('危险全局被拒绝', r.ok === false, JSON.stringify(r))
    assert('feedback 含 dangerous-global', Array.isArray(r.feedback) && r.feedback.some((f) => f.code === 'dangerous-global'))
    const fb = r.feedback.find((f) => f.code === 'dangerous-global')
    assert('feedback 带修复提示 hint', typeof fb.hint === 'string' && fb.hint.length > 0)
    assert('失败也附 draft（dryRun）', typeof r.draft === 'string')
  }

  console.log('\n>> 4. 扁平 parameters 归一化（官方 defineTool 形式）通过 dryRun')
  {
    const r = await rnt.execute({
      name: 'adder_flat',
      parameters: { a: { type: 'number', description: '加①', required: true }, b: { type: 'number', description: '加②' } },
      execute: `async (args) => ({ ok: true, sum: Number(args.a) + Number(args.b) })`,
      smoke: { a: 1, b: 2 },
      dryRun: true,
    }, exec)
    assert('扁平参数 dryRun 通过', r.ok === true, JSON.stringify(r.reason ?? r))
    assert('归一化后 draft 为规范 JSON Schema（type:object）', r.draft.includes('"type": "object"') && r.draft.includes('"properties"'))
    assert('draft 含顶层 required', r.draft.includes('"required"') && r.draft.includes('"a"'))
  }

  console.log('\n>> 5. 正式落盘入库（去掉 dryRun）→ 写盘 + 入暂存区 + 注册')
  {
    const r = await rnt.execute({
      name: 'adder_live',
      description: '两个数相加',
      parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
      execute: `async (args) => { const s = Number(args.a) + Number(args.b); return { ok: true, sum: s, text: s } }`,
      smoke: { a: 1, b: 2 },
      triggerKeywords: ['加', '相加'],
      category: 'custom',
    }, exec)
    assert('正式入库返回 ok', r.ok === true, JSON.stringify(r))
    assert('已落盘（有 path）', typeof r.path === 'string' && r.path.endsWith('adder_live.js'))
    assert('已注册到当前会话', r.registered === true)
    assert('入分类 custom', r.category === 'custom')

    // 验证已注册的工具可被引擎（此处=agentCtx._registered）调用
    const regTool = agentCtx._registered.find((d) => d.name === 'adder_live')
    assert('adder_live 已注册到 agent ctx', !!regTool)
    const callRes = await regTool.execute({ a: 3, b: 4 }, { agent })
    assert('落盘工具可被调用（3+4=7）', callRes.ok === true && callRes.sum === 7, JSON.stringify(callRes))
  }

  console.log('\n>> 6. 命名冲突拦截')
  {
    const r = await rnt.execute({
      name: 'adder_live', // 上一步已入库
      execute: `async (args) => ({ ok: true })`,
    }, exec)
    assert('同名重入库被拒', r.ok === false && (r.reason || '').includes('已存在'), JSON.stringify(r))
  }

  console.log('\n>> 7. smoke 失败返回可修 feedback')
  {
    const r = await rnt.execute({
      name: 'smoke_breaks',
      execute: `async (args) => ({ ok: false, reason: '冒烟故意失败' })`,
      smoke: { x: 1 },
      dryRun: true,
    }, exec)
    assert('smoke 失败被拒', r.ok === false, JSON.stringify(r))
    assert('feedback 含 smoke-failed', (r.feedback ?? []).some((f) => f.code === 'smoke-failed'))
  }

  console.log('\n>> 8. execute 缺且无 intent → 报错提示')
  {
    const r = await rnt.execute({}, exec)
    assert('缺 execute 且无 intent 返回提示', r.ok === false && (r.reason || '').includes('intent'), JSON.stringify(r))
  }
} finally {
  // 清理真实落盘产物（adder_live.js），避免污染真实 toolbox/
  await rm(join(TOOLBOX_CUSTOM, 'adder_live.js'), { force: true })
  await rm(tmp, { recursive: true, force: true }).catch(() => {})
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
