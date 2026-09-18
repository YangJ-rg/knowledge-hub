# 智能问答中的上下文与记忆

本文集中说明 `GET /chat/ask/sse` 中所有与上下文、短时记忆和长期记忆有关的逻辑。智能问答文档只保留节点职责，并通过链接跳转到本页，避免检索和生成流程与记忆实现混在一起。

## 总体执行顺序 {#overview}

```mermaid
flowchart TD
    A["1. 召回会话短时记忆"] --> B["2. 加载摘要与最近消息"]
    B --> C{"3. 达到回答前硬阈值？"}
    C -- "是" --> D["4. 压缩旧对话"]
    C -- "否" --> E["5. 组装预算内上下文"]
    D --> E
    E --> F["6. 将追问改写为独立问题"]
    F --> G["7. 召回用户长期记忆"]
    G --> Q["8. 形成独立检索问题"]
    Q --> H["9. 注入通用回答或检索增强提示词"]
    H --> S["10. 发送非敏感上下文统计"]
    S --> I["11. 生成并保存回答"]
    I --> J["12. 更新短时记忆"]
    J --> K{"13. 达到回答后软阈值？"}
    K -- "是" --> L["14. 更新滚动摘要"]
    K -- "否" --> M["15. 异步抽取长期记忆"]
    L --> M

    %% @link A #/docs/ask-context-memory?section=short-term-memory "查看短时记忆召回与抽取"
    %% @link B #/docs/ask-context-memory?section=before-answer "查看回答前上下文加载"
    %% @link C #/docs/ask-context-memory?section=context-compression "查看上下文压缩条件"
    %% @link D #/docs/ask-context-memory?section=context-compression "查看滚动摘要实现"
    %% @link E #/docs/ask-context-memory?section=before-answer "查看 Token 预算组装"
    %% @link F #/docs/ask-context-memory?section=query-rewrite "查看多轮问题改写"
    %% @link G #/docs/ask-context-memory?section=long-term-memory "查看长期记忆召回与抽取"
    %% @link Q #/docs/ask-context-memory?section=query-forms "查看独立问题与独立检索问题"
    %% @link H #/docs/ask-context-memory?section=prompt-injection "查看回答提示词注入"
    %% @link S #/docs/ask-context-memory?section=context-stats "查看非敏感上下文统计"
    %% @link I #/docs/ask-context-memory?section=after-answer "查看回答后更新顺序"
    %% @link J #/docs/ask-context-memory?section=short-term-memory "查看短时记忆更新"
    %% @link K #/docs/ask-context-memory?section=after-answer "查看软阈值处理"
    %% @link L #/docs/ask-context-memory?section=context-compression "查看回答后压缩"
    %% @link M #/docs/ask-context-memory?section=long-term-memory "查看长期记忆抽取"
```

四类信息的边界不同：

| 类型 | 存储与生命周期 | 作用 | 能否作为企业事实证据 |
| --- | --- | --- | --- |
| 会话摘要与最近消息 | PostgreSQL，随会话长期保存 | 理解多轮追问和对话连续性 | 否 |
| 会话短时记忆 | Redis，默认 24 小时无活动过期 | 保存当前 session 的对象、约束、决定、纠正和待办 | 否 |
| 用户长期记忆 | PostgreSQL，跨 session 保留 | 保存用户偏好、背景、目标和项目上下文 | 否 |
| 本轮 RAG 证据 | 当前请求 | 支撑企业知识回答与 citations | 是 |

## 回答前上下文加载 {#before-answer}

`DocumentAskService.pipeAskUiMessageStream()` 按以下顺序准备上下文：

1. 使用 session ID 从 Redis 召回短时记忆，默认最多 8 条、3000 字符。
2. `ConversationContextService.prepareForTurn()` 读取最新 `chat_context_snapshot`。
3. 读取 `coveredThroughSequence` 之后、尚未进入摘要的消息。
4. 使用 `cl100k_base` 估算摘要、最近消息和当前问题的 Token。
5. 达到硬阈值时先同步压缩，否则直接组装预算内上下文。
6. 把会话上下文和短时记忆共同交给问题改写器。
7. 使用独立问题和 user ID 召回最多 5 条用户长期记忆。

会话预算的计算方式：

```text
conversationBudget =
  modelWindowTokens
  - outputReserveTokens
  - systemReserveTokens
  - ragReserveTokens
  - safetyMarginTokens
```

默认模型窗口为 32768 Token，并分别为输出、系统提示词、RAG 证据和安全余量预留 4096、2048、4096 和 2048 Token。摘要超过可用预算的 60% 时先截断摘要，再从最新消息开始向前选择能够完整放入预算的原文。

返回给问答主链路的 `PreparedConversationContext` 包含：

| 字段 | 含义 |
| --- | --- |
| `text` | 滚动摘要和预算内最近消息组成的模型上下文 |
| `standaloneQuery` | 可脱离历史理解的问题，用于意图判断和检索 |
| `snapshotVersion` | 当前摘要快照版本 |
| `coveredThroughSequence` | 摘要已经覆盖到的消息序号 |
| `recentMessageCount` | 本轮保留的原始消息数 |
| `estimatedTokens`、`budgetTokens` | 实际估算用量和可用预算 |
| `compacted`、`truncated` | 本轮是否压缩、是否发生预算截断 |
| `queryRewritten` | 当前问题是否被实际改写 |

这里的 `standaloneQuery` 是会话层产生的“独立问题”，并不一定等于最终传给检索器的 query。完整的问题文本流转参见[原始问题、独立问题与独立检索问题](./ask-context-memory.md#query-forms)。统计字段参见[非敏感上下文统计](./ask-context-memory.md#context-stats)。

## 非敏感上下文统计 {#context-stats}

`PreparedConversationContext.stats` 会作为 `data-retrieval.data.context` 发送给前端，也会进入问答观测输出。称为“非敏感”，是因为该对象只描述处理规模和状态，不包含用户问题、消息正文、摘要正文、短时记忆、长期记忆、session ID 或 user ID。

完整字段解释：

| 字段 | 类型 | 具体含义 | 常见误解 |
| --- | --- | --- | --- |
| `enabled` | boolean | 本轮是否启用了会话上下文功能并且提供了 session ID | false 不代表系统故障，也可能只是无 session 的无状态问答 |
| `snapshotVersion` | number | 本轮读取到的最新滚动摘要版本；没有快照时为 0 | 不是会话版本，也不是消息总数 |
| `coveredThroughSequence` | number | 当前摘要已经覆盖到的最后一条消息序号；后续只加载更大的 sequence | 不表示消息被删除，原始消息仍保留在数据库 |
| `recentMessageCount` | number | 经过 Token 预算选择后，本轮实际放进会话上下文的原始消息条数 | 是消息条数，不是对话轮数，也不是数据库中的全部消息数 |
| `estimatedTokens` | number | `text` 中滚动摘要和最近消息的估算 Token 数 | 不包含系统提示词、RAG 证据、用户当前问题和模型输出的总 Token |
| `budgetTokens` | number | 模型窗口扣除输出、系统提示词、RAG 和安全预留后的会话可用预算 | 不是模型完整上下文窗口大小 |
| `compacted` | boolean | 本轮回答开始前是否因硬阈值成功生成了新摘要快照 | 不反映回答完成后的软阈值压缩 |
| `truncated` | boolean | 组装本轮上下文时是否因预算截断了摘要或消息 | 不表示数据库原文被修改，也不表示模型回答被截断 |
| `queryRewritten` | boolean | 问题改写器返回 changed=true，且 `standaloneQuery` 与原问题确实不同 | 不表示 LLM Router 又生成了 `rewrittenQuery` |

示例：

```json
{
  "enabled": true,
  "snapshotVersion": 2,
  "coveredThroughSequence": 24,
  "recentMessageCount": 12,
  "estimatedTokens": 4320,
  "budgetTokens": 20480,
  "compacted": false,
  "truncated": false,
  "queryRewritten": true
}
```

该示例表示：上下文功能已启用，使用第 2 版摘要，该摘要覆盖到消息序号 24；本轮另外带入了 12 条原始消息，组成的会话上下文约 4320 Token，可用预算是 20480 Token；本轮没有执行硬压缩和预算截断，但当前追问已被改写为独立问题。

上下文功能关闭或没有 session ID 时，`enabled=false`，版本、覆盖序号、消息数和估算 Token 都为 0，`standaloneQuery` 直接使用原问题。

## 会话上下文压缩器 {#context-compression}

`ConversationContextService.compactState()` 只有在模型可用、未摘要消息数超过保留轮数，并达到 Token 阈值时才调用模型。默认软阈值为会话预算的 `70%`，硬阈值为 `90%`，压缩后仍保留最近 `6` 轮原文。

当前系统提示词：

```text
你是会话上下文压缩器。请把旧摘要与新增对话合并成可供后续对话继续使用的滚动摘要。
必须保留用户目标、明确事实、决定、数字、日期、否定条件、用户纠正、助手承诺和未解决问题。
不得编造；不确定内容要明确标注。不要把助手基于知识库生成的结论升级为永久可信事实。
删除寒暄、重复表达和已经被后续消息推翻的旧状态。输出简洁中文结构化结果。
```

用户提示词模板：

```text
已有滚动上下文：
{previousContext}

本次需要压缩的新增对话：
{messages}
```

结构化输出字段：

| 字段 | 类型 | 项目中的用途 |
| --- | --- | --- |
| `summary` | string，必填 | 新滚动摘要正文；会按目标 Token 数再次截断 |
| `conversationGoal` | string 或 null | 当前会话正在解决的目标 |
| `confirmedFacts` | string[]，必填 | 用户明确给出的事实，不等同于知识库证据 |
| `decisions` | string[]，必填 | 已确认的方案或选择 |
| `constraints` | string[]，必填 | 语言、格式、范围和禁止项等限制 |
| `userCorrections` | string[]，必填 | 用户对之前内容的纠正，后续优先使用 |
| `assistantCommitments` | string[]，必填 | 助手已经承诺但可能尚未完成的事项 |
| `openQuestions` | string[]，必填 | 仍待确认或解决的问题 |
| `referencedEntities` | string[]，必填 | 人物、项目、文件和模块等后续可能继续指代的对象 |

结果作为新版本写入 `kh_chat_context_snapshot`，原始消息不会删除。同步压缩失败时保留预算内最近原文；回答后软压缩失败时记录告警，下一轮继续尝试。

更完整的 Token 配置、数据表和并发策略参见[多轮会话上下文压缩](./conversation-context-compression.md)。

## 多轮问题改写器 {#query-rewrite}

`ConversationContextService.rewriteQuery()` 在存在历史上下文且模型可用时执行，只把依赖上下文的当前问题改成可独立检索的问题。

当前系统提示词：

```text
你是多轮对话问题改写器。只负责将当前问题改写成脱离历史也能理解的独立问题，不要回答问题。
仅补全历史中明确出现的指代、对象和约束；不得添加未知事实，不得改变用户意图。
如果当前问题已经独立完整，原样返回并设置 changed=false。
```

用户提示词模板：

```text
会话上下文：
{conversationContext}

当前问题：{query}
```

| 字段 | 类型 | 项目中的用途 |
| --- | --- | --- |
| `standaloneQuery` | string，必填 | 最长保留 2000 字符；用于意图判断、记忆召回、知识库检索和相关性过滤 |
| `changed` | boolean，必填 | 只有为 true 且结果与原问题不同，`queryRewritten` 才为 true |

例如历史正在讨论“深圳差旅标准”，当前问题为“那住宿上限呢”，可以改写为“深圳差旅住宿费用上限是多少”。最终回答、`data-done.query` 和消息持久化仍使用用户原始问题。

## 原始问题、独立问题与独立检索问题 {#query-forms}

这三个名称表示同一轮请求在不同阶段使用的文本版本。当前代码中没有名为 `independentRetrievalQuery` 的字段；文档中的“独立检索问题”指最终传给 `RetrievalService.search()` 的有效 query。

```text
用户原始问题 originalQuery
  ↓ ConversationContextService.rewriteQuery()
独立问题 standaloneQuery
  ↓ standaloneQuery 为空时回退 originalQuery
路由问题 routingQuery
  ↓ QueryIntentService.judge()
可选检索改写 intent.rewrittenQuery
  ↓ rewrittenQuery 为空时回退 routingQuery
独立检索问题 / retrieval.query
```

| 名称 | 代码变量 | 解决的问题 | 具体消费者 |
| --- | --- | --- | --- |
| 原始问题 | `originalQuery`、`dto.query` | 保留用户真实表达，避免中间改写覆盖用户意图 | 最终回答提示词、消息持久化、`data-done.query`、Direct 分支 |
| 独立问题 | `conversation.standaloneQuery` | 补全“他、那里、这个制度、那深圳呢”等依赖历史的指代和约束 | 形成 `routingQuery`，供长期记忆召回、LLM Router 和证据相关性过滤使用 |
| 路由问题 | `routingQuery` | 为独立问题提供稳定回退值 | `standaloneQuery || originalQuery`，本身不是额外一次模型改写 |
| 检索改写 | `intent.rewrittenQuery` | 把完整自然语言进一步整理成适合 BM25、向量或图谱召回的表达 | 只在 `needsRetrieval=true` 且非空时使用 |
| 独立检索问题 | `intent.rewrittenQuery || routingQuery` | 作为检索器真正执行的 query | `RetrievalService.search()`、LangFuse `retrieval.search.input.query`、`data-retrieval.query` |

两次改写的区别：

| 对比 | 独立问题 `standaloneQuery` | 检索改写 `rewrittenQuery` |
| --- | --- | --- |
| 所属模块 | 上下文与记忆 | Query Intent 路由 |
| 核心目标 | 消除多轮指代，让问题脱离历史也能读懂 | 提升关键词、语义或图谱检索效果 |
| 是否读取会话上下文 | 是，同时可读取短时记忆 | 否，只接收已经形成的 `routingQuery` |
| 是否一定产生新文本 | 否，问题已完整或模型不可用时等于原问题 | 否，Router 可不返回该字段 |
| 统计标记 | `context.queryRewritten` | 不影响 `context.queryRewritten` |

完整示例：

```text
最近对话：用户正在询问广州分公司的差旅住宿标准。
originalQuery：那深圳呢？
standaloneQuery：深圳分公司的差旅住宿上限是多少？
routingQuery：深圳分公司的差旅住宿上限是多少？
intent.rewrittenQuery：深圳 分公司 差旅 住宿 标准 上限
retrieval.query：深圳 分公司 差旅 住宿 标准 上限
回答模型 query：那深圳呢？
```

检索完成后，`withAnswerQuery(retrieval, routingQuery)` 会把证据相关性过滤使用的问题恢复为 `routingQuery`。因此关键词扩展后的 `rewrittenQuery` 只负责找候选，不会改变证据充分性判断的原始语义；回答生成再使用 `originalQuery`，并同时注入会话上下文和本轮证据。

Direct 分支没有知识库检索，因此不会形成实际的独立检索问题；`data-retrieval.query` 使用原始问题。问题改写或 Router 失败时都采用回退值继续执行，不会让 query 变为空。

### 问题改写、长期记忆和 Router 的调用关系 {#rewrite-memory-router-order}

主 SSE 链路中的实际代码顺序是：

```text
召回 Redis 短时记忆
  ↓ await
加载滚动摘要和最近消息，并生成 standaloneQuery
  ↓ await
routingQuery = standaloneQuery || originalQuery
  ↓ await
使用 userId + routingQuery 召回用户长期记忆
  ↓ await
QueryIntentService.judge(routingQuery)
  ↓
进入 Direct 或 Retrieval 分支
```

因此，问题改写和用户长期记忆召回当前不是并行执行。长期记忆召回依赖改写后形成的 `routingQuery`，避免使用“那深圳呢”一类缺少完整语义的原始追问匹配关键词。

各组件的输入边界如下：

| 组件 | 实际输入 | 不会接收 |
| --- | --- | --- |
| 多轮问题改写器 | `originalQuery`、滚动摘要、最近消息、Redis 短时记忆 | 用户长期记忆、RAG 证据 |
| 用户长期记忆召回 | `userId`、`routingQuery` | 不调用 LLM，只执行 PostgreSQL 查询和本地评分 |
| LLM Router | 只有 `routingQuery` | 长期记忆召回结果、滚动摘要、短时记忆正文 |
| 最终回答模型 | `originalQuery`、会话上下文、短时记忆、长期记忆，以及 Retrieval 分支的本轮证据 | 不会把 `standaloneQuery` 或 `rewrittenQuery` 冒充成用户原话 |

长期记忆召回虽然在代码中先于 LLM Router 完成，但其结果 `memoryContext` 不会传给 `QueryIntentService.judge()`。两者只是共同使用 `routingQuery`：前者准备最终回答需要的用户背景，后者判断是否需要查询知识库。

从数据依赖看，得到 `routingQuery` 后，长期记忆召回和 LLM Router 互不依赖，理论上可以并行；当前实现使用两个连续的 `await`，所以实际仍是串行。若未来改为并行，需要继续保证 Direct 和 Retrieval 两条分支都能取得完整的 `memoryContext`。

示例：

```text
originalQuery：那深圳呢？
standaloneQuery：深圳分公司的差旅住宿上限是多少？

长期记忆召回输入：
userId + “深圳分公司的差旅住宿上限是多少？”

LLM Router 输入：
“深圳分公司的差旅住宿上限是多少？”

最终回答模型的用户问题：
“那深圳呢？”
```

这里长期记忆可能为最终回答补充“用户喜欢直接给出金额”等偏好，但不会影响 Router 的 `needsRetrieval` 判断。Router 可选生成的 `rewrittenQuery` 只用于查找知识库候选，例如“深圳 分公司 差旅 住宿 标准 上限”。

还需要区分回答后的用户长期记忆抽取：它在消息事务提交后以非阻塞方式启动，与这里的回答前长期记忆召回不是同一个动作。回答前召回遵循上述串行顺序；回答后抽取与短时记忆持久化、软阈值摘要检查可能并行完成。

## 会话短时记忆 {#short-term-memory}

**回答前召回。** `ShortTermMemoryService.retrieveForQuery()` 从当前 session 的 Redis Hash 读取有效记录，评分综合问题相关度、importance、confidence、新近度，以及 correction 和 constraint 类型加成。结果最多 8 条并受 3000 字符预算限制，同时参与问题改写和回答提示词。精确权重与最大值参见[短时记忆召回分数](./scoring-system.md#short-memory-retrieval-score)。

**回答后抽取。** `extractAndSaveFromQa()` 先用规则识别“接下来、不要、改成、决定、下一步、忘掉”等表达；未命中时直接跳过，命中且开启模型抽取时优先调用结构化 LLM，模型未配置、超时、失败或返回空数组时再执行规则兜底。模型默认超时 3 秒。

当前系统提示词：

```text
你是当前会话的短时工作记忆抽取器。
只保存后续几轮仍可能用到的实体指代、临时约束、已确认决定、待办、用户纠正和会话内事实。
不要复制完整问答，不要保存知识库证据或助手自行推断的企业事实，不要保存跨会话的长期用户偏好。
key 必须稳定、简短，使用小写英文和点号，例如 constraint.answer_language、entity.current_document。
如果新信息修正已有记忆，使用相同 key 执行 upsert；如果用户要求忘记某项，使用 delete。
没有值得保存或删除的信息时返回空 operations。
```

结构化结果为 `operations` 数组：

| 字段 | 类型与取值 | 项目中的用途 |
| --- | --- | --- |
| `action` | `upsert` 或 `delete` | 新增、覆盖或删除稳定 key |
| `type` | `entity`、`constraint`、`decision`、`task`、`correction`、`fact` | 当前对象、临时约束、决定、待办、纠正或会话事实 |
| `key` | string | Redis Hash 字段，标准化为稳定小写 key |
| `content` | string | 记忆正文，最长 1000 字符 |
| `keywords` | string[] | 后续召回的关键词 |
| [`importance`](./scoring-system.md#memory-signals) | number，`0..1` | 后续继续保留和优先召回的价值 |
| [`confidence`](./scoring-system.md#memory-signals) | number，`0..1` | 抽取结果来自明确陈述的可信程度 |

规则与模型结果按 key 合并，通过 Redis 原子操作写入。默认每个 session 最多 32 条、TTL 24 小时；Redis 失败时 fail-open，不阻断问答。

完整 Redis 数据结构、部署、管理 API 和配置参见[会话短时记忆](./short-term-memory.md)。

## 用户长期记忆 {#long-term-memory}

用户长期记忆由 `MemoryService` 管理，保存在 PostgreSQL `kh_user_memory`。它以 user ID 为归属边界，可以跨 session 召回，不属于某个会话的滚动摘要，也没有 Redis 短时记忆的 TTL。

### 数据模型

| 字段 | 含义 |
| --- | --- |
| `userId` | 记忆所属用户，也是跨会话召回边界 |
| `memoryType` | `preference`、`fact`、`goal`、`project` 或 `event` |
| `content/summary` | 记忆正文和可选摘要，自动写入时最长分别为 1000、500 字符 |
| `keywords` | 轻量召回关键词，清洗后最多 20 个 |
| [`importance/confidence`](./scoring-system.md#memory-signals) | 保留价值和明确陈述可信度，均规范到 `0..1` |
| `source` | `chat`、`manual` 或 `import` |
| `sourceSessionId/sourceMessageIds` | 来源会话和消息；当前自动抽取会记录 session，但消息 ID 仍为空数组 |
| `metadata` | 抽取方式、抽取时间和重复强化时间等扩展信息 |
| `occurredAt/lastAccessedAt` | 事件时间和最近召回时间；当前自动抽取不会填写事件时间 |
| `deleted` | 软删除标记，召回和管理列表只读取未删除记录 |

五种业务类型的边界：

| 类型 | 保存内容 | 示例 |
| --- | --- | --- |
| `preference` | 用户长期偏好、习惯和表达风格 | 用户喜欢简洁直接的回答 |
| `fact` | 用户身份或背景事实 | 用户是后端开发工程师 |
| `goal` | 长期目标和计划 | 用户希望完成知识库系统重构 |
| `project` | 用户所属项目、系统和需求背景 | 用户正在开发 Knowledge Hub 项目 |
| `event` | 已发生且未来仍可能有价值的事件 | 用户已经完成文档上传模块 |

### 回答前召回

`MemoryService.retrieveForQuery()` 使用 user ID 和当前有效问题召回长期记忆。主 SSE 链路会先利用会话上下文形成 `routingQuery`，再用它召回用户记忆；没有 user ID 时直接返回空数组。

召回步骤：

1. 按更新时间读取该用户最近 300 条未删除记忆。
2. 从问题提取最多 40 个中英文轻量查询词。
3. 判断用户是否在明确询问“你还记得什么”“我的偏好/目标是什么”等记忆问题。
4. 普通问题要求至少命中一个词且基础分不低于 `1.5`；显式记忆问题会按目标类型过滤并增加类型权重。
5. 按分数降序最多返回 5 条，并批量更新 `lastAccessedAt`。

当前召回使用本地关键词匹配，没有使用 Embedding、向量数据库或语义重排。普通问题和显式记忆问题的精确公式参见[长期记忆召回分数](./scoring-system.md#long-memory-retrieval-score)。

召回结果格式化为独立提示词段：

```text
用户长期记忆（仅在与当前问题相关时使用，不要替代知识库证据）：
1. 类型：preference；内容：用户喜欢简洁直接的回答
2. 类型：project；内容：用户正在开发 Knowledge Hub 项目
```

该段同时进入 Direct 和 RAG 回答提示词，只用于理解用户背景，不能替代本轮知识库证据和 citations。

### 回答后抽取时机

一轮回答完整生成后，系统先在同一数据库事务中保存用户消息、助手消息和 QA 记录。事务成功提交后，`ChatService` 使用 `void memoryService.extractAndSaveFromQa(...)` 启动长期记忆抽取，输入为本轮用户原始问题和助手最终回答。

这是非阻塞调用：主链路不会等待长期记忆写入完成，抽取失败只记录 warning，也不会回滚已经保存的消息和回答。因此长期记忆属于最终一致性数据；下一轮请求如果立即到达，不保证上一轮记忆已经写入完成。

自动抽取必须同时满足：

- session 存在非空 user ID；
- 用户问题和助手回答均不为空；
- 回答不包含“当前知识库证据不足”“无法可靠回答”“未包含”等失败信号；
- 问题包含“记住、以后、我的、我是、我叫、我喜欢、我希望、我们项目、这个项目”等长期记忆信号。

普通知识问答不会无条件写入用户长期记忆。

### LLM 抽取和规则降级

当前系统提示词：

```text
你是基于 LoCoMo 思路的用户长期记忆抽取器。
只抽取对未来对话长期有帮助的用户记忆：用户偏好、个人事实、目标、项目背景、长期约束、明确要求。
不要抽取企业知识库证据中的事实，不要抽取仅本轮临时问题，不要把用户问过某个问题当成记忆。
如果没有值得长期保存的用户记忆，返回空 memories 数组。
```

结构化结果为 `memories` 数组：

| 字段 | 类型与取值 | 项目中的用途 |
| --- | --- | --- |
| `type` | `preference`、`fact`、`goal`、`project`、`event` | 用户偏好、个人事实、目标、项目背景或长期事件 |
| `content` | string，必填 | 可供未来会话复用的正文 |
| `summary` | string，可选 | 最长 500 字符的摘要 |
| `keywords` | string[]，可选 | 召回关键词；缺失时由正文提取 |
| [`importance`](./scoring-system.md#memory-signals) | number，可选 | 默认 `0.6`，规范到 `0..1` |
| [`confidence`](./scoring-system.md#memory-signals) | number，可选 | 默认 `0.7`，规范到 `0..1` |

模型结果会校验类型、过滤少于 4 个字符的正文、清洗关键词、截断正文和摘要，并裁剪分数。每轮最多处理 5 条。

回答模型未配置或没有 API Key 时，系统只解析明确的“记住……”指令，根据内容推断类型并使用 `importance=0.7`、`confidence=0.65`。如果模型已经可用但调用或解析失败，也会回退到同一套本地规则，保证明确的用户记忆指令不会因模型暂时不可用而丢失。

### 去重、强化和新增

保存前会读取该用户最近更新的 300 条有效记忆，并将正文转小写、移除空白和常见标点。标准化正文完全相等，或长度达到 8 个字符后互相包含，会被视为重复。

重复内容不会新增记录，而是：

- importance 和 confidence 分别取新旧最大值，不做平均；
- 合并、清洗并去重关键词；
- 在 metadata 中记录 `reinforcedAt`。

新内容使用 UUID 创建记录，保存 user ID、类型、正文、摘要、关键词、分数、来源 session 以及 `extractedBy/extractedAt`。当前去重只处理相同或包含关系，不能自动识别措辞差异较大的冲突偏好，也不会自动删除已经过时的旧记忆。

### 管理和当前限制

管理接口提供 `GET /memories`、`POST /memories` 和 `DELETE /memories/:id`，支持分页、按用户/类型/关键词查询、人工新增和软删除。人工新增默认使用 `importance=0.7`、`confidence=0.9`。

当前实现还没有自动过期、重要度衰减、归档、自然语言“忘记”操作或基于访问时间的淘汰；候选窗口只包含最近更新的 300 条记忆。`source='import'`、`occurredAt` 和自动来源消息 ID 已在模型中预留，但当前主问答抽取链路尚未完整使用。

## 短时记忆与长期记忆的统一提取流程 {#memory-extraction-flow}

两类记忆都在回答完成、消息和 QA 记录事务提交后处理，采用统一的流程骨架，但使用不同的信号集合、结构化 Schema 和存储策略：

```text
本轮回答完成
  ↓
校验用户/会话身份、问题和回答是否有效
  ↓
正则预判对应记忆信号
  ↓
未命中：跳过本轮该类记忆抽取
  ↓ 命中
优先调用对应的 LLM 结构化抽取器
  ↓
模型未配置、关闭、超时、调用失败或返回空结果
  ↓
使用本地规则抽取兜底
  ↓
类型白名单、内容长度、关键词、分数和安全校验
  ↓
去重/合并/强化
  ↓
写入对应存储，并记录降级和观测信息
```

### 长期记忆判定

长期记忆由 `MemoryService.shouldAttemptExtraction()` 预判，关注跨会话仍有效的用户信息。触发信号包括“记住、记下、以后、我的、我是、我叫、我喜欢、我很喜欢、我非常喜欢、我不太喜欢、我偏好、我希望、我需要、我负责、我们项目、本项目”等自然表达。命中后动态读取问答模型配置并优先执行 `MEMORY_EXTRACTION_PROMPT`；没有可用模型或模型异常时，使用“记住……”和用户自述规则提取。

长期记忆结果以 `memories` 数组返回，每轮最多处理 5 条，支持 `preference`、`fact`、`goal`、`project` 和 `event`。保存前会过滤敏感凭证和指令覆盖内容，并与当前用户最近 300 条记忆按标准化正文做相等/包含去重；重复记录强化分数和关键词，新记录写入 PostgreSQL `kh_user_memory`。

### 短时记忆判定

短时记忆由 `ShortTermMemoryService.shouldAttemptExtraction()` 预判，关注当前会话后续几轮仍可能使用的工作状态。触发信号包括临时约束、决定、纠正、待办、当前实体以及“清除/删除本会话短时记忆”等表达。命中后优先执行 `SHORT_TERM_MEMORY_EXTRACTION_PROMPT`，要求返回 `operations` 数组；模型无有效结果时，执行本地规则生成 `upsert` 操作。

短时记忆额外支持 `delete` 和 `clear`：同一概念通过稳定 key 覆盖旧值，清除整个会话则由本地规则强制生成 `clear`，不依赖模型是否正确理解。操作经过 key 标准化、类型白名单、敏感内容过滤和 `sourceSequence` 顺序校验后，交给 Redis Lua 脚本原子执行，并同时处理滑动 TTL、过期清理和最多 32 条容量淘汰。

### 两类记忆的边界

| 判断问题 | 长期记忆 | 短时记忆 |
| --- | --- | --- |
| 信息有效范围 | 用户跨会话背景和偏好 | 当前 session 的工作状态 |
| LLM 输出 | `memories` | `operations` |
| 典型类型 | `preference`、`fact`、`goal`、`project`、`event` | `entity`、`constraint`、`decision`、`task`、`correction`、`fact` |
| 持久化 | PostgreSQL，支持长期管理和软删除 | Redis，默认 24 小时滑动过期 |
| 失败处理 | 规则兜底，失败只记录告警 | 规则兜底，Redis 失败按 fail-open 跳过更新 |
| 企业事实边界 | 不能替代本轮 RAG citations | 不能替代本轮 RAG citations |

两条链路彼此独立，因此同一句话可能同时产生两类记忆。例如“以后所有会话都用中文”既可作为长期偏好保存，也可作为当前会话约束写入 Redis；前者服务后续新会话，后者立即影响当前会话。

### 构建流程与关键代码映射

| 流程节点 | 关键实现 | 说明 |
| --- | --- | --- |
| 回答完成后的触发 | `chat.service.ts#persistAskResult` | 事务提交后异步启动长期记忆，并在主链路中触发短时记忆抽取；两者都不阻塞已经生成的回答。 |
| 长期记忆信号预判 | `memory.service.ts#shouldAttemptExtraction` | 校验用户身份、问题/回答有效性和“记住、喜欢、希望、项目”等跨会话信号。 |
| 长期记忆 LLM 抽取 | `memory.service.ts#extractWithLlm`、`prompts/memory.prompt.ts` | 按 `memories` Schema 输出候选记忆；调用失败或空结果进入规则兜底。 |
| 长期记忆保存 | `memory.service.ts#extractAndSaveFromQa` | 安全过滤、标准化、最近 300 条候选去重/强化后写入 `kh_user_memory`。 |
| 短时记忆信号预判 | `short-term-memory.service.ts#shouldAttemptExtraction` | 识别临时约束、决定、纠正、待办、当前实体和清除指令。 |
| 短时记忆 LLM 抽取 | `short-term-memory.service.ts#extractWithLlm`、`prompts/short-term-memory.prompt.ts` | 读取当前 Redis 记忆并输出 `upsert/delete/clear` operations；默认 3 秒超时。 |
| 短时记忆规则兜底 | `short-term-memory.service.ts#extractWithRules` | 模型未配置、失败、超时或空数组时生成本地操作；清除语义始终由规则保护。 |
| 短时记忆原子持久化 | `short-term-memory.service.ts#applyOperations` | 通过 Redis Lua 脚本处理顺序校验、更新、删除、清空、滑动 TTL 和容量淘汰。 |
| 回答前召回 | `short-term-memory.service.ts#retrieveForQuery`、`memory.service.ts#retrieveForQuery` | 分别从 Redis 和 PostgreSQL 召回，按相关度、重要度、置信度和时效排序后注入提示词。 |

因此，文档中所说的“LLM 优先、规则兜底”不是抽象建议，而是两个服务在回答完成后的实际执行路径；主问答、消息事务和记忆持久化之间通过异步与 fail-open 边界解耦。

## 回答提示词中的注入方式 {#prompt-injection}

三类上下文作为相互独立的段落注入通用回答和 RAG 回答：

| 变量 | 来源 | 注入边界 |
| --- | --- | --- |
| `conversationSection` | 滚动摘要与预算内最近消息 | 只用于理解追问、用户约束和连续性 |
| `shortTermMemorySection` | 当前 session 的 Redis 记忆 | 只用于维持当前会话状态，冲突时优先最近纠正 |
| `memorySection` | 当前 user ID 的长期记忆 | 只在与问题相关时使用，不主动暴露无关记忆 |
| `contextText` | 本轮检索 citations | 企业知识事实的唯一依据，仅 RAG 回答存在 |

Direct 分支允许基于三类上下文自然回答，但不得编造企业内部资料。RAG 分支明确要求：会话上下文和记忆不能替代本轮引用证据。

即使使用 `standaloneQuery` 完成检索，传给回答模型的 `{query}` 仍是用户原始问题。

## 回答后更新顺序 {#after-answer}

回答完成后的顺序如下：

```mermaid
flowchart TD
    A["助手完整回答生成完成"] --> B["开启数据库事务（PostgreSQL）"]
    B --> C["保存用户消息、助手消息和问答记录"]
    C --> D["更新会话标题、预览、计数和最后活动时间"]
    D --> E{"事务是否成功？"}

    E -- "否" --> F["回滚消息与问答记录"]
    F --> G["本轮持久化失败，不执行后续更新"]

    E -- "是" --> H["提交事务"]
    H --> I["异步启动用户长期记忆抽取"]
    I --> J["主链路不等待长期记忆结果"]
    I -. "异步执行" .-> K{"是否存在用户 ID 和长期记忆信号？"}
    K -- "否" --> L["跳过长期记忆写入"]
    K -- "是" --> M["使用模型或规则抽取、去重和强化记忆"]
    M --> N["写入用户长期记忆表（PostgreSQL）"]
    M -. "失败" .-> O["记录警告，不影响本轮回答"]

    J --> P["预判当前会话短时记忆信号"]
    P --> Q["命中后 LLM 优先，失败/空结果规则兜底"]
    Q --> R["合并操作并原子写入 Redis"]
    P -. "失败" .-> S["记录警告，继续主链路"]
    R --> T["检查回答后软压缩阈值"]
    S --> T

    T --> U{"上下文是否达到默认 70%？"}
    U -- "否" --> V["无需生成新摘要快照"]
    U -- "是" --> W["发送“正在压缩上下文”状态"]
    W --> X["根据旧快照和可压缩消息生成新滚动摘要"]
    X --> Y["保存新版会话上下文快照"]
    X -. "失败" .-> Z["记录警告，下一轮继续尝试"]
    Y --> AA["发送“上下文已就绪”状态"]
    Z --> AA

    L -. "完成时间不固定" .-> AB["本轮回答后处理结束"]
    N -. "完成时间不固定" .-> AB
    O -. "完成时间不固定" .-> AB
    V --> AB
    AA --> AB

    %% @link A #/docs/ask-context-memory?section=after-answer "查看回答后处理入口"
    %% @link B #/docs/ask-context-memory?section=after-answer "查看消息事务"
    %% @link C #/docs/ask-context-memory?section=after-answer "查看消息与 QA 保存"
    %% @link D #/docs/ask-context-memory?section=after-answer "查看会话元数据更新"
    %% @link E #/docs/ask-context-memory?section=after-answer "查看事务成功与失败分支"
    %% @link F #/docs/ask-context-memory?section=after-answer "查看事务回滚"
    %% @link G #/docs/ask-context-memory?section=fallback "查看持久化失败边界"
    %% @link H #/docs/ask-context-memory?section=after-answer "查看事务提交"
    %% @link I #/docs/ask-context-memory?section=long-term-memory "查看长期记忆异步抽取时机"
    %% @link J #/docs/ask-context-memory?section=long-term-memory "查看长期记忆为何不阻塞主链路"
    %% @link K #/docs/ask-context-memory?section=long-term-memory "查看用户长期记忆抽取"
    %% @link L #/docs/ask-context-memory?section=long-term-memory "查看长期记忆跳过条件"
    %% @link M #/docs/ask-context-memory?section=long-term-memory "查看 LLM 与规则抽取、去重和强化"
    %% @link N #/docs/ask-context-memory?section=long-term-memory "查看长期记忆持久化"
    %% @link O #/docs/ask-context-memory?section=fallback "查看长期记忆失败降级"
    %% @link P #/docs/ask-context-memory?section=short-term-memory "查看短时记忆抽取"
    %% @link Q #/docs/ask-context-memory?section=short-term-memory "查看规则抽取与 LLM 增强"
    %% @link R #/docs/ask-context-memory?section=short-term-memory "查看 Redis 原子更新"
    %% @link S #/docs/ask-context-memory?section=fallback "查看短时记忆失败降级"
    %% @link T #/docs/ask-context-memory?section=context-compression "查看回答后软阈值检查"
    %% @link U #/docs/ask-context-memory?section=context-compression "查看软阈值判断"
    %% @link V #/docs/ask-context-memory?section=context-compression "查看未达到阈值时的行为"
    %% @link W #/docs/ask-context-memory?section=sse-observability "查看压缩中的 SSE 状态"
    %% @link X #/docs/ask-context-memory?section=context-compression "查看滚动摘要压缩"
    %% @link Y #/docs/ask-context-memory?section=context-compression "查看摘要快照保存"
    %% @link Z #/docs/ask-context-memory?section=fallback "查看摘要失败降级"
    %% @link AA #/docs/ask-context-memory?section=sse-observability "查看上下文就绪 SSE 状态"
    %% @link AB #/docs/ask-context-memory?section=after-answer "查看回答后处理完成条件"
```

1. 在同一数据库事务中保存用户消息、助手消息和 QA 记录。
2. 更新会话标题、预览和最后活动时间。
3. 异步启动长期记忆抽取，不等待结果。
4. 从本轮问题和回答抽取短时记忆，并原子写入 Redis。
5. 检查软阈值；达到 `70%` 时生成下一版滚动摘要。

长期记忆抽取与后续步骤可能并行执行，完成顺序不固定。消息与 QA 记录失败会回滚事务；短时记忆、上下文软压缩和长期记忆失败只记录告警，不回滚已经完成的回答。

## SSE 状态与观测 {#sse-observability}

上下文压缩通过瞬时 `data-status` 事件反馈给前端：

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `stage` | `context_compressing` | 正在压缩较早对话 |
| `stage` | `context_ready` | 压缩完成或已降级并继续回答 |
| `compression.phase` | `started`、`completed`、`failed` | 本次压缩结果 |
| `compression.reason` | `hard_threshold`、`soft_threshold` | 回答前同步压缩或回答后压缩 |

这些状态带 `transient=true`，不会保存进会话历史。`data-retrieval.context` 只返回版本、Token、消息数、是否压缩和是否改写等非敏感统计。

相关 LangFuse spans：

- `memory.short_term.retrieve`
- `conversation.context.load`
- `conversation.context.compact`
- `conversation.query_rewrite`
- `memory.retrieve`
- `memory.short_term.extract`
- `memory.short_term.persist`

## 降级边界 {#fallback}

- 没有 session ID：不加载会话摘要、最近消息和短时记忆，按无状态问题继续。
- 没有 user ID：不召回或抽取用户长期记忆。
- Redis 不可用：短时记忆返回空结果，不中断回答。
- 上下文压缩或问题改写失败：使用预算内最近消息和原问题。
- 记忆召回失败：对应提示词段为空，不影响知识库检索。
- 短时或长期记忆抽取失败：不影响已保存的消息和最终 SSE 结果。
- 任何上下文或记忆都不能替代本轮 RAG citations。

## 核心实现 {#source-code}

- `src/conversation-context/conversation-context.service.ts`
- `src/prompts/conversation-context.prompt.ts`
- `src/memory/short-term-memory.service.ts`
- `src/prompts/short-term-memory.prompt.ts`
- `src/memory/memory.service.ts`
- `src/prompts/memory.prompt.ts`
- `src/retrieval/document-ask.service.ts`
- `src/retrieval/answer-generation.service.ts`
