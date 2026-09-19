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

## 为什么需要短时记忆

短时记忆用于把“接下来几轮仍然生效的工作状态”从聊天文本中单独提取出来，避免重要要求被长对话、上下文截断或摘要压缩淹没。它不是聊天记录的副本，而是当前 session 的结构化工作记忆。

例如用户在对话中依次表达：

```text
当前处理的是《员工手册》。
接下来统一用中文回答。
采用方案 B。
刚才说错了，文件版本是 2026 版。
下一步补充权限测试。
```

系统可以将其整理为：

```text
entity.current_document       当前文件是《员工手册》
constraint.answer_language    后续统一使用中文
decision.current_plan         当前采用方案 B
correction.latest             文件版本是 2026 版
task.permission_test          下一步补充权限测试
```

下一轮用户即使只说“继续”或“那权限部分呢”，这些状态仍可以参与问题改写和回答。

### 原始消息不能完全替代短时记忆

原始聊天消息保存得最完整，但不适合直接承担工作状态管理：

- 对话持续增长后，受模型窗口和 Token 预算限制，不能一直发送全部历史消息；
- 重要约束可能藏在很早的消息中，最近消息选择可能将其截掉；
- 用户纠正前后的说法可能同时存在，原始消息本身不会标记哪一个状态应优先使用；
- “这个文档”“就按刚才那个”等表达需要一个稳定的当前对象；
- 原始消息没有类型、重要度和可信度，无法按当前问题优先选择。

短时记忆将这些信息转换成少量、结构化、可排序的状态，但完整历史仍以 `kh_chat_message` 为准。

### 与滚动摘要的分工

滚动摘要和短时记忆都会在回答前进入上下文，但解决的问题不同：

| 对比 | 滚动摘要快照 | Redis 短时记忆 |
| --- | --- | --- |
| 主要目标 | 压缩长对话，控制上下文 Token | 保持当前任务状态连续 |
| 主要内容 | 会话整体脉络 | 当前对象、临时约束、决定、纠正和待办 |
| 更新条件 | 达到软阈值或硬阈值时生成新版本 | 每轮回答后检查记忆信号，有操作时写入 |
| 数据形式 | 一段摘要和结构化上下文 | 多条带稳定 key 的独立记录 |
| 回答前使用方式 | 直接加载最新版本，再拼接尚未摘要的最近消息 | 给有效记录评分、排序并取配置上限 |
| 状态变化方式 | 合并旧摘要和新增消息，生成不可变的新版本 | 按稳定 key 执行 `upsert` 或 `delete` |
| 生命周期 | PostgreSQL 中随会话保留 | Redis 中默认在最后活动 24 小时后过期 |

例如用户刚说“后续不要使用表格”，但会话尚未达到摘要压缩阈值，这项要求不会立刻生成新快照；短时记忆可以在本轮回答后保存，下一轮优先召回。滚动摘要仍会和快照之后的最近消息一起提供上下文，因此短时记忆是针对重要工作状态的补充，不是唯一的上下文来源。

## 短时记忆构建流程

短时记忆在每轮问答完成、消息事务提交后异步处理。它与长期记忆采用相同的“信号预判 → LLM 优先 → 规则兜底”流程，但保留会话级 Redis 存储和 `clear/delete` 操作。两类记忆的统一流程、边界和对比参见[短时记忆与长期记忆的统一提取流程](./ask-context-memory.md#memory-extraction-flow)。

```text
回答完成并保存消息
  ↓
校验 sessionId、短时记忆开关、问题和回答
  ↓
正则识别短时记忆信号
（接下来、后续、必须、纠正、决定、下一步、待办、清除等）
  ↓
未命中：跳过本轮抽取
  ↓ 命中
优先调用短时记忆 LLM，要求返回 operations JSON
  ↓
模型未配置、调用失败、超时或返回空数组
  ↓
执行本地规则抽取作为兜底
  ↓
标准化 key、类型、正文、关键词和分数
  ↓
过滤不安全内容并合并规则/模型操作
  ↓
通过 Redis Lua 脚本原子执行 upsert、delete、clear、TTL 刷新和容量淘汰
```

### 1. 信号预判

`ShortTermMemoryService.shouldAttemptExtraction()` 只对可能影响后续对话的问题进入抽取链路。普通的知识问答不会调用短时记忆 LLM，也不会执行 Redis 写入。当前信号包括：

| 信号类别 | 示例 |
| --- | --- |
| 临时约束 | “接下来都用中文”“后续不要输出表格”“必须保留代码示例” |
| 决策 | “决定采用方案 B”“就按 Redis Hash 实现” |
| 纠正 | “刚才说错了”“不是 A，而是 B”“改成 3001 端口” |
| 待办 | “下一步补充测试”“稍后更新说明文档” |
| 当前实体 | “这个文档叫员工手册”“当前项目是 Knowledge Hub” |
| 清理操作 | “清除本会话的短时记忆” |

问题为空或回答为空时也会直接跳过。信号判断只负责决定是否进入抽取，不会把正则匹配结果直接当成最终记忆内容。

### 2. LLM 结构化抽取

命中信号且 `SHORT_TERM_MEMORY_LLM_EXTRACTION_ENABLED=true`、模型可用时，系统调用 `SHORT_TERM_MEMORY_EXTRACTION_PROMPT`，要求返回固定结构的 `operations` 数组。每个 operation 描述一个稳定 key 的 `upsert` 或 `delete`，类型包括 `entity`、`constraint`、`decision`、`task`、`correction` 和 `fact`。

模型同时接收当前 Redis 中仍有效的短时记忆，能够识别“同一个约束被改写”或“用户要求删除某项”的场景，并复用原有 key。例如把 `constraint.answer_language` 从中文更新为英文，而不是新增第二条冲突记录。

### 3. 规则兜底与清除保护

当模型未配置、调用异常、超过默认 3 秒抽取超时或返回空操作时，系统执行 `extractWithRules()`，从问题中的临时约束、决策、纠正、待办和当前实体表达生成操作。

“清除/删除本会话短时记忆”属于高优先级语义，即使 LLM 返回了其他结果，服务仍保留本地 `clear` 操作，确保 Redis 中的会话记忆被清空。规则结果不会与 LLM 结果无条件重复写入：有有效 LLM 操作时，以 LLM 结构化结果为主；仅在模型无结果或清除保护场景下补充规则结果。

### 4. 安全、标准化与持久化

写入前会执行以下处理：

1. 校验 action 和 type 白名单，非法结构直接丢弃。
2. 将 key 统一转为小写并替换非法字符，空 key 根据类型和正文生成。
3. 截断正文、清洗关键词，并将 importance/confidence 限制在 `0..1`。
4. 通过 Agent 安全模块过滤敏感凭证和 Prompt Injection 内容。
5. 使用 `sourceSequence` 防止旧回答覆盖较新的纠正或约束。
6. 交给 Redis Lua 脚本原子执行更新、删除、清空、单条过期清理、滑动 TTL 和最多 32 条容量淘汰。

记忆提取或 Redis 写入失败只记录告警并跳过本轮更新，不回滚已经完成的问答消息和 QA 记录。

### 稳定 key 的作用

稳定 key 让会话状态可以精确更新，而不是不断追加互相冲突的文本。例如用户先说“后续统一使用中文”，之后又说“改成英文”，系统应复用：

```text
constraint.answer_language
```

并用英文要求覆盖旧值。用户要求“忘掉语言要求”时，也可以按同一个 key 删除。普通聊天记录和滚动摘要不适合完成这种精确的状态变更。

### 类型和评分的作用

每条短时记忆都保存 `type`、`keywords`、`importance`、`confidence` 和更新时间。回答前的召回可以综合判断：

- 与当前问题是否相关；
- 是否属于应优先遵守的用户纠正或临时约束；
- 信息是否重要、可信；
- 是否刚刚更新。

因此，用户刚给出的纠正通常会排在普通且较旧的待办之前。具体计算参见[短时记忆召回分数](./scoring-system.md#short-memory-retrieval-score)。

### 适用范围和限制

短时记忆主要适合长会话、多步骤任务、频繁纠正、临时约束和对象连续指代。简单、短小的问答只依赖最近消息也可以正常工作，因此它属于可关闭的增强能力，由 `SHORT_TERM_MEMORY_ENABLED` 控制。

它不能替代其他数据来源：

- 原始聊天消息负责完整历史和审计；
- 滚动摘要负责长上下文压缩；
- 用户长期记忆负责跨 session 保存偏好、背景和长期目标；
- 本轮 RAG 证据负责提供可引用的企业知识事实。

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
- [`importance/confidence`](./scoring-system.md#memory-signals)：0 到 1 的排序信号；
- `sourceTurnId/sourceMessageIds/sourceSequence`：来源与并发顺序；
- `createdAt/updatedAt/lastAccessedAt/expiresAt`：生命周期信息。

会话 ID 先摘要再进入 key，Redis 中不会直接暴露原始 ID。写入使用 Lua 原子完成过期清理、顺序校验、upsert/delete 和容量淘汰。旧 sequence 的异步结果不会覆盖较新的用户纠正。

## 生命周期

- 默认每个会话最多 32 条记忆。
- 读写都会把全部有效记忆续期，默认在最后活动 24 小时后过期。
- 超过容量时按[短时记忆淘汰分数](./scoring-system.md#short-memory-eviction-score)综合重要度、置信度和时效删除低价值记录。
- 删除聊天会话时同步删除对应 Redis Hash。
- Redis 使用 `allkeys-lru` 作为实例级容量保护；业务层容量限制仍先于实例淘汰生效。

## 请求流程

1. 校验 `sessionId` 和 `userId` 的会话归属。
2. 从 Redis 读取有效短时记忆，并按[短时记忆召回分数](./scoring-system.md#short-memory-retrieval-score)综合问题相关性、类型、重要度、置信度和时效排序。
3. 最多召回配置数量，受独立字符预算限制。
4. 短时记忆与 PostgreSQL 会话上下文共同参与独立问题改写。
5. 回答时将短时记忆作为独立 prompt 段注入；企业事实仍必须使用本轮 RAG citations。
6. 消息事务提交后，先判断短时记忆信号；命中后优先调用结构化 LLM，模型无结果时再执行规则抽取兜底。
7. 合并结果写入 Redis，再执行可能需要的滚动摘要压缩。

明确的“接下来”“不要”“改成”“决定”“下一步”等表达会触发抽取。LLM 调用超时、失败或返回空数组时保留规则结果，不阻断回答；清除本会话记忆始终由本地规则保证执行。

## LLM 抽取输出 Schema

`SHORT_TERM_MEMORY_EXTRACTION_SCHEMA` 是短时记忆 LLM 抽取结果的 JSON Schema 契约。`invokeStructuredPrompt()` 将它传给 LangChain `withStructuredOutput()`，要求模型返回可被 `ShortTermMemoryService` 稳定解析的结构化对象，而不是自然语言说明。

Schema 只定义输出的数据形状。什么内容值得保存由 `SHORT_TERM_MEMORY_EXTRACTION_PROMPT` 决定；模型返回后，服务层还会执行 key 标准化、文本截断、关键词清洗、分数裁剪和非法操作过滤。

没有需要新增、覆盖或删除的短时记忆时，模型应返回：

```json
{
  "operations": []
}
```

一个完整的新增或覆盖示例：

```json
{
  "operations": [
    {
      "action": "upsert",
      "type": "constraint",
      "key": "constraint.answer_language",
      "content": "后续回答统一使用中文",
      "keywords": ["中文", "回答"],
      "importance": 0.9,
      "confidence": 0.95
    }
  ]
}
```

### 顶层字段

| 字段 | Schema 约束 | 含义 |
| --- | --- | --- |
| `operations` | 必填，数组 | 本轮问答识别出的短时记忆变更列表。每个元素针对一个稳定记忆 key；数组顺序不表示操作优先级。 |

顶层设置 `additionalProperties: false`，因此只能返回 `operations`，不能混入 `summary`、`reasoning` 等额外字段。

### operation 字段

| 字段 | Schema 约束 | 值的含义与服务层处理 |
| --- | --- | --- |
| `action` | 必填，`upsert` 或 `delete` | `upsert` 在 key 不存在时新增、存在时覆盖；`delete` 按 key 删除。清空整个会话的 `clear` 只由本地规则产生，不属于 LLM Schema。 |
| `type` | 必填，六种枚举值之一 | 记忆的业务分类，用于召回排序、提示词展示和管理。具体取值见下表。 |
| `key` | 必填，字符串 | Redis Hash field 的逻辑标识。同一概念更新时应复用原 key，例如 `constraint.answer_language`。Schema 未限制格式，服务层会转为小写、替换非法字符并截断到 120 字符；空 key 会根据类型和正文生成。 |
| `content` | 必填，字符串 | `upsert` 要保存的记忆正文，服务层最终截断到 1000 字符；少于 3 个字符的 `upsert` 会被丢弃。`delete` 为保持统一结构也必须返回该字段，但实际删除只按 key 定位。 |
| `keywords` | 必填，字符串数组 | 从正文提炼的轻量召回词，用于计算当前问题与记忆的相关性。服务层会去空白、转小写、过滤长度小于 2 的词并去重，最多保留 20 个。 |
| `importance` | 必填，数字 | 记忆对后续对话的保留价值，语义范围为 `0..1`；越高越值得保留并优先召回。Schema 本身未声明最小值和最大值，服务层使用 `clamp()` 裁剪。 |
| `confidence` | 必填，数字 | 抽取结果来自用户明确陈述的可信程度，语义范围为 `0..1`；越高表示越明确、越少依赖推测。Schema 本身未声明最小值和最大值，服务层使用 `clamp()` 裁剪。 |

单条 operation 同样设置 `additionalProperties: false`，模型不能添加未声明的解释性或临时字段。所有七个字段都在 `required` 中，目的是让每条操作保持固定结构，减少消费方对缺失字段的分支处理。

### type 枚举

| 取值 | 含义 | 示例 |
| --- | --- | --- |
| `entity` | 当前会话正在讨论、后续可能被代词指代的对象 | 当前文件是员工手册；正在处理的是问答模块 |
| `constraint` | 仅在当前会话生效的语言、格式、范围或禁止项 | 后续统一用中文；不要输出表格 |
| `decision` | 当前会话已经确认的方案、技术选型或处理方式 | 决定采用方案 B；就按 Redis Hash 实现 |
| `task` | 后续仍需完成、跟进或继续处理的事项 | 下一步补充测试；稍后更新接口文档 |
| `correction` | 用户对先前说法的纠正，后续应优先使用新内容 | 刚才说错了，当前文件是员工手册；不是 A 而是 B |
| `fact` | 后续几轮需要引用、但不应升级为跨会话长期记忆的会话内事实 | 本轮讨论的发布日期暂定为周五 |

这些类型都只描述当前 session 的工作状态。Schema 和抽取提示词明确排除完整问答、知识库证据、助手自行推断的企业事实以及跨会话长期用户偏好。

### Schema 与 TypeScript 类型的区别

`ShortTermMemoryExtractionStructuredOutput` 为项目代码提供编译期类型检查和编辑器提示；`SHORT_TERM_MEMORY_EXTRACTION_SCHEMA` 在实际调用 LLM 时约束结构化输出。两者描述相同的数据形状，但 TypeScript 类型在运行时不存在，不能替代 Schema 或服务层的输入清洗。

相关实现：

- `src/prompts/short-term-memory.prompt.ts`：类型、Schema 和抽取提示词；
- `src/prompts/structured-output.ts`：通过 `withStructuredOutput()` 调用模型；
- `src/memory/short-term-memory.service.ts`：结果标准化、规则合并与 Redis 持久化。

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
