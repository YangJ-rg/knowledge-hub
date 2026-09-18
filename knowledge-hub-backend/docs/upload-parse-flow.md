# `POST /documents/upload/parse` 全链路 Mermaid 图

```mermaid
flowchart TD
    A["客户端提交 multipart/form-data<br/>POST /documents/upload/parse<br/>字段: file + UploadParseDto"] --> B["DocumentController.uploadAndParse()<br/>src/document/document.controller.ts"]
    B --> C["FileInterceptor('file')<br/>限制文件大小 50MB"]
    C --> D{"是否拿到上传文件?"}
    D -- "否" --> E["抛出 BadRequestException<br/>请上传文件（form-data 字段名: file）"]
    D -- "是" --> F["DocumentService.uploadAndCreateDocument(file, meta)<br/>src/document/document.service.ts"]

    F --> G["校验 file.buffer 非空"]
    G --> H["decodeUploadFilename(originalname)<br/>getExtension(originalFilename)"]
    H --> I{"FileParserService.isSupported(extension)?"}
    I -- "否" --> J["抛出 BadRequestException<br/>返回支持的扩展名列表"]
    I -- "是" --> K["FileParserService.parse({ originalname, buffer, size })"]

    subgraph P["FileParserService 解析分流"]
        K --> P1["createImageUploader(extension)"]
        P1 --> P2{"RustFS 是否启用?"}
        P2 -- "否" --> P3["uploadImage = undefined<br/>解析器仅输出文本/表格"]
        P2 -- "是" --> P4["uploadImage(bytes, fileName, contentType)<br/>内部调用 RustfsService.uploadBytes()<br/>prefix = {extension}-images"]

        P3 --> P5{"按扩展名分发"}
        P4 --> P5

        P5 -- "pdf" --> P6["parsePdf()<br/>提取分页文本<br/>可选提取图片/表格"]
        P5 -- "docx" --> P7["parseDocx()<br/>mammoth -> HTML<br/>turndown -> Markdown"]
        P5 -- "pptx" --> P8["parsePptx()<br/>优先 ZIP/XML 自研提取<br/>失败降级 officeparser"]
        P5 -- "xlsx" --> P9["parseXlsxWithFallback()<br/>优先 exceljs<br/>失败降级 officeparser"]
        P5 -- "txt / md" --> P10["parsePlainText()<br/>直接输出文本"]

        P6 --> P11["若 uploadImage 存在<br/>逐页上传 PDF 图片<br/>失败仅 warn，不中断整篇解析"]
        P7 --> P12["若 uploadImage 存在<br/>mammoth convertImage 时上传 DOCX 图片<br/>单张失败返回空 src，后续清理"]
        P8 --> P13["若 uploadImage 存在<br/>解析 slide relationship -> ppt/media/*<br/>逐张上传 PPTX 图片"]
        P9 --> P14["若 uploadImage 存在<br/>sheet.getImages() / workbook.getImage()<br/>逐张上传 XLSX 图片"]

        P11 --> P15["得到 Markdown"]
        P12 --> P15
        P13 --> P15
        P14 --> P15
        P10 --> P15

        P15 --> P16{"解析结果是否为空?"}
        P16 -- "是" --> P17["抛出 BadRequestException<br/>文件解析结果为空"]
        P16 -- "否" --> P18["返回 parsedContent(Markdown)"]
    end

    P18 --> L{"解析阶段是否抛错?"}
    L -- "是" --> M["DocumentService 捕获异常<br/>记录日志后抛出 BadRequestException<br/>文件解析失败: message"]
    L -- "否" --> N{"RustFS.isEnabled()?"}

    N -- "否" --> O["跳过原文件上传<br/>fileUrl = null<br/>记录 warn 日志"]
    N -- "是" --> Q["RustfsService.uploadBytes(file.buffer)<br/>prefix = documents"]

    subgraph R["RustfsService 上传逻辑"]
        Q --> R1{"client 已初始化且启用?"}
        R1 -- "否" --> R2["抛出 ServiceUnavailableException"]
        R1 -- "是" --> R3["ensureBucket()<br/>HeadBucket -> 必要时 CreateBucket"]
        R3 --> R4["生成对象 key<br/>{prefix}/{yyyy}/{mm}/{dd}/{safeBase}-{uuid}{ext}"]
        R4 --> R5["PutObjectCommand 上传到 RustFS / S3 兼容存储"]
        R5 --> R6["返回 public URL"]
    end

    R2 --> S["DocumentService 捕获上传异常<br/>抛出 BadRequestException<br/>原文件上传失败: message"]
    R6 --> T["得到 fileUrl"]
    O --> U["titleFromFilename(originalFilename)"]
    T --> U

    U --> V["DocumentService.create()<br/>状态固定为 Draft<br/>组装 categoryId/teamId/authorId/tags/remark/createBy/isPublic"]

    subgraph W["create() 持久化链路"]
        V --> W1["nextSnowflakeId() 生成 documentId"]
        W1 --> W2["countWords(content)<br/>buildContentSummary(content)"]
        W2 --> W3["MongoDB: contentModel.create()<br/>写入 document_content<br/>保存 Markdown 正文/摘要/长度/version"]
        W3 --> W4["拿到 Mongo ObjectId -> contentId"]
        W4 --> W5["PostgreSQL: em.create(DocumentEntity)<br/>写入 kh_document 元数据"]
        W5 --> W6{"Postgres 保存成功?"}
        W6 -- "否" --> W7["回滚: deleteOne({_id: contentDoc._id})<br/>删除刚写入的 Mongo 正文后抛错"]
        W6 -- "是" --> W8["返回 created 文档对象"]
    end

    W7 --> X["请求失败，异常继续向上抛出"]
    W8 --> Y["组装接口响应<br/>documentId/title/fileUrl/fileSize/fileExtension/contentLength/contentPreview/status"]
    Y --> Z["返回 200 响应<br/>status = Draft"]
```

## 链路说明

- 入口在 [src/document/document.controller.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/document.controller.ts:33)，真正业务主线在 [src/document/document.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/document.service.ts:279)。
- 文件解析分发由 [src/document/parser/file-parser.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/parser/file-parser.service.ts:31) 统一完成，图片上传回调也在这里注入到各 parser。
- 原文件上传和 parser 中的图片上传最终都走 [src/storage/rustfs.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/storage/rustfs.service.ts:123)。
- 正文先写 Mongo，再写 Postgres 元数据；如果 Postgres 保存失败，会删除刚写入的 Mongo 正文，避免只落一半数据。

## 文档发布与索引构建流程

上传解析接口只负责创建草稿，发布是独立的状态变更和异步知识管线触发过程。发布接口为 `PUT /documents/:id/publish`，当前不经过审核：

```mermaid
flowchart TD
    A[客户端点击发布] --> B[DocumentController.publish]
    B --> C[DocumentService.publish]
    C --> D{文档存在且未删除?}
    D -- 否 --> E[返回 404]
    D -- 是 --> F{当前状态为 Draft 或 Published?}
    F -- 否 --> G[返回 400：当前状态不允许发布]
    F -- 是 --> H[校验文档归属权限]
    H --> I[PostgreSQL 更新 status=Published<br/>publishTime=当前时间]
    I --> J[MongoDB 按 contentId 读取正文]
    J --> K[生成 pipelineRunId]
    K --> L{并行投递三类异步任务}

    subgraph MQ[DocumentPipelinePublisher]
      L --> M[RAG_REINDEX<br/>按 documentId 重建分块和向量]
      L --> N[SEARCH_INDEX<br/>按 documentId 重建 ES 文档索引]
      L --> O[KG_EXTRACT<br/>按 documentId 同步 Neo4j 文档图谱]
    end

    M --> P{RabbitMQ 投递成功?}
    N --> P
    O --> P
    P -- 是 --> Q[消息进入 RabbitMQ]
    P -- 否 --> R[写入 PostgreSQL kh_mq_outbox]
    R --> S[后台定时补投]
    S --> Q

    Q --> Y[发布侧投递完成]
    R --> Y
    Y --> X[接口返回已发布文档和 pipelineRunId<br/>索引构建仍在后台进行]

    Q -. 异步 .-> T{消费者按任务类型处理}
    T --> U[RAG：回源 PG+Mongo<br/>分块 → embedding → ES kh_chunk]
    T --> V[Search：回源 PG+Mongo<br/>写入 ES kh_document]
    T --> W[KG：回源 PG+Mongo<br/>写入 Neo4j Document/Page/Block/Section/Chunk]
```

### 发布流程关键点

1. **先发布，后建索引**：PostgreSQL 状态先变为 `Published`，索引构建通过 RabbitMQ 异步执行。接口不会等待 RAG、Search、KG 全部完成。
2. **消息只携带 ID**：RAG、Search、KG 消息不携带正文快照，而是由消费端根据 `documentId` 回源读取 PostgreSQL 元数据和 MongoDB 正文，避免消息过大或使用过期正文。
3. **投递失败不回滚发布状态**：RabbitMQ 不可用时，消息写入 PostgreSQL `kh_mq_outbox`，由后台补投；因此“文档已发布”和“索引已完成”是两个不同状态。
4. **重复发布会重建索引**：已发布文档再次调用发布接口也会刷新 `publishTime` 并重新投递 RAG、Search、KG 任务。
5. **更新已发布文档会重建**：`PATCH /documents/:id` 修改正文、标题、摘要、分类、标签等影响检索的字段时，会重新触发发布后管线。
6. **下架或删除会清理下游数据**：从 `Published` 变为草稿/归档，或执行软删除时，会投递 RAG、Search、KG 删除消息，清理向量、全文索引和图谱。

### 关键代码

- 发布入口：[src/document/document.controller.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.controller.ts:107)
- 发布状态变更与触发：[src/document/document.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:418)
- 发布/下架分支：[src/document/document.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/document/document.service.ts:351)
- 三类 MQ 消息生产：[src/mq/document-pipeline.publisher.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.publisher.ts:39)
- RabbitMQ 消费分流：[src/mq/document-pipeline.consumer.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/document-pipeline.consumer.ts:42)
- 失败消息补投：[src/mq/mq-outbox.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/mq/mq-outbox.service.ts:13)
