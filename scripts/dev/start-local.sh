#!/bin/zsh

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
BACKEND_PORT=5679
FRONTEND_PORT=3013
DRY_RUN="${NOX_DRY_RUN:-0}"

require_dependencies() {
  local service_dir="$1"
  local install_hint="$2"

  if [[ ! -d "$service_dir/node_modules" ]]; then
    echo "缺少依赖：$service_dir/node_modules"
    echo "先执行：$install_hint"
    exit 1
  fi
}

is_listening() {
  local port="$1"
  lsof -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
}

port_owner() {
  local port="$1"
  lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -n +2 | head -n 1
}

open_terminal_window() {
  local title="$1"
  local service_dir="$2"
  local service_cmd="$3"
  local shell_cmd escaped

  shell_cmd=$(printf 'printf "\\033]1;%s\\007"; cd %q && %s' "$title" "$service_dir" "$service_cmd")

  if [[ "$DRY_RUN" == "1" ]]; then
    echo "[dry-run] $shell_cmd"
    return
  fi

  escaped=${shell_cmd//\\/\\\\}
  escaped=${escaped//\"/\\\"}

  osascript \
    -e 'tell application "Terminal"' \
    -e 'activate' \
    -e "do script \"$escaped\"" \
    -e 'end tell' >/dev/null
}

start_service() {
  local name="$1"
  local service_dir="$2"
  local port="$3"
  local service_cmd="$4"

  if is_listening "$port"; then
    echo "$name 已在运行：$(port_owner "$port")"
    return
  fi

  echo "启动 $name..."
  open_terminal_window "$name" "$service_dir" "$service_cmd"
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "这个快捷启动脚本当前只给 macOS 用。"
  echo "手动启动："
  echo "  cd backend && npm run dev"
  echo "  cd frontend && npm run dev"
  exit 1
fi

echo "NOX 本地开发启动器"

require_dependencies "$BACKEND_DIR" "cd \"$ROOT_DIR/backend\" && npm install"
require_dependencies "$FRONTEND_DIR" "cd \"$ROOT_DIR/frontend\" && npm install"

start_service "NOX Backend" "$BACKEND_DIR" "$BACKEND_PORT" "npm run dev"
sleep 0.5
start_service "NOX Frontend" "$FRONTEND_DIR" "$FRONTEND_PORT" "npm run dev"

if [[ "$DRY_RUN" != "1" ]]; then
  echo "前端：http://localhost:$FRONTEND_PORT"
  echo "后端健康检查：http://localhost:$BACKEND_PORT/api/v1/health"
fi
