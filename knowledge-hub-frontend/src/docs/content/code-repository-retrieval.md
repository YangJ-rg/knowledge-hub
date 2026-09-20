# 代码库检索流程

本页把代码库检索拆成仓库范围确定、问题转符号、候选评分、仓库与文件排序、调用链扩展和证据回答。点击主图节点进入子流程，再点击查看原子步骤。

## 检索主流程 {#flow}

```mermaid
flowchart TB
  A[代码业务问题] --> B[确定检索仓库]
  B --> C[检查仓库状态与 symbolCount]
  C --> D[生成查询业务词与技术词]
  D --> E[扫描 kh_code_symbol 候选]
  E --> F[计算符号相关度 score]
  F --> G[排序并聚焦文件]
  G --> H[比较仓库最高分与并列数]
  H --> I[展开静态调用链]
  I --> J[生成带源码证据的回答]
  J --> K[SSE 返回引用]
  C --> X[symbolCount 为 0 时触发同步或提示]
  H --> Y[最高分过低时返回证据不足]
%% @link A #/docs/code-repository-retrieval?section=repository-scope-flow
%% @link B #/docs/code-repository-retrieval?section=repository-scope-flow
%% @link C #/docs/code-repository-retrieval?section=repository-scope-flow
%% @link D #/docs/code-repository-retrieval?section=query-symbol-flow
%% @link E #/docs/code-repository-retrieval?section=query-symbol-flow
%% @link F #/docs/code-repository-retrieval?section=scoring-flow
%% @link G #/docs/code-repository-retrieval?section=ranking-selection-flow
%% @link H #/docs/code-repository-retrieval?section=ranking-selection-flow
%% @link I #/docs/code-repository-retrieval?section=call-chain-flow
%% @link J #/docs/code-repository-retrieval?section=code-answer-flow
%% @link K #/docs/code-repository-retrieval?section=code-answer-flow
%% @link X #/docs/code-repository-retrieval?section=repository-scope-flow
%% @link Y #/docs/code-repository-retrieval?section=insufficient-code-evidence
```

## 仓库范围确定子流程 {#repository-scope-flow}

```mermaid
flowchart TB
  R1[读取用户问题与显式仓库参数] --> R2{用户是否指定仓库}
  R2 -->|是| R3[校验指定仓库权限]
  R2 -->|否| R4[列出有权限的代码库]
  R3 --> R5[检查状态为 ready]
  R4 --> R5
  R5 --> R6[读取最新成功版本]
  R6 --> R7{symbolCount 是否大于 0}
  R7 -->|是| R8[加入候选仓库集合]
  R7 -->|否| R9[排除并提示同步]
%% @link R1 #/docs/code-repository-retrieval?section=code-query-input
%% @link R2 #/docs/code-repository-retrieval?section=explicit-repository-decision
%% @link R3 #/docs/code-repository-retrieval?section=repository-permission
%% @link R4 #/docs/code-repository-retrieval?section=repository-list
%% @link R5 #/docs/code-repository-retrieval?section=repository-ready-filter
%% @link R6 #/docs/code-repository-retrieval?section=latest-success-version
%% @link R7 #/docs/code-repository-retrieval?section=symbol-count-check
%% @link R8 #/docs/code-repository-retrieval?section=candidate-repositories
%% @link R9 #/docs/code-repository-retrieval?section=empty-repository-index
```

## 用户问题转符号子流程 {#query-symbol-flow}

```mermaid
flowchart TB
  Q1[规范化用户问题] --> Q2[识别中英文业务短语]
  Q2 --> Q3[匹配业务词典]
  Q3 --> Q4[展开同义词和术语映射]
  Q4 --> Q5[提取类、方法、接口等技术词]
  Q5 --> Q6[生成加权查询词集合]
  Q6 --> Q7[读取候选仓库符号]
%% @link Q1 #/docs/code-repository-retrieval?section=code-query-normalize
%% @link Q2 #/docs/code-repository-retrieval?section=business-phrase-extract
%% @link Q3 #/docs/code-repository-retrieval?section=glossary-match
%% @link Q4 #/docs/code-repository-retrieval?section=synonym-expand
%% @link Q5 #/docs/code-repository-retrieval?section=technical-term-extract
%% @link Q6 #/docs/code-repository-retrieval?section=weighted-query-terms
%% @link Q7 #/docs/code-repository-retrieval?section=symbol-candidate-read
```

## 符号评分子流程 {#scoring-flow}

```mermaid
flowchart TB
  S1[读取单个符号候选] --> S2[计算符号名称命中]
  S2 --> S3[计算业务词命中]
  S3 --> S4[计算签名和注释命中]
  S4 --> S5[计算文件路径命中]
  S5 --> S6[计算代码体弱命中]
  S6 --> S7[累加权重并保留命中原因]
  S7 --> S8[输出符号 score]
%% @link S1 #/docs/code-repository-retrieval?section=single-symbol
%% @link S2 #/docs/code-repository-retrieval?section=name-score
%% @link S3 #/docs/code-repository-retrieval?section=glossary-score
%% @link S4 #/docs/code-repository-retrieval?section=signature-comment-score
%% @link S5 #/docs/code-repository-retrieval?section=path-score
%% @link S6 #/docs/code-repository-retrieval?section=body-score
%% @link S7 #/docs/code-repository-retrieval?section=score-aggregation
%% @link S8 #/docs/code-repository-retrieval?section=symbol-score-output
```

## 排序与仓库选择子流程 {#ranking-selection-flow}

```mermaid
flowchart TB
  T1[按 score 降序排列符号] --> T2[按文件聚合高分符号]
  T2 --> T3[每个仓库计算 topScore]
  T3 --> T4[统计最高分并列仓库数]
  T4 --> T5{最高分是否达到阈值}
  T5 -->|否| T6[返回证据不足]
  T5 -->|是| T7{最高分是否唯一}
  T7 -->|是| T8[聚焦最高分仓库]
  T7 -->|否| T9[保留并列仓库并标明歧义]
  T8 --> T10[选取高分文件与符号]
  T9 --> T10
%% @link T1 #/docs/code-repository-retrieval?section=symbol-sort
%% @link T2 #/docs/code-repository-retrieval?section=file-aggregation
%% @link T3 #/docs/code-repository-retrieval?section=repository-top-score
%% @link T4 #/docs/code-repository-retrieval?section=repository-tie-count
%% @link T5 #/docs/code-repository-retrieval?section=score-threshold
%% @link T6 #/docs/code-repository-retrieval?section=insufficient-code-evidence
%% @link T7 #/docs/code-repository-retrieval?section=unique-winner
%% @link T8 #/docs/code-repository-retrieval?section=focus-repository
%% @link T9 #/docs/code-repository-retrieval?section=repository-ambiguity
%% @link T10 #/docs/code-repository-retrieval?section=top-file-selection
```

## 静态调用链扩展子流程 {#call-chain-flow}

```mermaid
flowchart TB
  C1[从高分符号开始] --> C2[读取直接调用关系]
  C2 --> C3[读取被调用关系]
  C3 --> C4[解析跨文件 import]
  C4 --> C5[限制深度、节点数和仓库边界]
  C5 --> C6[去除循环与重复节点]
  C6 --> C7[生成可点击调用链]
%% @link C1 #/docs/code-repository-retrieval?section=call-chain-seed
%% @link C2 #/docs/code-repository-retrieval?section=outgoing-calls
%% @link C3 #/docs/code-repository-retrieval?section=incoming-calls
%% @link C4 #/docs/code-repository-retrieval?section=cross-file-import
%% @link C5 #/docs/code-repository-retrieval?section=chain-limits
%% @link C6 #/docs/code-repository-retrieval?section=chain-dedup
%% @link C7 #/docs/code-repository-retrieval?section=call-chain-output
```

## 源码证据回答子流程 {#code-answer-flow}

```mermaid
flowchart TB
  A1[读取高分符号源码片段] --> A2[合并业务词证据]
  A2 --> A3[合并静态调用链]
  A3 --> A4[构造仅基于源码的提示词]
  A4 --> A5[调用回答模型]
  A5 --> A6[生成仓库、文件、行号引用]
  A6 --> A7[SSE 返回答案与证据]
%% @link A1 #/docs/code-repository-retrieval?section=source-snippets
%% @link A2 #/docs/code-repository-retrieval?section=glossary-evidence
%% @link A3 #/docs/code-repository-retrieval?section=chain-evidence
%% @link A4 #/docs/code-repository-retrieval?section=code-grounded-prompt
%% @link A5 #/docs/code-repository-retrieval?section=code-answer-model
%% @link A6 #/docs/code-repository-retrieval?section=source-citations
%% @link A7 #/docs/code-repository-retrieval?section=code-answer-stream
```

## 原子步骤说明

### 代码问题输入 {#code-query-input}

读取问题、会话上下文和用户显式指定的仓库标识。

### 显式仓库判断 {#explicit-repository-decision}

用户明确指定仓库时不再用分数选择其他仓库，但仍要校验权限和索引状态。

### 仓库权限 {#repository-permission}

排除当前用户无权读取的代码库。

### 仓库列表 {#repository-list}

未指定仓库时列出全部有权限且可参与检索的候选。

### ready 状态过滤 {#repository-ready-filter}

只使用状态为 ready 的最新成功静态索引。

### 最新成功版本 {#latest-success-version}

符号检索必须绑定到明确的成功版本，避免混用多次同步数据。

### symbolCount 检查 {#symbol-count-check}

symbolCount 大于 0 才说明该版本至少有静态符号可查询。

### 候选仓库集合 {#candidate-repositories}

通过权限、状态和符号数量检查的仓库进入本轮扫描。

### 空仓库索引 {#empty-repository-index}

symbolCount 等于 0 时提示执行同步或检查解析器支持，不继续伪检索。

### 问题规范化 {#code-query-normalize}

统一大小写、标点和常见空白，同时保留中文业务短语。

### 业务短语提取 {#business-phrase-extract}

识别用户问题中的领域实体、动作、状态和流程名称。

### 业务词典匹配 {#glossary-match}

用业务词、别名和证据关联找到可能对应的代码符号。

### 同义词展开 {#synonym-expand}

把业务名称、英文术语、缩写和历史叫法扩展为查询候选。

### 技术词提取 {#technical-term-extract}

识别类名、方法名、接口、路由、表名和字段名。

### 加权查询词 {#weighted-query-terms}

业务词、精确符号名和弱关键词使用不同权重。

### 符号候选读取 {#symbol-candidate-read}

在候选仓库最新成功版本的 kh_code_symbol 中读取符号。

### 单符号候选 {#single-symbol}

逐个计算候选符号与查询词的相关度。

### 名称分数 {#name-score}

符号名称的精确或规范化命中权重最高，例如精确命中可贡献 12 分。

### 业务词分数 {#glossary-score}

符号关联业务词命中提供强业务相关信号，例如可贡献 8 分。

### 签名与注释分数 {#signature-comment-score}

签名、类型和注释命中提供中等相关信号，例如可贡献 5 分。

### 路径分数 {#path-score}

包名、目录和文件路径命中帮助判断业务模块归属。

### 代码体分数 {#body-score}

代码体普通文本命中权重较低，例如可贡献 2 分，避免噪声主导。

### 分数汇总 {#score-aggregation}

累加各字段贡献并保留命中原因，便于解释排序结果。

### 符号分数输出 {#symbol-score-output}

输出 score、命中字段、关联业务词和源码位置。

### 符号排序 {#symbol-sort}

先按 score 降序，再使用稳定字段解决同分排序。

### 文件聚合 {#file-aggregation}

同一文件的多个高分符号共同提升该文件的关注度。

### 仓库最高分 {#repository-top-score}

每个候选仓库以其最高相关符号分数作为主要比较信号。

### 仓库并列数 {#repository-tie-count}

统计达到全局最高分的仓库数量，防止把并列误当成唯一仓库。

### 分数阈值 {#score-threshold}

最高分低于可回答阈值时，不继续生成看似确定的源码结论。

### 代码证据不足 {#insufficient-code-evidence}

返回未找到可靠符号，并建议补充仓库、类名、接口或业务术语。

### 唯一最高仓库 {#unique-winner}

只有最高分达到阈值且唯一时，才自动聚焦单一仓库。

### 聚焦仓库 {#focus-repository}

后续文件选择和调用链优先限制在胜出仓库及其版本。

### 仓库歧义 {#repository-ambiguity}

多个仓库并列时保留候选并向用户说明，必要时请求选择。

### 高分文件选择 {#top-file-selection}

从仓库中选取高分文件和前若干符号作为调用链种子。

### 调用链起点 {#call-chain-seed}

使用控制器、服务方法或高分业务符号作为静态链路起点。

### 下游调用 {#outgoing-calls}

读取当前符号直接调用的其他符号。

### 上游调用 {#incoming-calls}

读取哪些入口或服务调用了当前符号。

### 跨文件导入 {#cross-file-import}

结合 import、export 和模块解析连接跨文件符号。

### 链路限制 {#chain-limits}

限制深度、节点数和仓库版本，防止调用图无限膨胀。

### 链路去重 {#chain-dedup}

对循环调用和重复路径做去重，同时保留必要方向。

### 调用链输出 {#call-chain-output}

输出前端可点击的节点、边、文件和代码位置。

### 源码片段 {#source-snippets}

读取符号附近的受控源码片段，不把整个仓库塞入提示词。

### 业务词证据 {#glossary-evidence}

说明用户业务用语为什么映射到这些符号。

### 调用链证据 {#chain-evidence}

用入口到服务、存储或外部调用的静态关系补齐上下文。

### 代码约束提示词 {#code-grounded-prompt}

要求回答只依据选中的仓库版本、源码片段和静态关系。

### 代码回答模型 {#code-answer-model}

LLM 负责组织说明，不负责替代静态索引凭空定位代码。

### 源码引用 {#source-citations}

引用包含仓库、版本、文件、符号和可用的行号信息。

### 代码回答流 {#code-answer-stream}

通过 SSE 返回答案、引用和调用链，前端可逐步展示。

源码级说明见[代码业务问答](code-business-qa.md#repository-selection)、[代码业务问答](code-business-qa.md#query-terms)、[代码业务问答](code-business-qa.md#scoring)和[代码业务问答](code-business-qa.md#call-chain)。

