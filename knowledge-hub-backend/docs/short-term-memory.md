# 会话短时记忆

本文描述 `/chat/ask/sse` 使用的 Redis 短时工作记忆。短时记忆只服务于单个会话，用于在多轮对话中保留当前对象、临时约束、决定、纠正和待办。

## 与其他上下文的边界

| 上下文             | 存储       | 生命周期               | 责任                              |
| ------------------ | ---------- | ---------------------- | --------------------------------- |
| 会话消息与滚动摘要 | PostgreSQL | 会话长期保留           | 保存完整历史并在 token 超限时压缩 |
| 短时记忆           | 独立 Redis | 默认 24 小时无活动过期 | 保存当前会话仍需执行的工作状态    |
| 用户长期记忆       | PostgreSQL | 跨会话长期保留         | 保存用户偏好、背景和长期目标      |
| RAG 证据           | 当前请求   | 单轮                   | 提供企业知识事实和引用依据        |

短时记忆不能替代 RAG 证据，也不会复制完整聊天记录或知识库检索结果。

## Redis 部署

项目根目录 `docker-compose.yml` 中的 `memory-redis` 是 Knowledge Hub 专用实例，不复用 `langfuse-redis`。两者需要独立管理容量、密码、淘汰策略和故障边界。以下 Compose 命令均在项目根目录执行：

```bash
docker compose up -d memory-redis
docker compose ps memory-redis
docker compose exec memory-redis redis-cli ping
pnpm run short-memory:probe
```

本地连接默认为：

```text
redis://:memory_redis_123456@localhost:6379/0
```

Compose 启动的后端使用根 `.env` 中的
`SHORT_TERM_MEMORY_CONTAINER_REDIS_URL` 连接 `memory-redis`；宿主机直接
运行时继续使用 `SHORT_TERM_MEMORY_REDIS_URL`，无需来回修改同一变量。

## 数据结构

每个会话使用一个 Redis Hash：

```text
kh:stm:v1:{sha256(sessionId) 前 32 位}:items
```

Hash field 是稳定的记忆 key，例如 `constraint.answer_language`；value 是 JSON，包含：

- `type`：`entity`、`constraint`、`decision`、`task`、`correction` 或 `fact`；
- `content/keywords`：提示词正文和轻量检索词；
- `importance/confidence`：0 到 1 的排序信号；
- `sourceTurnId/sourceMessageIds/sourceSequence`：来源与并发顺序；
- `createdAt/updatedAt/lastAccessedAt/expiresAt`：生命周期信息。

会话 ID 先摘要再进入 key，Redis 中不会直接暴露原始 ID。写入使用 Lua 原子完成过期清理、顺序校验、upsert/delete 和容量淘汰。旧 sequence 的异步结果不会覆盖较新的用户纠正。

## 生命周期

- 默认每个会话最多 32 条记忆。
- 读写都会把全部有效记忆续期，默认在最后活动 24 小时后过期。
- 超过容量时综合重要度、置信度和时效淘汰低价值记录。
- 删除聊天会话时同步删除对应 Redis Hash。
- Redis 使用 `allkeys-lru` 作为实例级容量保护；业务层容量限制仍先于实例淘汰生效。

## 请求流程

1. 校验 `sessionId` 和 `userId` 的会话归属。
2. 从 Redis 读取有效短时记忆，并按问题相关性、类型、重要度、置信度和时效排序。
3. 最多召回配置数量，受独立字符预算限制。
4. 短时记忆与 PostgreSQL 会话上下文共同参与独立问题改写。
5. 回答时将短时记忆作为独立 prompt 段注入；企业事实仍必须使用本轮 RAG citations。
6. 消息事务提交后，从问题和回答中抽取规则结果，并在有明显记忆信号时调用结构化 LLM 增强抽取。
7. 合并结果写入 Redis，再执行可能需要的滚动摘要压缩。

明确的“接下来”“不要”“改成”“决定”“下一步”等表达可由本地规则抽取。LLM 调用超时或失败时保留规则结果，不阻断回答。

## 配置

| 环境变量                                   |                                          默认值 | 说明                             |
| ------------------------------------------ | ----------------------------------------------: | -------------------------------- |
| `SHORT_TERM_MEMORY_ENABLED`                |                                          `true` | 总开关                           |
| `SHORT_TERM_MEMORY_REDIS_URL`              | `redis://:memory_redis_123456@localhost:6379/0` | Redis 连接串                     |
| `SHORT_TERM_MEMORY_KEY_PREFIX`             |                                     `kh:stm:v1` | 带版本的 key 前缀                |
| `SHORT_TERM_MEMORY_TTL_SECONDS`            |                                         `86400` | 无活动过期时间                   |
| `SHORT_TERM_MEMORY_MAX_ITEMS`              |                                            `32` | 单会话最大条数                   |
| `SHORT_TERM_MEMORY_RETRIEVAL_LIMIT`        |                                             `8` | 单轮最大召回条数                 |
| `SHORT_TERM_MEMORY_MAX_CHARS`              |                                          `3000` | 注入 prompt 的字符上限           |
| `SHORT_TERM_MEMORY_EXTRACTION_TIMEOUT_MS`  |                                          `3000` | LLM 抽取超时                     |
| `SHORT_TERM_MEMORY_CONNECT_TIMEOUT_MS`     |                                          `1500` | Redis 连接超时                   |
| `SHORT_TERM_MEMORY_FAIL_OPEN`              |                                          `true` | Redis 失败时是否跳过记忆继续回答 |
| `SHORT_TERM_MEMORY_LLM_EXTRACTION_ENABLED` |                                          `true` | 是否启用 LLM 增强抽取            |
| `SHORT_TERM_MEMORY_MANAGEMENT_API_ENABLED` |                                          `true` | 是否开放调试管理接口             |

生产环境建议关闭管理接口，并使用只在应用内网可访问的 Redis 地址和独立强密码。

## API

```text
GET    /health/redis
GET    /chat/sessions/:id/short-term-memories?userId=...
DELETE /chat/sessions/:id/short-term-memories?userId=...
DELETE /chat/sessions/:id/short-term-memories/:key?userId=...
```

管理接口沿用当前项目的会话归属校验：有所有者的会话必须传入匹配的 `userId`。项目启用 API Key Guard 时还必须提供 API Key。

## 降级与观测

- Redis 未启动、连接失败或命令失败：`FAIL_OPEN=true` 时返回空记忆并继续问答。
- LLM 未配置：只使用本地规则抽取。
- LLM 抽取失败或超时：保留规则结果。
- 单条 Redis 数据损坏：读取时删除该项，其余记忆继续使用。
- 短时记忆失败不会影响 PostgreSQL 消息、QA 记录和上下文摘要。

LangFuse spans：

- `memory.short_term.retrieve`
- `memory.short_term.extract`
- `memory.short_term.persist`

默认只采集条数、类型、sequence、耗时和降级状态；非 `full` 内容采集模式会屏蔽记忆正文。
