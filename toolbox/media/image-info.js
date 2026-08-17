// toolbox/media/image-info.js
// 分类：media —— 媒体信息示例工具（演示外部命令依赖的声明与预检）
// 功能：调用 ffprobe 读取本地图片/音视频文件的元信息（格式、尺寸、时长、码率等）。
// 依赖：外部命令 ffprobe（随 ffmpeg 发行）。metadata.dependencies 声明 + check(ctx) 做 PATH 探测，
//       index.js 的 tryRegister 在加载前调用 check 决定是否注册。
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

// PATH 探测：逐个 PATH 目录检查可执行文件是否存在（Windows 追加 .exe/.cmd）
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

export default {
  // —— 引擎必填 ——
  name: 'media_image_info',
  description:
    '读取本地媒体文件（图片/音视频）的元信息：格式、编码、分辨率、时长、码率等。' +
    '依赖外部命令 ffprobe（ffmpeg 套件）。适合“查看图片尺寸、视频时长、音频格式”等场景。',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: '本地媒体文件绝对路径' },
    },
        required: ['path'],
additionalProperties: false,
  },
  output: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ok: { type: 'boolean' },
        file: { type: 'string' },
        format: {
          type: 'object',
          additionalProperties: true,
          properties: {
            format_name: { type: 'string' },
            duration: { type: 'string' },
            size: { type: 'string' },
            bit_rate: { type: 'string' },
          },
        },
        streams: { type: 'array', items: { type: 'object', additionalProperties: true } },
        error: { type: 'string' },
      },
    },
    render(args, value) {
      if (!value.ok) return [{ type: 'text', text: `media_image_info 失败：${value.error ?? '未知错误'}` }]
      const fmt = value.format || {}
      const first = Array.isArray(value.streams) && value.streams[0] ? value.streams[0] : {}
      const dims = first.width && first.height ? `${first.width}x${first.height}` : '未知'
      const parts = [
        `文件：${value.file}`,
        `格式：${fmt.format_name ?? '未知'}`,
        `分辨率：${dims}`,
        `时长：${fmt.duration ? Number(fmt.duration).toFixed(2) + 's' : '未知'}`,
        `大小：${fmt.size ? (Number(fmt.size) / 1024).toFixed(1) + 'KB' : '未知'}`,
      ]
      return [{ type: 'text', text: parts.join('\n') }]
    },
  },
  async execute(args, exec) {
    const agent = exec.agent
    if (!agent) throw new Error('media_image_info requires an owning agent session')

    const file = String(args.path ?? '')
    if (!file) return { ok: false, error: 'path 不能为空' }
    if (!isAbsolute(file)) return { ok: false, error: 'path 必须是绝对路径' }
    if (!existsSync(file)) return { ok: false, error: `文件不存在：${file}` }

    // 允许通过 exec.bin 注入 ffprobe 路径，否则按 PATH 查找
    const probe = (exec.bin && exec.bin.ffprobe) || findOnPath('ffprobe')
    if (!probe) return { ok: false, error: '未找到 ffprobe，请安装 ffmpeg 并加入 PATH' }

    const r = spawnSync(probe, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    })
    if (r.error) return { ok: false, error: r.error.message }
    if (r.status !== 0) return { ok: false, error: (r.stderr || '').trim() || `ffprobe 退出码 ${r.status}` }

    let data
    try {
      data = JSON.parse(r.stdout || '{}')
    } catch (e) {
      return { ok: false, error: 'ffprobe 输出无法解析为 JSON' }
    }
    return { ok: true, file, format: data.format ?? {}, streams: data.streams ?? [] }
  },
  // —— 本插件扩展元数据 ——
  metadata: {
    triggerKeywords: ['图片信息', '图片尺寸', '视频时长', '音频格式', '媒体信息', 'ffprobe'],
    strongKeywords: ['media_image_info'],
    // 依赖声明：需要外部命令 ffprobe（含 PATH 探测的 check 预检）
    dependencies: [{ command: 'ffprobe', reason: '读取媒体元信息需要 ffprobe（ffmpeg 套件）' }],
  },
  // —— 入库级冒烟：收录前执行，验证依赖可用（此处=ffprobe 存在），失败拒绝入库 ——
  smokeTest() {
    const probe = findOnPath('ffprobe')
    if (!probe) return { ok: false, reason: 'PATH 中未找到 ffprobe，media_image_info 拒绝入库（需安装 ffmpeg）' }
    return { ok: true, reason: undefined }
  },
  // —— 可选：加载前体检（tryRegister 预检调用）——
  check(ctx) {
    const probe = findOnPath('ffprobe')
    if (!probe) return { ok: false, reason: 'PATH 中未找到 ffprobe，media_image_info 将不注册' }
    return { ok: true, reason: undefined }
  },
}
