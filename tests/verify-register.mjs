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
  vetTool, runStashSmoke, normalizeParameters, deriveSnakeName, scaffoldFromIntent,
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
assert('calculator 归类有效', inferCategory('calculator', undefined) === 'custom')
assert('显式分类优先', inferCategory('anything', 'system') === 'system')
assert('未知名 → custom 兜底', inferCategory('zzz_unknown_x', undefined) === 'custom')

console.log('== 6. jsValue：函数/对象/数组混合序列化 ==')
const mixed = { a: 1, fn: toAsyncFunction(`async (args) => ({ ok: true })`), arr: [1, 'x', { b: 2 }], n: null }
const mixedSrc = jsValue(mixed)
const mixedEval = eval(`(${mixedSrc})`) // 仅测试用：还原对象结构
assert('序列化-还原结构等价', mixedEval.a === 1 && typeof mixedEval.fn === 'function' && mixedEval.arr[2].b === 2 && mixedEval.n === null)

console.log('== 7. normalizeParameters：兼容官方扁平形式 ==')
const flat = normalizeParameters({ msg: { type: 'string', description: '内容' }, n: { type: 'number', required: true } })
assert('扁平形式被归一化为规范 JSON Schema', flat.normalized === true && flat.params.type === 'object' && flat.params.properties.msg.type === 'string')
assert('属性级 required 提取到顶层', flat.params.required.includes('n') && !('required' in flat.params.properties.n))
const canonical = normalizeParameters({ type: 'object', properties: { a: { type: 'string' } }, required: ['a'] })
assert('权威形式原样通过（normalized=false）', canonical.normalized === false && canonical.params.properties.a.type === 'string')
assert('空参数原样通过', normalizeParameters(undefined).normalized === false)

console.log('== 8. scaffoldFromIntent + deriveSnakeName：intent 骨架 ==')
const sc = scaffoldFromIntent('计算两个日期相隔天数', {})
assert('intent 骨架 name 非空且 snake_case', /^[a-z][a-z0-9_]*$/.test(sc.name), sc.name)
assert('intent 骨架 description = intent', sc.description.includes('计算两个日期'))
const scVet = vetTool({ ...sc, execute: toAsyncFunction(sc.execute), metadata: {} }, { registerNew: true })
assert('intent 骨架（execute 解析后）能过 register 路径 vetTool', scVet.ok === true, JSON.stringify(scVet.errors))
assert('ascii intent 派生可读名', deriveSnakeName('add two numbers') === 'add_two_numbers')
assert('骨架 execute stub 可直接执行', (await toAsyncFunction(sc.execute)({ ok: true }, {})).ok === true)

console.log('== 9. vetTool：结构化 feedback + 新拦截 ==')
const fbDef = {
  name: 'bad_name!',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} } },
  execute: toAsyncFunction(`async (args, exec) => ({ ok: true })`),
}
const fb = vetTool(fbDef, { registerNew: true })
assert('失败返回 feedback 数组', Array.isArray(fb.feedback) && fb.feedback.length > 0)
assert('feedback 项含 severity/code/field/message/hint', fb.feedback.every((f) => f.severity && f.code && f.field && f.message && Object.prototype.hasOwnProperty.call(f, 'hint')))
assert('bad-name 有对应 feedback code', fb.feedback.some((f) => f.code === 'bad-name'))
const dangerDef = { ...fbDef, name: 'ok_name', execute: toAsyncFunction(`async (args) => eval('1+1')`) }
assert('LLM 自制路径危险全局 eval 被 error 拒绝', vetTool(dangerDef, { registerNew: true }).ok === false)
assert('维护者路径危险全局仅 warning（ok 保留）', vetTool({ ...dangerDef, execute: toAsyncFunction(`async (args) => ({ ok: true })`), metadata: {} }).ok === true)
const flatDef = { ...fbDef, name: 'flat_def', parameters: { p: { type: 'string' } } }
assert('扁平 parameters 归一化并给 warning', vetTool(flatDef, { registerNew: true }).warnings.some((w) => w.includes('归一化')))
assert('触发词过泛给 warning', vetTool({ ...fbDef, name: 'tk_ok', metadata: { triggerKeywords: ['算'] } }, { registerNew: true }).warnings.some((w) => w.includes('过泛')))

console.log(`\n结果: ${pass} 通过, ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
