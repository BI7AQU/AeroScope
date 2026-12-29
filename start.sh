#!/usr/bin/env bash
# AeroScope ADS-B Radar one-click launcher (macOS / Linux).
# Usage: ./start.sh [feed-host] [feed-port] [web-port]   (defaults: 127.0.0.1 30003 8090)
set -euo pipefail
cd "$(dirname "$0")"

FEED_HOST="${1:-}"
FEED_PORT="${2:-}"
WEB_PORT="${3:-}"

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 Node.js，请先安装 Node.js 20+： https://nodejs.org/"
  exit 1
fi

if [ -z "$FEED_HOST" ]; then
  read -r -p "数据源地址 [127.0.0.1]: " FEED_HOST || FEED_HOST=""
  read -r -p "数据源端口 [30003]: " FEED_PORT || FEED_PORT=""
  read -r -p "Web页面端口 [8090]: " WEB_PORT || WEB_PORT=""
fi
export RTL1090_HOST="${FEED_HOST:-127.0.0.1}"
export RTL1090_PORT="${FEED_PORT:-30003}"
export PORT="${WEB_PORT:-8090}"

if [ ! -d node_modules/express ]; then
  echo "[安装] 首次运行，正在安装依赖..."
  npm install --no-audit --no-fund
fi

if [ ! -f dist/index.html ]; then
  echo "[构建] 正在构建前端页面..."
  npm run build
fi

echo "[启动] 数据源: ${RTL1090_HOST}:${RTL1090_PORT}   Web 页面: http://127.0.0.1:${PORT}"
exec node server/index.js --open
