#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""dsh-standard-toolkit 极简安装（跨平台实现，install.bat / install.sh 均调用）。

用法:
    python stk-install.py [--runtime <dsh-runtime目录>] [--mode auto|manual]

行为（幂等，可重复执行）:
    1. 前置检查：目标 runtime 存在、cordis.yml 存在
    2. 把插件（脚本所在目录自身）复制到 <runtime>/standard-toolkit
       （已存在且完整则跳过；排除安装脚本/README/LICENSE/docs/.git 等非运行文件）
    3. 检查 <runtime>/cordis.yml：未挂载 standard-toolkit 则注入（仅限纯序列 yaml）
    4. 输出验证 + 重启提示

默认目标 runtime：脚本目录的父目录（若其含 cordis.yml）；否则必须用 --runtime 显式指定。
"""
import argparse
import shutil
import sys
from pathlib import Path

EXCLUDE = {  # 复制到 runtime 时排除的非运行文件
    "install.sh", "install.bat", "stk-install.py",
    "README.md", "LICENSE", ".gitignore", ".github", "docs",
}
NEEDED = ["index.js", "hooks/match.js", "hooks/lifecycle.js", "toolbox", "package.json"]


def main() -> int:
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--runtime", default=None, help="目标 dsh runtime 目录")
    ap.add_argument("--mode", default="auto", choices=["auto", "manual"])
    args, _ = ap.parse_known_args()

    script_dir = Path(__file__).resolve().parent
    default_target = script_dir.parent
    target_runtime = Path(args.runtime).resolve() if args.runtime else (
        default_target if (default_target / "cordis.yml").is_file() else None
    )
    plugin_dst = target_runtime / "standard-toolkit" if target_runtime else None
    cordis = target_runtime / "cordis.yml" if target_runtime else None

    print("=== dsh-standard-toolkit 极简安装 ===")
    print(f"插件源 : {script_dir}")
    print(f"目标   : {target_runtime if target_runtime else '(未指定)'}")
    print(f"mode   : {args.mode}")

    if target_runtime is None:
        print("[X] 未指定目标 runtime，且脚本父目录不含 cordis.yml")
        print("    用法: install.bat --runtime D:\\path\\to\\dsh\\runtime  或  ./install.sh /path/to/dsh/runtime")
        return 1
    if not target_runtime.is_dir():
        print(f"[X] 目标 runtime 目录不存在: {target_runtime}")
        return 1
    if not cordis.is_file():
        print(f"[X] 目标 cordis.yml 不存在: {cordis}（不是有效的 dsh runtime）")
        return 1

    # 2) 复制插件（源=脚本所在目录自身，排除非运行文件）
    if (plugin_dst / "index.js").exists():
        missing = [f for f in NEEDED if not (plugin_dst / f).exists()]
        if missing:
            print(f"[!] 插件目录不完整，重新复制... 缺失: {', '.join(missing)}")
            shutil.rmtree(plugin_dst, ignore_errors=True)
            _copy_plugin(script_dir, plugin_dst)
            print(f"[OK] 插件已复制到 {plugin_dst}")
        else:
            print(f"[OK] 插件已存在且完整（{plugin_dst}），跳过复制")
    else:
        if plugin_dst.exists():
            shutil.rmtree(plugin_dst, ignore_errors=True)
        _copy_plugin(script_dir, plugin_dst)
        print(f"[OK] 插件已复制到 {plugin_dst}")

    # 3) cordis.yml 挂载注入（幂等）
    text = cordis.read_text(encoding="utf-8")
    if "- id: standard-toolkit" in text:
        print("[OK] cordis.yml 已挂载 standard-toolkit，跳过注入")
    else:
        for ln in text.splitlines():
            s = ln.rstrip()
            if not s or s.lstrip().startswith("#") or s.strip() == "---":
                continue
            if not (s.startswith("- ") or s.startswith("  ")):
                print(f"[X] cordis.yml 非纯序列结构（存在顶层键: {s[:60]}），拒绝自动注入")
                print("    请手动在插件列表末尾添加 standard-toolkit 挂载（参考 README）")
                return 1
        block = (
            "\n# --- dsh-standard-toolkit: 全局智能工具管家（由 stk-install 自动注入） ---\n"
            "- id: standard-toolkit\n"
            "  name: './standard-toolkit/index.js'\n"
            "  config:\n"
            f"    mode: {args.mode}\n"
        )
        with cordis.open("a", encoding="utf-8") as f:
            f.write(block)
        print(f"[OK] cordis.yml 已注入挂载（mode={args.mode}）")

    # 4) 验证
    print("")
    print("=== 验证 ===")
    if (plugin_dst / "index.js").exists():
        print("[OK] index.js 存在")
    if (plugin_dst / "toolbox").is_dir():
        n = sum(1 for p in (plugin_dst / "toolbox").rglob("*.js"))
        print(f"[OK] toolbox 目录存在（工具数: {n}）")
    for ln in text.splitlines():
        if ln.startswith("- id: standard-toolkit"):
            print(f"  挂载: {ln}")
        elif ln.startswith("  ") and "standard-toolkit" in ln:
            print(f"  挂载: {ln.strip()}")
    print("")
    print("[OK] 安装完成。重启 dsh bridge/runtime 后生效；")
    print(f"     启动日志应出现: [standard-toolkit] 已启动 mode={args.mode} 暂存区=N 雷达=M")
    return 0


def _copy_plugin(src: Path, dst: Path) -> None:
    dst.mkdir(parents=True, exist_ok=True)
    for item in src.iterdir():
        if item.name in EXCLUDE:
            continue
        target = dst / item.name
        if item.is_dir():
            shutil.copytree(item, target, dirs_exist_ok=True)
        else:
            shutil.copy2(item, target)


if __name__ == "__main__":
    sys.exit(main())
