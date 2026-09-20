# Neo4j 知识图谱：功能、原理与 Graph RAG

## 代码图谱 {#code-graph}

知识图谱同时支持文档图谱与代码图谱。代码库完成同步后，`CodeGraphSyncService` 从 Postgres 的代码仓库、符号和调用关系索引读取结构，并写入 Neo4j：`CodeRepository` 表示仓库，`CodeFile` 表示文件，`CodeSymbol` 表示类、方法、函数或组件；`CONTAINS_FILE`、`DECLARES`、`CALLS` 分别表达仓库包含文件、文件声明符号和静态调用。

“调用”关系中的 `confidence` 保留 `exact` 或 `inferred`：前者可在同一文件中定位，后者按名称或导入信息推断，因此它不等同于运行时调用链。代码图谱不写入完整源码、SSH 私钥或密码短语，源码片段仍通过代码问答的受控索引按需查看。

图谱页面的“图谱来源”可选“全部图谱”“文档图谱”“代码图谱”；节点管理也会列出代码库、代码文件和代码符号。为了让两类资产在页面上形成统一入口，接口返回图数据时会额外生成“企业智能知识库”虚拟根节点，并用“包含文档”连接文档、用“包含代码库”连接代码库。这些边只用于页面展示，不会写入 Neo4j，也不代表文档和代码已经形成语义关联。删除代码库时会同步清理其 Neo4j 子图。已经在功能上线前导入的代码库，需要在知识管理中重新点击一次“同步”以建立首次代码图谱。

本项目的知识图谱不是独立于知识库之外的一份“关系展示数据”，而是文档构建链路的一个可重建索引：它将文档的页、版面块、章节、分块、实体和关系写入 Neo4j，并把所有实体关系最终回连到可引用的 `Chunk`。因此，图谱既能驱动图谱页面浏览，也能在问答检索中补充“谁负责、属于哪里、上下游、因果、影响范围”等关系型证据。

## 能力总览 {#overview}

| 层 | 对用户的价值 | 项目实现 |
| --- | --- | --- |
| 结构化理解 | 看清文档、页面、章节、表格、图片与正文的归属 | `Document / Page / Block / Asset / Section / Chunk` 图模型 |
| 知识关系 | 从标题、表格和可选 LLM 抽取实体及关系，并保留来源证据 | `Entity / CanonicalEntity / Relation` 与证据回链 |
| Graph RAG | 用实体和关系路径召回证据分块，再交给统一的融合、精排和引用回答链路 | `GraphRetrieverService` 返回 `Chunk` 候选 |

图谱不直接生成最终答案，也不把关系当作无来源的事实。它的输出始终是带有文档、页码、章节、块坐标和原文内容的候选分块；回答模型仍通过统一的 citations 机制引用证据。

## 文档发布后的图谱构建流程 {#build-flow}

```mermaid
flowchart TD
    A["文档发布、更新或删除"] --> B["发布知识图谱构建消息（DocumentPipelinePublisher）"]
    B --> C["通过消息队列传递图谱任务（RabbitMQ）"]
    C --> D["消费图谱构建任务（DocumentPipelineConsumer）"]
    D --> E{"Neo4j 是否已启用且可连接？"}
    E -- "否，配置关闭" --> F["跳过知识图谱同步"]
    E -- "否，暂时不可用" --> G["记录错误并进入重试或失败队列"]
    E -- "是" --> H["回源加载文档、解析产物和分块"]
    H --> I{"相同构建指纹的图谱是否已完整？"}
    I -- "是" --> J["记录已跳过，避免重复构建"]
    I -- "否" --> K["删除该文档旧子图"]
    K --> L["规则抽取：标题实体、表格单元格及关联"]
    L --> M{"是否启用知识图谱模型抽取？"}
    M -- "是" --> N["使用结构化模型批量抽取实体、关系和置信度"]
    M -- "否或失败" --> O["保留规则抽取结果"]
    N --> P["写入图谱节点、关系和证据回链（Neo4j MERGE）"]
    O --> P
    P --> Q["写入图谱构建状态、数量和失败原因"]
    Q --> R["图谱页面浏览和图谱增强问答使用新索引"]

    %% @link A #/docs/neo4j-kg-integration?section=trigger-and-mq "查看发布、更新和删除如何触发"
    %% @link B #/docs/neo4j-kg-integration?section=trigger-and-mq "查看发布者与 outbox 兜底"
    %% @link C #/docs/neo4j-kg-integration?section=trigger-and-mq "查看 KG 队列与重试"
    %% @link D #/docs/neo4j-kg-integration?section=sync-entry "查看 KG 消费入口"
    %% @link E #/docs/neo4j-kg-integration?section=availability "查看 Neo4j 启用和连接边界"
    %% @link F #/docs/neo4j-kg-integration?section=availability "查看关闭图谱时的行为"
    %% @link G #/docs/neo4j-kg-integration?section=availability "查看不可用时的 MQ 重试"
    %% @link H #/docs/neo4j-kg-integration?section=source-artifacts "查看图谱构建的数据来源"
    %% @link I #/docs/neo4j-kg-integration?section=build-fingerprint "查看构建指纹的计算与判定"
    %% @link J #/docs/neo4j-kg-integration?section=build-fingerprint "查看跳过重复构建"
    %% @link K #/docs/neo4j-kg-integration?section=rebuild-delete "查看重建与删除策略"
    %% @link L #/docs/neo4j-kg-integration?section=rule-extraction "查看本地规则抽取"
    %% @link M #/docs/neo4j-kg-integration?section=llm-extraction "查看 LLM 抽取开关"
    %% @link N #/docs/neo4j-kg-integration?section=llm-extraction "查看结构化 LLM 抽取"
    %% @link O #/docs/neo4j-kg-integration?section=llm-extraction "查看 LLM 失败降级"
    %% @link P #/docs/neo4j-kg-integration?section=graph-model "查看图模型和关系写入"
    %% @link Q #/docs/neo4j-kg-integration?section=observability "查看构建状态与排障"
    %% @link R #/docs/neo4j-kg-integration?section=graph-retrieval "查看图谱页面与 Graph RAG"
```

## 业务功能 {#capabilities}

### 图谱可视化与管理

前端知识图谱页面请求 `GET /graph/overview` 和 `GET /graph/nodes`。后端 `GraphViewService` 读取 Neo4j，返回节点、边、统计、热门节点和最近节点；管理员还可以删除单个实体或按文档删除整棵文档子图。

图谱页面面向“观察和排障”：确认某篇已发布文档是否已同步、某个实体与哪些文档或关系相连、某个表格或图片是否还有来源。它不替代知识管理文档区的正文编辑。

### 关系型知识问答

对于“谁负责某系统”“A 属于哪个部门”“X 会影响哪些流程”“A 和 B 的关系是什么”这类问题，单纯的文本相似度通常只能找到包含关键词的段落。Graph RAG 从实体命中出发，沿关系和证据路径找到相关 `Chunk`，再和向量/BM25 结果统一排序。

### 结构化溯源

`Chunk` 不只保存正文，还携带 `headingPath`、`pageNumber`、`pageIndex`、`bbox`、`layoutType`、`buildFingerprint` 等定位信息。关系也有 `evidenceText`、证据块或证据分块，所以图谱关系可以回到具体文档与原文，而不是只有孤立三元组。

## 触发、消息队列与消费入口 {#trigger-and-mq}

文档发布后，主事务不会同步等待 Neo4j 写入。发布者会并行投递 RAG、全文搜索和 KG 三类消息；如果 RabbitMQ 当时不可投递，消息写入 outbox，后台再补投，避免“文档发布成功但构建任务丢失”。

| 事件 | 交换机 / 路由键 | 消息类型 | 消费后的动作 |
| --- | --- | --- |
| 发布或更新 | `kg.extract.exchange` / `kg.extract.by_ids` | `BY_DOC_IDS` | 按 `documentIds` 回源并重建图谱 |
| 删除文档 | `kg.extract.exchange` / `kg.extract.delete` | `DELETE_BY_DOC_IDS` | 删除对应文档子图与孤立规范实体 |
| 消费失败 | retry queue | 原消息 + 重试计数 | 延迟重试，耗尽后进入 failed queue |

`DocumentPipelineConsumer.handleKg()` 只负责读取消息、取得重试次数并交给 `GraphSyncService.handleKgSync()`；图谱构建逻辑不散落在 MQ 代码里。

## 同步入口与构建数据来源 {#sync-entry}

`GraphSyncService.handleKgSync()` 只接受两种内部消息：`BY_DOC_IDS` 和 `DELETE_BY_DOC_IDS`。它逐篇处理文档；批次中有任何文档失败时会汇总失败 ID 后抛错，让 MQ 按既有策略重试。

## 图谱构建的数据来源 {#source-artifacts}

图谱不重新解析上传文件，而是回源读取已持久化的构建产物，并复用 `DocumentBuildService.buildChunksForDocument()`：

| 来源 | 产生的图谱对象 | 用途 |
| --- | --- | --- |
| PostgreSQL 文档元数据 | `Document` | 标题、作者、可见性、发布状态、内容版本 |
| MongoDB 正文与解析元数据 | `Page`、`Block`、`Asset` | 页面、文本/表格/图片/公式块和附件定位 |
| ChunkingService 输出 | `Section`、`Chunk` | 章节路径、原文、token、页码、偏移量；检索和引用的最小证据单元 |
| 标题和表格规则 | `Entity`、`Relation` | 即使不开模型也存在的基础结构知识 |
| 可选 LLM 结构化结果 | `Entity`、`Relation` | 补充自然语言中的业务实体与关系 |

页面与块来自 MinerU 或内置 parser 的 `parseBlocks / parseAssets`；没有这些解析元数据的文档仍会生成 `Document / Section / Chunk`，只是缺少页级和版面级结构。

## 图谱关键英文与字段速查 {#terms}

| 英文 / 字段 | 通俗中文 | 在图谱链路中的准确含义 |
| --- | --- | --- |
| `buildFingerprint` / fingerprint | 构建指纹 | 对“会影响构建结果的输入”计算出的固定摘要，用来判断此次图谱是否已构建过。不是用户指纹，也不是随机 ID。 |
| `buildId` | 一次构建实例 ID | 某一次实际执行的唯一编号。即使输入完全相同，重试或手动重建也会生成新的 `buildId`。 |
| `pipelineRunId` | 一条流水线运行 ID | 将同一次发布触发的 Search、RAG、KG 等异步任务串起来的关联编号，主要用于日志和排障。 |
| `Chunk` | 文档分块 | 可被检索、精排和引用的最小正文证据；Graph RAG 最终也返回 Chunk，而不是直接返回实体。 |
| `Entity` | 实体 | 一篇具体文档中出现的人、部门、系统、标题或表格单元格等概念，并保留它出现的位置。 |
| `CanonicalEntity` | 规范实体 | 把不同文档中的同名同类型 Entity 汇合的跨文档锚点；保留 Entity 后仍能追溯原文。 |
| `Relation` | 关系记录 | “实体 A 与实体 B 有何关系”的一条带类型、置信度和原文证据的记录。 |
| Outbox | 待补投消息箱 | MQ 不可投递时，先把待发送消息落库，后续后台补投，避免异步任务丢失。 |
| retry queue / failed queue | 重试队列 / 失败队列 | 前者延迟重试暂时失败的 KG 任务；超过次数后转入后者，等待人工排查。 |
| Cypher / `MERGE` | Neo4j 查询语言 / 幂等写入 | Cypher 是 Neo4j 的查询语言；`MERGE` 表示“有则匹配、无则创建”，适合重复消息场景。 |
| `skipped` | 已跳过 | 输入没有变化且现有图谱完整，因此不重写图谱；它是正常结果，不是失败。 |

## 幂等、重建与删除 {#idempotency}

每次构建都有 `buildFingerprint`，它代表当前文档内容及构建相关输入。同步前会查询是否已有相同 fingerprint 的成功构建，并核对 Document、Chunk、Block、Asset 数量是否完整：全部满足时记录 `skipped`，不重复写 Neo4j。

这个判断解决 MQ 至少一次投递造成的重复消息，以及发布后用户重复触发重建。它不是“永远不重建”：内容、解析产物或构建输入变化后，fingerprint 变化，仍会进入重建。

### buildFingerprint：构建指纹到底是什么 {#build-fingerprint}

可以把它理解成“本次要写入 Neo4j 的源材料清单的校验码”。系统把下列字段组合成 JSON，再用 `SHA-256` 计算 64 位十六进制摘要：

```text
title + content + parseProvider + parseMeta + parseBlocks + parseAssets
+ summary + categoryId + authorId + teamId + status + tags + isPublic + publishTime
→ SHA-256 → buildFingerprint
```

因此，以下任一变化都会产生新 fingerprint，并触发重新构建：正文变化、标题变化、重新解析后页面/表格/图片结构变化、发布状态或可见性变化、分类/团队/作者/标签变化等。即使 `contentVersion` 因历史数据问题没有递增，只要上述输入不同，fingerprint 仍会不同。

它与几个容易混淆的字段区别如下：

| 字段 | 是否由内容决定 | 是否每次执行都变化 | 用途 |
| --- | --- | --- | --- |
| `buildFingerprint` | 是 | 相同输入不变 | 判断“是否需要重建”、标识哪一版索引 |
| `contentVersion` | 通常随正文版本变化 | 否 | 文档正文版本号；历史或解析变化时可能不足以表达全部差异 |
| `buildId` | 否 | 是 | 标识一次具体执行，方便追踪一次失败、重试或耗时 |
| `pipelineRunId` | 否 | 同一次发布流程保持一致 | 串联发布引发的 RAG、Search、KG 子任务 |

例如：文档 A 的正文和解析结构都未改变，MQ 因网络原因重复投递两次，第二次会发现“相同 fingerprint 已成功且图谱数量完整”，状态记为 `skipped`。如果正文没变但重新解析出了更多 PDF 表格块，`parseBlocks` 已变，fingerprint 也会变，系统会重建图谱，确保页、Block、Chunk 和表格关系同步更新。

## 重建与删除策略 {#rebuild-delete}

需要重建时，系统先删除该 `documentId` 的旧 `Document / Page / Block / Asset / Section / Chunk / Entity / Relation` 子图，再写入新图。写完后还会清理没有任何 `Entity-[:CANONICAL]->CanonicalEntity` 引用的孤立规范实体。

这是一种“删除后全量重建”策略，优点是不会遗留旧 Chunk、旧关系或旧页码；代价是删除和新建是两次写操作，并非跨操作的单一事务。若中间失败，构建状态会标记失败，MQ 重试会重新构建，期间图谱可能暂时缺少该文档的结果。

删除文档时走 `DELETE_BY_DOC_IDS`，同样按文档子图清理；不会删除其他文档仍在引用的 `CanonicalEntity`。

## 图模型与证据关系 {#graph-model}

### 节点

| 节点 | 关键字段 | 含义 |
| --- | --- | --- |
| `Document` | `id`、`status`、`isPublic`、`buildFingerprint` | 一篇知识库文档及其可见性、构建版本 |
| `Page` | `documentId`、`pageIndex`、`pageNumber` | 解析器识别出的页面 |
| `Block` | `type`、`content`、`tableHtml`、`bbox` | 页面内的文本、表格、图片或公式块；表格/图片/公式另有标签 |
| `Asset` | `path`、`url`、`contentType` | 原始解析资源，如提取图片 |
| `Section` | `headingPath`、`heading`、`level` | 文档标题层级 |
| `Chunk` | `content`、`headingPath`、页码、偏移量 | 检索、精排、引用的最小证据单元 |
| `Entity` | `name`、`entityType`、`source`、`confidence` | 当前文档中的实体；来源为 heading/table/llm |
| `CanonicalEntity` | `key`、`name`、`entityType` | 跨文档的规范化实体锚点；用小写名称和类型去重 |
| `Relation` | `relationType`、`confidence`、`evidenceText` | 一次有来源的关系记录，不只是一条无属性边 |

### 关系

```text
(Document)-[:HAS_PAGE]->(Page)-[:HAS_BLOCK]->(Block)-[:HAS_CHUNK]->(Chunk)
(Document)-[:HAS_ASSET]->(Asset)
(Document)-[:HAS_SECTION]->(Section)-[:HAS_CHUNK]->(Chunk)
(Block)-[:USES_ASSET]->(Asset)
(Entity)-[:MENTIONED_IN]->(Block | Chunk)
(Entity)-[:CANONICAL]->(CanonicalEntity)
(Entity)-[:RELATES {type}]->(Entity)
(Entity)-[:HAS_RELATION]->(Relation)-[:TO]->(Entity)
(Relation)-[:EVIDENCED_BY]->(Block | Chunk)
```

同一业务实体在不同文档里会有不同的 `Entity` 节点，以保留各自文档与证据；它们再通过 `CanonicalEntity` 汇合。这样既能做跨文档关联，也不会丢失“这条关系出现在哪篇文档、哪一段原文”的边界。

`Neo4jService` 在启动连接后创建 Document、Chunk、Section、Page、Block、Asset、Entity、Relation 和 CanonicalEntity 的唯一约束及常用索引，保证 `MERGE` 幂等并避免全图扫描。

## 本地规则抽取 {#rule-extraction}

规则抽取始终执行，不依赖 LLM：

1. 对每个有标题的 Chunk，建立 `entityType=section` 的标题实体，来源为 `heading`，默认置信度 `0.9`。
2. 对每个带 `tableHtml` 的表格 Block，逐行读取单元格：第一个单元格作为源实体，其余单元格为目标实体。
3. 对每个源/目标单元格建立 `table_association` 关系，保存整行文本为 `evidenceText`，来源为 `table`，默认置信度 `0.68`。

这种规则并不声称理解自然语言语义，但对组织架构表、联系人表、职责表、产品配置表等强结构化内容稳定且成本低，是 LLM 抽取关闭或失败时的基础能力。

## 可选 LLM 实体关系抽取 {#llm-extraction}

### 启用条件与输入

只有同时满足 `KG_LLM_EXTRACTION_ENABLED=true` 和 `KG_LLM_API_KEY` 已配置时，才创建图谱抽取模型。模型固定 `temperature=0`，按 Chunk 批量调用；每个 Chunk 最多取前 1200 个字符，批大小和最大批次数由配置限制，以控制成本和时延。

系统提示词要求模型只抽取文本证据支持的内容，并通过 JSON Schema 约束输出：

| 字段 | 含义 |
| --- | --- |
| `entities[].name/type/chunkId/confidence` | 实体名称、类型、所在证据 Chunk 和置信度 |
| `relations[].source/target/type` | 关系两端及关系类型 |
| `relations[].evidenceText/chunkId/confidence` | 原文证据、证据 Chunk 和置信度 |

### 写入、归一化与降级

实体名称会规范化空白并限制长度；置信度统一限制到 `0..1`。同一文档内相同“实体类型 + 规范名称”会合并；再通过 `CanonicalEntity` 连接到跨文档规范实体。LLM 关系会保存为 `Relation`，同时建立便于遍历的 `RELATES` 边，并通过 `EVIDENCED_BY` 回链到 Chunk。

单个批次超时、调用异常或结构化输出失败只记录 warning，不会让整个 KG 任务失败；系统保留已经得到的规则结果和其他成功批次结果。这是“规则保底、LLM 增强”的 fail-open 设计，而不是把 LLM 当作唯一事实来源。

## Graph RAG：图谱如何参与问答 {#graph-retrieval}

图谱检索发生在 `needsRetrieval=true` 之后。用户可以显式传入 `mode=graph`，此时检索计划固定为 `graphOnly`；`mode=auto` 默认会交给 Agentic Planner 选择 keyword、semantic、graph 工具组合。关闭 Agentic 默认路由时，本地规则会将“关系、归属、负责人、影响、上下游、路径、原因”等信号优先分派到图谱路径。

```mermaid
flowchart LR
    A["独立问题或检索问题"] --> B{"检索计划是否包含图谱工具？"}
    B -- "否" --> C["仅执行混合检索或其他工具"]
    B -- "是" --> D["提取实体关键词和别名（GraphRetriever）"]
    D --> E["匹配实体名称、规范名称和别名"]
    E --> F["沿实体出现、正向关系和反向关系查找分块"]
    F --> G["校验文档已发布且当前用户可见"]
    G --> H["计算图谱相关度并返回分块候选"]
    H --> I["与向量和关键词候选融合并进行语义精排"]
    I --> J["构造引用并使用原始问题生成回答"]

    %% @link A #/docs/ask-context-memory?section=query-forms "查看独立问题和检索问题"
    %% @link B #/docs/ask-sse-nodes?section=retrieval-plan "查看检索计划选择"
    %% @link C #/docs/ask-sse-nodes?section=retrieve-rerank "查看 Hybrid 检索与精排"
    %% @link D #/docs/neo4j-kg-integration?section=graph-query "查看关键词与别名展开"
    %% @link E #/docs/neo4j-kg-integration?section=graph-query "查看实体匹配"
    %% @link F #/docs/neo4j-kg-integration?section=graph-query "查看三条证据路径"
    %% @link G #/docs/neo4j-kg-integration?section=visibility "查看图谱检索权限边界"
    %% @link H #/docs/neo4j-kg-integration?section=graph-score "查看图谱分数"
    %% @link I #/docs/ask-sse-nodes?section=retrieve-rerank "查看融合与精排"
    %% @link J #/docs/ask-sse-nodes?section=rag-answer "查看引用回答生成"
```

### 图谱查询原理 {#graph-query}

`GraphRetrieverService` 不调用 LLM 做在线实体识别。它将问题标准化后提取中文连续词、英文/数字词、别名和中文 n-gram，去除“什么、哪些、关系、负责”等停用词，最多保留 32 个关键词，降低 Cypher `CONTAINS` 条件的成本。

匹配入口是 `Entity.name`、`Entity.normalizedName` 和可选的 `EntityAlias.name`。命中实体后，查询三条路径：

| 路径 | 找到的证据 |
| --- | --- |
| `Entity-[:MENTIONED_IN]->Chunk` | 实体直接出现过的正文分块 |
| `Entity-[:RELATES]->Entity` + `Relation-[:EVIDENCED_BY]->Chunk` | 以命中实体为关系起点的关系证据 |
| `Entity <-[:RELATES]-Entity` + `Relation-[:EVIDENCED_BY]->Chunk` | 以命中实体为关系终点的反向关系证据 |

最终返回 `RetrievalCandidate`：包括 `chunkId`、原文、文档标题、页码、章节路径、bbox、命中实体、关系类型和来源 `graph`。这使后续 RRF、重排器和 citations 无需为图谱路径另写一套协议。

### 权限边界 {#visibility}

图谱命中后会再次匹配 Chunk 所属的 `Document`，只允许 `status=1` 的已发布文档；此外文档必须 `isPublic=true`，或当前请求的 `userId` 等于文档 `authorId`。未通过该过滤的 Chunk 不会从 Neo4j 返回。

图谱可视化中存在的节点不等于每个用户都能在问答中召回的证据。权限过滤发生在检索查询内，而不是交给回答模型自行判断。

### 图谱分数 {#graph-score}

当前 `graphScore` 是图谱候选内部排序的启发式值：

```text
graphScore = entityMatchScore + pathScore + entity.confidence
```

- `entityMatchScore`：实体名精确命中最高，别名精确命中其次，包含匹配较低。
- `pathScore`：实体直接出现的 Chunk 为 `1.0`；关系路径使用 `Relation.confidence`，没有关系记录时使用保守默认值。
- `entity.confidence`：规则或 LLM 提供的实体置信度，范围为 `0..1`。

它不是“答案正确率”，也不能直接与向量余弦分或 BM25 分相比。不同召回源进入最终候选池后通过 [RRF 融合分数](./scoring-system.md#rrf-score) 和 Cross Encoder 统一处理。

## 图谱页面查询与删除 {#graph-view}

`GraphViewService` 是图谱页面的读模型：`overview()` 返回统计、局部图、热门与最近节点；`listNodes()` 支持关键字、节点类型和分页。页面会把原始 Entity 类型归类为 `knowledge`、`tag` 或 `category`，Document 单独显示为 `document`。

Neo4j 未启用或连接失败时，概览与列表返回空结果而不是让前端报错。删除操作则要求数据库可用：删除文档节点会调用文档子图删除逻辑；删除普通实体会清理相关关系，并清理不再被引用的 CanonicalEntity。

## 配置与可用性边界 {#availability}

### Neo4j 连接

```bash
NEO4J_ENABLED=true
NEO4J_URI=bolt://localhost:7687
NEO4J_CONTAINER_URI=bolt://neo4j:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=<generate-a-unique-password>
NEO4J_DATABASE=neo4j
```

默认 `NEO4J_ENABLED=false`。关闭时，KG consumer 直接跳过，GraphRetriever 返回空候选，其他 Hybrid/RAG 能力仍正常可用。开启但暂时无法连接时，KG 同步抛错并进入 MQ retry；在线图谱召回返回空候选，避免阻断主问答链路；图谱页面返回空图。

### LLM 抽取

```bash
KG_LLM_EXTRACTION_ENABLED=false
KG_LLM_API_KEY=
KG_LLM_BASE_URL=
KG_LLM_MODEL=qwen-plus
KG_LLM_CHUNK_BATCH_SIZE=8
KG_LLM_MAX_BATCHES=20
```

默认关闭。图谱的结构节点、标题实体和表格关系不依赖这些配置；启用后才增加自然语言实体关系抽取成本。

## 构建状态、观测与排障 {#observability}

每篇图谱同步都会在文档构建状态中记录目标 `kg`、动作（构建或删除）、`pipelineRunId`、`buildId`、内容版本、fingerprint、Chunk/Block 数量、重试次数和失败信息。日志还会输出完成时的 pages、blocks、assets、sections、chunks、entities、relations 数量。

排查顺序：

1. 确认文档已发布，并确认 KG 消息已投递或已落 outbox。
2. 查看 `kg` 构建状态是 `success`、`skipped` 还是 `failed`；失败时结合 retry/failed queue 日志。
3. 在 Neo4j Browser 检查 Document 和 Chunk 数量是否与构建产物相符。
4. 图谱能看到但问答没有命中时，检查发布状态、`isPublic`、`authorId` 和问题中的实体名称。
5. LLM 抽取缺失时，先验证规则节点是否存在，再检查 `KG_LLM_*` 配置、结构化输出与 warning 日志。

## 手动验证 {#manual-verification}

启动 Neo4j：

以下 Compose 命令在项目根目录执行：

```bash
docker compose up -d neo4j
```

Neo4j Browser 默认地址为 `http://localhost:7474`，账号和密码使用根目录 `.env` 中的 `NEO4J_USER` / `NEO4J_PASSWORD`。发布一篇含标题、表格或关系描述的文档后，可执行：

```cypher
MATCH (d:Document)-[:HAS_SECTION]->(s:Section)-[:HAS_CHUNK]->(c:Chunk)
RETURN d.title, s.headingPath, count(c) AS chunks
ORDER BY chunks DESC
LIMIT 20;
```

查看实体与可追溯关系证据：

```cypher
MATCH (e:Entity)-[:HAS_RELATION]->(r:Relation)-[:TO]->(target:Entity)
OPTIONAL MATCH (r)-[:EVIDENCED_BY]->(c:Chunk)
RETURN e.name, r.relationType, target.name, r.confidence, r.evidenceText, c.documentTitle
LIMIT 50;
```

## 核心实现 {#source-code}

- `src/graph/neo4j.service.ts`：连接、重连、事务执行、约束和索引初始化。
- `src/graph/graph-sync.service.ts`：文档回源、幂等判断、规则/LLM 抽取、图谱重建与删除。
- `src/graph/graph-view.service.ts`：图谱页面概览、节点列表和删除。
- `src/retrieval/graph-retriever.service.ts`：实体路径检索、权限过滤和 Chunk 候选返回。
- `src/mq/document-pipeline.publisher.ts`、`src/mq/document-pipeline.consumer.ts`：KG 消息投递与消费。
- `src/prompts/graph-extraction.prompt.ts`：LLM 图谱抽取 JSON Schema 与提示词。
