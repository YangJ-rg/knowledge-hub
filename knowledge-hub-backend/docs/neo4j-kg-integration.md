# Neo4j 知识图谱接入说明

## 当前目标

第一版先同步稳定结构，不做 LLM 实体关系抽取：

```text
Document
  -> Section
  -> Chunk
```

这样可以先把 Neo4j 服务、MQ 链路、图谱幂等重建和删除兜底打通。

## 启动 Neo4j

在项目根目录执行：

```bash
docker compose up -d neo4j
```

Neo4j Browser：

```text
http://localhost:7474
```

默认账号：

```text
username: neo4j
password: <configured-in-root-.env>
```

后端环境变量：

```bash
NEO4J_ENABLED=true
NEO4J_URI=bolt://localhost:7687
NEO4J_CONTAINER_URI=bolt://neo4j:7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=<generate-a-unique-password>
NEO4J_DATABASE=neo4j
```

Compose 启动的后端使用独立的容器内地址：

```bash
NEO4J_CONTAINER_URI=bolt://neo4j:7687
```

## MQ 链路

文档发布后会并行投递三类异步任务：

```text
RAG    -> kh.rag.reindex.queue
Search -> kh.search.index.queue
KG     -> kh.kg.extract.queue
```

KG 使用的交换机 / 队列：

```text
kg.extract.exchange
kh.kg.extract.queue
kh.kg.extract.retry.queue
kh.kg.extract.failed.queue
```

路由键：

```text
kg.extract.by_ids
kg.extract.delete
```

失败兜底沿用当前 RabbitMQ 机制：

```text
消费失败
  -> retry queue 延迟重试
  -> 重试耗尽进入 failed queue
```

如果 `NEO4J_ENABLED=true` 但 Neo4j 暂时不可用，KG consumer 会抛错，让消息进入 MQ retry。
如果 `NEO4J_ENABLED=false`，KG consumer 会直接跳过。

## 当前图模型

节点：

```text
(:Document {id})
(:Section {id, documentId, headingPath})
(:Chunk {id, documentId, chunkIndex})
```

关系：

```text
(Document)-[:HAS_SECTION]->(Section)
(Document)-[:HAS_PAGE]->(Page)-[:HAS_BLOCK]->(Block)-[:HAS_CHUNK]->(Chunk)
(Section)-[:HAS_CHUNK]->(Chunk)
```

约束 / 索引由 `Neo4jService` 启动时创建：

```cypher
CREATE CONSTRAINT kh_document_id IF NOT EXISTS
FOR (d:Document) REQUIRE d.id IS UNIQUE;

CREATE CONSTRAINT kh_chunk_id IF NOT EXISTS
FOR (c:Chunk) REQUIRE c.id IS UNIQUE;

CREATE CONSTRAINT kh_section_id IF NOT EXISTS
FOR (s:Section) REQUIRE s.id IS UNIQUE;

CREATE CONSTRAINT kh_page_id IF NOT EXISTS
FOR (p:Page) REQUIRE p.id IS UNIQUE;

CREATE CONSTRAINT kh_block_id IF NOT EXISTS
FOR (b:Block) REQUIRE b.id IS UNIQUE;
```

## 验证

发布一篇文档后，在 Neo4j Browser 执行：

```cypher
MATCH (d:Document)-[:HAS_PAGE|HAS_BLOCK|HAS_CHUNK*1..3]->(c:Chunk)
RETURN d.title, count(c) AS chunks
ORDER BY chunks DESC
LIMIT 10;
```

查看章节关系：

```cypher
MATCH (d:Document)-[:HAS_SECTION]->(s:Section)-[:HAS_CHUNK]->(c:Chunk)
RETURN d.title, s.headingPath, count(c) AS chunks
ORDER BY chunks DESC
LIMIT 20;
```

删除文档后，对应 `Document / Page / Block / Section / Chunk` 子图会被清理。

## 下一步

1. 接入 LLM 抽取 `Entity / Relation`。
2. 将实体关系与 `Block / Chunk` 回连，保留页码、bbox 和原文证据。
3. 检索侧加入 Neo4j entity neighborhood，与 ES BM25 / vector 做 RRF 融合。
