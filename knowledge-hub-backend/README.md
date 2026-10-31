# Knowledge Hub 后端

Knowledge Hub 后端是基于 NestJS 的知识管理与智能问答服务，负责认证与权限控制、文档和代码库管理、异步解析与索引、混合检索、知识图谱、AI 问答、会话记忆、MCP 接入、评测和安全审计。

完整安装、Docker 部署和项目级环境变量说明见仓库根目录的 [README](../README.md)。后端、前端、迁移脚本和 Docker Compose 统一读取根目录 `.env`，不要在本目录创建第二份 `.env`。

## 技术组成

| 范围 | 技术或服务 | 用途 |
| --- | --- | --- |
| Web API | NestJS 11 | REST API、SSE 流式问答、认证和权限校验 |
| 元数据 | PostgreSQL | 用户、角色、ACL、文档、会话、任务、审计与配置 |
| 文档内容 | MongoDB | 文档正文、分块及非结构化数据 |
| 检索 | Elasticsearch | 全文、向量、混合检索和索引 |
| 图谱 | Neo4j | 实体、关系与图谱检索，可选启用 |
| 异步任务 | RabbitMQ | 文档索引、图谱同步和重试/失败队列 |
| 文件 | RustFS（S3 兼容） | 原始文件与解析资产存储 |
| 会话记忆 | Redis、可选 Mem0 | 短期上下文与长期语义记忆 |
| 文档解析 | MinerU | PDF、Office 文档增强解析和 OCR |

## 主要模块

| 模块 | 说明 |
| --- | --- |
| `auth`、`rbac` | 注册、登录、刷新令牌、角色、菜单、权限与资源级 ACL |
| `document` | 文件上传、解析、审核、发布、分类、版本和索引任务 |
| `search`、`retrieval` | 关键词、向量、重排、图谱关联检索与引用来源 |
| `chat` | SSE 问答、会话、消息、反馈、上下文压缩和工具调用 |
| `graph` | 文档/代码实体抽取、Neo4j 同步、图谱概览和节点查询 |
| `memory` | Redis 短期记忆与可选 Mem0 长期记忆 |
| `mcp` | 外部 MCP 服务配置、工具发现、连接、调用与用户确认 |
| `code` | Git 代码库导入、同步、索引和受限的代码分析任务 |
| `evaluation`、`security` | 评测实验、Agent 审计、输入防护和调用限制 |

## 权限与数据隔离

后端不以“菜单可见”作为数据授权依据。文档、图谱、检索、聊天、记忆、MCP 和外部数据源请求都必须在服务端按当前登录用户进行资源级校验。

- 用户可访问自己拥有的资源、公开资源，以及通过用户、团队或角色 ACL 显式授权的资源。
- 创建、修改、发布、删除、配置和工具调用均要求相应权限；客户端传入的 `userId` 不能越过服务端身份与 ACL 校验。
- 聊天会话、短期记忆、长期记忆、MCP 凭据和评测实验默认私有。
- 菜单由基础角色权限控制；系统管理、审核、全局角色、模型密钥和运维能力仅应授予 `platform_admin`。
- 开启 `AUTH_REQUIRED=true` 后，除公开认证接口外必须携带 JWT。生产环境不要启用 `TRUSTED_USER_HEADER_ENABLED`。

## 本地开发

在仓库根目录准备环境和基础设施：

```bash
cp .env.example .env
pnpm run install:all
docker compose -p knowledge-hub -f compose.infrastructure.yml up -d --wait
pnpm --dir knowledge-hub-backend run migration:run
```

启动后端开发服务：

```bash
pnpm --dir knowledge-hub-backend run start:dev
```

默认地址为 `http://127.0.0.1:3000`。也可使用根目录统一命令同时启动前后端：

```bash
pnpm run start
pnpm run status
pnpm run logs:backend
pnpm run stop
```

后端会监听源文件变化并自动重载；修改根目录 `.env` 后需要重启服务。

## 配置要点

`.env` 包含敏感信息，禁止提交。常用功能开关如下：

| 配置 | 作用 |
| --- | --- |
| `AUTH_REQUIRED`、`JWT_SECRET` | 强制登录与 JWT 签名密钥 |
| `MODEL_CONFIG_ENCRYPTION_KEY` | 数据库中模型 API Key 的独立加密密钥 |
| `RABBITMQ_ENABLED`、`ELASTICSEARCH_ENABLED` | 异步任务与搜索/向量检索开关 |
| `RUSTFS_ENABLED` | 原始文件和解析资产上传开关 |
| `MINERU_ENABLED`、`MINERU_API_URL` | MinerU 文档解析开关与地址 |
| `NEO4J_ENABLED` | 知识图谱同步与检索开关 |
| `SHORT_TERM_MEMORY_ENABLED`、`MEM0_ENABLED` | 短期/长期记忆开关 |
| `MCP_ENABLED` | MCP 客户端和服务端能力开关 |
| `MCP_PUBLIC_BASE_URL` | 对外 MCP 应用 Endpoint 的公开后端/网关基础地址；改域名后更新该值并重启后端即可 |
| `AGENT_SECURITY_ENABLED` | Agent 输入、输出、工具调用与审计保护 |

启用模型、向量或重排能力时，在系统模型配置或根目录环境变量中配置对应供应商参数。模型密钥不得出现在日志、接口错误或代码提交中。

## MinerU 4.x 解析流程

本项目仅支持 MinerU 4.x API，Docker 构建依赖限定为 `>=4,<5`。解析器直接执行以下异步流程，不再探测版本或调用旧版接口：

1. `POST /v1/uploads` 创建上传资源，按 SHA-256 处理重复文件。
2. 新上传执行 `PUT /v1/uploads/{upload_id}/content` 和 `POST /v1/uploads/{upload_id}/complete`。
3. 从完成上传响应的 `file.id` 创建 `POST /v1/parse/jobs` 任务。
4. 轮询任务状态，并下载 Markdown、`middle_json`、`structured_content`。
5. 将 4.x 的 `pages[].blocks[]` 归一化为项目的文档块模型，并将内嵌图片转存为对象存储 URL。

MinerU 不可用或解析失败时，保留 FileParserService 的内置解析器降级。已有文档不受 API 适配清理影响；使用外部 MinerU 服务的部署也必须提供 4.x API。

同一文件再次提交时 MinerU 可能直接返回已完成上传；后端会复用其 `file.id`，不会重复上传。首次解析还可能下载模型，耗时显著高于后续热启动解析。若任务失败，错误中会包含 MinerU 返回的文件级摘要；可使用 `docker logs --tail 200 knowledge_hub_mineru` 查看服务端详情。

## 数据库迁移

项目禁用 TypeORM `synchronize`，表结构以迁移为准：

```bash
pnpm run migration:show
pnpm run migration:run
pnpm run migration:revert
pnpm run migration:generate
```

新环境或更新后执行 `migration:run`。生成迁移后应检查 SQL 是否符合预期，再提交源码。

## 测试与检查

```bash
pnpm run build
pnpm run lint
pnpm run test
pnpm run test:e2e
pnpm run ingestion:probe
pnpm run retrieval:probe
```

`test:e2e` 保持为不依赖外部数据库的隔离测试；`ingestion:probe` 和 `retrieval:probe` 需要 Docker 基础设施已运行。单个 MinerU 解析器测试示例：

```bash
pnpm test -- document/parser/mineru-parser.service.spec.ts --runInBand
```

## 常用 API 范围

| API 范围 | 功能 |
| --- | --- |
| `/auth` | 注册、登录、刷新令牌、退出登录 |
| `/documents` | 文档上传任务、解析、审核、发布、检索和删除 |
| `/chat` | 会话、消息、SSE 问答、反馈、MCP 输入确认 |
| `/graph` | 图谱概览、节点、代码图谱同步 |
| `/memories` | 当前用户的长期记忆管理 |
| `/mcp` | MCP 服务、工具和连接管理 |
| `/rbac` | 当前权限、用户、角色、菜单和模型配置 |
| `/security/agent-audit-logs` | Agent 安全与可靠性审计记录 |

接口以控制器与代码定义为准。外部客户端应携带 `Authorization: Bearer <JWT>`，并仅调用当前身份具备权限的接口。

## 运维注意事项

- 本机运行日志：`../.knowledge-hub-runtime/logs/backend.log`。
- Docker 运行日志：`docker compose logs -f backend`；MinerU：`docker logs -f knowledge_hub_mineru`。
- `volumes/` 保存数据库、对象存储、模型缓存和代码仓库数据，已被 Git 忽略。不要为了排障直接删除该目录。
- 数据库、队列、缓存、搜索和管理端口默认仅应绑定本机。生产环境使用 HTTPS 反向代理，并将基础设施置于受限私网。
- 首次部署后，可由已授权维护者执行 `pnpm rbac:grant-admin -- <用户名>` 授予平台管理员；该操作应有明确审核记录。

多意图聊天的执行流程、配置、恢复机制和评估说明见 [多意图任务编排](docs/multi-intent-design.md)。
