# Mem0 自托管

Knowledge Hub 的 Mem0 接入采用“自托管 REST Server + 双写 + 失败回退”模式：Mem0 负责长期记忆的语义抽取与召回，PostgreSQL `kh_user_memory` 保留管理字段、审计和回退能力；Redis 短时记忆与会话摘要不变。Mem0 API、Dashboard 和独立 pgvector 数据库已合并到 Knowledge Hub 的主 Compose 项目中。

## 启动 Mem0

不要复用 Knowledge Hub 的 PostgreSQL 数据卷。Mem0 官方 Server 自带 pgvector PostgreSQL、FastAPI API 和 Dashboard，当前项目通过主 Compose 文件中的 `mem0-api`、`mem0-dashboard` 和 `mem0-postgres` 服务统一管理：

```bash
cd knowledge-hub-backend
git clone --depth 1 https://github.com/mem0ai/mem0.git mem0
```

在项目根目录 `.env` 中至少设置：

```dotenv
MEM0_OPENAI_API_KEY=<模型服务密钥>
MEM0_OPENAI_BASE_URL=<可选的 OpenAI-compatible Base URL>
MEM0_POSTGRES_PASSWORD=<独立数据库密码>
MEM0_JWT_SECRET=<随机长密钥>
MEM0_TELEMETRY=false
```

从 Knowledge Hub 根目录启动整个 Compose 项目：

```bash
docker compose --profile mem0 up -d --build
```

Mem0 API 端口是 `8888`，Dashboard 端口是 `3002`。首次访问 `http://localhost:3002` 完成管理员初始化并创建 API Key。生产环境应通过反向代理提供 HTTPS，并保持认证开启。

## Knowledge Hub 配置

在根目录 `.env` 中加入：

```dotenv
MEM0_ENABLED=true
MEM0_BASE_URL=http://localhost:8888
MEM0_CONTAINER_BASE_URL=http://mem0-api:8000
MEM0_API_KEY=<Mem0 bootstrap 输出的 API Key>
MEM0_TIMEOUT_MS=5000
MEM0_TOP_K=5
MEM0_FAIL_OPEN=true
```

后端直接运行在宿主机时使用 `MEM0_BASE_URL`；Compose 启动的后端会
通过 `MEM0_CONTAINER_BASE_URL` 自动覆盖为容器内地址。

后端使用自托管 API 的 `/memories`、`/search` 和 `/memories/:id` 路径。自托管 REST Server 不使用 Platform 的 `/v1/` 前缀，因此不要把 Platform `MemoryClient` 的 URL 直接改成本地地址。

## 数据和范围

- 长期记忆以 `user_id` 隔离，跨会话可召回。
- 原始 `sessionId` 写入 metadata，用于追踪来源，不作为长期记忆的唯一范围。
- 当前 PostgreSQL 记忆仍会写入，Mem0 不可用时自动回退。
- Mem0 返回结果会映射为现有的 `MemoryRetrievalItem`；`memoryType`、`importance`、`confidence` 等字段写入 metadata 或使用检索分数近似。
- 删除 PostgreSQL 记忆时，如果 Mem0 返回了对应 ID，也会尝试同步删除；异步写入尚未返回 ID 时，删除同步需要后续通过管理任务补偿。

## 连通性检查

先在 Mem0 Dashboard 或 API `/docs` 确认服务已就绪，再启动 Knowledge Hub：

```bash
curl -sS http://localhost:8888/docs >/dev/null
cd knowledge-hub-backend
MEM0_ENABLED=true pnpm run build
```

首次启用建议观察后端日志中的 `Mem0 ... 失败，已回退` 信息，并用一条明确记忆语句验证写入和下一轮语义召回。

## 回填已有长期记忆

双写只会自动处理启用后的新记忆。已有 `kh_user_memory` 记录可先做 dry-run，再执行回填：

```bash
cd knowledge-hub-backend
MEM0_BACKFILL_DRY_RUN=true pnpm run mem0:backfill
pnpm run mem0:backfill
```

可通过 `MEM0_BACKFILL_LIMIT` 限制本次最多处理的记录数。回填过程不会删除 PostgreSQL 数据；如果 Mem0 Server 以异步方式返回事件而不是立即返回记忆 ID，脚本仍会计数为已提交，但不会写入 `mem0Ids` 链接。

## DashScope / OpenAI-compatible 服务

项目现有回答和 Embedding 使用 DashScope 的 OpenAI-compatible 接口。Mem0 核心支持 OpenAI provider 的自定义 Base URL，但官方 Server 的示例环境文件只保证标准 OpenAI 配置；切换到 DashScope 前应固定 Mem0 版本并验证 LLM 与 Embedding 请求都走到了预期的 Base URL。若当前 Server 版本不读取自定义 Base URL，应基于官方镜像补充配置，或先使用一个标准 OpenAI-compatible 网关。
