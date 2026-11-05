# 智能问答流程节点详解

本文按业务执行顺序拆解 `GET /chat/ask/sse`。除了节点边界，还会对模型驱动的步骤说明当前项目中的调用类、系统提示词、输入变量、结构化返回字段、消费位置和失败降级。文中的提示词来自当前源码，不是抽象示例。

## 节点输入输出总览

| 节点 | 核心输入 | 核心输出 |
| --- | --- | --- |
| 接收问题并校验会话 | query、sessionId、用户上下文 | 可用 session、经过校验的请求参数 |
| 加载上下文与记忆 | sessionId、userId、原始问题 | 滚动摘要、最近消息、短时记忆、长期记忆、独立问题 |
| 判断是否检索知识库 | 原始问题或独立问题 | needsRetrieval、intent、reason、rewrittenQuery |
| 生成通用回答 | 问题、会话上下文和记忆 | 不带知识库引用的回答流 |
| 选择检索计划 | mode、问题特征、用户上下文 | plan |
| 多路召回、融合与精排 | 检索问题、plan、topK | 排序后的候选分块与 pipeline 统计 |
| 构造证据与引用 | 原始问题、候选分块 | 受限证据上下文、citations、insufficient |
| 生成 RAG 回答 | 原始问题、证据、上下文和记忆 | 基于证据的回答流和生成观测 |
| SSE 流式输出 | 状态、检索结果和模型增量 | data-status、data-retrieval、text-delta、data-done |
| 保存消息并更新记忆 | 最终回答、会话和检索结果 | 消息、QA 记录、短时记忆和长期记忆任务 |

模型驱动组件不是同一个“大模型步骤”。它们分别承担路由、压缩、改写、规划、判断、生成和抽取职责：

| 组件 | 所在节点 | 是否直接回答用户 | 返回形式 |
| --- | --- | --- | --- |
| LLM Router | 判断是否检索知识库 | 否 | 固定 JSON Schema |
| Agentic Planner | 选择检索计划 | 否 | 固定 JSON Schema |
| Agentic Judge | Agentic 循环中的证据充分性判断 | 否；默认优先 LLM，异常时规则降级 | `sufficient`、`reason` |
| 通用回答模型 | 生成通用回答 | 是 | 文本流 |
| RAG 回答模型 | 生成 RAG 回答 | 是 | 文本流 |

上下文压缩、问题改写、短时记忆和长期记忆属于“上下文与记忆”模块，统一参见[智能问答中的上下文与记忆](./ask-context-memory.md#overview)。

## 接收问题并校验会话 {#request-session}

**节点职责：** 接收前端请求、校验 DTO 和 API Key，并确保本轮问答拥有一个可写入的会话。

**输入：** `query`、可选 `sessionId`、`mode`、`topK`、`maxCitations`、`userId`、`teamIds` 和 `role`。

**处理过程：**

1. 全局 ValidationPipe 转换和校验 query 参数。
2. 传入 sessionId 时查询未删除会话，并校验会话归属。
3. 未传 sessionId 时以当前问题作为标题创建新会话。
4. 调用 `DocumentAskService.pipeAskUiMessageStream()` 建立问答生命周期。

**输出：** 可用的 session ID，以及传递给问答服务的 `ChatAskSseDto`。

**异常边界：** 参数无效返回 `400`；会话不存在返回 `404`；用户与会话所有者不一致返回 `403`。这些错误发生在 SSE 响应建立之前。

**代码位置：** `src/chat/chat.controller.ts`、`src/chat/chat.service.ts`、`src/chat/dto/chat-ask-sse.dto.ts`。

## 加载上下文与记忆 {#context-memory}

**节点职责：** 为当前问题恢复多轮对话信息，但不把历史摘要当作本轮知识库证据。

**输入：** session ID、user ID、用户原始问题和模型 Token 预算。

**处理过程：** 依次完成短时记忆召回、摘要和最近消息加载、独立问题改写以及用户长期记忆召回。

**输出：** 会话摘要、最近消息、短时记忆文本、长期记忆文本、[独立问题与独立检索问题](./ask-context-memory.md#query-forms)，以及[非敏感上下文统计](./ask-context-memory.md#context-stats)。

**异常边界：** Redis、记忆检索、压缩或问题改写失败时均采用 fail-open 策略，保留预算内最近消息继续回答。

**查看完整实现：** [智能问答中的上下文与记忆](./ask-context-memory.md#overview)。其中可以继续点击流程节点查看回答前加载、上下文压缩、问题改写、短时记忆、长期记忆和提示词注入。

## 判断是否检索知识库 {#query-intent}

**节点职责：** 判断问题能否直接回答，还是必须查询企业知识库。

**输入：** 优先使用[独立问题](./ask-context-memory.md#query-forms)；没有改写结果时使用用户原始问题。

一句话概括：LLM Router 是第一级查询路由，负责决定“直接回答还是检索知识库”；进入检索后，第二级 `RetrievalRouterService` 才负责选择 Hybrid、Graph 或 Agentic RAG。LLM Router 不回答问题，也不直接选择检索工具。

```mermaid
flowchart TD
    A["用户原始问题（originalQuery）"] --> B["加载会话上下文与短时记忆"]
    B --> C["生成独立问题（standaloneQuery）"]
    C --> D["确定路由问题（standaloneQuery 或 originalQuery）"]
    D --> E["召回用户长期记忆"]
    E --> F["调用问题意图判断服务（QueryIntentService）"]

    F --> G{"本地规则能否判断？"}
    G -- "问候、用户记忆、已有文本处理" --> H["判定为无需检索（needsRetrieval=false）"]
    G -- "明确知识库、文档、制度请求" --> I["判定为需要检索（needsRetrieval=true）"]
    G -- "无法判断" --> J{"路由模型是否可用且输出有效？"}

    J -- "否" --> K["保守降级为检索"]
    J -- "是" --> L{"模型返回结果是否需要检索？"}
    L -- "false" --> H
    L -- "true" --> I
    K --> I

    H --> M["直接回答：原始问题加三类上下文"]
    M --> N["不查询知识库，也不生成引用"]

    I --> O["确定检索问题（改写问题或路由问题）"]
    O --> P["检索路由器选择混合、图谱或智能代理计划"]
    P --> Q["召回候选、融合排序、精排并构造证据"]
    Q --> R["使用原始问题生成检索增强回答和引用"]

    %% @link A #/docs/ask-context-memory?section=query-forms "查看原始问题的定义"
    %% @link B #/docs/ask-sse-nodes?section=context-memory "查看上下文和短时记忆加载"
    %% @link C #/docs/ask-context-memory?section=query-rewrite "查看多轮问题改写"
    %% @link D #/docs/ask-context-memory?section=query-forms "查看 routingQuery 的来源"
    %% @link E #/docs/ask-context-memory?section=long-term-memory "查看用户长期记忆召回"
    %% @link F #/docs/ask-sse-nodes?section=query-intent "查看 QueryIntentService 判断过程"
    %% @link G #/docs/ask-sse-nodes?section=query-intent "查看本地规则优先判断"
    %% @link H #/docs/ask-sse-nodes?section=general-answer "查看无需检索分支"
    %% @link I #/docs/ask-sse-nodes?section=retrieval-plan "查看需要检索分支"
    %% @link J #/docs/ask-sse-nodes?section=query-intent "查看 Router LLM 结构化判断"
    %% @link K #/docs/ask-sse-nodes?section=query-intent "查看保守检索降级"
    %% @link L #/docs/ask-sse-nodes?section=query-intent "查看 needsRetrieval 字段"
    %% @link M #/docs/ask-sse-nodes?section=general-answer "查看 Direct 回答输入"
    %% @link N #/docs/ask-sse-nodes?section=general-answer "查看 Direct 分支引用边界"
    %% @link O #/docs/ask-context-memory?section=query-forms "查看最终检索 query 的选择"
    %% @link P #/docs/ask-sse-nodes?section=retrieval-plan "查看检索计划选择"
    %% @link Q #/docs/ask-sse-nodes?section=retrieval-recall "查看多路召回"
    %% @link R #/docs/ask-sse-nodes?section=rag-answer "查看 RAG 回答与引用生成"
```

**处理过程：**

1. 规则直接识别问候、致谢、文本改写、翻译、总结和用户记忆问题。
2. 明确提到知识库、上传文档、引用来源、制度或业务流程时进入检索。
3. 规则无法确定时调用结构化 LLM Router。
4. 使用 JSON Schema 校验 Router 的返回类型和枚举值。
5. 根据 `needsRetrieval` 进入 Direct 或 Retrieval 分支；`rewrittenQuery` 只参与检索。

**LLM Router 具体是什么。** 当前实现是 `QueryIntentService.judge()`。它不是一个独立网络服务，也不负责回答用户问题，而是复用 `ANSWER_LLM_*` 配置创建 `ChatOpenAI` 客户端，固定使用 `temperature=0`，通过 `withStructuredOutput()` 强制返回约定对象。

规则优先于模型，可以避免问候和明确知识库请求额外产生一次模型调用：

| 命中场景 | 返回结果 |
| --- | --- |
| 空问题、问候、致谢、自我介绍 | `needsRetrieval=false`、`intent=greeting` |
| “你还记得我……”等用户记忆召回 | `needsRetrieval=false`、`intent=general_qa` |
| 用户已经提供文本的润色、翻译、总结 | `needsRetrieval=false`，intent 为 `writing`、`translation` 或 `summarization` |
| 明确提到知识库、上传文档、证据来源或企业制度 | `needsRetrieval=true`、`intent=document_lookup` |
| 规则无法确定 | 调用 LLM Router |

当前系统提示词：

```text
你是企业知识库问答系统的查询路由器。
你的任务不是回答用户问题，而是判断是否需要查询企业知识库或调用检索工具。

判断原则：
1. 问候、闲聊、通用知识、写作、翻译、润色、总结用户已提供的文本，不需要检索。
2. 询问企业内部人物、项目、制度、流程、产品、文档内容、知识库事实，必须检索。
3. 问题包含具体人名、项目名、公司内部名词但不确定时，倾向于检索。
4. 用户要求根据文档、知识库、上传文件、引用来源时，必须检索。
5. 不要回答用户问题，只输出结构化路由判断。
```

用户提示词只有当前路由问题：

```text
{query}
```

**Router 返回字段详解：**

| 字段 | 类型与约束 | 具体含义 | 下游如何使用 |
| --- | --- | --- | --- |
| `needsRetrieval` | boolean，必填 | 是否必须查询企业知识库或调用检索工具 | false 进入通用回答；true 才执行检索路由、召回和证据构造 |
| `intent` | 固定枚举，必填 | 对当前用户任务的分类，不是回答内容 | 用于校验路由输出和观测；当前不直接决定具体检索工具 |
| `reason` | string，必填 | 一句路由理由，只解释为什么检索或不检索 | 写入检索 Agent 观察和 LangFuse，Direct 分支也用它说明未检索原因 |
| `rewrittenQuery` | string，可选 | 更适合关键词、向量或图谱检索的查询文本 | 仅在 `needsRetrieval=true` 且非空时保留；替换检索 query，不替换用户原问题和最终回答问题 |

`intent` 的全部取值：

| 值 | 中文含义 | 通常是否检索 |
| --- | --- | --- |
| `greeting` | 问候、致谢、自我介绍等会话行为 | 否 |
| `general_qa` | 不依赖企业内部资料的通用问答或用户记忆召回 | 否 |
| `writing` | 对用户已提供文本进行润色、改写、扩写或缩写 | 否 |
| `translation` | 翻译用户已经提供的文本 | 否 |
| `summarization` | 总结、摘要或提炼用户已经提供的文本 | 否 |
| `knowledge_lookup` | 查询事实知识；是否检索由 `needsRetrieval` 最终决定 | 通常是 |
| `document_lookup` | 明确查询知识库、文件、制度、项目或引用来源 | 是 |
| `ambiguous` | 无法可靠分类，或模型不可用、输出无效 | 保守地检索 |

一次结构化结果示例：

```json
{
  "needsRetrieval": true,
  "intent": "knowledge_lookup",
  "reason": "问题包含可能属于企业内部资料的具体人物信息，需要检索确认",
  "rewrittenQuery": "李先生的职位、工作职责和所属部门"
}
```

返回后还会执行二次规范化：`needsRetrieval` 必须是布尔值，`intent` 必须位于白名单；空 reason 会根据分支补成默认原因；不检索时即使模型返回了 `rewrittenQuery` 也会被丢弃。

**输出：** 是否检索、意图类型、判断原因和可选的检索改写问题。

**异常边界：** Router 不可用时返回 `reason=router_llm_unavailable`；结构无效时返回 `router_output_invalid`；调用异常时返回 `router_call_failed`。三种情况都会设置 `needsRetrieval=true`、`intent=ambiguous`，并把原问题作为 `rewrittenQuery`，避免漏掉企业知识问题。

**两级路由边界：** Query Intent Router 只决定是否需要知识库，并可生成检索改写问题；它返回的 `intent` 当前主要用于校验和观测，不直接选择检索计划。只有 `needsRetrieval=true` 后，`RetrievalRouterService` 或 Agentic Planner 才根据请求 mode、配置和问题特征选择 semantic、keyword、graph 等具体工具。

### LLM Router、Retrieval Router 与 Agentic RAG 的关系 {#router-agentic-boundary}

三者不是同一个组件，也不是同一层路由。可以按“先决定要不要查，再决定怎么查，最后执行和复查”的顺序理解：

| 组件 | 所在阶段与回答的问题 | 是否一定调用 LLM | 主要输出 | 不负责什么 |
| --- | --- | --- | --- | --- |
| LLM Router（`QueryIntentService`） | 检索前：**是否需要查企业知识库？** | 否；规则无法判断时才调用结构化 LLM，复用 `ANSWER_LLM_*`，`temperature=0` | `needsRetrieval`、`intent`、`reason`、`rewrittenQuery` | 不执行检索、不选择 semantic/keyword/graph 工具、不生成最终回答 |
| Retrieval Router（`RetrievalRouterService`） | 已确认需要检索后：**采用 Hybrid、Graph 还是 Agentic 计划？** | 否；当前是本地规则 Router | `hybridOnly`、`graphOnly`、`hybridThenGraph` 或 `agentic` plan | 不判断是否需要知识库，也不自己生成证据 |
| Agentic RAG | `plan=agentic` 后：**本轮调用哪些工具，证据够不够，是否再查一轮？** | 否；Planner/Judge 均可退回规则。仅在各自开关与 `AGENTIC_RAG_LLM_API_KEY` 配齐时调用 LLM | 工具 steps、候选证据、每轮观察、`sufficient` | 不推翻 LLM Router 的“是否检索”判断，也不直接生成最终答案 |

实际链路为：`originalQuery` → LLM Router → `needsRetrieval=false` 时 Direct 回答；否则 → Retrieval Router → 非 Agentic 时直接执行 Hybrid/Graph，或 `plan=agentic` 时进入 Agentic Planner → 工具执行器 → Agentic Judge 的最多多轮检索循环 → RRF、精排和最终 RAG 回答。

因此，两者都可能有 LLM 调用，但**LLM Router 是前置的“是否检索”意图判断，Agentic RAG 是后置的“如何检索、是否继续检索”执行策略**。此外，`rewrittenQuery` 只影响后续检索 query；最终回答和消息持久化仍使用 `originalQuery`。

### Retrieval Router 为什么不直接并入 Agentic RAG {#retrieval-router-agentic-split}

技术上可以合并，并不存在“不能合并”的限制；当前拆分是为了让“选哪条检索路线”和“进入 Agentic 后怎样检索”保持两个清晰层次。

| 拆分收益 | 当前项目中的具体体现 |
| --- | --- |
| 避免所有请求都付出 Agentic 成本 | `mode=hybrid` 与 `mode=graph` 可直接执行固定检索，不必运行 Planner、工具循环或 Judge |
| 保留确定性与降级能力 | `RetrievalRouterService` 是本地规则，不依赖 LLM；Agentic Planner/Judge 不可用时也可退回规则 Planner |
| 便于解释、测试和观测 | 可以分别排查“为什么选 Agentic 计划”和“Agentic 为什么选择 keyword/semantic/graph、为何追加一轮” |
| 支持多策略演进 | 后续可新增 SQL、Web、工作流等检索 plan，不必把计划选择与 Agentic 工具编排耦合在一起 |

可以把它理解为：**Retrieval Router 负责“选哪条路”，Agentic RAG 负责“进入智能体路线后，具体怎么走、走几步”**。

若产品未来只保留 Agentic RAG，不再支持 Hybrid、Graph 或其他固定检索计划，则可以合并为一个组件；但当前多策略并存时，拆分可以避免不必要的 LLM 调用，并使正常路径和故障降级更简单可靠。

**问题文本边界：** `routingQuery` 用于 Router；`intent.rewrittenQuery || routingQuery` 用于查找候选证据；检索后会恢复 `routingQuery` 进行证据相关性判断；最终回答和消息持久化仍使用 `originalQuery`。因此 Router 的关键词化改写不会覆盖用户真实表达。

**当前规则边界：** `isProvidedTextTask()` 的判断早于 `requiresKnowledgeBase()`。例如“请总结知识库中的员工手册”可能先命中“请总结”而进入 Direct 分支，即使用户实际要求读取知识库。后续优化可以把明确知识库、上传文档和引用来源的规则提前，或要求文本处理规则确认请求中确实包含待处理正文。

**设计总结：** 当前方案可以概括为“规则优先、LLM 补充、检索兜底”。明确场景用规则减少延迟和模型调用；模糊场景用结构化 LLM 提高语义判断能力；模型不可用或结果异常时默认进入检索，降低企业知识漏检风险。

**代码位置：** `src/retrieval/query-intent.service.ts`、`src/prompts/query-intent.prompt.ts`、`src/prompts/structured-output.ts`。

## 生成通用回答 {#general-answer}

**节点职责：** 在无需知识库检索时生成自然语言回答。

**输入：** 原始问题、会话上下文、短时记忆和用户长期记忆。

**处理过程：** 先发送 `plan=direct` 和空 citations，再调用 `AnswerGenerationService.generateGeneralStream()`。该方法使用 AI SDK `streamText()` 逐段返回文本，不要求结构化 JSON，也不会把用户记忆包装成企业知识证据。

当前系统提示词模板：

```text
你是企业智能知识库系统里的 AI 助手。当前问题不需要调用知识库检索工具，请直接、自然、简洁地回答用户；不要编造知识库内部资料，也不要添加引用编号。
{conversationInstruction}
{shortTermMemoryInstruction}
{memoryInstruction}
```

当前用户提示词模板：

```text
{conversationSection}{shortTermMemorySection}{memorySection}用户问题：{query}
```

会话摘要、短时记忆和长期记忆只有在存在时才注入。各变量的来源、优先级和企业事实边界参见[回答提示词中的注入方式](./ask-context-memory.md#prompt-injection)。

模型默认使用 `ANSWER_LLM_MODEL=qwen-plus` 和 `max(ANSWER_LLM_TEMPERATURE, 0.4)`；将通用回答温度下限设为 `0.4`，是为了让闲聊和写作类回答不过于机械。

**输出：** 每个模型增量变成一个 `text-delta`，完成后记录 `model`、`usageDetails`、`finishReason`、首 Token 时间和是否降级；最终 `confidence=medium`、`insufficientEvidence=false`。

**异常边界：** 模型关闭时优先使用可用记忆形成本地回复，否则按问候、能力询问等规则生成通用回复；调用异常时使用本地通用回复；模型返回空文本时设置 `fallbackReason=empty_response`。所有情况仍会正常结束 SSE 流。

**代码位置：** `src/retrieval/answer-generation.service.ts`、`src/prompts/answer.prompt.ts`、`src/retrieval/document-ask.service.ts`。

## 选择检索计划 {#retrieval-plan}

**节点职责：** 把调用方给出的 mode 和问题特征转换成系统实际执行的 plan。

**与 LLM Router 的边界：** 到达本节点已经意味着 `QueryIntentService` 判定 `needsRetrieval=true`。这里不再判断“要不要检索”，而是决定“用哪种检索策略”；其中 Agentic RAG 只是可选 plan 之一，完整分层关系见[LLM Router、Retrieval Router 与 Agentic RAG 的关系](#router-agentic-boundary)。为何当前不将 Retrieval Router 直接并入 Agentic RAG，见[Retrieval Router 为什么不直接并入 Agentic RAG](#retrieval-router-agentic-split)。

**输入：** `mode`、检索问题、是否存在用户上下文和 Agentic RAG 默认配置。

### RetrievalRouter 的实际决策流程 {#retrieval-router-flow}

```mermaid
flowchart TD
    A["接收检索请求"] --> B["规范化检索问题、数量和用户上下文"]
    B --> C["调用检索路由器进行决策"]
    C --> D{"请求模式是否明确指定？"}
    D -- "混合检索（hybrid）" --> E["确定为：仅混合检索"]
    D -- "图谱检索（graph）" --> F["确定为：仅图谱检索"]
    D -- "智能检索（agentic）" --> G["确定为：Agentic 智能检索"]
    D -- "自动选择（auto）" --> H{"是否开启 Agentic 默认开关？"}
    H -- "是（默认）" --> G
    H -- "否" --> I["清理问题文本并检查图谱关键词"]
    I --> J{"问题是否命中图谱关键词？"}
    J -- "否" --> E
    J -- "是，且有用户或团队上下文" --> K["确定为：先混合检索，再图谱检索"]
    J -- "是，但没有用户上下文" --> F
    E --> L["执行混合检索：向量检索 + 关键词检索"]
    F --> M["执行图谱检索：Neo4j 关系召回"]
    K --> N["按顺序执行：先混合检索，再图谱检索"]
    G --> O["执行 Agentic：规划工具、调用工具并判断是否继续"]
    L --> P["融合结果、精排并截取前 topK"]
    M --> P
    N --> P
    O --> P

    %% @link A #/docs/ask-sse-nodes?section=retrieval-service-entry "查看检索总入口和参数规范化"
    %% @link B #/docs/ask-sse-nodes?section=retrieval-service-entry "查看 Router 的实际输入"
    %% @link C #/docs/ask-sse-nodes?section=retrieval-router-source "查看 route() 关键代码"
    %% @link D #/docs/ask-sse-nodes?section=mode-precedence "查看显式 mode 的最高优先级"
    %% @link E #/docs/ask-sse-nodes?section=plan-execution "查看 hybridOnly 的执行方式"
    %% @link F #/docs/ask-sse-nodes?section=plan-execution "查看 graphOnly 的执行方式"
    %% @link G #/docs/ask-sse-nodes?section=plan-execution "查看 agentic 的执行方式"
    %% @link H #/docs/ask-sse-nodes?section=auto-routing "查看 auto 与默认 Agentic 开关"
    %% @link I #/docs/ask-sse-nodes?section=auto-routing "查看图谱信号判断"
    %% @link J #/docs/ask-sse-nodes?section=auto-routing "查看用户上下文对 plan 的影响"
    %% @link K #/docs/ask-sse-nodes?section=plan-execution "查看 hybridThenGraph 的执行顺序"
    %% @link L #/docs/semantic-vector-retrieval?section=tool-routing "查看 Hybrid 的向量与 BM25 召回"
    %% @link M #/docs/neo4j-kg-integration?section=graph-retrieval "查看 Neo4j 图谱召回"
    %% @link N #/docs/ask-sse-nodes?section=plan-execution "查看 Hybrid 与 Graph 的组合执行"
    %% @link O #/docs/ask-sse-nodes?section=agentic-execution "查看 Agentic RAG 的工具循环"
    %% @link P #/docs/ask-sse-nodes?section=retrieval-fusion "查看候选融合"
```

### 检索总入口与 Router 输入 {#retrieval-service-entry}

`RetrievalService.search(dto)` 是文档检索总入口。它先将 `dto.query` 转为字符串并 `trim()`；空字符串会直接报“检索 query 不能为空”。随后将 `topK` 规范到 `1..50`（默认 `10`），并把 `userId`、`teamIds`、`role` 收口为 `RetrievalUserContext`，最后调用：

```ts
const plan = this.router.route(query, mode, user);
```

因此 Router 实际只接收三个输入：检索问题 `query`、请求 `mode` 与可选用户上下文 `user`；它不读取候选内容、不访问 Elasticsearch/Neo4j，也不负责 RRF、精排或最终回答。

### 显式 mode 的最高优先级 {#mode-precedence}

`mode` 是调用方对检索策略的强制指定，优先级高于全部配置和问题规则：

| 请求 `mode` | Router 立即返回的 `plan` | 后续不会再判断 |
| --- | --- | --- |
| `hybrid` | `hybridOnly` | Agentic 默认开关、图谱信号、用户上下文 |
| `graph` | `graphOnly` | Agentic 默认开关、图谱信号、用户上下文 |
| `agentic` | `agentic` | Agentic 默认开关、图谱信号、用户上下文 |

这使调试、压测或希望固定某条检索路径的调用方可以得到确定行为。只有 `mode=auto` 才会进入 Router 的自动判断。

### auto 模式：默认 Agentic 与旧规则回退 {#auto-routing}

当 `mode=auto` 时，Router 首先读取 `retrieval.agentic.defaultEnabled`，对应环境变量 `AGENTIC_RAG_DEFAULT_ENABLED`，默认值为 `true`：

- 为 `true`：不分析问题内容，直接返回 `agentic`，由 Agentic Planner 决定本轮工具组合。
- 为 `false`：启用旧规则路由。Router 对 query 做 `trim().toLowerCase()`，检查是否包含图谱信号；命中后再检查是否有用户上下文。

当前图谱信号包括：`关系`、`关联`、`谁`、`干什么`、`做什么`、`职业`、`岗位`、`职位`、`身份`、`哪些人`、`哪个部门`、`负责`、`属于`、`影响`、`上下游`、`路径`、`原因`、`导致`、`联系`，以及 `relation`、`related`、`owner`、`depend`。用户上下文的判断是 `userId` 非空 **或** `teamIds` 非空。

| 旧规则条件（仅 `mode=auto` 且默认 Agentic 已关闭） | 返回 plan | 含义 |
| --- | --- | --- |
| 未命中图谱信号 | `hybridOnly` | 用向量与 BM25 覆盖普通文本知识问题 |
| 命中图谱信号，无用户上下文 | `graphOnly` | 聚焦实体、关系和路径证据 |
| 命中图谱信号，存在用户上下文 | `hybridThenGraph` | 先补文本证据，再补图谱关系证据 |

### 四种 plan 如何被执行 {#plan-execution}

Router 只返回 plan；真正执行发生在 `RetrievalService.search()`，并且所有 plan 最终都会进入同一套 RRF、Cross Encoder 和 `topK` 截断流程：

| plan | 调用的检索器 | 执行顺序 | 典型返回来源 |
| --- | --- | --- | --- |
| `hybridOnly` | `HybridRetrieverService.retrieve()` | 单次 Hybrid；其内部并行跑向量与 BM25 | `vector`、`bm25` |
| `graphOnly` | `GraphRetrieverService.retrieve()` | 单次图谱召回 | `graph` |
| `hybridThenGraph` | Hybrid + Graph | 代码先完成 Hybrid，再调用 Graph；不是并行 | `vector`、`bm25`、`graph` |
| `agentic` | `AgenticRetrievalService.retrieve()` | Planner 规划 → 工具执行 → Judge 判断，最多多轮 | 按实际工具产生的 `vector`、`bm25`、`graph` |

注意，`hybridThenGraph` 中的两次检索在当前代码中是串行的；但 Hybrid 内部的向量与 BM25 使用 `Promise.allSettled()` 并行执行。无论来源多少，RRF 都按各源内部排名融合，Cross Encoder 再对融合候选精排。

### Agentic plan 的执行边界 {#agentic-execution}

Router 返回 `plan=agentic` 只表示进入 Agentic RAG，并不等于一定调用 Agentic LLM。`AgenticRetrievalService` 之后才会由 Planner 选择 `semantic_search`、`keyword_search`、`graph_search`，由 Judge 判断证据是否足够。当前默认配置是：Planner LLM 默认关闭，Judge LLM 默认开启；两者都必须配置 `AGENTIC_RAG_LLM_API_KEY` 才能实际调用模型，缺少 Key、调用失败或熔断时仍使用规则逻辑。Judge 的独立实现见[Agentic Judge 具体实现](#agentic-judge)。

### Agentic RAG 全流程与节点说明 {#agentic-rag-flow}

Agentic RAG 的范围是“动态检索到拿到排序候选”。它不直接回答用户：最后的证据筛选、引用构造和 Answer LLM 仍是所有检索计划共用的后续链路。

```mermaid
flowchart TD
    A["检索路由器确认进入 Agentic 模式"] --> B["规范化检索问题、返回数量、召回数量和用户上下文"]
    B --> C["初始化三类候选池和过程观察记录"]
    C --> D["规划本轮要调用的检索工具"]
    D --> E["校验工具范围、检索问题、数量和重复步骤"]
    E --> F["并发执行检索工具"]
    F --> G["返回向量、关键词、图谱候选及过程观察"]
    G --> H["预览融合排序，生成证据判断候选"]
    H --> I["判断当前证据是否足够"]
    I --> J{"证据是否足够或已达到最大轮数？"}
    J -- "否" --> D
    J -- "是" --> K["最终融合候选并去重"]
    K --> L["可选的语义精排"]
    L --> M["截取前 topK 条最终候选"]
    M --> N["构造回答证据和引用"]
    N --> O["回答模型根据证据生成最终答案"]

    %% @link A #/docs/ask-sse-nodes?section=retrieval-router-source "查看 Agentic 计划如何被选中"
    %% @link B #/docs/ask-sse-nodes?section=retrieval-service-entry "查看检索入口和参数规范化"
    %% @link C #/docs/ask-sse-nodes?section=agentic-execution "查看 Agentic 检索入口"
    %% @link D #/docs/ask-sse-nodes?section=agentic-planner "查看 Planner 的工作方式"
    %% @link E #/docs/ask-sse-nodes?section=agentic-planner-validation "查看计划校验和规则降级"
    %% @link F #/docs/ask-sse-nodes?section=agentic-tool-execution "查看 Tool Executor 并发执行"
    %% @link G #/docs/ask-sse-nodes?section=agentic-tool-results "查看 Tool Executor 返回结果"
    %% @link H #/docs/ask-sse-nodes?section=retrieval-fusion "查看 Judge 前的预览融合"
    %% @link I #/docs/ask-sse-nodes?section=agentic-judge "查看 Agentic Judge 实现"
    %% @link J #/docs/ask-sse-nodes?section=agentic-execution "查看最多轮数控制"
    %% @link K #/docs/ask-sse-nodes?section=retrieval-fusion "查看最终候选融合"
    %% @link L #/docs/ask-sse-nodes?section=retrieval-rerank "查看语义精排"
    %% @link M #/docs/ask-sse-nodes?section=retrieval-rerank "查看最终分数和 topK 截取"
    %% @link N #/docs/ask-sse-nodes?section=evidence-citations "查看证据与引用构造"
    %% @link O #/docs/ask-sse-nodes?section=rag-answer "查看最终 RAG 回答"
```

| 节点 | 具体职责、输入与输出 | 关键实现 |
| --- | --- | --- |
| 1. 进入 Agentic 检索 | `RetrievalRouterService` 根据 `mode`、默认开关和问题特征返回 `plan=agentic`。显式 `mode=agentic` 必定进入；`mode=auto` 在默认开关开启时也进入。 | `src/retrieval/retrieval-router.service.ts#route` |
| 2. 规范化检索参数 | `RetrievalService.search()` 检查问题不能为空，将 `topK` 限制在 `1..50`，把召回数量扩大为 `recallK=max(topK * 4, 20)`，并整理用户、团队和角色信息。 | `src/retrieval/retrieval.service.ts#search`、`#normalizeTopK` |
| 3. 初始化循环状态 | 初始化向量、关键词、图谱三个候选池，以及轮次记录和过程观察记录。所有轮次的结果都会累计，最后统一排序。 | `src/retrieval/agentic/agentic-retrieval.service.ts#retrieve` |
| 4. 生成检索计划 | 根据当前问题、用户上下文和上一轮观察，决定本轮要调用哪些工具；每个步骤包含检索问题、选择原因、子问题和期望证据。 | `src/retrieval/agentic/agentic-planner.service.ts#plan` |
| 5. 校验检索计划 | 只允许关键词、语义、图谱三种工具；删除空问题、非法步骤和重复步骤，并限制单轮工具数量。模型计划无效时改用规则计划。 | `agentic-planner.service.ts#parsePlannerPayload`、`#dedupeSteps` |
| 6. 并发执行检索工具 | 关键词工具执行 BM25，语义工具执行向量检索，图谱工具执行 Neo4j 检索。没有相互依赖的步骤会并发执行。 | `agentic-tool-executor.service.ts#runTool`、`agentic-retrieval.service.ts#retrieve` |
| 7. 返回工具执行结果 | 每个步骤返回对应的向量、关键词或图谱候选，并附带过程观察；单个工具失败时返回空候选和错误信息，不影响同轮其他工具。 | `agentic-tool-executor.service.ts#execute`、`#runTool`、`#observe` |
| 8. 预览融合排序 | 将当前累计的三类候选快速融合，取前 `topK` 条交给证据判断模块；不调用语义精排，避免每一轮产生额外成本。 | `agentic-retrieval.service.ts#previewCandidates` |
| 9. 判断证据是否足够 | 根据问题、预览候选和过程观察，输出“证据是否足够”及原因；模型不可用时使用规则判断。 | `agentic-judge.service.ts#judge`、`#ruleJudge` |
| 10. 决定是否继续检索 | 证据足够就停止；证据不足且未达到 `AGENTIC_RAG_MAX_ROUNDS` 时重新生成计划。默认最多执行 2 轮。 | `agentic-retrieval.service.ts#retrieve` |
| 11. 最终融合候选 | 循环结束后，公共检索服务重新融合三类候选，按 `chunkId/contentHash` 去重，并合并来源信息。 | `retrieval.service.ts#search`、`rrf-ranker.service.ts#rank` |
| 12. 语义精排并截取结果 | 可选使用 Cross Encoder 对融合候选重新排序；优先使用语义精排分数，否则使用 RRF 分数，最后截取前 `topK` 条。 | `retrieval.service.ts#finalScore`、`cross-encoder-reranker.service.ts#rerank` |
| 13. 构造证据并生成回答 | 根据最终候选整理有限长度的证据和引用，回答模型再结合原始问题、会话上下文和记忆生成最终答案。 | `answer-context-builder.service.ts#build`、`answer-generation.service.ts#generateStream` |

Agentic 主循环的关键代码可以概括为：

```ts
for (let round = 1; round <= this.maxRounds; round++) {
  const plan = await this.planner.plan({
    query,
    user: options.user,
    previousObservations: observations,
  });

  const toolResults = await Promise.allSettled(
    plan.steps.map((step) => this.executor.execute(step, round, options)),
  );

  // 累积三路候选和本轮 observation
  const candidates = this.previewCandidates(query, options.topK, [
    vector, bm25, graph,
  ]);
  const decision = await this.judge.judge({
    query, topK: options.topK, candidates, observations,
  });

  if (decision.sufficient) break;
}
```

**关键边界：** Agentic Planner 决定“下一步查什么”，Agentic Judge 决定“还要不要查”；两者都不直接回答。最终回答只能使用后续证据构造节点提供的 citations，不能把 Agentic 的临时观察当作事实依据。

### AgenticRound.steps 返回结构 {#agentic-round-steps}

`AgenticRound.steps` 是 Planner 到 Tool Executor 之间的标准交接对象。Planner 可以使用 LLM 或规则生成计划，但执行器只接收经过校验后的统一结构，不需要知道计划来自哪一种 Planner。

```ts
export interface AgenticRound {
  round: number;
  steps: AgenticToolStep[];
}

export interface AgenticToolStep {
  tool: 'semantic_search' | 'keyword_search' | 'graph_search';
  query: string;
  reason: string;
  subQuestion?: string | null;
  expectedEvidence?: string | null;
  dependsOn?: number[] | null;
}
```

字段含义：

| 字段 | 必填 | 含义 | 执行阶段如何使用 |
| --- | --- | --- | --- |
| `round` | 是 | 当前是第几轮 Agentic 规划；有上一轮 Observation 时规则实现返回第 2 轮 | 写入轮次轨迹，不直接改变工具行为 |
| `steps` | 是 | 当前轮要执行的工具步骤数组 | `AgenticRetrievalService` 映射为并发执行任务 |
| `tool` | 是 | `keyword_search`、`semantic_search` 或 `graph_search` | `AgenticToolExecutorService.runTool()` 选择真实检索服务 |
| `query` | 是 | 当前工具实际执行的检索文本 | 传给 BM25、向量或图谱服务 |
| `reason` | 是 | 选择该工具的原因 | 写入 Observation，便于日志、Langfuse 和前端解释 |
| `subQuestion` | 否 | 当前步骤要解决的子问题 | 只作为轨迹元数据保存 |
| `expectedEvidence` | 否 | 期望召回的证据类型 | 帮助解释规划意图和下一轮判断 |
| `dependsOn` | 否 | 依赖的步骤编号数组 | 当前主要用于记录计划关系；无依赖的步骤仍会并发执行 |

Planner 解析成功后返回的就是这个结构：

```ts
return {
  round: input.previousObservations?.length ? 2 : 1,
  steps: this.dedupeSteps(steps),
};
```

进入执行阶段后，`steps` 不会再被重新解释或改写：

```ts
const toolResults = await Promise.allSettled(
  plan.steps.map((step) =>
    this.executor.execute(step, round, options),
  ),
);
```

每个步骤执行结果会分别汇入三类候选池：

```ts
vector.push(...result.vector);
bm25.push(...result.bm25);
graph.push(...result.graph);
observations.push(result.observation);
```

因此，`AgenticRound.steps` 是“计划”，不是检索结果；检索结果会在执行后分别进入 `vector`、`bm25`、`graph`，并在后续 Judge 预览 RRF 和最终 RRF 中统一处理。

**关键代码：** `knowledge-hub-backend/src/retrieval/agentic/agentic.types.ts#AgenticRound`、`#AgenticToolStep`，`agentic-planner.service.ts#parsePlannerPayload`，`agentic-retrieval.service.ts#retrieve`。

### Tool Executor 并发执行机制 {#agentic-tool-execution}

Tool Executor 的职责是把抽象步骤映射到真实检索服务。它不负责决定工具，也不负责判断证据是否足够。

```text
AgenticToolStep
    ↓
AgenticToolExecutorService.execute()
    ↓
runTool() 分派
    ├─ keyword_search  → HybridRetrieverService.retrieveKeyword()  → bm25
    ├─ semantic_search → HybridRetrieverService.retrieveSemantic() → vector
    └─ graph_search    → GraphRetrieverService.retrieve()          → graph
```

真实分派代码：

```ts
private async runTool(step: AgenticToolStep, options: AgenticSearchOptions) {
  if (step.tool === 'graph_search') {
    const graph = await this.graphRetriever.retrieve(step.query, {
      topK: options.recallK,
      user: options.user,
    });
    return { vector: [], bm25: [], graph };
  }

  if (step.tool === 'semantic_search') {
    const vector = await this.hybridRetriever.retrieveSemantic(step.query, {
      topK: options.recallK,
      user: options.user,
    });
    return { vector, bm25: [], graph: [] };
  }

  const bm25 = await this.hybridRetriever.retrieveKeyword(step.query, {
    topK: options.recallK,
    user: options.user,
  });
  return { vector: [], bm25, graph: [] };
}
```

#### 为什么同一轮可以并发

Planner 同一轮返回的多个步骤通常没有前后依赖，因此主循环使用 `Promise.allSettled()`：

```ts
const toolResults = await Promise.allSettled(
  plan.steps.map((step) => this.executor.execute(step, round, options)),
);
```

这意味着：

- 关键词、向量和图谱检索可以同时开始，降低总等待时间；
- 一个工具失败不会取消同轮其他工具；
- 每个工具仍然保留自己的结果和错误信息；
- `dependsOn` 当前用于记录计划关系，不会把步骤自动改成串行依赖。

#### 两层异常保护

第一层是 Executor 自身捕获单工具异常：

```ts
try {
  const result = await this.runTool(step, options);
  return {
    ...result,
    observation: this.observe(step, round, [
      ...result.vector,
      ...result.bm25,
      ...result.graph,
    ]),
  };
} catch (error) {
  return {
    vector: [],
    bm25: [],
    graph: [],
    observation: {
      round,
      tool: step.tool,
      query: step.query,
      reason: step.reason,
      hitCount: 0,
      topDocuments: [],
      topSnippet: null,
      error: String(error),
    },
  };
}
```

第二层是外部 `Promise.allSettled()`：即使 Executor 内部出现未预期的 rejected Promise，主循环也只记录警告并继续处理同轮其他结果。

#### Observation 如何生成

Executor 不把所有候选正文都放进 Observation，而是生成轻量摘要：

```ts
const topDocuments = [
  ...new Set(
    candidates
      .map((candidate) => candidate.documentTitle ?? candidate.documentId)
      .filter(Boolean),
  ),
].slice(0, 5);

const topSnippet = candidates
  .find((candidate) => candidate.content.trim())
  ?.content.trim()
  .slice(0, 200) ?? null;
```

单条 Observation 主要包含：

```ts
{
  round,
  tool,
  query,
  reason,
  subQuestion,
  expectedEvidence,
  dependsOn,
  hitCount,
  topDocuments,
  topSnippet,
  error,
}
```

这些摘要会传给下一轮 Planner 和 Judge；真正的完整候选仍保留在 `vector`、`bm25`、`graph` 数组中，后续参与 RRF 和精排。

**关键代码：** `knowledge-hub-backend/src/retrieval/agentic/agentic-tool-executor.service.ts#execute`、`#runTool`、`#observe`，并发调度位于 `agentic-retrieval.service.ts#retrieve`。

### Tool Executor 执行结果 {#agentic-tool-results}

Tool Executor 执行完成后，不会直接返回一份混合列表，而是返回一个“按检索来源分槽、附带过程观察”的结果对象：

```ts
{
  vector: RetrievalCandidate[];
  bm25: RetrievalCandidate[];
  graph: RetrievalCandidate[];
  observation: AgenticToolObservation;
}
```

### 三类结果槽位

| 工具 | 有数据的字段 | 其他字段 | 后续用途 |
| --- | --- | --- | --- |
| `keyword_search` | `bm25` | `vector=[]`、`graph=[]` | 进入 BM25 来源列表，之后参与预览 RRF 和最终 RRF |
| `semantic_search` | `vector` | `bm25=[]`、`graph=[]` | 进入向量来源列表，之后参与预览 RRF 和最终 RRF |
| `graph_search` | `graph` | `vector=[]`、`bm25=[]` | 进入图谱来源列表，之后参与预览 RRF 和最终 RRF |

例如执行关键词工具时，返回结构是：

```ts
return {
  vector: [],
  bm25,
  graph: [],
};
```

这种“分槽”设计有三个作用：

1. 保留候选来自哪条检索路径，便于统计 `vectorHits/bm25Hits/graphHits`；
2. 让 RRF 能够把三条已排序列表作为独立来源融合；
3. 让前端、Langfuse 和问题排查能够解释“某个片段是通过哪种方式命中的”。

### 候选如何汇总到 Agentic 主循环

每个步骤完成后，主循环分别追加到三个累计数组：

```ts
const result = settled.value;
vector.push(...result.vector);
bm25.push(...result.bm25);
graph.push(...result.graph);
observations.push(result.observation);
roundObservations.push(result.observation);
```

因此，多个步骤的结果不会覆盖前一个步骤，而是跨轮次累计。例如：

```text
第 1 轮 keyword_search  → bm25 追加 8 条
第 1 轮 semantic_search → vector 追加 10 条
第 2 轮 graph_search    → graph 追加 4 条
最终累计：vector=10、bm25=8、graph=4
```

累计数组中的候选仍是原始 `RetrievalCandidate`，保留文档标题、分块、来源、rank 等信息；它们会先进入 `previewCandidates()` 给 Judge 判断，再在 Agentic 循环结束后进入公共 RRF 和 Cross Encoder。

### Observation 与候选结果的区别

`vector/bm25/graph` 保存完整候选，供后续排序；`observation` 只保存轻量摘要，供 Planner、Judge 和观测系统使用：

```ts
{
  round: 1,
  tool: 'keyword_search',
  query: '李先生',
  reason: '问题包含明确人名，优先精确检索',
  hitCount: 8,
  topDocuments: ['员工信息', '人员介绍'],
  topSnippet: '李先生主要负责产品运营……',
  error: null
}
```

摘要限制为前 5 个文档标题和 200 字符片段，避免下一轮 Planner/Judge 的上下文无限增长。`error` 不为空时表示该工具失败，但仍会产出一条可解释的零命中 Observation：

```ts
{
  vector: [],
  bm25: [],
  graph: [],
  observation: {
    tool: 'graph_search',
    hitCount: 0,
    topDocuments: [],
    topSnippet: null,
    error: 'Neo4j connection timeout'
  }
}
```

### 结果到 Judge 和 RRF 的传递

结果传递顺序是：

```text
Tool Executor 返回结果
    ├─ 完整 vector/bm25/graph 候选 → 预览 RRF → Judge
    ├─ 完整 vector/bm25/graph 候选 → 最终 RRF → Cross Encoder
    └─ Observation 摘要 → 下一轮 Planner/Judge/Langfuse
```

所以 Judge 判断的是候选是否足够，不是直接读取工具返回对象；最终回答也不会使用 Observation 中的摘要作为事实，而是使用后续证据构造节点从完整候选生成的 citations。

**关键代码：** `knowledge-hub-backend/src/retrieval/agentic/agentic-tool-executor.service.ts#execute` 的返回对象、`agentic-retrieval.service.ts#retrieve` 的四个数组追加操作、`#previewCandidates` 的 Judge 候选生成。

### Agentic Planner 具体工作机制 {#agentic-planner}

**一句话概括：** Planner 是检索任务调度器，不直接查库、不生成答案；它根据当前问题和上一轮工具观察，生成下一轮要调用的检索工具及其 query。

#### Planner 在链路中的位置

```mermaid
flowchart TD
    A["问题、用户上下文和上一轮观察"] --> B["调用智能代理规划服务（AgenticPlannerService）"]
    B --> C{"模型规划器是否可用？"}
    C -- "是" --> D["调用模型生成结构化计划"]
    C -- "否/失败" --> E["使用规则规划器"]
    D --> F["校验结构、工具范围、问题、数量和重复步骤"]
    E --> F
    F -- "没有合法步骤" --> E
    F -- "有合法步骤" --> G["返回本轮检索步骤（AgenticRound.steps）"]
    G --> H["工具执行器并发执行检索工具"]
    H --> I["返回各工具候选和过程观察"]
    I --> J["判断证据是否足够（Judge）"]
    J -- "不足" --> B
    J -- "充分或达到最大轮数" --> K["结束 Agentic 检索"]

    %% @link A #/docs/ask-sse-nodes?section=agentic-planner "查看 Planner 输入"
    %% @link B #/docs/ask-sse-nodes?section=agentic-planner "查看 Planner 主入口"
    %% @link C #/docs/ask-sse-nodes?section=agentic-planner "查看 LLM 与规则 Planner"
    %% @link D #/docs/ask-sse-nodes?section=agentic-planner "查看结构化规划"
    %% @link E #/docs/ask-sse-nodes?section=agentic-planner "查看规则降级"
    %% @link F #/docs/ask-sse-nodes?section=agentic-planner-validation "查看计划校验"
    %% @link G #/docs/ask-sse-nodes?section=agentic-round-steps "查看 AgenticRound.steps 输出"
    %% @link H #/docs/ask-sse-nodes?section=agentic-tool-execution "查看 Tool Executor 并发执行"
    %% @link I #/docs/ask-sse-nodes?section=agentic-tool-results "查看 Tool Executor 执行结果"
    %% @link J #/docs/ask-sse-nodes?section=agentic-judge "查看 Agentic Judge 判断"
    %% @link K #/docs/ask-sse-nodes?section=agentic-execution "查看循环结束条件"
```

**输入：** `AgenticPlanInput` 包含 `query`、用户上下文 `user` 和上一轮最多保留的工具观察 `previousObservations`。观察记录包括工具名、实际 query、命中数、Top 文档、片段摘要和错误信息；它们既用于下一轮规划，也会写入 Agentic 轨迹。Planner 不直接接收 Judge 的 `candidates` 或 `sufficient`，而是在 Judge 返回不足后，由主循环把已累积的 observations 作为下一轮输入。

**输出：** `AgenticRound`，包含当前轮次和 `steps` 数组。每个步骤必须指定 `tool`、`query`、`reason`，还可以携带 `subQuestion`、`expectedEvidence` 和 `dependsOn`。

Planner 与 Judge 的交接边界如下：

```text
Planner 输入：query + user + previousObservations
        ↓
Planner 输出：AgenticRound.steps（下一轮要调用的工具和 query）
        ↓
Tool Executor 执行并产生候选与 observation
        ↓
Judge 输入：query + topK + 当前累计 candidates + observations
        ↓
Judge 输出：{ sufficient, reason }
        ├─ sufficient=true  → 停止 Agentic 循环，进入最终 RRF/精排/回答
        └─ sufficient=false → 若未到最大轮次，把 observations 交给下一轮 Planner
```

#### 三类工具如何选择

| 工具 | 实际检索实现 | Planner 主要在什么问题上选择它 |
| --- | --- | --- |
| `keyword_search` | `HybridRetrieverService.retrieveKeyword()`，最终进入 BM25 | 人名、编号、文件名、精确术语，先确认原文是否出现 |
| `semantic_search` | `HybridRetrieverService.retrieveSemantic()`，最终进入向量检索 | “是什么、怎么做、有什么作用”等语义表达不一致的问题 |
| `graph_search` | `GraphRetrieverService.retrieve()`，最终进入 Neo4j 图谱检索 | 关系、归属、负责人、影响、上下游、路径等实体关系问题 |

Planner 可以在同一轮同时选择多个工具。例如“唐帅是干什么的？”可能同时选择关键词检索确认人名、向量检索补充职责描述；“张三和李四有什么关系？”则会额外选择图谱检索。工具之间没有前后依赖时，`AgenticRetrievalService` 使用 `Promise.allSettled()` 并发执行；单个工具失败只生成带 `error` 的观察，不会丢弃同轮其他结果。

#### LLM Planner 与规则 Planner

只有同时满足以下条件才会使用 LLM Planner：

```env
AGENTIC_RAG_PLANNER_LLM_ENABLED=true
AGENTIC_RAG_LLM_API_KEY=...
```

LLM 只允许输出工具计划，不能直接执行检索或生成最终答案。提示词要求它先拆分必要子问题，再为每个子问题选择工具和 query；结构化 Schema 只允许 `keyword_search`、`semantic_search`、`graph_search`。

项目默认 `AGENTIC_RAG_PLANNER_LLM_ENABLED=false`，因此默认使用规则 Planner。规则 Planner 通过问题特征选择工具：人名/编号/文件名优先 BM25；“是什么、干什么、怎么做、职责”等词触发语义检索；“关系、负责、属于、影响、上下游”等词触发图谱检索。

核心调用逻辑如下：

```ts
async plan(input: AgenticPlanInput): Promise<AgenticRound> {
  if (!this.canUseLlm()) return this.rulePlan(input);

  try {
    const response = await this.invokeStructuredLlm(input);
    return this.parseStructuredPlan(input, response) ?? this.rulePlan(input);
  } catch (error) {
    if (!this.config.llmFallbackEnabled) throw error;
    return this.rulePlan(input);
  }
}
```

代码位置：[`agentic-planner.service.ts`](../../../../knowledge-hub-backend/src/retrieval/agentic/agentic-planner.service.ts)、[`agentic.prompt.ts`](../../../../knowledge-hub-backend/src/prompts/agentic.prompt.ts)。

#### 结构化计划字段

| 字段 | 含义 |
| --- | --- |
| `tool` | 要调用的检索工具 |
| `query` | 该工具实际执行的检索文本，不等同于最终回答问题 |
| `subQuestion` | 当前工具要解决的子问题，用于轨迹说明 |
| `expectedEvidence` | 期望找到的证据类型 |
| `dependsOn` | 依赖的前序步骤编号；目前主要用于记录计划关系 |
| `reason` | 选择该工具的原因，用于观测和排障 |

示例：

```json
{
  "steps": [
    {
      "tool": "keyword_search",
      "query": "唐帅",
      "subQuestion": "确认唐帅对应的原始文档片段",
      "expectedEvidence": "包含身份和职责的文本",
      "reason": "问题包含明确人名，先做精确检索"
    },
    {
      "tool": "semantic_search",
      "query": "唐帅的职业和主要职责",
      "subQuestion": "补充语义相关的职责描述",
      "expectedEvidence": "可以直接支持回答的职责片段",
      "reason": "使用向量检索补充自然语言表述"
    }
  ]
}
```

#### 计划校验、降级和熔断 {#agentic-planner-validation}

LLM 输出不会直接交给执行器，而是经过“模型结构化约束 + Planner 二次校验 + 规则降级”三层保护。这样即使模型输出了未知工具、空 query、重复步骤或格式不完整的数据，也不会直接影响真实检索服务。

##### 1. Schema 校验：约束模型能输出什么

LLM Planner 通过 `ChatOpenAI.withStructuredOutput()` 绑定 `AGENTIC_PLANNER_SCHEMA`，顶层必须是对象，只允许一个 `steps` 数组；每个步骤只允许以下字段：

```ts
{
  tool: 'keyword_search' | 'semantic_search' | 'graph_search',
  query: string,
  subQuestion?: string,
  expectedEvidence?: string,
  dependsOn?: number[],
  reason: string
}
```

Schema 的关键约束是：

| 约束 | 作用 |
| --- | --- |
| `tool.enum` | 模型只能选择关键词、语义、图谱三种已实现工具 |
| `query.type=string` | 保证工具拥有可执行的检索文本 |
| `required: ['tool', 'query', 'reason']` | 每一步必须说明调用什么、查什么、为什么查 |
| `additionalProperties=false` | 拒绝未定义字段，避免把模型自由文本传给执行器 |
| `dependsOn.items=number` | 依赖关系只能记录为步骤编号 |

Schema 负责模型层的结构化输出，但不完全等于业务校验：例如 Schema 没有要求 `steps` 至少有一项，也没有判断 query 是否只包含空格，所以返回结果还必须进入 `parsePlannerPayload()`。

##### 2. 白名单校验：防止调用未实现工具

Planner 服务维护独立的工具白名单：

```ts
private readonly allowedTools = new Set<AgenticToolName>([
  'keyword_search',
  'semantic_search',
  'graph_search',
]);

private isAllowedTool(tool: string): tool is AgenticToolName {
  return this.allowedTools.has(tool as AgenticToolName);
}
```

即使模型输出了 Schema 之外的工具名，二次解析仍会过滤：

```ts
if (typeof tool !== 'string' || !this.isAllowedTool(tool)) {
  return null;
}
```

这层保护避免模型尝试调用尚未接入的 SQL、Web、文件系统等工具。

##### 3. query 校验与清洗：保证检索可以执行

Planner 会检查 `query` 必须是非空字符串，并去除首尾空格：

```ts
if (typeof query !== 'string' || !query.trim()) {
  return null;
}

return {
  tool,
  query: query.trim(),
  ...
};
```

因此以下步骤会被丢弃：

```json
{ "tool": "semantic_search", "query": "   ", "reason": "查找相关内容" }
```

但 Planner 不会在这里判断“query 是否真的能回答问题”；语义是否充分由后续检索和 Judge 判断。

##### 4. 数量限制：控制单轮成本和延迟

模型输出先截取本轮允许的最大步骤数：

```ts
const steps = parsed.steps
  .slice(0, this.maxToolsPerRound())
  ...

private maxToolsPerRound() {
  return Math.min(
    Math.max(Math.floor(this.config.plannerMaxToolsPerRound || 3), 1),
    5,
  );
}
```

配置项：

```env
AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND=3
```

实际限制范围是 1 到 5：配置缺失时为 3，配置小于 1 时取 1，配置大于 5 时仍取 5。超出的步骤不会执行，也不会进入 Observation。

##### 5. 重复步骤去重：避免重复召回

去重键由工具名和清洗后的 query 组成：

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

以下两个步骤会被认为重复：

```json
{ "tool": "keyword_search", "query": "唐帅" }
{ "tool": "keyword_search", "query": "唐帅" }
```

但以下两个步骤不会去重，因为工具不同：

```json
{ "tool": "keyword_search", "query": "唐帅" }
{ "tool": "semantic_search", "query": "唐帅" }
```

去重发生在最终返回 `AgenticRound` 前，因此同一轮并发执行时不会重复调用同一个工具和 query。

##### 6. 非法结果与失败降级

解析函数的整体逻辑是：

```ts
if (!Array.isArray(parsed.steps)) return null;

const steps = parsed.steps
  .slice(0, this.maxToolsPerRound())
  .map(parseOneStep)
  .filter(Boolean);

if (!steps.length) return null;

return {
  round: input.previousObservations?.length ? 2 : 1,
  steps: this.dedupeSteps(steps),
};
```

当解析结果为 `null`、步骤全部非法、LLM 调用超时或模型调用失败时：

```ts
return plan ?? this.rulePlan(input);
```

如果 `AGENTIC_RAG_LLM_FALLBACK_ENABLED=true`（默认值），则回退规则 Planner；如果显式设为 `false`，LLM 错误会向上抛出。

##### 7. 熔断保护

LLM Planner 连续失败达到 `AGENTIC_RAG_LLM_CIRCUIT_BREAKER_FAILURES`（默认 3 次）后，会进入 `AGENTIC_RAG_LLM_CIRCUIT_BREAKER_COOLDOWN_MS`（默认 30000ms）冷却期：

```text
LLM Planner 连续失败 3 次
    ↓
熔断 30 秒
    ↓
canUseLlm() 返回 false
    ↓
期间直接使用规则 Planner
```

**关键代码位置：** `src/prompts/agentic.prompt.ts#AGENTIC_PLANNER_SCHEMA`、`src/prompts/structured-output.ts#invokeStructuredPrompt`、`src/retrieval/agentic/agentic-planner.service.ts#parsePlannerPayload`、`#isAllowedTool`、`#maxToolsPerRound`、`#dedupeSteps`、`#recordFailure`。

1. `steps` 必须是数组；
2. 工具必须在白名单中；
3. `query` 不能为空；
4. 每轮最多执行 `AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND` 个步骤，代码上限为 5；
5. 删除重复的 `tool + query`；
6. 没有任何合法步骤时回退规则 Planner。

LLM Planner 默认超时 `8000ms`。连续失败达到 `AGENTIC_RAG_LLM_CIRCUIT_BREAKER_FAILURES`（默认 3 次）后，熔断 `AGENTIC_RAG_LLM_CIRCUIT_BREAKER_COOLDOWN_MS`（默认 30000ms），期间直接使用规则 Planner。`AGENTIC_RAG_LLM_FALLBACK_ENABLED=false` 时，失败会向上抛出而不是静默降级。

#### 第二轮如何重新规划

Planner 不会自行决定是否进入第二轮，只有 Agentic Judge 返回 `sufficient=false` 且尚未达到 `AGENTIC_RAG_MAX_ROUNDS`（默认 2）时才会再次调用。规则 Planner 第二轮会读取上一轮观察，并扩展 query：

```ts
if (/干什么|做什么|职业|岗位|职位/u.test(query)) {
  return `${query} 工作 职业 岗位 职责 经历`;
}

if (/关系|关联|负责|属于/u.test(query)) {
  return `${query} 关系 负责 属于 关联`;
}
```

因此“李先生是干什么的？”在证据不足时可能变为“李先生是干什么的？工作 职业 岗位 职责 经历”，再分别执行关键词和语义检索。第二轮结束后，即使证据仍不足，也会进入公共 RRF、精排和证据构造链路；Planner 不负责生成最终答案。

**关键代码：** `AgenticPlannerService.plan()` 位于 `knowledge-hub-backend/src/retrieval/agentic/agentic-planner.service.ts`；规则特征识别、query 扩展和去重在同文件；结构化输出 Schema 与提示词位于 `knowledge-hub-backend/src/prompts/agentic.prompt.ts`；调用循环位于 `AgenticRetrievalService.retrieve()`。

### Router 关键代码与边界 {#retrieval-router-source}

核心路由逻辑位于 `knowledge-hub-backend/src/retrieval/retrieval-router.service.ts#route`，可概括为：

```ts
if (mode === 'hybrid') return 'hybridOnly';
if (mode === 'graph') return 'graphOnly';
if (mode === 'agentic') return 'agentic';
if (agenticConfig.defaultEnabled) return 'agentic';
if (hasGraphSignal && hasUserContext) return 'hybridThenGraph';
if (hasGraphSignal) return 'graphOnly';
return 'hybridOnly';
```

配套关键代码如下：

- `knowledge-hub-backend/src/retrieval/retrieval.service.ts#search`：调用 Router，并按 plan 选择检索器、融合、精排和返回统计。
- `knowledge-hub-backend/src/retrieval/retrieval-router.service.ts#route`：显式 mode、Agentic 默认开关、图谱信号和用户上下文的决策规则。
- `knowledge-hub-backend/src/config/retrieval.config.ts`：`AGENTIC_RAG_DEFAULT_ENABLED` 等 Agentic 配置及默认值。
- `knowledge-hub-backend/src/retrieval/hybrid-retriever.service.ts#retrieve`：Hybrid 内部并行执行向量与 BM25。
- `knowledge-hub-backend/src/retrieval/agentic/agentic-retrieval.service.ts#retrieve`：Agentic 多轮检索循环。

**处理过程：**

- `mode=hybrid` 固定得到 `plan=hybridOnly`。
- `mode=graph` 固定得到 `plan=graphOnly`。
- `mode=agentic` 固定得到 `plan=agentic`。
- `mode=auto` 根据配置和关系信号选择 Agentic、Hybrid 或 Graph 计划。

**普通检索路由的具体实现。** `RetrievalRouterService` 当前是本地规则 Router，不调用模型。默认 `AGENTIC_RAG_DEFAULT_ENABLED=true` 时，`mode=auto` 直接进入 `plan=agentic`；关闭该配置后，包含“关系、负责、属于、上下游、路径、原因”等信号的问题走图谱，有用户或团队上下文时走 `hybridThenGraph`，否则走 `graphOnly`，其余走 `hybridOnly`。

**Agentic Planner 的具体实现。** 只有实际进入 `plan=agentic`，并开启 `AGENTIC_RAG_PLANNER_LLM_ENABLED=true` 且配置 `AGENTIC_RAG_LLM_API_KEY` 时才调用模型。默认配置下 Agentic 计划仍由规则 Planner 生成。

Planner 当前系统提示词：

```text
你是 Agentic RAG 的检索规划器，只负责选择下一轮要调用的检索工具。
只输出结构化工具计划，不要解释，不要直接回答用户问题。
可用工具：keyword_search 适合精确关键词、人名、编号、文件名；semantic_search 适合语义相似召回；graph_search 适合实体关系、归属、路径、影响、负责关系。
每轮最多选择 {maxToolsPerRound} 个工具，至少选择 1 个工具。不要选择重复工具和重复 query。
```

用户提示词会提供当前轮次、用户问题、用户上下文和上一轮每个工具的命中数、文档、片段及错误，再要求拆分子问题并选择下一步工具。

Planner 返回 `steps` 数组，每项字段如下：

| 字段 | 类型与约束 | 项目中的用途 |
| --- | --- | --- |
| `tool` | `keyword_search`、`semantic_search`、`graph_search` | 映射到 BM25、向量或 Neo4j 检索器 |
| `query` | string，必填 | 当前工具实际执行的查询文本 |
| `subQuestion` | string 或 null | 该步骤要解决的子问题，写入 Agent 轨迹 |
| `expectedEvidence` | string 或 null | 期望找到的证据类型，便于观测和下一轮规划 |
| `dependsOn` | number[] 或 null | 依赖的先前步骤序号；当前执行器主要用于记录计划关系 |
| `reason` | string，必填 | 为什么选择此工具，写入 Agent 轨迹 |

模型结果会限制为每轮最多 `AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND` 个步骤，过滤未知工具、空 query 和重复的 `tool + query`。默认最多执行两轮。

**输出：** `hybridOnly`、`graphOnly`、`hybridThenGraph` 或 `agentic` 检索计划。

**异常边界：** LLM Planner 默认超时 `8000ms`；失败、超时或结构无效时回退规则 Planner。连续失败默认达到 3 次后熔断 30 秒，熔断期间直接使用规则计划。

**代码位置：** `src/retrieval/retrieval-router.service.ts`、`src/retrieval/agentic/agentic-planner.service.ts`、`src/prompts/agentic.prompt.ts`、`src/retrieval/types/retrieval.types.ts`。

## Agentic Judge 具体实现 {#agentic-judge}

**一句话概括：** Agentic Judge 是检索循环的“证据充分性裁判”，只判断当前候选是否足够支撑后续回答，以及是否需要再让 Planner 规划一轮；它不生成答案、不删除候选，也不参与最终相关度分数。

### Judge 的输入与输出

Judge 接收：

```ts
{
  query: string;
  topK: number;
  candidates: RetrievalCandidate[];
  observations: AgenticToolObservation[];
}
```

其中 `candidates` 是当前已累积的 vector、BM25、graph 结果经过预览 RRF 后的候选，不是最终 Cross Encoder 排序结果；`observations` 是工具执行后记录的轮次、工具、实际 query、命中数量、Top 文档、片段摘要和错误。Judge 接收的是当前累计状态，而不是只接收本轮结果。

Judge 输出固定结构：

```ts
{
  sufficient: boolean;
  reason: string;
}
```

| 输出 | 含义 |
| --- | --- |
| `sufficient=true` | 当前证据足够，结束 Agentic 循环，进入最终 RRF 和回答链路 |
| `sufficient=false` | 当前证据不足；若未达到最大轮数，则重新调用 Planner |
| `reason` | 停止或继续的可读原因，写入 `agent.rounds[].reason`、Langfuse 和前端轨迹 |

Judge 入参的工程含义可以归纳为：

| 入参 | 来源 | Judge 使用方式 |
| --- | --- | --- |
| `query` | `AgenticRetrievalService.retrieve(query, options)` | 提取核心实体/关键词，并交给 LLM 判断是否能回答 |
| `topK` | 检索请求标准化后的 `topK` | 控制预览候选数量和规则 Judge 的数量阈值 |
| `candidates` | 累积的 `vector`、`bm25`、`graph` 经 `previewCandidates()` 预览 RRF | 判断当前已有的源码/文档片段是否覆盖问题 |
| `observations` | 每个工具执行后的 `AgenticToolObservation` 累积数组 | 让 Judge 了解每轮调用了什么工具、命中多少以及是否报错 |

这里的 `candidates` 只用于“是否继续查”的判断；Judge 不会删除候选、重新裁剪最终结果，也不会替代最终 RRF 或 Cross Encoder。

### LLM Judge 默认模式

当前项目默认配置为：

```env
AGENTIC_RAG_JUDGE_LLM_ENABLED=true
AGENTIC_RAG_LLM_FALLBACK_ENABLED=true
```

实际调用模型还必须配置 `AGENTIC_RAG_LLM_API_KEY`。如果显式设置 `AGENTIC_RAG_JUDGE_LLM_ENABLED=false`，则始终使用规则 Judge；如果没有 API Key、模型超时、结构化输出无效或连续失败触发熔断，则自动回退规则 Judge。

Judge 的模型输入不会无限扩张：默认最多取前 `AGENTIC_RAG_JUDGE_CANDIDATE_TOP_N=8` 条候选，实际限制为 `min(max(judgeCandidateTopN, 1), topK, 20)`；每条正文最多 600 字符，工具观察最多保留最近 8 条。候选会携带 `source`、`documentTitle`、`headingPath`、`entityName` 和正文；观察摘要会携带 `round`、`tool`、`query`、`hitCount`、`topDocuments` 和 `error`。完整的 `topSnippet` 保留在运行时 observation 中，但当前 Judge LLM 提示词不再重复发送它。

### LLM Judge 的结构化判断

提示词要求模型只回答“够不够”，不回答用户问题：

```text
你是 Agentic RAG 的证据充分性裁判，只判断当前检索结果是否足够回答用户问题。
如果候选片段可以直接支持回答，sufficient=true；
如果缺少关键实体、关系、属性或没有有效片段，sufficient=false。
```

Schema 只允许两个字段：

```ts
{
  sufficient: boolean,
  reason: string
}
```

模型调用代码：

```ts
const response = await invokeStructuredPrompt(
  this.llm!,
  AGENTIC_JUDGE_PROMPT,
  AGENTIC_JUDGE_SCHEMA,
  'agentic_evidence_judge',
  this.buildJudgePromptInput(args),
);
```

如果模型返回的 `sufficient` 不是 boolean，或 `reason` 为空，则结构化结果视为无效并进入规则 Judge。

### 规则 Judge 的判断顺序

没有可用模型时，规则 Judge 按以下顺序判断：

1. **没有非空候选：** 所有候选正文为空时返回 `false`，原因是“当前没有非空候选片段”。
2. **核心词未覆盖：** 从 query 去掉“是什么、怎么、是、的”等常见词，最多提取 8 个核心词；如果文档标题、标题路径、实体名和正文均未覆盖核心词，返回 `false`。
3. **候选数量达标：** 非空候选数量达到 `min(topK, 3)` 时返回 `true`。
4. **其他情况：** 返回 `false`，原因是候选数量不足，允许 Planner 追加检索。

核心词提取与覆盖字段：

```ts
const coreTerms = this.extractCoreTerms(args.query);
const hasEntityOverlap = nonEmpty.some((candidate) =>
  coreTerms.some((term) =>
    [
      candidate.documentTitle,
      candidate.headingPath,
      candidate.entityName,
      candidate.content,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase()
      .includes(term),
  ),
);
```

规则 Judge 只是检索循环的轻量门控，不等价于“答案完全正确”。真正回答前仍会经过证据相关性过滤、引用构造和 Answer LLM。

### Judge 如何控制 Agentic 循环

主循环在每轮工具完成后调用 Judge：

```ts
const candidates = this.previewCandidates(query, options.topK, [
  vector,
  bm25,
  graph,
]);

const decision = await this.judge.judge({
  query,
  topK: options.topK,
  candidates,
  observations,
});

rounds.push({
  round,
  steps: roundObservations,
  sufficient: decision.sufficient,
  reason: decision.reason,
});

if (decision.sufficient) break;
```

即使 Judge 持续返回 `false`，也受 `AGENTIC_RAG_MAX_ROUNDS` 限制，默认最多 2 轮，不会无限调用 Planner。

### 超时、失败和熔断

```env
AGENTIC_RAG_LLM_TIMEOUT_MS=8000
AGENTIC_RAG_LLM_CIRCUIT_BREAKER_FAILURES=3
AGENTIC_RAG_LLM_CIRCUIT_BREAKER_COOLDOWN_MS=30000
```

执行策略：

```text
调用 LLM Judge
    ├─ 成功且 Schema 有效 → 使用 LLM 判断
    ├─ 超时/异常/Schema 无效 → 当前请求回退规则 Judge
    └─ 连续失败达到 3 次 → 熔断 30 秒，期间直接使用规则 Judge
```

如果 `AGENTIC_RAG_LLM_FALLBACK_ENABLED=false`，模型失败会向上抛出，不再静默降级。

**关键代码：** `knowledge-hub-backend/src/retrieval/agentic/agentic-judge.service.ts#judge`、`#ruleJudge`、`#buildJudgePromptInput`；提示词和 Schema 位于 `knowledge-hub-backend/src/prompts/agentic.prompt.ts`；循环控制位于 `knowledge-hub-backend/src/retrieval/agentic/agentic-retrieval.service.ts#retrieve`。

## 多路召回、融合与精排 {#retrieve-rerank}

下面将检索链路拆成三个独立阶段：先从不同索引召回候选，再融合多个来源的排名，最后进行语义精排并截取最终结果。向量、BM25、图谱、RRF、Cross Encoder 和最终分数的完整公式及量纲边界参见[检索评分链路](./scoring-system.md#retrieval-scores)。

### 多路召回 {#retrieval-recall}

**节点职责：** 根据检索计划，从向量索引、关键词索引、Neo4j 图谱或 Agentic 多工具中获取候选结果。

**输入：** 改写后的检索问题或原始问题、检索计划 `plan`、用户上下文和 `topK`。

**处理过程：**

1. 将 `topK` 规范到 `1..50`。
2. 计算召回数量 `recallK=max(topK * 4, 20)`，为后续融合和精排预留候选。
3. 根据计划执行向量检索、BM25 关键词检索、Neo4j 图谱检索或 Agentic 多轮工具检索。
4. 将结果分别保存到 `vector`、`bm25`、`graph` 三个候选列表，并保留文档、分块、来源和排名信息。

多路召回阶段关注的是“尽可能找全候选”，此时的单路分数只用于保持各自列表内部的相关性顺序，还不是最终对用户展示的分数。

### 候选融合 {#retrieval-fusion}

**节点职责：** 将向量、BM25 和图谱等不同来源的排序列表合并成一个统一候选池。

**处理过程：**

1. 使用 RRF 按各来源内部排名计算融合分数。
2. 对相同 `chunkId` 或 `contentHash` 的候选去重。
3. 合并同一候选的 `sourceTypes`，保留它命中的检索路径。
4. Agentic 模式下，预览融合结果交给 Judge 判断证据是否足够；循环结束后再执行公共融合，为最终精排提供更完整的候选池。

预览 RRF 和公共 RRF 使用相同的融合服务，但前者服务于过程判断，后者服务于最终结果，具体区别见下方[预览 RRF 与公共 RRF 的区别](#preview-vs-public-rrf)。

#### 预览 RRF 与公共 RRF 的区别 {#preview-vs-public-rrf}

两者处理的都是检索候选结果，但执行时机和用途不同：

| 对比项 | 预览 RRF | 公共 RRF |
| --- | --- | --- |
| 执行时机 | Agentic 每一轮工具执行完成后 | Agentic 循环结束后 |
| 输入结果 | 当前已经累计的 `vector`、`bm25`、`graph` 候选 | 循环结束后最终累计的全部 `vector`、`bm25`、`graph` 候选 |
| 主要用途 | 提供前 `topK` 候选，让 Judge 判断证据是否足够 | 生成最终返回给用户的候选池 |
| 精排处理 | 不调用 Cross Encoder，只做快速 RRF | 可调用 Cross Encoder 进行语义精排 |
| 是否是最终结果 | 不是，只用于决定是否继续检索 | 是，后续会构造证据和引用 |

预览 RRF 的输入来自当前轮及之前轮次的 Tool Executor 结果，而不是 Observation 摘要：

```ts
const candidates = this.previewCandidates(query, options.topK, [
  vector,
  bm25,
  graph,
]);
```

它会快速融合当前候选并交给 Judge，回答“当前证据够不够”。如果 Judge 判定不足，Planner 会生成下一轮计划；如果判定足够，则进入最终公共 RRF。

公共 RRF 则在 Agentic 循环结束后重新处理全部候选：

```ts
const rrfCandidates = this.rrfRanker.rank([vector, bm25, graph], {
  limit: Math.max(topK * 5, 30),
});
```

公共 RRF 会先融合和去重，再交给 Cross Encoder（如果启用）精排，最后根据 `finalScore` 截取真正返回的 `topK`。因此，预览 RRF 排名靠前的候选，最终仍可能被公共 RRF 或 Cross Encoder 调整顺序；预览阶段未进入前 `topK` 的候选，也可能在公共 RRF 的更大候选池中被保留。

例如 `topK=5` 时：

```text
第 1 轮：关键词 8 条 + 向量 10 条 → 预览 RRF → 取前 5 条给 Judge
第 2 轮：图谱新增 6 条             → 预览 RRF → 重新判断证据是否足够
循环结束：累计 24 条候选            → 公共 RRF → 精排 → 返回最终 5 条
```

因此可以简单理解为：预览 RRF 是“检索过程中的判断排序”，公共 RRF 是“最终回答使用的正式排序”。非 Agentic 的 Hybrid、Graph 和 `hybridThenGraph` 计划虽然没有预览 RRF，但最终同样会进入公共 RRF。

### 精排与最终截取 {#retrieval-rerank}

**节点职责：** 使用更精确的查询—候选语义匹配模型重新排序融合后的候选，并返回最终 `topK` 条结果。

 
 

 

 

 

**Cross Encoder 的具体实现。** 这里不是聊天 LLM，因此没有系统提示词。系统优先读取数据库中加密保存的“重排模型”配置，并按 OpenAI-compatible `/reranks` 协议发送：

```json
{
  "model": "qwen3-rerank",
  "query": "用户检索问题",
  "documents": ["文档标题 + 章节路径 + 子块正文"],
  "top_n": 30,
  "return_documents": false
}
```

向量和 BM25 默认各召回至少 40 条，图谱召回至少 20 条；所有召回源先执行用户权限过滤，再由 RRF 去重融合为最多 30 条精排候选。发送内容会经过敏感信息脱敏，且只包含标题、标题路径和子块正文；最终 TopK 确定后才补充父块上下文。服务读取 `{index, score}` 或 `{index, relevance_score}`，写入 `crossEncoderScore` 并降序排列。默认最多精排前 30 条、每批 30 条、单候选 1200 字符、超时 2 秒，最终默认返回 8 条。

**输出：** 排序后的候选分块、`sourceTypes`、`rrfScore`、`crossEncoderScore`、`finalScore`，以及 `vectorHits`、`bm25Hits`、`graphHits`、`rrfCandidates`、`reranked`、`returned`、`rerankApplied`、`rerankCacheHit`、`rerankLatencyMs` 和 `rerankFallbackReason` 等流水线统计。Agentic 模式还返回每轮步骤、命中观察、`sufficient` 和判断原因。

**异常边界：** 429、5xx 或网络错误最多重试一次，连续失败 3 次后熔断 30 秒；未配置、超时或失败时保留 RRF 排序。精排结果按问题、模型、候选 ID 和索引构建指纹缓存 10 分钟；索引变化会自动失效。单个检索工具失败时由对应计划的降级策略决定是否继续。

**代码位置：** `src/retrieval/retrieval.service.ts`、`src/retrieval/agentic/agentic-judge.service.ts`、`src/prompts/agentic.prompt.ts`、`src/retrieval/rrf-fusion.service.ts`、`src/retrieval/cross-encoder-reranker.service.ts`。

## 构造证据与引用 {#evidence-citations}

**节点职责：** 从排序候选中构建可控长度、能够定位来源的回答证据。

**输入：** 用户原始问题、检索候选、`maxCitations` 和证据字符预算。

**处理过程：**

1. 去除正文为空或与问题关键词无关的候选。
2. 限制每个分块和全部上下文的最大字符数。
3. 按最终顺序生成稳定引用编号和文档定位信息。
4. 对年龄等特殊问题校验必要事实是否真实存在。

**项目中的具体实现。** 该节点完全由 `AnswerContextBuilderService` 本地代码完成，不调用 LLM。它先从问题提取中英文关键词，要求候选的文档标题、标题路径、实体名或正文至少命中一个关键词，再按以下预算构造证据：

- `maxCitations` 被限制在 `1..20`，默认 `8`；
- 每条正文默认最多 `1000` 字符，由 `ANSWER_CONTEXT_CHUNK_CHARS` 控制；
- 全部证据默认最多 `6000` 字符，由 `ANSWER_CONTEXT_TOTAL_CHARS` 控制；
- 年龄问题必须实际命中年龄、岁数、生日或出生信息，否则即使人物相关也判为证据不足。

`citations` 单项字段：

| 字段 | 含义 |
| --- | --- |
| `index` | 从 1 开始的稳定引用编号，用于模型证据段中的 `[1]` |
| `documentId`、`documentTitle` | 来源文档标识与标题 |
| `chunkId` | 来源分块 ID |
| `pageNumber`、`pageIndex` | 文档页码和内部页索引 |
| `bbox`、`layoutType` | 原文版面坐标与版面类型，用于定位 PDF 等复杂文档 |
| `headingPath` | 分块所在的标题层级路径 |
| `content` | 截断后的证据正文 |
| `sourceTypes` | 该分块由 vector、bm25 或 graph 哪些路径召回 |
| `finalScore` | 融合和精排后的最终相关度分数；点击字段可查看精排优先、RRF 降级规则 |

最终送入 RAG 提示词的单条证据格式为：

```text
[1]
文档：差旅管理制度
标题路径：住宿标准 > 一线城市
页码：3
来源：vector,bm25
证据：……
```

**输出：** evidence context、citations、`insufficient` 和可读的不足原因。

**异常边界：** 没有可用证据、证据与问题无关或缺少必要事实时标记证据不足，并阻止模型编造知识库答案。

**代码位置：** `src/retrieval/answer-context-builder.service.ts`。

## 生成 RAG 回答 {#rag-answer}

**节点职责：** 让回答模型严格依据本轮证据生成结果，同时保留会话连续性和用户偏好。

**输入：** 用户原始问题、证据上下文、citations、会话上下文、短时记忆和长期记忆。

**处理过程：** 调用 `AnswerGenerationService.generateStream()`，通过 AI SDK `streamText()` 流式生成文本，记录首 Token 时间、usage、finish reason、模型和 prompt 版本。检索改写问题只用于找证据，回答仍围绕用户原始问题。

当前系统提示词模板：

```text
你是知识库问答助手。只能基于给定证据回答，不要编造。回答中必须使用 [1]、[2] 这样的引用编号。若证据不足，明确说明“当前知识库证据不足”。
{conversationInstruction}
{shortTermMemoryInstruction}
{memoryInstruction}
```

当前用户提示词模板：

```text
用户问题：{query}

{conversationSection}
{shortTermMemorySection}
{memorySection}
证据：
{contextText}

请输出简洁、准确、可执行的中文回答。
```

上下文与记忆的注入规则集中参见[回答提示词中的注入方式](./ask-context-memory.md#prompt-injection)。任何企业事实都必须以本轮 `contextText` 中的 citations 为准。

该模型返回普通文本流，不返回 JSON。服务端将结果转成以下内部块：

| 字段 | 含义 |
| --- | --- |
| `type=delta` | 本次生成的增量文本，立即发送到前端 |
| `type=final` | 完整最终文本和 telemetry |
| `telemetry.model` | 实际模型名 |
| `usageDetails` | 输入、输出和总 Token 等供应商返回用量 |
| `finishReason` | 模型停止原因 |
| `completionStartTime` | 收到首个非空增量的时间 |
| `fallback`、`fallbackReason` | 是否降级，以及 `insufficient_evidence`、`llm_disabled`、`provider_error` 或 `empty_response` |

如果模型回答未包含任何引用编号，`ensureCitation()` 会在文本末尾追加已有引用编号。若最终文本表达“证据不足”，服务会清空返回给前端的 citations，避免展示与拒答不一致的来源。

**输出：** 文本 delta、模型使用量、生成状态和 fallbackReason。

**异常边界：** 证据不足时直接拒答；模型未启用或供应方异常时使用基于证据的抽取式摘要。最终文本呈现拒答语义时会清空 citations。

**代码位置：** `src/retrieval/answer-generation.service.ts`、`src/prompts/answer.prompt.ts`。

## SSE 流式输出 {#sse-output}

**节点职责：** 把服务端生命周期、检索结果和回答增量转换为前端可消费的 UI Message Stream。

**输入：** 上下文状态、检索计划、citations、模型文本增量和最终 AskDocumentResponse。

**处理过程：** 按顺序发送 `start`、`data-status`、`data-retrieval`、`data-citations`、`text-start`、多个 `text-delta`、`text-end`、`data-done` 和 `finish`。上下文压缩事件参见[上下文与记忆的 SSE 状态](./ask-context-memory.md#sse-observability)。

各事件在本项目中的数据职责：

| 事件 | 关键字段 | 前端用途 |
| --- | --- | --- |
| `start` | `messageMetadata.query`、`mode` | 建立一条助手消息的流式生命周期 |
| `data-status` | `stage`、`message` | 展示瞬时处理状态；带 `transient=true`，不保存为历史消息 |
| `data-retrieval` | `query`、`mode`、`plan`、`pipeline`、`agent`、`resultCount`、`context` | 展示检索方式、数量、Agentic 轨迹和会话上下文统计 |
| `data-citations` | `citations`、`insufficient`、`insufficientReason` | 提前提供证据来源或证据不足原因 |
| `text-start` | `id` | 标记回答文本开始 |
| `text-delta` | `id`、`delta` | 逐段追加回答文本 |
| `text-end` | `id` | 标记回答文本完成 |
| `data-done` | 完整 `AskDocumentResponse` | 提供最终回答、置信度、引用、检索统计、LLM 和观测信息 |
| `finish` | `finishReason`、message metadata | 关闭 UI Message Stream |

`data-done.llm` 会包含 `enabled`、`model`、`fallback`、`fallbackReason`、`finishReason`、`usage` 和 `prompt`；`observability` 可包含 LangFuse `traceId` 和落库后的 `qaRecordId`。

**输出：** `Content-Type: text/event-stream` 响应，以及前端逐步渲染所需的结构化事件。

**异常边界：** 流建立后的错误尽量转换成可结束的降级回答；客户端中断会通过 AbortSignal 停止后续传输。

**代码位置：** `src/retrieval/document-ask.service.ts`、`knowledge-hub-frontend/src/lib/askSseTransport.js`。

## 保存消息并更新记忆 {#persist-memory}

**节点职责：** 在回答完成后形成可查询、可反馈、可继续对话的数据闭环。

**输入：** session ID、原始问题、最终回答、citations、检索统计、观测 ID 和上下文压缩回调。

**处理过程：**

1. 在数据库事务中写入用户消息、助手消息和 QA 记录。
2. 更新会话标题、预览和最后活动时间。
3. 从本轮问答抽取短时记忆并原子写入 Redis。
4. 回答保存后不触发摘要；最终回答输入超限时才按需压缩并复算。
5. 异步触发用户长期记忆抽取，不阻塞 SSE 完成。

短时记忆抽取和长期记忆抽取的提示词、结构化字段及执行顺序已归入[回答后上下文与记忆更新](./ask-context-memory.md#after-answer)。

**输出：** qaRecordId、更新后的会话历史、Redis 短时记忆操作，以及异步产生或强化的长期记忆记录。

**异常边界：** 消息与 QA 记录使用同一事务保持一致；短时记忆和长期记忆失败只记录告警，不回滚已经完成的回答。

**查看完整实现：** [智能问答中的上下文与记忆](./ask-context-memory.md#overview)。
