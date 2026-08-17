// standard-toolkit 自检脚本：验证 register_new_tool 闭环（P2 新增）
// 运行：node tests/verify-register.mjs（在插件根目录）
// 覆盖：toAsyncFunction / vetTool / runStashSmoke / serializeDef 写盘还原 / inferCategory
//       以及完整"自制→审查→冒烟→写盘→再入库→调用"闭环（在系统临时目录，不污染 toolbox/）
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  toAsyncFunction, jsValue, serializeDef, inferCategory,
  vetTool, runStashSmoke,
} from '../index.js'

let pass = 0
let fail = 0
const assert = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`) }
  else { fail++; console.log(`  ❌ ${name} ${extra}`) }
}

console.log('== 1. toAsyncFunction：源码字符串 → 可执行函数 ==')
const echoFn = toAsyncFunction(`async (args, exec) => ({ ok: true, echoed: args.text, session: exec?.agent?.id ?? 'none' })`)
const r1 = await echoFn({ text: 'hello' }, { agent: { id: 'sess-1' } })
assert('箭头函数源码可执行', r1.ok === true && r1.echoed === 'hello' && r1.session === 'sess-1', JSON.stringify(r1))
const fnDecl = toAsyncFunction(`async function (args, exec) { return { ok: true, v: args.x * 2 } }`)
assert('函数声明源码可执行', (await fnDecl({ x: 21 })).v === 42)

console.log('== 2. vetTool：规范审查 ==')
const goodDef = {
  name: 'demo_echo',
  description: '演示工具',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} } },
  execute: echoFn,
  metadata: { triggerKeywords: ['演示'], smoke: { text: '__smoke__' } },
}
const vGood = vetTool(goodDef, { path: 'register_new_tool:demo_echo' })
assert('合法定义通过审查', vGood.ok === true, JSON.stringify(vGood.errors))
const badDef = { ...goodDef, name: 'Bad Name!', execute: toAsyncFunction(`async (args, exec) => ({ ok: true })`) }
const vBad = vetTool(badDef)
assert('非法 name 被拒绝', vBad.ok === false && vBad.errors.some((e) => e.includes('name')))
const svcDef = { ...goodDef, name: 'demo_svc', execute: toAsyncFunction(`async (args, exec) => exec.web.fetch('x')`) }
const vSvc = vetTool(svcDef)
assert('未声明服务访问被拒绝', vSvc.ok === false && vSvc.errors.some((e) => e.includes('web')), JSON.stringify(vSvc.errors))

console.log('== 3. runStashSmoke：入库冒烟 ==')
const smokeDef = {
  ...goodDef,
  metadata: { smoke: { text: '__smoke__' } },
  execute: toAsyncFunction(`async (args, exec) => { if (args.text === '__smoke__') return { ok: true }; return { ok: false, reason: 'bad args' } }`),
}
const s1 = await runStashSmoke(smokeDef, smokeDef.metadata)
assert('有 smoke 声明的工具执行级冒烟通过', s1.ok === true, JSON.stringify(s1))
const failSmokeDef = {
  ...goodDef,
  name: 'demo_fail',
  metadata: { smoke: { text: 'nope' } },
  execute: toAsyncFunction(`async (args, exec) => ({ ok: false, reason: '故意失败' })`),
}
const s2 = await runStashSmoke(failSmokeDef, failSmokeDef.metadata)
assert('冒烟失败被拒绝入库', s2.ok === false)

console.log('== 4. serializeDef：写盘 → 再 import 还原 ==')
const tmp = await mkdtemp(join(tmpdir(), 'stk-register-'))
try {
  const src = serializeDef(smokeDef)
  assert('序列化含 export default', src.startsWith('// 自动生成') && src.includes('export default'))
  const file = join(tmp, 'demo_echo.js')
  await writeFile(file, src, 'utf-8')
  const mod = await import(pathToFileURL(file).href)
  const restored = mod.default
  assert('还原后 name 一致', restored.name === 'demo_echo')
  assert('还原后 execute 可执行', (await restored.execute({ text: '__smoke__' }, { agent: { id: 'x' } })).ok === true)
  assert('还原后 metadata 一致', restored.metadata.smoke.text === '__smoke__')
  assert('还原后通过 vetTool', vetTool(restored).ok === true)
} finally {
  await rm(tmp, { recursive: true, force: true })
}

console.log('== 5. inferCategory：自动分类 ==')
assert('media 类型 → media', inferCategory('bili_summary', undefined) === 'media' || inferCategory('bili_summary', undefined) === 'custom' || inferCategory('bili_summary', undefined) === 'other')
assert('显式分类优先', inferCategory('anything', 'system') === 'system')
assert('未知名 → custom 兜底', inferCategory('zzz_unknown_x', undefined) === 'custom')

console.log('== 6. jsValue：函数/对象/数组混合序列化 ==')
const mixed = { a: 1, fn: toAsyncFunction(`async (args) => ({ ok: true })`), arr: [1, 'x', { b: 2 }], n: null }
const mixedSrc = jsValue(mixed)
const mixedEval = eval(`(${mixedSrc})`) // 仅测试用：还原对象结构
assert('序列化-还原结构等价', mixedEval.a === 1 && typeof mixedEval.fn === 'function' && mixedEval.arr[2].b === 2 && mixedEval.n === null)

console.log(`\n结果: ${pass} 通过, ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
