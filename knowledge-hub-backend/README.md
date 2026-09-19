# Knowledge Hub Backend

NestJS backend for document upload, parsing, search, RAG retrieval, answer generation, MQ-driven indexing, and optional knowledge graph sync.

## Stack

- API: NestJS 11
- Metadata: PostgreSQL
- Document body: MongoDB
- Queue: RabbitMQ with publisher outbox and retry/failed queues
- Session working memory: dedicated Redis
- Optional semantic long-term memory: self-hosted Mem0 REST Server
- Search/vector index: Elasticsearch
- Object storage: RustFS / S3-compatible storage
- Optional document parser: MinerU
- Optional graph store: Neo4j

## Local Setup

The infrastructure Compose file now lives at the repository root. Before
starting Elasticsearch for the first time, copy the root environment template
and add two independent random passwords to the ignored root `.env` file:

```bash
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Use the two outputs separately:

```dotenv
ELASTICSEARCH_USERNAME=elastic
ELASTICSEARCH_PASSWORD=<a-unique-random-password>
KIBANA_SYSTEM_PASSWORD=<another-unique-random-password>
```

The root `docker-compose.yml` refuses to start Elasticsearch or Kibana when either
password is missing. Do not commit these values or reuse them outside the local
environment.

```bash
pnpm run install:all
docker compose up -d postgres mongodb rabbitmq memory-redis es rustfs
pnpm --dir knowledge-hub-backend run migration:run
pnpm --dir knowledge-hub-backend run start:dev
```

Run these commands from the repository root. The backend, frontend development
server, maintenance scripts, migrations, and Compose all read the root `.env`.
Host-facing variables use addresses such as `localhost`; Compose maps them to
container-only variables such as `MONGO_CONTAINER_URI` and service names such
as `postgres`, `mongodb`, and `es`.

For a lightweight upload-parse check without object storage:

```bash
RUSTFS_ENABLED=false pnpm run start:dev
printf 'hello knowledge hub\n' > /tmp/test-upload.txt
curl -v --max-time 15 -X POST http://localhost:3000/documents/upload/parse \
  -F 'file=@/tmp/test-upload.txt' \
  -F 'authorId=10001' \
  -F 'createBy=10001'
```

## Environment

Use the repository root `.env` as the single configuration source for direct
development, maintenance commands, migrations, and the integrated Compose
deployment. Startup validates numeric ranges, boolean values, required API keys
for explicitly enabled features, and URL-shaped settings.

Important toggles:

- `RABBITMQ_ENABLED=false`: disable RabbitMQ connection and rely on synchronous API behavior only.
- `ELASTICSEARCH_ENABLED=false`: skip ES search/vector writes and reads.
- `ELASTICSEARCH_USERNAME` / `ELASTICSEARCH_PASSWORD`: required credentials for backend search and vector-index access when Elasticsearch is enabled.
- `KIBANA_SYSTEM_PASSWORD`: required password for Kibana's internal `kibana_system` account; it must differ from the Elasticsearch administrator password.
- `RUSTFS_ENABLED=false`: skip original-file upload during parsing.
- `MINERU_ENABLED=true`: call MinerU for enhanced parsing.
- `IMAGE_OCR_ENABLED=true`: call the OpenAI-compatible vision model for uploaded image OCR and image understanding.
- `NEO4J_ENABLED=true`: enable graph sync and graph retrieval.
- The `rerank` entry in the AI Q&A model configuration is the preferred reranker source. Configure an OpenAI-compatible `/reranks` provider such as Alibaba Cloud Model Studio and keep the API key encrypted in PostgreSQL.
- `CROSS_ENCODER_ENABLED=true`: optional legacy fallback for an external TEI-compatible service at `CROSS_ENCODER_API_URL`; no local reranker container is bundled.
- `CODEX_WORKER_ENABLED=true`: enable the resident, database-backed Codex Worker for full-repository read-only analysis. The Worker reads the repository through Codex tools in a sandbox; it does not concatenate the whole repository into a single prompt.
- `CODEX_WORKER_CONCURRENCY` / `CODEX_WORKER_TIMEOUT_MS`: limit concurrent repository analysis tasks and their maximum runtime. Use a small concurrency in production to control model cost and filesystem pressure.
- The `code` model entry in the AI Q&A model configuration takes precedence for Worker model, Base URL, and API Key. The key is decrypted only in memory and passed only to the short-lived Codex subprocess; environment variables remain the fallback for unattended deployments.
- `MODEL_CONFIG_ENCRYPTION_KEY`: independent secret used to encrypt model API keys in PostgreSQL. Set a random value of at least 32 characters in every environment; do not rely on the development JWT secret.
- `AGENT_SECURITY_ENABLED=true`: enable Agent input inspection, prompt-injection markers, output redaction and audit limits.
- `AGENT_SECURITY_BLOCK_HIGH_RISK_INPUT=true`: reject requests that try to override system instructions, retrieve secrets or perform bulk destructive operations.
- `AGENT_SECURITY_MAX_TOOL_CALLS` / `AGENT_SECURITY_TOOL_TIMEOUT_MS`: cap Agent retrieval tool calls and each tool timeout.
- `AGENT_SECURITY_USER_MAX_REQUESTS` / `AGENT_SECURITY_USER_WINDOW_MS`: per-user Agent request rate limit. Production multi-instance deployments should additionally enforce a gateway or Redis-backed limit.
- `API_KEY_AUTH_ENABLED=true`: require `x-api-key` or `Authorization: Bearer <API_KEY>`.
- `AUTH_REQUIRED=true`: require a signed JWT (`Authorization: Bearer <JWT>`) on all non-public APIs. To enforce that only registered and logged-in users can access project modules, set this explicitly in every environment.
- `JWT_SECRET`: HS256 signing secret, at least 32 characters when `AUTH_REQUIRED=true`; obtain it from the enterprise IdP/secret manager.
- `TRUSTED_USER_HEADER_ENABLED=true`: development or trusted gateway compatibility only; never enable for direct public traffic.
- `RATE_LIMIT_ENABLED=false`: disable in-memory request limiting for local debugging.
- `CHAT_CONTEXT_ENABLED=false`: disable session history injection, query rewriting, and rolling context compression.
- `SHORT_TERM_MEMORY_ENABLED=false`: disable Redis-backed session working memory.
- `MEM0_ENABLED=true`: enable the self-hosted Mem0 REST provider for semantic long-term memory. Configure `MEM0_BASE_URL`, `MEM0_API_KEY`, `MEM0_TIMEOUT_MS`, `MEM0_TOP_K`, and `MEM0_FAIL_OPEN`; see [`docs/mem0-self-hosting.md`](docs/mem0-self-hosting.md).
- `MCP_ENABLED=true`: enable the MCP integration. Configure `MCP_SERVER_ENABLED`/`MCP_SERVER_API_KEY` for the read-only Knowledge Hub MCP Server, or `MCP_CLIENT_ENABLED` for managed external MCP services; see [`docs/mcp.md`](docs/mcp.md).

## Local Credentials

These credentials are for local Docker development only. Do not reuse them in shared, staging, or production environments. Model provider API keys are intentionally not listed here; keep those in `.env`.

| Service                 | URL / Port                          | Username / Key                           | Password / Secret                        | Notes                                                                                                                    |
| ----------------------- | ----------------------------------- | ---------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Backend API             | `http://localhost:3000`             | none by default                          | none by default                          | If `API_KEY_AUTH_ENABLED=true`, set `API_KEY` in `.env` and send it as `x-api-key` or `Authorization: Bearer <API_KEY>`. |
| PostgreSQL              | `localhost:5432`                    | `user`                                   | `123456`                                 | Database: `knowledge_hub`.                                                                                               |
| pgAdmin                 | `http://localhost:8088`             | `admin@admin.com`                        | `admin`                                  | Connects to the local PostgreSQL service.                                                                                |
| MongoDB                 | `localhost:27017`                   | `mongo_user`                             | `mongo_pass123`                          | Database: `knowledge_hub`, `authSource=admin`.                                                                           |
| mongo-express           | `http://localhost:8081`             | `me_admin`                               | `me_123456`                              | Web UI login. Mongo admin credentials are `mongo_user` / `mongo_pass123`.                                                |
| Neo4j Browser           | `http://localhost:7474`             | `neo4j`                                  | `knowledgehub`                           | Bolt endpoint: `bolt://localhost:7687`, database: `neo4j`.                                                               |
| RabbitMQ Management     | `http://localhost:15672`            | `guest`                                  | `guest`                                  | AMQP endpoint: `amqp://guest:guest@localhost:5672`.                                                                      |
| Short-term memory Redis | `localhost:6379`                    | password auth only                       | `memory_redis_123456`                    | Dedicated session working-memory store; do not reuse Langfuse Redis.                                                     |
| RustFS Console          | `http://localhost:9001`             | `rustfsadmin`                            | `rustfsadmin`                            | S3 endpoint: `http://localhost:9000`, default bucket: `knowledge-hub`.                                                   |
| Elasticsearch           | `http://localhost:9200`             | `ELASTICSEARCH_USERNAME`                 | `ELASTICSEARCH_PASSWORD`                 | Authentication is required; the published port is bound to `127.0.0.1` only.                                             |
| Kibana                  | `http://localhost:5601`             | `elastic` for interactive local login    | `ELASTICSEARCH_PASSWORD`                 | Kibana connects internally as `kibana_system`; the published UI is bound to `127.0.0.1` only.                            |
| MinerU                  | `http://localhost:8000`             | none                                     | none                                     | Local document parsing/OCR service.                                                                                      |
| Langfuse UI             | `http://localhost:3001`             | `admin@knowledge-hub.local`              | `Langfuse123!`                           | Local observability UI.                                                                                                  |
| Langfuse project API    | `http://localhost:3001`             | `pk-lf-a08d69edd8a0c6644d9bd656ad631006` | `sk-lf-ad6ae12d391a243f2377061bd121a716` | Used by backend tracing via `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`.                                               |
| Langfuse PostgreSQL     | `localhost:5433`                    | `langfuse`                               | `langfuse_postgres_123456`               | Internal Langfuse database.                                                                                              |
| Langfuse ClickHouse     | `localhost:8124` / `localhost:9002` | `langfuse`                               | `langfuse_clickhouse_123456`             | Internal Langfuse analytics store.                                                                                       |
| Langfuse Redis          | `localhost:6380`                    | password auth only                       | `langfuse_redis_123456`                  | Internal Langfuse queue/cache.                                                                                           |
| Langfuse MinIO          | `http://localhost:9090`             | `langfuse`                               | `langfuse_minio_123456`                  | Internal Langfuse object storage; console is bound to `127.0.0.1:9091`.                                                  |

LangFuse tracing, feedback, review queues, golden datasets, and release evaluation are documented in [`docs/langfuse-evaluation.md`](docs/langfuse-evaluation.md).

Multi-turn history, token budgets, rolling summaries, and deployment settings are documented in [`docs/conversation-context-compression.md`](docs/conversation-context-compression.md).

Redis-backed session working memory, TTL, extraction, retrieval, and management APIs are documented in [`docs/short-term-memory.md`](docs/short-term-memory.md).

Elasticsearch HTTP TLS remains disabled in the local single-node profile because
both published endpoints are loopback-only. Shared, staging, and production
deployments must remove the host port mappings or enable TLS and place
Elasticsearch on a restricted private network.

## Database Migrations

TypeORM `synchronize` is disabled. `init-scripts/postgresql/init.sql` exists for first-run Docker initialization, while migrations are the normal schema evolution path.

```bash
pnpm run migration:show
pnpm run migration:run
pnpm run migration:revert
pnpm run migration:generate
```

## Tests And Checks

```bash
pnpm run build
pnpm run lint
pnpm run test
pnpm run test:e2e
```

The default e2e test is intentionally isolated from Postgres/Mongo so it can run in CI without external services. End-to-end ingestion and retrieval checks that require Docker services live in:

```bash
pnpm run ingestion:probe
pnpm run retrieval:probe
```

## Main API

- `GET /`: health smoke endpoint.
- `POST /documents`: create a document.
- `POST /documents/upload-tasks`: create a persistent upload task before sending file bytes.
- `GET /documents/upload-tasks`: list the current user's recent upload tasks.
- `POST /documents/upload/parse`: upload and parse a file or image; form-data field must be `file`.
- `GET /documents`: list document metadata.
- `GET /documents/:id`: read document detail.
- `PATCH /documents/:id`: update a document.
- `PUT /documents/:id/publish`: publish and trigger async indexing.
- `DELETE /documents/:id`: soft-delete and trigger async index cleanup.
- `POST /documents/search`: hybrid/graph retrieval.
- `GET /chat/ask/sse`: session-aware SSE answer generation; see [`docs/ask-sse-flow.md`](docs/ask-sse-flow.md) for the complete flow and event contract.
- `GET /chat/sessions/:id/short-term-memories`: inspect a session's active short-term memories.
- `DELETE /chat/sessions/:id/short-term-memories`: clear a session's short-term memories.
- `GET /health/redis`: report short-term memory Redis availability.
- `GET /pipeline/chunks/search`: low-level chunk search probe.
- `POST /code/repositories/:id/analysis`: enqueue a full-repository read-only Codex analysis task (requires `code:manage`).
- `GET /code/repositories/:id/analysis`: read the latest analysis task and its structured result (requires `code:read`).
- `GET /code/repositories/analysis/worker-status`: inspect Worker queue and runtime status (requires `code:manage`).
- `GET /security/agent-audit-logs`: paginated Agent security and reliability audit records (requires `system:permission_manage`).

The full-repository Worker persists tasks in `kh_code_analysis_task`. Imported
repositories must remain under `CODE_REPOSITORY_CLONE_ROOT`; local default
repositories must match `CODE_REPOSITORY_DEFAULT_PATH`. Private keys, database
credentials, object-storage credentials, and other backend secrets are not
passed to the Codex subprocess. If Codex is unavailable, the existing static
index and normal code Q&A path remain available; a Worker task is marked
`failed` with a diagnosable error instead of silently changing the answer path.

The document-management upload status flow and API contract are documented in
[`docs/document-upload-tasks.md`](docs/document-upload-tasks.md).

Agent 安全边界、Prompt Injection 防御、工具调用限制、模型密钥保护、代码库隔离、记忆安全和审计字段说明见 [`docs/agent-security.md`](docs/agent-security.md)。

## Runtime Notes

- `volumes/` contains local Docker data and is ignored by git.
- The root `.env` is ignored and is the only runtime configuration file; do not create a second environment file inside the backend or frontend directory.
- API key auth is off by default for local development.
- The in-memory rate limiter is process-local. Use an edge gateway or Redis-backed limiter for multi-instance production deployments.
