#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/knowledge-hub-backend"
FRONTEND_DIR="$ROOT_DIR/knowledge-hub-frontend"
RUNTIME_DIR="${KNOWLEDGE_HUB_RUNTIME_DIR:-$ROOT_DIR/.knowledge-hub-runtime}"
LOG_DIR="$RUNTIME_DIR/logs"
PID_DIR="$RUNTIME_DIR/pids"

BACKEND_PID_FILE="$PID_DIR/backend.pid"
FRONTEND_PID_FILE="$PID_DIR/frontend.pid"
BACKEND_LOG="$LOG_DIR/backend.log"
FRONTEND_LOG="$LOG_DIR/frontend.log"

usage() {
  cat <<'EOF'
Knowledge Hub unified project commands

Usage:
  ./scripts/knowledge-hub.sh install   Install backend and frontend dependencies
  ./scripts/knowledge-hub.sh start     Start Docker infrastructure, then local backend and frontend
  ./scripts/knowledge-hub.sh dev       Alias for start
  ./scripts/knowledge-hub.sh stop      Stop both development processes (keep Docker running)
  ./scripts/knowledge-hub.sh status    Show process status and log locations
  ./scripts/knowledge-hub.sh logs <backend|frontend>
                                      Stream local development service logs
  ./scripts/knowledge-hub.sh build     Build backend and frontend

The same commands are available through pnpm at the project root:
  pnpm run install:all
  pnpm run start
  pnpm run dev
  pnpm run stop
  pnpm run logs:backend
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' was not found." >&2
    exit 1
  fi
}

require_project_dirs() {
  [[ -d "$BACKEND_DIR" ]] || { echo "Error: backend directory not found: $BACKEND_DIR" >&2; exit 1; }
  [[ -d "$FRONTEND_DIR" ]] || { echo "Error: frontend directory not found: $FRONTEND_DIR" >&2; exit 1; }
}

read_pid() {
  local file="$1"
  [[ -f "$file" ]] && tr -d '[:space:]' < "$file" || true
}

is_running() {
  local pid="$1"
  [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null
}

is_port_listening() {
  local port="$1"
  command -v lsof >/dev/null 2>&1 &&
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
}

stop_pid_file() {
  local file="$1"
  local pid
  pid="$(read_pid "$file")"
  if is_running "$pid"; then
    kill "$pid" 2>/dev/null || true
    for _ in {1..20}; do
      is_running "$pid" || break
      sleep 0.25
    done
    if is_running "$pid"; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$file"
}

stop_services() {
  stop_pid_file "$BACKEND_PID_FILE"
  stop_pid_file "$FRONTEND_PID_FILE"
  echo "Knowledge Hub development services stopped."
}

install_dependencies() {
  require_command pnpm
  require_project_dirs
  echo "Installing backend dependencies..."
  (cd "$BACKEND_DIR" && pnpm install --frozen-lockfile)
  echo "Installing frontend dependencies..."
  (cd "$FRONTEND_DIR" && pnpm install --frozen-lockfile)
  echo "Dependencies installed."
}

start_service() {
  local name="$1"
  local directory="$2"
  local pid_file="$3"
  local log_file="$4"
  shift 4

  (cd "$directory" && exec "$@") >"$log_file" 2>&1 &
  echo "$!" > "$pid_file"
  echo "$name started (pid $(cat "$pid_file")); log: $log_file"
}

start_services() {
  require_command pnpm
  require_command docker
  require_project_dirs

  local existing_backend existing_frontend
  existing_backend="$(read_pid "$BACKEND_PID_FILE")"
  existing_frontend="$(read_pid "$FRONTEND_PID_FILE")"
  if is_running "$existing_backend" && is_running "$existing_frontend"; then
    echo "Knowledge Hub is already running."
    echo "Backend:  http://127.0.0.1:3000"
    echo "Frontend: http://127.0.0.1:5173"
    return 0
  fi
  if is_running "$existing_backend" || is_running "$existing_frontend"; then
    echo "Knowledge Hub is only partially running. Use '$0 status' to inspect it or '$0 stop' before restarting." >&2
    exit 1
  fi

  if ! docker info >/dev/null 2>&1; then
    echo "Error: Docker is not running. Start Docker Desktop or the Docker daemon first." >&2
    exit 1
  fi

  echo "Stopping containerized backend and frontend if present..."
  docker compose -f "$ROOT_DIR/docker-compose.yml" stop backend frontend
  echo "Starting Docker infrastructure and waiting for it to be ready..."
  docker compose -p knowledge-hub -f "$ROOT_DIR/compose.infrastructure.yml" up -d --wait

  mkdir -p "$LOG_DIR" "$PID_DIR"
  rm -f "$BACKEND_PID_FILE" "$FRONTEND_PID_FILE"

  start_service "Backend" "$BACKEND_DIR" "$BACKEND_PID_FILE" "$BACKEND_LOG" \
    pnpm run start:dev
  start_service "Frontend" "$FRONTEND_DIR" "$FRONTEND_PID_FILE" "$FRONTEND_LOG" \
    pnpm run dev -- --host 127.0.0.1

  echo ""
  echo "Backend:  http://127.0.0.1:3000"
  echo "Frontend: http://127.0.0.1:5173"
  echo "Press Ctrl+C to stop both services."
  echo ""

  cleanup() {
    stop_services
  }
  trap cleanup INT TERM EXIT

  while true; do
    local backend_pid frontend_pid
    backend_pid="$(read_pid "$BACKEND_PID_FILE")"
    frontend_pid="$(read_pid "$FRONTEND_PID_FILE")"
    if ! is_running "$backend_pid"; then
      echo "Backend stopped unexpectedly. Last log lines:" >&2
      tail -n 30 "$BACKEND_LOG" >&2 || true
      exit 1
    fi
    if ! is_running "$frontend_pid"; then
      echo "Frontend stopped unexpectedly. Last log lines:" >&2
      tail -n 30 "$FRONTEND_LOG" >&2 || true
      exit 1
    fi
    sleep 2
  done
}

show_status() {
  local backend_pid frontend_pid
  backend_pid="$(read_pid "$BACKEND_PID_FILE")"
  frontend_pid="$(read_pid "$FRONTEND_PID_FILE")"
  printf 'Backend:  '
  if is_running "$backend_pid"; then
    echo "running (pid $backend_pid)"
  elif is_port_listening 3000; then
    echo "running (listening on 127.0.0.1:3000)"
  else
    echo "stopped"
  fi
  printf 'Frontend: '
  if is_running "$frontend_pid"; then
    echo "running (pid $frontend_pid)"
  elif is_port_listening 5173; then
    echo "running (listening on 127.0.0.1:5173)"
  else
    echo "stopped"
  fi
  echo "Logs: $LOG_DIR"
}

stream_logs() {
  local target="${1:-}"
  local log_file
  case "$target" in
    backend) log_file="$BACKEND_LOG" ;;
    frontend) log_file="$FRONTEND_LOG" ;;
    *)
      echo "Usage: $0 logs <backend|frontend>" >&2
      exit 2
      ;;
  esac

  mkdir -p "$LOG_DIR"
  touch "$log_file"
  echo "Streaming $target logs: $log_file"
  tail -n 100 -F "$log_file"
}

build_projects() {
  require_command pnpm
  require_project_dirs
  echo "Building backend..."
  (cd "$BACKEND_DIR" && pnpm run build)
  echo "Building frontend..."
  (cd "$FRONTEND_DIR" && pnpm run build)
  echo "Build completed."
}

command_name="${1:-help}"
case "$command_name" in
  install) install_dependencies ;;
  start|dev) start_services ;;
  stop) stop_services ;;
  status) show_status ;;
  logs) stream_logs "${2:-}" ;;
  build) build_projects ;;
  help|-h|--help) usage ;;
  *) echo "Unknown command: $command_name" >&2; usage >&2; exit 2 ;;
esac
