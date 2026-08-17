// toolbox/custom/custom-example.js
// 分类：custom —— 用户自定义工具示例
// 功能：回显传入文本（可选 upper/lower 模式）并返回注册目标会话信息，
//       用于验证自定义工具的定义、注册、匹配与调用全链路。
// 结构说明：与其它分类工具完全同构（name/description/parameters/output/execute/metadata/check），
//       便于用户复制本文件作为自定义工具模板。
export default {
  // —— 引擎必填 ——
  name: 'custom_echo',
  description:
    '自定义工具示例：将传入文本按指定模式（upper/lower/plain）回显，并返回所在会话 id。' +
    '用于验证自定义工具定义与调用链路是否打通。',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '要回显的文本' },
      mode: { type: 'string', enum: ['upper', 'lower', 'plain'], description: '回显模式，默认 plain' },
    },
        required: ['text'],
additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        echoed: { type: 'string' },
        mode: { type: 'string' },
        sessionId: { type: 'string' },
        error: { type: 'string' },
      },
    },
    render(args, value) {
      if (!value.ok) return [{ type: 'text', text: `custom_echo 失败：${value.error ?? '未知错误'}` }]
      return [{ type: 'text', text: `[${value.mode}] ${value.echoed}（会话 ${value.sessionId}）` }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (!agent) throw new Error('custom_echo requires an owning agent session')
    const mode = args.mode ?? 'plain'
    const echoed =
      mode === 'upper' ? String(args.text).toUpperCase() : mode === 'lower' ? String(args.text).toLowerCase() : String(args.text)
    return { ok: true, echoed, mode, sessionId: agent.id || agent.session?.id || 'unknown' }
  },
  // —— 本插件扩展元数据 ——
  metadata: {
    triggerKeywords: ['自定义工具', '回显', 'echo'],
    strongKeywords: ['custom_echo'],
    dependencies: [],
    // 加载级冒烟：注册后用该参数真实调用 execute() 一次，ok:false/抛错则回滚不加载
    smoke: { text: '__stk_smoke__', mode: 'plain' },
  },
  // —— 入库级冒烟：收录前执行（无会话上下文，只做静态自检）——
  smokeTest() {
    return { ok: true, reason: undefined }
  },
  // —— 可选：加载前体检 ——
  check(ctx) {
    return { ok: true, reason: undefined }
  },
}
