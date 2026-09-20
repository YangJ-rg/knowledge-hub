# 知识库检索流程

本页把知识库检索拆成问题预处理、并行召回、权限与排序、证据回答和证据不足处理。主图与子流程图中的节点均可继续点击。

## 检索主流程 {#flow}

```mermaid
flowchart TB
  A[用户问题] --> B[加载会话上下文]
  B --> C[识别意图并改写问题]
  C --> D{并行检索}
  D -->|语义| E[Embedding kNN]
  D -->|关键词| F[BM25]
  D -->|关系| G[Neo4j 或 Agentic]
  E --> H[权限与文档状态过滤]
  F --> H
  G --> H
  H --> I[RRF 融合与重排]
  I --> J[生成引用证据]
  J --> K[回答模型]
  K --> L[SSE 返回并保存会话]
  I --> X[证据不足时追问或降级]
%% @link A #/docs/knowledge-base-retrieval?section=query-preprocess-flow
%% @link B #/docs/knowledge-base-retrieval?section=query-preprocess-flow
%% @link C #/docs/knowledge-base-retrieval?section=query-preprocess-flow
%% @link D #/docs/knowledge-base-retrieval?section=parallel-retrieval-flow
%% @link E #/docs/knowledge-base-retrieval?section=parallel-retrieval-flow
%% @link F #/docs/knowledge-base-retrieval?section=parallel-retrieval-flow
%% @link G #/docs/knowledge-base-retrieval?section=parallel-retrieval-flow
%% @link H #/docs/knowledge-base-retrieval?section=filter-ranking-flow
%% @link I #/docs/knowledge-base-retrieval?section=filter-ranking-flow
%% @link J #/docs/knowledge-base-retrieval?section=evidence-answer-flow
%% @link K #/docs/knowledge-base-retrieval?section=evidence-answer-flow
%% @link L #/docs/knowledge-base-retrieval?section=evidence-answer-flow
%% @link X #/docs/knowledge-base-retrieval?section=insufficient-flow
```

## 问题预处理子流程 {#query-preprocess-flow}

```mermaid
flowchart TB
  Q1[接收问题与会话标识] --> Q2[加载滚动摘要]
  Q2 --> Q3[加载未摘要的最近消息]
  Q3 --> Q4[解析显式知识库范围]
  Q4 --> Q5[结合上下文改写问题]
  Q5 --> Q6[识别检索意图与模式]
  Q6 --> Q7[生成检索计划]
%% @link Q1 #/docs/knowledge-base-retrieval?section=query-input
%% @link Q2 #/docs/knowledge-base-retrieval?section=rolling-summary
%% @link Q3 #/docs/knowledge-base-retrieval?section=recent-messages
%% @link Q4 #/docs/knowledge-base-retrieval?section=explicit-kb-scope
%% @link Q5 #/docs/knowledge-base-retrieval?section=contextual-rewrite
%% @link Q6 #/docs/knowledge-base-retrieval?section=retrieval-intent
%% @link Q7 #/docs/knowledge-base-retrieval?section=retrieval-plan
```

## 并行召回子流程 {#parallel-retrieval-flow}

```mermaid
flowchart TB
  R1[读取检索计划] --> R2[生成查询向量]
  R1 --> R3[构造关键词查询]
  R1 --> R4[构造图谱或 Agentic 查询]
  R2 --> R5[Elasticsearch kNN 召回]
  R3 --> R6[Elasticsearch BM25 召回]
  R4 --> R7[Neo4j 路径或工具检索]
  R5 --> R8[形成语义候选]
  R6 --> R9[形成关键词候选]
  R7 --> R10[形成关系候选]
%% @link R1 #/docs/knowledge-base-retrieval?section=plan-dispatch
%% @link R2 #/docs/knowledge-base-retrieval?section=query-embedding
%% @link R3 #/docs/knowledge-base-retrieval?section=keyword-query
%% @link R4 #/docs/knowledge-base-retrieval?section=graph-query
%% @link R5 #/docs/knowledge-base-retrieval?section=knn-recall
%% @link R6 #/docs/knowledge-base-retrieval?section=bm25-recall
%% @link R7 #/docs/knowledge-base-retrieval?section=graph-recall
%% @link R8 #/docs/knowledge-base-retrieval?section=semantic-candidates
%% @link R9 #/docs/knowledge-base-retrieval?section=keyword-candidates
%% @link R10 #/docs/knowledge-base-retrieval?section=relation-candidates
```

## 权限过滤与融合排序子流程 {#filter-ranking-flow}

```mermaid
flowchart TB
  F1[合并三路候选] --> F2[按用户权限过滤]
  F2 --> F3[按知识库与文档状态过滤]
  F3 --> F4[按文档和分片去重]
  F4 --> F5[RRF 融合排名]
  F5 --> F6[可选语义重排]
  F6 --> F7[截取上下文预算内候选]
%% @link F1 #/docs/knowledge-base-retrieval?section=candidate-merge
%% @link F2 #/docs/knowledge-base-retrieval?section=permission-filter
%% @link F3 #/docs/knowledge-base-retrieval?section=status-filter
%% @link F4 #/docs/knowledge-base-retrieval?section=candidate-dedup
%% @link F5 #/docs/knowledge-base-retrieval?section=rrf-fusion
%% @link F6 #/docs/knowledge-base-retrieval?section=semantic-rerank
%% @link F7 #/docs/knowledge-base-retrieval?section=context-budget
```

## 证据回答子流程 {#evidence-answer-flow}

```mermaid
flowchart TB
  A1[为候选分配证据编号] --> A2[整理文档、页码和分片信息]
  A2 --> A3[构造证据约束提示词]
  A3 --> A4[调用回答模型]
  A4 --> A5[流式发送回答 Token]
  A5 --> A6[校验并返回引用]
  A6 --> A7[保存消息、计划和证据]
%% @link A1 #/docs/knowledge-base-retrieval?section=evidence-numbering
%% @link A2 #/docs/knowledge-base-retrieval?section=evidence-metadata
%% @link A3 #/docs/knowledge-base-retrieval?section=rag-prompt
%% @link A4 #/docs/knowledge-base-retrieval?section=llm-answer
%% @link A5 #/docs/knowledge-base-retrieval?section=answer-stream
%% @link A6 #/docs/knowledge-base-retrieval?section=answer-citations
%% @link A7 #/docs/knowledge-base-retrieval?section=answer-persistence
```

## 证据不足处理子流程 {#insufficient-flow}

```mermaid
flowchart TB
  X1[检查最高分与证据覆盖] --> X2{是否仍可安全回答}
  X2 -->|可部分回答| X3[明确说明证据边界]
  X2 -->|不能回答| X4{是否缺少检索范围}
  X4 -->|是| X5[请用户选择知识库或补充条件]
  X4 -->|否| X6[执行关键词降级或扩大召回]
  X6 --> X7{是否找到有效证据}
  X7 -->|是| X3
  X7 -->|否| X8[返回未找到可靠依据]
%% @link X1 #/docs/knowledge-base-retrieval?section=evidence-coverage
%% @link X2 #/docs/knowledge-base-retrieval?section=safe-answer-decision
%% @link X3 #/docs/knowledge-base-retrieval?section=partial-answer
%% @link X4 #/docs/knowledge-base-retrieval?section=missing-scope-decision
%% @link X5 #/docs/knowledge-base-retrieval?section=request-scope
%% @link X6 #/docs/knowledge-base-retrieval?section=retrieval-fallback
%% @link X7 #/docs/knowledge-base-retrieval?section=fallback-result
%% @link X8 #/docs/knowledge-base-retrieval?section=no-evidence-response
```

## 原子步骤说明

### 问题输入 {#query-input}

接收问题、会话标识、显式知识库和检索模式等参数。

### 滚动摘要 {#rolling-summary}

加载已经压缩的早期对话主题、约束和待办状态。

### 最近消息 {#recent-messages}

加载尚未进入滚动摘要的最近原始消息，保留精确措辞。

### 显式知识库范围 {#explicit-kb-scope}

用户指定知识库时优先使用，并继续执行权限与 ready 状态检查。

### 上下文问题改写 {#contextual-rewrite}

把“它”“上面那个”等依赖前文的问题改写成独立检索文本。

### 检索意图 {#retrieval-intent}

识别语义、关键词、图谱或 Agentic 等检索需求。

### 检索计划 {#retrieval-plan}

确定启用的召回器、候选数量、过滤条件和降级策略。

### 计划分发 {#plan-dispatch}

把同一查询计划并行分发到适用的检索通道。

### 查询向量 {#query-embedding}

使用与入库一致的 Embedding 模型生成问题向量。

### 关键词查询 {#keyword-query}

构造标题、正文、增强关键词等字段的 BM25 查询。

### 图谱查询 {#graph-query}

按实体、关系和路径生成 Neo4j 查询或工具调用计划。

### kNN 召回 {#knn-recall}

在 kh_chunk 的向量字段中查找语义最接近的分片。

### BM25 召回 {#bm25-recall}

根据词频、字段权重和稀有度召回关键词匹配分片。

### 图谱召回 {#graph-recall}

返回与问题实体相关的节点、关系和路径证据。

### 语义候选 {#semantic-candidates}

保留向量相似度、分片内容、文档关联和权限字段。

### 关键词候选 {#keyword-candidates}

保留 BM25 分数、命中字段和高亮片段。

### 关系候选 {#relation-candidates}

保留图节点、路径、来源文档和可追溯关系。

### 候选合并 {#candidate-merge}

把不同通道的结果映射为统一候选结构。

### 权限过滤 {#permission-filter}

删除当前用户无权访问的知识库、文档和分片。

### 状态过滤 {#status-filter}

只保留可检索状态的知识库和文档，排除处理中或已删除内容。

### 候选去重 {#candidate-dedup}

按文档、分片和内容指纹消除多路重复结果。

### RRF 融合 {#rrf-fusion}

依据各通道名次而不是直接比较异构原始分数。

### 语义重排 {#semantic-rerank}

向量和 BM25 各召回至少 40 条、图谱召回至少 20 条，完成权限过滤和 RRF 融合后，最多取前 30 个子块调用可视化配置的托管 Rerank API。候选文本由“文档标题 + 章节路径 + 子块正文”组成并先执行敏感信息脱敏，默认精排后返回前 8 条，再补充父块上下文。

精排请求默认超时 2 秒；限流、服务端错误或网络异常最多重试一次，连续失败 3 次熔断 30 秒，并始终回退到 RRF 顺序。相同问题和候选索引版本的精排结果缓存 10 分钟。

上线前应使用 100～300 条人工确认的黄金问题比较启用前后的 `MRR@10`、`NDCG@10`、回答准确率和 P95 延迟。建议把 `MRR@10` 或 `NDCG@10` 相对提升至少 8%，且精排 P95 延迟不超过 1.5 秒作为首期发布门禁；门禁值属于项目目标，应根据真实评估结果调整，不能当作已经取得的收益。

### 上下文预算 {#context-budget}

按 Token 预算选择最有价值的证据，避免提示词超长。

### 证据编号 {#evidence-numbering}

为每条证据生成稳定编号，供回答正文引用。

### 证据元数据 {#evidence-metadata}

整理知识库、文档、页码、标题和分片位置。

### RAG 提示词 {#rag-prompt}

明确回答边界、引用格式和禁止编造的要求。

### 模型回答 {#llm-answer}

LLM 基于问题、会话上下文和检索证据生成回答。

### 回答流输出 {#answer-stream}

通过 SSE 持续发送模型输出，前端逐步渲染。

### 回答引用 {#answer-citations}

校验引用编号并保留证据元数据，用于回答约束、质量评估和审计；文档知识库问答界面仅展示自然语言正文，不展示引用卡片或定位抽屉。

### 回答持久化 {#answer-persistence}

保存问题、回答、引用、检索计划和必要的评估数据。

### 证据覆盖检查 {#evidence-coverage}

综合最高排名、问题要点覆盖和引用完整度判断证据质量。

### 安全回答决策 {#safe-answer-decision}

决定完整回答、部分回答还是拒绝基于不足证据作答。

### 部分回答 {#partial-answer}

只回答证据覆盖的部分，并明确哪些部分无法确认。

### 缺少范围判断 {#missing-scope-decision}

判断低召回是否由知识库未指定或范围过窄导致。

### 请求补充范围 {#request-scope}

提示用户选择知识库、时间、文档类型或业务主题。

### 检索降级 {#retrieval-fallback}

语义检索失败时尝试关键词检索，或按受控策略扩大候选数量。

### 降级结果 {#fallback-result}

重新执行权限、状态和证据充分性检查。

### 无证据响应 {#no-evidence-response}

明确说明没有找到可靠依据，不用模型常识冒充项目证据。

进一步的评分和代码说明见[语义检索与关键词检索](semantic-vector-retrieval.md#vector-search)、[智能问答流程节点详解](ask-sse-nodes.md#rag-answer)。
