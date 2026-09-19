#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="${1:?Usage: plan_release.sh <repo-root> [--components backend,frontend]}"
shift
[[ -f "$ROOT_DIR/Dockerfile" && -f "$ROOT_DIR/docker-compose.yml" ]] || {
  echo "Not a Knowledge Hub repository: $ROOT_DIR" >&2
  exit 1
}
exec node "$ROOT_DIR/scripts/docker-release.mjs" --plan "$@"
