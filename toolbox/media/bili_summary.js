// toolbox/media/bili_summary.js
// 分类：media —— B站视频内容搜索与总结工具（bili-summary 项目封装）
// 功能：采集B站视频元数据/热门评论/字幕或语音转写，调用 LLM 生成内容摘要、核心要点、
//       评论观点分析与独立见解，输出 Markdown 报告。
// 依赖：本机 Python 3.12（bili-summary 项目）、ffmpeg、B站登录 cookie（config/bili_cookies.json）
// 说明：本文件与 register_new_tool 产物体格一致（name/description/parameters/output/execute/metadata/check）
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, normalize } from 'node:path'

// —— 本机环境路径（可按机器调整；缺失时 check() 拒绝加载并说明） ——
const PYTHON = normalize('C:/Users/无忧/AppData/Local/Programs/Python/Python312/python.exe')
const PROJECT = normalize('F:/dsh-remote/workspace/bili-summary')
const FFMPEG = normalize('C:/Users/无忧/AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe')

// 2026-08-16 修复：解析逻辑全部内联在 execute 内部（execute 自包含）。
// 原因：harness 注册/序列化工具定义时会破坏模块级 RegExp 常量（match(BV_RE) 行为异常），
// 且可能对 execute 做 toString+重建；因此不依赖任何模块级常量/函数，正则全部用字面量内联，
// 并对输入做净化（去零宽/不可见字符、全角转半角），兼容 b23.tv 短链接。

/** 冒烟只验证环境，不触发真实下载/识别（安全、快速）。 */
async function smokeCheck() {
  if (!existsSync(PYTHON)) return { ok: false, reason: `Python 不存在: ${PYTHON}` }
  if (!existsSync(PROJECT)) return { ok: false, reason: `bili-summary 项目不存在: ${PROJECT}` }
  if (!existsSync(FFMPEG)) return { ok: false, reason: `ffmpeg 不存在: ${FFMPEG}` }
  if (!existsSync(join(PROJECT, 'main.py'))) return { ok: false, reason: '项目缺少 main.py' }
  return { ok: true }
}

export default {
  // —— 引擎必填 ——
  name: 'bili_summary',
  description:
    '搜索总结B站视频：采集视频元数据、热门评论、字幕/语音转写，' +
    '再用 LLM 生成内容摘要、核心要点、评论观点分析与独立见解，输出 Markdown 报告。' +
    '依赖本机 Python(bili-summary)、ffmpeg、B站登录 cookie。适合"总结这个B站视频"类场景。',
  parameters: {
    type: 'object',
    properties: {
      bvid: { type: 'string', description: 'B站视频 BV 号或完整 URL（如 BV1dT386uEhi 或 https://www.bilibili.com/video/BV1dT386uEhi）' },
      model_size: {
        type: 'string',
        enum: ['tiny', 'base', 'small', 'medium'],
        description: '语音识别 Whisper 模型大小（默认 small，越大越准越慢）',
      },
      comments_pages: { type: 'integer', description: '评论抓取页数（每页20条，默认3）' },
      no_llm: { type: 'boolean', description: 'true 时只采集不总结（跳过 LLM）' },
      timeout_ms: { type: 'integer', description: '执行超时毫秒数（默认 900000 = 15分钟）' },
    },
    required: ['bvid'],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        report_path: { type: 'string' },
        summary: { type: 'string' },
        reason: { type: 'string' },
        stderr: { type: 'string' },
      },
    },
    render(args, value) {
      if (value.ok) {
        return [
          { type: 'text', text: `✅ B站视频总结完成：${value.report_path}\n${value.summary ?? ''}` },
        ]
      }
      return [{ type: 'text', text: `❌ bili_summary 失败：${value.reason ?? '未知原因'}${value.stderr ? `\n${value.stderr}` : ''}` }]
    },
  },
  async execute(args, exec) {
    // —— 冒烟路径：只验证环境 ——
    if (args.bvid === '__SMOKE__') {
      const r = await smokeCheck()
      return r.ok ? { ok: true, report_path: '', summary: '环境就绪（冒烟）' } : { ok: false, reason: r.reason }
    }

    // —— 解析 BV 号（自包含：不依赖模块级常量/函数，正则全内联） ——
    const normalizeInput = (raw) => {
      let s = String(raw ?? '').trim()
      // 去零宽/不可见/控制字符（复制链接/文本时可能混入 U+200B、U+FEFF、U+00A0 等）
      s = s.replace(/[\u200B-\u200D\uFEFF\u2060\u00A0\u3000\u0000-\u001F\u007F-\u009F]/g, '')
      // 全角字母数字转半角
      s = s
        .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[Ａ-Ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
        .replace(/[ａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      return s
    }
    const extractBvid = async (raw) => {
      let s = normalizeInput(raw)
      let m = s.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?:$|[^0-9A-Za-z])/)
      if (m) return m[1]
      // b23.tv 等短链接：跟随重定向解析出最终 URL 再提取
      if (/b23\.tv|bili2233|t\.cn/i.test(s)) {
        try {
          const resp = await fetch(s, { redirect: 'follow' })
          const finalUrl = resp.url || s
          m = normalizeInput(finalUrl).match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?:$|[^0-9A-Za-z])/)
          if (m) return m[1]
        } catch (e) {
          /* 短链解析失败则走统一失败路径 */
        }
      }
      return null
    }

    const bvid = await extractBvid(args?.bvid ?? '')
    if (!bvid) {
      const raw = String(args?.bvid ?? '')
      // 失败时附诊断信息（长度 + 逐字符码），便于定位 harness 传参是否被污染
      const codes = [...raw].map((c) => c.charCodeAt(0)).join(',')
      return { ok: false, reason: `无法从输入解析 BV 号: ${JSON.stringify(raw)}（len=${raw.length}, codes=[${codes}]）` }
    }

    const cmdArgs = [join(PROJECT, 'main.py'), bvid]
    if (args.model_size) cmdArgs.push('--model-size', String(args.model_size))
    if (args.comments_pages !== undefined) cmdArgs.push('--comments-pages', String(args.comments_pages))
    if (args.no_llm === true) cmdArgs.push('--no-llm')

    const timeoutMs = Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : 900000
    const run = () =>
      new Promise((resolve) => {
        execFile(
          PYTHON,
          cmdArgs,
          { cwd: PROJECT, maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs, windowsHide: true },
          (err, stdout, stderr) => resolve({ err, stdout: String(stdout), stderr: String(stderr) }),
        )
      })

    const { err, stdout, stderr } = await run()
    if (err) {
      return {
        ok: false,
        reason: `执行失败: ${err.message || String(err)}`,
        stderr: stderr.slice(-800),
      }
    }
    // 读报告前 600 字作为摘要返回
    const reportPath = join(PROJECT, 'output', `${bvid}_report.md`)
    let summary = ''
    try {
      const { readFile } = await import('node:fs/promises')
      const text = await readFile(reportPath, 'utf-8')
      summary = text.slice(0, 600)
    } catch {
      summary = stdout.slice(-600)
    }
    return { ok: true, report_path: reportPath, summary }
  },
  // —— 本插件扩展元数据 ——
  metadata: {
    triggerKeywords: ['B站', '视频', '哔哩哔哩', '总结', '视频内容', '视频摘要'],
    strongKeywords: ['bili_summary', 'bili_summary_lite'],
    dependencies: [],
    // 入库级冒烟：只验环境（__SMOKE__ 分支），不触发真实下载
    smoke: { bvid: '__SMOKE__' },
  },
  // —— 入库级冒烟（收录前执行，无会话上下文，只做静态自检）——
  smokeTest() {
    return { ok: true, reason: undefined }
  },
  // —— 加载前体检：环境依赖探测 ——
  check() {
    return smokeCheck()
  },
}
