# 知识库入库构建流程

本页把知识库入库拆成上传任务、正文解析、存储、索引、完成确认和失败恢复六层子流程。点击主图节点进入子流程，再点击子流程节点查看原子步骤。

## 入库主流程 {#flow}

```mermaid
flowchart TB
  A[上传文档] --> B[创建上传任务]
  B --> C[校验文件与权限]
  C --> D[调用 MinerU 解析]
  D --> E{解析是否成功}
  E -->|成功| F[生成 Markdown 与资源]
  E -->|失败| G[内置解析器降级]
  G --> F
  F --> H[保存原文件与文档元数据]
  H --> I[切片并生成 Embedding]
  I --> J[写入 Elasticsearch 文档与分片索引]
  J --> K[写入 Neo4j 图谱]
  K --> L[标记知识库就绪]
  E -->|不可恢复| X[记录失败并支持重试]
%% @link A #/docs/knowledge-base-ingestion?section=upload-task-flow
%% @link B #/docs/knowledge-base-ingestion?section=upload-task-flow
%% @link C #/docs/knowledge-base-ingestion?section=upload-task-flow
%% @link D #/docs/knowledge-base-ingestion?section=parse-flow
%% @link E #/docs/knowledge-base-ingestion?section=parse-flow
%% @link F #/docs/knowledge-base-ingestion?section=parse-flow
%% @link G #/docs/knowledge-base-ingestion?section=parse-flow
%% @link H #/docs/knowledge-base-ingestion?section=storage-flow
%% @link I #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link J #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link K #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link L #/docs/knowledge-base-ingestion?section=completion-flow
%% @link X #/docs/knowledge-base-ingestion?section=failure-recovery-flow
```

## 上传任务子流程 {#upload-task-flow}

```mermaid
flowchart TB
  U1[接收 multipart 文件] --> U2[检查文件名、类型和大小]
  U2 --> U3[校验知识库权限]
  U3 --> U4[生成上传任务记录]
  U4 --> U5[保存待处理状态]
  U5 --> U6[投递解析任务]
%% @link U1 #/docs/knowledge-base-ingestion?section=upload-receive
%% @link U2 #/docs/knowledge-base-ingestion?section=file-validation
%% @link U3 #/docs/knowledge-base-ingestion?section=kb-permission
%% @link U4 #/docs/knowledge-base-ingestion?section=task-create
%% @link U5 #/docs/knowledge-base-ingestion?section=pending-state
%% @link U6 #/docs/knowledge-base-ingestion?section=parse-dispatch
```

## 正文解析子流程 {#parse-flow}

```mermaid
flowchart TB
  P1[解析 Worker 领取任务] --> P2[读取原始文件]
  P2 --> P3[调用 MinerU]
  P3 --> P4{结果结构是否有效}
  P4 -->|有效| P5[提取 Markdown、图片和表格]
  P4 -->|无效或服务不可用| P6[选择内置解析器]
  P6 --> P7[按文件类型提取正文]
  P5 --> P8[统一 Markdown 结果]
  P7 --> P8
%% @link P1 #/docs/knowledge-base-ingestion?section=worker-claim
%% @link P2 #/docs/knowledge-base-ingestion?section=original-read
%% @link P3 #/docs/knowledge-base-ingestion?section=mineru-call
%% @link P4 #/docs/knowledge-base-ingestion?section=parse-result-validation
%% @link P5 #/docs/knowledge-base-ingestion?section=mineru-assets
%% @link P6 #/docs/knowledge-base-ingestion?section=parser-fallback
%% @link P7 #/docs/knowledge-base-ingestion?section=builtin-extract
%% @link P8 #/docs/knowledge-base-ingestion?section=markdown-normalize
```

## 文件与元数据存储子流程 {#storage-flow}

```mermaid
flowchart TB
  S1[生成安全对象键] --> S2[上传原文件到对象存储]
  S2 --> S3[保存文档元数据]
  S3 --> S4[保存 Markdown 和资源引用]
  S4 --> S5[更新上传任务进度]
%% @link S1 #/docs/knowledge-base-ingestion?section=object-key
%% @link S2 #/docs/knowledge-base-ingestion?section=original-storage
%% @link S3 #/docs/knowledge-base-ingestion?section=document-metadata
%% @link S4 #/docs/knowledge-base-ingestion?section=parsed-content-storage
%% @link S5 #/docs/knowledge-base-ingestion?section=task-progress
```

## 索引构建子流程 {#index-build-flow}

```mermaid
flowchart TB
  I1[读取规范化 Markdown] --> I2[按长度和语义边界切片]
  I2 --> I3[为分片生成 Embedding]
  I2 --> I4[构造 BM25 检索文本]
  I3 --> I5[写入 kh_chunk]
  I4 --> I5
  I5 --> I6[写入 kh_document]
  I6 --> I7[抽取实体和关系]
  I7 --> I8[写入 Neo4j]
%% @link I1 #/docs/knowledge-base-ingestion?section=index-input
%% @link I2 #/docs/knowledge-base-ingestion?section=document-chunking
%% @link I3 #/docs/knowledge-base-ingestion?section=chunk-embedding
%% @link I4 #/docs/knowledge-base-ingestion?section=bm25-text
%% @link I5 #/docs/knowledge-base-ingestion?section=chunk-index
%% @link I6 #/docs/knowledge-base-ingestion?section=document-index
%% @link I7 #/docs/knowledge-base-ingestion?section=entity-relation-extract
%% @link I8 #/docs/knowledge-base-ingestion?section=graph-write
```

## 入库完成确认子流程 {#completion-flow}

```mermaid
flowchart TB
  C1[检查文档记录] --> C2[检查分片与索引数量]
  C2 --> C3[检查图谱写入结果]
  C3 --> C4{核心产物是否完整}
  C4 -->|是| C5[更新状态为 ready]
  C4 -->|否| C6[转入失败恢复]
  C5 --> C7[允许知识库参与检索]
%% @link C1 #/docs/knowledge-base-ingestion?section=document-record-check
%% @link C2 #/docs/knowledge-base-ingestion?section=index-count-check
%% @link C3 #/docs/knowledge-base-ingestion?section=graph-result-check
%% @link C4 #/docs/knowledge-base-ingestion?section=artifact-completeness
%% @link C5 #/docs/knowledge-base-ingestion?section=ready-update
%% @link C6 #/docs/knowledge-base-ingestion?section=failure-recovery-flow
%% @link C7 #/docs/knowledge-base-ingestion?section=kb-searchable
```

## 失败与重试子流程 {#failure-recovery-flow}

```mermaid
flowchart TB
  F1[捕获步骤异常] --> F2[记录失败阶段与错误信息]
  F2 --> F3{错误是否可重试}
  F3 -->|是| F4[保留原文件和任务上下文]
  F4 --> F5[用户或系统发起重试]
  F5 --> F6[从安全步骤重新执行]
  F3 -->|否| F7[标记终态失败并提示处理方式]
%% @link F1 #/docs/knowledge-base-ingestion?section=error-capture
%% @link F2 #/docs/knowledge-base-ingestion?section=error-record
%% @link F3 #/docs/knowledge-base-ingestion?section=retry-classification
%% @link F4 #/docs/knowledge-base-ingestion?section=retry-context
%% @link F5 #/docs/knowledge-base-ingestion?section=retry-trigger
%% @link F6 #/docs/knowledge-base-ingestion?section=safe-resume
%% @link F7 #/docs/knowledge-base-ingestion?section=terminal-failure
```

## 原子步骤说明

### 接收上传文件 {#upload-receive}

接口接收文件、知识库标识和上传参数，不在请求线程内完成全部解析。

### 文件校验 {#file-validation}

校验扩展名、MIME、大小、空文件和危险文件名。

### 知识库权限 {#kb-permission}

确认当前用户对目标知识库拥有写入权限。

### 创建任务 {#task-create}

生成可查询的任务标识，保存文件名、知识库和初始状态。

### 待处理状态 {#pending-state}

任务先进入 pending，前端可通过任务接口恢复进度。

### 投递解析 {#parse-dispatch}

把任务交给异步处理链，避免上传请求长时间阻塞。

### Worker 领取 {#worker-claim}

处理器将任务切到 processing，并记录当前处理阶段。

### 读取原文件 {#original-read}

从受控临时文件或对象存储读取原始内容。

### MinerU 调用 {#mineru-call}

对适合的 PDF 或复杂文档调用 MinerU 服务。

### 解析结果校验 {#parse-result-validation}

检查状态码、正文、资源清单和返回结构，不能只看请求是否成功。

### MinerU 资源提取 {#mineru-assets}

收集 Markdown、图片、表格和它们之间的引用。

### 解析器降级 {#parser-fallback}

MinerU 不可用或结果无效时，根据文件类型选择内置解析器。

### 内置正文提取 {#builtin-extract}

由项目内解析器处理文本、Office、HTML 等受支持格式。

### Markdown 规范化 {#markdown-normalize}

统一标题、空白、图片路径和表格表示，形成后续索引的唯一输入。

### 安全对象键 {#object-key}

使用系统生成的对象键，避免直接信任用户文件路径。

### 原文件存储 {#original-storage}

保存原始文件以支持下载、重新解析和审计。

### 文档元数据 {#document-metadata}

保存知识库归属、文件信息、解析状态和对象存储引用。

### 解析内容存储 {#parsed-content-storage}

保存规范化 Markdown 及图片、表格等资源的引用关系。

### 任务进度 {#task-progress}

在存储、解析、索引等阶段更新可恢复的任务状态。

### 索引输入 {#index-input}

索引任务只消费已经校验和规范化的 Markdown。

### 文档切片 {#document-chunking}

按长度、标题和语义边界生成可独立召回的分片。

### 分片向量 {#chunk-embedding}

调用 Embedding 模型把分片转换为向量。

### BM25 文本 {#bm25-text}

为关键词检索保留标题、正文和增强关键词字段。

### 分片索引 {#chunk-index}

把分片正文、向量、权限字段和文档关联写入 kh_chunk。

### 文档索引 {#document-index}

把文档级标题、摘要、状态和权限写入 kh_document。

### 实体关系抽取 {#entity-relation-extract}

从文档内容识别实体、概念和关系候选。

### 图谱写入 {#graph-write}

以幂等方式把实体关系同步到 Neo4j。

### 文档记录检查 {#document-record-check}

确认文档主记录、归属和解析状态存在。

### 索引数量检查 {#index-count-check}

确认应有分片已经进入 Elasticsearch，避免只有 ready 状态没有数据。

### 图谱结果检查 {#graph-result-check}

记录图谱成功、跳过或降级结果；图谱非核心时可按策略降级。

### 产物完整性 {#artifact-completeness}

综合文档、分片、索引和必要资源判断入库是否完整。

### ready 更新 {#ready-update}

仅在核心产物成功后把知识库或文档状态设为 ready。

### 可参与检索 {#kb-searchable}

ready 且权限匹配的知识库才进入检索候选。

### 异常捕获 {#error-capture}

每个阶段设置错误边界，避免异常被吞掉。

### 错误记录 {#error-record}

记录失败步骤、可读错误、内部错误码和重试次数。

### 重试分类 {#retry-classification}

网络抖动和临时服务不可用通常可重试，非法文件通常不可重试。

### 重试上下文 {#retry-context}

保留任务、原文件和已完成产物，避免用户重复上传。

### 重试触发 {#retry-trigger}

重试可由用户点击或受限次数的后台策略发起。

### 安全恢复 {#safe-resume}

从可幂等执行的阶段恢复，并避免重复文档和重复索引。

### 终态失败 {#terminal-failure}

超出重试次数或输入不合法时标记 failed，并展示处理建议。

进一步的源码级说明见[上传与解析全链路](upload-parse-flow.md#upload-request-validation)和[语义检索与关键词检索](semantic-vector-retrieval.md#index-lifecycle)；上传任务的生命周期仍可从“文档上传任务”菜单继续阅读。
## 父子分块策略

索引构建采用“子块召回、父块补全”的两级结构。普通文本子块当前按 512 tokens 目标、64 tokens 重叠切分；表格和代码等保护型块使用子块配置（默认约 450 tokens），并保留标题路径、表头/分隔线和完整代码围栏。所有子块用于生成 Embedding 并写入 `kh_chunk`；相邻子块按一级/二级标题和 1600 tokens 目标聚合成父块，父块最多约 2200 tokens，写入不带向量的 `kh_parent_chunk`。

```mermaid
flowchart LR
  A[Markdown 正文] --> B[结构保护与子块切分]
  B --> C[子块 Embedding]
  C --> D[(kh_chunk)]
  B --> E[按章节聚合父块]
  E --> F[(kh_parent_chunk)]
  D --> G[向量/BM25 召回]
  G --> H[通过 parentChunkId 回填父块上下文]
  F --> H
  H --> I[回答生成]
%% @link A #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link B #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link C #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link D #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link E #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link F #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link G #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link H #/docs/knowledge-base-ingestion?section=index-build-flow
%% @link I #/docs/knowledge-base-ingestion?section=index-build-flow
```

父子块共享文档权限、版本和构建指纹。重建文档时先按 `document_id` 清理两个索引，再分别写入子块和父块，避免旧父块残留。检索阶段只对 `kh_chunk` 做向量和关键词检索，不增加父块 embedding 成本；RRF/Cross-Encoder 排序完成后批量读取父块，将章节背景拼接到回答上下文中，同时保留子块作为命中证据。

可通过以下环境变量调整策略：`RAG_PARENT_CHILD_CHUNKING_ENABLED`、`RAG_PARENT_CHUNK_SIZE`、`RAG_PARENT_CHUNK_OVERLAP`、`RAG_CHILD_CHUNK_SIZE`、`RAG_CHILD_CHUNK_OVERLAP`、`RAG_PARENT_CONTEXT_ENABLED`、`RAG_ADJACENT_CHUNK_COUNT`。

### 子块拆分细则

子块是系统真正执行向量化、关键词检索和权限过滤的最小单元。实现入口为 [`ChunkingService.chunkParentChild()`](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:210)，其内部先调用 [`chunk()`](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/pipeline/chunking.service.ts:151) 完成结构化切分，再为每个子块补充父块关联信息。

#### 1. 普通文本子块

普通文本交给 `RecursiveCharacterTextSplitter`，长度函数不是字符数，而是 `js-tiktoken` 的真实 token 数。切分优先级为标题、段落、换行和句子边界；`keepSeparator=true` 尽量保留 Markdown 结构。当前默认目标为 512 tokens、重叠 64 tokens，因此相邻子块会保留上一块结尾的一小段上下文，降低语义在边界处被截断的概率。

例如一段约 1100 tokens 的正文，可能形成如下相邻子块：

```text
子块 1：第 1 ～ 512 token
子块 2：第 449 ～ 960 token
子块 3：第 897 ～ 1100 token
```

需要区分配置含义：当前实现中，普通文本切分器使用 `RAG_CHUNK_SIZE/RAG_CHUNK_OVERLAP`；`RAG_CHILD_CHUNK_SIZE/RAG_CHILD_CHUNK_OVERLAP` 主要用于表格、代码等保护型块以及后置超长兜底逻辑。

#### 2. 表格子块

`splitTableBlock()` 按“表头/分隔线 + 数据行”切分，不在任意字符位置截断。每个表格子块都会重新带上表头和 Markdown 分隔线，再逐行追加数据；当追加下一行会超过 token 上限时，先提交当前块，再以“表头 + 分隔线 + 当前行”开启下一块。因此单独召回任意表格子块时，仍能理解每一列的含义。表格不会使用普通文本的 64-token overlap，而是通过重复表头实现上下文延续。

#### 3. 代码子块

`splitCodeBlock()` 以完整代码行为最小拼接单位，不按标点或任意字符切断。每个子块都会保留 opening fence（如 ```` ```ts ````），flush 时自动补齐 closing fence，保证子块仍可独立识别和渲染；如果下一整行会超出上限，则从下一行开始新建子块。只有当单行代码本身就超过上限时，才进入统一的超长兜底逻辑。

#### 4. 标题上下文和超长兜底

系统通过 `headingStack` 维护 H1-H6 标题路径。子块正文没有标题时，会自动添加类似 `企业管理系统 > 用户管理 > 用户创建` 的 `headingPath` 前缀，并将此前缀 token 计入长度限制。过短的普通文本块（默认低于 80 tokens）仅在标题、页码和版面类型一致且合并后不超限时合并；仍超长的块先按句末标点/换行重组，单个片段仍超限时再按 token 逐字符硬拆分。

#### 5. 子块与父块关联

子块生成后写入 `chunkLevel=child`、`parentChunkId`、`parentIndex` 和 `childIndex`。同一一级/二级标题范围内的相邻子块按约 1600 tokens 聚合为父块，超过约 2200 tokens 或跨章节时结束当前父块。检索先命中子块，再通过 `parentChunkId` 回读父块内容补充回答上下文；子块保留为最终命中证据，父块只承担上下文扩展职责。
