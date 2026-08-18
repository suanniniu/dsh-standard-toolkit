// 闭环演示：模拟 register_new_tool 完整流程（在临时目录，不污染真实 toolbox/）
// 场景：会话A agent 自制工具 → 审查/冒烟 → 自动分类写盘 → 会话B 扫描入库 → 用户说话自动匹配 → 调用
// 运行：node tests/demo-closed-loop.mjs
import { mkdtemp, readdir, writeFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { vetTool, runStashSmoke, inferCategory, serializeDef, toAsyncFunction } from '../index.js'
import createMatchHook, { matchTool, candidatesFromStash } from '../hooks/match.js'

const tmp = await mkdtemp(join(tmpdir(), 'stk-demo-'))
console.log('━'.repeat(56))
console.log('【会话A】agent 自制工具（模拟 LLM 生成的 calculator 定义）\n')

// —— 1. agent "自制"的工具定义（execute 为 LLM 生成的源码字符串）——
const name = 'calculator'
const executeSrc = `
async (args, exec) => {
  // 演示版：通用计算器（a + b）
  const a = Number(args.a ?? 0)
  const b = Number(args.b ?? 0)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { ok: false, reason: '参数必须是数字: ' + JSON.stringify(args) }
  return { ok: true, a, b, result: a + b }
}`
const def = {
  name,
  description: '通用计算器：两数相加（演示用，真实版本支持四则运算/表达式求值）',
  parameters: {
    type: 'object',
    properties: {
      a: { type: 'number', description: '第一个数' },
      b: { type: 'number', description: '第二个数' },
    },
    required: ['a', 'b'],
    additionalProperties: false,
  },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} } },
  execute: toAsyncFunction(executeSrc),
  metadata: {
    // 触发词须贴近用户口语：说"算一下" → 命中 计算/算一下 ≥1 即可触发
    triggerKeywords: ['计算', '算一下', '加', '算术', '数学'],
    strongKeywords: ['calculator', 'calc'],
    dependencies: [],
    smoke: { a: 20, b: 22 },
  },
}

// —— 2. 验证（审核）：vetTool + runStashSmoke ——
const vet = vetTool(def, { path: `register_new_tool:${name}` })
console.log(`  [审核] 规范审查：${vet.ok ? '✅ 通过' : '❌ ' + vet.errors.join('; ')}`)
const smoke = await runStashSmoke(def, def.metadata)
console.log(`  [审核] 入库冒烟：${smoke.ok ? '✅ 通过' : '❌ ' + smoke.reason}`)

// —— 3. 自动分类 + 写盘（持久化到模拟 toolbox）——
const category = inferCategory(name, undefined)
const toolbox = join(tmp, 'toolbox')
const dir = join(toolbox, category)
await mkdir(dir, { recursive: true })
await writeFile(join(tmp, 'package.json'), '{"type":"module"}\n', 'utf-8') // 消除 ESM 警告
const filePath = join(dir, `${name}.js`)
await writeFile(filePath, serializeDef(def), 'utf-8')
console.log(`  [入库] 自动分类 → ${category}/，已写盘: ${filePath}`)

console.log('\n━'.repeat(56))
console.log('【会话B】下次会话：扫描入库 → 用户说话 → 自动匹配 → 调用\n')

// —— 4. 模拟 scanToolbox：扫描 toolbox/ 并验证入库 ——
const stash = new Map()
const byName = new Map()
const files = await readdir(dir)
for (const f of files.filter((x) => x.endsWith('.js'))) {
  const mod = await import(pathToFileURL(join(dir, f)).href)
  const d = mod.default
  const v = vetTool(d, { path: join(dir, f), category })
  if (!v.ok) { console.log(`  [扫描] ${d.name} 未通过审查，拒绝入库`); continue }
  const s = await runStashSmoke(d, d.metadata)
  if (!s.ok) { console.log(`  [扫描] ${d.name} 未通过冒烟，拒绝入库`); continue }
  stash.set(`${d.name}@v1`, { name: d.name, schema: d, metadata: d.metadata, category, type: category })
  byName.set(d.name, `${d.name}@v1`)
  console.log(`  [扫描] ${d.name} ✅ 入库（${category}）→ 下次会话随时可 load_tool`)
}

// —— 5. 用户说话 → pre-step 自动匹配（matchTool 规则：strong×1 或 trigger×2）——
const userSay = '帮我算一下 128 加 64 等于多少'
const candidates = candidatesFromStash(stash)
const hits = matchTool(userSay, candidates)
console.log(`  [匹配] 用户说：「${userSay}」`)
console.log(`  [匹配] 命中工具: ${hits.length ? hits.join(', ') : '无'} ${hits.length ? '✅ 自动加载' : '❌'}`)

// —— 6. 调用工具（模拟 tryRegister 后由模型调用）——
if (!hits.includes(name)) {
  console.error(`❌ 未命中 ${name}，闭环不成立`)
  process.exit(1)
}
{
  const entry = stash.get(byName.get(name))
  const result = await entry.schema.execute({ a: 128, b: 64 }, { agent: { id: 'session-B' } })
  console.log(`  [调用] ${name} 执行结果: ${JSON.stringify(result)}`)
}

await rm(tmp, { recursive: true, force: true })
console.log('\n✅ 闭环演示完成：自制 → 审核 → 入库 → 下次会话自动匹配 → 调用，全程无需人工干预')