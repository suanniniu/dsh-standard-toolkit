# toolbox/custom/ —— 自定义工具分类

本目录用于放置**用户自定义工具**的定义文件，与 file/、network/、media/、system/ 等内置分类隔离。

## 约定

1. 每个工具一个 `.js` 文件，ESM，`export default` 一个定义对象。
2. 定义对象字段与内置工具完全一致（见 `custom-example.js` 模板）：
   - `name`：全局唯一、语义化（建议 `custom_` 前缀）
   - `description`：模型可读说明
   - `parameters`：JSON Schema 风格
   - `output: { schema, render }`：render 返回 `[{ type: 'text', text }]`
   - `execute(args, exec)`：可用 `exec.agent` 取会话上下文
   - `metadata: { triggerKeywords, strongKeywords, dependencies?, smoke? }`
   - `check?(ctx)`：加载前体检
   - `smokeTest?()`：入库冒烟自检钩子——收录进暂存区前执行，返回 `{ok:false, reason}` 或抛错则**拒绝收录**
   - `metadata.smoke`：入库冒烟执行参数——收录前用该参数真实调用 `execute()` 一次试跑，失败则拒绝收录
   - 冒烟**只在入库时执行一次**（测试通过才加入插件）；使用阶段（load_tool）直接加载，不再重复测试
3. 依赖外部命令的工具：在 `metadata.dependencies` 声明（如 `[{ command: 'ffmpeg', reason: '...' }]`），并在 `check(ctx)` 中做 PATH 探测。
4. 文件命名：小写中划线（如 `custom-example.js`）。

## 示例

- `custom-example.js`：`custom_echo` 工具模板，可直接复制改写。

## 极简模式（与 dsh 默认初始工具一致）

每轮会话开始时，插件白名单（`CORE_ALLOW`）只放 **dsh 极简模式的 6 个初始工具**：
`bash`、`read`、`write`、`edit`、`todo_write`、`subagent`（对应 dsh 的 bash/fs/todo/
subagent 概念，fs 实际拆为 read/write/edit；`read_image` 预计不可见不入白名单）。
其余工具——包括 jobs 后台任务与全部扩展工具——一律不暴露，出现在「工具名录」中，
模型需要时 `load_tool(name)` 按需恢复可见性；会话结束随会话回收。

## 工具名录（模型预知，极简信息）

会话启动时，插件把**可调取的扩展工具名录**（工具名 + 功能类型 + 一句话描述，不披露完整
schema）注入系统提示 section「Standard ToolKit 工具名录」。模型因此预先知道有哪些工具，
会话中需要时**自主调用 `load_tool(name)` 调取**，加载后立即可用；会话结束工具随会话自动回收，
用户全程无感。

- 名录来源：`toolbox/` 收录工具（通过入库冒烟者）+ 雷达收录的全局扩展工具。
- 名录随会话销毁自动移除（per-agent 注册）；引擎不支持时降级为全局注册（每进程一次）。
- 验证脚本：`tests/verify.mjs`（分类 / 规范审查 / 冒烟 / 名录）。
