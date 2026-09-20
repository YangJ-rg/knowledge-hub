# 多轮会话上下文压缩

本文描述 `/chat/ask/sse` 的多轮上下文管理。目标是在单个会话持续增长时保留对话连续性，同时限制发送给模型的 token 数量。

## 上下文组成 {#context-parts}

每轮请求使用四类上下文：

1. 会话滚动摘要：只属于当前 session，保存目标、决定、约束、纠正、承诺和未解决问题。
2. 最近对话原文：保留最新几轮完整文本，避免摘要丢失表达细节。
3. 用户长期记忆：跨 session 的用户偏好和背景，由 `MemoryService` 独立管理。
4. 本轮 RAG 证据：仅来自当前检索结果，是企业知识事实的唯一依据。

会话摘要和用户记忆不会替代 RAG 证据。即使摘要里出现过知识库结论，本轮回答仍必须重新检索并使用 citations。

## 请求流程 {#request-flow}

```mermaid
flowchart TD
    A["收到流式问答请求（chat/ask/sse）"] --> B["校验会话和用户 ID"]
    B --> C["读取最新上下文摘要快照"]
    C --> D["读取快照覆盖位置之后的新消息"]
    D --> E["估算摘要和原文的 Token 数"]
    E --> F{"是否达到回答前硬阈值？"}
    F -- "是" --> G["同步压缩旧消息前缀"]
    F -- "否" --> H["组装预算内的会话上下文"]
    G --> H
    H --> I["将当前追问改写为独立问题"]
    I --> J["独立问题用于意图判断、检索和证据过滤"]
    J --> K["结合原始问题、会话上下文和检索证据生成回答"]
    K --> L["事务保存用户消息和助手消息"]
    L --> M{"是否达到回答后软阈值？"}
    M -- "是" --> N["显示压缩提示并生成新版滚动摘要"]
    M -- "否" --> O["结束本轮处理"]
    N --> P["清除压缩提示"]
    P --> O

    %% @link A #/docs/conversation-context-compression?section=request-flow "查看请求入口"
    %% @link B #/docs/ask-sse-nodes?section=request-session "查看会话与用户校验"
    %% @link C #/docs/conversation-context-compression?section=snapshot "查看滚动摘要快照读取"
    %% @link D #/docs/conversation-context-compression?section=message-order "查看快照之后的消息读取"
    %% @link E #/docs/conversation-context-compression?section=token-budget "查看上下文 Token 估算"
    %% @link F #/docs/conversation-context-compression?section=token-budget "查看回答前硬阈值"
    %% @link G #/docs/conversation-context-compression?section=snapshot "查看同步压缩旧消息"
    %% @link H #/docs/conversation-context-compression?section=context-parts "查看预算内上下文组成"
    %% @link I #/docs/conversation-context-compression?section=query-rewrite "查看独立问题改写"
    %% @link J #/docs/ask-context-memory?section=query-forms "查看独立问题的使用范围"
    %% @link K #/docs/ask-sse-nodes?section=rag-answer "查看最终回答输入"
    %% @link L #/docs/conversation-context-compression?section=message-order "查看用户与助手消息事务保存"
    %% @link M #/docs/conversation-context-compression?section=token-budget "查看回答后软阈值"
    %% @link N #/docs/conversation-context-compression?section=snapshot "查看下一版滚动摘要生成"
    %% @link O #/docs/conversation-context-compression?section=sse-observability "查看流程结束与状态清理"
    %% @link P #/docs/conversation-context-compression?section=sse-observability "查看压缩提示清除"
```

## Token 预算 {#token-budget}

会话可用预算由模型窗口扣除其他固定预算得到：

```text
conversationBudget =
  modelWindowTokens
  - outputReserveTokens
  - systemReserveTokens
  - ragReserveTokens
  - safetyMarginTokens
```

默认配置：

| 环境变量                             |  默认值 | 说明                         |
| ------------------------------------ | ------: | ---------------------------- |
| `CHAT_CONTEXT_ENABLED`               |  `true` | 是否启用会话上下文           |
| `CHAT_CONTEXT_MODEL_WINDOW_TOKENS`   | `32768` | 回答模型上下文窗口           |
| `CHAT_CONTEXT_OUTPUT_RESERVE_TOKENS` |  `4096` | 为模型输出预留               |
| `CHAT_CONTEXT_SYSTEM_RESERVE_TOKENS` |  `2048` | 为系统提示词预留             |
| `CHAT_CONTEXT_RAG_RESERVE_TOKENS`    |  `4096` | 为本轮知识库证据预留         |
| `CHAT_CONTEXT_SAFETY_MARGIN_TOKENS`  |  `2048` | tokenizer 差异和额外消息余量 |
| `CHAT_CONTEXT_SOFT_THRESHOLD_RATIO`  |  `0.70` | 回答完成后触发异步压缩       |
| `CHAT_CONTEXT_HARD_THRESHOLD_RATIO`  |  `0.90` | 回答开始前触发同步压缩       |
| `CHAT_CONTEXT_TARGET_RATIO`          |  `0.45` | 摘要目标占用比例             |
| `CHAT_CONTEXT_RECENT_TURNS`          |     `6` | 压缩后保留的最近原文轮数     |

token 使用 `js-tiktoken` 的 `cl100k_base` 估算。对于非 OpenAI tokenizer，`safetyMarginTokens` 必须保留足够余量，并结合模型返回的实际 usage 校准。

## 消息顺序 {#message-order}

`kh_chat_message` 增加：

- `sequence_no`：session 内严格递增；
- `turn_id`：同一轮用户消息和助手消息共享一个 UUID。

写入消息时会对 session 行使用悲观锁，再查询当前最大序号并分配两个连续值。历史消息读取按 `sequence_no` 排序，不再依赖可能相同的 `created_at`。

迁移文件：[`2026081702000-ConversationContext.ts`](../src/migrations/2026081702000-ConversationContext.ts)。部署前必须执行：

```bash
pnpm run migration:run
```

## 滚动摘要快照 {#snapshot}

`kh_chat_context_snapshot` 每次压缩新增一个不可变版本，主要字段包括：

- `session_id + version`：唯一版本号；
- `summary_text`：简洁叙述摘要；
- `structured_context`：目标、事实、决定、约束、用户纠正、助手承诺、未解决问题和涉及对象；
- `covered_through_sequence`：摘要已经覆盖到的消息序号；
- `source_message_count/source_token_count`：累计压缩规模；
- `summary_token_count`、模型和 prompt 版本。

下一次压缩只处理旧快照之后的新消息前缀，不会反复总结全部历史。原始消息不会删除，用户查看历史记录不受影响。

两个压缩任务并发时会竞争 `(session_id, version)` 唯一约束。冲突任务放弃本次写入，下一轮重新读取最新快照，不会覆盖已生成版本。

## 独立问题改写 {#query-rewrite}

有历史上下文且回答模型可用时，会在检索前执行结构化改写。例如：

```text
历史：广州分公司的住宿上限是 600 元。
当前问题：那深圳呢？
独立问题：深圳分公司的差旅住宿上限是多少？
```

独立问题用于：

- Query Intent 判断；
- Hybrid、Graph 或 Agentic 检索；
- 检索结果与问题的相关性过滤。

模型回答、`data-done.query` 和持久化消息仍使用用户原始问题。

独立问题、LLM Router 的检索改写和最终 `retrieval.query` 并不是同一个字段，完整变量流转参见[原始问题、独立问题与独立检索问题](./ask-context-memory.md#query-forms)。

## 降级策略 {#fallback}

- 上下文功能关闭或没有 session ID：行为与原无状态链路一致。
- 压缩/改写模型未配置：保留预算内的最近原文，不执行摘要或问题改写。
- 同步压缩失败：不阻断回答，按 token 预算从最新消息向前保留连续原文。
- 回答后压缩失败：清除前端压缩提示、记录 warning，下一轮继续尝试。
- 单条最新消息超过预算：保留该消息的预算内前缀，并标记 `truncated=true`。
- session 所属用户与请求 `userId` 不一致：在建立 SSE 流前返回 `403`。

## SSE 与观测 {#sse-observability}

真正进入压缩阶段时，服务会发送瞬时 `data-status` 事件：

- `stage=context_compressing`：前端在最新助手消息下显示“正在压缩上下文”；
- `stage=context_ready`：压缩完成或已降级，前端清除提示；
- `compression.phase`：`compression.phase=started`、`compression.phase=completed` 或 `compression.phase=failed`；
- `compression.reason`：回答前的 `hard_threshold` 或回答后的 `soft_threshold`。

这些事件不会写入消息表，也不会在重新打开会话时重放。

`data-retrieval.data.context` 返回非敏感统计：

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

每个统计字段的来源、精确定义、常见误解和关闭上下文时的默认值参见[非敏感上下文统计](./ask-context-memory.md#context-stats)。

LangFuse 新增：

- `conversation.context.load`
- `conversation.context.compact`
- `conversation.query_rewrite`

非 `full` 内容采集模式下，会话上下文和摘要字段会被屏蔽。Trace 中只保留 token、版本、覆盖范围、是否压缩和是否改写等统计信息。

## 核心实现 {#source-code}

- [`conversation-context.service.ts`](../src/conversation-context/conversation-context.service.ts)
- [`conversation-context.prompt.ts`](../src/prompts/conversation-context.prompt.ts)
- [`chat-context-snapshot.entity.ts`](../src/chat/entities/chat-context-snapshot.entity.ts)
- [`chat.service.ts`](../src/chat/chat.service.ts)
- [`document-ask.service.ts`](../src/retrieval/document-ask.service.ts)
