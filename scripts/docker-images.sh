#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_IMAGE="${KNOWLEDGE_HUB_BACKEND_IMAGE:-knowledge-hub-backend:latest}"
FRONTEND_IMAGE="${KNOWLEDGE_HUB_FRONTEND_IMAGE:-knowledge-hub-frontend:latest}"
ELASTICSEARCH_IMAGE="${KNOWLEDGE_HUB_ELASTICSEARCH_IMAGE:-knowledge-hub-elasticsearch:8.17.0}"
MINERU_IMAGE="${KNOWLEDGE_HUB_MINERU_IMAGE:-knowledge-hub-mineru:latest}"
PLATFORMS="${DOCKER_PLATFORMS:-linux/amd64,linux/arm64}"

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

push_multiarch() {
  if [[ "$BACKEND_IMAGE" != */* || "$FRONTEND_IMAGE" != */* || "$ELASTICSEARCH_IMAGE" != */* || "$MINERU_IMAGE" != */* ]]; then
    cat >&2 <<EOF
Error: Docker Hub image names must include a namespace before pushing.
Example:
  KNOWLEDGE_HUB_BACKEND_IMAGE=your-user/knowledge-hub-backend:latest \\
  KNOWLEDGE_HUB_FRONTEND_IMAGE=your-user/knowledge-hub-frontend:latest \\
  KNOWLEDGE_HUB_ELASTICSEARCH_IMAGE=your-user/knowledge-hub-elasticsearch:8.17.0 \\
  KNOWLEDGE_HUB_MINERU_IMAGE=your-user/knowledge-hub-mineru:latest \\
  pnpm run docker:push
EOF
    exit 1
  fi

  echo "Building and pushing $BACKEND_IMAGE for $PLATFORMS"
  docker buildx build \
    --platform "$PLATFORMS" \
    --target backend \
    --tag "$BACKEND_IMAGE" \
    --push \
    "$ROOT_DIR"

  echo "Building and pushing $FRONTEND_IMAGE for $PLATFORMS"
  docker buildx build \
    --platform "$PLATFORMS" \
    --target frontend \
    --tag "$FRONTEND_IMAGE" \
    --push \
    "$ROOT_DIR"

  echo "Building and pushing $ELASTICSEARCH_IMAGE for $PLATFORMS"
  docker buildx build \
    --platform "$PLATFORMS" \
    --tag "$ELASTICSEARCH_IMAGE" \
    --push \
    "$ROOT_DIR/knowledge-hub-backend/elasticsearch"

  echo "Building and pushing $MINERU_IMAGE for $PLATFORMS"
  docker buildx build \
    --platform "$PLATFORMS" \
    --tag "$MINERU_IMAGE" \
    --push \
    "$ROOT_DIR/knowledge-hub-backend/mineru"
}

pull_images() {
  docker compose \
    --project-directory "$ROOT_DIR" \
    --file "$ROOT_DIR/docker-compose.yml" \
    pull backend frontend es mineru
}

require_docker
case "${1:-build}" in
  build) build_local ;;
  push) push_multiarch ;;
  pull) pull_images ;;
  *) echo "Usage: $0 {build|push|pull}" >&2; exit 2 ;;
esac
