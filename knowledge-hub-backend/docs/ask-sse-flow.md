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

全局 `ValidationPipe` 开启了 `whitelist`、`transform` 和 `forbidNonWhitelisted`：数值参数会转换后校验，未知参数会导致 `400`，`teamIds=a,b` 会转换为 `['a', 'b']`。

如果启用 `API_KEY_AUTH_ENABLED=true`，请求还必须携带以下任一认证头：

```http
x-api-key: <API_KEY>
```

```http
Authorization: Bearer <API_KEY>
```

> 当前 `userId`、`teamIds` 和 `role` 是调用方传入的上下文。检索类型定义明确将权限过滤标为后续扩展，因此不能把这些 query 参数视为已经实现的文档访问控制。

## 3. 总体时序

```mermaid
sequenceDiagram
    autonumber
    participant UI as AI 问答页
    participant CT as ChatController
    participant CS as ChatService
    participant AS as DocumentAskService
    participant CC as ConversationContextService
    participant STM as ShortTermMemoryService
    participant Redis as Memory Redis
    participant MEM as MemoryService
    participant IR as QueryIntentService
    participant RS as RetrievalService
    participant CB as AnswerContextBuilder
    participant LLM as AnswerGenerationService
    participant DB as PostgreSQL
    participant LF as LangFuse

    UI->>CT: GET /chat/ask/sse?query=...&sessionId=...
    CT->>CS: ensureSession()
    alt 传入 sessionId
        CS->>DB: 查询未删除会话
        DB-->>CS: 会话或 NotFound
    else 未传 sessionId
        CS->>DB: 创建会话
        DB-->>CS: 新会话
    end
    CT->>AS: pipeAskUiMessageStream(dto, response, onFinish)
    AS->>LF: 建立 document.ask.stream trace
    AS-->>UI: start + data-status
    AS->>STM: 召回当前会话短时记忆
    STM->>Redis: 读取有效项并刷新滑动 TTL
    Redis-->>STM: 当前实体、约束、纠正、决定和待办
    AS->>CC: 加载快照和未压缩消息，短时记忆参与问题改写
    opt 达到硬阈值
        CC-->>AS: compression started
        AS-->>UI: data-status(context_compressing)
        CC-->>AS: compression completed / failed
        AS-->>UI: data-status(context_ready)
    end
    CC-->>AS: 滚动摘要 + 最近原文 + 独立问题
    AS->>MEM: 最多召回 5 条用户记忆
    MEM-->>AS: memoryContext（失败时为空）
    AS->>IR: 判断是否需要知识库检索

    alt 无需检索
        AS-->>UI: data-retrieval(plan=direct) + 空 citations
        AS->>LLM: generateGeneralStream(query, conversation + short-term + long-term memory)
    else 需要检索
        AS->>RS: search(rewrittenQuery 或原问题)
        RS-->>AS: 检索结果、pipeline、agent rounds
        AS-->>UI: data-retrieval
        AS->>CB: 构造受限证据上下文
        CB-->>AS: citations / insufficient
        AS-->>UI: data-citations
        AS->>LLM: generateStream(原问题, evidence + conversation + short-term + long-term memory)
    end

    loop 模型文本增量
        LLM-->>AS: delta
        AS-->>UI: text-delta
    end
    AS->>LF: 更新输出并记录自动评分
    AS->>CS: onFinish() / persistAskResult()
    CS->>DB: 事务写消息、QA 记录并更新会话
    DB-->>CS: commit + qaRecordId
    CS->>STM: 抽取并保存本轮短时记忆
    STM->>Redis: 原子 upsert/delete、顺序校验、TTL 和容量限制
    opt 达到软阈值
        CS->>CC: compactIfNeeded()
        CC-->>AS: compression started
        AS-->>UI: data-status(context_compressing)
        CC-->>AS: compression completed / failed
        AS-->>UI: data-status(context_ready)
    end
    CS-->>AS: qaRecordId
    AS-->>UI: data-done + finish
    CS-->>MEM: 异步提取长期记忆（不阻塞响应）
```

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

有 `sessionId` 时，`ConversationContextService.prepareForTurn()` 会读取最新滚动摘要和摘要覆盖点之后的原始消息，并按模型 token 预算组装上下文。达到硬阈值时先同步压缩旧消息前缀，同时保留最近若干轮原文；模型可用时，还会把“那深圳呢”一类追问改写成可独立检索的问题。

真正触发压缩时，会发送 ID 为 `context-compression` 的瞬时 `data-status`：开始时为 `stage=context_compressing`，完成或降级时为 `stage=context_ready`。前端据此在最新助手消息下显示压缩提示，结束事件到达后立即移除；这些状态不会进入会话历史。

独立问题用于意图判断、知识库检索和证据相关性过滤。回答生成、最终 `query` 和消息持久化仍使用用户原始问题。摘要只用于理解对话连续性，不能替代本轮 RAG citations。

LangFuse 对应 spans 为 `conversation.context.load`、`conversation.context.compact` 和 `conversation.query_rewrite`。详细算法、表结构和配置参见 [`conversation-context-compression.md`](./conversation-context-compression.md)。

## 7. 短时记忆与用户长期记忆

有 `sessionId` 时，服务先调用 `ShortTermMemoryService.retrieveForQuery()`：

- 数据只属于当前 session，Redis key 使用 session ID 摘要；
- 默认最多召回 8 条，并受 3000 字符预算限制；
- 最近纠正和约束具有额外排序权重；
- 结果既参与独立问题改写，也作为独立 prompt 段注入回答；
- Redis 故障时 fail-open 为空字符串，不中断问答。

LangFuse 对应 span 为 `memory.short_term.retrieve`。完整设计参见 [`short-term-memory.md`](./short-term-memory.md)。

随后服务调用长期记忆：

在意图判断之前，服务会调用 `MemoryService.retrieveForQuery()`：

- 使用 `userId + query` 检索；
- 最多取 5 条；
- 结果格式化后注入通用回答或 RAG 回答提示词；
- RAG 场景中，记忆只能帮助理解用户偏好和背景，企业知识事实仍要求以文档引用为准；
- 记忆检索失败只记录 warning 并返回空字符串，不中断问答。

LangFuse 对应 span 为 `memory.retrieve`。

## 8. 意图判断与两条回答分支

`QueryIntentService.judge()` 先用规则判断，再在需要时调用结构化 LLM Router。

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

### 8.2 Retrieval 分支：知识库问答

如果 Router 给出了 `rewrittenQuery`，它只用于检索；构造回答提示词和最终响应时会恢复用户原始问题，避免改写后的检索词替代用户真实意图。

LangFuse 对应外层 span 为 `retrieval.search`。

## 9. 检索内部流程

### 9.1 路由计划

`RetrievalRouterService` 按显式 mode 优先选择计划：

| mode      | plan         | 行为                                                                                  |
| --------- | ------------ | ------------------------------------------------------------------------------------- |
| `hybrid`  | `hybridOnly` | 向量与 BM25 召回                                                                      |
| `graph`   | `graphOnly`  | Neo4j 图谱召回                                                                        |
| `agentic` | `agentic`    | Planner 组合 semantic、keyword、graph 工具，可多轮判断证据充分性                      |
| `auto`    | 取决于配置   | `AGENTIC_RAG_DEFAULT_ENABLED=true` 时走 agentic；否则按问题中的关系信号选择旧规则计划 |

旧规则下，关系、负责人、归属、因果、上下游等信号倾向图检索：有用户上下文时使用 `hybridThenGraph`，否则使用 `graphOnly`；没有图信号时使用 `hybridOnly`。

### 9.1.1 Agentic RAG 全流程

Agentic RAG 只负责动态检索与排序候选，不直接生成最终答案。完整过程为：

```mermaid
flowchart TD
    A["Router 返回 plan=agentic"] --> B["规范化 query、topK、recallK 和用户上下文"]
    B --> C["初始化 vector、bm25、graph、observations"]
    C --> D["Planner 生成本轮 steps"]
    D --> E["校验工具、query、数量和重复步骤"]
    E --> F["并发执行 keyword、semantic、graph 工具"]
    F --> G["Tool Executor 返回 vector、bm25、graph 和 Observation"]
    G --> H["预览 RRF 候选"]
    H --> I["Judge 输出 sufficient/reason"]
    I --> J{"充分或达到最大轮数？"}
    J -- "否" --> D
    J -- "是" --> K["最终 RRF 融合、Cross Encoder 精排、topK 截取"]
    K --> L["构造 citations 并由 Answer LLM 回答"]
```

| 节点 | 输入与处理 | 输出与关键代码 |
| --- | --- | --- |
| 路由与参数规范化 | `RetrievalService.search()` 接收 query、mode、topK 和用户上下文；topK 限制在 `1..50`，`recallK=max(topK*4,20)`。 | `plan=agentic`、检索参数；`src/retrieval/retrieval.service.ts#search` |
| Agentic 循环 | 初始化三路候选、轮次和观察；每轮按 Planner → Executor → Judge 执行。 | `vector/bm25/graph/rounds`；`src/retrieval/agentic/agentic-retrieval.service.ts#retrieve` |
| Planner | 根据 query、用户上下文和上一轮观察选择工具及其 query；可用 LLM 或规则实现。 | `AgenticRound.steps`；`agentic-planner.service.ts#plan` |
| 工具执行与结果 | 工具映射为 BM25、向量和 Neo4j；同轮步骤并发，返回分来源候选和 `AgenticToolObservation`，单工具失败降级为空结果并记录错误。 | `vector/bm25/graph/observation`；`agentic-tool-executor.service.ts#execute`、`#observe` |
| Judge | 根据预览 RRF 候选和观察输出 `{sufficient, reason}`；默认优先 LLM，异常回退规则。 | 停止或继续信号；`agentic-judge.service.ts#judge`、`#ruleJudge` |
| 最终排序与回答 | 结束循环后公共链路 RRF 去重、可选 Cross Encoder 精排，再构造 citations 和回答。 | 最终 RetrievalCandidate、citations、回答；`retrieval.service.ts#search`、`answer-context-builder.service.ts#build`、`answer-generation.service.ts#generateStream` |

循环停止条件是 `sufficient=true` 或达到 `AGENTIC_RAG_MAX_ROUNDS`（默认 2）。Planner 决定“下一步查什么”，Judge 决定“还要不要查”；它们都不生成最终答案。

### 9.1.2 Agentic Planner 详细机制

进入 `plan=agentic` 后，`AgenticPlannerService` 扮演“检索任务调度器”的角色：它不直接查库，也不生成最终回答，而是根据当前 query、用户上下文和上一轮工具观察，生成下一轮的工具步骤。

```mermaid
flowchart TD
    A["query + userContext + previousObservations"] --> B["Planner.plan()"]
    B --> C{"LLM Planner 可用？"}
    C -- "是" --> D["LLM 结构化输出工具计划"]
    C -- "否/失败" --> E["规则 Planner"]
    D --> F["白名单、query、数量、重复步骤校验"]
    E --> F
    F -- "无合法步骤" --> E
    F -- "有合法步骤" --> G["Tool Executor 并发执行"]
    G --> H["返回各工具结果和 Observation"]
    H --> I["Judge 判断证据是否充分"]
    I -- "不足且未达上限" --> B
    I -- "充分或达到上限" --> J["RRF、精排和最终回答"]
```

Planner 输入类型为：

```ts
interface AgenticPlanInput {
  query: string;
  user?: RetrievalUserContext;
  previousObservations?: AgenticToolObservation[];
}
```

Planner 只能选择三种工具：

| 工具 | 实际服务 | 适用问题 |
| --- | --- | --- |
| `keyword_search` | `HybridRetrieverService.retrieveKeyword()` | 人名、编号、文件名和精确术语 |
| `semantic_search` | `HybridRetrieverService.retrieveSemantic()` | “是什么、怎么做、有什么作用”等语义问题 |
| `graph_search` | `GraphRetrieverService.retrieve()` | 关系、归属、负责人、影响、上下游和路径问题 |

输出中的每个 `step` 必须包含 `tool`、`query`、`reason`，可选包含 `subQuestion`、`expectedEvidence` 和 `dependsOn`。`query` 是当前工具真正执行的检索文本，不是最终回答文本。

LLM Planner 只有在以下配置同时满足时启用：

```env
AGENTIC_RAG_PLANNER_LLM_ENABLED=true
AGENTIC_RAG_LLM_API_KEY=...
```

默认关闭 LLM Planner，使用规则 Planner；Judge LLM 则默认开启，但必须配置 `AGENTIC_RAG_LLM_API_KEY` 才会实际调用模型。规则 Planner 通过问题特征选择工具：人名/编号/文件名优先关键词检索；“是什么、干什么、怎么做、职责”等词触发语义检索；“关系、负责、属于、影响、上下游”等词触发图谱检索。

Judge 的输入是原 query、`topK`、预览 RRF 候选和最近工具观察，输出固定结构 `{ sufficient: boolean, reason: string }`。默认最多把前 8 条候选和最近 8 条观察送入模型；每条候选正文最多 600 字符。`sufficient=true` 时结束 Agentic 循环，`false` 且未达到最大轮数时重新调用 Planner。Judge 只控制是否继续检索，不生成答案、不删除候选、不参与最终分数。

规则 Judge 的判断顺序为：没有非空候选则继续；候选标题、标题路径、实体名和正文均未覆盖问题核心词则继续；非空候选数达到 `min(topK, 3)` 则停止；其他情况继续。LLM Judge 默认超时 8000ms，连续失败默认 3 次后熔断 30 秒，并回退规则 Judge；显式设置 `AGENTIC_RAG_JUDGE_LLM_ENABLED=false` 可关闭模型方式，设置 `AGENTIC_RAG_LLM_FALLBACK_ENABLED=false` 则关闭失败降级。

Planner 对 LLM 输出进行二次校验：过滤未知工具、空 query 和非法步骤，限制每轮最多 `AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND` 个工具（代码上限 5），删除重复的 `tool + query`；如果没有合法步骤，则回退规则 Planner。

LLM Planner 调用默认超时 8000ms。失败、超时或结构化输出无效时回退规则 Planner；连续失败达到默认 3 次后熔断 30 秒，熔断期间不再调用 LLM。只有 Agentic Judge 判断 `sufficient=false` 且未达到默认最大轮数 2 时，才会再次调用 Planner。规则 Planner 第二轮会扩展 query，例如：

```ts
if (/干什么|做什么|职业|岗位|职位/u.test(query)) {
  return `${query} 工作 职业 岗位 职责 经历`;
}
```

Planner 关键实现：

- `src/retrieval/agentic/agentic-planner.service.ts`：LLM/规则规划、校验、query 扩展、去重、熔断。
- `src/prompts/agentic.prompt.ts`：Planner 提示词和结构化 Schema。
- `src/retrieval/agentic/agentic-retrieval.service.ts`：调用 Planner、并发执行工具、调用 Judge 和控制最多轮数。
- `src/retrieval/agentic/agentic-tool-executor.service.ts`：将 `keyword_search`、`semantic_search`、`graph_search` 映射到真实检索服务。

### 9.1.3 Planner 计划校验详细说明

Planner 的校验分为三层：

1. **Schema 层**：`AGENTIC_PLANNER_SCHEMA` 要求顶层为 `steps` 数组，每个步骤必须有 `tool`、`query`、`reason`；`tool` 只能是 `keyword_search`、`semantic_search`、`graph_search`，并禁止额外字段。
2. **业务解析层**：`parsePlannerPayload()` 再检查步骤类型、工具白名单和非空 query，并清洗可选字段。
3. **执行保护层**：限制每轮工具数、删除重复步骤；如果没有合法步骤、模型调用失败或熔断，则回退规则 Planner。

Schema 绑定通过 `invokeStructuredPrompt()` 调用 `ChatOpenAI.withStructuredOutput()` 完成，但 Schema 不负责判断 `steps` 是否至少有一项，也不判断 query 是否只有空格，因此必须继续执行业务解析：

```ts
if (!Array.isArray(parsed.steps)) return null;

const steps = parsed.steps
  .slice(0, this.maxToolsPerRound())
  .map((step) => {
    if (!step || typeof step !== 'object') return null;

    const tool = 'tool' in step ? step.tool : null;
    const query = 'query' in step ? step.query : null;
    if (typeof tool !== 'string' || !this.isAllowedTool(tool)) return null;
    if (typeof query !== 'string' || !query.trim()) return null;

    return { ...step, tool, query: query.trim() };
  })
  .filter(Boolean);

if (!steps.length) return null;
return { round, steps: this.dedupeSteps(steps) };
```

每轮工具数量由 `AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND` 控制，默认 3，代码强制限制在 1 到 5；超出的步骤被截断。重复键为 `${tool}:${query}`，所以同一工具和同一 query 只会执行一次，不同工具使用相同 query 仍可并行执行。

```ts
private dedupeSteps(steps: AgenticToolStep[]) {
  const seen = new Set<string>();
  return steps.filter((step) => {
    const key = `${step.tool}:${step.query}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
```

LLM Planner 默认超时 8000ms。连续失败达到默认 3 次后熔断 30 秒；熔断期间 `canUseLlm()` 返回 `false`，直接执行规则 Planner。`AGENTIC_RAG_LLM_FALLBACK_ENABLED=false` 时，LLM 错误不再静默降级。上述校验和降级确保模型只能“建议检索步骤”，不能越权调用未实现工具、注入空查询或无限放大单轮成本。

### 9.1.4 Tool Executor 执行结果详细说明

Tool Executor 完成一个 `step` 后，返回的不是混合候选列表，而是按检索来源分槽并附带过程观察的对象：

```ts
{
  vector: RetrievalCandidate[];
  bm25: RetrievalCandidate[];
  graph: RetrievalCandidate[];
  observation: AgenticToolObservation;
}
```

三种工具与结果字段的对应关系如下：

| 工具 | 写入字段 | 说明 |
| --- | --- | --- |
| `keyword_search` | `bm25` | 保存 BM25 候选，`vector` 和 `graph` 为空数组 |
| `semantic_search` | `vector` | 保存向量候选，`bm25` 和 `graph` 为空数组 |
| `graph_search` | `graph` | 保存图谱候选，`vector` 和 `bm25` 为空数组 |

分槽可以保留候选的检索来源，便于统计三路命中数，让预览 RRF 和最终 RRF 分别接收独立的已排序列表，也便于在 LangFuse 和前端解释“该片段通过哪条路径命中”。

`AgenticRetrievalService.retrieve()` 收到每个并发步骤的结果后，会追加到跨轮次累计池，不会覆盖前一轮结果：

```ts
vector.push(...result.vector);
bm25.push(...result.bm25);
graph.push(...result.graph);
observations.push(result.observation);
roundObservations.push(result.observation);
```

其中三类候选保留完整的文档标题、分块内容、来源和 rank，先由预览 RRF 生成 Judge 的判断输入，循环结束后再进入公共 RRF、去重和可选 Cross Encoder 精排。`observation` 是给 Planner、Judge 和观测系统使用的轻量摘要，通常包含 `round`、`tool`、实际 `query`、`reason`、`hitCount`、前 5 个文档标题、最多 200 字符的 `topSnippet` 以及 `error`。

工具失败时不会让整轮失败，而是返回三个空数组，并在 `observation.error` 中记录错误；这样 Judge 可以识别本轮没有有效证据，Planner 也能在下一轮避开失败工具：

```ts
{
  vector: [], bm25: [], graph: [],
  observation: { tool: 'graph_search', hitCount: 0, error: 'Neo4j connection timeout' }
}
```

结果随后沿三条路径流转：完整候选进入预览 RRF 供 Judge 判断、循环结束后进入最终 RRF 和精排，Observation 摘要则传给下一轮 Planner/Judge 并写入 LangFuse 轨迹。关键实现位于 `src/retrieval/agentic/agentic-tool-executor.service.ts#execute`、`#runTool`、`#observe` 以及 `src/retrieval/agentic/agentic-retrieval.service.ts#retrieve`。

### 9.2 召回、融合与精排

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

## 11. 流式回答与降级策略

检索分支调用 `generateStream()`，Direct 分支调用 `generateGeneralStream()`。两者都把模型 delta 转成 `text-delta`。

RAG 回答的处理优先级：

1. 证据不足：不调用模型，直接输出“当前知识库证据不足”，`fallbackReason=insufficient_evidence`。
2. 回答模型未启用或缺少 API key：输出基于证据的抽取式摘要，`fallbackReason=llm_disabled`。
3. 模型正常：通过 OpenAI 兼容接口流式生成，并要求回答使用 `[n]` 引用。
4. 模型输出缺少引用时，服务会在流末尾追加引用补丁。
5. 模型调用失败：输出抽取式摘要，`fallbackReason=provider_error`，接口尽量继续成功结束。

通用回答不要求文档引用；模型不可用或失败时使用记忆/本地回复。生成观测记录模型、prompt 名称与版本、首 token 时间、usage、finish reason、fallback 和错误信息。当前 prompt 版本为 `general-answer@1` 或 `rag-answer@1`。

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

`confidence` 的计算规则为：证据不足或没有引用是 `low`；至少 2 条引用是 `high`；只有 1 条引用是 `medium`。Direct 分支固定为 `medium`。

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

持久化之后会先抽取短时记忆并原子写入 Redis，使下一轮立即可见；长期记忆仍异步提取，不阻塞 SSE 完成。若会话达到软阈值，则在答案文本已经展示后执行下一版摘要压缩，并通过瞬时 `data-status` 展示进度；压缩完成或降级后再发送 `data-done` 和 `finish`。

## 14. LangFuse 观测与自动评分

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

用户点赞/点踩会通过 QA record 找到 `langfuseTraceId`，追加 `user.feedback` score；人工复核会追加 `quality.manual_review` score。完整评估闭环参见 [`langfuse-evaluation.md`](./langfuse-evaluation.md)。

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
- 引用卡片优先读取最后一个 `data-done` 或 `data-citations`；
- 点赞/点踩读取 `data-done.observability.qaRecordId`；
- 从历史消息恢复 UI 时，前端会根据数据库中的 assistant message 重新合成 `data-citations` 和 `data-done` parts。

这使实时回答和刷新后的历史回答共用同一套渲染与反馈逻辑。

## 18. 核心实现索引

- 请求 DTO：[`search-document.dto.ts`](../src/retrieval/dto/search-document.dto.ts)、[`ask-document.dto.ts`](../src/retrieval/dto/ask-document.dto.ts)、[`chat-ask-sse.dto.ts`](../src/chat/dto/chat-ask-sse.dto.ts)
- SSE 编排：[`document-ask.service.ts`](../src/retrieval/document-ask.service.ts)
- 意图识别：[`query-intent.service.ts`](../src/retrieval/query-intent.service.ts)
- 检索路由与执行：[`retrieval-router.service.ts`](../src/retrieval/retrieval-router.service.ts)、[`retrieval.service.ts`](../src/retrieval/retrieval.service.ts)
- 上下文与回答：[`answer-context-builder.service.ts`](../src/retrieval/answer-context-builder.service.ts)、[`answer-generation.service.ts`](../src/retrieval/answer-generation.service.ts)
- 会话持久化：[`chat.service.ts`](../src/chat/chat.service.ts)
- 会话上下文压缩：[`conversation-context.service.ts`](../src/conversation-context/conversation-context.service.ts)
- LangFuse：[`langfuse.service.ts`](../src/observability/langfuse.service.ts)
