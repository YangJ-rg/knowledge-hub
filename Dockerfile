ARG NODE_VERSION=22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ARG PNPM_VERSION=10.33.0

FROM docker.io/library/node:${NODE_VERSION} AS node-base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

FROM node-base AS backend-deps
WORKDIR /workspace/knowledge-hub-backend
COPY knowledge-hub-backend/package.json knowledge-hub-backend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM backend-deps AS backend-build
COPY docker/build-notices.mjs /build-notices.mjs
COPY knowledge-hub-backend/ ./
RUN pnpm run build && CI=true pnpm prune --prod --ignore-scripts \
    && node /build-notices.mjs && find dist -name '*.map' -delete \
    && test -s dist/scripts/grant-platform-admin.js \
    && test -s dist/src/config/typeorm-data-source.js \
    && test -s dist/src/main.js

FROM docker.io/library/node:${NODE_VERSION} AS backend
COPY --from=backend-build /packages.json /usr/share/doc/knowledge-hub/packages.json
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/knowledge-hub/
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
RUN test -w /data/code-repositories && test -w /tmp \
    && test -r dist/scripts/grant-platform-admin.js && test -r node_modules/typeorm/cli.js
EXPOSE 3000
ENTRYPOINT ["knowledge-hub-entrypoint"]
CMD ["node", "dist/src/main.js"]

FROM node-base AS frontend-build
WORKDIR /workspace/knowledge-hub-frontend
COPY knowledge-hub-frontend/package.json knowledge-hub-frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY knowledge-hub-frontend/ ./
COPY docker/build-notices.mjs /build-notices.mjs
RUN pnpm run build && node /build-notices.mjs

FROM docker.io/library/nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce AS frontend
COPY --from=frontend-build /packages.json /usr/share/doc/knowledge-hub/packages.json
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/knowledge-hub/
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=frontend-build /workspace/knowledge-hub-frontend/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
