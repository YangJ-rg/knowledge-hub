ARG NODE_VERSION=22-bookworm-slim
ARG PNPM_VERSION=10.33.0

FROM node:${NODE_VERSION} AS node-base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

FROM node-base AS backend-deps
WORKDIR /workspace/knowledge-hub-backend
COPY knowledge-hub-backend/package.json knowledge-hub-backend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM backend-deps AS backend-build
COPY knowledge-hub-backend/ ./
RUN pnpm run build && CI=true pnpm prune --prod

FROM node:${NODE_VERSION} AS backend
ENV NODE_ENV=production \
    PORT=3000 \
    RUN_MIGRATIONS=true
WORKDIR /app
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs --create-home knowledgehub
COPY --from=backend-build --chown=knowledgehub:nodejs /workspace/knowledge-hub-backend/package.json ./package.json
COPY --from=backend-build --chown=knowledgehub:nodejs /workspace/knowledge-hub-backend/node_modules ./node_modules
COPY --from=backend-build --chown=knowledgehub:nodejs /workspace/knowledge-hub-backend/dist ./dist
COPY --chown=knowledgehub:nodejs docker/backend-entrypoint.sh /usr/local/bin/knowledge-hub-entrypoint
RUN chmod +x /usr/local/bin/knowledge-hub-entrypoint \
    && mkdir -p /data/code-repositories \
    && chown -R knowledgehub:nodejs /data
USER knowledgehub
EXPOSE 3000
ENTRYPOINT ["knowledge-hub-entrypoint"]
CMD ["node", "dist/src/main.js"]

FROM node-base AS frontend-build
WORKDIR /workspace/knowledge-hub-frontend
COPY knowledge-hub-frontend/package.json knowledge-hub-frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY knowledge-hub-frontend/ ./
RUN pnpm run build

FROM nginx:1.27-alpine AS frontend
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=frontend-build /workspace/knowledge-hub-frontend/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
