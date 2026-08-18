# vendor/dsh-toolkit — 第三方工具源码（vendored）

本目录是 [omdsh-dev/dsh-toolkit](https://github.com/omdsh-dev/dsh-toolkit)
（MIT License，Copyright (c) 2026 whiteicey）的**只读源码副本**，供本插件
内部 `toolbox/*/*.js` 包装器 import 使用。**随 npm 包发布**（包装器以相对路径
加载，缺少本目录包会无法注册对应工具），不参与构建。

- **来源**: https://github.com/omdsh-dev/dsh-toolkit
- **许可**: MIT —— 见本目录 `LICENSE`（上游版权声明按 MIT 要求保留）
- **变更约束**: 请勿手工修改本目录文件；工具实现以 `src/`/`packages/` 为准，
  需要升级时从上游重新拉取替换整个 `vendor/dsh-toolkit/`。
- **用途**: 保持本插件零 npm 依赖（不引入 dsh-toolkit 安装链），按需 vendored
  子集：calculator / csv / diff / encoding / json / markdown / regex / schema / stat / time。

`toolbox/custom/` 与 `toolbox/system/` 下由 `migrate-dsh-toolkit` 生成的
包装器（7 行）按分类加载对应工具定义：import 后调用其 `apply(ctx)` 捕获
`tools.register(def)` 产物再导出。