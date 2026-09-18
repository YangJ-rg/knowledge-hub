# `POST /documents/upload/parse` 全链路 Mermaid 图

**一句话概括：** 上传解析链路就是“接收文件 → 判断格式 → 优先使用 MinerU 解析 → 失败时使用内置解析器 → 保存原文件和解析正文 → 创建草稿文档”。

**先记住两个结果：** Markdown 是后续检索和问答真正使用的正文；原文件 URL 只是方便下载或查看的存档地址。即使 RustFS 没有启用，只要正文解析成功，文档仍然可以创建。

```mermaid
flowchart TD
    A["客户端提交 multipart/form-data<br/>POST /documents/upload/parse<br/>字段：file + UploadParseDto"] --> B["调用文档上传解析接口<br/>（DocumentController.uploadAndParse）"]
    B --> C["接收 file 字段并限制文件大小 50MB"]
    C --> D{"是否拿到上传文件？"}
    D -- "否" --> E["返回请求参数错误<br/>请上传文件（form-data 字段名：file）"]
    D -- "是" --> F["调用文档服务创建文档<br/>（DocumentService.uploadAndCreateDocument）"]

    F --> G["校验上传文件内容不能为空"]
    G --> H["解码原始文件名并获取扩展名"]
    H --> I{"文件解析服务是否支持该扩展名？"}
    I -- "否" --> J["返回请求参数错误<br/>提示支持的文件扩展名列表"]
    I -- "是" --> K["调用详细文件解析服务并传入文件内容"]

    subgraph P["文件解析服务的格式分流"]
        K --> P1["创建图片上传器"]
        P1 --> P2{"RustFS 是否启用?"}
        P2 -- "否" --> P3["不启用图片上传<br/>解析器仅输出文本和表格"]
        P2 -- "是" --> P4["准备图片上传函数<br/>调用 RustFS 上传图片资源"]

        P3 --> P5{"MinerU 是否开启且支持该扩展名？"}
        P4 --> P5

        P5 -- "是" --> MU1["调用 MinerU 解析服务<br/>POST /file_parse"]
        MU1 --> MU2{"MinerU 成功且 Markdown 非空？"}
        MU2 -- "是" --> MU3["返回 MinerU 解析结果<br/>Markdown、分块、资源和元数据"]
        MU2 -- "否" --> MU4["记录警告和降级原因"]
        P5 -- "否" --> BI{"是否使用内置解析器按扩展名分发？"}
        MU4 --> BI

        BI -- "pdf" --> P6["解析 PDF 文件<br/>提取分页文本和可选图片/表格"]
        BI -- "docx" --> P7["解析 DOCX 文件<br/>转换 HTML 后生成 Markdown"]
        BI -- "pptx" --> P8["解析 PPTX 文件<br/>优先 XML 提取，失败则降级"]
        BI -- "xlsx" --> P9["解析 XLSX 文件<br/>优先电子表格库，失败则降级"]
        BI -- "txt / md" --> P10["直接读取纯文本文件"]

        P6 --> P11["如果启用图片上传<br/>逐页上传 PDF 图片，失败只记录警告"]
        P7 --> P12["转换 DOCX 图片并上传<br/>单张失败返回空地址，后续清理"]
        P8 --> P13["解析 PPTX 图片关系并逐张上传资源"]
        P9 --> P14["读取 XLSX 图片并逐张上传资源"]

        P11 --> P15["得到统一 Markdown 文本"]
        P12 --> P15
        P13 --> P15
        P14 --> P15
        P10 --> P15
        MU3 --> P15

        P15 --> P16{"解析结果是否为空？"}
        P16 -- "是" --> P17["抛出 BadRequestException<br/>文件解析结果为空"]
        P16 -- "否" --> P18["返回解析结果<br/>Markdown、来源、分块、资源和元数据"]
    end

    P18 --> L{"解析阶段是否发生错误？"}
    L -- "是" --> M["文档服务捕获异常并记录日志<br/>返回“文件解析失败”错误"]
    L -- "否" --> N{"是否启用原文件存储（RustFS）？"}

    N -- "否" --> O["跳过原文件上传<br/>不生成文件地址并记录警告"]
    N -- "是" --> Q["上传原文件到 RustFS 存储"]

    subgraph R["RustFS 原文件上传逻辑"]
        Q --> R1{"存储客户端是否已初始化且启用？"}
        R1 -- "否" --> R2["返回存储服务不可用错误"]
        R1 -- "是" --> R3["确认存储桶存在<br/>不存在时创建存储桶"]
        R3 --> R4["生成唯一对象路径"]
        R4 --> R5["上传到 RustFS 或 S3 兼容存储"]
        R5 --> R6["返回文件访问地址"]
    end

    R2 --> S["文档服务捕获上传异常<br/>返回原文件上传失败错误"]
    R6 --> T["得到原文件访问地址"]
    O --> U["从原始文件名生成文档标题"]
    T --> U

    U --> V["创建文档元数据并设为草稿状态<br/>组装分类、团队、作者、标签等字段"]

    subgraph W["文档持久化链路"]
        V --> W1["生成文档唯一 ID"]
        W1 --> W2["统计正文词数并生成内容摘要"]
        W2 --> W3["写入 MongoDB 文档正文<br/>保存 Markdown、来源、分块、资源和版本"]
        W3 --> W4["取得 MongoDB 正文 ID"]
        W4 --> W5["写入 PostgreSQL 文档元数据"]
        W5 --> W6{"PostgreSQL 是否保存成功？"}
        W6 -- "否" --> W7["执行回滚<br/>删除刚写入的 MongoDB 正文"]
        W6 -- "是" --> W8["返回已创建的文档对象"]
    end

    W7 --> X["请求失败，异常继续向上抛出"]
    W8 --> Y["组装接口响应<br/>文档 ID、标题、文件地址、内容预览和解析统计"]
    Y --> Z["返回成功响应<br/>文档状态为草稿"]

    %% @link A #/docs/upload-parse-flow?section=upload-request-validation "查看 multipart 上传请求"
    %% @link B #/docs/upload-parse-flow?section=upload-request-validation "查看控制器入口"
    %% @link C #/docs/upload-parse-flow?section=upload-request-validation "查看文件拦截与大小限制"
    %% @link D #/docs/upload-parse-flow?section=upload-request-validation "查看上传文件判空"
    %% @link E #/docs/upload-parse-flow?section=upload-request-validation "查看缺少文件异常"
    %% @link F #/docs/upload-parse-flow?section=upload-request-validation "查看业务服务入口"
    %% @link G #/docs/upload-parse-flow?section=parse-dispatch "查看文件 Buffer 校验"
    %% @link H #/docs/upload-parse-flow?section=parse-dispatch "查看文件名解码与扩展名提取"
    %% @link I #/docs/upload-parse-flow?section=parse-dispatch "查看格式支持判断"
    %% @link J #/docs/upload-parse-flow?section=parse-dispatch "查看不支持格式异常"
    %% @link K #/docs/upload-parse-flow?section=parse-dispatch "查看统一 parseDetailed 调用"
    %% @link P1 #/docs/upload-parse-flow?section=parser-image-flow "查看图片上传器创建"
    %% @link P2 #/docs/upload-parse-flow?section=parser-image-flow "查看图片存储启用判断"
    %% @link P3 #/docs/upload-parse-flow?section=parser-image-flow "查看纯文本解析模式"
    %% @link P4 #/docs/upload-parse-flow?section=parser-image-flow "查看解析图片上传回调"
    %% @link P5 #/docs/mineru-integration-plan?section=provider-routing "查看 MinerU 提供方路由条件"
    %% @link MU1 #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU /file_parse 调用"
    %% @link MU2 #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU 成功判定"
    %% @link MU3 #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU 结构化解析结果"
    %% @link MU4 #/docs/mineru-integration-plan?section=builtin-fallback "查看 MinerU 失败降级"
    %% @link BI #/docs/parser-markdown-conversion?section=builtin-routing "查看内置解析器分流"
    %% @link P6 #/docs/parser-markdown-conversion?section=pdf "查看 PDF 解析"
    %% @link P7 #/docs/parser-markdown-conversion?section=docx "查看 DOCX 解析"
    %% @link P8 #/docs/parser-markdown-conversion?section=pptx "查看 PPTX 解析"
    %% @link P9 #/docs/parser-markdown-conversion?section=xlsx "查看 XLSX 解析"
    %% @link P10 #/docs/parser-markdown-conversion?section=plain-text "查看 TXT 与 Markdown 解析"
    %% @link P11 #/docs/parser-markdown-conversion?section=pdf-images "查看 PDF 图片处理"
    %% @link P12 #/docs/parser-markdown-conversion?section=docx-images "查看 DOCX 图片处理"
    %% @link P13 #/docs/parser-markdown-conversion?section=pptx-images "查看 PPTX 图片处理"
    %% @link P14 #/docs/parser-markdown-conversion?section=xlsx-images "查看 XLSX 图片处理"
    %% @link P15 #/docs/upload-parse-flow?section=parser-result-validation "查看 Markdown 汇合结果"
    %% @link P16 #/docs/upload-parse-flow?section=parser-result-validation "查看空解析结果判断"
    %% @link P17 #/docs/upload-parse-flow?section=parser-result-validation "查看空结果异常"
    %% @link P18 #/docs/upload-parse-flow?section=parser-result-validation "查看解析结果返回"
    %% @link L #/docs/upload-parse-flow?section=parse-error-boundary "查看解析异常边界"
    %% @link M #/docs/upload-parse-flow?section=parse-error-boundary "查看解析异常转换"
    %% @link N #/docs/upload-parse-flow?section=original-file-storage "查看原文件存储开关"
    %% @link O #/docs/upload-parse-flow?section=original-file-storage "查看跳过原文件上传"
    %% @link Q #/docs/upload-parse-flow?section=original-file-storage "查看原文件上传调用"
    %% @link R1 #/docs/upload-parse-flow?section=rustfs-upload "查看 RustFS 客户端校验"
    %% @link R2 #/docs/upload-parse-flow?section=rustfs-upload "查看存储不可用异常"
    %% @link R3 #/docs/upload-parse-flow?section=rustfs-upload "查看 Bucket 初始化"
    %% @link R4 #/docs/upload-parse-flow?section=rustfs-upload "查看对象 Key 生成"
    %% @link R5 #/docs/upload-parse-flow?section=rustfs-upload "查看 PutObject 上传"
    %% @link R6 #/docs/upload-parse-flow?section=rustfs-upload "查看公开 URL 返回"
    %% @link S #/docs/upload-parse-flow?section=original-file-storage "查看原文件上传失败处理"
    %% @link T #/docs/upload-parse-flow?section=original-file-storage "查看 fileUrl 结果"
    %% @link U #/docs/upload-parse-flow?section=document-persistence "查看默认标题生成"
    %% @link V #/docs/upload-parse-flow?section=document-persistence "查看文档创建入口"
    %% @link W1 #/docs/upload-parse-flow?section=document-persistence "查看文档 ID 生成"
    %% @link W2 #/docs/upload-parse-flow?section=document-persistence "查看字数与摘要生成"
    %% @link W3 #/docs/upload-parse-flow?section=document-persistence "查看 MongoDB 正文写入"
    %% @link W4 #/docs/upload-parse-flow?section=document-persistence "查看 contentId 取得"
    %% @link W5 #/docs/upload-parse-flow?section=document-persistence "查看 PostgreSQL 元数据写入"
    %% @link W6 #/docs/upload-parse-flow?section=document-persistence "查看 PostgreSQL 保存判断"
    %% @link W7 #/docs/upload-parse-flow?section=document-persistence "查看跨库补偿删除"
    %% @link W8 #/docs/upload-parse-flow?section=document-persistence "查看创建成功结果"
    %% @link X #/docs/upload-parse-flow?section=api-response "查看持久化失败响应"
    %% @link Y #/docs/upload-parse-flow?section=api-response "查看响应字段组装"
    %% @link Z #/docs/upload-parse-flow?section=api-response "查看成功响应"
```

## 链路说明 {#flow-notes}

- 入口在 [src/document/document.controller.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/document.controller.ts:33)，真正业务主线在 [src/document/document.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/document.service.ts:279)。
- 文件解析分发由 [src/document/parser/file-parser.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/document/parser/file-parser.service.ts:86) 的 `parseDetailed()` 统一完成：复杂文档优先走 MinerU，失败或未启用时降级内置 parser；图片上传回调也在这里注入到各 parser。详细 MinerU 行为见[MinerU 解析集成](./mineru-integration-plan.md#goal)。
- 原文件上传和 parser 中的图片上传最终都走 [src/storage/rustfs.service.ts](/Users/yangjia/project/agent/knowledge-hub-backend/src/storage/rustfs.service.ts:123)。
- 正文先写 Mongo，再写 Postgres 元数据；如果 Postgres 保存失败，会删除刚写入的 Mongo 正文，避免只落一半数据。

## 请求入口与上传校验 {#upload-request-validation}

**节点职责：** 接收上传请求，确认请求中确实有文件，并在进入解析流程前完成基础校验。

**输入：** `multipart/form-data` 请求、文件字段 `file` 和 `UploadParseDto` 中的文档元数据。

**处理过程：**

1. 客户端提交 `POST /documents/upload/parse` 请求。
2. `DocumentController.uploadAndParse()` 接收请求，并将文件和元数据交给文档业务服务。
3. 上传拦截器读取 `file` 字段，并在业务逻辑开始前限制文件大小为 50 MB。
4. 如果没有拿到文件，立即返回请求参数错误，并提示表单字段必须叫 `file`。
5. 校验通过后进入 `uploadAndCreateDocument()`，开始“解析文件、保存原文件、创建文档”的主流程。

**通俗理解：** 这一段相当于前台收件：先确认“有没有文件”和“文件不能太大”，合格后才交给后面的解析人员处理。

**异常边界：** 缺少文件或文件超过限制时，请求在解析开始前就失败，不会创建文档记录。

**代码位置：** `src/document/document.controller.ts`、`src/document/document.service.ts`。

## 文件名、格式与解析调度 {#parse-dispatch}

**节点职责：** 判断文件类型，并把不同格式的文件交给统一的解析入口。

**输入：** 已通过上传校验的文件名、文件内容 Buffer 和文件大小。

**处理过程：**

1. 检查文件内容是否存在，避免把空文件交给解析器。
2. 修复上传过程中可能出现的文件名编码问题，并从真实文件名中提取小写扩展名。
3. 通过 `FileParserService.isSupported()` 判断格式是否受支持；不支持时返回当前允许的扩展名列表。
4. 支持的文件统一进入 `parseDetailed()`。调用方只需要等待统一的解析结果，不需要了解 PDF、DOCX 或 XLSX 的具体解析实现。

**输出：** 解析器返回 Markdown 正文，以及 `provider`、`blocks`、`assets`、`meta` 等结构化信息。

**通俗理解：** 这一段像“分拣中心”：先看文件后缀，再把文件送到正确的处理线路，而不是让每个接口自己判断怎么解析。

**代码位置：** `src/document/parser/file-parser.service.ts#parseDetailed`、`#isSupported`。

## 解析器与图片上传 {#parser-image-flow}

**节点职责：** 选择 MinerU 或内置解析器完成正文解析，并在可用时保存文档中的图片资源。

**输入：** 文件扩展名、文件内容，以及 `MINERU_ENABLED`、`MINERU_EXTENSIONS` 和 RustFS 配置。

**处理过程：**

1. 解析器先准备图片上传回调，并检查 RustFS 是否启用。RustFS 未启用时，正文和表格仍然可以解析，只是不保存提取出的图片。
2. 当 MinerU 已开启、扩展名在允许列表中且客户端可用时，优先调用 MinerU 的 `/file_parse` 接口。
3. MinerU 只有在调用成功且返回非空 Markdown 时才算成功；成功结果会保留 Markdown、分块、资源和元数据。
4. MinerU 未启用、超时、不可用、异常或返回空内容时，记录警告和降级原因，然后转入内置解析器。MinerU 失败不会直接导致上传请求失败。
5. 内置解析器根据扩展名处理 PDF、DOCX、PPTX、XLSX、TXT 和 Markdown 文件。
6. 各格式解析器可以提取图片并上传到 RustFS。单张图片上传失败一般只记录警告，不影响正文解析。

**通俗理解：** MinerU 是优先使用的“高级解析器”，内置解析器是稳定的“备用方案”。高级方案暂时不可用时，系统仍会尽量把文件正文解析出来。

**代码位置：** `src/document/parser/file-parser.service.ts`、`src/document/parser/mineru-parser.service.ts`、`src/storage/rustfs.service.ts`。

## 解析结果校验 {#parser-result-validation}

**节点职责：** 把不同解析器的结果统一成可保存的格式，并确认正文确实有内容。

**处理过程：**

1. 各格式解析器的结果汇合成统一的 Markdown 文本。
2. 去掉空白后，如果正文仍然为空，则返回“文件解析结果为空”的错误。
3. 如果正文非空，返回包含 Markdown、`provider`、`blocks`、`assets` 和 `meta` 的 `ParseResult`。
4. `DocumentService` 使用 Markdown 作为文档正文，同时保留其他结构化信息，供后续图片展示、分块和索引构建使用。

**通俗理解：** 解析器不只是“读出文字”，还要做一次验收：如果最终没有任何有效内容，就不能把它当成成功文档保存。

**代码位置：** `src/document/parser/file-parser.service.ts`、`src/document/document.service.ts`。

## 解析异常边界 {#parse-error-boundary}

**节点职责：** 把解析器内部异常转换成调用方能看懂的错误，并阻止半成品文档继续保存。

解析阶段发生异常时，节点 L 会捕获错误，节点 M 记录原始日志并返回“文件解析失败”。此时不会上传原文件，也不会创建 MongoDB 正文或 PostgreSQL 文档记录。

**通俗理解：** 只要正文还没有可靠解析出来，系统就不会先创建一个看起来成功、实际没有内容的文档。

**代码位置：** `src/document/document.service.ts#uploadAndCreateDocument`。

## 原文件存储 {#original-file-storage}

**节点职责：** 在保存文档正文前，按配置决定是否保存用户上传的原始文件。

**处理过程：**

1. RustFS 未启用时，系统允许继续创建文档，原文件地址记为 `null`，并记录一条警告。
2. RustFS 启用时，把原始文件内容上传到 `documents` 目录前缀。
3. 原文件上传成功后得到 `fileUrl`，后续文档记录会保存这个地址。
4. 原文件上传失败会终止本次文档创建，并转换成“原文件上传失败”错误。

**通俗理解：** 原始文件是“存档件”，不是问答必须依赖的正文。存储功能关闭时，系统仍可以保存解析后的正文；但如果已经开启存储却上传失败，就不能假装文档创建成功。

**代码位置：** `src/document/document.service.ts`、`src/storage/rustfs.service.ts`。

## RustFS 上传内部流程 {#rustfs-upload}

**节点职责：** 将原文件或解析图片写入 RustFS，并返回可以保存到文档记录中的访问地址。

**处理过程：**

1. 检查存储客户端是否已初始化且处于启用状态；如果不可用，返回存储服务不可用错误。
2. 先确认存储桶存在，不存在时创建存储桶，确保后续有可写入的容器。
3. 使用目录前缀、日期、安全文件名和随机 ID 生成唯一对象路径，降低重名覆盖风险。
4. 通过 S3 兼容接口上传文件字节和内容类型。
5. 上传成功后，根据存储配置返回文件访问地址。

**通俗理解：** 这部分就是“把文件放进对象存储柜”：先确认柜子可用，再生成不会撞名的存放位置，最后返回取件地址。

**代码位置：** `src/storage/rustfs.service.ts#uploadBytes`。

## 文档持久化与跨库补偿 {#document-persistence}

**节点职责：** 保存解析后的正文和文档元数据，并在 MongoDB 与 PostgreSQL 之间出现一边成功、一边失败时进行补偿。

**处理过程：**

1. 根据文件名生成默认标题，补齐分类、团队、作者、标签和可见性等信息；新文档初始状态固定为 `Draft`。
2. 生成 Snowflake 文档 ID，并计算正文词数和摘要。
3. 先将 Markdown 正文、解析来源、分块、图片资源和元数据写入 MongoDB `document_content`，取得正文 `contentId`。
4. 再将文档标题、状态、权限和 `contentId` 写入 PostgreSQL 文档表。
5. 如果 PostgreSQL 保存失败，删除刚写入的 MongoDB 正文，避免只保存半份数据。这是代码显式执行的补偿操作，不是跨数据库事务。
6. 两边都保存成功后，返回已创建的文档对象。

**通俗理解：** 正文和文档信息分开存储：MongoDB 保存“大正文”，PostgreSQL 保存“目录卡片”。系统先保存正文，再保存目录卡片；目录卡片保存失败时，会把刚才的正文删掉，尽量保持数据一致。

**代码位置：** `src/document/document.service.ts#create`、`src/document/document.service.ts#uploadAndCreateDocument`。

## 接口响应 {#api-response}

**成功情况：** 节点 Y 将创建结果整理成接口响应，包含文档 ID、标题、文件地址、文件大小、扩展名、正文长度、内容预览、解析来源和解析统计；节点 Z 返回 `200`，新文档状态为 `Draft`。

**失败情况：** 节点 X 表示持久化阶段出现异常，错误继续向上抛出，请求失败，调用方不会收到一个伪成功的文档结果。
