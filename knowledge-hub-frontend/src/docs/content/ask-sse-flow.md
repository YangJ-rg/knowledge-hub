# Ask SSE 接口完整流程

本文描述当前代码中 `GET /chat/ask/sse` 的完整执行链路。该接口面向前端对话页，负责会话校验、知识库问答流、消息持久化和反馈闭环。

## 1. 接口职责

| 接口                | DTO             | 会话处理                 | 问答结果持久化                       | 适用场景                                 |
| ------------------- | --------------- | ------------------------ | ------------------------------------ | ---------------------------------------- |
| `GET /chat/ask/sse` | `ChatAskSseDto` | 校验已有会话或创建新会话 | 是，保存用户消息、助手消息和 QA 记录 | 前端对话页、需要历史记录和反馈闭环的问答 |

接口调用 `DocumentAskService.pipeAskUiMessageStream()` 完成意图识别、检索、上下文构造、回答生成、SSE 输出和 LangFuse 埋点。

代码入口：

- [`ChatController.askSse()`](../src/chat/chat.controller.ts)
- [`DocumentAskService.pipeAskUiMessageStream()`](../src/retrieval/document-ask.service.ts)

## 2. 请求契约

接口使用 `GET`，参数放在 query string 中。

| 参数           | 必填 | 类型与限制                           | 默认值                           | 说明                                                            |
| -------------- | ---- | ------------------------------------ | -------------------------------- | --------------------------------------------------------------- |
| `query`        | 是   | string                               | 无                               | 用户原始问题；当前 DTO 只校验字符串类型，前端会额外拦截空白问题 |
| `sessionId`    | 否   | string                               | 无                               | 传入时必须对应未删除的会话                                      |
| `mode`         | 否   | `auto`、`hybrid`、`graph`、`agentic` | `auto`                           | 指定检索路由方式                                                |
| `topK`         | 否   | integer，`1..50`                     | `10`                             | 最终保留的检索结果数                                            |
| `maxCitations` | 否   | integer，`1..20`                     | `ANSWER_MAX_CITATIONS`，默认 `8` | 最多进入回答上下文的证据数                                      |
| `userId`       | 否   | string                               | 无                               | 用于会话归属、用户记忆和检索上下文                              |
| `teamIds`      | 否   | string[]；URL 中可用逗号分隔         | `[]`                             | 检索上下文中的团队 ID                                           |
| `role`         | 否   | string                               | 无                               | 预留的检索角色上下文                                            |
| `knowledgeScope` | 否 | `knowledge`、`code`、`auto` | `auto` | `code` 走受控代码静态索引；`knowledge`/`auto` 保持原知识库问答链路 |

全局 `ValidationPipe` 开启了 `whitelist`、`transform` 和 `forbidNonWhitelisted`：数值参数会转换后校验，未知参数会导致 `400`，`teamIds=a,b` 会转换为 `['a', 'b']`。

如果启用 `API_KEY_AUTH_ENABLED=true`，请求还必须携带以下任一认证头：

```http
x-api-key: <API_KEY>
```

```http
Authorization: Bearer <API_KEY>
```

> 当前 `userId`、`teamIds` 和 `role` 是调用方传入的上下文。检索类型定义明确将权限过滤标为后续扩展，因此不能把这些 query 参数视为已经实现的文档访问控制。

## 3. 全链路流程图

```mermaid
flowchart TD
    A["1. 接收问题并校验会话"] --> B["2. 加载上下文与记忆"]
    A --> Z{"问题是否包含代码实现线索？"}
    Z -- "是" --> ZA["代码静态索引、检索与调用链"]
    ZA --> ZB["基于代码证据生成回答"]
    ZB --> I
    Z -- "否" --> B
    B --> C{"3. 是否需要检索知识库？"}
    C -- "否" --> D["4A. 生成通用回答"]
    C -- "是" --> E["4B. 选择检索计划"]
    E --> F["5. 多路召回、融合与精排"]
    F --> G["6. 构造证据与引用"]
    G --> H["7. 生成检索增强回答（RAG）"]
    D --> I["8. 通过 SSE 流式输出回答"]
    H --> I
    I --> J["9. 保存消息并更新记忆"]

    %% @link A #/docs/ask-sse-nodes?section=request-session "查看请求入口与会话校验"
    %% @link Z #/docs/code-business-qa?section=request "查看代码问答分流"
    %% @link ZA #/docs/code-business-qa?section=flow "查看代码业务问答全流程"
    %% @link ZB #/docs/code-business-qa?section=answer "查看代码证据回答"
    %% @link B #/docs/ask-context-memory?section=overview "查看智能问答中的全部上下文与记忆"
    %% @link C #/docs/ask-sse-nodes?section=query-intent "查看检索意图判断"
    %% @link D #/docs/ask-sse-nodes?section=general-answer "查看通用回答分支"
    %% @link E #/docs/ask-sse-nodes?section=retrieval-plan "查看检索路由计划"
    %% @link F #/docs/ask-sse-nodes?section=retrieve-rerank "查看召回融合与精排"
    %% @link G #/docs/ask-sse-nodes?section=evidence-citations "查看证据与引用构造"
    %% @link H #/docs/ask-sse-nodes?section=rag-answer "查看 RAG 回答生成"
    %% @link I #/docs/ask-sse-nodes?section=sse-output "查看 SSE 流式输出"
    %% @link J #/docs/ask-context-memory?section=after-answer "查看回答后的持久化与记忆更新"
```

各节点的职责、输入输出、异常处理和源码位置参见[智能问答流程节点详解](./ask-sse-nodes.md)。

## 4. 入口与会话阶段

### 4.1 前端发起请求

AI 问答页使用 AI SDK 的 `DefaultChatTransport`，但自定义了 `fetch`：

1. 从 AI SDK 请求体的最后一条 `user` 消息中提取文本。
2. 把请求改写为 `GET /api/chat/ask/sse`。
3. 将问题写入 `query`，将当前会话写入 `sessionId`。
4. 追加当前用户的 `userId` 和 `teamIds`。
5. 删除 `content-type`，设置 `accept: text/event-stream`，并透传 `AbortSignal`。
6. Vite 开发代理移除 `/api` 前缀，最终请求后端 `/chat/ask/sse`。

相关实现：[`askSseTransport.js`](../../knowledge-hub-frontend/src/lib/askSseTransport.js) 和 [`AiQaPage.vue`](../../knowledge-hub-frontend/src/views/AiQaPage.vue)。

### 4.2 确保会话存在

`ChatController` 在打开 SSE 流之前调用 `ChatService.ensureSession()`：

- 传了 `sessionId`：查询 `deleted = false` 的会话；不存在时抛出 `404`，此时尚未建立 SSE 响应。
- 未传 `sessionId`：使用 Snowflake ID 创建会话，标题取当前问题，最长保留 120 个字符。

直接调用 `/chat/ask/sse` 时建议先通过 `POST /chat/sessions` 创建会话，再把返回的 ID 作为 `sessionId` 传入。当前 SSE 数据没有返回自动创建的 session ID，省略该参数会使调用方难以继续使用同一个会话。

## 5. SSE 初始化与 LangFuse 根 Trace

`DocumentAskService` 动态加载 AI SDK，然后创建 UI Message Stream。每次请求使用一个 `document.ask.stream` 根 trace，主要信息包括：

- input：`query`、`mode`、`topK`、`maxCitations`、`userId`、团队数量、`role`；
- metadata：`channel=stream`、模式、是否有用户上下文、模型是否启用及模型名；
- context：哈希/处理后的 trace user ID、chat session ID、`knowledge-qa` 与检索模式标签；
- `metadata.channel`：有 session ID 时为 `chat`，否则为 `document`。

流建立后首先发送：

1. `start`：message metadata 中包含原始 `query` 和 `mode`。
2. `data-status`：初始事件 ID 为 `status`、`stage=start`，并标记 `transient=true`，不会作为普通消息部分长期保留。

## 6. 会话上下文加载与压缩

该阶段负责加载滚动摘要和最近消息、按 Token 预算压缩旧对话，并把依赖历史的追问改写为独立问题。具体实现已归入“上下文与记忆”分类。

[点击查看智能问答中的上下文与记忆完整链路](./ask-context-memory.md#overview)，并可在其中继续点击流程节点进入上下文压缩器、问题改写器和 SSE 压缩状态说明。

## 7. 短时记忆与用户长期记忆

该阶段负责召回当前 session 的 Redis 短时记忆和当前用户的跨会话长期记忆，并在回答完成后更新两类记忆。

[点击查看短时记忆、长期记忆的统一提取流程、召回方式和提示词注入边界](./ask-context-memory.md#memory-extraction-flow)。企业知识事实仍只能来自本轮 RAG citations，任何记忆都不能替代检索证据。

## 8. 意图判断与两条回答分支

`QueryIntentService.judge()` 先用规则判断，再在需要时调用结构化 LLM Router。

LLM Router 的实际系统提示词、`needsRetrieval`、`intent`、`reason`、`rewrittenQuery` 字段和全部 intent 枚举参见[判断是否检索知识库的具体实现](./ask-sse-nodes.md#query-intent)。

LLM Router 不等于 Agentic RAG：前者在检索前决定“是否需要查知识库”，后者只在已经需要检索且计划选择 `agentic` 后，负责选择工具、执行多轮检索并判断证据是否充分。与 Retrieval Router 的完整分层关系参见[LLM Router、Retrieval Router 与 Agentic RAG 的关系](./ask-sse-nodes.md#router-agentic-boundary)。

规则可直接判定的情况包括：

- 问候、致谢、自我介绍等对话：不检索；
- “你还记得我……”一类用户记忆问题：不检索；
- 用户已经提供文本的润色、改写、翻译、总结：不检索；
- 明确提到知识库、上传文档、引用来源、公司制度或业务流程：进入检索。

规则无法确定时：

- LLM Router 可用：读取结构化的 `needsRetrieval`、`intent`、`reason` 和可选 `rewrittenQuery`；
- LLM 不可用、调用失败或输出无效：保守地进入检索，使用原问题作为 `rewrittenQuery`。

LangFuse 对应 span 为 `query.intent`。

### 8.1 Direct 分支：无需知识库

Direct 分支仍会发送完整的 UI 消息事件，但检索信息固定为：

- `mode=auto`；
- `plan=direct`；
- pipeline 各计数为 0；
- citations 为空；
- agent 中记录一轮“无需调用知识库检索”的原因。

随后调用 `generateGeneralStream()`。模型可用时进行通用流式回答；模型未启用或调用失败时，使用用户记忆或本地通用回复降级。Direct 响应的 `confidence` 固定为 `medium`，`insufficientEvidence=false`。

通用回答的实际系统提示词、上下文注入变量和流式返回信息参见[生成通用回答的具体实现](./ask-sse-nodes.md#general-answer)。

### 8.2 Retrieval 分支：知识库问答

如果 Router 给出了 `rewrittenQuery`，它只用于检索；构造回答提示词和最终响应时会恢复用户原始问题，避免改写后的检索词替代用户真实意图。

LangFuse 对应外层 span 为 `retrieval.search`。

## 9. 检索内部流程

### 9.1 路由计划

`RetrievalRouterService` 按显式 mode 优先选择计划：

普通规则 Router、Agentic Planner 和 Agentic Judge 的当前提示词与结构化输出参见[选择检索计划](./ask-sse-nodes.md#retrieval-plan)和[多路召回、融合与精排](./ask-sse-nodes.md#retrieve-rerank)。

| mode      | plan         | 行为                                                                                  |
| --------- | ------------ | ------------------------------------------------------------------------------------- |
| `hybrid`  | `hybridOnly` | 向量与 BM25 召回                                                                      |
| `graph`   | `graphOnly`  | Neo4j 图谱召回                                                                        |
| `agentic` | `plan=agentic` | Planner 组合 semantic、keyword、graph 工具，可多轮判断证据充分性                    |
| `auto`    | 取决于配置   | `AGENTIC_RAG_DEFAULT_ENABLED=true` 时走 agentic；否则按问题中的关系信号选择旧规则计划 |

旧规则下，关系、负责人、归属、因果、上下游等信号倾向图检索：有用户上下文时使用 `hybridThenGraph`，否则使用 `graphOnly`；没有图信号时使用 `hybridOnly`。

### 9.2 召回、融合与精排

本节涉及的向量、BM25、图谱、RRF、Cross Encoder 和最终分数不是同一量纲。各项公式、取值含义和降级关系统一参见[检索评分链路](./scoring-system.md#retrieval-scores)。

检索服务执行顺序如下：

1. 标准化 `topK` 到 `1..50`，默认 10。
2. 计算召回规模 `recallK = max(topK * 4, 20)`。
3. 根据 plan 执行向量、BM25、Graph 或 Agentic 多工具召回。
4. RRF 对多路已排序结果进行融合，并按 `chunkId/contentHash` 去重；候选上合并 `sourceTypes`。
5. RRF 候选上限为 `max(topK * 5, 30)`。
6. 可选 Cross Encoder 对小候选集精排；未配置、超时或失败时保留 RRF 排序。
7. 最终分优先取 `crossEncoderScore`，否则取 `rrfScore`，排序后截取 `topK`。

`data-retrieval` 会暴露 plan、Agentic 轮次和以下 pipeline 统计：`vectorHits`、`bm25Hits`、`graphHits`、`rrfCandidates`、`reranked`、`returned`、`crossEncoderEnabled`。

## 10. 回答上下文与证据充分性

`AnswerContextBuilderService` 不会把全部检索结果直接交给模型，而会继续收紧证据：

1. 丢弃正文为空的候选。
2. 从原问题提取中英文关键词，过滤没有命中关键词的候选。
3. 每段最多保留 `ANSWER_CONTEXT_CHUNK_CHARS` 字符，默认 1000。
4. 总上下文最多 `ANSWER_CONTEXT_TOTAL_CHARS` 字符，默认 6000。
5. 引用数量受 `maxCitations` 控制，默认 8，范围 `1..20`。
6. 按最终顺序生成从 1 开始的稳定引用编号。
7. 对年龄类问题额外检查是否真的存在年龄、生日或出生年份证据。

没有可用证据、关键词不相关、超过限制后无片段，或特定问题缺少必要事实时，返回 `insufficient=true` 和可读的 `insufficientReason`。

每条 citation 包含文档、分块、页码/页索引、位置框、标题路径、正文、来源类型及最终分等定位信息。LangFuse 对应 span 为 `answer.context_build`。

关键词过滤、字符预算、citation 全部字段和送入模型的证据格式参见[构造证据与引用的具体实现](./ask-sse-nodes.md#evidence-citations)。

## 11. 流式回答与降级策略

检索分支调用 `generateStream()`，Direct 分支调用 `generateGeneralStream()`。两者都把模型 delta 转成 `text-delta`。

RAG 回答的处理优先级：

1. 证据不足：不调用模型，直接输出“当前知识库证据不足”，`fallbackReason=insufficient_evidence`。
2. 回答模型未启用或缺少 API key：输出基于证据的抽取式摘要，`fallbackReason=llm_disabled`。
3. 模型正常：通过 OpenAI 兼容接口流式生成，并要求回答使用 `[n]` 引用。
4. 模型输出缺少引用时，服务会在流末尾追加引用补丁。
5. 模型调用失败：输出抽取式摘要，`fallbackReason=provider_error`，接口尽量继续成功结束。

通用回答不要求文档引用；模型不可用或失败时使用记忆/本地回复。生成观测记录模型、prompt 名称与版本、首 token 时间、usage、finish reason、fallback 和错误信息。当前 prompt 版本为 `general-answer@1` 或 `rag-answer@1`。

RAG 回答的实际系统提示词、用户提示词、上下文边界和 telemetry 字段参见[生成 RAG 回答的具体实现](./ask-sse-nodes.md#rag-answer)。

回答结束后还会做一次拒答语义检查。若最终文本包含“证据不足”“无法可靠回答”等模式，最终 citations 会被清空，`insufficientEvidence` 会变为 `true`。

## 12. SSE 事件协议与顺序

响应由 AI SDK `pipeUIMessageStreamToResponse()` 输出，响应头包含：

```http
Content-Type: text/event-stream
x-vercel-ai-ui-message-stream: v1
```

正常检索分支的逻辑事件顺序如下：

| 顺序 | chunk type       | 主要字段                                             | 用途                               |
| ---- | ---------------- | ---------------------------------------------------- | ---------------------------------- |
| 1    | `start`          | `messageMetadata.query/mode`                         | 开始一条助手消息                   |
| 2    | `data-status`    | `stage/message`                                      | 瞬时进度提示                       |
| 3    | `data-retrieval` | `query/mode/plan/pipeline/agent/resultCount/context` | 展示检索计划、统计与会话上下文状态 |
| 4    | `data-citations` | `citations/insufficient/insufficientReason`          | 在文本生成前给出候选证据           |
| 5    | `text-start`     | `id`                                                 | 开始文本块                         |
| 6..n | `text-delta`     | `id/delta`                                           | 增量答案，可出现多次               |
| n+1  | `text-end`       | `id`                                                 | 文本块结束                         |
| 可选 | `data-status`    | `stage/message/compression`                          | 压缩开始、完成或降级的瞬时状态     |
| n+2  | `data-done`      | 完整 `AskDocumentResponse`                           | 最终权威结果和观测 ID              |
| n+3  | `finish`         | `finishReason/messageMetadata`                       | UI 消息结束                        |

Direct 分支顺序相同，只是 `data-retrieval.plan=direct`、`resultCount=0`、citations 为空。

调用方应注意：

- `data-citations` 是生成前的候选引用，便于 UI 提前展示。
- 压缩状态可能出现在检索前，也可能在答案文本结束、`data-done` 之前出现。
- `data-status` 标记为 transient，只用于当前请求的进度 UI，不应持久化为聊天消息。
- 模型最终拒答时，服务可能在 `data-done` 中清空引用。
- 因此持久化、反馈、最终引用和证据状态必须以 `data-done` 为准。
- 不要自行拼接原始 SSE 字符串；推荐使用兼容 AI SDK UI Message Stream v1 的解析器。

`data-done.data` 的结构示例：

```json
{
  "query": "迟到规则是什么？",
  "answer": "迟到超过 30 分钟需要提交补卡说明。[1]",
  "citations": [
    {
      "index": 1,
      "documentId": "123",
      "documentTitle": "考勤制度",
      "chunkId": "chunk-1",
      "pageNumber": 3,
      "content": "迟到超过 30 分钟，应提交补卡说明。",
      "sourceTypes": ["vector", "bm25"],
      "finalScore": 0.91
    }
  ],
  "confidence": "medium",
  "insufficientEvidence": false,
  "retrieval": {
    "mode": "auto",
    "plan": "agentic",
    "vectorHits": 20,
    "bm25Hits": 20,
    "graphHits": 0,
    "rrfCandidates": 30,
    "reranked": 30,
    "returned": 5,
    "crossEncoderEnabled": true,
    "agent": { "rounds": [] }
  },
  "llm": {
    "enabled": true,
    "model": "qwen-plus",
    "fallback": false,
    "finishReason": "stop",
    "usage": { "input": 1200, "output": 120, "total": 1320 },
    "prompt": { "name": "rag-answer", "version": 1 }
  },
  "observability": {
    "traceId": "langfuse-trace-id",
    "qaRecordId": "qa-record-uuid"
  }
}
```

`confidence` 的计算规则为：证据不足或没有引用是 `low`；至少 2 条引用是 `high`；只有 1 条引用是 `medium`。Direct 分支固定为 `medium`。该值是证据数量等级而不是正确概率，参见[回答置信等级](./scoring-system.md#answer-confidence)。

## 13. 对话持久化

回答与 LangFuse 自动评分完成后，控制器通过 `onFinish` 回调调用 `ChatService.persistAskResult()`。

单个 PostgreSQL 事务中会完成四项写入：

1. 新增用户消息，写入 session 内递增的 `sequenceNo`、本轮 `turnId`，metadata 标记 `source=ask-sse`。
2. 新增助手消息，复用本轮 `turnId` 和下一条 `sequenceNo`，保存正文、citations、retrieval、LLM 信息、trace ID、QA record ID 和评估状态。
3. 新增完整 QA record，用于点赞/点踩、人工复核和数据集评估。
4. 更新会话标题、最后一条消息、`messageCount + 2`、`qaCount + 1` 和更新时间。

初始复核状态满足任一条件时为 `queued`，否则为 `not_required`：

- `confidence=low`；
- `insufficientEvidence=true`；
- `llm.fallbackReason=provider_error`。

事务提交后返回 `qaRecordId`，服务把它写入 `data-done.observability.qaRecordId`。因此客户端收到 `data-done` 时，主消息和 QA 记录已经提交成功，可以立即调用反馈接口。

消息事务之后还会更新短时记忆、滚动摘要和长期记忆；具体顺序、提示词和失败边界参见[回答后上下文与记忆更新](./ask-context-memory.md#after-answer)。

## 14. LangFuse 观测与自动评分

本节列出在线写入的 Score；每项的计算方、数据类型以及 LangFuse“记录而不重新计算”的边界参见[在线观测评分](./scoring-system.md#online-evaluation)。

典型 trace 层级如下：

```text
document.ask.stream
├── conversation.context.load
├── conversation.context.compact（达到阈值时）
├── conversation.query_rewrite
├── memory.short_term.retrieve
├── memory.retrieve
├── query.intent
├── retrieval.search
│   ├── retrieval.agentic / retrieval.hybrid / retrieval.graph
│   ├── retrieval.rrf_rank
│   └── retrieval.cross_encoder
├── answer.context_build
├── answer.generate_stream / answer.generate_general_stream
├── memory.short_term.extract
└── memory.short_term.persist
```

根 trace 会记录以下自动 scores：

| score                             | 含义                                         |
| --------------------------------- | -------------------------------------------- |
| `ops.latency_ms`                  | 从流执行开始到最终响应组装的耗时             |
| `ops.used_retrieval`              | 是否实际进入知识库检索                       |
| `ops.retrieval_result_count`      | 最终检索返回数                               |
| `behavior.evidence_state`         | `sufficient` 或 `insufficient`               |
| `quality.citation_presence`       | 需要引用时是否存在结构化 citations           |
| `quality.citation_index_validity` | 答案中的 `[n]` 是否都能映射到 citation index |

Direct 回答以及无引用标记的正常拒答不要求引用校验。出现没有引用标记、或引用了结构化 citations 中不存在的编号时，引用有效性评分失败。

用户点赞/点踩会通过 QA record 找到 `langfuseTraceId`，追加 `user.feedback` score；人工复核会追加 `quality.manual_review` score。人工标签的取值和作用参见[人工反馈评分](./scoring-system.md#human-feedback-scores)，完整评估闭环参见 [`langfuse-evaluation.md`](./langfuse-evaluation.md)。

## 15. 异常与中断边界

异常发生在哪个阶段，决定返回的是普通 HTTP 错误还是流内错误：

- DTO 校验、API key 校验、会话不存在：发生在流建立前，返回普通 `4xx` JSON。
- 记忆召回失败：降级为空记忆，问答继续。
- Query Intent LLM 失败：降级为进入知识库检索。
- Cross Encoder 不可用：降级为 RRF 排序。
- 回答模型不可用或失败：输出本地/抽取式 fallback，通常仍正常 `finish`。
- 检索主链、上下文构造或持久化抛出未处理异常：由 `createUIMessageStream.onError` 转为流内错误消息，不会发送正常的 `data-done`/`finish` 完成序列。
- 对话持久化失败：因为 `onFinish` 在 `data-done` 之前被 await，客户端不会误收到带成功 QA ID 的完成事件。
- 前端“停止回答”：会中止浏览器 fetch。当前业务代码没有显式把 Express 客户端断开事件传递给检索和模型生成器，因此不能假定所有服务端计算都会立即停止。

由于接口使用 GET，问题文本可能进入浏览器历史、代理访问日志和 URL 监控，并受 URL 长度限制。敏感或很长的问题后续更适合迁移为 POST 流式接口。

## 16. 调用示例

推荐先创建会话：

```bash
curl -sS -X POST 'http://localhost:3000/chat/sessions' \
  -H 'content-type: application/json' \
  -d '{"title":"考勤制度咨询","userId":"u-1001"}'
```

再发起流式问答；`-N` 用于关闭 curl 输出缓冲，`-G --data-urlencode` 用于安全编码 query 参数：

```bash
curl -N -G 'http://localhost:3000/chat/ask/sse' \
  -H 'accept: text/event-stream' \
  --data-urlencode 'query=迟到超过 30 分钟需要怎么处理？' \
  --data-urlencode 'sessionId=<上一步返回的会话 ID>' \
  --data-urlencode 'userId=u-1001' \
  --data-urlencode 'teamIds=team-a,team-b' \
  --data-urlencode 'mode=auto' \
  --data-urlencode 'topK=5' \
  --data-urlencode 'maxCitations=3'
```

启用 API key 时额外增加：

```bash
-H 'x-api-key: <API_KEY>'
```

## 17. 前端消费结果

AI SDK `useChat` 将事件还原为 message parts：

- 文本展示拼接所有 `type=text` 的 part；
- 文档知识库模式忽略 `data-citations` 和 `data-done.citations`，回答区域只渲染经过引用标记清理后的文本正文；
- 点赞/点踩读取 `data-done.observability.qaRecordId`；
- 从历史消息恢复 UI 时，前端仅恢复正文以及反馈、观测所需的 `data-done` 元数据，不重新生成用户可见的引用证据。

后端仍保留结构化 citations 供模型回答约束、质量评估和审计使用，但不会进入文档知识库问答的用户界面。

## 18. 核心实现索引

- 请求 DTO：[`search-document.dto.ts`](../src/retrieval/dto/search-document.dto.ts)、[`ask-document.dto.ts`](../src/retrieval/dto/ask-document.dto.ts)、[`chat-ask-sse.dto.ts`](../src/chat/dto/chat-ask-sse.dto.ts)
- SSE 编排：[`document-ask.service.ts`](../src/retrieval/document-ask.service.ts)
- 意图识别：[`query-intent.service.ts`](../src/retrieval/query-intent.service.ts)
- 检索路由与执行：[`retrieval-router.service.ts`](../src/retrieval/retrieval-router.service.ts)、[`retrieval.service.ts`](../src/retrieval/retrieval.service.ts)
- 上下文与回答：[`answer-context-builder.service.ts`](../src/retrieval/answer-context-builder.service.ts)、[`answer-generation.service.ts`](../src/retrieval/answer-generation.service.ts)
- 会话持久化：[`chat.service.ts`](../src/chat/chat.service.ts)
- 上下文与记忆：[智能问答中的上下文与记忆](./ask-context-memory.md#overview)
- LangFuse：[`langfuse.service.ts`](../src/observability/langfuse.service.ts)
