# 代码库入库构建流程

本页把代码库入库拆成仓库配置、Git 同步、安全扫描与静态解析、业务词汇聚、索引持久化和失败恢复。点击节点可逐层查看。

## 常驻 Codex 全仓库分析

代码库索引完成后，可以通过 `POST /code/repositories/:id/analysis` 提交一次全仓库架构分析任务。任务由后端常驻 Worker 异步执行，状态写入 `kh_code_analysis_task`，前端可通过 `GET /code/repositories/:id/analysis` 轮询最新任务。

```mermaid
flowchart LR
  A[已授权且 ready 的代码库] --> B[创建 pending 分析任务]
  B --> C[Worker 持久化队列调度]
  C --> D[校验受控工作区与真实路径]
  D --> E[Codex 只读沙箱]
  E --> F[按需搜索和读取全仓库]
  F --> G[结构化架构/入口/依赖/风险结果]
  G --> H[PostgreSQL 保存 succeeded 结果]
  E --> I[超时或异常]
  I --> J[标记 failed 并保留错误原因]
%% @link A #/docs/code-repository-ingestion?section=codex-worker-entry
%% @link B #/docs/code-repository-ingestion?section=codex-worker-task
%% @link C #/docs/code-repository-ingestion?section=codex-worker-dispatch
%% @link D #/docs/code-repository-ingestion?section=codex-worker-workspace
%% @link E #/docs/code-repository-ingestion?section=codex-worker-sandbox
%% @link F #/docs/code-repository-ingestion?section=codex-worker-read
%% @link G #/docs/code-repository-ingestion?section=codex-worker-result
%% @link H #/docs/code-repository-ingestion?section=codex-worker-persist
%% @link I #/docs/code-repository-ingestion?section=codex-worker-failure
%% @link J #/docs/code-repository-ingestion?section=codex-worker-failure
```

Worker 不会把仓库内容一次性拼进 Prompt，也不会执行脚本、安装依赖或修改源码。远程仓库必须位于 `CODE_REPOSITORY_CLONE_ROOT` 下，本地默认库必须匹配 `CODE_REPOSITORY_DEFAULT_PATH`；数据库、对象存储、Git 私钥等后端敏感配置不会传给 Codex 子进程。Worker 优先读取 AI 智能问答侧栏中“代码分析模型”的加密配置（模型、Base URL 和 Key），未配置时才回退环境变量；Key 只在内存中解密并注入当前 Codex 子进程。Codex 不可用时，已有静态索引和常规代码问答链路仍可继续工作。

### Worker 任务入口 {#codex-worker-entry}

只有已经通过权限校验且状态为 `ready` 的代码库才能创建全仓库分析任务。

### Worker 任务记录 {#codex-worker-task}

任务写入 PostgreSQL 后立即返回 202，状态包括 pending、running、succeeded 和 failed。

### Worker 队列调度 {#codex-worker-dispatch}

常驻进程按并发上限从数据库轮询 pending 任务；数据库条件更新保证多实例不会重复领取同一任务。

### 脱敏工作区 {#codex-worker-workspace}

Worker 为每个任务创建临时工作区，跳过 `.git`、依赖、构建产物和凭据文件，并对文本中的密钥、Token、密码和私钥进行替换。

### 只读沙箱 {#codex-worker-sandbox}

Codex CLI 使用 `--sandbox read-only` 和临时 workspace，只允许搜索和读取，不能写入源码、安装依赖或启动项目。

### 全仓库工具读取 {#codex-worker-read}

模型通过目录遍历、`rg` 和文件读取工具分阶段查看完整仓库，避免单次 Prompt 超过上下文窗口。

### 结构化分析结果 {#codex-worker-result}

结果固定为摘要、架构、入口、依赖和风险五类字段，便于前端展示和后续检索复用。

### 结果持久化 {#codex-worker-persist}

成功结果写入 `kh_code_analysis_task.result`，并保留模型、进度、完成时间等任务元数据。

### Worker 失败处理 {#codex-worker-failure}

超时、进程退出或结果格式异常会标记任务失败并保留错误原因，不影响已有静态索引和常规代码问答。

## 入库主流程 {#flow}

```mermaid
flowchart TB
  A[Git 地址与分支] --> B[校验仓库参数]
  B --> C[创建同步任务并返回 202]
  C --> D[浅克隆到临时目录]
  D --> E[扫描文件并做路径安全检查]
  E --> F[静态解析源码]
  F --> G[提取符号、导入和调用关系]
  G --> H[汇聚多来源业务词候选]
  H --> I[规范化、去重并记录证据]
  I --> J[写入 PostgreSQL 符号与关系]
  J --> K[更新版本、状态和 symbolCount]
  K --> L[代码库就绪]
  J --> M[同步 Neo4j 图关系]
  E --> X[发现不安全或不支持文件]
  D --> Y[克隆失败并支持重试]
%% @link A #/docs/code-repository-ingestion?section=repository-config-flow
%% @link B #/docs/code-repository-ingestion?section=repository-config-flow
%% @link C #/docs/code-repository-ingestion?section=git-sync-flow
%% @link D #/docs/code-repository-ingestion?section=git-sync-flow
%% @link E #/docs/code-repository-ingestion?section=scan-parse-flow
%% @link F #/docs/code-repository-ingestion?section=scan-parse-flow
%% @link G #/docs/code-repository-ingestion?section=scan-parse-flow
%% @link H #/docs/code-repository-ingestion?section=glossary-flow
%% @link I #/docs/code-repository-ingestion?section=glossary-flow
%% @link J #/docs/code-repository-ingestion?section=persistence-ready-flow
%% @link K #/docs/code-repository-ingestion?section=persistence-ready-flow
%% @link L #/docs/code-repository-ingestion?section=persistence-ready-flow
%% @link M #/docs/code-repository-ingestion?section=persistence-ready-flow
%% @link X #/docs/code-repository-ingestion?section=failure-flow
%% @link Y #/docs/code-repository-ingestion?section=failure-flow
```

## 仓库配置子流程 {#repository-config-flow}

```mermaid
flowchart TB
  R1[接收仓库名称和 Git URL] --> R2[解析分支与认证引用]
  R2 --> R3[校验 URL 协议和主机]
  R3 --> R4[检查仓库名称唯一性]
  R4 --> R5[保存仓库配置]
  R5 --> R6[进入同步任务]
%% @link R1 #/docs/code-repository-ingestion?section=repository-input
%% @link R2 #/docs/code-repository-ingestion?section=branch-auth
%% @link R3 #/docs/code-repository-ingestion?section=git-url-security
%% @link R4 #/docs/code-repository-ingestion?section=repository-uniqueness
%% @link R5 #/docs/code-repository-ingestion?section=repository-save
%% @link R6 #/docs/code-repository-ingestion?section=sync-entry
```

## Git 同步子流程 {#git-sync-flow}

```mermaid
flowchart TB
  G1[创建 syncing 版本记录] --> G2[立即返回任务状态]
  G2 --> G3[创建受控临时目录]
  G3 --> G4[执行指定分支浅克隆]
  G4 --> G5{克隆是否成功}
  G5 -->|是| G6[记录提交版本]
  G5 -->|否| G7[清理凭据并记录失败]
  G6 --> G8[进入源码扫描]
%% @link G1 #/docs/code-repository-ingestion?section=sync-version
%% @link G2 #/docs/code-repository-ingestion?section=async-response
%% @link G3 #/docs/code-repository-ingestion?section=temp-directory
%% @link G4 #/docs/code-repository-ingestion?section=shallow-clone
%% @link G5 #/docs/code-repository-ingestion?section=clone-result
%% @link G6 #/docs/code-repository-ingestion?section=commit-version
%% @link G7 #/docs/code-repository-ingestion?section=credential-cleanup
%% @link G8 #/docs/code-repository-ingestion?section=scan-entry
```

## 安全扫描与静态解析子流程 {#scan-parse-flow}

```mermaid
flowchart TB
  S1[遍历仓库文件] --> S2[忽略依赖、构建和二进制目录]
  S2 --> S3[校验真实路径仍在仓库内]
  S3 --> S4[按扩展名选择解析器]
  S4 --> S5[读取并清洗源码]
  S5 --> S6[提取文件、类、函数和方法]
  S6 --> S7[解析 import、export 和调用]
  S7 --> S8[形成符号与关系候选]
%% @link S1 #/docs/code-repository-ingestion?section=file-walk
%% @link S2 #/docs/code-repository-ingestion?section=ignored-paths
%% @link S3 #/docs/code-repository-ingestion?section=realpath-boundary
%% @link S4 #/docs/code-repository-ingestion?section=parser-selection
%% @link S5 #/docs/code-repository-ingestion?section=source-sanitize
%% @link S6 #/docs/code-repository-ingestion?section=symbol-extract
%% @link S7 #/docs/code-repository-ingestion?section=relation-extract
%% @link S8 #/docs/code-repository-ingestion?section=parse-candidates
```

## 多来源业务词汇聚子流程 {#glossary-flow}

```mermaid
flowchart TB
  B1[收集注释候选] --> B8[统一候选结构]
  B2[匹配预置语义规则] --> B8
  B3[拆分标识符和文件路径] --> B8
  B4[读取 OpenAPI、路由和 DTO] --> B8
  B5[读取前端文案] --> B8
  B6[读取数据库表与迁移] --> B8
  B7[读取外部业务词典] --> B8
  B8 --> B9[规范化大小写和词形]
  B9 --> B10[按术语、符号和证据去重]
  B10 --> B11[计算来源置信度]
  B11 --> B12[生成业务词贡献记录]
%% @link B1 #/docs/code-repository-ingestion?section=comment-source
%% @link B2 #/docs/code-repository-ingestion?section=semantic-rule-source
%% @link B3 #/docs/code-repository-ingestion?section=identifier-source
%% @link B4 #/docs/code-repository-ingestion?section=api-source
%% @link B5 #/docs/code-repository-ingestion?section=ui-text-source
%% @link B6 #/docs/code-repository-ingestion?section=database-source
%% @link B7 #/docs/code-repository-ingestion?section=external-dictionary-source
%% @link B8 #/docs/code-repository-ingestion?section=candidate-shape
%% @link B9 #/docs/code-repository-ingestion?section=term-normalization
%% @link B10 #/docs/code-repository-ingestion?section=candidate-dedup
%% @link B11 #/docs/code-repository-ingestion?section=source-confidence
%% @link B12 #/docs/code-repository-ingestion?section=glossary-contribution
```

## 索引持久化与就绪子流程 {#persistence-ready-flow}

```mermaid
flowchart TB
  P1[开启版本写入边界] --> P2[写入代码符号]
  P2 --> P3[写入导入和调用关系]
  P3 --> P4[写入业务词及贡献来源]
  P4 --> P5[计算 symbolCount]
  P5 --> P6{symbolCount 是否大于 0}
  P6 -->|是| P7[更新版本和仓库为 ready]
  P6 -->|否| P8[保留不可检索状态]
  P3 --> P9[幂等同步 Neo4j 图关系]
%% @link P1 #/docs/code-repository-ingestion?section=write-boundary
%% @link P2 #/docs/code-repository-ingestion?section=symbol-write
%% @link P3 #/docs/code-repository-ingestion?section=relation-write
%% @link P4 #/docs/code-repository-ingestion?section=glossary-write
%% @link P5 #/docs/code-repository-ingestion?section=symbol-count
%% @link P6 #/docs/code-repository-ingestion?section=static-index-decision
%% @link P7 #/docs/code-repository-ingestion?section=repository-ready
%% @link P8 #/docs/code-repository-ingestion?section=empty-index
%% @link P9 #/docs/code-repository-ingestion?section=code-graph-write
```

## 失败与恢复子流程 {#failure-flow}

```mermaid
flowchart TB
  F1[捕获克隆、扫描或解析异常] --> F2[隐藏 URL 中的敏感认证信息]
  F2 --> F3[记录失败阶段和错误原因]
  F3 --> F4[清理临时目录]
  F4 --> F5{是否允许重试}
  F5 -->|是| F6[创建新版本重新同步]
  F5 -->|否| F7[标记失败并等待配置修正]
%% @link F1 #/docs/code-repository-ingestion?section=sync-error-capture
%% @link F2 #/docs/code-repository-ingestion?section=secret-redaction
%% @link F3 #/docs/code-repository-ingestion?section=sync-error-record
%% @link F4 #/docs/code-repository-ingestion?section=temp-cleanup
%% @link F5 #/docs/code-repository-ingestion?section=sync-retry-decision
%% @link F6 #/docs/code-repository-ingestion?section=new-version-retry
%% @link F7 #/docs/code-repository-ingestion?section=config-correction
```

## 原子步骤说明

### 仓库输入 {#repository-input}

接收显示名称、Git URL、分支和可选的认证引用。

### 分支与认证 {#branch-auth}

分支使用明确值；认证信息使用受控引用，不应作为普通文本长期保存。

### Git URL 安全 {#git-url-security}

限制协议、主机和本地路径，防止 SSRF、文件协议和内网探测。

### 仓库唯一性 {#repository-uniqueness}

避免同一租户下出现无法区分的重复仓库配置。

### 保存仓库配置 {#repository-save}

保存仓库元数据，不把一次同步结果直接混入配置定义。

### 同步入口 {#sync-entry}

创建异步同步版本，调用方不必等待克隆和解析完成。

### 同步版本 {#sync-version}

每次同步生成独立版本，状态先设为 syncing。

### 异步响应 {#async-response}

接口返回 202 和可查询标识，前端轮询或刷新后恢复状态。

### 临时目录 {#temp-directory}

为单次同步创建受控临时目录，结束后统一清理。

### 浅克隆 {#shallow-clone}

只克隆指定分支和需要的最新历史，降低时间与磁盘消耗。

### 克隆结果 {#clone-result}

检查退出码、工作树和目标提交是否存在。

### 提交版本 {#commit-version}

记录 commit SHA，便于识别静态索引对应的源码版本。

### 凭据清理 {#credential-cleanup}

错误信息和日志中移除 URL 用户名、密码或 Token。

### 扫描入口 {#scan-entry}

克隆成功后从仓库根目录进入安全扫描。

### 文件遍历 {#file-walk}

遍历受支持的源码与配置文件。

### 忽略路径 {#ignored-paths}

跳过 node_modules、构建输出、版本控制目录和大型二进制内容。

### 真实路径边界 {#realpath-boundary}

解析软链接后的真实路径，禁止文件逃出仓库根目录。

### 解析器选择 {#parser-selection}

根据 Java、TypeScript、Vue、React 等文件类型选择静态解析策略。

### 源码清洗 {#source-sanitize}

限制单文件大小、处理编码并移除不适合索引的内容。

### 符号提取 {#symbol-extract}

提取文件、类、接口、函数、方法和它们的签名与位置。

### 关系提取 {#relation-extract}

分析 import、export、继承和静态可识别的调用关系。

### 解析候选 {#parse-candidates}

输出统一符号和关系结构，等待版本化持久化。

### 注释来源 {#comment-source}

从类、方法、字段及邻近注释中提取业务含义。

### 语义规则来源 {#semantic-rule-source}

使用项目预置的语义规则把技术模式映射为业务概念。

### 标识符来源 {#identifier-source}

拆分驼峰、下划线、包名和文件路径，识别稳定重复的领域词。

### API 来源 {#api-source}

OpenAPI、控制器路由、DTO 和参数名能提供面向业务的接口语义；OpenAPI 本身不是 LLM。

### 前端文案来源 {#ui-text-source}

按钮、表单标签、菜单、国际化资源和校验提示可补充用户语言。

### 数据库来源 {#database-source}

表名、列名、约束和迁移脚本可揭示核心实体及状态。

### 外部词典来源 {#external-dictionary-source}

可读取仓库内受控词典或接入术语平台、数据目录和代码分析工具的导出结果。

### 统一候选结构 {#candidate-shape}

每个候选包含术语、来源、证据位置、关联符号和初始置信度。

### 术语规范化 {#term-normalization}

统一大小写、空白、单复数和常见缩写，不直接丢失原始证据。

### 候选去重 {#candidate-dedup}

相同术语与符号的多来源证据合并，不同来源仍保留贡献记录。

### 来源置信度 {#source-confidence}

根据来源可靠性、重复出现、结构位置和歧义程度计算置信度。

### 业务词贡献 {#glossary-contribution}

保存最终业务词与每个来源的贡献，便于解释、更新和重新计算。

### 写入边界 {#write-boundary}

同一版本的符号、关系和业务词在明确事务与清理边界内写入。

### 符号写入 {#symbol-write}

写入 kh_code_symbol，并保留仓库、版本、文件、位置和代码摘要。

### 关系写入 {#relation-write}

写入导入、调用、继承等静态关系。

### 业务词写入 {#glossary-write}

写入规范化业务词以及来源、证据和置信度。

### symbolCount {#symbol-count}

symbolCount 是当前成功索引版本中的符号数量，不是文件数或业务词数。

### 静态索引判断 {#static-index-decision}

至少需要成功版本、ready 状态且 symbolCount 大于 0，才认为已有可用静态索引。

### 仓库就绪 {#repository-ready}

版本与仓库状态更新为 ready，之后才能进入默认代码检索候选。

### 空索引 {#empty-index}

symbolCount 等于 0 表示没有可供符号检索的数据，应提示重新同步或检查语言支持。

### 代码图谱写入 {#code-graph-write}

把符号与静态关系幂等同步到 Neo4j，供调用链或图查询使用。

### 同步异常捕获 {#sync-error-capture}

为克隆、扫描、解析和持久化设置独立错误边界。

### 敏感信息脱敏 {#secret-redaction}

日志和返回信息中不得包含 Git 密码、Token 或完整认证 URL。

### 同步错误记录 {#sync-error-record}

保存失败阶段、可读原因、版本和重试信息。

### 临时目录清理 {#temp-cleanup}

无论成功失败都清理单次同步目录，避免源码和凭据残留。

### 重试判断 {#sync-retry-decision}

网络故障通常可重试，URL 非法或无权限需要先修改配置。

### 新版本重试 {#new-version-retry}

重试创建新版本，不覆盖仍需审计的历史结果。

### 配置修正 {#config-correction}

用户修正仓库地址、分支、凭据或语言支持范围后重新同步。

源码级说明见[代码业务问答](code-business-qa.md#sync)、[代码业务问答](code-business-qa.md#business-glossary-sources)和[代码业务问答](code-business-qa.md#index-storage)。
