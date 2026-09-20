# 语义检索与关键词检索：原理、实现与边界

## 先说结论 {#overview}

在本项目中，**语义检索**和**关键词检索**是两条互补的召回路径：前者按“意思是否接近”找内容，后者按“词是否命中、词有多稀有”找内容。它们共享 Elasticsearch `kh_chunk` 索引和同一套权限过滤，但查询方法、适用问题和原始分数含义不同。

换句话说：

```text
“员工出差住酒店最多能报多少？”
        ├─ 语义检索：找“差旅住宿标准”等意思相近的内容
        │  问题 → Embedding 向量 → ES cosine kNN → 候选 Chunk
        └─ 关键词检索：找“住宿、报销、上限”等实际出现的词
           问题 → ES multi_match / BM25 → 候选 Chunk
```

语义检索的底层技术是**向量检索**：`semantic_search` 调用 `EmbeddingService`，再由 `kh_chunk.embedding` 的 `dense_vector` kNN 查询召回。关键词检索的底层技术是 Elasticsearch 默认的 **BM25**：`keyword_search` 在正文、标题和标题路径等文本字段执行 `multi_match`。项目当前没有单独调用 Milvus。

## 语义检索与关键词检索的区别 {#concepts}

| 维度 | 语义检索（Semantic Search） | 关键词检索（Keyword Search / BM25） |
| --- | --- | --- |
| 关注点 | 用户问题和资料“意思是否接近” | 查询中的词是否在资料中出现，以及其匹配强度 |
| 输入 | 自然语言问题，如“酒店上限是多少” | 原始或改写后的查询字符串 |
| 在本项目中的工具入口 | Agentic 的 `semantic_search` | Agentic 的 `keyword_search` |
| 服务入口 | `retrieveSemantic()` → `retrieveVector()` | `retrieveKeyword()` → `retrieveBm25()` |
| 底层实现 | `EmbeddingService` + ES `dense_vector` cosine kNN | ES `multi_match`，默认文本相关度为 BM25 |
| 更擅长 | 同义改写、口语表达、指代补全后的概念查询 | 精确人名、编号、制度名、字段名、代码符号和表格关键词 |
| 易遗漏 | 文档只出现精确编号、缩写或罕见专名时 | 用户换词、近义表达或没有复用文档原词时 |
| 原始 `_score` | 仅表示向量路径内的相似度顺序 | 仅表示 BM25 路径内的词项相关度顺序 |

因此，向量检索是语义检索的实现媒介，而关键词检索是一条独立的 BM25 路径。两路结果不能直接比较原始分数，而是转换为各自的源内 `rank`，通过 [RRF 融合](./scoring-system.md#rrf-score) 后再精排。

## 构建入库：先区分两个 Elasticsearch 索引 {#build-targets}

“关键词构建入库”在项目中有两个容易混淆的含义。它们都使用 Elasticsearch，但服务对象不同：

| 构建目标 | ES 索引与一条记录代表什么 | 使用者 | 是否生成 embedding |
| --- | --- | --- | --- |
| RAG Chunk 索引 | `kh_chunk`；一条记录是一个可引用 Chunk | `semantic_search` 和 `keyword_search`，即问答的语义/BM25 召回 | 是；同一 Chunk 同时写入文本字段与 `embedding` |
| 文档级搜索索引 | `kh_document`；一条记录是一整篇文档 | 页面或接口的文档级全文搜索 | 否；只写标题、摘要、完整正文、标签等文本/元数据 |

因此，**问答中的关键词检索不是查询 `kh_document`，而是查询 `kh_chunk`**。所谓“语义构建”和“RAG 关键词构建”是同一次 RAG 构建的两种索引产物：前者准备 `dense_vector`，后者准备可供 BM25 使用的倒排文本字段。`kh_document` 则是另一条独立的文档级搜索构建目标。

## 语义构建入库：Chunk → embedding → kh_chunk {#indexing-flow}

```mermaid
flowchart TD
    A["文档发布或重新发布"] --> B["投递检索索引构建消息（RAG reindex）"]
    B --> C["索引编排器回源加载完整文档（PipelineOrchestrator）"]
    C --> D{"相同构建指纹是否已完成索引？"}
    D -- "是" --> E["记录已跳过，不重复写入"]
    D -- "否" --> F["删除该文档旧的分块索引"]
    F --> G["按标题、段落和版面块切分文本分块"]
    G --> H["保留正文、标题、标题路径、权限与版面元数据"]
    H --> I["批量调用向量模型生成文本向量"]
    I --> J["将向量写入对应文本分块"]
    J --> K["批量写入 Elasticsearch 分块索引"]
    K --> L["同时建立向量索引和文本倒排索引"]
    L --> M["标记 RAG 构建成功，可进行语义和关键词召回"]
    I -. "模型调用失败" .-> N["标记 RAG 构建失败并重试消息"]
    K -. "ES 写入失败" .-> N

    %% @link A #/docs/upload-parse-flow?section=document-persistence "查看文档创建和发布前的数据来源"
    %% @link B #/docs/neo4j-kg-integration?section=trigger-and-mq "查看异步消息、outbox 与重试机制"
    %% @link C #/docs/semantic-vector-retrieval?section=index-lifecycle "查看 RAG 索引构建入口"
    %% @link D #/docs/semantic-vector-retrieval?section=build-fingerprint "查看构建指纹的去重判断"
    %% @link E #/docs/semantic-vector-retrieval?section=build-fingerprint "查看 skipped 的含义"
    %% @link F #/docs/semantic-vector-retrieval?section=index-lifecycle "查看旧索引删除与重建"
    %% @link G #/docs/semantic-vector-retrieval?section=chunk-input "查看 Chunk 如何成为索引单元"
    %% @link H #/docs/semantic-vector-retrieval?section=chunk-input "查看 Chunk 的文本与元数据"
    %% @link I #/docs/semantic-vector-retrieval?section=embedding "查看文本向量化"
    %% @link J #/docs/semantic-vector-retrieval?section=vector-index "查看 embedding 如何写入 Chunk"
    %% @link K #/docs/semantic-vector-retrieval?section=chunk-bulk-write "查看 bulk 写入动作"
    %% @link L #/docs/semantic-vector-retrieval?section=shared-index "查看 ES 如何建立两类索引结构"
    %% @link M #/docs/semantic-vector-retrieval?section=build-status "查看 rag 构建状态与可检索条件"
    %% @link N #/docs/semantic-vector-retrieval?section=fallback "查看索引失败与 MQ 重试"
```

### Chunk：为什么不是整篇文档一个向量 {#chunk-input}

长文档会先被分成 Chunk，每个 Chunk 才是 embedding、检索、精排与引用的最小单元。这样做有三个原因：

1. 一篇文档通常同时包含多个主题，整篇只有一个向量会把语义混在一起。
2. 回答需要引用能直接支持结论的一小段原文，而不是笼统引用整篇文档。
3. Chunk 保留 `headingPath`、页码、`bbox`、版面类型、文档可见性、内容哈希和构建指纹，便于过滤、定位与排障。

分块逻辑会利用 Markdown 标题、段落以及 parser/MinerU 提供的页面和 Block 信息；因此重新解析出表格、图片 OCR 或新的版面结构时，即使正文版本号没有变化，也可能需要重新建立索引。

### Embedding：把文本变成语义坐标 {#embedding}

`EmbeddingService` 使用 LangChain 的 `OpenAIEmbeddings` 调用配置的 embedding 模型。它不生成回答文本，而是把每段文本输出为固定维度的浮点数组；语义相近的文本在这个高维空间中会更靠近。

| 配置 | 作用 |
| --- | --- |
| `EMBEDDING_API_KEY` | 调用 embedding 模型所需密钥；缺失时无法向量化 |
| `EMBEDDING_BASE_URL` | OpenAI 兼容 embedding 服务地址 |
| `EMBEDDING_MODEL` | embedding 模型名称 |
| `EMBEDDING_DIMENSION` | 向量维度，必须与 ES `dense_vector.dims` 一致 |
| `EMBEDDING_BATCH_SIZE` | 批量请求大小；当前实现会限制到不超过 10 |

索引阶段调用 `embedBatch(chunks.map(chunk => chunk.content))`。查询阶段调用 `embed(query)`；二者必须使用同一模型和维度，否则“距离”没有可比性，ES kNN 也会因维度不匹配失败。

### Elasticsearch 共同索引：向量字段与文本字段 {#shared-index}

向量写入 Elasticsearch 索引 `kh_chunk`。每个文档以 `chunk_id` 为 `_id` bulk 写入，核心 mapping 如下：

```text
embedding: {
  type: dense_vector,
  dims: EMBEDDING_DIMENSION,
  index: true,
  similarity: cosine
}
```

同一条索引记录还保存正文、标题、章节路径、页码、版面信息、`doc_status`、`is_public`、`author_id`、`build_fingerprint` 等字段。所以 ES 不只是“存一个向量”，还会对 `content`、`document_title`、`heading_path` 和 `heading` 等文本字段建立倒排索引，供 BM25 关键词检索使用；两条路径共享权限过滤和证据定位数据。

### 向量字段：语义检索使用的索引 {#vector-index}

`embedding` 是语义检索读取的向量字段；上述 `dense_vector` mapping 决定了它的维度、是否建立近似近邻索引及相似度算法。关键词检索不读取该字段，也不会调用 embedding 模型。

### RAG 关键词构建：同一次写入建立文本倒排索引 {#rag-keyword-build}

`VectorIndexService.buildDocMap(chunk)` 会把同一个 Chunk 的文本复制到两类字段：

```text
document_title     → document_title_ik
content            → content_ik
heading            → heading_ik
heading_path       → heading_path_ik
```

其中带 `_ik` 的字段是 `text` 类型，建库时使用 `ik_max_word` 分词，查询时使用 `ik_smart` 分词；不带 `_ik` 的字段则保留原始 `text` 或 `keyword` 形式，补足精确字面匹配。调用 `indexChunks(chunks)` 后，ES 会根据 mapping 自动建立这些字段的倒排索引；项目代码不会先手工“提取关键词列表”再写入，也不需要 LLM。

这也是为什么 RAG 的语义构建失败时，当前实现不会留下可供 `keyword_search` 使用的新版 Chunk：`indexChunks()` 位于 `embedBatch()` 成功之后。两类数据随同一 Chunk bulk 写入，构建状态共同记录为 `target=rag`。

### RAG Chunk 的 bulk 写入与构建状态 {#chunk-bulk-write}

`indexChunks()` 以 `chunk_id` 作为 ES `_id`，一次 bulk 请求交替发送 `index` 操作和 Chunk 文档；写入使用 `refresh: true`，只有没有任何 item 失败时才返回成功。写入失败会抛错，由编排器把这次 `target=rag` 构建状态标记为 `failed`，消息队列可重试。

### RAG 构建状态：何时可供问答召回 {#build-status}

只有分块、embedding 和 `kh_chunk` bulk 写入全部成功后，编排器才写入 `target=rag` 的 `success` 状态，记录 Chunk 数量、`buildId`、`pipelineRunId` 与 `buildFingerprint`。这个状态与 ES 中同 fingerprint 的 Chunk 数量一起用于下一次构建的幂等跳过判断；它不是单独的“向量成功”或“关键词成功”状态。

## 文档级关键词构建入库：完整正文 → kh_document {#keyword-indexing-flow}

除了供问答引用的 `kh_chunk`，项目还维护独立的 `kh_document` 文档级全文索引。它用于页面/接口的整篇文档搜索：一篇文档只写一条记录，不分 Chunk，也不生成 embedding。不要把它与 Agentic `keyword_search` 混为一谈。

```mermaid
flowchart TD
    A["收到文档级搜索索引消息"] --> B["索引编排器回源加载完整文档"]
    B --> C["计算构建指纹并创建文档索引状态"]
    C --> D{"是否启用文档级搜索索引？"}
    D -- "否" --> E["状态标记为已跳过"]
    D -- "是" --> F{"相同指纹是否成功且文档已存在？"}
    F -- "是" --> G["状态标记为已跳过，不重复写入"]
    F -- "否" --> H["组装标题、摘要、完整正文、标签、权限和构建元数据"]
    H --> I["确保文档级索引映射存在"]
    I --> J["写入或更新文档索引，文档 ID 作为主键"]
    J --> K["为正文文本字段建立倒排索引"]
    K --> L["状态标记成功，可进行文档级关键词搜索"]
    I -. "连接或建索引失败" .-> M["状态标记失败并重试消息"]
    J -. "写入失败" .-> M

    %% @link A #/docs/neo4j-kg-integration?section=trigger-and-mq "查看消息触发与重试机制"
    %% @link B #/docs/semantic-vector-retrieval?section=search-document-build "查看文档级搜索构建入口"
    %% @link C #/docs/semantic-vector-retrieval?section=search-idempotency "查看 target=search 的幂等判断"
    %% @link D #/docs/semantic-vector-retrieval?section=search-enabled "查看搜索索引启用条件"
    %% @link E #/docs/semantic-vector-retrieval?section=search-enabled "查看 skipped 的含义"
    %% @link F #/docs/semantic-vector-retrieval?section=search-idempotency "查看 fingerprint 与 ES 存在性检查"
    %% @link G #/docs/semantic-vector-retrieval?section=search-idempotency "查看不重复写入的条件"
    %% @link H #/docs/semantic-vector-retrieval?section=search-document-build "查看 kh_document 的写入字段"
    %% @link I #/docs/semantic-vector-retrieval?section=search-mapping "查看 kh_document mapping"
    %% @link J #/docs/semantic-vector-retrieval?section=search-write "查看 document upsert"
    %% @link K #/docs/semantic-vector-retrieval?section=search-mapping "查看 text 字段的倒排索引"
    %% @link L #/docs/semantic-vector-retrieval?section=search-status "查看 search 构建成功状态"
    %% @link M #/docs/semantic-vector-retrieval?section=search-status "查看失败与重试"
```

### 文档级搜索构建入口与写入数据 {#search-document-build}

`PipelineOrchestrator.indexSearchDocument()` 为这条链路创建 `target=search` 构建状态，再调用 `buildSearchIndexData()`。写入数据来自 Mongo 中的完整解析正文，而不是前端展示快照，主要包括 `id`、`title`、`summary`、`content`、`tags`、`status`、`isPublic`、`authorId`、`contentVersion`、`buildId` 与 `buildFingerprint`。

### searchIndex 启用与幂等规则 {#search-enabled}

当 `searchIndex.enabled=false` 时，编排器直接把本次 `target=search` 状态记为 `skipped`，原因是“Elasticsearch 搜索索引已禁用”。启用时才继续连接 ES 和写入；这项配置与 RAG 的 `vectorIndex.enabled` 独立。

### target=search 的幂等判断 {#search-idempotency}

构建器同时确认两件事才跳过：构建状态中存在同一文档、`target=search`、相同 `buildFingerprint` 的成功记录；并且 `kh_document` 中仍存在同一 `id` 与 fingerprint 的文档。任一条件不满足，就会重新执行 upsert。

### kh_document mapping 与写入 {#search-mapping}

`kh_document` 的一条记录对应一篇文档。`title`、`summary`、`content` 映射为 `text`，`tags`、`id`、构建追踪字段等映射为 `keyword` 或其他元数据类型。ES 会在写入时为 `text` 字段建立倒排索引，使整篇文档能够按词进行全文查找；它没有 `embedding`、`dense_vector` 或 Chunk 页码定位数据。

### document upsert、状态与失败处理 {#search-write}

`SearchIndexService.indexDocument()` 使用 `es.index({ index: 'kh_document', id: documentId, document, refresh: true })`。相同 `id` 会覆盖为最新内容而不是新增重复记录。

### 文档级搜索构建状态与失败重试 {#search-status}

写入成功后编排器把 `target=search` 标记为 `success`；连接、mapping 或写入异常会标记 `failed` 并向上抛出，让 MQ 重试机制接手。

## 用户问题如何走语义检索和关键词检索 {#query-flow}

```mermaid
flowchart LR
    A["用户原始问题"] --> B["独立问题或检索问题（retrievalQuery）"]
    B --> C{"检索计划"}
    C -- "语义检索" --> D["调用向量模型生成问题向量"]
    D --> E["得到问题向量"]
    E --> F["执行向量相似度近邻检索"]
    F --> G["生成近似近邻候选池"]
    C -- "关键词检索" --> H["在文本字段上执行多字段匹配"]
    H --> I["计算 BM25 词项相关度"]
    G --> J["过滤已发布文档和用户可见权限"]
    I --> J
    J --> K["统一候选：来源、分数和来源内排名"]
    K --> L["融合向量、关键词和图谱候选（RRF）"]
    L --> M["使用语义模型重新精排"]
    M --> N["构造引用并生成最终回答"]
    D -. "向量模型不可用" .-> O["跳过语义路径，其他检索路径继续"]
    F -. "ES 不可用" .-> O
    H -. "ES 不可用" .-> O
    O --> L

    %% @link A #/docs/ask-context-memory?section=query-forms "查看用户原始问题"
    %% @link B #/docs/ask-context-memory?section=query-forms "查看独立问题与检索问题的区别"
    %% @link C #/docs/semantic-vector-retrieval?section=tool-routing "查看 hybrid 和 Agentic 工具如何选择"
    %% @link D #/docs/semantic-vector-retrieval?section=embedding "查看查询向量生成"
    %% @link E #/docs/semantic-vector-retrieval?section=vector-search "查看 query_vector 的作用"
    %% @link F #/docs/semantic-vector-retrieval?section=vector-search "查看 ES kNN 检索"
    %% @link G #/docs/semantic-vector-retrieval?section=vector-search "查看 ANN 候选池"
    %% @link H #/docs/semantic-vector-retrieval?section=keyword-search "查看 multi_match 的文本字段"
    %% @link I #/docs/semantic-vector-retrieval?section=keyword-search "查看 BM25 相关度与字段权重"
    %% @link J #/docs/semantic-vector-retrieval?section=permission "查看两条路径共用的权限过滤"
    %% @link K #/docs/semantic-vector-retrieval?section=source-rank "查看 source、score 与源内 rank"
    %% @link L #/docs/scoring-system?section=rrf-score "查看 RRF 融合"
    %% @link M #/docs/scoring-system?section=cross-encoder-score "查看 Cross Encoder 精排"
    %% @link N #/docs/ask-sse-nodes?section=rag-answer "查看引用与 RAG 回答"
    %% @link O #/docs/semantic-vector-retrieval?section=fallback "查看在线检索降级"
```

### 工具路由与检索计划 {#tool-routing}

`RetrievalRouterService` 先根据 `mode`、问题特征和 Agentic 配置决定检索计划：

- `mode=hybrid`：执行向量 + BM25。
- `mode=graph`：只执行图谱检索。
- `mode=agentic`：由 Planner 组合 `semantic_search`、`keyword_search`、`graph_search`。
- `mode=auto`：默认进入 Agentic；关闭 Agentic 默认路由时，再按规则选择 hybrid 或 graph。

`mode=hybrid` 会由 `HybridRetrieverService.retrieve()` 用 `Promise.allSettled()` **并行**运行向量和 BM25。Agentic 模式则由 Planner 单独规划工具：`semantic_search` 调用 `retrieveSemantic()`，最终落到向量路径；`keyword_search` 调用 `retrieveKeyword()`，最终落到 BM25 路径。工具名强调检索目的，服务名体现其具体实现。

### 语义检索执行细节：向量 kNN 路径 {#vector-search}

查询文本经过 embedding 后，`VectorIndexService.searchChunksByVector()` 使用 ES kNN：

```text
field            = embedding
query_vector     = 问题的 embedding
k                = 本轮需要返回的候选数量
num_candidates   = 近似最近邻（ANN）候选池
filter           = 发布状态与权限条件
similarity       = cosine
```

`k` 是最终从该检索源返回的数量；`num_candidates` 是 ES 先在近似最近邻索引中探索的候选池。项目在 Hybrid 路径将它设为 `max(topK × 8, 80)`：池越大通常召回越稳，但查询更慢。外层 `RetrievalService` 还会把最终 `topK` 放大为 `recallK=max(topK × 4, 20)`，为融合和精排留下候选空间；最终接口 `topK` 被限制在 `1..50`。

例如，知识库写的是“差旅住宿标准”，用户问“员工出差住酒店最多能报多少”，两句话没有完整复用相同词，但 embedding 可以把它们映射到相近位置，因而有机会被同一语义路径召回。反过来，`KH-OPS-2026-017`、类名、错误码或产品型号这类精确符号通常更适合关键词检索兜底。

### 关键词检索执行细节：BM25 路径 {#keyword-search}

关键词检索不生成向量，`VectorIndexService.searchChunksByKeyword(query)` 直接对用户查询字符串执行 Elasticsearch `multi_match`：

```text
query    = 去掉首尾空格后的检索问题
type     = best_fields
operator = or
filter   = 发布状态与权限条件
size     = 本轮需要返回的候选数量（k）
```

`best_fields` 表示同一 Chunk 的多个字段中，最匹配的字段会主导该 Chunk 的匹配结果；`operator=or` 表示查询中任一词命中即可成为候选，因此它是“尽量召回，再排序”，而不是要求每个词都出现。

| 查询字段 | boost | 为什么这样设置 |
| --- | ---: | --- |
| `content_ik` | 5 | 分词后的正文，正文事实最重要 |
| `content` | 4 | 原始正文，兼顾未被分词覆盖的内容 |
| `document_title_ik` / `document_title` | 4 / 3 | 制度名、产品名、文件名常出现在标题 |
| `heading_path_ik` / `heading_path` | 3 / 2 | 章节路径能表达范围与主题 |
| `heading_ik` / `heading` | 3 / 2 | 小节标题可提高局部主题命中 |

BM25 会让“在当前 Chunk 中出现得更有代表性、在整个索引中更少见”的查询词获得更高贡献，同时对超长文本进行长度归一化。它不理解同义词本身，所以“住宿上限”和“酒店报销额度”可能无法像语义检索那样自然对应；但当问题包含合同编号、人名、字段名、错误码或确切标题时，字面匹配通常更可靠。

项目还会根据问题触发图文版面 boost：例如包含“发票、金额、税号、订单”等词时，`image-key-values` 最高加权 `2.2`；包含“表格、清单、明细”时，`image-table` 最高加权 `2.2`；包含“截图、报错、按钮”时，`image-ocr-text` 最高加权 `2.0`。这不是第三条检索引擎，而是在 BM25 查询的 `should` 子句中，让更可能含证据的版面 Chunk 排得更靠前。

空白查询、ES 不可用或 ES 客户端不可用时，这条路径返回空列表。它与语义路径一样会保留后续其他召回源继续工作的机会。

### 权限过滤 {#permission}

向量检索不是“先把所有相似内容取回来，再由回答模型判断能否看”。ES kNN 查询内就附带 filter：

1. `doc_status=1`：只允许已发布文档。
2. `is_public=true`：公开文档所有人可见。
3. 非公开文档：只有请求 `userId` 等于 `author_id` 才可命中。

`teamIds` 已在检索上下文中传递，但当前 ES 向量/BM25 过滤实现尚未把团队字段纳入条件；因此不能误认为当前代码已经按团队授权。历史 Chunk 若缺少 `is_public` 字段也会被过滤，重新发布和重建索引后会写入该字段。

#### 权限过滤全链路

```mermaid
flowchart TD
    PA[用户发起检索或问答请求] --> PB[读取 userId、teamIds、role]
    PB --> PC[RetrievalService 统一用户上下文]
    PC --> PD[根据 mode 选择向量、BM25、图谱路径]
    PD --> PE[ES 向量检索<br/>kNN filter]
    PD --> PF[ES 关键词检索<br/>bool.filter]
    PD --> PG[Neo4j 图谱检索<br/>Cypher WHERE]
    PE --> PH[校验 doc_status = 1]
    PF --> PH
    PG --> PI[校验 Document.status = 1]
    PH --> PJ{ES 文档公开?}
    PJ -- 是 --> PK[保留 ES 候选]
    PJ -- 否 --> PL{ES author_id = userId?}
    PL -- 是 --> PK
    PL -- 否 --> PM[过滤 ES 候选]
    PI --> PN{Neo4j 文档公开?}
    PN -- 是 --> PO[保留图谱候选]
    PN -- 否 --> PP{Neo4j authorId = userId?}
    PP -- 是 --> PO
    PP -- 否 --> PM
    PK --> PQ[统一候选并执行 RRF/精排]
    PO --> PQ
    PM --> PR[不进入回答上下文和引用]
    PQ --> PS[构造 RAG 上下文并生成回答]
    PB -. teamIds / role 当前仅传递 .-> PT[当前版本不参与文档权限判断]
    PU[文档权限或状态变化] --> PV[更新 buildFingerprint 并投递重建/删除消息]
    PV --> PW[同步 ES 与 Neo4j 的状态和权限字段]
    PW --> PE
    PW --> PF
    PW --> PG

    %% @link PA #/docs/semantic-vector-retrieval?section=permission-request "查看权限请求入口"
    %% @link PB #/docs/semantic-vector-retrieval?section=permission-context "查看用户权限上下文"
    %% @link PC #/docs/semantic-vector-retrieval?section=permission-context "查看用户上下文归一化"
    %% @link PD #/docs/semantic-vector-retrieval?section=tool-routing "查看检索路径选择"
    %% @link PE #/docs/semantic-vector-retrieval?section=permission-es-vector "查看 ES 向量权限过滤"
    %% @link PF #/docs/semantic-vector-retrieval?section=permission-es-keyword "查看 ES 关键词权限过滤"
    %% @link PG #/docs/semantic-vector-retrieval?section=permission-neo4j "查看 Neo4j 权限过滤"
    %% @link PH #/docs/semantic-vector-retrieval?section=permission-es-status "查看 ES 发布状态过滤"
    %% @link PI #/docs/semantic-vector-retrieval?section=permission-neo4j-status "查看 Neo4j 发布状态过滤"
    %% @link PJ #/docs/semantic-vector-retrieval?section=permission-es-public "查看 ES 公开性判断"
    %% @link PK #/docs/semantic-vector-retrieval?section=permission-allowed "查看允许召回的候选"
    %% @link PL #/docs/semantic-vector-retrieval?section=permission-es-author "查看 ES 作者权限判断"
    %% @link PM #/docs/semantic-vector-retrieval?section=permission-denied "查看无权限候选过滤"
    %% @link PN #/docs/semantic-vector-retrieval?section=permission-neo4j-public "查看 Neo4j 公开性判断"
    %% @link PO #/docs/semantic-vector-retrieval?section=permission-graph-allowed "查看允许召回的图谱候选"
    %% @link PP #/docs/semantic-vector-retrieval?section=permission-neo4j-author "查看 Neo4j 作者权限判断"
    %% @link PQ #/docs/semantic-vector-retrieval?section=permission-rank "查看权限过滤后的融合精排"
    %% @link PR #/docs/semantic-vector-retrieval?section=permission-denied "查看无权限内容处理"
    %% @link PS #/docs/semantic-vector-retrieval?section=permission-answer "查看回答上下文权限边界"
    %% @link PT #/docs/semantic-vector-retrieval?section=permission-limit "查看团队和角色权限边界"
    %% @link PU #/docs/semantic-vector-retrieval?section=permission-change "查看权限变更触发条件"
    %% @link PV #/docs/semantic-vector-retrieval?section=permission-change "查看权限变更后的消息管线"
    %% @link PW #/docs/semantic-vector-retrieval?section=permission-index "查看索引权限字段同步"
```

#### 节点说明：请求与用户上下文

##### P1. 用户发起检索或问答请求 {#permission-request}

请求可以来自文档搜索接口，也可以来自 SSE 问答接口。请求中除问题和 `topK` 外，还可以携带 `userId`、`teamIds` 和 `role`。权限字段必须随本轮请求一起传递，不能在召回后再由模型猜测用户是否有权限。

##### P2. 读取用户权限上下文 {#permission-context}

`RetrievalService.toUserContext()` 将接口 DTO 统一转换为 `RetrievalUserContext`，对用户 ID、团队 ID 列表和角色做统一收口。后续所有检索器都使用这份上下文，避免不同检索路径出现权限口径不一致。

##### P3. 选择检索路径

`mode=hybrid` 会并行执行向量和 BM25；图谱模式或 Agentic Planner 也可能额外调用 Graph Retriever。无论使用哪条路径，都必须在数据源查询阶段执行权限过滤。

#### 节点说明：ES 权限过滤

##### P4. ES 向量检索 {#permission-es-vector}

向量召回在 ES kNN 查询的 `filter` 中传入权限条件。过滤发生在近似近邻候选生成过程中，未经授权的文档不会占用向量候选名额。

##### P5. ES 关键词检索 {#permission-es-keyword}

BM25 关键词召回在 `bool.filter` 中使用同一套权限条件，正文、标题和标题路径的匹配结果只有通过过滤后才会返回。

##### P6. ES 发布状态过滤 {#permission-es-status}

ES 要求 `doc_status=1`，对应项目中的“已发布”状态。草稿、归档或逻辑删除文档即使文本相关度很高，也不会进入候选集。

##### P7. ES 公开性判断 {#permission-es-public}

当 `is_public=true` 时，文档对所有用户可见；当 `is_public=false` 时，还需要继续校验作者身份。

##### P8. ES 作者权限判断 {#permission-es-author}

非公开文档只有在请求的 `userId` 等于索引中的 `author_id` 时才允许召回。未传 `userId` 时，非公开文档不会命中。

##### P9. 保留 ES 候选 {#permission-allowed}

通过状态和可见性判断的 Chunk 才会转换为统一的 `RetrievalCandidate`，进入后续 RRF 融合、Cross Encoder 精排和引用构造。

#### 节点说明：Neo4j 权限过滤

##### P10. Neo4j 图谱检索 {#permission-neo4j}

图谱检索先通过实体、关系和 `MENTIONED_IN` 找到 Chunk，再根据 `chunk.documentId` 回连 `Document` 节点执行权限判断，而不是只保护实体节点。

##### P11. Neo4j 发布状态过滤 {#permission-neo4j-status}

Cypher 查询要求 `Document.status = 1`，确保图谱中历史残留的草稿或已归档文档不会被关系路径召回。

##### P12. Neo4j 公开性判断 {#permission-neo4j-public}

`Document.isPublic=true` 时允许所有用户访问；否则继续校验 `Document.authorId` 与请求 `userId` 是否一致。

##### P13. Neo4j 作者权限判断 {#permission-neo4j-author}

非公开图谱证据只有作者本人可以看到。图谱召回最终返回的是带文档和 Chunk 信息的候选，不会把未经授权的关系摘要直接交给回答模型。

##### P14. 保留图谱候选 {#permission-graph-allowed}

通过 Neo4j 权限条件的 Chunk 会与向量、BM25 候选统一转换，后续使用相同的去重、RRF 和精排流程。

#### 节点说明：回答边界与权限变更

##### P15. 无权限候选过滤 {#permission-denied}

未通过权限判断的 ES 或 Neo4j 结果会直接丢弃，不进入 RRF、不进入 Cross Encoder，也不会出现在最终引用列表中。回答模型无法看到被过滤的正文内容。

##### P16. 权限过滤后的融合精排 {#permission-rank}

RRF 和 Cross Encoder 只处理已经完成权限过滤的候选，因此排序只影响“有权限内容之间的相关性”，不会把无权限内容重新排回来。

##### P17. 回答上下文权限边界 {#permission-answer}

`AnswerContextBuilder` 使用检索结果构造提示词和 citations。由于候选入口已经过滤，回答模型只能基于当前用户有权限的 Chunk 生成答案；如果证据不足，则沿用项目的证据不足降级策略。

##### P18. 团队和角色权限边界 {#permission-limit}

当前版本虽然在 DTO 和检索上下文中保留了 `teamIds`、`role`，但 ES 和 Neo4j 的实际过滤条件尚未使用它们。因此当前权限模型是“已发布 + 公开或作者本人”，不能对外宣称已经支持团队级或角色级 ACL。

##### P19. 权限变更触发条件 {#permission-change}

文档的 `isPublic`、作者、团队、状态等字段发生变化时，会影响 `buildFingerprint` 或发布管线判断，重新投递 RAG、Search 和 KG 构建消息；文档下架或删除时则投递删除消息。

##### P20. 索引权限字段同步 {#permission-index}

索引构建会把 PostgreSQL 中的 `status`、`isPublic`、`authorId`、`teamId` 等字段写入 ES `kh_chunk` 和 Neo4j `Document/Chunk`。这样检索时可以直接过滤，权限变更完成重建后，旧索引不会继续作为有效候选。

### 向量分数、BM25 分数与最终相关度 {#source-rank}

ES kNN 返回的 `_score` 是向量路径内部的相似度排序依据；`multi_match` 返回的 `_score` 是 BM25 路径内部的词项相关度依据。`HybridRetrieverService` 会把二者统一为候选结构，分别标记为 `source=vector` 或 `source=bm25`，并赋予各自的源内 `rank`。它们不能直接相加或比较，因为两个 `_score` 的量纲不同。

后续流程是：按 `chunkId/contentHash` 去重并合并来源 → RRF 按各路排名融合 → Cross Encoder 让“问题 + 候选正文”共同输入精排模型 → 用 `crossEncoderScore`（无精排时用 `rrfScore`）作为 `finalScore`。详细公式参见[评分体系](./scoring-system.md#vector-score)。

## 索引生命周期与构建指纹 {#index-lifecycle}

### buildFingerprint：何时跳过、何时重建 {#build-fingerprint}

文档发布时，RAG 构建会先计算 `buildFingerprint`。如果找到该文档在 `rag/index` 目标上相同 fingerprint 的成功记录，且 ES 中仍存在对应 Chunk，就记录 `skipped`；否则先按 `document_id` 删除旧 `kh_chunk`，再重新分块、向量化和 bulk 写入。

`buildFingerprint` 是对正文、解析块/资源、标题、状态、可见性、标签等输入计算的 SHA-256 摘要；它比单独依赖 `contentVersion` 更严格。详细解释参见[知识图谱中的构建指纹](./neo4j-kg-integration.md#build-fingerprint)。

删除旧块与写入新块不是一个跨操作事务；如果中间失败，构建状态会记录 `failed`，MQ 重试会尝试重新建立索引。在这段时间内，旧内容已经删掉而新索引未完成，语义检索可能暂时没有该文档的命中。

## 降级与异常边界 {#fallback}

| 场景 | 行为 | 对最终问答的影响 |
| --- | --- | --- |
| 未配置 `EMBEDDING_API_KEY` | 向量化抛错，RAG 索引构建失败 | MQ 重试；索引无法建立直到配置修复 |
| embedding 服务超时或异常 | Hybrid 的 vector 分支记录 warning 并返回空列表 | BM25 仍可进入 RRF；Agentic 记录该工具观察为失败 |
| Elasticsearch 不可用 | 语义 kNN 与 BM25 查询都会返回空列表；索引写入抛错 | 在线链路可由图谱等其他召回源继续；构建任务进入重试 |
| 向量维度与 mapping 不一致 | ES 写入或查询失败 | 需要统一 `EMBEDDING_DIMENSION` 与索引 mapping 后重建 |
| Cross Encoder 不可用 | 不重新排序，保留 RRF 顺序 | 有候选和 citations 时仍可回答 |

HybridRetriever 使用 `Promise.allSettled()` 并行运行 vector 与 BM25，故 embedding 路径失败时 BM25 仍可继续；但 ES 整体不可用时这两条路径都会为空。这个 fail-open 只保证“检索链路尽量有结果”，不代表某一路失败时答案质量不受影响。

## 观测与排障 {#observability}

在线检索的 LangFuse Span 包括 `retrieval.hybrid`、`retrieval.rrf_rank`、`retrieval.cross_encoder`；Agentic 还会记录 `retrieval.agentic` 与每轮工具观察。接口的 `data-retrieval` / 检索响应会包含：

```text
vectorHits, bm25Hits, graphHits, rrfCandidates, reranked, returned,
crossEncoderEnabled
```

排查时先确认文档是否已发布且 `rag` 构建成功、`kh_chunk` 是否存在对应 fingerprint 的 Chunk、查询用户是否有权限；再按路径判断：语义检索检查 embedding 配置、维度与 `vectorHits`，关键词检索检查改写后的查询词、分词字段与 `bm25Hits`；最后确认 RRF 或 Cross Encoder 是否把候选排到了 topK 之外。

## 核心实现 {#source-code}

- `src/pipeline/embedding.service.ts`：文档和问题的 embedding 生成。
- `src/pipeline/vector-index.service.ts`：`kh_chunk` mapping、bulk 写入、ES kNN、BM25 与权限 filter。
- `src/pipeline/pipeline.orchestrator.ts`：发布后的 RAG 分块、向量化、索引构建与状态记录。
- `src/retrieval/hybrid-retriever.service.ts`：向量/BM25 并行召回及单路语义工具入口。
- `src/retrieval/retrieval.service.ts`：检索计划执行、RRF、精排和最终候选返回。
- `src/retrieval/agentic/agentic-tool-executor.service.ts`：`semantic_search`、`keyword_search`、`graph_search` 工具映射。
