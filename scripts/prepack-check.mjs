#!/usr/bin/env node
/**
 * prepack-check：发版前守卫，防止上次踩过的坑复发。
 * 由 `npm run prepack`（发版 npm pack/publish 前自动运行）调用。
 *
 * 静态断言 package.json 的 files / scripts.test，捕获三类回归：
 *   1. 解耦违规：files 不得包含 toolbox/——工具是独立资产，npm 包只发插件核
 *      （v1.1.0 起策略：插件 = index.js 框架本身；工具不随包发布，避免本机
 *      专用工具/环境依赖混入公开包）。
 *   2. 功能缺失：files 必须包含 skills/（v2.6 authoring 指南 SKILL.md，漏了安装后变死链）。
 *   3. 真机验证：scripts.test 必须包含 verify-live.mjs。
 *
 * 不用 npm pack 递归调用，避免 prepack 自触发循环；断言 files 数组即可等价覆盖。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgPath = path.join(here, '..', 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

const errors = [];
const files = pkg.files || [];
const test = pkg.scripts?.test || '';

// 规则 1：toolbox/ 不得打包（工具与插件解耦，npm 包只发插件核）
if (files.includes('toolbox/')) {
  errors.push("files 包含 'toolbox/'（解耦违规：工具不随插件发布，见 v1.1.0 发布策略）");
}

// 规则 2：skills/ 必须打包（功能）
if (!files.includes('skills/')) {
  errors.push("files 缺少 'skills/'（v2.6 authoring 指南 SKILL.md 打不进包，安装后为死链）");
}

// 规则 3：test 脚本必须覆盖真机验证
if (!/verify-live\.mjs/.test(test)) {
  errors.push("scripts.test 缺少 verify-live.mjs（真机验证未纳入 npm test）");
}

if (errors.length) {
  console.error('✗ prepack-check 未通过：');
  for (const e of errors) console.error(`  - ${e}`);
  console.error('请先修复 package.json。');
  process.exit(1);
}

console.log('✓ prepack-check 通过：files 不含 toolbox/（插件核纯净）、包含 skills/，npm test 含 verify-live');
