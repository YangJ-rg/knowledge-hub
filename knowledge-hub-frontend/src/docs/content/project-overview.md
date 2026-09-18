# 项目流程图总览

本页是五张流程图的入口。点击主流程中的节点，会进入对应子流程图；点击叶子节点会跳转到其他菜单项中的对应专题、流程或原子步骤。跨菜单打开后，页面顶部会提供“返回流程图（节点 …）”按钮，可以回到当前导览图并定位原节点。

流程图节点使用 `%% @link` 映射到文档地址：`#/docs/<菜单 slug>?section=<锚点>`。知识库节点通常跳转到知识库入库/检索菜单，代码库节点跳转到代码库入库/检索菜单，问答、上下文和观测节点跳转到智能问答、上下文与记忆或可观测性菜单。

## 总体流程 {#flow}

```mermaid
flowchart TB
  A[用户或管理员] --> B{选择操作}
  B -->|上传文档| C[知识库入库构建]
  B -->|导入 Git 仓库| D[代码库入库构建]
  C --> E[知识库就绪]
  D --> F[代码库就绪]
  B -->|发起问答| G[会话上下文与问题路由]
  G --> H{选择检索范围}
  H -->|知识库| I[知识库检索]
  H -->|代码库| J[代码库检索]
  I --> K[证据约束回答]
  J --> K
  K --> L[SSE 流式返回]
  L --> M[保存消息与记忆]
%% @link A #/docs/project-overview?section=entry
%% @link B #/docs/project-overview?section=operation-routing
%% @link C #/docs/knowledge-base-ingestion?section=flow
%% @link D #/docs/code-repository-ingestion?section=flow
%% @link E #/docs/knowledge-base-ingestion?section=completion-flow "查看知识库入库完成确认"
%% @link F #/docs/code-repository-ingestion?section=persistence-ready-flow "查看代码库索引持久化与就绪"
%% @link G #/docs/ask-sse-nodes?section=request-session "查看问答请求与会话校验"
%% @link H #/docs/ask-sse-nodes?section=retrieval-plan "查看检索计划路由"
%% @link I #/docs/knowledge-base-retrieval?section=flow
%% @link J #/docs/code-repository-retrieval?section=flow
%% @link K #/docs/ask-sse-nodes?section=rag-answer "查看 RAG 证据约束回答"
%% @link L #/docs/ask-sse-nodes?section=sse-output "查看 SSE 流式输出"
%% @link M #/docs/ask-context-memory?section=after-answer "查看回答后记忆更新"
```

## 操作入口路由 {#operation-routing}

```mermaid
flowchart TB
  O1[接收页面操作] --> O2[校验登录身份与权限]
  O2 --> O3{识别操作类型}
  O3 -->|文档上传| O4[进入知识库入库]
  O3 -->|Git 导入| O5[进入代码库入库]
  O3 -->|智能问答| O6[进入问题路由]
%% @link O1 #/docs/ask-sse-nodes?section=request-session "查看问答请求入口"
%% @link O2 #/docs/ask-sse-nodes?section=request-session "查看会话与身份校验"
%% @link O3 #/docs/ask-sse-nodes?section=router-agentic-boundary "查看请求路由边界"
%% @link O4 #/docs/knowledge-base-ingestion?section=flow
%% @link O5 #/docs/code-repository-ingestion?section=flow
%% @link O6 #/docs/ask-sse-nodes?section=query-intent "查看问题意图判断"
```

## 就绪状态检查 {#readiness-check}

```mermaid
flowchart TB
  R1[读取资源状态] --> R2{状态是否为 ready}
  R2 -->|否| R3[显示处理中或失败原因]
  R2 -->|是| R4[检查索引产物完整性]
  R4 --> R5{索引是否可查询}
  R5 -->|否| R6[触发修复或重新同步]
  R5 -->|是| R7[允许进入检索范围]
%% @link R1 #/docs/knowledge-base-ingestion?section=completion-flow "查看知识库产物完成检查"
%% @link R2 #/docs/knowledge-base-ingestion?section=completion-flow "查看入库 ready 判断"
%% @link R3 #/docs/knowledge-base-ingestion?section=failure-recovery-flow "查看处理中与失败恢复"
%% @link R4 #/docs/knowledge-base-ingestion?section=completion-flow "查看索引产物检查"
%% @link R5 #/docs/knowledge-base-retrieval?section=flow "查看检索可用性"
%% @link R6 #/docs/knowledge-base-ingestion?section=failure-recovery-flow "查看索引修复与重试"
%% @link R7 #/docs/knowledge-base-retrieval?section=explicit-kb-scope "查看可检索知识库范围"
```

## 问题与检索路由 {#question-routing}

```mermaid
flowchart TB
  Q1[创建或恢复会话] --> Q2[加载滚动摘要和最近消息]
  Q2 --> Q3[结合上下文改写问题]
  Q3 --> Q4{识别问题意图}
  Q4 --> Q5{确定检索范围}
  Q5 -->|知识文档| Q6[知识库检索]
  Q5 -->|源码业务| Q7[代码库检索]
  Q5 -->|混合问题| Q8[并行检索后合并证据]
%% @link Q1 #/docs/ask-context-memory?section=overview "查看会话恢复与记忆总览"
%% @link Q2 #/docs/ask-context-memory?section=before-answer "查看回答前上下文加载"
%% @link Q3 #/docs/ask-context-memory?section=query-forms "查看问题改写与独立问题"
%% @link Q4 #/docs/ask-sse-nodes?section=query-intent "查看问题意图识别"
%% @link Q5 #/docs/ask-sse-nodes?section=retrieval-plan "查看检索范围与计划选择"
%% @link Q6 #/docs/knowledge-base-retrieval?section=flow
%% @link Q7 #/docs/code-repository-retrieval?section=flow
%% @link Q8 #/docs/ask-sse-nodes?section=retrieval-fusion "查看多路证据合并"
```

## 证据约束回答 {#answer-generation}

```mermaid
flowchart TB
  A1[汇总检索证据] --> A2{证据是否充分}
  A2 -->|否| A3[返回证据不足或请求补充]
  A2 -->|是| A4[构造带引用的回答提示词]
  A4 --> A5[调用回答模型]
  A5 --> A6[校验引用与回答边界]
  A6 --> A7[形成最终回答事件]
%% @link A1 #/docs/ask-sse-nodes?section=evidence-citations "查看证据与引用构造"
%% @link A2 #/docs/knowledge-base-retrieval?section=evidence-coverage "查看证据覆盖判断"
%% @link A3 #/docs/knowledge-base-retrieval?section=no-evidence-response "查看无证据响应"
%% @link A4 #/docs/ask-sse-nodes?section=rag-answer "查看证据约束提示词"
%% @link A5 #/docs/ask-sse-nodes?section=rag-answer "查看回答模型调用"
%% @link A6 #/docs/ask-sse-nodes?section=evidence-citations "查看引用校验与构造"
%% @link A7 #/docs/ask-sse-nodes?section=sse-output "查看最终回答事件"
```

## 流式返回与记忆更新 {#delivery-memory}

```mermaid
flowchart TB
  D1[建立 SSE 连接] --> D2[发送状态和证据事件]
  D2 --> D3[持续发送回答 Token]
  D3 --> D4[发送完成或错误事件]
  D4 --> D5[保存用户消息与助手回答]
  D5 --> D6[更新滚动摘要和短时记忆]
  D6 --> D7[记录观测与评估数据]
%% @link D1 #/docs/ask-sse-nodes?section=sse-output "查看 SSE 建连与事件流"
%% @link D2 #/docs/ask-sse-nodes?section=sse-output "查看 SSE 元数据事件"
%% @link D3 #/docs/ask-sse-nodes?section=sse-output "查看回答 Token 流"
%% @link D4 #/docs/ask-sse-nodes?section=sse-output "查看 SSE 完成与错误事件"
%% @link D5 #/docs/ask-sse-nodes?section=persist-memory "查看消息持久化"
%% @link D6 #/docs/ask-context-memory?section=after-answer "查看滚动摘要与短时记忆更新"
%% @link D7 #/docs/langfuse-evaluation?section=online-signals "查看观测数据与 LangFuse"
```

## 原子步骤说明

### 用户入口 {#entry}

**处理说明：** 用户入口按操作类型分为文档上传、Git 代码库导入和 AI 问答。前端只负责采集表单和当前会话，真正的权限、参数和业务编排由后端接口完成。

**示例：** 用户在“代码库”菜单填写 Git URL 和分支后点击“确认”，请求进入异步导入；用户在问答页输入“订单详情页联系客服按钮怎么点击”，则进入 SSE 问答入口。

**关键代码：** `knowledge-hub-backend/src/chat/chat.controller.ts#askSse`、`knowledge-hub-backend/src/document/document.controller.ts`、`knowledge-hub-backend/src/code/code.controller.ts`。

```ts
@Get('ask/sse')
async askSse(@Query() dto: ChatAskSseDto, @Res() response: Response) {
  const session = await this.chatService.ensureSession({
    sessionId: dto.sessionId,
    title: dto.query,
    userId: dto.userId,
  });
  return this.documentAskService.pipeAskUiMessageStream(dto, response, {
    sessionId: session.id,
  });
}
```

### 身份与权限校验 {#identity-permission}

**处理说明：** 后端先确认会话、用户归属和资源状态，再允许继续读取或写入。会话请求带已有 `sessionId` 时必须能找到未删除会话；若会话已经绑定用户，当前请求的用户必须一致。

**示例：** 用户 A 传入用户 B 创建的会话 ID，`ensureSession()` 会抛出 `ForbiddenException`，不会继续检索或保存回答。

**关键代码：** `knowledge-hub-backend/src/chat/chat.service.ts#ensureSession`。

```ts
if (session.userId && session.userId !== options.userId) {
  throw new ForbiddenException('Chat session does not belong to user');
}
```

### 操作分类 {#action-classification}

**处理说明：** 页面动作通过不同 HTTP 路由进入对应模块；问答请求还会根据 `knowledgeScope` 和问题内容，进一步区分知识库问答、代码问答或通用回答。

**示例：** `knowledgeScope=code` 直接进入代码静态索引；普通“公司报销标准是什么”进入知识库检索；“你好”不需要检索，走通用回答。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts#ask`。

```ts
const response = this.shouldUseCodeQuestion(dto, originalQuery)
  ? await this.codeAsk.ask(originalQuery, dto.codeRepositoryId)
  : await this.askInternal(dto, originalQuery);
```

### 资源状态读取 {#resource-status}

**处理说明：** 检索前读取资源的状态、最近成功版本和索引统计。知识库关注文档、分片和索引产物；代码库关注 `status`、`sourceRevision`、`commitSha` 和 `symbolCount`。

**示例：** 代码库卡片显示 `syncing=42%` 时，问答不能把它当成稳定版本；只有同步完成并写入 `ready` 后才加入候选。

**关键代码：** `knowledge-hub-backend/src/code/code-repository.service.ts`、`knowledge-hub-backend/src/pipeline/document-build-status.service.ts`。

```ts
const repository = await this.repositories.get(repositoryId);
if (repository.status !== 'ready') {
  // 交给后续就绪判断，不使用未完成版本
}
```

### ready 状态判断 {#ready-state}

**处理说明：** `ready` 表示本轮入库任务已完成，但仍需结合索引数量和实际查询能力判断是否可检索。失败、同步中和空索引资源不能作为正常候选。

**示例：** 代码库状态虽然是 `ready`，但 `symbolCount=0`，仍应提示重新同步或检查解析器，而不是返回“没有代码实现”。

**关键代码：** `knowledge-hub-backend/src/code/code-ask.service.ts#prepare`、`knowledge-hub-backend/src/code/code-repository-ingestion` 对应的状态更新逻辑。

```ts
if (!repository.symbolCount) {
  await this.sync.sync(repository);
  repository = await this.repositories.get(repository.id);
}
```

### 未就绪反馈 {#not-ready-feedback}

**处理说明：** 入库接口采用异步任务，前端先拿到任务/资源记录，再通过状态字段恢复进度。失败时保留阶段、错误原因和重试入口，不用笼统的“系统异常”覆盖原因。

**示例：** Git 凭据错误显示“克隆失败”，解析器异常显示“解析代码符号失败”；刷新浏览器后仍能读取数据库中的失败状态。

**关键代码：** `knowledge-hub-frontend/src/views/DocumentManagementPage.vue`、`knowledge-hub-backend/src/code/code-sync.service.ts`、`knowledge-hub-backend/src/document/document-build-status.service.ts`。

```ts
return {
  status: repository.status,
  syncStage: repository.syncStage,
  syncProgress: repository.syncProgress,
  lastError: repository.lastError,
};
```

### 索引产物检查 {#artifact-check}

**处理说明：** 文档入库至少要有文档记录、切片和可用索引；代码入库至少要有符号，调用关系和业务词属于辅助产物。检查结果决定资源能否进入检索候选。

**示例：** 文档正文已经保存但 Elasticsearch 分片尚未写入时，资源仍不能被当成可检索知识库；代码有文件但没有任何符号时，不能继续做符号检索。

**关键代码：** `knowledge-hub-backend/src/pipeline/document-build-status.service.ts`、`knowledge-hub-backend/src/code/code-sync.service.ts`。

```ts
const searchable = documentCount > 0 && chunkCount > 0 && indexedChunkCount > 0;
```

### 索引可用性 {#index-availability}

**处理说明：** “状态完成”和“查询可用”是两个维度。除了数据库数量，还要确认查询服务能访问 Elasticsearch、Neo4j 或 PostgreSQL 代码索引，并在异常时走降级路径。

**示例：** Elasticsearch 暂时不可用时，关键词检索可能返回空候选，但不应把该情况误判为“用户问题没有答案”。

**关键代码：** `knowledge-hub-backend/src/retrieval/hybrid-retriever.service.ts`、`knowledge-hub-backend/src/retrieval/graph-retriever.service.ts`、`knowledge-hub-backend/src/code/code-retrieval.service.ts`。

```ts
const results = await Promise.allSettled([
  this.retrieveSemantic(query, options),
  this.retrieveKeyword(query, options),
]);
```

### 索引修复 {#index-repair}

**处理说明：** 修复不直接修改零散索引记录，而是重新执行对应的构建任务。文档任务从解析后的正文重新切片和索引；代码任务重新扫描源码并替换版本化符号索引。

**示例：** 新增 Vue 解析规则后，旧代码库不会自动产生新符号，需要点击“同步”重建；文档切片规则改变后，需要重新执行文档构建任务。

**关键代码：** `knowledge-hub-backend/src/pipeline/document-build.service.ts`、`knowledge-hub-backend/src/code/code-sync.service.ts#start`。

```ts
await this.codeSync.start(repository.id);
```

### 可检索资源 {#searchable-resource}

**处理说明：** 通过权限、状态和索引完整性检查的资源才进入本轮检索；用户显式指定的范围优先，未指定时由路由器或代码库选择逻辑遍历候选资源。

**示例：** 问答页选择“代码库”时扫描所有已同步代码库；选择“文档知识库”时不把源码符号混进文档 RAG。

**关键代码：** `knowledge-hub-backend/src/retrieval/retrieval-router.service.ts#route`、`knowledge-hub-backend/src/code/code-ask.service.ts#prepare`。

```ts
if (dto.knowledgeScope === 'code') return this.codeAsk.ask(query);
return this.retrievalService.search(dto);
```

### 会话恢复 {#session-restore}

**处理说明：** SSE 请求先恢复已有会话，或按问题标题创建新会话。历史消息、会话标题和最后一条消息用于页面恢复与继续对话。

**示例：** 浏览器刷新后携带同一个 `sessionId`，前端重新加载消息列表，用户可以继续上一轮“这个按钮为什么隐藏”的追问。

**关键代码：** `knowledge-hub-backend/src/chat/chat.service.ts#ensureSession`、`knowledge-hub-backend/src/chat/chat.controller.ts#askSse`。

```ts
const session = await this.chatService.ensureSession({
  sessionId: dto.sessionId,
  title: dto.query,
  userId: dto.userId,
});
```

### 上下文加载 {#context-load}

**处理说明：** 回答前加载滚动摘要、未摘要的最近消息、Redis 短时记忆和可用的长期记忆，并按 Token 预算组成上下文。完整历史不会无限注入模型。

**示例：** 一个 30 轮会话只保留滚动摘要加最近窗口；用户问“那上面那个按钮呢”，系统仍能从摘要和最近消息恢复指代。

**关键代码：** `knowledge-hub-backend/src/conversation-context/conversation-context.service.ts`、`knowledge-hub-backend/src/memory/short-term-memory.service.ts`。

```ts
const context = await this.conversationContext.buildBeforeAnswer({
  sessionId,
  query: originalQuery,
});
```

### 问题改写 {#query-rewrite}

**处理说明：** 将依赖上文的追问改写成独立问题，同时保留用户原问题用于最终回答。改写只服务于检索，不能改变用户最终意图。

**示例：** “那它失败怎么办？”结合上一轮“订单详情页联系客服按钮”改写为“订单详情页联系客服按钮点击失败怎么办？”。

**关键代码：** `knowledge-hub-backend/src/conversation-context/conversation-context.service.ts`、`knowledge-hub-backend/src/retrieval/query-intent.service.ts`。

```ts
const retrievalQuery = intent.rewrittenQuery || dto.query;
const answerQuery = originalQuery;
```

### 意图识别 {#intent-recognition}

**处理说明：** 先用规则识别问候、记忆问题和已有文本处理；不确定时调用结构化 Router，判断是否需要检索并生成可选的 `rewrittenQuery`。代码范围由 `knowledgeScope=code` 明确控制。

**示例：** “你好”走通用回答；“公司加班制度是什么”走知识库；“outAppPhone 在哪些代码里出现”走代码库。

**关键代码：** `knowledge-hub-backend/src/retrieval/query-intent.service.ts#judge`、`knowledge-hub-backend/src/retrieval/document-ask.service.ts#askInternal`。

```ts
const intent = await this.queryIntent.judge(dto.query);
if (!intent.needsRetrieval) return this.directResponse(...);
```

### 范围选择 {#scope-selection}

**处理说明：** 根据用户选择、请求模式、权限和资源 ready 状态选择知识库、代码库、图谱或 Agentic RAG。不同范围的证据不会无条件混合。

**示例：** 用户选择“代码库”时，回答依据是 `kh_code_symbol` 和调用关系；选择“知识库”时，回答依据是文档切片、向量/BM25/图谱候选。

**关键代码：** `knowledge-hub-backend/src/retrieval/retrieval-router.service.ts#route`、`knowledge-hub-backend/src/retrieval/document-ask.service.ts#shouldUseCodeQuestion`。

```ts
if (mode === 'agentic') return 'agentic';
if (mode === 'graph') return 'graphOnly';
return 'hybridOnly';
```

### 证据合并 {#evidence-merge}

**处理说明：** 混合问题分别执行知识库和代码库检索，再按来源和候选 ID 去重。Agentic 模式内部还会合并 vector、BM25、graph 三路候选；代码库模式保持自己的静态证据链。

**示例：** “订单详情页的业务规则以及前端点击实现”可以同时需要产品文档和源码，但最终回答会区分两类来源，避免把文档段落伪装成源码事实。

**关键代码：** `knowledge-hub-backend/src/retrieval/rrf-ranker.service.ts#rank`、`knowledge-hub-backend/src/retrieval/agentic/agentic-retrieval.service.ts#previewCandidates`。

```ts
const merged = this.rrfRanker.rank([vector, bm25, graph], { limit: recallK });
```

### 证据汇总 {#evidence-assembly}

**处理说明：** 将检索结果整理为回答模型可以理解的有限上下文：文档包含标题、路径和正文；代码包含文件、符号、行号和源码片段；图谱包含实体和关系；调用链包含节点与边。

**示例：** 订单按钮问题的上下文同时包含 `BottomBtn.vue:42-75`、调用的 `handleCallKefu()` 和对应业务文档中的客服规则。

**关键代码：** `knowledge-hub-backend/src/retrieval/answer-context-builder.service.ts#build`、`knowledge-hub-backend/src/code/code-ask.service.ts#evidenceText`。

```ts
const context = this.contextBuilder.build(retrieval, {
  maxCitations: dto.maxCitations,
});
```

### 证据充分性 {#evidence-sufficiency}

**处理说明：** 证据充分性不是单一分数阈值，而是综合候选是否非空、是否覆盖问题核心词/意图、引用编号是否有效以及回答是否越界。Agentic Judge 只负责决定是否追加检索，最终回答前仍会再次检查。

**示例：** 找到“客服”代码但没有命中“精选 C 端订单详情页”，只能判为部分覆盖，不能直接下确定结论。

**关键代码：** `knowledge-hub-backend/src/retrieval/answer-context-builder.service.ts#build`、`knowledge-hub-backend/src/retrieval/agentic/agentic-judge.service.ts#judge`、`knowledge-hub-backend/src/code/code-ask.service.ts#toResponse`。

```ts
if (!nonEmpty.length || !hasEntityOverlap) {
  return { sufficient: false, reason: '证据覆盖不足' };
}
```

### 证据不足 {#insufficient-evidence}

**处理说明：** 当证据为空、核心实体没有覆盖、仓库存在歧义或模型回答超出证据边界时，系统返回证据不足，并保留可诊断的检索状态。代码库模式当前不在前端展示代码证据列表，但后台仍保留证据元数据用于审计。

**示例：** 用户问“这个按钮为什么消失”，但没有页面名、仓库或代码标识，系统会提示补充页面、接口、方法名或明确代码库。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts#answerIndicatesInsufficient`、`knowledge-hub-backend/src/code/code-ask.service.ts#toResponse`、`knowledge-hub-frontend/src/views/AiQaPage.vue#getMessageCode`。

```ts
return {
  answer: '当前已同步代码中没有足以回答该问题的可验证证据。',
  insufficientEvidence: true,
  citations: [],
};
```

### 证据提示词 {#grounded-prompt}

**处理说明：** 回答提示词明确限定证据边界，要求模型只使用上下文中的文档、代码和关系，不凭空补充类名、字段、条件或调用。引用编号用于服务端校验，不代表前端一定展示源码列表。

**示例：** 证据只显示 `handleCallKefu()` 调用了 `tel:`，模型不能进一步声称“必定先经过客服工单服务”，除非上下文确实包含该调用。

**关键代码：** `knowledge-hub-backend/src/prompts/answer.prompt.ts`、`knowledge-hub-backend/src/retrieval/answer-generation.service.ts#generateDetailed`。

```ts
const system = '只能依据给出的证据回答，不得虚构未提供的实现细节。';
```

### 回答模型 {#answer-model}

**处理说明：** 回答模型负责把已整理的证据组织成自然语言，不负责替代检索、仓库选择或静态解析。模型不可用、超时或返回空文本时，服务使用抽取式/本地降级回答。

**示例：** 模型可以把三段代码归纳成“按钮点击后先判断手机号，再调用拨号 API”，但不能自行创造不存在的 `validatePhone()`。

**关键代码：** `knowledge-hub-backend/src/retrieval/answer-generation.service.ts`、`knowledge-hub-backend/src/config/retrieval.config.ts`。

```ts
const generated = await this.answerGeneration.generateDetailed(
  answerRetrieval.query,
  context,
  { memoryContext },
);
```

### 引用校验 {#citation-validation}

**处理说明：** 服务端解析回答中的 `[C1]` 等编号，检查编号是否存在于本轮候选；同时识别“证据不足”等拒答语义，避免返回与正文不一致的引用。

**示例：** 模型输出 `[C99]`，但本轮只有 6 条 citation，`C99` 会被标记为无效，不能作为可信引用。

**关键代码：** `knowledge-hub-backend/src/code/code-ask.service.ts#toResponse`、`knowledge-hub-backend/src/retrieval/document-ask.service.ts#askInternal`。

```ts
const invalidIndexes = citedIndexes.filter(
  (index) => index < 1 || index > citations.length,
);
```

### 最终回答事件 {#final-answer-event}

**处理说明：** 将答案、置信度、检索 pipeline、Agentic 轮次、citations、LLM telemetry 和观测 ID 组织为 `data-done`。前端以该终态事件作为最终展示依据，而不是以早到的候选事件做最终判断。

**示例：** `data-retrieval` 可以先显示“正在检索”，最终 `data-done` 再确定答案、是否证据不足和引用状态。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts#pipeAskUiMessageStream`。

```ts
writer.write({ type: 'data-done', data: askResponse });
```

### SSE 建连 {#sse-connect}

**处理说明：** 后端创建 UI Message Stream，将响应头设置为事件流，并监听客户端断开。用户点击停止时，AbortSignal 会传递到正在执行的问答链。

**示例：** 用户等待模型输出时点击“停止”，前端停止接收，后端也会中止后续模型生成，而不是继续占用连接。

**关键代码：** `knowledge-hub-backend/src/chat/chat.controller.ts#askSse`、`knowledge-hub-frontend/src/views/AiQaPage.vue`。

```ts
const abortController = new AbortController();
response.once('close', () => abortController.abort());
```

### SSE 元数据 {#sse-metadata}

**处理说明：** 在文本 token 之前发送 `start`、`data-status`、`data-retrieval` 等元数据，标识会话、检索模式、pipeline 统计和 Agentic 轮次。瞬时状态不会污染历史消息正文。

**示例：** 页面可先显示“正在构建检索计划”，再显示“已命中 12 个候选”，最后才开始渲染回答文字。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts#pipeAskUiMessageStream`、`knowledge-hub-frontend/src/lib/askSseTransport.js`。

```ts
writer.write({
  type: 'data-status',
  data: { stage: 'retrieving', transient: true },
});
```

### SSE Token {#sse-token}

**处理说明：** 生成模型产生的 delta 按顺序转换成 `text-start`、多个 `text-delta` 和 `text-end`，前端只追加 delta，不重复拼接完整答案。

**示例：** 模型依次生成“联系客服”“按钮会先校验手机号”，浏览器先显示前半句，连接结束后得到完整回答。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts`、`knowledge-hub-backend/src/retrieval/answer-generation.service.ts#generateStream`。

```ts
for await (const chunk of generated.stream) {
  writer.write({ type: 'text-delta', id: textId, delta: chunk.text });
}
```

### SSE 结束事件 {#sse-terminal}

**处理说明：** 正常完成时发送 `text-end`、`data-done` 和 `finish`；模型失败或客户端中断时发送可结束的错误/降级结果，并释放上下文和观测状态。

**示例：** LLM 超时会落到抽取式答案并正常结束；用户主动停止则不再等待后续 token。

**关键代码：** `knowledge-hub-backend/src/retrieval/document-ask.service.ts#pipeAskUiMessageStream`、`knowledge-hub-backend/src/chat/chat.controller.ts#askSse`。

```ts
writer.write({ type: 'text-end', id: textId });
writer.write({ type: 'data-done', data: response });
```

### 消息持久化 {#message-persistence}

**处理说明：** 问答完成后在事务中保存用户消息、助手消息和 QA 记录，同时更新会话标题、预览和最后活动时间。代码回答的证据元数据按审计需要保存，前端是否展示由页面策略决定。

**示例：** 页面刷新后历史回答仍能恢复正文、置信度和 QA 记录，不需要再次调用模型生成；代码库回答不会重新显示代码证据列表。

**关键代码：** `knowledge-hub-backend/src/chat/chat.service.ts#persistAskResult`。

```ts
await this.em.transaction(async (manager) => {
  await manager.save(userMessage);
  await manager.save(assistantMessage);
  await manager.save(qaRecord);
});
```

### 记忆更新 {#memory-update}

**处理说明：** 按回答结果更新 Redis 短时记忆，达到软阈值时生成滚动摘要，同时异步抽取长期记忆。两类记忆均遵循“信号预判 → LLM 结构化抽取 → 规则兜底 → 安全校验 → 持久化”的流程，但分别使用 Redis 会话存储和 PostgreSQL 用户存储；记忆服务失败通常 fail-open，不回滚已经保存的回答。详见[短时记忆与长期记忆的统一提取流程](./ask-context-memory.md#memory-extraction-flow)。

**示例：** 用户连续追问“这个按钮”“那失败时呢”，短时记忆保留本轮业务实体；历史过长时，滚动摘要保留关键结论和实体关系。

**关键代码：** `knowledge-hub-backend/src/chat/chat.service.ts#persistAskResult`、`knowledge-hub-backend/src/memory/short-term-memory.service.ts`、`knowledge-hub-backend/src/conversation-context/conversation-context.service.ts`。

```ts
await this.shortTermMemory.extractAndSaveFromQa({
  sessionId,
  question,
  answer,
});
await this.conversationContext.compactIfNeeded(sessionId);
```

### 观测数据写入 {#observability-write}

**处理说明：** 记录 LangFuse Trace/Span、检索计划、候选数量、首 token 时间、模型用量、降级原因、QA 记录和用户反馈，用于排查“证据不足”和发布评估。

**示例：** 某次回答返回证据不足时，可以通过 `traceId` 查看是意图路由错误、索引无候选、模型降级还是引用校验失败。

**关键代码：** `knowledge-hub-backend/src/observability/langfuse.service.ts`、`knowledge-hub-backend/src/retrieval/document-ask.service.ts`、`knowledge-hub-backend/src/chat/chat.service.ts#persistAskResult`。

```ts
await this.langfuse.span('retrieval.search', {
  input: { query, mode, topK },
  metadata: { originalQuery },
}, () => this.retrievalService.search(request));
```

## 五个菜单项

- [项目流程图总览](project-overview.md#flow)
- [知识库入库构建流程](knowledge-base-ingestion.md#flow)
- [知识库检索流程](knowledge-base-retrieval.md#flow)
- [代码库入库构建流程](code-repository-ingestion.md#flow)
- [代码库检索流程](code-repository-retrieval.md#flow)
