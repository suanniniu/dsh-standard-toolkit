---
name: standard-toolkit-tool-authoring
description: 现场打造一个 Standard ToolKit 新工具（经 register_new_tool 入库）。规范、约定、范例与常见坑；在需要造工具、修工具、或 register_new_tool 返回 feedback 需要自修复时使用。
---

# Standard ToolKit 新工具制作规范（作者指南）

用 `register_new_tool` 现场造工具时，遵守下面这套规范，能一次做成、少返工。**推荐流程：先 `intent` + `dryRun` 拿骨架，逐项补齐，再落盘。**

## 推荐流程（三步）

1. **用 intent 起骨架**：`register_new_tool({ intent: '一句话说明你要的工具', dryRun: true })` → 得到一个能过审的骨架（含 name/描述/参数/execute stub）与结构化反馈。
2. **补齐实现**：根据 dryRun 反馈，填 `execute`、`parameters`（每个参数带 type+description）、`output.schema`、`smoke`（真实合法入参）、`triggerKeywords`（≥2 字，贴近口语）。每次可再 `dryRun` 迭代。
3. **落盘入库**：全部绿灯后去掉 `dryRun` 再调一次，正式写入 `toolbox/<分类>/<name>.js` 并注册到当前会话。

## 硬性规范（vetTool 会拦截，失败即拒绝；error 级）

- `name`：`^[a-z][a-z0-9_]*$`（小写字母开头 + 小写字母/数字/下划线），如 `days_between`。
- `execute`：必须存在，形如 `async (args, exec) => ({ ok: true, ... })`，**必须返回 `{ok, ...}`**；出错走 `{ ok: false, reason/error }`，不要裸抛。
- `output.schema`：至少 `{ type:'object', ... }`，字段尽量带 description。
- **服务访问白名单**：execute 里访问 `exec.web` / `exec.bash` / `exec.fs` 等 agent ctx **服务**，必须在 `metadata.injectedServices` 显式声明，否则 vet 拒绝。
- **危险全局禁用**：`require`、`process`、`globalThis`、`child_process`、`eval`、`fetch`、`Function`、`spawn/exec` 一律不可用，会被 vet 拦下；需要系统能力就声明 `injectedServices`。
- `parameters.required` 必须放顶层数组；**属性级 `required` 非法**。

## 软性规范（vetTool 只给 warning，建议补齐）

- `description`：一句话，会披露在名录、用于自动匹配。
- `parameters` 每个属性补 `description`。
- `metadata.smoke`：放一份合法入参，入库时真实试跑一次（不声明则跳过执行级冒烟，仅靠静态审查把关）。
- `triggerKeywords`：≥2 字、贴近口语、避免与已有工具重叠。

## 最小完整范例（calculator 风格）

```js
// 提交给 register_new_tool 的 execute 源码字符串：
async (args, exec) => {
  try {
    const a = Number(args.a); const b = Number(args.b)
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { ok: false, reason: '参数须为数字' }
    return { ok: true, result: a + b, text: `${a} + ${b} = ${a + b}` }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}
```

配套参数：`name='adder'`，`description='两个数相加'`，`parameters={type:'object',properties:{a:{type:'number',description:'加数①'},b:{type:'number',description:'加数②'}},required:['a','b']}`，`output={schema:{type:'object',properties:{ok:{type:'boolean'},result:{type:'number'}}}}`，`smoke={a:1,b:2}`，`triggerKeywords=['加','计算']`。

## 常见坑

- execute 里的 `render` 若要自定义，**必须同步**（返回 ContentBlock[]，不能 async）；不透传则 `output` 只给 `schema`。
- `parameters` 若是官方 `defineTool` 扁平形式 `{ p: {type} }` 会自动归一化，但建议直接给规范形式。
- 工具名若与暂存区/全局已有工具冲突，会被拦截；换个名字。
- dryRun 通过 ≠ 真实入库被批准——落盘那一步才是最后的写入动作。
