#!/usr/bin/env node
/**
 * prepack-check：发版前守卫，防止上次踩过的坑复发。
 * 由 `npm run prepack`（发版 npm pack/publish 前自动运行）调用。
 *
 * 静态断言 package.json 的 files / scripts.test，捕获两类回归：
 *   1. 隐私泄露：files 必须显式排除 toolbox/media/bili_summary.js（含本机路径，gitignore 已挡 GitHub，
 *      但 npm pack 只看 files 白名单，若不取反会随包泄露）。
 *   2. 功能缺失：files 必须包含 skills/（v2.6 authoring 指南 SKILL.md，漏了安装后变死链）。
 *   顺带守卫：scripts.test 必须包含 verify-live.mjs（真机验证）。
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

// 规则 1：bili_summary 必须显式排除（隐私）
if (!files.includes('!toolbox/media/bili_summary.js')) {
  errors.push("files 缺少 '!toolbox/media/bili_summary.js'（隐私泄露风险：含本机路径的工具会随 npm 包泄露）");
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

console.log('✓ prepack-check 通过：files 白名单排除 bili_summary、包含 skills/，npm test 含 verify-live');
