#!/usr/bin/env bash
# =============================================================================
# dsh-standard-toolkit 极简安装入口（Linux / macOS / git-bash）
# 实际安装逻辑见同目录 stk-install.py（install.bat 为 Windows 入口，同一实现）
#
# 用法：
#   ./install.sh --runtime /path/to/dsh/runtime [--mode auto|manual]
#   无 --runtime 时默认装到脚本父目录（若其含 cordis.yml，即插件位于 <runtime>/standard-toolkit 的现状）
# =============================================================================
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# MSYS 风格路径 → Windows 路径（原生 python 解析），Linux/macOS 下 cygpath 不存在则原样
if command -v cygpath >/dev/null 2>&1; then SCRIPT_DIR="$(cygpath -w "$SCRIPT_DIR")"; fi

ARGS=()
PREV=""
for a in "$@"; do
  # MSYS/git-bash 风格路径（/tmp/... /f/...）→ Windows 路径，供原生 python 解析
  if [[ "$PREV" == "--runtime" && "$a" == /* ]] && command -v cygpath >/dev/null 2>&1; then
    a="$(cygpath -w "$a")"
  fi
  ARGS+=("$a")
  PREV="$a"
done

exec python "$SCRIPT_DIR/stk-install.py" "${ARGS[@]}"
