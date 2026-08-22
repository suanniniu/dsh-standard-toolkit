// standard-toolkit/index.js —— dsh 标准工具插件（Standard ToolKit）插件本体（P1 核心逻辑）
//
// 职责（对应设计文档 v2.3-final 第 2/4/5/7 节 + 勘察纪要 A/C/E + spike 结论）：
//   1) 暂存区（stash）：启动时扫描 toolbox/<category>/*.js，按分类动态 import，工具定义只入暂存区不注册；
//   2) 雷达（globalIndex）：对全局工具注册表 ctx.tools.schemas() 做快照 + 监听 tools/change 增量 diff，
//      把全局预置扩展工具加入匹配索引（不入暂存区、不重复入库）；
//   3) 会话级 setup（白名单遮罩 + load_tool 元工具）：agent/session-start 挂点 + pre-step 幂等兜底，
//      用 agent.ctx.tools.restrict({ allow: 初始白名单 }) 遮罩 + 在 agent 层注册 load_tool；
//   4) pre-step 自动匹配（mode=auto）：候选 = 暂存区 ∪ 雷达 − 本会话已加载（attempted），命中即 tryRegister；
//   5) tryRegister 严格按设计文档第 4 节顺序：查定义 → 预检(check/依赖) → 分流注册/可见性 → 更新缓存 → 归一化返回。
//
// 复用 hooks/（卡5 产出，只读）：
//   - hooks/lifecycle.js：createLifecycleHook(ctx, { stash, logger }) —— 会话缓存清理 + 登记 disposer 执行
//   - hooks/match.js    ：extractUserText() / matchTool() 具名导出 —— 提取最后用户文本 + 关键词匹配
//
// 引擎运行时事实（主管确认，直接采用）：
//   - agent/pre-step payload 注入 agent（payload.agent 即 agent，含 id=sessionId、ctx=scoped context）；
//   - agent/session-start payload { agent, source } 是白名单遮罩 + load_tool 注册的最佳挂点（pre-step 兜底幂等）；
//   - session/disposed 会话结束即同步触发，payload = session 对象（session.id 与 agent.id 同一 SessionId）；
//   - restrict 必须挂 agent.ctx（全局 ctx 抛异常）；allow 名字必须属于当前全局层已注册名（restrictableNames）；
//   - restrict 是 AND 叠加，更新可见性必须 dispose 旧过滤器 → 注册新过滤器（单过滤器替换）；
//   - 空 {} 是 no-op 错误；run_code 不可出现在 allow。

import { readdir, mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

export const name = 'standard-toolkit'
export const inject = ['tools']

// —— 常量 ——
const ROOT = dirname(fileURLToPath(import.meta.url))
const TOOLBOX_DIR = join(ROOT, 'toolbox')
const FALLBACK_CATEGORIES = ['core', 'file', 'network', 'media', 'system', 'custom']
// 核心工具实际注册名（勘察纪要 E 节；read_image 预计不可见，勿放白名单）。
// 极简模式 = dsh 默认初始工具集（与 cordis.yml 不挂扩展工具时一致）：
//   bash（执行）、read/write/edit（fs 拆分，read_image 除外）、todo_write（列清单）、subagent（叫帮手）。
// 其余基础能力（jobs 后台任务等）与扩展工具一样，经「工具名录」披露，需要时 load_tool 按需恢复。
export const CORE_ALLOW = ['bash', 'read', 'write', 'edit', 'todo_write', 'subagent']
const STASH_VERSION = 'v1'
const STASH_KEY = (n) => `${n}@${STASH_VERSION}`

// ===================== 功能类型（粗分类，不细分） =====================
// 用途：按工具功能类型归类，便于“按类型放置/披露”。类型只做粗分：
// core/file/network/media/system/custom/other，不做多级细分。
const TYPE_BY_CATEGORY = {
  core: 'core',
  file: 'file',
  network: 'network',
  media: 'media',
  system: 'system',
  custom: 'custom',
}
// 雷达（全局预置扩展工具）没有目录分类，按工具名推断功能类型
const TYPE_BY_GLOBAL_NAME = {
  web_search: 'network',
  web_fetch: 'network',
  glob: 'file',
  grep: 'file',
  fs_search: 'file',
  str_replace_editor: 'file',
  jobs: 'system',
  job_output: 'system',
  pwsh: 'system',
  skill: 'other',
  goal: 'other',
}

/** 计算工具功能类型：目录分类优先，其次按名推断，兜底 other。 */
export function typeOfTool(name, category) {
  if (category && TYPE_BY_CATEGORY[category]) return TYPE_BY_CATEGORY[category]
  if (name && TYPE_BY_GLOBAL_NAME[name]) return TYPE_BY_GLOBAL_NAME[name]
  return 'other'
}

// ===================== 工具名录（模型预知用，极简信息） =====================
// 会话启动时注入系统提示 section：只披露“有哪些工具（名+类型+一句话）”，
// 不披露完整 schema（省 token、避免模型误选）。模型据此自主 load_tool 调取。
const CATALOG_DESC_MAX = 48 // 一句话描述截断长度

/** 从工具定义提取一句话描述（去换行、截断）。 */
export function oneLineDescription(def) {
  if (!def || typeof def.description !== 'string') return '无描述'
  const s = def.description.replace(/\s+/g, ' ').trim()
  return s.length > CATALOG_DESC_MAX ? s.slice(0, CATALOG_DESC_MAX) + '…' : s
}

/** 生成名录单行：`- 工具名（类型）：一句话`。entry = {name, type, schema?}。 */
export function catalogLine(entry) {
  const name = entry?.name ?? '?'
  const type = entry?.type ?? typeOfTool(name)
  return `- ${name}（${type}）：${oneLineDescription(entry?.schema ?? entry)}`
}

/** 生成名录文本（极简清单 + 使用说明）。entries: {name, type, schema}[] */
export function buildCatalogText(entries, { heading = true } = {}) {
  const lines = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && typeof e.name === 'string')
    .map(catalogLine)
  if (lines.length === 0) return ''
  const head = heading
    ? '[Standard ToolKit 工具名录] 以下工具（含基础能力与扩展工具）当前未加载；需要时调用 load_tool(name) 即可加载使用：'
    : ''
  return [head, ...lines].filter(Boolean).join('\n')
}

// ===================== 工具准入审查（Tool Vetting，v2.4 新增） =====================
// 目的：工具纳入插件系统前做规范性审查——缺字段/坏 schema/命名冲突/未注入服务访问
// 一律在入库时拦截（或显式声明放行），从机制上避免运行时崩溃（如 agent.ctx.web 无注入）。
// agent ctx 上安全可访问的属性/数据（非服务）。服务（web/fs/bash/jobs/sandbox/subprocess…）
// 在 agent scoped ctx 默认不可用（需插件级 inject 或作者显式声明）。
const AGENT_CTX_SAFE = new Set([
  'tools', 'workspace', 'baseDir', 'cwd', 'session', 'id', 'meta',
  'header', 'logger', 'config', 'opts',
])
// 已知服务名（agent ctx 上默认不可用，检测到即审查失败）
const KNOWN_SERVICES = new Set([
  'web', 'fs', 'bash', 'jobs', 'sandbox', 'subprocess', 'shell', 'llm',
  'credentials', 'spillStore', 'agents', 'skills', 'systemPrompt',
])

/**
 * 归一化 parameters 入参声明：兼容官方 defineTool 的「扁平形式」。
 * 扁平形式 = `{ 参数名: {type,description}, … }`（每个值是属性描述）；权威形式 = `{type:'object', properties, required}`。
 * 归一化仅产出规范形式（不改原对象）：类型/字段齐全时原样通过（normalized:false），扁平形式自动包一层（normalized:true）。
 * 属性级 `required:true`（官方约定）会提取到顶层 required 数组，并从属性描述中剥离。
 * @returns {{params: object, normalized: boolean}}
 */
export function normalizeParameters(params) {
  if (params && typeof params === 'object' && !Array.isArray(params) && params.type === 'object' && params.properties && typeof params.properties === 'object') {
    return { params, normalized: false }
  }
  if (params && typeof params === 'object' && !Array.isArray(params) && !('properties' in params)) {
    const props = {}
    const required = []
    let looksFlat = false
    for (const [k, v] of Object.entries(params)) {
      if (v && typeof v === 'object' && typeof v.type === 'string') {
        looksFlat = true
        const { required: req, ...rest } = v
        props[k] = rest
        if (req === true) required.push(k)
      } else {
        return { params, normalized: false } // 含未知结构 → 不强行归一化
      }
    }
    if (looksFlat) {
      const out = { type: 'object', properties: props, additionalProperties: false }
      if (required.length) out.required = required
      return { params: out, normalized: true }
    }
  }
  return { params, normalized: false }
}

/** 从意图文本派生 snake_case 工具名：含 ASCII 字母则清洗；纯中文/无字母回退为带时间戳的占位名。 */
export function deriveSnakeName(intent) {
  const s = String(intent || '').toLowerCase()
  const ascii = s.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  if (ascii) return ascii.slice(0, 40)
  return `stk_tool_${Date.now().toString(36)}`
}

/**
 * intent 骨架脚手架：给定一句话意图，产出一个「能过 vetTool 的最小可运行骨架」。
 * 目的：让模型从填格式的负担中解放，先拿骨架（dryRun）迭代成正式实现。
 * 缺省的 execute 为透传 stub（不访问任何服务，天然过审查）。
 * @returns {{name, description, parameters, output, execute: string}}
 */
export function scaffoldFromIntent(intent, provided = {}) {
  return {
    name: String(provided.name || '').trim() || deriveSnakeName(intent),
    description:
      String(provided.description || '').trim() ||
      (intent ? String(intent).trim() : `${provided.name || 'tool'}（register_new_tool 现场创建）`),
    parameters:
      provided.parameters && typeof provided.parameters === 'object'
        ? provided.parameters
        : { type: 'object', properties: {}, additionalProperties: false },
    output:
      provided.output && typeof provided.output === 'object'
        ? provided.output
        : { schema: { type: 'object', additionalProperties: true, properties: {} } },
    execute: provided.execute && typeof provided.execute === 'string' ? provided.execute : `async (args, exec) => ({ ok: true, ...(args || {}) })`,
  }
}

/**
 * 静态审查一个工具定义。
 * @param {object} def 工具定义（name/description/parameters/output/execute/metadata…）
 * @param {{path?: string, category?: string}} ctx0
 * @returns {{ok: boolean, errors: string[], warnings: string[], feedback: FeedbackItem[]}}
 *   其中 errors/warnings 为 messages 派生数组（向后兼容），feedback 为结构化可修建议：
 *   FeedbackItem = {severity, code, field, message, hint}。
 */
export function vetTool(def, ctx0 = {}) {
  const feedback = []
  const errors = []
  const warnings = []
  const where = ctx0.path ? ` ${ctx0.path}` : ` ${def?.name ?? '(anonymous)'}`
  // 累积一条反馈；message 带 [vet] 前缀（与旧 errors/warnings 文本一致，向后兼容）
  const add = (severity, code, field, message, hint = '') => {
    const item = { severity, code, field, message: `[vet${where}] ${message}`, hint }
    feedback.push(item)
    ;(severity === 'error' ? errors : warnings).push(item.message)
  }
  if (!def || typeof def !== 'object') {
    add('error', 'not-object', 'def', '定义不是对象')
    return { ok: false, errors, warnings, feedback }
  }
  // 1) 必填字段
  if (typeof def.name !== 'string' || !def.name.trim()) {
    add('error', 'missing-name', 'name', '缺少 name', 'name 须为字符串，如 days_between')
  } else if (!/^[a-z][a-z0-9_]*$/.test(def.name)) {
    add('error', 'bad-name', 'name', `name 非法（须 snake_case: ${def.name}）`, '只允许小写字母开头 + 小写字母/数字/下划线')
  }
  if (typeof def.description !== 'string' || !def.description.trim()) {
    add('warning', 'missing-desc', 'description', '缺少 description（自动匹配不可用）', '一句话描述会披露在名录、用于自动匹配')
  }
  // 2) parameters：先归一化扁平形式，再按规范 JSON Schema 检查
  if (!def.parameters || typeof def.parameters !== 'object') {
    add('error', 'missing-params', 'parameters', '缺少 parameters', '用 {type:"object",properties:{...},required:[...]} 声明入参')
  } else {
    const np = normalizeParameters(def.parameters)
    if (np.normalized) add('warning', 'flat-params', 'parameters', '扁平 parameters 已自动归一化为 {type:"object",properties,...}', '官方 defineTool 扁平入参形式可自动兼容')
    const params = np.params
    if (params.type !== 'object') add('warning', 'params-not-object', 'parameters', 'parameters.type 应为 object', '顶层 type 建议为 "object"')
    const props = params.properties ?? {}
    for (const [k, v] of Object.entries(props)) {
      if (v && typeof v === 'object' && 'required' in v) {
        add('error', 'prop-level-required', 'parameters', `参数 ${k} 属性级 required 非法（须移到顶层 required 数组）`, '把 required 从属性里拿出来，放顶层 required 数组')
        break
      }
    }
    if (params.required !== undefined) {
      if (!Array.isArray(params.required)) add('error', 'bad-required', 'parameters', 'required 必须是数组', 'required 顶层应为字符串数组')
      else for (const r of params.required) if (!(r in props)) add('error', 'unknown-required', 'parameters', `required 引用未知参数 ${r}`, 'required 里的名字必须出现在 properties 中')
    }
    const undesc = Object.entries(props).filter(([, v]) => v && typeof v === 'object' && typeof v !== 'function' && !v.description)
    if (undesc.length) add('warning', 'param-no-desc', 'parameters', `参数缺少 description：${undesc.map(([k]) => k).join(', ')}`, '给每个参数补 description，便于模型与名录理解')
  }
  if (!def.output || typeof def.output !== 'object') {
    add('error', 'missing-output', 'output', '缺少 output', 'output 至少要有 {schema:{...}}')
  }
  if (typeof def.execute !== 'function') {
    add('error', 'missing-execute', 'execute', '缺少 execute 函数', 'execute 须为 async (args, exec) => ({ ok, ... }) 函数')
  }
  // 3) 服务访问审查 + 危险全局拦截（P0 新增）
  if (typeof def.execute === 'function') {
    const src = def.execute.toString()
    const declared = Array.isArray(def.metadata?.injectedServices) ? def.metadata.injectedServices : []
    const found = new Set()
    const re = /(?:\w*\.ctx|agent\.ctx|ctx|exec)\.([A-Za-z_$][\w$]*)/g
    for (const m of src.matchAll(re)) {
      const prop = m[1]
      if (AGENT_CTX_SAFE.has(prop)) continue
      if (KNOWN_SERVICES.has(prop)) found.add(prop)
    }
    for (const svc of found) {
      if (declared.includes(svc)) add('warning', 'svc-declared', 'injectedServices', `访问服务 ${svc}（已声明 injectedServices，作者负责）`, '确保运行时该服务已 inject，否则会抛错')
      else add('error', 'svc-not-injected', 'injectedServices', `execute 访问未注入服务 ${svc}（agent ctx 默认不可用；须 metadata.injectedServices 显式声明）`, `在 metadata.injectedServices 显式声明 ${svc}，或改用对方便注入的服务`)
    }
    // 危险全局拦截：register_new_tool（LLM 自制、不可信）→ error 硬拦；扫描路径（维护者可信任带工具）→ warning 提示。
    const DANGEROUS_GLOB_RE = /\b(require|process|globalThis|child_process|spawnSync?|execSync?|eval|fetch|Function)\b/g
    const dglob = new Set()
    for (const m of src.matchAll(DANGEROUS_GLOB_RE)) dglob.add(m[1])
    if (dglob.size) {
      const msg = `execute 使用危险全局/内置：${[...dglob].join(', ')}`
      if (ctx0.registerNew) add('error', 'dangerous-global', 'execute', msg, '不可用 require/process/eval/fetch 等；需要系统能力用 injectedServices 显式注入')
      else add('warning', 'dangerous-global', 'execute', msg, '若为维护者可信任工具可忽略；LLM 自制工具请用 injectedServices 显式注入')
    }
  }
  // 4) 元数据
  if (def.metadata !== undefined && (typeof def.metadata !== 'object' || Array.isArray(def.metadata))) {
    add('error', 'bad-metadata', 'metadata', 'metadata 必须是对象', 'metadata 用于 triggerKeywords/smoke/injectedServices 等')
  }
  // 5) 触发词质量提示（避免单字误匹配 / 不利于自动匹配）
  if (def.metadata && Array.isArray(def.metadata.triggerKeywords)) {
    for (const tk of def.metadata.triggerKeywords) {
      if (typeof tk === 'string' && tk.length < 2) add('warning', 'trigger-too-generic', 'triggerKeywords', `触发词过泛：${tk}`, '触发词建议≥2 字，避免单字符误匹配')
    }
  }
  // 6) 冒烟声明提示（无 smoke 则无执行级试跑；仅靠静态审查把关）
  if (def.metadata && !def.metadata.smoke && !(typeof def.smokeTest === 'function')) {
    add('warning', 'no-smoke', 'metadata.smoke', '未声明 smoke 冒烟参数（无执行级试跑，仅靠静态审查把关）', '建议在 metadata.smoke 放一份合法入参，入库时真实试跑一次')
  }
  return { ok: errors.length === 0, errors, warnings, feedback }
}

// ===================== 冒烟测试（新工具“测试通过才加入”，仅在入库时执行一次） =====================
// 原则：审查+试跑只在新工具加入插件（入库）时做一次，通过才收录；使用阶段直接加载，不再重复测试。
// 安全原则：没有显式冒烟声明的工具跳过执行级冒烟（无法安全试跑），
// 由 vetTool 规范审查 + dependencies/check 预检把关。
//   1) smokeTest(ctx)：工具作者声明的自检钩子，返回 {ok:false, reason} 或抛错即失败。
//   2) metadata.smoke：冒烟执行参数（如 {text:'__smoke__'}），入库时用它真实调用
//      execute() 一次（假会话上下文）；返回 ok:false / 抛错 / 无 ok 字段即失败。
/** 冒烟测试（入库冒烟使用）。返回 {ok, reason?}。 */
export async function runSmoke(entry, agentCtx) {
  // 1) smokeTest 自检钩子
  if (typeof entry?.schema?.smokeTest === 'function') {
    try {
      const r = await entry.schema.smokeTest(agentCtx ?? null)
      if (r && r.ok === false) return { ok: false, reason: r.reason || `smokeTest 未通过：${entry.name}` }
      return { ok: true, reason: undefined }
    } catch (e) {
      return { ok: false, reason: `smokeTest 抛错：${e instanceof Error ? e.message : e}` }
    }
  }
  // 2) metadata.smoke 执行级冒烟（须工具作者显式声明参数，避免误触真实副作用）
  const smokeArgs = entry?.metadata?.smoke
  if (smokeArgs && typeof entry.schema?.execute === 'function') {
    try {
      const exec = { agent: { id: '__stk_smoke__', ctx: agentCtx ?? null }, bin: {} }
      const r = await entry.schema.execute(smokeArgs, exec)
      if (!r || typeof r !== 'object' || r.ok === false) {
        const why = !r ? '无返回值' : r.ok === false ? r.reason || r.error || 'execute 返回 ok:false' : '返回结构缺少 ok 字段'
        return { ok: false, reason: `冒烟执行失败：${why}` }
      }
      return { ok: true, reason: undefined }
    } catch (e) {
      return { ok: false, reason: `冒烟执行抛错：${e instanceof Error ? e.message : e}` }
    }
  }
  return { ok: true, reason: undefined } // 无显式冒烟声明 → 跳过
}

/** 入库级冒烟（scanToolbox 收录前执行一次）：smokeTest 自检 + metadata.smoke 执行级试跑，通过才加入。 */
export async function runStashSmoke(schema, metadata = {}) {
  return runSmoke({ name: schema?.name, schema, metadata }, null)
}

// ===================== register_new_tool 支持函数（模块级，可测试） =====================

/** 将 execute 源码字符串构造为 async 函数（签名 (args, exec)）。支持箭头函数/函数声明。 */
export function toAsyncFunction(src) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  return new AsyncFunction('args', 'exec', `return (${src})(args, exec)`)
}

/** 将任意 JS 值序列化为源码文本（函数用 toString 原样输出，供写盘还原）。 */
export function jsValue(v, depth = 0) {
  const pad = (n) => '  '.repeat(n)
  if (typeof v === 'function') return v.toString()
  if (v === null) return 'null'
  if (Array.isArray(v)) {
    if (v.length === 0) return '[]'
    return `[\n${v.map((x) => `${pad(depth + 1)}${jsValue(x, depth + 1)}`).join(',\n')}\n${pad(depth)}]`
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v)
    if (keys.length === 0) return '{}'
    return `{\n${keys
      .map((k) => `${pad(depth + 1)}${JSON.stringify(k)}: ${jsValue(v[k], depth + 1)}`)
      .join(',\n')}\n${pad(depth)}}`
  }
  return JSON.stringify(v)
}

/** 序列化工具定义为 ESM 默认导出源码（register_new_tool 写盘 toolbox/ 用）。 */
export function serializeDef(def) {
  const head =
    '// 自动生成 by register_new_tool（standard-toolkit）；可手工编辑，重启 runtime 后重新扫描入库。'
  return `${head}\nexport default ${jsValue(def, 0)}\n`
}

/** 推断新工具分类：显式参数优先，其次按功能类型映射，兜底 custom。 */
export function inferCategory(name, explicit) {
  if (explicit && FALLBACK_CATEGORIES.includes(explicit)) return explicit
  const byType = { network: 'network', file: 'file', media: 'media', system: 'system', other: 'custom' }
  return byType[typeOfTool(name)] ?? 'custom'
}


export async function apply(ctx, config) {
  // ===================== 配置 =====================
  const mode = config?.mode === 'manual' ? 'manual' : 'auto'
  const logger =
    ctx && ctx.logger && typeof ctx.logger.warn === 'function'
      ? ctx.logger
      : { info() {}, warn() {}, error() {}, debug() {} }

  // 收集本插件注册的监听器/卸载器，apply 返回前统一 ctx.on('dispose') 卸载
  const disposers = []
  let catalogGlobalRegistered = false // 全局名录 section 降级注册去重
  let authoringGlobalRegistered = false // 全局 authoring section 降级注册去重

  // ===================== 动态导入 hooks（Windows 安全用 pathToFileURL） =====================
  const [matchMod, lifecycleMod] = await Promise.all([
    import(pathToFileURL(join(ROOT, 'hooks', 'match.js')).href),
    import(pathToFileURL(join(ROOT, 'hooks', 'lifecycle.js')).href),
  ])
  const { extractUserText, matchTool } = matchMod
  const { onSessionStart } = lifecycleMod
  const createLifecycleHook = lifecycleMod.default

  // ===================== 暂存区 stash =====================
  // key = `${name}@v1`；entry = { name, version, schema(完整工具定义), metadata, check, category, path }
  // 约定：hooks/lifecycle.js 与 match.js 按 stash.sessions（Map）访问会话缓存；stash.values() 取候选
  const stash = new Map()
  stash.sessions = new Map()
  const byName = new Map() // name -> stashKey（别名指向最新版本；P1 单版本直接指向 v1）

  /** 将默认导出工具定义加入暂存区（只入暂存区不注册）。v2.4：入区前审查 + 命名冲突拦截。 */
  function addToStash(def, category, filePath) {
    const toolName = def.name
    if (!toolName) return false
    // 命名冲突：暂存区已有同名（byName）→ 拒绝（防 load_tool 语义混乱）
    if (byName.has(toolName)) {
      logger.warn(`[standard-toolkit] 拒绝入库 ${filePath}：工具名 ${toolName} 已存在（byName），重复定义不入库`)
      return false
    }
    // 工具准入审查
    const vet = vetTool(def, { path: filePath, category })
    for (const w of vet.warnings) logger.warn(`[standard-toolkit]${w}`)
    if (!vet.ok) {
      for (const e of vet.errors) logger.warn(`[standard-toolkit]${e}`)
      logger.warn(`[standard-toolkit] 工具 ${toolName} 未通过准入审查，拒绝入库（${filePath}）`)
      return false
    }
    const key = STASH_KEY(toolName)
    if (!stash.has(key)) {
      stash.set(key, {
        name: toolName,
        version: STASH_VERSION,
        schema: def, // 完整工具定义（name/description/parameters/output/execute）
        metadata: def.metadata ?? {},
        check: typeof def.check === 'function' ? def.check : null,
        category,
        type: typeOfTool(toolName, category),
        path: filePath,
      })
    }
    byName.set(toolName, key) // 别名指向最新版本
    return true
  }

  /** 扫描 toolbox/ 一级子目录 = 分类树（目录名即分类，无 manifest.json）；默认兜底分类并入。 */
  async function scanToolbox() {
    const categories = []
    try {
      const entries = await readdir(TOOLBOX_DIR, { withFileTypes: true })
      for (const d of entries) if (d.isDirectory()) categories.push(d.name)
    } catch (e) {
      logger.warn(`[standard-toolkit] toolbox 目录不可读：${e instanceof Error ? e.message : e}`)
    }
    for (const c of FALLBACK_CATEGORIES) if (!categories.includes(c)) categories.push(c) // 已有则不重复

    for (const cat of categories) {
      const dir = join(TOOLBOX_DIR, cat)
      let files = []
      try {
        files = (await readdir(dir)).filter((f) => f.endsWith('.js'))
      } catch {
        continue // 目录不存在/无权限 → 跳过该分类
      }
      for (const file of files) {
        const full = join(dir, file)
        try {
          const mod = await import(pathToFileURL(full).href)
          const def = mod?.default
          if (!def || typeof def.name !== 'string' || !def.name) {
            logger.warn(`[standard-toolkit] 跳过 ${full}：无 name`)
            continue
          }
          // 入库冒烟：新工具“测试通过才加入”——vetTool 规范审查（addToStash 内）+ 冒烟试跑
          // （smokeTest 自检 + metadata.smoke 执行级），未通过拒绝收录
          const stashSmoke = await runStashSmoke(def, def.metadata)
          if (!stashSmoke.ok) {
            logger.warn(`[standard-toolkit] 工具 ${def.name} 未通过入库冒烟，拒绝收录（${full}）：${stashSmoke.reason}`)
            continue
          }
          addToStash(def, cat, full)
        } catch (e) {
          logger.warn(`[standard-toolkit] 加载 ${full} 失败：${e instanceof Error ? e.message : e}`)
        }
      }
    }
  }

  // ===================== 雷达 globalIndex =====================
  // 全局预置扩展工具索引：entry = { name, source:'global', metadata:{ strongKeywords:[name], triggerKeywords:[] } }
  // 预置工具无 metadata，构造 name 作 strongKeyword，模型显式点名即匹配。不入 stash、不重复入库。
  // 2026-08-16 增强：GLOBAL_KEYWORD_HINTS 给已挂载的扩展工具补中文意图触发词（自动归纳的关键一环）。
  const GLOBAL_KEYWORD_HINTS = {
    web_search: ['搜索', '网页搜索', '搜一下', '查资料', '搜索引擎', '联网搜索'],
    web_fetch: ['抓取', '抓网页', '读取网页', '打开网址', '网页内容', 'URL', '接口数据'],
    glob: ['找文件', '查找文件', '按名字找', 'glob'],
    grep: ['搜索内容', '代码搜索', 'grep', '在文件里搜', '找代码'],
    str_replace_editor: ['编辑文件', '修改代码', '替换内容', '精确编辑', '改代码'],
    jobs: ['后台任务', '后台运行', '任务队列', '异步任务', '并行任务'],
    pwsh: ['powershell', 'ps1', '执行脚本', 'PowerShell'],
    skill: ['技能', '加载技能', 'skill'],
    goal: ['目标', 'goal'],
    // —— B站画像插件（bilibili-profiler）中文意图词（2026-08-23 增补）——
    bili_login: ['B站登录', '扫码登录', 'B站扫码', '登录B站', 'B站授权', '登录状态'],
    bili_profiler: ['B站画像', '画像分析', 'B站分析', '分析性格', '性格分析', '我的性格', '深挖', '观看行为', 'MBTI', '行为洞察', 'B站数据'],
    bili_recommend: ['推荐视频', '视频推荐', 'B站推荐', '推荐B站', '推荐几个视频', 'B站视频', '看点什么', '现在适合看'],
  }
  // 2026-08-23 增补：强触发词（命中 1 词即 pre-step 自动加载；仅加载到会话，不执行）。
  // 适用场景：用户大概率不点名工具名、但意图单一明确的扩展工具（如 B站画像类）。
  // 注意：自动加载是无副作用的可见性注册，真正执行仍由模型决策，误触发代价极低。
  // 收紧（2026-08-23 二次修订）：只保留低歧义意图词；偏泛词（深挖/MBTI/推荐视频/视频推荐/扫码登录）降级到 GLOBAL_KEYWORD_HINTS（≥2 词命中才触发）。
  const GLOBAL_STRONG_HINTS = {
    bili_login: ['B站登录', '登录B站', 'B站授权'],
    bili_profiler: ['B站画像', '画像分析', '我的性格', '分析性格', '深挖一下'],
    bili_recommend: ['B站推荐', 'B站视频', '现在适合看'],
  }
  const globalIndex = new Map()
  const globalSchemas = new Map() // name -> 全局注册表完整 schema（名录描述用）

  /** 对全局注册表 schemas() 全量快照 + diff，新增名字补入 globalIndex（排除本插件 byName 已有名）。 */
  function snapshotGlobal() {
    try {
      const schemas = ctx.tools.schemas() // 全局视图；agent 层注册/restrict 不影响，天然安全
      for (const s of schemas) {
        if (!s || typeof s.name !== 'string' || !s.name) continue
        globalSchemas.set(s.name, s)
        if (byName.has(s.name)) continue // 本插件工具不入雷达
        if (globalIndex.has(s.name)) continue // 不重复入库
        globalIndex.set(s.name, {
          name: s.name,
          source: 'global',
          type: typeOfTool(s.name),
          metadata: {
            strongKeywords: [s.name, ...(GLOBAL_STRONG_HINTS[s.name] ?? [])],
            triggerKeywords: GLOBAL_KEYWORD_HINTS[s.name] ?? [],
          },
        })
      }
    } catch (e) {
      logger.warn(`[standard-toolkit] 雷达快照失败：${e instanceof Error ? e.message : e}`)
    }
  }

  // ===================== 会话级 setup（白名单遮罩 + load_tool） =====================
  // sessionSetup: Map<sessionId, { agentCtx, allow, restrictDisposer, loadedGlobal, loadToolDisposer }>
  const sessionSetup = new Map()

  /** 会话已加载缓存（registered=disposer Set / attempted=名字 Set），由 lifecycle 在 session/disposed 清理。 */
  function sessionCache(sessionId) {
    return onSessionStart({ stash }, { id: sessionId })
  }

  /**
   * 会话级 setup（幂等）：agent 层注册 load_tool 元工具 + agent.ctx.tools.restrict 白名单遮罩。
   * 挂点：agent/session-start；pre-step 处理器兜底调用（防止 session-start 未触发路径）。
   */
  /** 收集名录条目（极简）：暂存区 ∪ 雷达，未加载候选。 */
  function catalogEntries() {
    const out = []
    for (const key of byName.values()) {
      const e = stash.get(key)
      if (e) out.push({ name: e.name, type: e.type, schema: e.schema, path: e.path })
    }
    for (const e of globalIndex.values()) {
      const gs = globalSchemas.get(e.name)
      out.push({ name: e.name, type: e.type, schema: gs ?? { name: e.name }, path: undefined })
    }
    return out
  }

  /** 名录文档渲染专用：实时过滤「源文件已被删除」的暂存工具（全局预置工具无 path，恒保留）。
   *  名录 section 以 text provider 形式注入系统提示，每次装配现渲染 →
   *  删除/新增工具文件后，下一轮系统提示的名录即跟随文件状态，无需重启 runtime、无需重注 section。 */
  function catalogEntriesLive() {
    return catalogEntries().filter((e) => !e.path || existsSync(e.path))
  }

  function ensureSessionSetup(agent) {
    if (!agent) return null
    const id = agent.id
    if (!id) return null
    if (sessionSetup.has(id)) return sessionSetup.get(id)

    const agentCtx = agent.ctx
    if (!agentCtx || !agentCtx.tools) {
      logger.warn(`[standard-toolkit] 会话 ${id} 无 scoped agent.ctx，跳过 setup`)
      return null
    }

    const setup = { agentCtx, allow: [], restrictDisposer: null, loadedGlobal: new Set(), loadToolDisposer: null }
    const rec = sessionCache(id)

    // 1) 白名单遮罩：initialAllow = 核心工具名 ∩ 当前全局层已注册名（restrict 硬约束：名字必须已知）
    try {
      const globalNames = new Set(ctx.tools.schemas().map((s) => s.name))
      setup.allow = CORE_ALLOW.filter((n) => globalNames.has(n))
      setup.restrictDisposer = agentCtx.tools.restrict({ allow: setup.allow })
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 ${id} restrict 白名单失败：${e instanceof Error ? e.message : e}`)
      setup.allow = []
      setup.restrictDisposer = null
    }

    // 2) 注册 load_tool 元工具（agent 层 → 天然仅本会话模型可见）
    const loadToolDef = {
      name: 'load_tool',
      description:
        '按名加载 Standard ToolKit 暂存区/索引中的工具到当前会话。' +
        '可加载的工具名录已列在系统提示「Standard ToolKit 工具名录」中；' +
        '参数 name 传名录中的工具名即可。加载成功后该工具立即可用；加载失败返回原因。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '要加载的工具名' } },
        required: ['name'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            name: { type: 'string' },
            reason: { type: 'string' },
          },
        },
        render(args, value) {
          if (value.ok) return [{ type: 'text', text: `已加载工具 ${value.name}` }]
          return [{ type: 'text', text: `加载工具 ${value.name ?? args?.name ?? ''} 失败：${value.reason ?? '未知原因'}` }]
        },
      },
      async execute(args, exec) {
        const toolName = String(args?.name ?? '').trim()
        if (!toolName) return { ok: false, name: toolName, reason: 'name 不能为空' }
        const owningAgent = exec?.agent
        if (!owningAgent) return { ok: false, name: toolName, reason: 'load_tool requires an owning agent session' }
        const r = await tryRegister(toolName, owningAgent)
        // 2026-08-16 修复：成功路径 reason 为 undefined → 对象含 undefined 属性 → output 非 lossless JSON 被拒
        const out = { ok: !!r.ok, name: toolName }
        if (r.reason) out.reason = r.reason
        return out
      },
    }
    try {
      const loadToolDisposer = agentCtx.tools.register(loadToolDef)
      setup.loadToolDisposer = loadToolDisposer
      rec.registered.add(loadToolDisposer) // lifecycle 在会话销毁时统一卸载
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 ${id} 注册 load_tool 失败：${e instanceof Error ? e.message : e}`)
    }

    // 2.5) 注册 register_new_tool 元工具（现场造工具 → 审查/冒烟 → 入库 → 会话立即可用）
    const registerNewToolDef = {
      name: 'register_new_tool',
      description:
        '现场创造一个新工具并自动入库（Standard ToolKit）。' +
        '两种入口：a) 直接传完整定义（execute 为函数源码字符串）；' +
        'b) 传 intent 一句话意图 → 自动生成可过审的骨架（dryRun 迭代后再落盘）。' +
        '经规范审查+入库冒烟通过后，自动分类写入 toolbox/ 持久化并注册到当前会话；' +
        '默认 dryRun:false 直接入库。失败返回结构化 feedback 供你自我修复；dryRun:true 只试制不落盘。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '工具名（snake_case，如 calculator）；缺省用 intent 派生' },
          description: { type: 'string', description: '一句话说明（名录披露与自动匹配用）；缺省用 intent' },
          intent: { type: 'string', description: '一句话意图（有 execute 时忽略）；用它自动生成可过审骨架：name/描述/参数/execute stub' },
          parameters: { type: 'object', description: '入参 JSON Schema（{type, properties, required}）；兼容官方扁平形式 {p:{type}}，自动归一化' },
          output: { type: 'object', description: '输出定义（{schema, render?}），缺省宽松 schema' },
          execute: {
            type: 'string',
            description: 'execute 函数源码字符串，形如 async (args, exec) => { ... }，须返回 {ok, ...}；缺省用 intent 生成 stub',
          },
          category: {
            type: 'string',
            enum: FALLBACK_CATEGORIES,
            description: '分类（core/file/network/media/system/custom/other），缺省自动推断',
          },
          triggerKeywords: { type: 'array', items: { type: 'string' }, description: '自动匹配触发词（命中≥2 触发）' },
          strongKeywords: { type: 'array', items: { type: 'string' }, description: '强触发词（命中≥1 触发）' },
          dependencies: { type: 'array', items: { type: 'string' }, description: '外部依赖命令名（PATH 探测，如 ffmpeg）' },
          smoke: { type: 'object', description: '冒烟参数：入库时以该参数真实试跑 execute 一次（必填才执行级冒烟）' },
          injectedServices: {
            type: 'array',
            items: { type: 'string' },
            description: 'execute 访问的 agent ctx 服务白名单（如 web/fs/bash）',
          },
          dryRun: { type: 'boolean', description: 'true=仅试制：跑审查+冒烟并返回 draft/feedback，不写盘不入库不注册；用于落盘前迭代' },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean' },
            name: { type: 'string' },
            category: { type: 'string' },
            path: { type: 'string' },
            registered: { type: 'boolean' },
            reason: { type: 'string' },
            errors: { type: 'array', items: { type: 'string' } },
            dryRun: { type: 'boolean' },
            conflict: { type: 'boolean' },
            draft: { type: 'string' },
            warnings: { type: 'array', items: { type: 'string' } },
            feedback: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  severity: { type: 'string' },
                  code: { type: 'string' },
                  field: { type: 'string' },
                  message: { type: 'string' },
                  hint: { type: 'string' },
                },
              },
            },
          },
        },
        render(args, value) {
          if (value.ok && value.dryRun) {
            return [
              {
                type: 'text',
                text:
                  `工具 ${value.name} 试制通过（dryRun，未落盘）。分类=${value.category}。` +
                  (value.conflict ? ' ⚠️ 该名字已存在暂存区，落盘前请改名。' : '') +
                  ` 要正式入库，去掉 dryRun 再调一次即可。\n——草案——\n${value.draft ?? ''}`,
              },
            ]
          }
          if (value.ok) {
            const where = value.category ? `（${value.category}/${value.name}.js）` : ''
            return [
              {
                type: 'text',
                text: `工具 ${value.name} 已入库${where}并${value.registered ? '注册到当前会话' : '持久化（下次会话生效）'}，同类场景将自动匹配调用。`,
              },
            ]
          }
          const lines = [`工具注册失败：${value.reason ?? ''}`]
          for (const f of value.feedback ?? []) {
            lines.push(`- [${f.severity}] ${f.field}: ${f.message}${f.hint ? ` → ${f.hint}` : ''}`)
          }
          if (lines.length === 1 && (value.errors ?? []).length) lines.push(...value.errors.map((e) => `- ${e}`))
          return [{ type: 'text', text: lines.join('\n') }]
        },
      },
      async execute(args, exec) {
        const owningAgent = exec?.agent
        if (!owningAgent) return { ok: false, reason: 'register_new_tool requires an owning agent session' }
        const dryRun = args?.dryRun === true
        const intent = String(args?.intent ?? '').trim()

        // 0) 决定 name / execute / 描述来源：显式传参优先；否则用 intent 自动生成可过审骨架
        let name = String(args?.name ?? '').trim()
        let executeString = String(args?.execute ?? '').trim()
        let descriptionStr = String(args?.description ?? '').trim()
        let parametersArg = args?.parameters && typeof args.parameters === 'object' ? args.parameters : undefined
        let outputArg = args?.output && typeof args.output === 'object' ? args.output : undefined
        if (!executeString) {
          if (!intent) return { ok: false, reason: 'execute 源码不能为空（或提供 intent 自动生成骨架）' }
          const sc = scaffoldFromIntent(intent, {
            name: name || undefined,
            description: descriptionStr || undefined,
            parameters: parametersArg,
            output: outputArg,
          })
          name = sc.name
          descriptionStr = sc.description
          parametersArg = sc.parameters
          outputArg = sc.output
          executeString = sc.execute
        }
        if (!name) return { ok: false, reason: 'name 不能为空' }

        // 1) 解析 execute 源码 → 函数
        let executeFn
        try {
          executeFn = toAsyncFunction(executeString)
        } catch (e) {
          return { ok: false, name, reason: `execute 源码无法解析为函数：${e instanceof Error ? e.message : e}` }
        }

        // 2) 组装定义
        const metadata = {}
        if (Array.isArray(args.triggerKeywords)) metadata.triggerKeywords = args.triggerKeywords
        if (Array.isArray(args.strongKeywords)) metadata.strongKeywords = args.strongKeywords
        if (args.dependencies !== undefined) metadata.dependencies = args.dependencies
        if (args.smoke !== undefined && typeof args.smoke === 'object') metadata.smoke = args.smoke
        if (Array.isArray(args.injectedServices)) metadata.injectedServices = args.injectedServices
        // 2.1) output 组装：引擎要求 output.render 必须是函数（JSON 参数无法表达函数），
        //      且引擎「同步」调用 render 并对其返回值做 lossless-JSON 快照 —— 若 render 是
        //      async 函数会返回 Promise，被判为 non-lossless JSON（INVALID_TOOL_OUTPUT）。
        //      故 render 传字符串时用普通 Function 构造器解析为同步 (args, value) => ContentBlock[]；缺省宽松 schema。
        const rawOutput =
          outputArg && typeof outputArg === 'object'
            ? outputArg
            : { schema: { type: 'object', additionalProperties: true, properties: {} } }
        let output = rawOutput
        if (rawOutput && typeof rawOutput.render === 'string') {
          try {
            const RenderFn = Function // 必须同步：async 构造器会让 render 返回 Promise
            output = { ...rawOutput, render: new RenderFn('args', 'value', `return (${rawOutput.render})(args, value)`) }
          } catch (e) {
            return { ok: false, name, reason: `output.render 字符串无法解析为函数：${e instanceof Error ? e.message : e}` }
          }
        }
        // 2.2) parameters 归一化：兼容官方 defineTool 扁平形式 → 规范 JSON Schema（自动包 type:object/properties）
        const np = normalizeParameters(
          parametersArg && typeof parametersArg === 'object'
            ? parametersArg
            : { type: 'object', properties: {}, additionalProperties: false },
        )
        if (np.normalized) logger.info(`[standard-toolkit] register_new_tool:${name} 扁平 parameters 已自动归一化`)
        const def = {
          name,
          description: descriptionStr || `${name}（register_new_tool 现场创建）`,
          parameters: np.params,
          output,
          execute: executeFn,
          metadata,
        }

        // 3) 规范审查（vetTool：必填字段 + JSON Schema + 服务访问 + 危险全局拦截；registerNew=LLM 自制路径从严）
        const vet = vetTool(def, { path: `register_new_tool:${name}`, category: args?.category, registerNew: true })

        // 4) 入库冒烟（smokeTest 自检 + metadata.smoke 执行级试跑，通过才入库）
        const smoke = await runStashSmoke(def, metadata)

        // —— 失败/需修改：返回结构化 feedback（可自修复），dryRun 额外附草案 ——
        if (!vet.ok || !smoke.ok) {
          const feedback = (vet.feedback ?? []).map((f) => ({
            severity: f.severity,
            code: f.code,
            field: f.field,
            message: f.message,
            hint: f.hint,
          }))
          if (vet.ok && smoke.ok === false) {
            feedback.push({
              severity: 'error',
              code: 'smoke-failed',
              field: 'metadata.smoke',
              message: `入库冒烟失败：${smoke.reason}`,
              hint: '检查 execute 是否正确处理 smoke 参数并返回 {ok:true}',
            })
          }
          const out = {
            ok: false,
            name,
            reason: !vet.ok ? `未通过规范审查（${vet.errors.length} 项）` : `未通过入库冒烟：${smoke.reason}`,
            errors: vet.ok ? [] : vet.errors,
            feedback,
          }
          if (dryRun) out.draft = serializeDef(def)
          return out
        }

        // 5) dryRun 试制：审查+冒烟通过，但不写盘、不入库、不注册（落盘前的“人审核”闸门）
        const category = inferCategory(name, args?.category)
        if (dryRun) {
          return {
            ok: true,
            name,
            category,
            dryRun: true,
            registered: false,
            draft: serializeDef(def),
            warnings: vet.warnings ?? [],
            feedback: vet.feedback ?? [],
            conflict: byName.has(name),
          }
        }

        // 6) 命名冲突拦截（真实入库时；与 scanToolbox 同规则）
        if (byName.has(name)) {
          return { ok: false, name, reason: `工具名 ${name} 已存在于暂存区（请换名，或先删除 toolbox 中旧定义）` }
        }

        // 7) 写盘持久化 + 入暂存区 + 会话注册（分类在第 5 步已推断）
        try {
          const dir = join(TOOLBOX_DIR, category)
          await mkdir(dir, { recursive: true })
          const filePath = join(dir, `${name}.js`)
          await writeFile(filePath, serializeDef(def), 'utf-8')
          addToStash(def, category, filePath) // 入暂存区（vet 已在上面通过，此处登记 + byName 别名）

          ensureSessionSetup(owningAgent) // 保证会话 setup（restrict/缓存）就绪
          let registered = false
          try {
            const rec = sessionCache(owningAgent.id)
            const disposer = owningAgent.ctx.tools.register(def) // agent 层注册 → 本会话立即可用
            if (typeof disposer === 'function') {
              rec.registered.add(disposer)
              // 工具级注销表：源文件被删除时由 pruneDeletedTools 自动执行 disposer（删文件即注销）
              if (!rec.toolDisposers) rec.toolDisposers = new Map()
              rec.toolDisposers.set(name, { disposer, filePath })
            }
            registered = true
          } catch (e) {
            logger.warn(`[standard-toolkit] register_new_tool 会话注册失败（已入库，下次会话可用）：${e instanceof Error ? e.message : e}`)
          }
          logger.info(`[standard-toolkit] 新工具 ${name} 已入库（${category}/${name}.js）注册=${registered}`)
          return { ok: true, name, category, path: filePath, registered }
        } catch (e) {
          return { ok: false, name, reason: `写盘/入库失败：${e instanceof Error ? e.message : e}` }
        }
      },
    }
    try {
      const rntDisposer = agentCtx.tools.register(registerNewToolDef)
      setup.registerNewToolDisposer = rntDisposer
      rec.registered.add(rntDisposer)
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 ${id} 注册 register_new_tool 失败：${e instanceof Error ? e.message : e}`)
    }

    // 3) 注入工具名录 section（模型预知“有哪些工具可调取”，极简信息，随会话销毁回收）
    //    text 用 provider 函数：每次装配现渲染 catalogEntriesLive() →
    //    删除/新增工具后名录即时跟随文件状态（不依赖重注/重启）
    try {
      const section = { name: 'standard-toolkit:catalog', order: 1000, text: () => buildCatalogText(catalogEntriesLive()) }
      let catalogDisposer = null
      if (agentCtx.systemPrompt && typeof agentCtx.systemPrompt.section === 'function') {
        catalogDisposer = agentCtx.systemPrompt.section(section)
      } else if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function' && !catalogGlobalRegistered) {
        catalogDisposer = ctx.systemPrompt.section(section)
        catalogGlobalRegistered = true
      }
      if (typeof catalogDisposer === 'function') {
        rec.registered.add(catalogDisposer)
        logger.info(`[standard-toolkit] 会话 ${id} 已注入工具名录（动态渲染，${catalogEntriesLive().length} 项）`)
      }
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 ${id} 注入工具名录失败：${e instanceof Error ? e.message : e}`)
    }

    // 3.5) 注入新工具制作指引（极简；完整规范按需读 skills/tool-authoring/SKILL.md）
    try {
      const section = {
        name: 'standard-toolkit:authoring',
        order: 1001,
        text: () =>
          '[Standard ToolKit 新工具制作] 需要现场造工具时：推荐先 register_new_tool({ intent: 一句话意图, dryRun: true }) 拿骨架与反馈，补齐 execute/parameters/smoke 后去掉 dryRun 落盘。完整规范与范例见 skills/tool-authoring/SKILL.md（可 read 读取）。',
      }
      let authoringDisposer = null
      if (agentCtx.systemPrompt && typeof agentCtx.systemPrompt.section === 'function') {
        authoringDisposer = agentCtx.systemPrompt.section(section)
      } else if (ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function' && !authoringGlobalRegistered) {
        authoringDisposer = ctx.systemPrompt.section(section)
        authoringGlobalRegistered = true
      }
      if (typeof authoringDisposer === 'function') rec.registered.add(authoringDisposer)
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 ${id} 注入新工具制作指引失败：${e instanceof Error ? e.message : e}`)
    }

    sessionSetup.set(id, setup)
    return setup
  }

  /** 替换会话 restrict 过滤器（单过滤器替换：dispose 旧 → 注册新；restrict 为 AND 叠加，不能叠两个）。 */
  function replaceRestrict(setup) {
    try {
      if (setup.restrictDisposer && typeof setup.restrictDisposer === 'function') setup.restrictDisposer()
      const allow = [...setup.allow, ...setup.loadedGlobal]
      setup.restrictDisposer = setup.agentCtx.tools.restrict({ allow })
    } catch (e) {
      logger.warn(`[standard-toolkit] 会话 restrict 更新失败：${e instanceof Error ? e.message : e}`)
      setup.restrictDisposer = null
    }
  }

  // ===================== 预检（依赖检查 + 工具自带 check） =====================
  /** PATH 探测（Windows 追加 .exe/.cmd/.bat）。 */
  function findOnPath(cmd) {
    const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
    const dirs = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':').filter(Boolean)
    for (const dir of dirs) {
      for (const ext of exts) {
        const full = join(dir, cmd + ext)
        if (existsSync(full)) return full
      }
    }
    return null
  }

  /** 单条依赖检查：字符串=命令名 PATH 探测；对象 {command} PATH 探测 / {module} createRequire.resolve 可解析。 */
  function checkDependency(dep) {
    if (typeof dep === 'string') {
      return findOnPath(dep) ? { ok: true } : { ok: false, reason: `依赖命令未找到：${dep}（PATH）` }
    }
    if (dep && typeof dep === 'object') {
      if (typeof dep.command === 'string' && dep.command) {
        return findOnPath(dep.command)
          ? { ok: true }
          : { ok: false, reason: dep.reason || `依赖命令未找到：${dep.command}（PATH）` }
      }
      if (typeof dep.module === 'string' && dep.module) {
        try {
          createRequire(import.meta.url).resolve(dep.module)
          return { ok: true }
        } catch {
          return { ok: false, reason: dep.reason || `依赖模块无法解析：${dep.module}` }
        }
      }
    }
    return { ok: true } // 未知格式视为通过
  }

  /** 预检：先通用 dependencies 检查，再工具自带 check(ctx)（返回 {ok:false} 或抛错都归一化）。 */
  function runCheck(entry, agentCtx) {
    const deps = entry.metadata?.dependencies
    if (typeof deps === 'string') {
      const r = checkDependency(deps)
      if (!r.ok) return r
    } else if (Array.isArray(deps)) {
      for (const dep of deps) {
        const r = checkDependency(dep)
        if (!r.ok) return r
      }
    }
    if (typeof entry.check === 'function') {
      try {
        const r = entry.check(agentCtx)
        if (r && r.ok === false) return { ok: false, reason: r.reason || `check 未通过：${entry.name}` }
      } catch (e) {
        return { ok: false, reason: `check 抛错：${e instanceof Error ? e.message : e}` }
      }
    }
    return { ok: true, reason: undefined }
  }

  // ===================== tryRegister（设计文档第 4 节顺序，不可颠倒） =====================
  /**
   * 加载工具到指定会话。全异常捕获 → 归一化 { ok, reason, name }，绝不抛。
   * @param {string} toolName 工具名（暂存区别名 / 雷达全局名）
   * @param {object} agent 目标会话 agent（须有 .ctx/.id）
   */
  function tryRegister(toolName, agent) {
    try {
      // 1) 查定义：byName → stash entry；否则 globalIndex → entry（source:'global'）；都没有 → unknown
      const stashKey = byName.get(toolName)
      let entry = stashKey !== undefined ? stash.get(stashKey) : undefined
      if (!entry) entry = globalIndex.get(toolName)
      if (!entry) return { ok: false, reason: `unknown tool: ${toolName}`, name: toolName }

      if (!agent || !agent.ctx) {
        return { ok: false, reason: 'tool requires an owning agent session', name: toolName }
      }
      const setup = ensureSessionSetup(agent)
      if (!setup) return { ok: false, reason: 'agent session setup failed', name: toolName }
      const rec = sessionCache(agent.id)

      // 2) 预检（依赖 + 工具自带 check）；失败 → 不加载
      const checkRes = runCheck(entry, agent.ctx)
      if (!checkRes.ok) {
        rec.attempted.add(toolName) // 预检失败也记入 attempted，避免反复尝试
        return { ok: false, reason: checkRes.reason, name: toolName }
      }

      // 3) 分流注册（冒烟已在入库时做过一次，使用阶段不再重复测试）：
      if (entry.source === 'global') {
        // 全局预置工具：跳过 register，直接进入可见性控制（加入当前会话 allow，单过滤器替换）
        setup.loadedGlobal.add(toolName)
        replaceRestrict(setup)
      } else {
        // toolbox 工具：注册到 agent 层（随会话销毁，天然仅本 agent 可见，无需 restrict）
        const disposer = setup.agentCtx.tools.register(entry.schema)
        rec.registered.add(disposer)
        // 工具级注销表：源文件被删除时由 pruneDeletedTools 自动执行 disposer（删文件即注销）
        if (!rec.toolDisposers) rec.toolDisposers = new Map()
        rec.toolDisposers.set(toolName, { disposer, filePath: entry.path })
      }

      // 4) 更新会话缓存（attempted）+ 归一化返回
      rec.attempted.add(toolName)
      return { ok: true, reason: undefined, name: toolName }
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e), name: toolName }
    }
  }

  // ===================== 文件删除 → 自动注销 =====================
  /**
   * 注销「源文件已被删除」的已加载工具：执行 disposer（引擎层从注册表移除，
   * 下一轮模型即看不到/调不到）并从暂存区/缓存清除。触发点：pre-step（每轮请求前），
   * 幂等、只读无害；文件恢复后需重启才能重新入库（scanToolbox 仅启动时运行）。
   */
  function pruneDeletedTools(agent) {
    try {
      if (!agent || !agent.id) return []
      const rec = sessionCache(agent.id)
      const tools = rec.toolDisposers
      if (!tools || tools.size === 0) return []
      const removed = []
      for (const [name, info] of [...tools.entries()]) {
        try {
          if (info && info.filePath && !existsSync(info.filePath)) {
            if (typeof info.disposer === 'function') info.disposer() // 引擎层注销 → 当前会话立刻失效
            tools.delete(name)
            if (rec.attempted) rec.attempted.delete(name) // 允许文件恢复后重新加载
            const key = byName.get(name)
            if (key !== undefined) {
              byName.delete(name) // 暂存区同步移除（load_tool/名录/同名注册不再命中）
              stash.delete(key)
            }
            removed.push(name)
          }
        } catch (e) {
          logger.warn(`[standard-toolkit] 注销 ${name} 失败：${e instanceof Error ? e.message : e}`)
        }
      }
      if (removed.length > 0) logger.info(`[standard-toolkit] 检测到工具文件被删除，已自动注销：${removed.join(', ')}`)
      return removed
    } catch (e) {
      logger.warn(`[standard-toolkit] pruneDeletedTools 异常：${e instanceof Error ? e.message : e}`)
      return []
    }
  }

  // ===================== pre-step 自动匹配（mode=auto） =====================
  /** 候选 = 暂存区（byName 值）∪ 雷达（globalIndex）− 本会话已加载（attempted）。 */
  function buildCandidates(sessionId) {
    const attempted = sessionCache(sessionId).attempted
    const out = []
    for (const key of byName.values()) {
      const entry = stash.get(key)
      if (entry && !attempted.has(entry.name)) out.push({ name: entry.name, type: entry.type, metadata: entry.metadata || {} })
    }
    for (const entry of globalIndex.values()) {
      if (!attempted.has(entry.name)) out.push({ name: entry.name, type: entry.type, metadata: entry.metadata || {} })
    }
    return out
  }

  const onPreStep = async (payload, next) => {
    try {
      const agent = payload?.agent
      if (!agent) return typeof next === 'function' ? next() : undefined
      try {
        ensureSessionSetup(agent) // 兜底：session-start 未触发路径
      } catch (e) {
        logger.warn(`[standard-toolkit] pre-step ensureSessionSetup 失败：${e instanceof Error ? e.message : e}`)
      }
      // 文件删除 → 自动注销（删文件即失效，无需重启）
      pruneDeletedTools(agent)
      if (mode === 'auto') {
        const last = payload.messages?.at(-1)
        const text = extractUserText(last)
        if (text) {
          const candidates = buildCandidates(agent.id)
          const names = matchTool(text, candidates)
          for (const toolName of names) {
            try {
              const r = await tryRegister(toolName, agent)
              if (r.ok) logger.info(`[standard-toolkit] 自动匹配加载工具 ${toolName}`)
              else logger.warn(`[standard-toolkit] 自动匹配命中 ${toolName} 但加载失败：${r.reason}`)
            } catch (e) {
              logger.warn(`[standard-toolkit] tryRegister(${toolName}) 抛错：${e instanceof Error ? e.message : e}`)
            }
          }
        }
      }
    } catch (e) {
      logger.warn(`[standard-toolkit] pre-step 处理失败：${e instanceof Error ? e.stack || e.message : e}`)
    }
    // waterfall 协议：原样放行，未命中零副作用
    return typeof next === 'function' ? next() : undefined
  }

  // ===================== 执行启动流程 =====================
  await scanToolbox()
  snapshotGlobal()

  // —— v2.4 双向命名冲突审计：toolbox 工具与全局工具同名 → 警告（load_tool 将使用 toolbox 版本，作者需自查）——
  for (const [toolName] of byName) {
    if (globalIndex.has(toolName)) {
      logger.warn(`[standard-toolkit] 冲突审计：toolbox 工具 ${toolName} 与全局工具同名（雷达已跳过收录）；load_tool 将返回暂存区版本，请确认实现正确`)
    }
  }

  // —— 雷达增量 diff（tools/change 无过滤事件，任何层变化都触发；用全局视图 diff 天然安全）——
  const offToolsChange = ctx.on('tools/change', () => snapshotGlobal())
  disposers.push(offToolsChange)

  // —— 会话级 setup 挂点：session-start 为主 + pre-step 兜底（pre-step 处理器内部已兜底）——
  const offSessionStart = ctx.on('agent/session-start', ({ agent }) => {
    try {
      ensureSessionSetup(agent)
    } catch (e) {
      logger.warn(`[standard-toolkit] session-start setup 失败：${e instanceof Error ? e.message : e}`)
    }
  })
  disposers.push(offSessionStart)

  // —— pre-step 自动匹配（手动模式仍注册处理器做 ensureSessionSetup 兜底，但跳过匹配）——
  const offPreStep = ctx.on('agent/pre-step', onPreStep)
  disposers.push(offPreStep)

  // —— 会话生命周期：lifecycle 工厂订阅 session/disposed 清理 stash.sessions 缓存并执行登记 disposer ——
  const offLifecycle = createLifecycleHook(ctx, { stash, logger })
  ctx.on('dispose', offLifecycle)

  // —— 本插件清理 sessionSetup 内存态（restrict 过滤器由引擎随会话自动销毁，spike 结论 4）——
  const offSessionDisposed = ctx.on('session/disposed', (session) => {
    const id = session && (session.id || session.sessionId)
    if (id && sessionSetup.has(id)) sessionSetup.delete(id)
  })
  disposers.push(offSessionDisposed)

  // —— apply 返回前统一卸载本插件注册的监听器 ——
  ctx.on('dispose', () => {
    for (const d of disposers) {
      try {
        if (typeof d === 'function') d()
      } catch {
        // 忽略卸载期错误
      }
    }
  })

  logger.info(
    `[standard-toolkit] 已启动 mode=%s 暂存区=%d 雷达=%d 分类兜底=%s`,
    mode,
    stash.size,
    globalIndex.size,
    FALLBACK_CATEGORIES.join('/'),
  )
  // 按功能类型统计（粗分类视图，便于观察渐进披露池）
  const typeCount = {}
  for (const key of byName.values()) {
    const e = stash.get(key)
    if (e) typeCount[e.type ?? 'other'] = (typeCount[e.type ?? 'other'] ?? 0) + 1
  }
  for (const e of globalIndex.values()) typeCount[e.type ?? 'other'] = (typeCount[e.type ?? 'other'] ?? 0) + 1
  logger.info(`[standard-toolkit] 候选工具按类型：${Object.entries(typeCount).map(([t, n]) => `${t}=${n}`).join(' ')}`)

  // ===================== P2/P3 预留（不建接口，仅标注） =====================
  // ✅ P2 已实现（2026-08-16）：register_new_tool 元工具 —— 审查(vetTool)→冒烟(runStashSmoke)→
  //    自动分类(inferCategory)→写盘持久化(toolbox/<分类>/<name>.js)→入暂存区→会话注册（立即可用）。
  //    安全说明：当前不设 vm 沙箱，但 vetTool 服务访问审查（execute 访问未注入 ctx 服务即拒绝）+ 入库冒烟把关；
  //    execute 运行时隔离由引擎层 agent.ctx.tools.register 提供（与 load_tool 加载 toolbox 工具同机制）。
  // TODO(P2): 外部扫描器 + 自动分类器 + 关键词倒排索引（设计文档第 5/9 节）
  // TODO(P2): 状态接力 Map<sessionId, Map<key, value>>（会话清理时销毁，设计文档第 6/7 节）
  // TODO(P2): 版本管理（多版本共存 id@version + 升级通知；P1 单版本别名）
  // TODO(P3): 显存释放 / Worker 沙箱（register_new_tool 产物执行隔离）/ 热重载（设计文档第 9 节）
}
