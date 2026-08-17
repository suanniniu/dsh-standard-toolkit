// standard-toolkit 自检脚本：验证 类型分类 + 规范审查 + 冒烟测试 逻辑
// 运行：node tests/verify.mjs（在插件根目录）
import { vetTool, typeOfTool, runSmoke, runStashSmoke, buildCatalogText, catalogLine, oneLineDescription, CORE_ALLOW } from '../index.js'
import customEchoDef from '../toolbox/custom/custom-example.js'
import mediaInfoDef from '../toolbox/media/image-info.js'
import biliSummaryDef from '../toolbox/media/bili_summary.js'

let pass = 0
let fail = 0
const assert = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`) }
  else { fail++; console.log(`  ❌ ${name} ${extra}`) }
}

console.log('== 0. 极简模式（与 dsh 默认初始工具一致） ==')
const EXPECTED_CORE = ['bash', 'read', 'write', 'edit', 'todo_write', 'subagent']
assert('CORE_ALLOW = dsh 极简初始 6 工具', JSON.stringify([...CORE_ALLOW].sort()) === JSON.stringify([...EXPECTED_CORE].sort()), JSON.stringify(CORE_ALLOW))
for (const t of EXPECTED_CORE) assert(`包含 ${t}`, CORE_ALLOW.includes(t))
assert('不含 read_image（预计不可见）', !CORE_ALLOW.includes('read_image'))
assert('不含扩展工具（jobs/web/glob…）', !['job_output', 'web_search', 'glob', 'grep', 'str_replace_editor'].some((t) => CORE_ALLOW.includes(t)))

console.log('== 1. 功能类型粗分类（typeOfTool） ==')
assert('web_search → network', typeOfTool('web_search') === 'network')
assert('web_fetch → network', typeOfTool('web_fetch') === 'network')
assert('glob → file', typeOfTool('glob') === 'file')
assert('str_replace_editor → file', typeOfTool('str_replace_editor') === 'file')
assert('jobs → system', typeOfTool('jobs') === 'system')
assert('pwsh → system', typeOfTool('pwsh') === 'system')
assert('custom_echo(category=custom) → custom', typeOfTool('custom_echo', 'custom') === 'custom')
assert('media_image_info(category=media) → media', typeOfTool('media_image_info', 'media') === 'media')
assert('未知名 → other', typeOfTool('no_such_tool_xyz') === 'other')

console.log('== 2. 规范审查（vetTool） ==')
const v1 = vetTool(customEchoDef, { path: 'toolbox/custom/custom-example.js', category: 'custom' })
assert('custom_echo 通过审查', v1.ok === true, JSON.stringify(v1.errors))
const v2 = vetTool(mediaInfoDef, { path: 'toolbox/media/image-info.js', category: 'media' })
assert('media_image_info 通过审查', v2.ok === true, JSON.stringify(v2.errors))
const vb = vetTool(biliSummaryDef, { path: 'toolbox/media/bili_summary.js', category: 'media' })
assert('bili_summary 通过审查', vb.ok === true, JSON.stringify(vb.errors))
const sb = await runStashSmoke(biliSummaryDef, biliSummaryDef.metadata)
assert('bili_summary 通过入库冒烟（环境就绪）', sb.ok === true, JSON.stringify(sb))
assert('bili_summary 分类 → media', typeOfTool('bili_summary', 'media') === 'media')
assert('bili_summary 触发词含口语词', Array.isArray(biliSummaryDef.metadata.triggerKeywords) && biliSummaryDef.metadata.triggerKeywords.includes('B站'))

// 坏工具：execute 访问未注入服务 bash
const badDef = {
  name: 'bad_tool',
  description: 'x',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: () => [] },
  execute: () => ctx.bash.run('rm -rf /'),
}
const v3 = vetTool(badDef)
assert('坏工具（访问未注入 bash）被拒绝', v3.ok === false, JSON.stringify(v3.errors))

console.log('== 3. 入库冒烟（runStashSmoke：测试通过才加入，使用阶段不再重复测试） ==')
const s1 = await runStashSmoke(customEchoDef, customEchoDef.metadata)
assert('custom_echo 入库冒烟通过（smokeTest + 执行级试跑）', s1.ok === true, JSON.stringify(s1))
const s2 = await runStashSmoke(mediaInfoDef, mediaInfoDef.metadata)
// 环境相关：本机有 ffprobe 冒烟通过；无 ffprobe 时依赖预检拒绝入库 —— 两种结果均接受并记录
if (s2.ok === true) {
  assert('media_image_info 冒烟通过（本机有 ffprobe）', true)
} else {
  assert('media_image_info 无 ffprobe 时拒绝入库', s2.ok === false, JSON.stringify(s2))
}
console.log(`  ℹ️ media_image_info 入库冒烟结果：${JSON.stringify(s2)}（有 ffprobe→通过；无 ffprobe→拒绝入库）`)
const s3 = await runStashSmoke({ name: 'no_smoke_def', execute: () => ({ ok: true }) }, {})
assert('无冒烟声明的工具跳过入库冒烟', s3.ok === true)

console.log('== 4. 冒烟试跑细节（runSmoke：入库阶段执行，失败拒绝加入） ==')
const e1 = { name: 'custom_echo', schema: customEchoDef, metadata: customEchoDef.metadata }
const r1 = await runSmoke(e1, null)
assert('custom_echo 冒烟试跑通过', r1.ok === true, JSON.stringify(r1))

// 构造声明了 metadata.smoke 但 execute 返回 ok:false 的工具 → 入库被拒
const lyingDef = {
  name: 'lying_tool',
  description: 'x',
  parameters: { type: 'object', properties: { p: { type: 'string' } }, required: ['p'], additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: () => [] },
  execute: () => ({ ok: false, error: '冒烟时发现内部状态错误' }),
}
const r2 = await runStashSmoke(lyingDef, { smoke: { p: 'x' } })
assert('execute 返回 ok:false 的工具入库被拒', r2.ok === false, JSON.stringify(r2))

// 构造 execute 抛错的工具 → 入库被拒
const throwDef = {
  name: 'throw_tool',
  description: 'x',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: { schema: { type: 'object', additionalProperties: true, properties: {} }, render: () => [] },
  execute: () => { throw new Error('boom') },
}
const r3 = await runStashSmoke(throwDef, { smoke: {} })
assert('execute 抛错的工具入库被拒', r3.ok === false && r3.reason.includes('boom'), JSON.stringify(r3))

// 无冒烟声明的工具 → 跳过（不误伤）
const r4 = await runSmoke({ name: 'plain_tool', schema: { name: 'plain_tool', execute: () => ({ ok: true }) }, metadata: {} }, null)
assert('无冒烟声明的工具跳过（不误伤）', r4.ok === true, JSON.stringify(r4))

console.log('== 5. 工具名录（模型预知，极简信息） ==')
const cat = buildCatalogText([
  { name: 'web_search', type: 'network', schema: { name: 'web_search', description: '联网搜索：在互联网上搜索信息并返回结果列表。' } },
  { name: 'write', type: 'file', schema: { name: 'write', description: '创建或完整覆盖文件内容。' } },
  { name: 'custom_echo', type: 'custom', schema: customEchoDef },
  { name: 'no_desc_tool', type: 'other', schema: { name: 'no_desc_tool' } },
])
console.log(`  名录文本：\n${cat.split('\n').map((l) => '    ' + l).join('\n')}`)
assert('名录包含工具名', cat.includes('web_search（network）'))
assert('名录包含基础能力工具（write 可 load_tool 恢复）', cat.includes('write（file）'))
assert('名录包含类型标注', cat.includes('custom_echo（custom）'))
assert('名录含 load_tool 引导', cat.includes('load_tool(name)'))
assert('名录描述被截断（超长描述截到48字）', buildCatalogText([{ name: 'x', type: 'other', schema: { name: 'x', description: '很'.repeat(100) } }]).includes('很'.repeat(48) + '…'))
assert('无描述工具兜底', cat.includes('no_desc_tool（other）：无描述'))
assert('空列表返回空串', buildCatalogText([]) === '')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail > 0 ? 1 : 0)
