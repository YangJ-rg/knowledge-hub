#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

require_docker() {
  command -v docker >/dev/null 2>&1 || {
    echo "Error: Docker is not installed." >&2
    exit 1
  }
  docker info >/dev/null 2>&1 || {
    echo "Error: Docker daemon is not running." >&2
    exit 1
  }
}

build_local() {
  local env_args=()
  if [[ ! -f "$ROOT_DIR/.env" ]]; then
    env_args=(--env-file "$ROOT_DIR/.env.example")
  fi

  docker compose \
    --project-directory "$ROOT_DIR" \
    --file "$ROOT_DIR/docker-compose.yml" \
    "${env_args[@]}" \
    build backend frontend es mineru
}

pull_images() {
  docker compose \
    --project-directory "$ROOT_DIR" \
    --file "$ROOT_DIR/docker-compose.yml" \
    pull backend frontend es mineru
}

case "${1:-build}" in
  build) require_docker; build_local ;;
  push) exec node "$ROOT_DIR/scripts/docker-release.mjs" "${@:2}" ;;
  pull) require_docker; pull_images ;;
  *) echo "Usage: $0 {build|push|pull}" >&2; exit 2 ;;
esac
