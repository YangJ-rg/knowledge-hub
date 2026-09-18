# 文档发布与索引构建流程

## 文档发布与索引构建 {#document-publish}

上传解析完成后，文档默认处于 `Draft` 草稿状态，不会进入正式知识检索。用户在文档管理页点击“发布”后，系统先更新文档状态，再异步触发 RAG、全文搜索和知识图谱构建：

```mermaid
flowchart TD
    A[文档管理页点击发布] --> B[校验当前用户是否为上传人]
    B --> C[PUT /documents/:id/publish]
    C --> D[DocumentService.publish]
    D --> E{文档存在且未删除?}
    E -- 否 --> E1[返回 404]
    E -- 是 --> F{状态为 Draft 或 Published?}
    F -- 否 --> F1[返回 400：状态不允许发布]
    F -- 是 --> G[PostgreSQL 更新 status=Published<br/>刷新 publishTime]
    G --> H[按 contentId 从 MongoDB 回源读取正文]
    H --> I[生成 pipelineRunId]
    I --> J[DocumentPipelinePublisher 并行投递任务]

    subgraph MQ[RabbitMQ 异步消息]
      J --> K[RAG_REINDEX<br/>仅携带 documentId]
      J --> L[SEARCH_INDEX<br/>仅携带 documentId]
      J --> M[KG_EXTRACT<br/>仅携带 documentId]
    end

    K --> N{RabbitMQ 投递成功?}
    L --> N
    M --> N
    N -- 是 --> O[进入对应消费队列]
    N -- 否 --> P[写入 PostgreSQL kh_mq_outbox]
    P --> Q[后台定时补投]
    Q --> O

    O --> R{按任务类型处理}
    R --> S[RAG：回源正文<br/>分块 → Embedding → ES kh_chunk]
    R --> T[Search：回源正文<br/>写入 ES kh_document]
    R --> U[KG：回源正文<br/>写入 Neo4j 文档图谱]
    S --> V[发布接口立即返回<br/>索引继续后台构建]
    T --> V
    U --> V

    %% @link A #/docs/document-publish-flow?section=publish-node-a "查看文档管理页发布入口"
    %% @link B #/docs/document-publish-flow?section=publish-node-b "查看发布人校验"
    %% @link C #/docs/document-publish-flow?section=publish-node-c "查看发布接口"
    %% @link D #/docs/document-publish-flow?section=publish-node-d "查看发布服务"
    %% @link E #/docs/document-publish-flow?section=publish-node-e "查看文档存在性校验"
    %% @link E1 #/docs/document-publish-flow?section=publish-node-e1 "查看文档不存在响应"
    %% @link F #/docs/document-publish-flow?section=publish-node-f "查看文档状态校验"
    %% @link F1 #/docs/document-publish-flow?section=publish-node-f1 "查看状态不允许发布响应"
    %% @link G #/docs/document-publish-flow?section=publish-node-g "查看发布状态更新"
    %% @link H #/docs/document-publish-flow?section=publish-node-h "查看 MongoDB 正文回源"
    %% @link I #/docs/document-publish-flow?section=publish-node-i "查看 pipelineRunId"
    %% @link J #/docs/document-publish-flow?section=publish-node-j "查看三路异步投递"
    %% @link K #/docs/document-publish-flow?section=publish-node-k "查看 RAG 向量构建"
    %% @link L #/docs/document-publish-flow?section=publish-node-l "查看全文索引构建"
    %% @link M #/docs/document-publish-flow?section=publish-node-m "查看知识图谱同步"
    %% @link N #/docs/document-publish-flow?section=publish-node-n "查看 RabbitMQ 投递结果"
    %% @link O #/docs/document-publish-flow?section=publish-node-o "查看消息进入队列"
    %% @link P #/docs/document-publish-flow?section=publish-node-p "查看 Outbox 补偿"
    %% @link Q #/docs/document-publish-flow?section=publish-node-q "查看后台补投"
    %% @link R #/docs/document-publish-flow?section=publish-node-r "查看消费者任务分流"
    %% @link S #/docs/document-publish-flow?section=publish-node-s "查看 RAG 消费处理"
    %% @link T #/docs/document-publish-flow?section=publish-node-t "查看 Search 消费处理"
    %% @link U #/docs/document-publish-flow?section=publish-node-u "查看 KG 消费处理"
    %% @link V #/docs/document-publish-flow?section=publish-node-v "查看接口返回时机"
```

## 流程节点逐项说明

### A. 文档管理页点击发布 {#publish-node-a}

**职责：** 用户在文档列表或详情页点击“发布”，前端先确认当前用户确实拥有该文档，再弹出二次确认框。

**输入与输出：** 输入是文档行对象 `row`；确认后发起 `PUT /api/documents/:id/publish`，成功后刷新文档列表，不在前端等待索引完成。

**关键代码：** [DocumentManagementPage.vue:757](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-frontend/src/views/DocumentManagementPage.vue:757) 的 `publishDocument(row)`。

```js
async function publishDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning('只有上传人可以发布该文档');
    return;
  }
  await ElMessageBox.confirm(`确定发布文档「${getOriginalFileName(row)}」吗？`);
  await fetchJson(withUserContextUrl(`/api/documents/${row.id}/publish`), {
    method: 'PUT',
  });
  await refreshDocumentListAfterMutation();
}
```

### B. 校验当前用户是否为上传人 {#publish-node-b}

**职责：** 前端用 `isOwnedByCurrentUser(row)` 做快速校验，非上传人直接提示“只有上传人可以发布”，不会发送发布请求。后端仍会再次校验，前端校验不能替代服务端鉴权。

**关键代码：** [DocumentManagementPage.vue:758](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-frontend/src/views/DocumentManagementPage.vue:758)；服务端最终鉴权在 [document.service.ts:428](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:428) 的 `assertOwner`。

```js
if (!isOwnedByCurrentUser(row)) {
  ElMessage.warning('只有上传人可以发布该文档');
  return;
}
```

### C. `PUT /documents/:id/publish` {#publish-node-c}

**职责：** 发布接口是幂等式“触发发布”入口：草稿首次发布和已发布文档再次发布都走同一个接口，后者用于重建索引。

**输入：** 路径参数 `id` 和查询参数 `userId`；不携带正文，因为发布使用已保存的 `contentId` 回源。

**关键代码：** [document.controller.ts:107](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.controller.ts:107) 的 `@Put(':id/publish') publish(...)`。

```ts
@Put(':id/publish')
publish(@Param('id') id: string, @Query('userId') userId?: string) {
  return this.documentService.publish(id, userId);
}
```

### D. `DocumentService.publish` {#publish-node-d}

**职责：** 串联发布前校验、PostgreSQL 状态更新、MongoDB 正文回源和发布后管线触发。

**处理顺序：** 查询文档 → 校验拥有者 → 校验状态 → 保存 `Published` → 回源正文 → 调用 `triggerPipelineAfterPublish` → 返回结果。

**关键代码：** [document.service.ts:418](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:418)。

```ts
async publish(id: string, userId?: string) {
  const doc = await this.em.findOne(DocumentEntity, {
    where: { id, deleted: false },
  });
  if (!doc) throw new NotFoundException(`Document ${id} not found`);
  this.assertOwner(doc, userId);
  // 状态更新、正文回源和发布后管线触发见后续节点。
}
```

### E. 文档存在且未删除？ {#publish-node-e}

**职责：** 只查询 `deleted=false` 的文档，避免对不存在或已软删除的数据发布。

**关键代码：** [document.service.ts:421](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:421)：`findOne({ where: { id, deleted: false } })`。

```ts
const doc = await this.em.findOne(DocumentEntity, {
  where: { id, deleted: false },
});
```

### E1. 返回 404 {#publish-node-e1}

**触发条件：** 文档 ID 不存在，或 PostgreSQL 文档已经软删除。

**结果：** 抛出 `NotFoundException`，NestJS 将其转换为 HTTP 404；不会修改状态，也不会发送 MQ 消息。

**关键代码：** [document.service.ts:425](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:425)。

```ts
if (!doc) {
  throw new NotFoundException(`Document ${id} not found`);
}
```

### F. 状态为 Draft 或 Published？ {#publish-node-f}

**职责：** 限制只有草稿和已发布文档可以进入发布管线。已发布状态允许重复发布，便于正文或元数据变更后重建索引。

**关键代码：** [document.service.ts:430](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:430) 的 `DocumentStatus` 判断。

```ts
if (
  doc.status !== DocumentStatus.Draft &&
  doc.status !== DocumentStatus.Published
) {
  throw new BadRequestException('当前文档状态不允许发布');
}
```

### F1. 返回 400：状态不允许发布 {#publish-node-f1}

**触发条件：** 文档处于归档等不可发布状态。

**结果：** 抛出 `BadRequestException('当前文档状态不允许发布')`，数据库状态保持不变，也不触发索引任务。

**关键代码：** [document.service.ts:435](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:435)。

```ts
throw new BadRequestException('当前文档状态不允许发布');
```

### G. PostgreSQL 更新 `status=Published` {#publish-node-g}

**职责：** 将文档元数据标记为正式可检索，并刷新 `publishTime`。这一步是同步完成的发布结果，索引构建仍然是异步过程。

**关键代码：** [document.service.ts:438](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:438)：设置 `doc.status`、`doc.publishTime` 并调用 `em.save(doc)`。

```ts
doc.status = DocumentStatus.Published;
doc.publishTime = new Date();
const saved = await this.em.save(doc);
```

### H. 按 `contentId` 从 MongoDB 回源读取正文 {#publish-node-h}

**职责：** 发布接口根据 PostgreSQL `kh_document.content_id` 查询 MongoDB `document_content._id`，取得完整解析正文。这里的读取有两个边界：

1. 本次读取用于发布接口返回 `content`，让前端拿到最新正文预览；
2. 它**不会**把正文放进 RabbitMQ，也不会把这次查询结果作为消息快照传给下游。`DocumentPipelinePublisher` 后续只发送 `documentId`，RAG、Search、KG 消费端各自按 ID 再回源一次。

因此，`contentId` 是“PostgreSQL 到 MongoDB 的回源定位键”，不是下游索引的主键。下游索引统一使用 PostgreSQL 的 `documentId`，正文只是构建输入。

**查询条件：** `_id = doc.contentId` 且 `deleted = false`。Mongo 文档除了 `content`，还包含 `version`、`parseProvider`、`parseMeta`、`parseBlocks` 和 `parseAssets`；这些解析产物也会随正文一起进入后续构建。

**缺失处理：** Mongo 正文不存在时，发布接口仍返回 `content: ''` 并继续投递异步任务。消费端如果 PostgreSQL 文档也不存在/已软删除，会记录“文档不存在或已删除”并跳过；如果 PostgreSQL 文档存在但 Mongo 正文为空，则 RAG 和 KG 会因无内容跳过构建，Search 仍可能写入带元数据的空正文文档。因此，排查时要分别确认 PostgreSQL 文档、Mongo `contentId` 和三类构建状态。

**关键代码：** [document.service.ts:442](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:442)。

```ts
const contentDoc = await this.contentModel
  .findOne({ _id: doc.contentId, deleted: false })
  .lean();
const content = contentDoc?.content ?? null;
```

### H1. 回源正文进入三条构建链路 {#publish-node-h1}

发布接口返回后，RabbitMQ 中只有轻量 ID 消息。消费端通过统一的 `DocumentBuildService.loadDocumentById()` 重新读取 PostgreSQL 元数据，并用元数据中的 `contentId` 批量读取 MongoDB 正文，最后组装成 `PipelineDocument`：

```mermaid
flowchart TD
    A[MQ 仅携带 documentId] --> B[PostgreSQL kh_document 查询]
    B --> C[取得 contentId]
    C --> D[Mongo document_content 查询<br/>_id=contentId 且 deleted=false]
    D --> E[组装 PipelineDocument<br/>content + version + parseBlocks + parseAssets + 权限元数据]
    E --> F[计算 buildFingerprint]
    F --> G{三路构建}
    G --> H[RAG：Markdown 分块<br/>→ Embedding → ES kh_chunk]
    G --> I[Search：整篇 content<br/>→ ES kh_document]
    G --> J[KG：分块/页面/结构块/资产<br/>→ Neo4j Document/Page/Block/Chunk]
    J --> K[规则或 LLM 抽取实体关系]
    K --> L[Neo4j Entity/Relation]

    %% @link A #/docs/document-publish-flow?section=publish-node-j "查看 MQ 消息载荷"
    %% @link B #/docs/document-publish-flow?section=publish-node-h1 "查看统一回源"
    %% @link C #/docs/document-publish-flow?section=publish-node-h1 "查看 contentId 映射"
    %% @link D #/docs/document-publish-flow?section=publish-node-h1 "查看 Mongo 正文查询"
    %% @link E #/docs/document-publish-flow?section=publish-node-h1 "查看 PipelineDocument 组装"
    %% @link F #/docs/document-publish-flow?section=publish-node-h1 "查看构建指纹"
    %% @link G #/docs/document-publish-flow?section=publish-node-h1 "查看三路构建"
    %% @link H #/docs/document-publish-flow?section=publish-node-k "查看 RAG 分块与向量"
    %% @link I #/docs/document-publish-flow?section=publish-node-t "查看 Search 全文索引"
    %% @link J #/docs/document-publish-flow?section=publish-node-u "查看 KG 结构图谱"
    %% @link K #/docs/document-publish-flow?section=publish-node-u "查看实体关系抽取"
    %% @link L #/docs/document-publish-flow?section=publish-node-u "查看 Neo4j 实体关系"
```

#### 1. 统一组装 `PipelineDocument`

`DocumentBuildService.loadDocumentsByIds()` 先查 PostgreSQL 的未删除文档，再收集这些文档的 `contentId`，一次性查询 Mongo，并按 `_id` 建立映射。最后把两侧数据合并：

| 数据来源 | 进入管线的字段 | 后续用途 |
| --- | --- | --- |
| PostgreSQL `kh_document` | `id`、`title`、`summary`、分类、作者、团队、状态、公开性、标签、发布时间 | 索引主键、权限过滤、展示元数据和检索过滤 |
| Mongo `document_content.content` | 完整 Markdown 正文 | RAG 分块、Embedding、Search 全文检索、KG Chunk 内容 |
| Mongo `version` | `contentVersion` | 判断索引是否对应当前正文版本 |
| Mongo `parseProvider/parseMeta` | 解析来源和观测信息 | 写入 chunk/索引，排查解析质量 |
| Mongo `parseBlocks` | 页面、标题层级、表格、图片、公式等结构块 | 对齐 chunk 的页码、bbox、block 类型，构建 Neo4j Block/Page |
| Mongo `parseAssets` | 图片、表格、公式等资源定位 | 构建 Neo4j Asset，并关联文档、页面、结构块 |

关键实现见 [document-build.service.ts:61](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:61) 和 [document-build.service.ts:262](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:262)。`contentId` 在组装完成后不再继续向 ES/Neo4j 传播；下游通过 `documentId`、`chunkId` 和 `buildFingerprint` 追踪来源。

```ts
const docs = await this.em.find(DocumentEntity, {
  where: { id: In(ids), deleted: false },
});
const contentIds = docs.map((doc) => doc.contentId).filter(Boolean);
const contentDocs = await this.contentModel.find({
  _id: { $in: contentIds },
  deleted: false,
}).lean();

return ids.map((id) => {
  const doc = docById.get(id);
  return doc
    ? this.toPipelineDoc(doc, contentById.get(String(doc.contentId)) ?? null)
    : null;
});
```

#### 2. 计算版本与构建指纹

构建服务会把正文、标题、摘要、解析来源、`parseBlocks`、`parseAssets`、权限字段和标签等输入计算为 SHA-256 `buildFingerprint`。`contentVersion` 主要来自 Mongo `document_content.version`；指纹则用于补偿历史版本号未递增或重新解析但正文未变化的情况。

三类构建在开始前都会查询构建状态和目标索引：如果同一 `documentId + target + buildFingerprint` 已成功且目标产物仍存在，就记录 `skipped`，避免重复计算；输入任一关键字段变化，指纹变化后才会真正重建。指纹逻辑见 [document-build.service.ts:239](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:239)。

#### 3. RAG：正文变成可语义检索的 chunk

1. 删除该 `documentId` 的旧 `kh_chunk`，避免重复发布后新旧 chunk 叠加。
2. `ChunkingService` 读取完整 Markdown，识别标题、段落、表格和 fenced code block；按 tokenizer 控制 chunk 大小与重叠，并记录标题路径、原文 offset、`contentHash`、页码和版面信息。
3. 将每个 chunk 的文本批量提交给 `EmbeddingService.embedBatch()`，把返回向量写入 chunk。
4. 批量写入 Elasticsearch `kh_chunk`，附带 `documentId`、`contentVersion`、`buildId`、`buildFingerprint` 和权限字段。
5. 成功后在构建状态中记录 chunk 数；内容为空、分块为空或 ES/Embedding 失败则记录 skipped/failed，交给 MQ 重试或人工排查。

入口见 [pipeline.orchestrator.ts:46](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:46)，公共分块逻辑见 [document-build.service.ts:145](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:145) 和 [chunking.service.ts:138](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:138)。

#### 4. Search：正文保留为整篇关键词索引

Search 不重复分块，也不只使用发布接口返回的摘要或前 1000 个字符，而是把回源得到的完整 `content` 写入 ES `kh_document.content`，同时写入标题、摘要、标签、状态、公开性、分类、作者、发布时间、`contentVersion`、`buildId` 和 `buildFingerprint`。因此 BM25/关键词检索可以命中正文后半部分的内容。

入口见 [pipeline.orchestrator.ts:103](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:103)，索引字段组装见 [pipeline.orchestrator.ts:362](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:362)，ES mapping 见 [search-index.service.ts:172](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/search-index.service.ts:172)。

#### 5. KG：正文和解析结构变成文档图谱

KG 复用同一份 `PipelineDocument` 和 chunk 构建结果：

- `content` 经分块后写入 Neo4j `Chunk`，并保存标题路径、块序号、页码、原文 offset、hash、版本和构建指纹；
- `parseBlocks` 归一化为 `Page`、`Block`，保留表格、图片、公式、bbox 和版面类型；
- `parseAssets` 归一化为 `Asset`，与文档、页面、块建立 `HAS_ASSET` / `USES_ASSET` 关系；
- 根据块和 chunk 文本执行确定性规则及可选 LLM 抽取，生成 `Entity`、`CanonicalEntity` 和 `Relation`，并把证据关联回 Block/Chunk。

KG 先删除当前文档旧子图，再写入新版本；相同 fingerprint 且节点数量满足预期时跳过。入口见 [graph-sync.service.ts:238](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:238)。

#### 6. 回源设计带来的结果

- **消息轻量：** MQ 只传 `documentId`、任务 ID 和 `pipelineRunId`，不会因正文过长导致队列膨胀。
- **使用完整源数据：** 消费端读取当前 Mongo 正文和解析产物，不会使用发布时截断的旧快照。
- **最终一致：** 发布接口返回只代表 PostgreSQL 状态和消息投递/Outbox 已完成；三类索引在后台异步构建，完成时间由 MQ、Embedding、ES 和 Neo4j 状态决定。
- **可追溯：** `contentVersion` 标识正文版本，`buildFingerprint` 标识完整构建输入，`buildId` 标识具体构建批次，三者写入构建状态和下游产物。
- **并发复用：** RAG 与 KG 短时间内同时需要分块时，`DocumentBuildService` 通过 in-flight Promise 和短时缓存复用构建结果，但返回给各调用方的是 clone，避免 Embedding 写入污染共享缓存。

### I. 生成 `pipelineRunId` {#publish-node-i}

**职责：** 为一次发布触发生成统一流水线 ID，RAG、Search、KG 三条消息共享它。

**用途：** 将发布日志、构建状态表、重试记录和三类索引结果关联起来，便于判断某次构建是否完成或排查失败。

**关键代码：** [document-pipeline.publisher.ts:46](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:46) 的 `afterPublish` 和 [document.service.ts:447](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:447) 的调用。

```ts
const pipelineRunId = randomUUID();
await Promise.all([
  this.triggerRagReindex(document.id, pipelineRunId),
  this.triggerSearchIndex(document, pipelineRunId),
  this.triggerKgExtract(document.id, pipelineRunId),
]);
return pipelineRunId;
```

### J. `DocumentPipelinePublisher` 并行投递任务 {#publish-node-j}

**职责：** 使用 `Promise.all` 同时触发 RAG、Search、KG，不让某一条索引链路串行阻塞另外两条。

**输入：** 已保存的文档对象和 `pipelineRunId`。每条消息都只包含文档 ID、任务类型、任务 ID 和流水线 ID。

**关键代码：** [document-pipeline.publisher.ts:46](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:46)。

```ts
async afterPublish(document: DocumentEntity) {
  const pipelineRunId = randomUUID();
  await Promise.all([
    this.triggerRagReindex(document.id, pipelineRunId),
    this.triggerSearchIndex(document, pipelineRunId),
    this.triggerKgExtract(document.id, pipelineRunId),
  ]);
  return pipelineRunId;
}
```

### K. `RAG_REINDEX` {#publish-node-k}

**职责：** 请求向量索引重建，消息类型为 `BY_DOC_IDS`，字段为 `documentIds: [documentId]`。

**消费结果：** 消费端回源 PostgreSQL + MongoDB，删除旧向量块，重新分块、Embedding，并写入 Elasticsearch `kh_chunk`。

**关键代码：** 消息构造见 [document-pipeline.publisher.ts:79](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:79)，处理入口见 [pipeline.orchestrator.ts:46](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:46)。

```ts
const message: ReindexMessage = {
  taskId: randomUUID(),
  pipelineRunId,
  type: 'BY_DOC_IDS',
  documentIds: [documentId],
};
await this.publishOrStore(
  RAG_REINDEX_EXCHANGE,
  RAG_RK_BY_IDS,
  message,
  `rag-reindex:${documentId}:${message.taskId}`,
);
```

### L. `SEARCH_INDEX` {#publish-node-l}

**职责：** 请求文档级关键词索引重建，消息类型为 `INDEX`，只带 `documentId`。

**消费结果：** 消费端回源完整解析正文，写入 Elasticsearch `kh_document`，避免只索引发布时截断的正文前缀。

**关键代码：** 消息构造见 [document-pipeline.publisher.ts:127](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:127)，处理入口见 [pipeline.orchestrator.ts:103](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:103)。

```ts
const message: SearchIndexMessage = {
  taskId: randomUUID(),
  pipelineRunId,
  type: 'INDEX',
  documentId: document.id,
};
await this.publishOrStore(
  SEARCH_INDEX_EXCHANGE,
  SEARCH_RK_INDEX,
  message,
  `search-index:${document.id}:${message.taskId}`,
);
```

### M. `KG_EXTRACT` {#publish-node-m}

**职责：** 请求 Neo4j 文档结构图谱同步，消息类型为 `BY_DOC_IDS`，只带文档 ID 列表。

**消费结果：** 回源正文并写入 `Document / Page / Block / Section / Chunk` 等图谱节点，为后续实体关系抽取提供基础结构。

**关键代码：** 消息构造见 [document-pipeline.publisher.ts:177](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:177)，处理入口见 [graph-sync.service.ts:114](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:114)。

```ts
const message: KgExtractMessage = {
  taskId: randomUUID(),
  pipelineRunId,
  type: 'BY_DOC_IDS',
  documentIds: [documentId],
};
await this.publishOrStore(
  KG_EXTRACT_EXCHANGE,
  KG_RK_BY_IDS,
  message,
  `kg-extract:${documentId}:${message.taskId}`,
);
```

### N. RabbitMQ 投递成功？ {#publish-node-n}

**职责：** `RabbitMqService.publish` 返回 `true` 表示消息已经可靠进入 RabbitMQ；返回 `false` 表示当前无法确认投递成功。

**关键代码：** [document-pipeline.publisher.ts:211](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:211) 的 `publishOrStore`。

```ts
const ok = await this.rabbit.publish(exchange, routingKey, message);
if (!ok) {
  await this.outbox.enqueue(exchange, routingKey, message, context);
}
return ok;
```

### O. 进入对应消费队列 {#publish-node-o}

**职责：** RabbitMQ 根据 exchange 和 routing key 将消息路由到 RAG、Search 或 KG 队列；消费者在构造函数中注册各队列处理器。

**关键代码：** [document-pipeline.consumer.ts:40](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:40)–[46] 的三个 `registerHandler`。

```ts
this.rabbit.registerHandler(RAG_REINDEX_QUEUE, (msg) => this.handleRag(msg));
this.rabbit.registerHandler(SEARCH_INDEX_QUEUE, (msg) => this.handleSearch(msg));
this.rabbit.registerHandler(KG_EXTRACT_QUEUE, (msg) => this.handleKg(msg));
```

### P. 写入 PostgreSQL `kh_mq_outbox` {#publish-node-p}

**职责：** MQ 不可用时保存 exchange、routing key、消息 payload、重试次数和下次重试时间，避免“文档已发布但索引消息丢失”。

**一致性边界：** Outbox 不回滚已经保存的 `Published` 状态；它只负责把异步消息可靠地留下来。

**关键代码：** [document-pipeline.publisher.ts:226](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:226)–[230]；落库实现见 [mq-outbox.service.ts:103](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:103)。

```ts
const item = this.em.create(MqOutboxEntity, {
  id: randomUUID(),
  exchange,
  routingKey,
  payload,
  context,
  status: MqOutboxStatus.Pending,
  attempts: 0,
  nextRetryAt: new Date(),
});
await this.em.save(item);
```

### Q. 后台定时补投 {#publish-node-q}

**职责：** 服务启动时和定时器触发时扫描 `Pending` 且已到期的 Outbox 记录，逐条重新调用 RabbitMQ publish。

**结果：** 成功标记 `Sent`；失败增加 `attempts` 并线性退避；达到最大次数后标记 `Failed`，避免无限重试。

**关键代码：** 扫描见 [mq-outbox.service.ts:120](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:120)，单条补投见 [mq-outbox.service.ts:150](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:150)。

```ts
const dueMessages = await this.em.find(MqOutboxEntity, {
  where: {
    status: MqOutboxStatus.Pending,
    nextRetryAt: LessThanOrEqual(new Date()),
  },
  order: { createdAt: 'ASC' },
  take: 50,
});
for (const item of dueMessages) await this.flushOne(item);
```

## 发布失败与消费失败的兜底边界 {#mq-failure-fallback}

发布失败和消费失败发生在消息生命周期的不同阶段，因此不能用同一种兜底方式处理：

| 失败阶段 | 消息状态 | 项目兜底 | 主要目的 |
| --- | --- | --- | --- |
| 发布失败 | 消息还没有可靠进入 RabbitMQ | PostgreSQL `kh_mq_outbox` | 让消息在 RabbitMQ 恢复后仍可补投 |
| 消费失败 | 消息已经进入队列并投递给消费者 | retry queue / failed queue | 延迟重试业务处理，最终保留失败消息供人工排查 |

### 发布失败：使用 Outbox 保存“尚未进入 MQ 的消息”

`RabbitMqService.publish()` 在 RabbitMQ 未连接、channel 未就绪或 publish confirm 失败时返回 `false`。这时 RabbitMQ 可能根本没有接收到消息，因而也不存在可以由死信交换机转发的队列消息。

`DocumentPipelinePublisher.publishOrStore()` 会把重新发送所需的信息写入 `kh_mq_outbox`：

- 原目标 exchange；
- routing key；
- 原始 JSON payload；
- 业务 context、重试次数和下次重试时间。

后台任务定时扫描 `Pending` 记录并重新发布；成功后标记为 `Sent`，持续失败达到上限后标记为 `Failed`，避免无限重试。这个边界保证“文档状态已经发布成功”时，异步索引消息不会只停留在日志中，也不会因为 RabbitMQ 短暂故障回滚用户的发布操作。

### 消费失败：使用 MQ 内的延迟重试和失败队列

消费失败说明消息已经在 RabbitMQ 中，失败原因通常是 RAG、Search、KG 处理过程中的下游依赖暂时不可用、数据格式异常或业务处理异常。消费者只有在 handler 成功后才 `ack`；handler 抛错时按重试次数处理：

1. 未达到最大重试次数：应用将原消息（保留 payload、routing key 和 headers）发布到 retry exchange，并设置消息 TTL；
2. retry queue 不绑定消费者，只负责暂存；TTL 到期后，RabbitMQ 根据 `x-dead-letter-exchange` 将消息重新路由到主 exchange，再次进入原主队列；
3. 达到最大重试次数：消息被包装排障信息后发布到 failed exchange / failed queue，供人工排查或手动重放；
4. 如果 retry/failed 的转发本身失败，则不确认原消息，而是 `nack(requeue=true)`，等待后续重新消费。

因此，消费失败不会写回发布侧 Outbox：消息已经由 MQ 接管，继续留在 MQ 拓扑中更适合做延迟、重试、限流和失败隔离；同时也避免在数据库或其他下游依赖不可用时，再依赖数据库写一条补偿记录。

### 这里的“死信”是组合拓扑，不是主队列自动丢弃

项目不是简单给主队列配置死信参数，而是“应用手动转发 + RabbitMQ 死信回流”：

- 消费者失败后，代码主动把消息发送到 retry exchange；
- retry queue 的 `x-dead-letter-exchange` 只负责 TTL 到期后的回主 exchange；
- 重试耗尽后，代码主动发送到独立的 failed exchange / failed queue。

主队列保持最小声明，避免给已有队列追加 `x-dead-letter-*` 参数造成 `PRECONDITION_FAILED`，同时让重试次数、错误信息和最终失败策略由应用统一控制。

```mermaid
flowchart LR
  A[发布端调用 publish] --> B{消息已进入 RabbitMQ?}
  B -- 否 --> C[PostgreSQL kh_mq_outbox]
  C --> D[MQ 恢复后定时补投]
  D --> E[主队列]
  B -- 是 --> E[主队列]
  E --> F[消费者 handler]
  F -- 成功 --> G[ack]
  F -- 失败且未耗尽重试 --> H[retry exchange / retry queue]
  H -->|TTL 到期，死信回流| E
  F -- 失败且重试耗尽 --> I[failed exchange / failed queue]
  H -.转发失败.-> J[nack + requeue]

  %% @link A #/docs/document-publish-flow?section=mq-failure-fallback "查看发布与消费失败的兜底边界"
  %% @link B #/docs/document-publish-flow?section=mq-failure-fallback "查看消息进入 MQ 的判断"
  %% @link C #/docs/document-publish-flow?section=mq-failure-fallback "查看 Outbox 补偿"
  %% @link D #/docs/document-publish-flow?section=mq-failure-fallback "查看 Outbox 定时补投"
  %% @link E #/docs/document-publish-flow?section=mq-failure-fallback "查看主队列消费"
  %% @link F #/docs/document-publish-flow?section=mq-failure-fallback "查看消费者处理结果"
  %% @link G #/docs/document-publish-flow?section=mq-failure-fallback "查看 ack 语义"
  %% @link H #/docs/document-publish-flow?section=mq-failure-fallback "查看延迟重试队列"
  %% @link I #/docs/document-publish-flow?section=mq-failure-fallback "查看最终失败队列"
  %% @link J #/docs/document-publish-flow?section=mq-failure-fallback "查看 nack 重新入队"
```

需要注意，`publish()` 返回 `true` 的语义是 Broker 已确认接收发布，不代表消费者已经处理成功；消费者处理成功与否由后续的 `ack`、retry queue 和 failed queue 负责。

**关键实现：** 发布确认与失败拓扑见 [rabbitmq.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/rabbitmq.service.ts:222)；发布侧落 Outbox 见 [document-pipeline.publisher.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:211) 和 [mq-outbox.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:92)；消费者注册与业务处理见 [document-pipeline.consumer.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:38)。

### R. 按任务类型处理 {#publish-node-r}

**职责：** 消费者解析 JSON、读取重试次数，然后按队列调用对应的 RAG 编排器、Search 编排器或 KG 图谱同步服务。

**关键代码：** [document-pipeline.consumer.ts:55](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:55)–[100] 的 `handleRag`、`handleSearch` 和 `handleKg`。

```ts
const body = this.parseJson<ReindexMessage>(msg);
const retryCount = this.readRetryCount(msg);
await this.orchestrator.handleRagReindex(
  body.type,
  body.documentIds,
  body.pipelineRunId,
  retryCount,
);
```

### S. RAG：分块 → Embedding → `ES kh_chunk` {#publish-node-s}

**职责：** 以当前源文档为准清理旧块，重新切分文本，调用 Embedding 服务生成向量，并批量写入 `kh_chunk`。

**幂等与状态：** 编排器使用文档版本和 build fingerprint 判断是否可以跳过相同构建，并通过 `kh_document_build_status` 记录 running、success、failed 或 skipped。

```mermaid
flowchart TD
    RA[收到 RAG_REINDEX 消息<br/>BY_DOC_IDS] --> RB[解析消息与重试次数]
    RB --> RC[按 documentId 回源<br/>PostgreSQL + MongoDB]
    RC --> RD[计算 contentVersion<br/>和 buildFingerprint]
    RD --> RE{相同构建已成功且产物存在?}
    RE -- 是 --> RF[记录 skipped<br/>不重复计算]
    RE -- 否 --> RG[创建 RAG 构建状态<br/>running/buildId]
    RG --> RH[删除旧 kh_chunk]
    RH --> RI[Markdown 结构化分块<br/>标题/表格/代码块/offset]
    RI --> RJ[批量调用 Embedding]
    RJ --> RK[写入 ES kh_chunk<br/>文本、向量和版本元数据]
    RK --> RL[记录 success 与 chunkCount]
    RC -- 文档不存在 --> RM[记录 skipped：文档不存在]
    RI -- 正文为空或无分块 --> RN[记录 skipped：构建产物为空]
    RJ -- Embedding/ES 失败 --> RO[记录 failed<br/>交给 MQ 重试]

    %% @link RA #/docs/document-publish-flow?section=publish-rag-ra "查看 RAG 消息"
    %% @link RB #/docs/document-publish-flow?section=publish-rag-rb "查看消息解析"
    %% @link RC #/docs/document-publish-flow?section=publish-rag-rc "查看 RAG 回源"
    %% @link RD #/docs/document-publish-flow?section=publish-rag-rd "查看版本与指纹"
    %% @link RE #/docs/document-publish-flow?section=publish-rag-re "查看幂等判断"
    %% @link RF #/docs/document-publish-flow?section=publish-rag-rf "查看跳过构建"
    %% @link RG #/docs/document-publish-flow?section=publish-rag-rg "查看构建状态"
    %% @link RH #/docs/document-publish-flow?section=publish-rag-rh "查看旧向量清理"
    %% @link RI #/docs/document-publish-flow?section=publish-rag-ri "查看正文分块"
    %% @link RJ #/docs/document-publish-flow?section=publish-rag-rj "查看 Embedding"
    %% @link RK #/docs/document-publish-flow?section=publish-rag-rk "查看 kh_chunk 写入"
    %% @link RL #/docs/document-publish-flow?section=publish-rag-rl "查看成功状态"
    %% @link RM #/docs/document-publish-flow?section=publish-rag-rm "查看文档缺失处理"
    %% @link RN #/docs/document-publish-flow?section=publish-rag-rn "查看空正文处理"
    %% @link RO #/docs/document-publish-flow?section=publish-rag-ro "查看 RAG 失败重试"
```

#### RAG 节点说明

##### S1. 收到 RAG_REINDEX 消息 {#publish-rag-ra}

消息类型为 `BY_DOC_IDS`，正文不在消息体内，只包含 `documentIds`、`taskId` 和 `pipelineRunId`。这样可以避免把长正文复制到 RabbitMQ。

##### S2. 解析消息与重试次数 {#publish-rag-rb}

消费者把 JSON 转成 `ReindexMessage`，读取 `x-kh-retry-count`。结构错误直接抛出，让 RabbitMQ 的 nack/retry 机制接管；重试次数会写入构建状态，便于排查反复失败。

##### S3. 按 documentId 回源 {#publish-rag-rc}

`DocumentBuildService.loadDocumentsByIds()` 先查 PostgreSQL 未删除文档，再使用 `contentId` 查询 Mongo 完整正文、版本和解析块，统一组装为 `PipelineDocument`。缺少 PostgreSQL 文档时不会伪造索引输入。

##### S4. 计算版本和指纹 {#publish-rag-rd}

`contentVersion` 来自 Mongo 正文版本；`buildFingerprint` 由正文、标题、摘要、解析块/资源、权限和标签等构建输入计算。版本号未递增但解析产物发生变化时，指纹仍能触发重建。

##### S5. 判断是否已成功构建 {#publish-rag-re}

同时检查 `kh_document_build_status` 中相同 fingerprint 的成功记录，以及 ES 中该 fingerprint 的 chunk 是否仍存在。两者都满足才跳过；只存在状态记录但 ES 产物缺失时仍会重建。

##### S6. 跳过重复构建 {#publish-rag-rf}

记录一条 `skipped` 状态并保留 `pipelineRunId`、版本和 fingerprint，不删除现有有效 chunk，也不再次调用 Embedding。

##### S7. 创建 RAG 构建状态 {#publish-rag-rg}

为本次构建生成 `buildId`，写入 `running` 状态。后续删除旧块、分块、Embedding 和 ES 写入都通过该记录关联到同一次构建。

##### S8. 删除旧 `kh_chunk` {#publish-rag-rh}

正式重建前按 `documentId` 清理旧向量块，避免重复发布后旧版本和新版本同时被召回。删除成功后才进入新内容写入阶段。

##### S9. Markdown 结构化分块 {#publish-rag-ri}

`ChunkingService` 不按字符数粗暴截断，而是使用模型 tokenizer 按 token 计量。当前项目的有效默认值是：

| 配置 | 当前值 | 来源 | 作用 |
| --- | ---: | --- | --- |
| `chunkSize`（代码字段 `chunkSizeTokens`） | **512 tokens** | `RAG_CHUNK_SIZE`，未配置时默认 `512` | 单个 chunk 的目标上限，控制 Embedding 输入长度、召回粒度和请求成本 |
| `chunkOverlap`（代码字段 `chunkOverlapTokens`） | **64 tokens** | `RAG_CHUNK_OVERLAP`，未配置时默认 `64` | 相邻 chunk 保留的上下文重叠，约为 chunkSize 的 12.5%，减少跨边界语义丢失 |
| tokenizer | `text-embedding-v3` 配置名；不被 tiktoken 识别时回退 `cl100k_base` | `EMBEDDING_TOKENIZER_MODEL` | 让长度控制尽量贴近 Embedding 模型的 token 限制，而不是使用字符数估算 |
| 短块合并阈值 | **80 tokens** | `MIN_CHUNK_TOKENS` 常量 | 消除过短碎片，但只合并同标题、同页码、同版面类型的普通文本 |

`512 + 64` 的设计是一个折中：512 tokens 足够携带一个相对完整的标题/段落语义，又不会让单次 Embedding 输入过长；64 tokens 的重叠能把上一块结尾的定义、条件或上下文带入下一块，同时只增加约八分之一的重复向量成本。实际部署可通过两个环境变量调整；当前环境未设置 `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP`，因此使用上述默认值。环境校验要求 size 至少为 1、overlap 不得为负数；通常应保持 `overlap < size`。

```mermaid
flowchart TD
    CA[读取完整 Markdown 正文] --> CB{正文为空?}
    CB -- 是 --> C0[返回空分块<br/>跳过 Embedding]
    CB -- 否 --> CC[定位 Mongo parseBlocks<br/>建立原文 offset 映射]
    CC --> CD[扫描保护块]
    CD --> CE{块类型?}
    CE -- 普通文本 --> CF[RecursiveCharacterTextSplitter<br/>按 token、标题、段落递归切分]
    CE -- Markdown/HTML 表格 --> CG[按表头、分隔线和数据行切分]
    CE -- fenced code block --> CH[按代码行切分<br/>保留 opening/closing fence]
    CF --> CI[维护 headingStack<br/>补充 headingPath 前缀]
    CG --> CI
    CH --> CI
    CI --> CJ[生成 DraftChunk<br/>文本/类型/offset/版面元数据]
    CJ --> CK{短块且上下文一致<br/>合并后不超过 512 tokens?}
    CK -- 是 --> CL[合并相邻普通文本块<br/>同步 hash、tokenCount、sourceEndOffset]
    CK -- 否 --> CM[保留当前 chunk]
    CL --> CN{仍超过 512 tokens?}
    CM --> CN
    CN -- 否 --> CO[进入最终定稿]
    CN -- 是 --> CP[按句末标点/换行<br/>重新组合超长块]
    CP --> CQ{单个 part 仍超过 512 tokens?}
    CQ -- 否 --> CO
    CQ -- 是 --> CR[按 token 逐字符硬拆分<br/>保证 Embedding 输入不超限]
    CR --> CO
    CO --> CS[计算 contentHash<br/>生成稳定 chunkId/index/totalChunks]

    %% @link CA #/docs/document-publish-flow?section=publish-chunk-ca "查看正文读取"
    %% @link CB #/docs/document-publish-flow?section=publish-chunk-ca "查看空正文处理"
    %% @link C0 #/docs/document-publish-flow?section=publish-chunk-ca "查看空正文处理"
    %% @link CC #/docs/document-publish-flow?section=publish-chunk-cb "查看 parseBlocks 定位"
    %% @link CD #/docs/document-publish-flow?section=publish-chunk-cc "查看保护块扫描"
    %% @link CE #/docs/document-publish-flow?section=publish-chunk-cc "查看块类型判断"
    %% @link CF #/docs/document-publish-flow?section=publish-chunk-cd "查看普通文本切分"
    %% @link CG #/docs/document-publish-flow?section=publish-chunk-ce "查看表格切分"
    %% @link CH #/docs/document-publish-flow?section=publish-chunk-cf "查看代码块切分"
    %% @link CI #/docs/document-publish-flow?section=publish-chunk-cg "查看标题上下文"
    %% @link CJ #/docs/document-publish-flow?section=publish-chunk-ch "查看 chunk 元数据"
    %% @link CK #/docs/document-publish-flow?section=publish-chunk-ci "查看短块合并条件"
    %% @link CL #/docs/document-publish-flow?section=publish-chunk-ci "查看短块合并"
    %% @link CM #/docs/document-publish-flow?section=publish-chunk-ci "查看短块保留"
    %% @link CN #/docs/document-publish-flow?section=publish-chunk-cj "查看超长块判断"
    %% @link CO #/docs/document-publish-flow?section=publish-chunk-cl "查看最终定稿"
    %% @link CP #/docs/document-publish-flow?section=publish-chunk-cj "查看超长块拆分"
    %% @link CQ #/docs/document-publish-flow?section=publish-chunk-ck "查看硬拆分判断"
    %% @link CR #/docs/document-publish-flow?section=publish-chunk-ck "查看硬拆分兜底"
    %% @link CS #/docs/document-publish-flow?section=publish-chunk-cl "查看 chunk ID 定稿"
```

###### C1. 读取完整 Markdown 正文 {#publish-chunk-ca}

输入来自 `PipelineDocument.content`，也就是 Mongo `document_content.content` 的完整 Markdown。内容为空时直接返回空数组，不会调用后续分块或 Embedding。

###### C2. 定位 `parseBlocks` {#publish-chunk-cb}

MinerU 解析产生的 `parseBlocks` 会先通过正文、表格 HTML、图片 Markdown 或资源路径匹配到原文 offset。匹配结果用于给 chunk 补充 `layoutType`、`textLevel`、页码和 bbox；定位失败只影响版面元数据，不会阻止正文分块。

###### C3. 扫描保护块 {#publish-chunk-cc}

`extractMarkdownBlocks()` 先识别 fenced code block（`````...`````）和 HTML `<table>...</table>`，再扫描普通文本中的 Markdown pipe table。保护块不会交给普通段落规则拆碎，避免代码语法或表头关系损坏。

###### C4. 普通文本递归切分 {#publish-chunk-cd}

普通文本使用 `RecursiveCharacterTextSplitter`，`lengthFunction` 是 `countTokens()`，分隔符优先考虑 `\n# `、Markdown 标题、段落和换行；`keepSeparator=true` 保留标题/换行上下文。目标大小是 512 tokens，重叠是 64 tokens。

###### C5. Markdown/HTML 表格切分 {#publish-chunk-ce}

`splitTableBlock()` 以“结构前缀 + 数据行”为最小结构单元。对于 Markdown pipe table，结构前缀就是表头和分隔线；对于 HTML `<table>` 保护块，代码按物理行处理，前置行作为保护上下文。具体流程如下：

1. 通过 `linesWithOffsets()` 把表格拆成带绝对 `start/end` offset 的物理行；Markdown 表格前两行分别作为 header 和 separator。
2. 初始化缓冲区时先放入结构前缀，确保每个子块单独召回时尽量保留列名、列结构或 HTML 片段上下文。
3. 逐行尝试追加数据行，并按 `countTokens(当前块 + 下一行) + prefixTokens` 判断是否超过 512-token 上限。
4. 如果即将超限且当前块已经包含数据行，则先 flush 当前块，再以“表头 + 分隔线 + 当前行”开启下一块，避免丢行或拆断单行数据。
5. 每次 flush 同步写入表格类型和原文 offset；最后一批数据行循环结束后统一提交。

表格分块不采用普通文本的 64-token overlap，而是通过重复结构前缀实现上下文延续。若某一行本身就超过上限，表格分块器不会在行内截断，而是交给 `splitOversizedChunks()` 和 `hardSplitByTokens()` 做最后的长度兜底；单行 HTML 表格通常会直接作为一个保护块返回。

###### C6. fenced code block 切分 {#publish-chunk-cf}

`splitCodeBlock()` 只按完整代码行累加，不使用普通文本的标点递归切分，避免破坏缩进、语法和 Markdown 渲染边界：

1. 第一行识别为 opening fence（例如带 `ts` 语言标识的三反引号首行）；如果末行是完整的 closing fence，则先从正文行中剥离。
2. 每个子块都从 opening fence 开始，追加代码行时预留 closing fence 和 `headingPath` 的 token 开销。
3. 当下一行会导致总 token 数超过上限且当前块已有正文时，先 flush 当前块，再用同一个 opening fence 开启下一块。
4. flush 时自动补齐 closing fence，保证每个子块仍是可独立识别和渲染的 fenced code block，并保留对应原文 offset。
5. 如果单行代码本身超过 512 tokens，则暂不在行内截断，交由后置的语义拆分和 `hardSplitByTokens()` 处理。

这种策略牺牲了少量重复的 fence 和语言标识，却换来了代码块的语法完整性；同时把超长异常输入集中到统一兜底层处理，避免在结构化分支中出现多套截断逻辑。

###### C7. 维护标题上下文 {#publish-chunk-cg}

`headingStack` 按 H1-H6 更新：遇到新 H2/H3 会替换同级及以下旧标题。chunk 没有自带标题时，会在正文前补上 `一级标题 > 二级标题` 形式的 `headingPath`，让向量检索保留章节语境。

###### C8. 生成 DraftChunk 和元数据 {#publish-chunk-ch}

每个初始 chunk 会记录 `content`、`blockType`、`heading`、`headingPath`、`sourceStartOffset`、`sourceEndOffset`、`tokenCount`、`contentHash`、`contentVersion`、解析来源、页码、bbox、权限和发布时间。Embedding 此时仍为空。

###### C9. 合并短块 {#publish-chunk-ci}

`mergeShortChunks()` 只合并少于 80 tokens 的普通文本，并要求前后块 headingPath、pageNumber、layoutType 相同，合并后仍不超过 512 tokens。表格、代码块和跨章节文本不会被强行拼接。

###### C10. 超长块语义兜底 {#publish-chunk-cj}

`splitOversizedChunks()` 防御极端情况：先按中文/英文句末标点后的空白和换行拆分，再重新组合到 512-token 上限内。它解决超长句、复杂表格或 splitter 未能切开的异常输入。

###### C11. 极端长句硬拆分 {#publish-chunk-ck}

如果单个句子、表格单元格或代码行本身就超过 512 tokens，`hardSplitByTokens()` 逐字符累积，确保最终每块不超过上限。此时 offset 是近似定位信息，优先保证 Embedding 请求不会因超长失败。

###### C12. 计算 hash 并生成稳定 ID {#publish-chunk-cl}

`finalizeChunks()` 最后按 `sha256(documentId:index)` 生成稳定 `chunkId`，补写 `chunkIndex` 和 `totalChunks`。重建前会先删除旧文档 chunk，因此即使内容插入导致后续 index 变化，也不会残留旧 ID。

###### C13. 切片策略的设计原则与边界 {#publish-chunk-design}

本项目采用“先结构化识别、再按 token 切分、最后统一兜底”的三层策略，而不是直接按固定字符数截断。这样既能控制 Embedding 输入长度，又能尽量保留标题、段落、表格和代码的语义完整性：

| 策略层 | 处理对象 | 设计目的 | 具体规则 |
| --- | --- | --- | --- |
| 结构识别层 | Markdown 正文、标题、Markdown/HTML 表格、fenced code | 先识别不可破坏的语义单元 | 表格和代码块进入保护分支，不交给普通段落切分器；同时记录原文 offset |
| 语义切分层 | 普通文本 | 在模型限制内获得较完整的语义片段 | `RecursiveCharacterTextSplitter` 使用 tokenizer 计数，优先按标题、段落、换行递归切分，目标 512 tokens、重叠 64 tokens |
| 结构保护层 | 表格、代码块 | 防止召回后内容无法独立理解或无法渲染 | 表格每个子块重复表头和分隔线；代码每个子块保留开闭围栏，并按代码行累加 |
| 上下文增强层 | 所有 chunk | 避免切片脱离章节语境 | 根据 `headingStack` 生成 `headingPath`；chunk 自身没有标题时，在正文前补充“一级标题 > 二级标题”前缀 |
| 质量整理层 | 过短块、超长块、极端长句 | 降低碎片化并保证最终长度上限 | 同上下文的普通短块小于 80 tokens 时合并；超长内容先按句末/换行重组，仍超限时按 token 逐字符硬拆 |
| 索引定稿层 | 最终 chunk | 支持幂等写入、版本追踪和证据回溯 | 计算 `contentHash`，补齐 `chunkIndex/totalChunks/chunkId`，并保留页码、bbox、权限和原文 offset |

入口方法的实际执行顺序如下，任何阶段产生的空结果都会在后续 Embedding 前被识别为“无可构建产物”：

```ts
async chunk(params: ChunkParams) {
  if (!params.content?.trim()) return [];

  const context = {
    ...params,
    locatedParseBlocks: this.locateParseBlocks(params.content, params.parseBlocks),
  };
  const markdownBlocks = this.extractMarkdownBlocks(params.content);
  const drafts = [];
  const headingStack: string[] = [];
  for (const block of markdownBlocks) {
    drafts.push(...await this.chunkMarkdownBlock(block, headingStack, context));
  }

  return this.finalizeChunks(
    this.splitOversizedChunks(this.mergeShortChunks(drafts)),
    params.documentId,
  );
}
```

需要特别关注以下边界：

1. **长度口径是 token，不是字符。** 中英文、代码和标点的 token 密度不同，字符数相同并不代表模型输入长度相同，因此所有上限判断都通过 `countTokens()` 完成。
2. **512 tokens 是目标上限，也是最终硬上限。** 普通文本由 splitter 尽量一次满足；保护块、长句或异常格式可能先产生超长候选，随后由 `splitOversizedChunks()` 和 `hardSplitByTokens()` 二次兜底。
3. **offset 是证据追溯辅助信息。** 普通文本优先精确匹配，因 overlap、trim 或标题前缀导致匹配失败时使用前 80 个字符弱匹配；极端硬拆分场景下允许 offset 近似，但不阻断索引构建。
4. **重叠策略按内容类型区别处理。** 普通文本使用 64-token overlap；表格通过重复表头保留列语义；代码通过重复开闭围栏保持语法边界，不把表格/代码与普通段落强行合并。
5. **短块合并必须满足上下文一致。** 除少于 80 tokens 外，还要求 `headingPath`、`pageNumber`、`layoutType` 相同且合并后不超过 512 tokens，避免跨章节或跨版面污染检索结果。
6. **索引重建以当前源文档为准。** RAG 编排器在切片前删除该文档旧 `kh_chunk`，切片完成后再批量写入新版本，避免同一文档的新旧 chunk 同时被召回。

**关键代码入口：**

- 配置读取：[pipeline.config.ts:89](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/config/pipeline.config.ts:89)
- 环境变量校验：[env.validation.ts:127](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/config/env.validation.ts:127)
- splitter 初始化和 token 计数：[chunking.service.ts:109](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:109)、[chunking.service.ts:253](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:253)
- 主分块入口：[chunking.service.ts:138](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:138)
- 保护块扫描：[chunking.service.ts:298](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:298)
- 表格/代码块拆分：[chunking.service.ts:515](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:515)
- 短块合并和超长兜底：[chunking.service.ts:757](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:757)
- chunk ID 定稿：[chunking.service.ts:902](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:902)

##### S10. 批量调用 Embedding {#publish-rag-rj}

只把 chunk 文本提交给 `EmbeddingService.embedBatch()`，返回向量按 chunk 顺序回填。Embedding 返回数量不匹配或服务异常会使本次构建失败，不写入不完整向量。

##### S11. 写入 ES `kh_chunk` {#publish-rag-rk}

批量写入文本、dense vector、`documentId`、chunk 序号、权限字段、`contentVersion`、`buildId` 和 `buildFingerprint`，供语义检索和后续引用定位。

##### S12. 记录成功 {#publish-rag-rl}

ES bulk 成功后记录 `success` 和 `chunkCount`。只有到这一步，RAG 构建才算完成；发布接口本身不等待此状态。

##### S13. 文档不存在 {#publish-rag-rm}

回源没有 PostgreSQL 文档时记录 `skipped`，原因是“文档不存在或已删除”，不创建空向量块。

##### S14. 正文为空或无分块 {#publish-rag-rn}

正文为空、分块结果为空时记录 `skipped`，不调用 Embedding，也不写入 ES；需要检查 Mongo `contentId`、正文内容和解析结果。

##### S15. Embedding 或 ES 失败 {#publish-rag-ro}

记录 `failed` 和错误信息并抛出异常，由 MQ 重试。旧 chunk 已被删除时，系统依赖后续重试恢复最新索引，因此应重点监控失败状态。

**关键代码：** 编排入口 [pipeline.orchestrator.ts:144](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:144) 的 `reindexOne`；构建状态入口 [document-build-status.service.ts:86](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build-status.service.ts:86)。

```ts
const buildFingerprint = this.documentBuildService.buildFingerprint(doc);
const buildId = randomUUID();
const statusId = await this.buildStatusService.start({
  documentId: doc.id,
  target: 'rag',
  pipelineRunId,
  buildId,
  contentVersion: doc.contentVersion,
  buildFingerprint,
});
await this.vectorIndexService.deleteByDocId(doc.id);
const artifact = await this.documentBuildService.buildChunksForDocument(doc, buildId);
if (!artifact?.chunks.length) return;
const embeddings = await this.embeddingService.embedBatch(
  artifact.chunks.map((chunk) => chunk.content),
);
artifact.chunks.forEach((chunk, index) => (chunk.embedding = embeddings[index]));
await this.vectorIndexService.indexChunks(artifact.chunks);
await this.buildStatusService.markSuccess({ id: statusId, chunkCount: artifact.chunks.length, retryCount });
```

### T. Search：回源正文 → `ES kh_document` {#publish-node-t}

**职责：** 根据 `documentId` 重新加载 PostgreSQL 元数据和 MongoDB 完整正文，生成文档级索引，支持关键词/BM25 检索。

**异常处理：** 回源找不到文档时记录缺失构建状态，不会凭空写入一个空索引。

```mermaid
flowchart TD
    SA[收到 SEARCH_INDEX 消息<br/>type=INDEX] --> SB[解析消息与重试次数]
    SB --> SC[按 documentId 回源<br/>PostgreSQL + MongoDB]
    SC --> SD{PostgreSQL 文档存在?}
    SD -- 否 --> SE[记录 skipped：文档不存在]
    SD -- 是 --> SF[组装完整搜索文档<br/>content + 元数据]
    SF --> SG[计算 buildFingerprint<br/>和 contentVersion]
    SG --> SH{相同 fingerprint<br/>已成功且 ES 文档存在?}
    SH -- 是 --> SI[记录 skipped<br/>保留现有 kh_document]
    SH -- 否 --> SJ[创建 Search 构建状态<br/>running/buildId]
    SJ --> SK[Upsert ES kh_document<br/>完整正文与过滤字段]
    SK --> SL[refresh=true<br/>使关键词检索可见]
    SL --> SM[记录 success]
    SK -- ES 不可用或写入失败 --> SN[记录 failed<br/>交给 MQ 重试]
    SF -- Mongo 正文为空 --> SO[仍可写入元数据快照<br/>但正文无法命中关键词]

    %% @link SA #/docs/document-publish-flow?section=publish-search-sa "查看 Search 消息"
    %% @link SB #/docs/document-publish-flow?section=publish-search-sb "查看 Search 消息解析"
    %% @link SC #/docs/document-publish-flow?section=publish-search-sc "查看 Search 回源"
    %% @link SD #/docs/document-publish-flow?section=publish-search-sd "查看 Search 文档判断"
    %% @link SE #/docs/document-publish-flow?section=publish-search-se "查看 Search 文档缺失"
    %% @link SF #/docs/document-publish-flow?section=publish-search-sf "查看搜索文档组装"
    %% @link SG #/docs/document-publish-flow?section=publish-search-sg "查看 Search 指纹"
    %% @link SH #/docs/document-publish-flow?section=publish-search-sh "查看 Search 幂等判断"
    %% @link SI #/docs/document-publish-flow?section=publish-search-si "查看 Search 跳过构建"
    %% @link SJ #/docs/document-publish-flow?section=publish-search-sj "查看 Search 构建状态"
    %% @link SK #/docs/document-publish-flow?section=publish-search-sk "查看 kh_document 写入"
    %% @link SL #/docs/document-publish-flow?section=publish-search-sl "查看 ES refresh"
    %% @link SM #/docs/document-publish-flow?section=publish-search-sm "查看 Search 成功状态"
    %% @link SN #/docs/document-publish-flow?section=publish-search-sn "查看 Search 失败重试"
    %% @link SO #/docs/document-publish-flow?section=publish-search-so "查看空正文行为"
```

#### Search 节点说明

##### T1. 收到 `SEARCH_INDEX` 消息 {#publish-search-sa}

消息类型为 `INDEX`，只包含一个 `documentId`、任务 ID 和 `pipelineRunId`。删除场景使用 `DELETE`，不进入下面的正文构建流程，而是按 ID 删除 ES 文档。

##### T2. 解析消息与重试次数 {#publish-search-sb}

消费者解析 `SearchIndexMessage` 并读取重试次数。JSON 或消息结构错误直接抛出，RabbitMQ 负责重试；正常消息交给 `PipelineOrchestrator.handleSearchIndex()`。

##### T3. 按 documentId 回源 {#publish-search-sc}

编排器调用 `loadDocumentById()`，先读 PostgreSQL 文档元数据，再通过 `contentId` 读 Mongo 完整 Markdown 和解析元信息。Search 不使用发布接口返回的截断正文。

##### T4. 判断 PostgreSQL 文档是否存在 {#publish-search-sd}

只接受 `deleted=false` 的 PostgreSQL 文档。文档不存在或已软删除时，不允许继续写入，以免重新生成已经下架的搜索记录。

##### T5. 记录文档缺失 {#publish-search-se}

创建 Search 构建状态并标记 `skipped`，原因是“文档不存在或已删除”。这与 Mongo 正文为空不同：前者不会写 ES，后者仍有可能写入元数据快照。

##### T6. 组装完整搜索文档 {#publish-search-sf}

`buildSearchIndexData()` 将完整 `content`、标题、摘要、标签、分类、状态、公开性、作者、发布时间、浏览/点赞/评论数等字段组装为一条 ES 文档。ES 文档主键使用 PostgreSQL `documentId`。

##### T7. 计算 fingerprint 和 contentVersion {#publish-search-sg}

`contentVersion` 用于识别正文版本；`buildFingerprint` 覆盖正文、解析产物和检索相关元数据。任一字段变化都会让下一次发布产生新的构建输入。

##### T8. 判断是否可以跳过 {#publish-search-sh}

同时检查构建状态表中相同 fingerprint 的成功记录和 ES `kh_document` 中同 fingerprint 的文档。只有两项都存在才跳过，防止状态成功但 ES 数据被删除后无法恢复。

##### T9. 跳过重复构建 {#publish-search-si}

记录 `skipped`，保留已有 `kh_document`，不重复刷新 ES。该路径仍保留 `pipelineRunId` 和版本信息，便于查看本次发布为何没有重新写索引。

##### T10. 创建 Search 构建状态 {#publish-search-sj}

生成 `buildId` 并记录 `running`，用于把本次 ES 写入、日志和构建结果关联起来。

##### T11. Upsert `kh_document` {#publish-search-sk}

将完整正文写入 `content` 文本字段，并保存 `contentVersion`、`buildId`、`buildFingerprint`。由于是整篇文档索引，正文后半部分也可以被 BM25/关键词检索命中。

##### T12. `refresh=true` 使结果可见 {#publish-search-sl}

索引服务写入 ES 时设置 `refresh=true`，本次发布的文档写入成功后即可被后续关键词查询看到，不需要等待默认 refresh 周期。

##### T13. 记录成功 {#publish-search-sm}

ES 写入成功后标记构建状态 `success`。发布接口不等待该状态，前端看到“已发布”与搜索索引可用之间存在异步时间差。

##### T14. ES 失败与重试 {#publish-search-sn}

ES 不可用、索引 mapping 错误或写入异常时标记 `failed` 并抛出异常，由 MQ 重试；应结合 `pipelineRunId` 和 `buildId` 排查。

##### T15. Mongo 正文为空 {#publish-search-so}

如果 PostgreSQL 文档存在但 Mongo `contentId` 对应的正文为空，`PipelineDocument.content` 会是空字符串。当前 Search 仍可能写入带标题/权限等元数据的 `kh_document`，但正文不会产生关键词命中；应优先修复正文数据并重新发布。

**关键代码：** [pipeline.orchestrator.ts:103](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/pipeline.orchestrator.ts:103)–[130] 的 `handleSearchIndex`。

```ts
if (type === 'INDEX') {
  const doc = await this.documentBuildService.loadDocumentById(documentId);
  if (doc) {
    await this.indexSearchDocument(doc, pipelineRunId, retryCount);
    return;
  }
  await this.markMissingDocument('search', documentId, pipelineRunId, retryCount);
}
```

### U. KG：回源正文 → Neo4j 文档图谱 {#publish-node-u}

**职责：** 检查 Neo4j 是否启用并可连接，然后按文档 ID 同步文档结构子图；失败会向 MQ 抛出异常，交给重试机制处理。

```mermaid
flowchart TD
    KA[收到 KG_EXTRACT 消息<br/>BY_DOC_IDS] --> KB[解析消息与重试次数]
    KB --> KC{Neo4j 已启用且可连接?}
    KC -- 否/不可用 --> KD[跳过或抛错<br/>等待 MQ 重试]
    KC -- 是 --> KE[按 documentId 回源<br/>PostgreSQL + MongoDB]
    KE --> KF{文档存在且未删除?}
    KF -- 否 --> KG[记录 skipped：文档不存在]
    KF -- 是 --> KH[计算 buildFingerprint<br/>检查已有 KG 构建]
    KH --> KI{fingerprint 相同且图谱完整?}
    KI -- 是 --> KJ[记录 skipped<br/>保留现有子图]
    KI -- 否 --> KK[复用/构建 chunks<br/>归一化 pages/blocks/assets]
    KK --> KL[规则 + 可选 LLM<br/>抽取 entities/relations]
    KL --> KM[删除文档旧子图]
    KM --> KN[事务写入 Document/Page/Block/Asset/Section/Chunk]
    KN --> KO[写入 Entity/CanonicalEntity/Relation<br/>并关联证据]
    KO --> KP[记录 success 与节点统计]
    KK -- 正文为空或无产物 --> KQ[记录 skipped：构建产物为空]
    KN -- Neo4j 写入失败 --> KR[记录 failed<br/>抛错交给 MQ 重试]

    %% @link KA #/docs/document-publish-flow?section=publish-kg-ka "查看 KG 消息"
    %% @link KB #/docs/document-publish-flow?section=publish-kg-kb "查看 KG 消息解析"
    %% @link KC #/docs/document-publish-flow?section=publish-kg-kc "查看 Neo4j 连接检查"
    %% @link KD #/docs/document-publish-flow?section=publish-kg-kd "查看 KG 不可用处理"
    %% @link KE #/docs/document-publish-flow?section=publish-kg-ke "查看 KG 回源"
    %% @link KF #/docs/document-publish-flow?section=publish-kg-kf "查看 KG 文档判断"
    %% @link KG #/docs/document-publish-flow?section=publish-kg-kg "查看 KG 文档缺失"
    %% @link KH #/docs/document-publish-flow?section=publish-kg-kh "查看 KG 指纹"
    %% @link KI #/docs/document-publish-flow?section=publish-kg-ki "查看 KG 幂等判断"
    %% @link KJ #/docs/document-publish-flow?section=publish-kg-kj "查看 KG 跳过构建"
    %% @link KK #/docs/document-publish-flow?section=publish-kg-kk "查看 KG 结构构建"
    %% @link KL #/docs/document-publish-flow?section=publish-kg-kl "查看实体关系抽取"
    %% @link KM #/docs/document-publish-flow?section=publish-kg-km "查看旧图谱清理"
    %% @link KN #/docs/document-publish-flow?section=publish-kg-kn "查看基础图谱写入"
    %% @link KO #/docs/document-publish-flow?section=publish-kg-ko "查看实体关系写入"
    %% @link KP #/docs/document-publish-flow?section=publish-kg-kp "查看 KG 成功状态"
    %% @link KQ #/docs/document-publish-flow?section=publish-kg-kq "查看 KG 空正文处理"
    %% @link KR #/docs/document-publish-flow?section=publish-kg-kr "查看 KG 失败重试"
```

#### KG 节点说明

##### U1. 收到 `KG_EXTRACT` 消息 {#publish-kg-ka}

消息类型为 `BY_DOC_IDS`，只携带 `documentIds`、任务 ID 和 `pipelineRunId`。KG 不依赖发布接口携带的正文快照。

##### U2. 解析消息与重试次数 {#publish-kg-kb}

消费者解析 `KgExtractMessage`，读取重试次数后调用 `GraphSyncService.handleKgSync()`。消息结构错误会抛出，交给 RabbitMQ 的失败/重试机制。

##### U3. 检查 Neo4j 是否可用 {#publish-kg-kc}

KG 先判断配置开关，再调用 `ensureConnected()`。未启用时直接跳过；已启用但连接失败时抛错，不进入半成品写入。

##### U4. 不可用时跳过或等待重试 {#publish-kg-kd}

Neo4j 未启用属于配置型跳过，不会阻塞文档发布；Neo4j 临时不可用则抛出异常，让 MQ 保留消息并重试，避免悄悄丢失图谱同步。

##### U5. 按 documentId 回源 {#publish-kg-ke}

通过 `DocumentBuildService.loadDocumentById()` 获取 PostgreSQL 元数据和 Mongo `content`、`version`、`parseBlocks`、`parseAssets`，后续页面、块、资产和 chunk 都来源于这份统一快照。

##### U6. 判断文档是否存在且未删除 {#publish-kg-kf}

只同步 PostgreSQL 中 `deleted=false` 的文档。这样可以避免下架或软删除文档被异步队列重新写回 Neo4j。

##### U7. 记录文档缺失 {#publish-kg-kg}

文档不存在时写入 KG `skipped` 构建状态，原因是“文档不存在或已删除”，不创建空的 Document 节点。

##### U8. 计算 KG 构建指纹 {#publish-kg-kh}

指纹包含正文、标题、解析块/资源和检索元数据；Mongo `version` 作为 `contentVersion` 进入 Document/Chunk。指纹变化意味着需要重建整个文档子图。

##### U9. 判断图谱是否完整 {#publish-kg-ki}

检查构建状态中的成功 fingerprint，并核对 Neo4j 当前 Document、Chunk、Block、Asset 数量是否达到上次构建预期。仅有成功状态但节点被人工删除时不会误判为完成。

##### U10. 跳过完整图谱 {#publish-kg-kj}

相同 fingerprint 且图谱完整时记录 `skipped`，保留现有子图，不重复执行分块和实体关系抽取。

##### U11. 构建 chunks、页面、块和资产 {#publish-kg-kk}

复用 `DocumentBuildService.buildChunksForDocument()` 生成带标题路径、offset、页码、hash 和版本的 chunks；再把 `parseBlocks` 归一化为 Page/Block，把 `parseAssets` 归一化为 Asset，并建立块与页面、资源的映射。

##### U12. 抽取实体和关系 {#publish-kg-kl}

根据 Block 和 Chunk 文本执行确定性规则抽取；启用 LLM 抽取时，再用结构化输出生成实体、规范化实体和关系。每个实体/关系保留来源、置信度和证据文本/offset，并关联到 Block 或 Chunk。

##### U13. 删除旧文档子图 {#publish-kg-km}

写入新版本前先按 `documentId` 删除旧 Document 及其所有关联节点，再清理无引用的 `CanonicalEntity`，防止旧版本节点残留或重复累积。

##### U14. 写入基础图谱 {#publish-kg-kn}

在 Neo4j 写入 `Document`、`Page`、`Block`、`Asset`、`Section` 和 `Chunk`，保存标题、摘要、权限、解析来源、页码、bbox、内容 hash、`contentVersion`、`buildId` 和 `buildFingerprint`，并建立 `HAS_PAGE`、`HAS_BLOCK`、`HAS_ASSET`、`HAS_SECTION`、`HAS_CHUNK` 等关系。

##### U15. 写入实体关系和证据 {#publish-kg-ko}

写入 `Entity`、`CanonicalEntity`、`Relation`，建立规范化关系，并通过 `MENTIONED_IN`、`EVIDENCED_BY` 把抽取结果连接回原始 Block/Chunk，使图谱结论能够追溯到正文片段。

##### U16. 记录成功 {#publish-kg-kp}

所有节点和关系写入完成后标记 `success`，记录 pages、blocks、assets、sections、chunks、entities、relations 数量，供构建状态页面和排障使用。

##### U17. 正文为空或无产物 {#publish-kg-kq}

Mongo 正文为空时无法生成 chunks，构建服务返回空产物；KG 记录 `skipped`，不会只创建一个没有内容依据的 Document 图谱。

##### U18. Neo4j 写入失败 {#publish-kg-kr}

事务或节点关系写入失败时记录 `failed` 并抛出异常，由 MQ 重试。重试会重新按当前 fingerprint 检查，避免在旧图谱已经部分写入时继续追加重复节点。

**关键代码：** [graph-sync.service.ts:114](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:114)–[170] 的 `handleKgSync`。

```ts
if (!this.neo4j.isEnabled) return;
if (!(await this.neo4j.ensureConnected())) {
  throw new Error('Neo4j 当前不可用，等待 MQ 重试');
}
for (const documentId of documentIds ?? []) {
  await this.syncDocumentGraph(documentId, pipelineRunId, retryCount);
}
```

### KG 构建关键代码索引与实现细节 {#publish-kg-code}

#### 1. 从发布消息到图谱同步

KG 的调用链是“发布端只发 ID → 消费端解析消息 → GraphSyncService 回源并写 Neo4j”，正文不会经过 RabbitMQ：

| 阶段 | 关键代码 | 说明 |
| --- | --- | --- |
| 构造消息 | [document-pipeline.publisher.ts:177](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:177) | 生成 `taskId`、`pipelineRunId`、`type=BY_DOC_IDS` 和 `documentIds` |
| 消费分流 | [document-pipeline.consumer.ts:89](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:89) | 解析 `KgExtractMessage`，读取 `x-kh-retry-count` |
| 同步入口 | [graph-sync.service.ts:114](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:114) | 检查 Neo4j、区分构建/删除消息，并聚合多个文档的失败结果 |
| 回源与编排 | [graph-sync.service.ts:229](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:229) | 加载文档、判断幂等、构造图谱对象并执行写入 |
| Neo4j 连接与事务 | [neo4j.service.ts:62](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/neo4j.service.ts:62) | 统一封装 `executeRead` / `executeWrite`、session 生命周期和连接重试 |

```ts
// DocumentPipelineConsumer.handleKg
const body = this.parseJson<KgExtractMessage>(msg);
const retryCount = this.readRetryCount(msg);
await this.graphSync.handleKgSync(
  body.type,
  body.documentIds,
  body.pipelineRunId,
  retryCount,
);
```

`handleKgSync()` 对 `documentIds` 逐个顺序处理。某个文档失败时先记录并继续处理同批其他文档，最后通过抛出汇总异常让 RabbitMQ 对整条消息执行重试；已经成功的文档会依靠 fingerprint 检查跳过，从而使批量重试保持幂等。

#### 2. 统一回源和 chunk 构建

`DocumentBuildService` 是 RAG 和 KG 共用的输入层：[document-build.service.ts:56](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:56) 从 PostgreSQL 读取文档元数据，再按 `contentId` 从 MongoDB 读取正文、版本、解析块和资源。查询条件包含 `deleted=false`，所以已下架或软删除文档不会重新写入图谱。

随后 [document-build.service.ts:121](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:121) 调用 `ChunkingService` 生成 `DocumentChunk`，每个 chunk 带有：

- `chunkId`、`chunkIndex`、`totalChunks`；
- 标题和 `headingPath`；
- `sourceStartOffset` / `sourceEndOffset`、`contentHash`；
- `pageIndex`、`pageNumber`、`bbox`、`layoutType`；
- `contentVersion`、`buildId`、`buildFingerprint`。

同一进程内，`inFlightBuilds` 会复用并发构建 Promise，`completedBuilds` 会缓存约两分钟的构建产物；返回给调用方的是 clone，避免 RAG 写 embedding 时修改 KG 使用的共享结果。[document-build.service.ts:112](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:112)

#### 3. 指纹幂等与完整性校验

`buildFingerprint()` 对标题、正文、解析元数据、`parseBlocks`、`parseAssets`、摘要、分类、作者、团队、状态、标签、公开性和发布时间做 SHA-256。只要这些输入发生变化，就会生成新的图谱构建版本。[document-build.service.ts:239](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build.service.ts:239)

KG 在真正重建前执行两层判断：

1. 从 `kh_document_build_status` 找到相同 `documentId + target=kg + action=index + buildFingerprint` 的成功记录；
2. 调用 [graph-sync.service.ts:949](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:949) 查询 Neo4j，确认 `Document` 存在且 fingerprint 一致，并核对 `Chunk`、`Block`、`Asset` 数量不低于上次记录的预期。

只有两层都满足才记录 `skipped`。因此，单纯有一条成功状态但图谱节点被人工删除时，系统仍会重新构建。当前完整性检查实际核对的是 Document/Chunk/Block/Asset，不单独校验 Entity/Relation 数量。

#### 4. 结构化节点和关系的生成

`GraphSyncService` 将统一构建产物转换为以下图谱对象：

| 图谱对象 | 生成方式 | 主要关系 |
| --- | --- | --- |
| `Document` | PostgreSQL 元数据、版本和构建字段 | 根节点 |
| `Page` | 从解析块和 chunk 的页码去重 | `Document-[:HAS_PAGE]->Page` |
| `Block` | 归一化 `parseBlocks`，保存内容、类型、页码、bbox、hash | `Document-[:HAS_BLOCK]->Block`、`Page-[:HAS_BLOCK]->Block` |
| `Asset` | 合并 `parseAssets` 与图片/表格/公式块推导出的资源 | `HAS_ASSET`、`USES_ASSET` |
| `Section` | 从 chunk 的 `headingPath` 去重 | `Document-[:HAS_SECTION]->Section` |
| `Chunk` | 复用分块结果，保存正文、offset、版本和指纹 | `HAS_CHUNK`，并可关联 Page/Block/Section |
| `Entity` | 标题规则、表格规则和可选 LLM 抽取 | `MENTIONED_IN`、`CANONICAL` |
| `CanonicalEntity` | 由 `entityType + normalizedName` 形成唯一规范键 | 被多个文档实体共享 |
| `Relation` | 表格关联或 LLM 关系抽取 | `Entity-[:RELATES]->Entity`、`HAS_RELATION`、`EVIDENCED_BY` |

对象构造和稳定 ID 生成集中在 [graph-sync.service.ts:1000](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:1000)–[1310](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:1310)：Page/Block/Asset/Entity/Relation ID 都由文档 ID 加业务键做 SHA-256，重复构建可以复用同一逻辑 ID。

#### 5. 实体与关系抽取策略

抽取入口是 [graph-sync.service.ts:647](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:647)：

- 标题：将 chunk 的 `heading` 作为 `section` 类型实体，默认置信度较高；
- 表格：解析 HTML 行，将第一列作为源实体，其余单元格作为目标实体，生成 `table_association` 关系，并保存证据文本和 offset；
- LLM（可选）：按配置将 chunk 文本截取前 1200 字符，按 `KG_LLM_CHUNK_BATCH_SIZE` 分批，最多处理 `KG_LLM_MAX_BATCHES` 批；结构化输出字段由 [graph-extraction.prompt.ts:20](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/prompts/graph-extraction.prompt.ts:20) 的 schema 约束为 entities / relations；
- 归一化：实体名压缩空白并限制 2–120 个字符，通过 `entityType:normalizedName` 去重，并生成 `canonicalKey`；置信度被限制在 0–1 之间；
- 降级：LLM 未启用、缺少 API Key、返回空结果或某批调用失败时，保留已有规则抽取结果，不使整个 KG 构建失败。[graph-sync.service.ts:755](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:755)

#### 6. Neo4j 写入、清理与构建状态

重建顺序是“删除旧子图 → 写入新子图”：

1. [deleteDocumentGraphNodes](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:207) 按 `documentId` `DETACH DELETE` 旧 Document 及其所有子节点，并清理不再被 Entity 引用的 `CanonicalEntity`；
2. 通过 [neo4j.service.ts:62](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/neo4j.service.ts:62) 的 managed transaction 批量执行 `MERGE`，先写 Document/Page/Block/Asset/Section/Chunk，再写 Entity/CanonicalEntity/Relation 及证据关系；
3. 所有写入成功后，调用 [document-build-status.service.ts:91](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/document-build-status.service.ts:91) 记录 `success` 和节点统计；任一写入异常则记录 `failed` 并重新抛出，让 MQ retry/failed queue 接管。

核心编排可以概括为以下代码（实际实现会在事务中循环写入各类对象）：

```ts
const artifact = await this.documentBuildService.buildChunksForDocument(sourceDoc);
const { document, chunks, buildId, buildFingerprint } = artifact;
const entitiesAndRelations = await this.extractEntitiesAndRelations(
  document.id,
  blocks,
  chunks,
);
const statusId = await this.buildStatusService.start({
  documentId: document.id,
  target: 'kg',
  buildId,
  contentVersion: artifact.contentVersion,
  buildFingerprint,
});

try {
  await this.deleteDocumentGraph(document.id, pipelineRunId, retryCount, false);
  await this.neo4j.executeWrite(async (tx) => {
    // MERGE Document/Page/Block/Asset/Section/Chunk
    // MERGE Entity/CanonicalEntity/Relation，并写入证据关系
  });
  await this.buildStatusService.markSuccess({
    id: statusId,
    chunkCount: chunks.length,
    blockCount: blocks.length,
    retryCount,
  });
} catch (error) {
  await this.buildStatusService.markFailed({ id: statusId, retryCount });
  throw error;
}
```

实体关系写入使用 `MERGE` 而不是无条件 `CREATE`。例如，一条关系同时建立语义边和证据边：

```cypher
MATCH (s:Entity {id: $sourceEntityId})
MATCH (t:Entity {id: $targetEntityId})
MERGE (r:Relation {id: $id})
SET r.relationType = $relationType,
    r.evidenceText = $evidenceText,
    r.evidenceStartOffset = $evidenceStartOffset,
    r.evidenceEndOffset = $evidenceEndOffset
MERGE (s)-[:RELATES {type: $relationType}]->(t)
MERGE (s)-[:HAS_RELATION]->(r)
MERGE (r)-[:TO]->(t)
WITH r
OPTIONAL MATCH (c:Chunk {id: $chunkId})
FOREACH (_ IN CASE WHEN c IS NULL THEN [] ELSE [1] END |
  MERGE (r)-[:EVIDENCED_BY]->(c)
)
```

删除操作使用 `type=DELETE_BY_DOC_IDS`，不需要回源正文，只删除指定文档子图；删除成功或失败同样记录 `action=delete` 的构建状态。[graph-sync.service.ts:173](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/graph-sync.service.ts:173)

删除和新图写入是两个 Neo4j managed transaction，并非一个跨步骤事务。因此新图写入失败时可能暂时只剩空子图，但构建状态会变为 `failed`，MQ 重试会重新执行“删除旧图并完整写入”，不会在残缺图上增量追加。

#### 7. Neo4j Schema 与运行配置

Neo4j 连接成功后由 [neo4j.service.ts:120](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/graph/neo4j.service.ts:120) 初始化约束和索引：Document、Page、Block、Asset、Section、Chunk、Entity、Relation 使用唯一 ID，CanonicalEntity 使用唯一 `key`；同时为 `documentId`、实体名称、fingerprint、公开状态等字段建立索引。

运行开关和连接信息见 [neo4j.config.ts:18](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/config/neo4j.config.ts:18)：`NEO4J_ENABLED` 默认关闭，关闭时消费 handler 正常返回并 ack，但不会创建图谱；开启后连接失败会抛错，交给 MQ 延迟重试。LLM 抽取参数集中在 [kg.config.ts:23](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/config/kg.config.ts:23)。

### V. 发布接口立即返回，索引继续后台构建 {#publish-node-v}

**职责：** `publish()` 在完成 PostgreSQL 状态保存、正文回源和消息投递/Outbox 落库后返回，不等待三个消费者真正完成索引。

**返回内容：** 返回已发布文档、正文和 `pipelineRunId`。前端据此刷新列表；用户能看到“已发布”，但检索可用时间取决于异步索引任务。

**关键代码：** [document.service.ts:447](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:447)–[450]。

```ts
const pipelineRunId = await this.triggerPipelineAfterPublish(saved);
return {
  ...saved,
  content: content ?? '',
  pipelineRunId,
};
```

### 发布逻辑说明

1. **发布和索引是两个阶段**：接口成功返回只代表 PostgreSQL 已将文档标记为 `Published`，不代表三类索引已经构建完成。
2. **消息只携带文档 ID**：消费端根据 `documentId` 回源读取 PostgreSQL 元数据和 MongoDB 正文，避免把正文放进 RabbitMQ，也避免使用旧快照。
3. **投递失败不回滚发布**：RabbitMQ 暂不可用时，消息写入 `kh_mq_outbox`，后台服务恢复后自动补投。
4. **重复发布会重建索引**：已发布文档再次发布会重新投递 RAG、Search 和 KG 任务。
5. **已发布文档变更会重建**：修改正文、标题、摘要、分类、团队或标签等检索相关字段时，会重新触发发布后管线。
6. **下架或删除会清理索引**：文档从 `Published` 变为草稿/归档，或执行软删除时，会投递删除消息清理向量、全文索引和图谱。

### 关键代码

- 前端发布按钮：[DocumentManagementPage.vue](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-frontend/src/views/DocumentManagementPage.vue:750)
- 发布接口入口：[document.controller.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.controller.ts:107)
- 发布状态和管线触发：[document.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:418)
- MQ 三路消息生产：[document-pipeline.publisher.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:39)
- MQ 消费分流：[document-pipeline.consumer.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:42)
- Outbox 补投：[mq-outbox.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:13)
