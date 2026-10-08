# Knowledge Hub API curl 汇总

本文档中的每个示例都只保留 `curl` 语句。使用时将 `<DOC_ID>`、`<PIPELINE_RUN_ID>` 等占位符替换为真实值。

基础地址默认使用 `http://localhost:3000`。

状态枚举：

- `0`：草稿
- `1`：已发布
- `2`：已归档，不参与知识检索

## 1. 健康检查

```bash
curl -i "http://localhost:3000"
```

## 2. 创建文档

创建草稿：

```bash
curl -s -X POST "http://localhost:3000/documents" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "员工考勤制度",
    "content": "# 员工考勤制度\n\n张三属于研发一组。迟到超过 30 分钟需要提交补卡说明。\n\n| 姓名 | 团队 | 状态 |\n| --- | --- | --- |\n| 张三 | 研发一组 | 正常 |\n| 李四 | 研发二组 | 迟到 |\n\n代码示例：export const lateMinutes = 30;",
    "summary": "员工考勤制度测试文档",
    "tags": "考勤,制度,测试",
    "status": 0,
    "isPublic": true,
    "categoryId": "20001",
    "teamId": "30001",
    "authorId": "10001",
    "createBy": "10001"
  }'
```

创建时直接发布，并触发 RAG / Search / KG 入库消息：

```bash
curl -s -X POST "http://localhost:3000/documents" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "已发布知识测试",
    "content": "# 已发布知识测试\n\n王五负责知识库检索模块，检索链路包含 Hybrid、Graph、RRF 和 Cross Encoder。",
    "summary": "创建即发布测试",
    "tags": "检索,RAG,KG",
    "status": 1,
    "isPublic": true,
    "categoryId": "20001",
    "teamId": "30001",
    "authorId": "10001",
    "createBy": "10001"
  }'
```

## 3. 上传文件并解析为草稿

支持 `pdf / docx / pptx / xlsx / txt / md`。`pdf / docx / pptx / xlsx` 在 `MINERU_ENABLED=true` 时优先走 MinerU，失败后降级内置解析。

上传 PDF：

```bash
curl -s -X POST "http://localhost:3000/documents/upload/parse" \
  -F "file=@test-files/李先生_28岁_76761.pdf" \
  -F "categoryId=20001" \
  -F "teamId=30001" \
  -F "authorId=10001" \
  -F "createBy=10001" \
  -F "tags=pdf,mineru,测试" \
  -F "remark=上传解析 PDF 测试" \
  -F "isPublic=true"
```

上传 DOCX：

```bash
curl -s -X POST "http://localhost:3000/documents/upload/parse" \
  -F "file=@test-files/宠物大类页改版.docx" \
  -F "authorId=10001" \
  -F "createBy=10001" \
  -F "isPublic=true"
```

上传 PPTX：

```bash
curl -s -X POST "http://localhost:3000/documents/upload/parse" \
  -F "file=@test-files/浅尝一下new Bing.pptx" \
  -F "authorId=10001" \
  -F "createBy=10001" \
  -F "isPublic=true"
```

上传 XLSX：

```bash
curl -s -X POST "http://localhost:3000/documents/upload/parse" \
  -F "file=@test-files/员工考勤表.xlsx" \
  -F "authorId=10001" \
  -F "createBy=10001" \
  -F "tags=考勤,表格" \
  -F "isPublic=true"
```

上传 Markdown：

```bash
curl -s -X POST "http://localhost:3000/documents/upload/parse" \
  -F "file=@test-files/chunk-table-code.md" \
  -F "authorId=10001" \
  -F "createBy=10001" \
  -F "isPublic=true"
```

## 4. 查询文档列表

分页列表：

```bash
curl -s "http://localhost:3000/documents?page=1&pageSize=10"
```

标题模糊搜索：

```bash
curl -s "http://localhost:3000/documents?page=1&pageSize=10&title=考勤"
```

按分类 / 团队 / 作者 / 状态筛选：

```bash
curl -s "http://localhost:3000/documents?page=1&pageSize=20&categoryId=20001&teamId=30001&authorId=10001&status=1"
```

## 5. 查询文档详情

```bash
curl -s "http://localhost:3000/documents/<DOC_ID>"
```

## 6. 更新文档

更新标题、正文、权限和标签。如果文档已发布，本次更新会重新触发入库构建。

```bash
curl -s -X PATCH "http://localhost:3000/documents/<DOC_ID>" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "员工考勤制度 v2",
    "content": "# 员工考勤制度 v2\n\n张三属于研发一组。迟到超过 30 分钟需要提交补卡说明，超过 60 分钟需要主管审批。\n\n| 姓名 | 团队 | 状态 |\n| --- | --- | --- |\n| 张三 | 研发一组 | 正常 |\n| 李四 | 研发二组 | 迟到 |",
    "summary": "员工考勤制度更新测试",
    "tags": "考勤,制度,测试,v2",
    "isPublic": true,
    "updateBy": "10001"
  }'
```

只更新元数据：

```bash
curl -s -X PATCH "http://localhost:3000/documents/<DOC_ID>" \
  -H "Content-Type: application/json" \
  -d '{
    "summary": "只改摘要",
    "remark": "元数据更新测试",
    "updateBy": "10001"
  }'
```

把已发布文档归档，并触发索引清理：

```bash
curl -s -X PATCH "http://localhost:3000/documents/<DOC_ID>" \
  -H "Content-Type: application/json" \
  -d '{
    "status": 2,
    "updateBy": "10001"
  }'
```

## 7. 发布文档

发布草稿，或重新发布已发布文档以重建 RAG / Search / KG 索引。

```bash
curl -s -X PUT "http://localhost:3000/documents/346826865274523648/publish"
```

## 8. 删除文档

软删除文档，并异步清理 ES 和 Neo4j。

```bash
curl -s -X DELETE "http://localhost:3000/documents/<DOC_ID>"
```

## 9. 文档知识检索

Auto 模式会根据 query 自动路由 Hybrid / Graph：

```bash
curl -s -X POST "http://localhost:3000/documents/search" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "张三和考勤异常有什么关系？",
    "mode": "auto",
    "userId": "10001",
    "teamIds": ["30001"],
    "role": "user",
    "topK": 10
  }'
```

强制 Hybrid 检索：

```bash
curl -s -X POST "http://localhost:3000/documents/search" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "考勤迟到规则",
    "mode": "hybrid",
    "userId": "10001",
    "teamIds": ["30001"],
    "topK": 10
  }'
```

强制 Graph 检索：

```bash
curl -s -X POST "http://localhost:3000/documents/search" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "张三和李四有什么关系？",
    "mode": "graph",
    "userId": "10001",
    "teamIds": ["30001"],
    "topK": 10
  }'
```

Agentic RAG 检索：

```bash
curl -s -X POST "http://localhost:3000/documents/search" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "李先生是干什么的？",
    "mode": "agentic",
    "userId": "10001",
    "teamIds": ["30001"],
    "topK": 10
  }'
```

## 10. Pipeline Chunk 搜索

该接口直接查分块召回，用于调试向量入库与 chunk 内容。

```bash
curl -s "http://localhost:3000/pipeline/chunks/search?q=考勤迟到规则&k=10"
```

`k` 会被限制在 `1~50`：

```bash
curl -s "http://localhost:3000/pipeline/chunks/search?q=张三&k=50"
```

## 12. Elasticsearch 验证

以下 Elasticsearch 命令从本机受限权限的 curl 配置文件读取认证信息，仓库和命令行都不保存用户名或密码。先在仓库外创建仅当前用户可读的配置文件，并将其路径设置到 `KNOWLEDGE_HUB_ELASTIC_CURL_CONFIG`；该文件的内容请按 curl 的 `--config` 格式在本机维护，切勿提交到 Git。

查看整篇文档索引：

```bash
curl -s --config "${KNOWLEDGE_HUB_ELASTIC_CURL_CONFIG:?set a local curl config path}" \
  "http://localhost:9200/kh_document/_search" \
  -H "Content-Type: application/json" \
  -d '{
    "size": 1,
    "query": { "term": { "id": "<DOC_ID>" } },
    "_source": ["id", "title", "status", "buildFingerprint", "contentVersion"]
  }'
```

查看分块索引数量：

```bash
curl -s --config "${KNOWLEDGE_HUB_ELASTIC_CURL_CONFIG:?set a local curl config path}" \
  "http://localhost:9200/kh_chunk/_count" \
  -H "Content-Type: application/json" \
  -d '{
    "query": { "term": { "document_id": "<DOC_ID>" } }
  }'
```

查看分块样例：

```bash
curl -s --config "${KNOWLEDGE_HUB_ELASTIC_CURL_CONFIG:?set a local curl config path}" \
  "http://localhost:9200/kh_chunk/_search" \
  -H "Content-Type: application/json" \
  -d '{
    "size": 5,
    "query": { "term": { "document_id": "<DOC_ID>" } },
    "sort": [{ "chunk_index": "asc" }],
    "_source": ["document_id", "chunk_index", "heading_path", "layout_type", "page_number", "content", "is_public"]
  }'
```

## 13. Neo4j / KG 验证

以下 Neo4j 命令同样从本机受限权限的 curl 配置文件读取认证信息。将该文件路径设置到 `KNOWLEDGE_HUB_NEO4J_CURL_CONFIG`，不要把配置文件、用户名或密码提交到 Git。

Neo4j HTTP 查询模板：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{"statements":[{"statement":"RETURN 1 AS ok"}]}'
```

查看某篇文档图谱节点数量：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (d:Document {id: $documentId})
        OPTIONAL MATCH (p:Page {documentId: $documentId})
        OPTIONAL MATCH (b:Block {documentId: $documentId})
        OPTIONAL MATCH (a:Asset {documentId: $documentId})
        OPTIONAL MATCH (c:Chunk {documentId: $documentId})
        OPTIONAL MATCH (e:Entity {documentId: $documentId})
        OPTIONAL MATCH (r:Relation {documentId: $documentId})
        RETURN
          count(DISTINCT d) AS documents,
          count(DISTINCT p) AS pages,
          count(DISTINCT b) AS blocks,
          count(DISTINCT a) AS assets,
          count(DISTINCT c) AS chunks,
          count(DISTINCT e) AS entities,
          count(DISTINCT r) AS relations,
          collect(DISTINCT d.buildFingerprint) AS buildFingerprints
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```

查看文档节点详情：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (d:Document {id: $documentId})
        RETURN d {
          .id,
          .title,
          .status,
          .isPublic,
          .contentVersion,
          .buildId,
          .buildFingerprint,
          .parserProvider,
          .updatedAt
        } AS document
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```

查看 Page / Block / Asset / Chunk：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (d:Document {id: $documentId})
        OPTIONAL MATCH (d)-[:HAS_PAGE]->(p:Page)
        OPTIONAL MATCH (d)-[:HAS_BLOCK]->(b:Block)
        OPTIONAL MATCH (d)-[:HAS_ASSET]->(a:Asset)
        OPTIONAL MATCH (d)-[:HAS_SECTION]->(s:Section)-[:HAS_CHUNK]->(c:Chunk)
        RETURN
          collect(DISTINCT p { .id, .pageIndex, .pageNumber })[0..5] AS pages,
          collect(DISTINCT b { .id, .type, .layoutType, .pageNumber, .bbox })[0..5] AS blocks,
          collect(DISTINCT a { .id, .type, .path, .url, .pageNumber })[0..5] AS assets,
          collect(DISTINCT c { .id, .chunkIndex, .totalChunks, .headingPath, .pageNumber })[0..5] AS chunks
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```

查看实体与关系：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (e:Entity {documentId: $documentId})
        OPTIONAL MATCH (e)-[rel:RELATES]->(target:Entity)
        RETURN
          collect(DISTINCT e { .id, .name, .entityType, .source, .confidence })[0..20] AS entities,
          collect(DISTINCT {
            source: e.name,
            target: target.name,
            type: rel.type
          })[0..20] AS relations
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```

验证删除后 Neo4j 节点已清理：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (n)
        WHERE (n:Document AND n.id = $documentId)
           OR n.documentId = $documentId
        RETURN labels(n) AS labels, count(n) AS count
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```

手动清理某篇文档图谱，慎用：

```bash
curl -s --config "${KNOWLEDGE_HUB_NEO4J_CURL_CONFIG:?set a local curl config path}" \
  -H "Content-Type: application/json" \
  -X POST "http://localhost:7474/db/neo4j/tx/commit" \
  -d '{
    "statements": [{
      "statement": "
        MATCH (n)
        WHERE (n:Document AND n.id = $documentId)
           OR n.documentId = $documentId
        DETACH DELETE n
      ",
      "parameters": {"documentId": "<DOC_ID>"}
    }]
  }'
```
