# 项目评分体系详解

本文集中说明 Knowledge Hub 中所有参与相关度排序、置信等级、记忆取舍、文档识别和 RAG 质量评估的分数。每个条目都说明计算位置、公式、输入、取值含义、消费方和使用限制。

## 评分全景 {#overview}

```mermaid
%%{init: {"themeVariables": {"fontSize": "18px"}, "flowchart": {"nodeSpacing": 70, "rankSpacing": 90}}}%%
flowchart TD
    Q["用户问题"] --> V["向量检索<br/>相关度分（Elasticsearch）"]
    Q --> B["关键词检索<br/>相关度分（BM25）"]
    Q --> G["图谱检索<br/>相关度分（Neo4j）"]
    V --> R["多路排名<br/>融合分（RRF）"]
    B --> R
    G --> R
    R --> C["语义精排分<br/>（Cross Encoder）"]
    C --> F["检索候选<br/>最终分"]
    F --> E["证据与<br/>引用"]
    E --> A["回答<br/>置信等级"]
    A --> O["在线观测与<br/>人工反馈"]
    O --> X["离线发布<br/>质量评估"]

    %% @link Q #/docs/scoring-system?section=overview "查看问题进入评分链路的入口"
    %% @link V #/docs/scoring-system?section=vector-score "查看向量相关度分数"
    %% @link B #/docs/scoring-system?section=bm25-score "查看 BM25 分数"
    %% @link G #/docs/scoring-system?section=graph-score "查看图谱相关度分数"
    %% @link R #/docs/scoring-system?section=rrf-score "查看 RRF 融合分数"
    %% @link C #/docs/scoring-system?section=cross-encoder-score "查看 Cross Encoder 分数"
    %% @link F #/docs/scoring-system?section=final-score "查看最终相关度分数"
    %% @link E #/docs/scoring-system?section=evidence-sufficiency "查看证据充分性状态"
    %% @link A #/docs/scoring-system?section=answer-confidence "查看回答置信等级"
    %% @link O #/docs/scoring-system?section=online-trace-scores "查看在线评分"
    %% @link X #/docs/scoring-system?section=offline-evaluation "查看离线评估"
```

评分来源分为四类：

| 来源 | 典型分数 | 谁负责计算 | 能否当作正确概率 |
| --- | --- | --- | --- |
| 检索引擎或模型 | ES `_score`、`crossEncoderScore` | Elasticsearch 或配置的 Rerank API | 不能，只表示当前模型下的相对相关度 |
| 项目公式 | `rrfScore`、`graphScore`、记忆排序分 | Knowledge Hub | 不能，只用于既定候选集排序 |
| 规则等级 | 回答 `confidence`、引用检查 | Knowledge Hub | 不能，是业务状态或通过/失败结果 |
| 评估指标 | `groundedness`、召回率、人工反馈 | 代码、Judge 或人 | 只有在标注集校准后才能解释质量水平 |

> 不同来源的原始分数不在同一量纲中。向量分、BM25 分、图谱分和 RRF 分不能直接横向比较；`0.9` 的精排分也不代表答案有 90% 概率正确。

## 检索评分链路 {#retrieval-scores}

### 向量相关度分数 {#vector-score}

**计算方：** Elasticsearch kNN。

问题先由 `EmbeddingService` 转为向量，随后查询 `kh_chunk.embedding`。索引字段配置为 `dense_vector`，相似度为 `cosine`。项目直接接收 Elasticsearch 命中的 `_score`，没有再次归一化。

```text
query --EmbeddingService--> query_vector
query_vector --ES kNN cosine--> hit._score
```

`k` 是返回条数；`num_candidates=max(topK*8, 80)` 是近似最近邻候选池。候选池越大通常召回越稳，但查询成本也越高。

**用途：** 只决定向量召回列表内部的名次。进入 RRF 后使用的是 `rank`，不是原始 `_score`。

**限制：** 分值会随 embedding 模型、索引数据和 Elasticsearch 相似度定义变化，不能设置一个跨模型通用的“合格阈值”。

**代码：** `src/pipeline/vector-index.service.ts#searchChunksByVector`、`src/retrieval/hybrid-retriever.service.ts#retrieveVector`。

### BM25 相关度分数 {#bm25-score}

**计算方：** Elasticsearch `multi_match`，默认文本相似度为 BM25。

BM25 的核心思想是：查询词在当前文档中越常见、在全库中越稀有，相关度越高；同时通过长度归一化避免长文档仅因词多而占优。概念公式如下：

```text
BM25(q, D) = sum(
  IDF(term) * termFrequencyContribution(term, D, k1, b)
)
```

项目还对字段设置查询权重：

| 字段 | boost |
| --- | ---: |
| `content_ik` / `content` | `5` / `4` |
| `document_title_ik` / `document_title` | `4` / `3` |
| `heading_path_ik` / `heading_path` | `3` / `2` |
| `heading_ik` / `heading` | `3` / `2` |

发票、表格、截图和图片类查询还会按 `layout_type` 增加 `1.2..2.2` 的布局 boost。

**用途：** 只决定 BM25 召回列表内部的名次，之后以排名进入 RRF。

**限制：** `_score` 受语料规模、分词器、字段长度和 boost 影响，不能与向量 `_score` 直接相加或比较。

**代码：** `src/pipeline/vector-index.service.ts#searchChunksByKeyword`。

### 图谱相关度分数 {#graph-score}

**计算方：** `GraphRetrieverService` 中的 Cypher。

```text
graphScore = entityMatchScore + pathScore + entity.confidence
```

| 组成 | 取值规则 |
| --- | --- |
| `entityMatchScore` | 实体名精确命中 `3.0`；别名精确命中 `2.5`；查询包含实体名 `2.0`；其他包含命中 `1.0` |
| `pathScore` | 实体直接出现于 Chunk 为 `1.0`；关系路径使用关系 `confidence`，缺失时正向 `0.75`、反向 `0.70` |
| `entity.confidence` | 图谱写入的实体置信度；缺失按 `0` 参与检索计算 |

结果按 `graphScore` 降序排列，再转换为图谱召回列表中的 `rank`。

**限制：** 这是可解释的业务启发式分，不是图算法概率。实体名越容易被子串命中，越可能获得较高分；最终仍由 RRF 和 Cross Encoder 约束。

**代码：** `src/retrieval/graph-retriever.service.ts#retrieve`。

### RRF 融合分数 {#rrf-score}

**计算方：** `RrfRankerService`。

```text
rrfScore(candidate) = sum(1 / (k + rankInSource))
k = 60
```

同一个 Chunk 如果同时出现在向量、BM25 和图谱列表中，每一路贡献都会累加。例如三路都排第 1 时：

```text
3 * (1 / 61) = 0.04918
```

项目优先用 `chunkId` 去重，其次使用 `documentId + contentHash`，最后使用文档、页码、标题路径和正文前 120 字构造降级键。

**用途：** 避免直接比较三种不同量纲的原始分数，并奖励多路共同命中的候选。

**限制：** `rrfScore` 通常是很小的数，它只在同一次融合候选集中有排序意义，不是概率，也不适合展示成百分比。

**代码：** `src/retrieval/rrf-ranker.service.ts#rank`。

### Cross Encoder 精排分数 {#cross-encoder-score}

**计算方：** “AI 智能问答 → 设置 → 模型配置”中启用的重排模型。推荐使用阿里云百炼 `qwen3-rerank`；项目不再默认启动本地 Reranker Docker 容器。

向量和 BM25 各召回至少 40 条、图谱召回至少 20 条，经权限过滤、去重和 RRF 融合后保留前 30 条。托管模型按 OpenAI-compatible `/reranks` 协议接收候选：

```json
{
  "query": "用户问题",
  "model": "qwen3-rerank",
  "query": "用户问题",
  "documents": ["文档标题 + 章节路径 + 子块正文"],
  "top_n": 30,
  "return_documents": false
}
```

服务兼容 `score` 和 `relevance_score`，写入 `crossEncoderScore`。默认最多处理前 30 条、每批 30 条、单条最多 1200 字符、单次请求超时 2 秒。精排只发送已通过用户权限过滤并经过敏感信息脱敏的候选子块；父块正文会在最终 TopK 确定后才回填。

**用途：** 同时读取问题和候选正文，判断细粒度语义匹配并重新排序。

**可靠性：** 429、5xx 和网络超时最多重试一次；连续失败 3 次后熔断 30 秒。服务关闭、读取配置失败、超时、HTTP 异常或响应无效时保持 RRF 顺序。相同标准化问题、模型、候选 Chunk ID 和构建指纹的分数缓存 10 分钟，索引内容变化后自动形成新缓存键。

**限制：** 分数由具体 reranker 模型定义。更换模型后应重新运行黄金数据集，不能沿用旧模型阈值。

**代码：** `src/retrieval/cross-encoder-reranker.service.ts#rerank`。

### 最终相关度分数 {#final-score}

**计算方：** `RetrievalService`。

```text
finalScore = crossEncoderScore ?? rrfScore ?? 0
```

它不是多项加权平均，而是优先选择精排分；精排分不存在时才回退到 RRF 分。结果按 `finalScore` 降序截取 `topK`，随后复制到 citation 中供调试和前端展示。

**注意：** 若 Rerank API 只返回部分候选的分数，列表中可能同时存在 Cross Encoder 与 RRF 两种量纲。正常响应应覆盖本批全部候选；部分响应应视为降级状态进行监控。

**代码：** `src/retrieval/retrieval.service.ts#finalScore`、`src/retrieval/agentic/agentic-retrieval.service.ts#previewCandidates`。

Smart Search 合并重复结果时会保留同一候选的最大 `finalScore`，但不会重新计算相关度；页面显示时保留两位小数。

### Agentic 证据充分性判断 {#agentic-evidence-judge}

Agentic Judge 输出 `sufficient: boolean`，不是数值分数。当前 `AGENTIC_RAG_JUDGE_LLM_ENABLED` 未显式配置时默认启用 LLM Judge；配置 API Key 后由模型根据问题、工具观察和候选片段做结构化判断。模型缺少 API Key、超时、输出无效或熔断时，再按以下规则依次执行；显式设置该开关为 `false` 也会直接使用规则 Judge：

1. 没有非空候选：`false`。
2. 问题有核心词，但全部候选的标题、标题路径、实体名和正文均未覆盖：`false`。
3. 非空候选数达到 `min(topK, 3)`：`true`。
4. 其他情况：`false`，允许追加一轮检索。

该判断只决定是否继续 Agentic 循环，不删除候选、不参与 `finalScore`，也不代表最终回答正确。

**代码：** `src/retrieval/agentic/agentic-judge.service.ts#ruleJudge`。

## 回答与证据评分

### 回答置信等级 {#answer-confidence}

返回字段是 `confidence: high | medium | low`。当前实现只根据证据不足状态和最终 citation 数量分档：

| 条件 | 返回值 |
| --- | --- |
| `insufficientEvidence=true` 或没有 citation | `low` |
| citation 数量至少 2 条 | `high` |
| citation 数量正好 1 条 | `medium` |
| Direct 通用回答 | 固定 `medium` |

**用途：** 控制前端展示和 QA 人工复核入队。`low`、证据不足或模型供应方异常都会进入 `queued`。

**限制：** 该值表示“证据数量等级”，不是答案正确率。两条不相关引用仍可能得到 `high`；它也没有使用 `finalScore`、引用覆盖率或 `groundedness`。因此不能解释为“高置信回答一定正确”。

**代码：** `src/retrieval/document-ask.service.ts#confidence`、`src/chat/chat.service.ts#initialReviewStatus`。

### 证据充分性状态 {#evidence-sufficiency}

`insufficientEvidence` 是布尔业务结果，不是连续分数。`AnswerContextBuilderService` 会过滤空正文、无关键词命中、超出字符预算的候选，并对年龄类问题检查是否存在年龄、生日或出生年份证据。没有可用证据时返回 `true` 和 `insufficientReason`。

它先影响回答是否拒答，再影响回答置信等级和人工复核队列。

## 图谱抽取置信度 {#graph-confidence}

图谱实体和关系上的 `confidence` 来自两类来源：

| 来源 | 实体默认值 | 关系默认值 |
| --- | ---: | ---: |
| 标题规则实体 | `0.90` | 不适用 |
| 表格规则实体/关系 | 实体 `0.72` | 关系 `0.68` |
| LLM 图谱抽取 | 模型值，缺失时实体 `0.70` | 模型值，缺失时 `0.65` |

所有模型值都会限制到 `0..1`。这些值随后参与 `graphScore`。

**限制：** LLM 返回的 confidence 是模型自报分，默认值是业务先验，均没有经过概率校准。

**代码：** `src/graph/graph-sync.service.ts#extractEntitiesAndRelations`、`src/prompts/graph-extraction.prompt.ts`。

## 记忆评分

### relevance、importance 与 confidence {#memory-signals}

| 字段 | 含义 | 来源 |
| --- | --- | --- |
| `relevance` | 当前问题与某条记忆的查询相关度 | 项目按关键词命中计算；不是持久化字段 |
| `importance` | 该记忆对未来对话的保留价值 | LLM 抽取、规则默认值或用户手工设置 |
| `confidence` | 抽取内容来自用户明确陈述的可信程度 | LLM 抽取、规则默认值或用户手工设置 |

LLM 结果都会限制到 `0..1`。缺失时通常使用 `importance=0.6`、`confidence=0.7`；短时规则抽取中 correction/constraint 的重要度为 `0.9`，其他类型为 `0.75`，置信度为 `0.72`。

长期记忆的明确“记住……”降级规则使用 `importance=0.7`、`confidence=0.65`；管理页面手工新增默认使用 `0.7` 和 `0.9`。

发现重复长期记忆时，项目分别取新旧 importance、confidence 的最大值进行强化，不做平均。管理页面把 `importance >= 0.7` 统计为“高价值记忆”，这只是界面统计阈值，不会反向修改召回公式。

**限制：** importance 和 confidence 都是排序信号，不是客观概率。它们只有结合召回结果、人工修改和后续对话效果才能校准。

### 短时记忆召回分数 {#short-memory-retrieval-score}

短时记忆召回分数解决的是一个排序问题：**当前会话可能有很多条记忆，这一轮应该优先把哪些记忆交给模型？** 分数越高，记忆越靠前；它不是正确率、概率或“达到多少分才合格”。

系统会给当前 session 中每条仍有效的记忆分别打分，主要考虑五件事：

| 考虑因素 | 通俗理解 | 对总分的影响 |
| --- | --- | --- |
| 问题相关度 `relevance` | 用户当前问题中的词，有多少能在记忆正文或关键词中找到 | 权重最大，乘以 `0.35` |
| 重要度 `importance` | 保存这条记忆时，认为它对后续对话有多重要 | 乘以 `0.25` |
| 可信度 `confidence` | 这条记忆是否来自用户清楚、明确的表达 | 乘以 `0.20` |
| 新近度 `recency` | 这条记忆最近是否刚被创建或更新 | 乘以 `0.20` |
| 类型加分 `typeBoost` | 用户纠正和会话约束需要优先遵守 | `correction` 直接加 `0.18`，`constraint` 直接加 `0.12`，其他类型不加分 |

可以把它简单理解为：

```text
总分 = 和当前问题有多相关
     + 这条记忆本身有多重要
     + 这条记忆有多可信
     + 这条记忆有多新
     + 是否属于必须优先遵守的纠正或约束
```

实际计算过程如下：

1. 把当前问题拆成轻量查询词。
2. 检查每个查询词是否出现在记忆的 `content` 或 `keywords` 中，命中越多，问题相关度越高。
3. 读取记忆保存时的 `importance` 和 `confidence`。
4. 根据 `updatedAt` 计算新近度：刚更新约为 `1`；经过半个 TTL 约为 `0.5`；经过一个 TTL 或更久为 `0`。
5. 如果类型是用户纠正或临时约束，再给予固定加分。
6. 按总分从高到低排序，取配置允许的前几条，默认最多 8 条。

精确公式是：

```text
问题相关度 = 命中的查询词数量 / min(查询词数量, 8)
新近度     = max(0, 1 - 距离上次更新的时间 / TTL)

总分 = 问题相关度 * 0.35
     + 重要度     * 0.25
     + 可信度     * 0.20
     + 新近度     * 0.20
     + 类型加分
```

例如，用户问“接下来请用中文回答”，当前有两条记忆：

| 记忆 | 假设的评分信号 | 计算结果 |
| --- | --- | ---: |
| “后续回答统一使用中文”，类型为 `constraint` | 相关度 `0.75`、重要度 `0.9`、可信度 `0.9`、新近度 `1`、类型加分 `0.12` | `0.75×0.35 + 0.9×0.25 + 0.9×0.20 + 1×0.20 + 0.12 ≈ 0.99` |
| “下一步更新接口文档”，类型为 `task` | 相关度 `0`、重要度 `0.75`、可信度 `0.72`、新近度 `1`、无类型加分 | `0×0.35 + 0.75×0.25 + 0.72×0.20 + 1×0.20 ≈ 0.53` |

因此，中文回答约束会排在接口文档待办之前。即使用户只说“继续”而没有命中明显关键词，近期且重要的纠正或约束仍可能靠重要度、可信度、新近度和类型加分进入前几名，这样可以避免模型在后续轮次突然忘记用户刚提出的要求。

需要注意，当前实现没有设置“低于某分就不召回”的最低门槛，而是对所有有效记忆排序后取前 N 条。因此“被召回”只表示它在当前候选中排名靠前，不表示它与问题一定高度相关。

**实现细节：** 分母最多按 8 个查询词计算，但命中词数量没有同步限制。问题被拆出很多词且大量命中时，`relevance` 和总分可能大于 `1`；当前理论总分最高可到 `2.58`。因此界面和日志不能把该分数直接显示成百分比。日常理解时只需比较同一轮中谁的分数更高。

**代码：** `src/memory/short-term-memory.service.ts#retrieveForQuery`。

### 短时记忆淘汰分数 {#short-memory-eviction-score}

当单会话记忆超过 `SHORT_TERM_MEMORY_MAX_ITEMS` 时，Redis Lua 脚本计算：

```text
ageRatio = clamp(age / ttl, 0, 1)
evictionScore = importance * 0.45
              + confidence * 0.25
              + (1 - ageRatio) * 0.30
```

按分数从低到高删除，直到恢复容量上限。该分数不考虑当前查询，因为淘汰发生在写入阶段；它回答的是“长期留在本会话中是否有价值”。

**代码：** `src/memory/short-term-memory.service.ts` 中的 `MUTATE_SCRIPT`。

### 长期记忆召回分数 {#long-memory-retrieval-score}

普通查询的基础分：

```text
baseScore = matchedTerms * 2 + importance + confidence
```

普通问题必须至少命中一个词且 `baseScore >= 1.5`。显式询问“你还记得我的偏好吗”时，先按记忆类型过滤，再计算：

```text
score = baseScore
      + typeBoost
      + importance * 2
      + confidence

typeBoost = 类型明确匹配 ? 3 : 1.5
```

展开后，显式记忆问题中的 importance 和 confidence 会比普通查询拥有更高权重。

**限制：** 当前相关度是字符串包含匹配，不是 embedding 相似度；同义改写可能无法命中。最多先读取最近更新的 300 条有效记忆，再在应用内排序。

**代码：** `src/memory/memory.service.ts#scoreMemory`、`scoreMemories`。

## 文档与图片评分

### 文档分类置信度 {#document-classification-confidence}

文档自动分类先对每个类别计算：

```text
categoryScore = matchedKeywords * 10 + (extensionHit ? 8 : 0)
confidence = categoryScore > 0
  ? min(round(categoryScore / max(categoryScore, 20), 2), 0.98)
  : 0.20
```

因此：命中 1 个关键词通常为 `0.50`；关键词加扩展名为 `0.90`；命中至少 2 个关键词时封顶 `0.98`；完全不命中为 `0.20`。

**限制：** 这是规则强度，不是分类正确率。新增类别或关键词后应使用人工标注文档验证误分类率。

**代码：** `src/document/classification/document-classification.service.ts#classify`。

### 图片识别置信度 {#image-analysis-confidence}

图片整体、表格、键值对和区域的 confidence 由视觉模型返回。项目只负责把数字或数字字符串转换为 number，并限制到 `0..1`：

```text
normalized = clamp(Number(providerConfidence), 0, 1)
```

**限制：** 该值依赖模型供应方的定义。项目没有根据 OCR 字符错误率或人工标注重新计算，也不会把不同视觉模型的分数校准到同一尺度。

**代码：** `src/document/parser/image-parser.service.ts#normalizeConfidence`。

### 说明文档搜索分数 {#docs-search-score}

说明文档模块自身使用轻量搜索规则。查询被空格拆成多个关键词，所有关键词都必须至少命中标题、标签或正文：

```text
每个关键词贡献 = 标题命中 ? 8 : 0
                + 标签命中 ? 4 : 1
```

结果按总分降序。这只影响说明文档左侧搜索结果，不参与智能问答检索。

**代码：** `knowledge-hub-frontend/src/docs/index.js#searchDocumentation`。

## 在线观测评分 {#online-evaluation}

### 自动 Trace Scores {#online-trace-scores}

每次文档问答结束时，项目计算并写入以下 LangFuse Score：

| 名称 | 类型 | 计算方式 |
| --- | --- | --- |
| `ops.latency_ms` | numeric | `Date.now() - startedAt` |
| `ops.used_retrieval` | categorical | plan 是否为 `direct` |
| `ops.retrieval_result_count` | numeric | `retrieval.returned` |
| `behavior.evidence_state` | categorical | `insufficientEvidence` 映射为 sufficient/insufficient |
| `quality.citation_presence` | categorical | 需要引用时 citation 是否存在；Direct/拒答为 not_applicable |
| `quality.citation_index_validity` | categorical | 回答中的 `[n]` 是否全部存在于结构化 citation index |

`ops.*` 是运行指标，`behavior.*` 是行为状态，不能与 `quality.*` 混成一个平均质量分。

**代码：** `src/retrieval/document-ask.service.ts#recordAskScores`。

### 人工反馈评分 {#human-feedback-scores}

| 名称 | 值 | 来源与行为 |
| --- | --- | --- |
| `user.feedback` | positive / negative / cancelled | 用户点赞、点踩或取消；点踩会把 QA 记录加入复核队列 |
| `quality.manual_review` | approved / rejected | 审核人员对 QA 记录的最终复核 |

这些值不是公式计算，而是人工标签。它们是校准回答置信度、评估 Judge 和检索阈值时最重要的基准数据。

**代码：** `src/chat/chat.service.ts#submitQaFeedback`、`reviewQaRecord`。

## 离线发布评估 {#offline-evaluation}

这里说明每个指标的计算规则；要实际准备环境、编写黄金集、运行命令并处理失败，请按[RAG 评估手把手教程](./rag-evaluation-tutorial.md#overview)执行。

`pnpm eval:run` 从 LangFuse Dataset 运行端到端问答实验。每个指标先逐样本计算，再对全部有效值取算术平均，并与环境变量阈值比较；任一均值低于阈值时进程非零退出。

### answer_term_recall {#answer-term-recall}

```text
answer_term_recall = 答案命中的期望关键词数 / 期望关键词总数
```

没有配置 `answerTerms` 时返回 `1`。默认发布阈值为 `0.75`。该指标只检查字符串包含，不理解同义表达。

### retrieval_document_recall {#retrieval-document-recall}

```text
retrieval_document_recall = 实际 citation 命中的期望文档标题数 / 期望文档标题总数
```

标题会转小写并移除空白后精确比较。没有配置期望标题时返回 `1`，默认阈值 `0.70`。

### retrieval_mrr_at_10 {#retrieval-mrr-at-10}

```text
retrieval_mrr_at_10 = 1 / 前 10 条 citation 中首个期望文档的名次
```

例如首条即为相关文档时得 `1`，第 2 条才命中时得 `0.5`，前 10 条均未命中时得 `0`。没有配置期望标题时返回 `1`，默认阈值 `0.70`。它主要判断最先呈现给模型的证据是否足够靠前。

### retrieval_ndcg_at_10 {#retrieval-ndcg-at-10}

前 10 条 citation 按“是否属于期望文档”计算二元相关性，并按排名位置进行对数折损，再除以理想排序下的 DCG。重复引用同一个期望文档不会重复得分。没有配置期望标题时返回 `1`，默认阈值 `0.75`。它同时关注多个相关文档是否整体排在前面。

### refusal_accuracy {#refusal-accuracy}

```text
refusal_accuracy = (insufficientEvidence == expected.refusal) ? 1 : 0
```

它同时检查“该拒绝时拒绝”和“有证据时不要误拒绝”。默认阈值为 `1.00`。

### citation_index_validity {#citation-index-validity}

非 Direct、非拒答样本必须至少包含一个 `[n]`，且每个编号都存在于 citations；Direct 或拒答样本必须没有 `[n]`。满足返回 `1`，否则 `0`，默认阈值 `0.95`。

**代码：** `src/evaluation/evaluation-metrics.service.ts`、`scripts/evaluation-utils.js`。

## LLM Judge 语义评分 {#semantic-judge-scores}

配置 `EVAL_JUDGE_*` 或复用 `ANSWER_LLM_*` 后，Judge 以问题、参考答案、期望拒答、实际答案和 citation 正文为输入，温度为 0，一次返回四个 `0..1` 分数。项目仅执行数值转换和 `clamp(0, 1)`。

### answer_correctness {#answer-correctness}

判断实际回答与参考答案在事实和结论上是否一致。默认发布阈值 `0.70`。

### context_relevance {#context-relevance}

判断提供给回答的 citation 证据是否与问题相关。默认发布阈值 `0.70`。

### groundedness {#groundedness}

判断回答中的主张是否能由提供的证据支持，重点发现无依据扩写或幻觉。默认发布阈值 `0.75`。

### citation_correctness {#citation-correctness}

判断引用内容是否真正支持回答，而不只是检查 `[n]` 编号存在。默认发布阈值 `0.75`。

**限制：** 四项分数都来自同一次自定义 Judge 提示词，会受 Judge 模型、提示词和输入截断影响。生产发布评估应优先使用不同于回答模型的 Judge，并定期与人工复核结果比较一致性。

**代码：** `scripts/run-rag-evaluation.js#createSemanticJudge`。

## LangFuse 的计算边界 {#langfuse-score-boundary}

当前项目中 LangFuse 承担 Trace、Dataset、Experiment 和 Score 存储：

```text
Knowledge Hub / Elasticsearch / Rerank API / Judge / 人工
                     |
                     | 先计算或产生结果
                     v
               LangFuse Score
```

调用 `scoreActiveTrace()` 或 `scoreTrace()` 只是把已有值写入 LangFuse，不会让 LangFuse 重新计算。离线实验由 LangFuse 编排，但确定性指标和语义 Judge 仍在 `scripts/run-rag-evaluation.js` 中执行。

## 排查评分问题 {#troubleshooting}

| 现象 | 首先检查 |
| --- | --- |
| 向量结果异常 | embedding 模型和维度、ES 索引是否重建、`num_candidates` |
| 关键词排序异常 | IK 分词、字段 boost、查询词、文档长度 |
| 多路都命中但排名低 | 各召回源 rank、Chunk 去重键、RRF 候选窗口 |
| 精排前后差异过大 | reranker 模型、截断长度、API 是否完整返回所有候选、缓存是否命中旧索引版本 |
| `confidence=high` 但答案错误 | citation 数量规则、证据相关性、groundedness、人工反馈 |
| 记忆召回不符合预期 | 关键词拆分、importance/confidence、类型加成、更新时间和 TTL |
| 离线评估波动 | Judge 模型/提示词版本、黄金集变化、是否使用同一个回答模型做 Judge |

调试时应保留各阶段原始分数和 rank，不要只观察 `finalScore`；发布决策应同时看确定性指标、语义指标和人工反馈。
