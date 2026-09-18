# 代码业务问答

代码业务问答让用户用自然语言询问“某个业务为什么这样处理”。代码库模式优先把已导入的受控项目目录交给服务端 Codex，只读搜索项目并直接回答；Codex 不可用时回退到已同步的代码符号索引。源码证据只在后台用于回答约束和审计，代码库模式的用户界面不展示代码证据列表；它与文档知识库问答仍是两条独立证据链，不会把普通文档检索结果混进代码回答。

## 最新代码库架构总览 {#latest-architecture}

当前实现把代码库分成“静态入库”和“代码问答”两条链路。静态入库负责生成可追溯的 PostgreSQL 符号、调用关系、业务词典和版本快照；代码问答默认优先让 Codex 在已导入项目目录中只读分析，静态索引主要用于多仓库选择、预筛选和 Codex 失败后的兜底回答。

```mermaid
flowchart TD
    subgraph INGEST[代码库入库]
        A[Git 导入或点击同步] --> B[受控浅克隆与安全扫描]
        B --> C[CodeSyncService 后台同步]
        C --> D[静态解析文件、类、函数、组件和接口]
        D --> E[生成业务词典与代码锚点]
        E --> F[事务重建 PostgreSQL 符号与调用关系]
        F --> G[更新 sourceRevision、commit、symbolCount 和 ready 状态]
        G --> H[异步镜像 Neo4j 代码图谱]
    end

    subgraph ASK[代码库问答]
        I[前端选择代码库并提交 SSE] --> J[DocumentAskService 代码域分流]
        J --> K[CodeAskService 选择受控仓库]
        K --> L[静态索引轻量预筛选与意图覆盖诊断]
        L --> M{直接 Codex 是否启用?}
        M -- 是 --> N[Codex exec 只读分析项目目录]
        M -- 否或失败 --> O[全量符号证据与静态调用链]
        O --> P[AnswerGenerationService 受证据约束生成]
        N --> Q[校验结论并生成 direct 响应]
        P --> Q
        Q --> R[SSE 返回答案与内部元数据]
        R --> S[ChatService 持久化问题、答案和 QA 记录]
    end

    %% @link A #/docs/code-business-qa?section=git-import "查看 Git 导入和同步"
    %% @link B #/docs/code-business-qa?section=clone "查看受控克隆和安全扫描"
    %% @link C #/docs/code-business-qa?section=sync-index-flow "查看 CodeSyncService 同步"
    %% @link D #/docs/code-business-qa?section=static-parser "查看静态解析"
    %% @link E #/docs/code-business-qa?section=business-glossary "查看业务词典"
    %% @link F #/docs/code-business-qa?section=index-storage "查看 PostgreSQL 索引重建"
    %% @link G #/docs/code-business-qa?section=progress "查看版本和状态"
    %% @link H #/docs/code-business-qa?section=code-graph "查看 Neo4j 代码图谱"
    %% @link I #/docs/code-business-qa?section=request "查看 SSE 请求参数"
    %% @link J #/docs/code-business-qa?section=request "查看代码域分流"
    %% @link K #/docs/code-business-qa?section=repository-selection "查看仓库选择"
    %% @link L #/docs/code-business-qa?section=search-scope "查看预筛选和覆盖度"
    %% @link M #/docs/code-business-qa?section=direct-codex "查看 Codex 开关"
    %% @link N #/docs/code-business-qa?section=direct-codex "查看只读 Codex"
    %% @link O #/docs/code-business-qa?section=search "查看静态索引兜底"
    %% @link P #/docs/code-business-qa?section=answer "查看证据约束生成"
    %% @link Q #/docs/code-business-qa?section=answer "查看 direct 响应校验"
    %% @link R #/docs/code-business-qa?section=sse "查看 SSE 返回"
    %% @link S #/docs/code-business-qa?section=persistence "查看问答持久化"
```

### 当前架构的关键决策

1. **查询来源明确分流：** `knowledgeScope=code` 直接进入代码链路，绕过文档 Router、向量检索、BM25、RRF 和文档图谱；`knowledgeScope=knowledge` 始终进入文档 RAG。未明确指定范围的请求才使用服务端自动判断。
2. **Codex 与静态索引职责分离：** Codex 负责在受控项目目录中理解跨文件上下文并回答；静态索引负责仓库选择、候选文件导航和 Codex 不可用时的可验证兜底。同步阶段不会逐文件调用 Codex。
3. **单库与多库处理不同：** 只有一个 `ready` 仓库时，直接模式使用 `prepareDirect()` 做轻量预筛选，不因 `symbolCount=0` 强制先同步；多个仓库时复用静态索引覆盖度选择目标，无法安全区分时直接模式拒绝猜测。
4. **评分只用于诊断：** `CodeRetrievalService` 扫描仓库全部 `kh_code_symbol`，证据按命中规则和路径/行号稳定排序；`score`、`topCandidates` 和 `intentCoverage` 用于解释和仓库选择，不再按分数裁剪全部代码证据。
5. **业务词典边界：** 业务词典只作为检索扩词辅助，不替代源码符号证据；同步后生成的词条会随代码库版本一起更新。
6. **刷新和停止可恢复：** SSE 开始前先持久化用户问题；回答完成时再补写助手消息和 QA 记录。刷新会中断当前 Codex/SSE 进程，但会话消息不会整体消失。

### 关键代码入口

```ts
// DocumentAskService：显式代码模式不进入文档 RAG。
private shouldUseCodeQuestion(dto: AskDocumentDto, query: string) {
  if (dto.knowledgeScope === 'knowledge') return false;
  if (dto.knowledgeScope === 'code') return true;
  return this.codeAsk?.isCodeQuestion?.(query) ?? false;
}

// CodeAskService：直接模式失败后回退静态索引回答。
const context = this.directAnswer?.isEnabled
  ? await this.prepareDirect(query, repositoryId)
  : await this.prepare(query, repositoryId);
try {
  if (this.directAnswer?.isEnabled) {
    return this.toDirectResponse(
      context,
      await this.directAnswer.answer(query, context.repository, undefined, this.directHints(context)),
    );
  }
} catch {
  // 上层重新 prepare()，进入静态证据 + AnswerGenerationService 链路。
}
```

对应源码：[document-ask.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/retrieval/document-ask.service.ts:826)、[code-ask.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/code/code-ask.service.ts:70)、[code-direct-answer.service.ts](/Users/yangjia/project/agent/knowledge-hub/knowledge-hub-backend/src/code/code-direct-answer.service.ts:78)。

## 全流程 {#flow}

> 说明：本节保留细分节点和历史兼容路径，便于逐步学习；运行时总览以本页顶部的“最新代码库架构总览”为准。当前单个 `ready` 仓库会先走 `prepareDirect()` 的轻量预筛选并优先交给 Codex，不会因为 `symbolCount=0` 强制同步；只有 Codex 不可用、回答为空或需要静态兜底时，才重新使用完整静态索引流程。

```mermaid
flowchart TD
    A["用户在知识管理导入代码后直接输入问题"] --> B["前端提交统一问答请求"]
    B --> C["校验会话并建立 SSE 流"]
    C --> D["读取用户选择的查询来源（文档知识库 / 代码库）"]
    D --> E{"是否已有静态索引？"}
    E -- "否" --> F["只读扫描源码并提取符号"]
    E -- "是" --> G["按问题检索代码符号和片段"]
    F --> H["推断静态调用边并写入索引"]
    H --> G
    G --> Q["将中文业务词改写为代码检索词"]
    Q --> R["扫描全库符号并按相关度排序"]
    R --> I["生成内部静态调用关系"]
    I --> J{"是否启用直接 Codex 项目问答？"}
    J -- "是" --> X["Codex 在项目目录只读搜索并直接回答"]
    J -- "否或 Codex 失败" --> Y["把代码证据交给回答模型"]
    X --> K["SSE 返回简短中文结论"]
    Y --> K
    K --> L{"结论是否可由源码验证？"}
    L -- "是" --> M["保留内部代码元数据并完成引用校验"]
    M --> O["前端只展示回答正文"]
    L -- "否" --> N["返回证据不足，前端同样不展示代码列表"]
    K --> P["保存会话消息、QA 记录和观测"]

    %% @link A #/docs/code-business-qa?section=use "查看怎样使用代码模式"
    %% @link B #/docs/code-business-qa?section=request "查看请求参数与前端传输"
    %% @link C #/docs/ask-sse-nodes?section=request-session "查看通用会话校验"
    %% @link D #/docs/code-business-qa?section=repository "查看受控代码库"
    %% @link E #/docs/code-business-qa?section=sync "查看索引何时建立"
    %% @link F #/docs/code-business-qa?section=static-parser "查看 Java、Vue、React 等解析"
    %% @link G #/docs/code-business-qa?section=search "查看代码检索"
    %% @link Q #/docs/code-business-qa?section=business-terms "查看中文业务词如何映射到代码"
    %% @link R #/docs/code-business-qa?section=search-scope "查看全库评分与仓库选择"
    %% @link H #/docs/code-business-qa?section=call-chain "查看调用边推断"
    %% @link I #/docs/code-business-qa?section=call-chain "查看 exact 与 inferred"
    %% @link X #/docs/code-business-qa?section=direct-codex "查看直接 Codex 项目问答"
    %% @link Y #/docs/code-business-qa?section=search "查看索引证据回答"
    %% @link J #/docs/code-business-qa?section=answer "查看证据约束下的回答"
    %% @link K #/docs/code-business-qa?section=sse "查看 SSE 返回协议"
    %% @link L #/docs/code-business-qa?section=frontend "查看前端结果展示边界"
    %% @link M #/docs/code-business-qa?section=frontend "查看代码元数据的内部用途"
    %% @link O #/docs/code-business-qa?section=diagnostics "查看检索诊断字段和页面展示"
    %% @link N #/docs/code-business-qa?section=answer "查看证据不足的处理"
    %% @link P #/docs/code-business-qa?section=persistence "查看持久化边界"
```

## 怎样使用 {#use}

进入“知识管理 → 代码库”，点击“从 Git 导入”并完成导入。之后在“AI 智能问答”输入框下方选择查询来源：选择“文档知识库”时，只查询已上传的制度、流程和产品资料；选择“代码库”时，服务端 Codex 直接在已导入项目目录中查找并回答，正文只返回结论。Codex 不可用时才使用同步索引兜底。无论结论是否充分，前端都不展示代码证据列表；源码证据仍在后台参与回答约束和审计。默认是“文档知识库”，避免普通业务问题被关键词误判为代码问题。问题最好包含业务关键词、接口、页面、类名或方法名。

## 代码库入库全链路（合并流程图） {#repository-flow}

这张图将“填写 Git 地址、后台导入、代码入库、业务词典、代码图谱、最终给问答使用”合并到同一条链路中。它只读取和分析源码，**不会安装依赖、执行项目脚本或启动项目**。图中的每个节点均可点击跳到下面的详细说明。

```mermaid
flowchart TD
    subgraph UI["用户操作与前端交互"]
        A["知识管理：点击从 Git 导入"] --> B["填写 Git 地址、必选分支、显示名称\n可选 SSH 私钥与密码短语"]
        B --> C["加载远端分支\ngit ls-remote，只读取引用"]
        C --> D["确认导入"]
        R["代码库卡片轮询状态\n显示阶段、百分比、文件进度和失败原因"]
    end

    subgraph API["后端接收与安全校验"]
        D --> E["校验 Git 协议、主机白名单、分支和凭据组合"]
        E --> F["创建代码库记录\nstatus=syncing，进度=1%"]
        F --> G["立即返回 202\n导入弹窗关闭，前端开始轮询"]
        G --> R
    end

    subgraph IMPORT["后台克隆与静态入库"]
        F --> H["后台启动 Git 浅克隆\n单分支、无标签、禁用交互提示"]
        H --> I["写入受控 UUID 克隆目录\n克隆完成，启动同步任务"]
        I --> J["安全扫描源码\n跳过依赖、构建物、软链接和敏感文件"]
        J --> K["脱敏后静态解析 Java、Vue、React、TS、Node\n提取文件、类、接口、组件、函数和 import"]
        K --> L["构建仓库业务词典\n业务词映射到稳定代码锚点"]
        L --> M["事务重建 PostgreSQL 索引\n清理旧关系和符号，分批写入新符号"]
        M --> N["推断静态调用关系\n记录 sourceRevision、分支、commit 和词典快照"]
        N --> O["代码索引状态更新为已就绪"]
    end

    subgraph GRAPH["派生图谱与问答使用"]
        O --> P["异步镜像至 Neo4j\n代码库 → 文件 → 符号 → 调用关系"]
        O --> Q["代码库问答可用\n按业务词典扩词、检索符号和返回源码证据"]
        P --> S["代码图谱可用\n图谱失败不影响代码问答"]
    end

    H --> X["克隆失败\n保存原因、状态改为 failed\n清理受控克隆目录"]
    J --> Y["扫描、解析或写入失败\n保存原因、保留已克隆源码"]
    X --> R
    Y --> R
    R --> Z["修复后操作\n克隆失败重新导入；索引失败点击同步重试"]
    Z --> H
    Z --> J

    %% @link A #/docs/code-business-qa?section=git-import "查看导入入口与页面交互"
    %% @link B #/docs/code-business-qa?section=git-address "查看 Git 地址、分支、SSH 私钥"
    %% @link C #/docs/code-business-qa?section=git-branches "查看分支加载机制"
    %% @link D #/docs/code-business-qa?section=import-task "查看导入请求与 202 响应"
    %% @link E #/docs/code-business-qa?section=git-security "查看安全校验与凭据边界"
    %% @link F #/docs/code-business-qa?section=import-task "查看代码库记录和后台任务"
    %% @link G #/docs/code-business-qa?section=progress "查看实时进度和页面恢复"
    %% @link R #/docs/code-business-qa?section=progress "查看轮询字段和阶段含义"
    %% @link H #/docs/code-business-qa?section=clone "查看受控浅克隆"
    %% @link I #/docs/code-business-qa?section=clone "查看 UUID 克隆目录"
    %% @link J #/docs/code-business-qa?section=source-safety "查看扫描范围与脱敏"
    %% @link K #/docs/code-business-qa?section=static-parser "查看支持语言和静态解析结果"
    %% @link L #/docs/code-business-qa?section=business-glossary "查看业务词典构建规则"
    %% @link M #/docs/code-business-qa?section=index-storage "查看 PostgreSQL 索引重建"
    %% @link N #/docs/code-business-qa?section=index-storage "查看调用关系、版本和词典快照"
    %% @link O #/docs/code-business-qa?section=repository "查看代码库就绪状态"
    %% @link P #/docs/code-business-qa?section=code-graph "查看 Neo4j 代码图谱"
    %% @link Q #/docs/code-business-qa?section=search "查看代码问答如何使用索引"
    %% @link S #/docs/code-business-qa?section=code-graph "查看图谱失败不影响问答"
    %% @link X #/docs/code-business-qa?section=failure-retry "查看克隆失败的处理"
    %% @link Y #/docs/code-business-qa?section=failure-retry "查看索引失败与重试"
    %% @link Z #/docs/code-business-qa?section=failure-retry "查看重试边界"
```

## 请求与路由边界 {#request}

前端的 `askSseTransport.js` 会提交会话、问题和 `knowledgeScope`。输入框提供“文档知识库”和“代码库”两个明确选项，分别传递 `knowledge`、`code`；未指定范围时由服务端自动判断。代码问题在 `DocumentAskService.pipeAskUiMessageStream()` 的最前面分流，不执行文档检索 Router、向量召回、图谱召回或 RAG 引用构造。

这样做的好处是用户能明确控制证据来源：业务规则优先选择文档，实现原因、校验条件和调用路径选择代码库。答案始终能说明“结论来自哪段代码”，而不是在源码与企业文档之间混用证据。未指定范围时，服务端仅在问题明确包含代码实现诉求时进入代码链路。

## 受控代码库 {#repository}

首次使用时 `CodeRepositoryService.ensureDefaultRepository()` 注册名为 `default-local-repository` 的代码库。目录来自服务端的 `CODE_REPOSITORY_DEFAULT_PATH`；没有配置时，开发环境取后端工作目录的上一级。HTTP 接口不接收任意本地路径，所以用户不能通过问题或接口读取服务器其他目录。

可使用以下接口查看或手动同步：

- `GET /code/repositories`：查看已注册代码库、状态、符号数量、最后同步时间和错误。
- `POST /code/repositories/default`：确保默认代码库存在。
- `POST /code/repositories/:id/sync`：重新建立该库的静态索引。
- `GET /code/repositories/:id/glossary`：查看该库最近一次同步生成的业务词典。

### 从 Git 地址导入 {#git-import}

在“知识管理 → 代码库”中点击“从 Git 导入”，填写仓库地址后点击“加载分支”，系统会读取远端分支并填充可搜索下拉框；输入分支名称即可快速过滤，选择分支后才能提交导入。分支为必填项，展示名称仍可选。点击“确认”后，弹窗会立即关闭，列表立刻新增一张“正在克隆远端仓库”的代码库卡片；后台依次完成克隆、扫描、解析和索引写入。页面每 1.2 秒刷新一次状态，进度条会显示当前阶段、百分比及可用时的已处理文件数；刷新浏览器也不会丢失进度。导入失败时卡片会保留具体失败原因。成功后可单独点击“同步”重新扫描。在问答输入框选择“代码库”后，系统会遍历所有已同步代码库，按证据返回数量和问题意图覆盖度选择候选仓库；`score` 只保留在检索诊断中，不参与证据裁剪。返回数量和覆盖度都相同时标记仓库歧义，当前不需要用户再选择某一个具体仓库。

### Git 地址、分支与 SSH 私钥 {#git-address}

Git 地址只说明“远端代码在哪里”，例如 `https://igit.58corp.com/lbg-fe/mfangxin-custom.git` 指向 `igit.58corp.com` 上的 `lbg-fe/mfangxin-custom` 仓库；它本身不包含代码，也不包含访问权限。真正拉取代码的是后端服务器上的 Git 进程，而不是用户浏览器。地址对应的仓库若允许内网匿名访问，或后端机器已经配置企业 Git 凭据，HTTPS 克隆可以直接成功；没有访问权限时，克隆会失败并把 Git 返回的原因显示在代码库卡片上。

分支必须由用户明确选择，避免“默认分支”变化或错误分支被纳入索引。展示名称只是知识管理页面中的别名，不会修改远端仓库。对于私有 SSH 仓库，可以使用 `git@主机:组织/项目.git` 或 `ssh://` 地址，并可在弹窗粘贴 PEM 格式私钥及密码短语；HTTPS 地址不能附带 SSH 私钥。

### 远端分支如何加载 {#git-branches}

点击“加载分支”时，前端调用 `POST /code/repositories/git-branches`。后端先复用 Git 地址校验，再执行不克隆仓库的 `git ls-remote --heads --quiet -- <远端地址>`，从 `refs/heads/*` 中解析出分支名称，去重排序后返回可搜索下拉框。这个步骤只读取远端引用，不下载完整代码；如果地址、权限、SSH 私钥或密码短语不正确，会在这里尽早报错。

### 后台导入任务 {#import-task}

点击“确认”调用 `POST /code/repositories/import-git`。接口不会等待克隆和索引完成：它先校验输入、创建一条 `kh_code_repository` 记录，并持久化 `status=syncing`、`syncStage=正在克隆远端仓库`、进度 1%，随后立刻以 HTTP `202 Accepted` 返回。控制器再在后台继续克隆并启动同步器。

这种设计使导入弹窗可立即关闭，用户不会被一个很长的 HTTP 请求阻塞。若后台克隆失败，服务会把记录更新为 `failed`、写入 `lastError`，并且只清理本服务生成的 UUID 克隆目录；记录仍留在列表中，便于用户查看原因后重新导入。

### 克隆、进度与失败重试 {#clone}

后台克隆使用参数数组启动 Git，不经过 shell。命令采用浅克隆、单分支、禁用标签和禁用交互式凭据提示：`git clone --depth 1 --single-branch --no-tags --branch <branch> -- <url> <targetPath>`。`targetPath` 是后端在 `CODE_REPOSITORY_CLONE_ROOT` 下按 UUID 创建的受控目录，前端不能指定任意本地路径。克隆命令默认最多等待两分钟，结束后临时 SSH 文件和临时 SSH Agent 都会清理。

### 源码扫描、脱敏与安全边界 {#source-safety}

克隆成功后，同步器只在这个受控目录中扫描允许的 `.java`、`.ts`、`.tsx`、`.js`、`.jsx`、`.vue` 文件。`.git`、`node_modules`、`dist`、`build`、`target`、`coverage`、`.next` 等目录不会进入索引；软链接、`.env`、`id_rsa`、`credentials.json` 等敏感文件同样会被跳过。单文件大小和全库文件数量也有上限，避免依赖产物和超大生成文件占用索引资源。

读取源码文本后，系统会先对常见 API Key、Token、密码字段做脱敏，再交给代码解析适配层。适配层通过 `CODE_ANALYZER_PROVIDER` 选择本地规则解析或服务端 Codex 模型：设置为 `codex` 时，后端通过配置的 OpenAI-compatible API 按文件请求结构化符号 JSON；未配置 API Key、超时、返回不合法或文件超过模型上下文上限时，默认回退本地静态解析。整个阶段不会 `npm install`、不会编译 Java、不会执行 `package.json` 脚本，也不会启动被导入项目的任何服务；因此“入库”得到的是可检索的静态代码快照，而不是运行时调用追踪。

代码库问答若要直接使用 Codex CLI，需要配置 `CODE_DIRECT_ANSWER_ENABLED=true`、`CODEX_EXECUTABLE`（默认 `codex`）、`CODEX_MODEL` 和 `CODEX_TIMEOUT_MS`。当前项目本地配置使用 `gpt-5.6-sol`，并通过 `CODEX_BASE_URL` 指向已授权的企业 OpenAI-compatible Responses 服务；`CODEX_REQUIRES_OPENAI_AUTH=true` 复用当前服务用户保存的 Codex CLI 登录凭据。Codex 通过 `codex exec --sandbox read-only --ignore-user-config --ignore-rules` 在目标项目目录中工作，输出严格的回答 JSON；模型 provider 由后端显式注入，不加载个人 MCP、插件和 Hook。请求取消、超时、未安装或未登录时会回退索引问答。代码符号同步保持 `CODE_ANALYZER_PROVIDER=static`，避免在同步阶段逐文件调用模型；它只负责兜底索引，不等同于“直接项目问答”。

### 实时进度、恢复与重新同步 {#progress}

导入和手动“同步”都使用同一组持久化进度字段：`syncStage`、`syncProgress`、`syncTotalFiles`、`syncProcessedFiles`、`lastError`。页面发现存在 `syncing` 代码库时，每 1.2 秒刷新列表，所以能依次显示“正在克隆远端仓库”“扫描代码文件”“解析代码符号”“构建业务词典”“清理旧索引”“写入代码符号”“构建调用关系”和“同步完成”。进度保存在数据库中，因此刷新浏览器不会丢失。

同步期间不能重复同步或删除同一代码库。同步失败后，卡片显示具体失败原因；修复网络、权限或源码问题后，用户点击“同步”即可重新扫描现有克隆目录。删除 Git 导入的代码库会同步删除数据库索引、Neo4j 子图以及受控克隆目录；服务端配置的默认本地代码库不会删除。

代码库列表中的“同步”会重新扫描受支持的源码文件、解析类/函数/组件等代码符号、写入符号索引并重建静态调用关系。同步以后台任务方式执行：点击后立即返回，页面每 1.2 秒刷新一次进度；卡片会显示当前阶段、百分比和已处理文件数，刷新浏览器后仍能从数据库恢复进度。同步期间不能重复同步或删除该代码库；失败后会保留失败原因，可修复后重新点击“同步”。

### 失败处理与重试边界 {#failure-retry}

失败原因会写入 `lastError`，前端直接显示后端或 Git 给出的具体信息，而不是只显示“内部错误”。克隆失败时，服务把记录标记为 `failed` 并删除本服务生成的 UUID 克隆目录；此时没有可同步的源码，应修正地址、分支、白名单或权限后重新导入。扫描、解析、写入索引失败时，克隆目录会保留，修复部署配置或解析问题后可点击“同步”重新构建。

同步器对每个代码库加进程内并发锁：同一库 `syncing` 时不能再次同步或删除，避免两次任务互相删除、覆盖索引。同步成功前旧索引会在事务内被替换；代码图谱是后续派生操作，即使 Neo4j 镜像失败，PostgreSQL 中已经成功的代码索引和代码问答仍可用。

### 代码图谱镜像 {#code-graph}

同步完成后，系统会将代码结构镜像到 Neo4j：代码库、代码文件和代码符号分别成为节点，并以“包含文件”“声明”“调用（exact / inferred）”连接。图谱只保存仓库名、路径、语言、行号、签名和关系，不写入完整源码或 SSH 凭据。图谱页面还会在展示时通过“企业智能知识库”虚拟根节点，以“包含代码库”连接已导入的代码库；该边不写入 Neo4j，只表示系统管理归属，不表示文档与代码已形成真实语义关联。进入“知识图谱”后，在“图谱来源”选择“代码图谱”即可查看；已经在本次功能上线前导入的仓库，需要再点击一次“同步”才会建立代码图谱。

图谱镜像发生在 PostgreSQL 索引提交之后，是可重建的派生步骤。Neo4j 暂时不可用时，后端只记录警告，不会回滚已完成的代码入库；代码库会保持“已就绪”，代码问答仍可照常使用符号、调用关系和业务词典。

代码库列表中的“删除”会先要求二次确认，然后删除代码库记录及其符号、调用关系和代码证据索引。对于通过 Git 导入的仓库，系统还会清理应用管理的克隆目录；服务端配置的默认本地代码目录不会被删除。正在同步的代码库不能删除，需要等待同步结束后再操作。

首次部署或升级代码问答模块后，请在后端目录执行 `pnpm migration:run`，确保 `kh_code_repository`、`kh_code_symbol`、`kh_code_relation` 和 `kh_code_evidence` 表，以及 Git 导入和同步进度所需字段已经建立。

后端接口为 `POST /code/repositories/import-git`，请求示例：

```json
{
  "gitUrl": "https://github.com/example/order-service.git",
  "branch": "main",
  "name": "订单服务"
}
```

支持 HTTPS、`ssh://` 和 `git@host:group/repository.git` 地址。默认允许 GitHub、GitLab、Gitee 以及本项目内部 Git 主机 `igit.58corp.com`；部署其他内部 GitLab/Gitea 时，在 `CODE_REPOSITORY_GIT_ALLOWED_HOSTS` 中以逗号配置允许主机，例如 `github.com,gitlab.com,igit.58corp.com,git.example.com`。配置该环境变量后会以它作为完整白名单，不会自动追加默认主机。克隆目录由 `CODE_REPOSITORY_CLONE_ROOT` 配置，默认位于后端工作目录下的 `data/code-repositories`。

### Git 地址与凭据安全边界 {#git-security}

不会接受 `file://`、本地路径或 HTTPS 地址内嵌的用户名、密码、Token。导入弹窗支持填写 PEM 格式 SSH 私钥和密码短语；填写 SSH 私钥时，Git 地址必须使用 `git@host:group/repository.git` 或 `ssh://` 形式，HTTPS 地址不会使用 SSH Key。密钥只通过当前 HTTPS 请求传递，在服务端临时目录和临时 SSH Agent 中使用，导入结束后立即清理，不写入数据库。也可以不填写，直接使用后端运行环境预先配置的 SSH Key 或机器凭据。克隆以浅克隆、单分支、禁用交互式凭据提示的方式执行，超时或失败会清理本次受控临时目录。

## 同步与静态解析 {#sync}

首次代码问答发现 `symbolCount=0` 时会自动同步一次；之后不会因为每次提问重复扫描磁盘。部署或代码更新后，应通过同步接口触发重建。同步器跳过 `.git`、`node_modules`、`dist`、`build`、`target`、`coverage` 等目录，并限制单文件和总文件数，避免把依赖产物或超大生成文件变成问答证据。

**解析规则升级也必须重新同步。** 代码符号是同步时写入 `kh_code_symbol` 的快照。比如新增对 Vue `computed` 和 `methods` 的识别后，已经同步过的仓库仍是旧快照，不会自动出现 `isShowVipEntry` 等新符号；重启后端后，在“知识管理 → 代码库”点击该仓库的“同步”一次，才会用新规则全量重建符号和调用关系。

### 解析与索引详细流程 {#sync-index-flow}

这里的“代码索引”不是 Elasticsearch 向量索引，而是 PostgreSQL 中的一份结构化静态代码快照。核心索引单元是类、函数、组件和接口等代码符号；调用关系和业务词典是围绕这些符号建立的辅助索引。

```mermaid
flowchart TD
    A["Git 导入完成或点击同步"] --> B["CodeSyncService.start<br/>状态改为 syncing，后台执行"]
    B --> C["校验受控根目录<br/>拒绝根目录和用户主目录"]
    C --> D["递归扫描源码"]
    D --> E{"目录、文件和大小是否允许？"}
    E -- "否" --> F["跳过隐藏目录、依赖、构建物、软链接、敏感文件和超大文件"]
    E -- "是" --> G["每 40 个文件并行读取"]
    G --> H["遮蔽 API Key、Secret、Password、Token"]
    H --> I["按扩展名识别 Java、TS、JS、React、Vue"]
    I --> J["逐行正则识别 import、类、接口、枚举、函数、组件和 Endpoint"]
    J --> K["大括号计数定位代码块<br/>最多扫描 180 行、保存 90 行片段"]
    K --> L["生成 ParsedCodeSymbol<br/>路径、名称、限定名、行号、签名、片段、imports"]
    L --> M["汇总仓库业务词典<br/>业务词 → 代码锚点"]
    M --> N["开启 PostgreSQL 事务"]
    N --> O["删除该仓库旧调用关系和旧符号"]
    O --> P["每 100 条批量写入 kh_code_symbol"]
    P --> Q["在符号片段中查找其他符号的 name( 调用形式"]
    Q --> R["每 200 条批量写入 kh_code_relation<br/>同文件 exact，跨文件 inferred"]
    R --> S["更新 sourceRevision、branch、commit、文件数、符号数和业务词典"]
    S --> T["状态改为 ready，索引可供代码问答使用"]
    T --> U["尽力镜像到 Neo4j<br/>失败不回滚 PostgreSQL 索引"]
    B -. "任一主流程异常" .-> V["状态改为 failed<br/>保存 lastError"]

    %% @link A #/docs/code-business-qa?section=sync "查看同步触发条件"
    %% @link B #/docs/code-business-qa?section=sync-index-flow "查看后台同步入口和状态"
    %% @link C #/docs/code-business-qa?section=source-safety "查看受控目录安全边界"
    %% @link D #/docs/code-business-qa?section=scan-rules "查看扫描范围和批处理"
    %% @link E #/docs/code-business-qa?section=scan-rules "查看文件准入规则"
    %% @link F #/docs/code-business-qa?section=scan-rules "查看跳过范围"
    %% @link G #/docs/code-business-qa?section=scan-rules "查看读取批次"
    %% @link H #/docs/code-business-qa?section=regex-rules "查看脱敏正则"
    %% @link I #/docs/code-business-qa?section=static-parser "查看语言识别"
    %% @link J #/docs/code-business-qa?section=regex-rules "查看全部正则规则"
    %% @link K #/docs/code-business-qa?section=static-parser "查看代码块定位与片段上限"
    %% @link L #/docs/code-business-qa?section=symbol-shape "查看符号索引字段"
    %% @link M #/docs/code-business-qa?section=business-glossary "查看业务词典构建"
    %% @link N #/docs/code-business-qa?section=index-storage "查看事务替换和版本快照"
    %% @link O #/docs/code-business-qa?section=index-storage "查看旧索引清理"
    %% @link P #/docs/code-business-qa?section=index-storage "查看符号批量写入"
    %% @link Q #/docs/code-business-qa?section=call-chain "查看调用边推断"
    %% @link R #/docs/code-business-qa?section=call-chain "查看调用关系置信度"
    %% @link S #/docs/code-business-qa?section=index-storage "查看源码版本快照"
    %% @link T #/docs/code-business-qa?section=search "查看索引如何参与代码问答"
    %% @link U #/docs/code-business-qa?section=code-graph "查看 Neo4j 派生图谱"
    %% @link V #/docs/code-business-qa?section=failure-retry "查看失败状态与重试"
```

同步入口有两条，但最终都进入 `CodeSyncService.start()`：Git 导入完成后由 `CodeController.completeGitImport()` 启动，手动同步则由 `POST /code/repositories/:id/sync` 启动。`start()` 先持久化同步状态，然后异步执行 `runSync()`，因此 HTTP 接口返回 `202` 时，后台可能仍在扫描和写入，前端需要继续轮询进度。

### 文件扫描、批处理与脱敏 {#scan-rules}

同步器只接收 `.java`、`.ts`、`.tsx`、`.js`、`.jsx`、`.vue`。它最多收集 12,000 个文件，单个文件不得超过 900,000 字节；隐藏目录、软链接、`.git`、`.svn`、`node_modules`、`dist`、`build`、`coverage`、`target`、`.next`、`.nuxt`、`.idea` 以及 `.env`、`id_rsa`、`credentials.json` 等敏感文件不会进入解析器。

文件以 40 个为一批并行读取。每个文件先执行 `maskSecrets()`，再把相对路径和脱敏后的源码交给 `CodeStaticParserService.parse()`：

```ts
const result = await Promise.all(
  batch.map(async (filePath) => {
    const content = this.maskSecrets(await fs.readFile(filePath, 'utf8'));
    return this.parser.parse(
      relative(rootPath, filePath).replaceAll('\\', '/'),
      content,
    );
  }),
);
parsed.push(...result.flat());
```

同步只读取文本、执行规则分析和写数据库，不安装依赖、不编译源码，也不运行被导入仓库的 Java、Node 或前端脚本。

### 支持的语言与提取内容 {#static-parser}

`CodeStaticParserService` 读取 `.java`、`.ts`、`.tsx`、`.js`、`.jsx`、`.vue` 源码文本，识别类、接口、枚举、普通函数、箭头函数、组件入口和常见 Java Web 注解。每个符号保存相对路径、语言、类型、限定名、起止行、声明签名、有限源码片段和 import 文本。当前实现是安全的规则解析器，接口已经按语言边界隔离；复杂项目可以在不改变索引协议的前提下替换为 JavaParser 或 TypeScript AST 适配器。

解析器先按行拆分源码并收集最多 80 条 `import`/`require`，再逐行应用下面的声明规则。发现声明后，`add()` 会查找该行之前最近出现的类名，生成 `ClassName.methodName` 形式的限定名；随后通过大括号深度寻找代码块结束位置。块结束搜索最多向后检查 180 行，存入索引的 `content` 最多保留声明起始后的 90 行，避免把整份文件复制进数据库和模型上下文。

### 正则匹配规则表 {#regex-rules}

下表按当前实现列出源码解析、业务词提取、调用边推断和脱敏使用的规则。表中正则按 JavaScript/TypeScript 源码写法展示；调用关系中的符号名会先经过正则转义，再动态插入表达式。

| 内容类型 | 适用范围 | 正则或判断 | 产生的结果 | 示例与说明 |
| --- | --- | --- | --- | --- |
| `import` / `require` | 全部支持语言 | `/^\s*(import\|require\s*\()/` | 写入符号的 `imports`，最多 80 条 | 匹配 `import x from 'x'`、`require(...)`；当前调用边主要按名称推断，`imports` 用于解释和后续增强 |
| 类、接口、枚举 | Java、TS、JS、React、Vue | `/\b(class\|interface\|enum)\s+([A-Za-z_$][\w$]*)/` | `symbolKind=class`，并记录后续符号的类名前缀 | 匹配 `class OrderService`、`interface OrderApi`、`enum OrderStatus` |
| Vue 组件入口 | Vue | `/<script\b\|defineComponent\s*\(/` | `symbolKind=component`，名称取文件名 | `OrderForm.vue` 生成组件符号 `OrderForm` |
| Java Web Endpoint | 主要用于 Java | `/@(Get\|Post\|Put\|Patch\|Delete\|Request)(?:Mapping)?\s*\(([^)]*)\)/` | `symbolKind=endpoint`，名称形如 `Post /orders` | 匹配 `@PostMapping("/orders")`；没有参数时路径记为 `/` |
| 普通命名函数 | JS、TS、React、Vue | `/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/` | `symbolKind=function` | 匹配 `async function submitOrder(...)` |
| 变量形式箭头函数 | JS、TS、React、Vue | `/(?:const\|let\|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)\|[A-Za-z_$][\w$]*)\s*=>/` | `symbolKind=function` | 匹配 `const submitOrder = async (id) => ...` 和单参数箭头函数 |
| 带前置返回类型或修饰符的方法 | Java 为主 | `/^\s*(?:public\|private\|protected)?\s*(?:static\s+)?(?:async\s+)?[\w<>, ?]+\s+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*\{/` | 当前写入 `symbolKind=function` | 匹配 `public Order submitOrder(String id) {`；标准 TS 类方法的返回类型位于参数之后，可能被此规则漏掉 |
| Vue Options API / JS 对象简写方法 | Vue、JavaScript | `/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*\{/` | `symbolKind=function` | 匹配 `isShowVipEntry() {}`、`async submit() {}` |
| 控制语句排除 | 函数规则命中后 | 名称不得属于 `if`、`for`、`while`、`switch`、`catch` | 防止把控制结构当成函数 | 这是命中后的名称过滤，不是单独正则 |
| 代码标识符 | 业务词典 | `/[A-Za-z][A-Za-z0-9_$-]{1,}/g` | 从名称、路径、签名和有限片段生成代码检索词 | `submitOrder` 同时保留 `submitorder` 并按驼峰拆出 `submit`、`order` |
| 驼峰切分位置 | 业务词典和查询词 | `/(?=[A-Z])/` | 将标识符拆成稳定词元 | `isShowVipEntry` 拆成 `is`、`show`、`vip`、`entry` |
| 中文业务短语 | 业务词典 | `/[\u4e00-\u9fff]{3,18}/g` | 从中文注释和模板文案生成业务词 | 不再穷举所有二至六字子串，避免“是否”“如果”等噪声 |
| 静态函数调用 | 调用关系 | ``new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`)`` | 生成 `kh_code_relation` 的 `calls` 边 | `submitOrder` 片段出现 `validateOrder(` 时建立调用边；同文件为 `exact`，否则为 `inferred` |
| 常见键值型密钥 | 入解析器前脱敏 | `/(api[_-]?key\|secret\|password\|token\|access[_-]?key)\s*[:=]\s*['"\x60]([^'"\x60\n]+)['"\x60]/gi` | 值替换为 `[REDACTED]` | 与实现中的反引号写法等价，用于遮蔽 `apiKey = "..."`、`password: '...'` 等常见形式 |
| 常见 Key 字面量 | 入解析器前脱敏 | `/\b(sk-[A-Za-z0-9_-]{12,}\|AKIA[0-9A-Z]{12,})\b/g` | 整个字面量替换为 `[REDACTED]` | 覆盖常见 OpenAI Key 和 AWS Access Key 形态 |

这些表达式是轻量规则，不构成完整语法解析器。例如多行方法声明、复杂装饰器、模板字符串中的大括号、注释中的伪代码、同名跨文件函数和动态分发都有可能造成漏识别或推断偏差。

### 符号索引数据结构 {#symbol-shape}

每个解析结果先形成 `ParsedCodeSymbol`，随后补充随机 UUID 和 `repositoryId` 写入 `kh_code_symbol`：

```ts
interface ParsedCodeSymbol {
  relativePath: string;
  language: 'java' | 'typescript' | 'javascript' | 'vue' | 'react';
  symbolKind: 'class' | 'function' | 'method' | 'component' | 'endpoint';
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  signature: string;
  content: string;
  imports: string[];
}
```

例如下面的源码：

```java
class OrderService {
  public Order submitOrder(String orderId) {
    validateOrder(orderId);
    return repository.save(orderId);
  }
}
```

会产生 `OrderService` 和 `OrderService.submitOrder` 等符号记录；`submitOrder` 的记录包含相对路径、声明行号、签名和有限源码片段。如果同一索引中还存在名为 `validateOrder` 的符号，同步器会进一步创建 `submitOrder → validateOrder` 调用边。

### Vue Options API 展示逻辑的提取 {#vue-options-api}

本项目新增了对 Vue Options API 对象方法写法的识别。旧版 Vue 页面常把真正业务条件写在 `computed` 或 `methods` 中，而不是写成独立的 `function`：

```js
computed: {
  isShowVipEntry() {
    if (!this.isVipEntryEnabled) return false;
    return !this.isVipUser;
  },
},
```

现在同步器会把 `isShowVipEntry` 作为独立函数符号入库，片段从该方法起始行开始保存。因此“VIP 是否展示”“某按钮为什么隐藏”能直接命中条件本身，而不是只命中 Vue 文件的 `<script>` 或组件名。该规则同样覆盖 JavaScript 对象中的 `async submit() {}` 等简写方法；`if`、`for`、`while`、`switch`、`catch` 等控制语句会被排除，避免误当成函数。

### 导入时生成仓库业务词典 {#business-glossary}

每次 Git 导入完成后的同步，不只建立“代码符号索引”，还会一次性建立该仓库自己的业务词典，并写进 `kh_code_repository.business_glossary`。词典条目结构是“用户业务词 → 当前仓库真实代码锚点 → 文件和符号位置”，例如：

```text
打电话
  → TelCall、TelConsult、handleCall、callKefu、tel、phone
  → src/components/TelCall/index.vue 等实际文件

提单
  → buyOrder、buildOrder、submitOrder、checkout
  → src/pages/buyOrderB/... 等实际文件
```

构建过程完全是本地只读规则，不会执行仓库代码，也不依赖 LLM：同步器从文件路径、组件名、函数名、字段名、有限源码片段、中文注释和模板文案中提取候选词。它再根据已经存在于同一符号中的**组合代码锚点**补充通用业务表达，例如 `tel`、`phone`、`telephone`、`kefu`，或同时出现 `call` 与电话锚点时，才生成“电话、打电话、拨打、电话咨询、电话下单”等条目；同时出现 `buy/build/submit` 与 `order`，或出现 `checkout` 时，才生成“提单、下单”等条目。单独的 `call`、`order` 可能只是普通回调或排序字段，不会被错误映射。

这不是试图列出自然语言中无限多的“所有词”，而是把**当前仓库可验证的概念**在导入时一次性映射出来。问答时会先使用这份仓库词典扩展问题，再使用全局兜底词典；“精选 C 端”这类跨仓库运行端表达仍由全局词典统一补充 `mpVersion`、`weapp` 等锚点。对“打电话”“提单”等自动别名，词典只保存 `TelCall`、`callKefu`、`buyOrder`、`submitOrder` 等稳定检索锚点，不会因同一词条覆盖多个文件，就把某个无关文件里的全部代码词带入检索。因此新项目中的内部简称、组件名和中文注释不需要逐条修改后端固定规则。词典按词条数量和每个词条的锚点数量设上限，避免大型仓库把整份源码复制到单条数据库记录。

业务词典属于同步快照：首次部署该功能后需执行 `pnpm migration:run`，然后对已有代码库点击一次“同步”。之后源码、注释或命名发生变化时，再次同步即可整体更新词典。可调用 `GET /code/repositories/:id/glossary` 查看词典条目、关联代码词、主要文件和生成时间，用于排查某个业务词为何没有命中。

### 业务词来源的扩展方式 {#business-glossary-sources}

当前同步器已经把“中文注释/模板文案”和预定义语义规则改造成统一候选来源，并新增代码标识符、源码中的 OpenAPI/Swagger 注解、前端路由/UI 标签、数据库注解以及第三方候选清单。所有来源都先转换为“业务词 → 代码锚点 → 来源 → 置信度 → 文件/符号证据”的候选记录，再由聚合器合并去重；Git/Issue、独立 OpenAPI 文件、完整 AST 工具和在线模型仍属于后续扩展能力。

#### 多来源候选词汇聚是什么意思 {#business-glossary-aggregation}

“多来源候选词汇聚”是指：从注释、代码命名、OpenAPI、数据库字段、前端 i18n、Git 提交、Issue 以及第三方静态分析工具中分别发现业务词，先统一收集为候选词，再经过规范化、去重、同义词合并、代码符号关联和置信度计算，最后形成仓库级 `businessGlossary`。它不是把第三方工具的输出直接当成最终业务事实。

例如“退款”可能同时来自以下位置：

```text
注释：执行退款
OpenAPI：申请退款
方法名：requestRefund
数据库字段：refund_status
Git 提交：支持退款订单
```

汇聚后应形成一个可追溯的业务词条，而不是五个互不相关的词条：

```json
{
  "schemaVersion": 2,
  "term": "退款",
  "codeTerms": ["requestRefund", "refund", "refund_status"],
  "sources": ["openapi", "database_metadata", "source_text"],
  "symbolNames": ["OrderService.requestRefund"],
  "confidence": 0.97,
  "evidence": [
    {
      "source": "openapi",
      "sourceRef": "src/order/OrderController.java:40-58#OrderController.requestRefund",
      "relativePath": "src/order/OrderController.java",
      "symbolName": "OrderController.requestRefund",
      "startLine": 40,
      "endLine": 58,
      "confidence": 0.9
    }
  ]
}
```

推荐处理链路如下：

```text
注释、AST、OpenAPI、数据库、Git、第三方工具
                    ↓
              提取候选业务词
                    ↓
              统一格式、大小写和命名
                    ↓
                去重并合并同义词
                    ↓
             关联代码符号、路径和行号
                    ↓
             计算来源可信度和综合分数
                    ↓
                写入 businessGlossary
```

“候选”表示结果仍可能存在误判。例如 `returnData` 不一定表示“退款”，也可能只是“返回数据”。因此候选词只有在能关联到真实代码符号、文件路径或源码片段时，才应作为高可信度检索锚点；Issue、LLM 和向量相似结果应保留较低置信度，只用于扩大召回范围。

| 来源 | 当前状态 | 可以提供什么 | 可采用的实现方式 | 主要风险或限制 |
| --- | --- | --- | --- | --- |
| 符号名、路径、签名、字段名 | 已实现 | `buyOrder`、`submitOrder`、`VipEntry`、目录简称 | `CodeGlossaryCandidateService` 提取英文标识符、拆分驼峰，并为有意义的复合标识符生成英文候选词 | 缩写和通用词歧义较大，不能单独证明业务含义 |
| 中文注释、模板文案 | 已实现 | “会员入口”“电话咨询”等仓库内实际用语 | 当前 `chineseBusinessTerms()` 提取 3–18 字连续中文短语 | 注释可能过时、可能是示例或测试文本 |
| 预定义组合语义规则 | 已实现 | `order + submit → 提单`、`tel + phone → 电话` | 当前 `SEMANTIC_ALIASES` 固定规则 | 覆盖范围依赖人工维护，新增业务需要改代码并重新同步 |
| i18n 文案和前端路由 | 部分实现 | 页面标题、按钮标签、菜单名和路由元数据 | 已识别 Vue/React 符号片段中的 `title`、`label`、`menuName` 等中文值；独立 `locales/*.json` 尚未扫描 | 文案可能通用；需要限制文件范围并处理多语言重复词 |
| OpenAPI/Swagger、GraphQL Schema、接口注解 | 部分实现 | 接口名称、资源名、请求 DTO、字段说明 | 已识别源码符号中的 `@Operation`、`@ApiOperation`、`summary`、`description` 等中文值；独立 JSON/YAML 和 GraphQL schema 尚未扫描 | 接口描述可能不完整，不能替代实现源码；需避免把外部接口当内部业务 |
| 数据库实体和字段元数据 | 部分实现 | 表、字段、状态和枚举的业务名称 | 已识别 TypeORM、Sequelize、Prisma、Java 实体片段中的 `comment`、`columnComment`、`tableComment` 等中文值 | 当前只分析进入符号片段的元数据，独立 SQL/Schema 文件尚未扫描 |
| Git 提交、分支、Issue、PR 标题 | 未接入 | 团队真实使用的业务简称、项目代号和变更上下文 | 通过 Git log 或 Git/Issue 平台 API 拉取文本，按文件变更范围关联到符号 | 需要权限、增量同步和脱敏；标题可能包含敏感信息或历史错误说法 |
| AST/跨引用工具 | 未接入 | 更准确的符号、调用、继承、类型和模块关系 | Tree-sitter、TypeScript Compiler API/ts-morph、JavaParser、Sourcegraph SCIP/LSIF 等 | 这些工具主要提供结构关系，不会自动产生可靠中文业务名，仍需词典或 NLP 层 |
| 规则扫描工具 | 已提供清单桥接 | 通过代码模式识别“支付、权限、库存”等技术语义 | Semgrep、CodeQL 等工具离线生成 `knowledge-hub.business-glossary.json`；同步器不执行工具，只校验并导入候选 | 规则维护成本高，结果是模式命中而非业务事实；必须保留工具名和规则引用 |
| 文档、需求和领域词典 | 未接入 | 产品术语、业务别名、内部简称、同义词 | 从 Markdown、产品 API、企业术语库或配置表导入，按路径、标签或仓库绑定 | 外部词条可能没有源码证据，必须降低置信度并保留来源 |
| 本地 LLM/NLP 抽取 | 已提供清单桥接，未内置模型调用 | 从注释、函数片段、提交说明中归纳候选业务词 | 隔离 Worker 生成固定候选清单，再由同步器校验到本轮文件和符号 | 可能幻觉、成本和隐私风险；第三方候选置信度会被限制，不能覆盖高置信度规则结果 |
| Embedding/实体链接 | 未接入 | 发现“酒店报销额度”与 `hotelAllowance` 等语义近邻 | 生成业务词和符号向量，增加候选召回后仍回到文件/行号证据 | 语义相似不等于源码证明，需与精确命中并列而不能替代 |

推荐的扩展顺序是：先导入低风险、可追溯的结构化来源（i18n、OpenAPI、领域词典），再接入 Git/Issue 文本，最后才考虑 LLM 或 Embedding。无论使用哪种三方工具，产出的候选都必须保存来源和代码定位信息。当前桥接文件固定为仓库根目录的 `knowledge-hub.business-glossary.json`，支持直接数组或 `{ "entries": [] }`；文件最大 1 MB、最多读取 1000 条，软链接、越界路径以及无法匹配本轮符号的记录都会被忽略。示例：

```json
{
  "entries": [
    {
      "term": "取消订单",
      "codeTerms": ["cancelOrder", "order"],
      "relativePath": "src/order/OrderService.ts",
      "symbolName": "OrderService.cancelOrder",
      "provider": "semgrep",
      "sourceRef": "semgrep:cancel-order-rule-v1",
      "confidence": 0.81
    }
  ]
}
```

同步器使用实际索引符号的起止行覆盖外部输入中的定位信息，并把来源统一记为 `third_party`。第三方候选置信度最高按 `0.85` 写入；同一业务词由多个独立来源命中时，聚合器按来源类型各取一个最高值后计算综合置信度，避免重复注释无限抬高分数。`GET /code/repositories/:id/glossary` 现在返回 `schemaVersion=2`、`sourceStats`，每个新词条包含 `sources`、`confidence` 和有限的 `evidence`。旧 JSONB 数据不需要迁移，已有代码库重新同步后会生成 v2 词条。

合并时应遵循三条边界：

1. 外部词源只能增加候选，不能绕过文件路径、符号和源码片段定位；最终代码回答仍必须回到 `kh_code_symbol` 证据。
2. `semantic_rule`、源码标识符和同文件中文注释属于高可追溯来源；Issue、PR、LLM 和 Embedding 结果应标记为较低或待审核置信度。
3. Git/Issue API、第三方扫描器和模型调用必须使用最小权限、增量同步和脱敏；原始提交内容、访问令牌和企业敏感文本不应直接写入 `businessGlossary`。

因此，第三方工具可以帮助扩大“业务词发现”范围，但不能把它们的标签直接当作事实。当前项目的安全默认仍是：本地规则生成候选，PostgreSQL 保存可追溯锚点，回答阶段只引用同步索引中的源码片段。

### PostgreSQL 索引、版本快照与调用关系 {#index-storage}

代码解析完成后，服务会在一个数据库事务中先删除该代码库旧的符号和调用关系，再分批写入新的 `kh_code_symbol` 记录，避免大型仓库一次性写入造成数据库参数过多。无论符号来自 Codex 还是本地兜底解析器，最终都会经过路径、语言、符号类型、行号和源码片段校验；每个符号包含相对路径、语言、类型、限定名、起止行、签名、有限源码片段和 import 信息；业务词典同时保存到 `kh_code_repository.business_glossary`，并记录 `glossaryUpdatedAt`。

随后系统根据同文件调用、名称和 import 等信息生成静态调用关系，写入 `kh_code_relation`；它的可信度标记为 `exact` 或 `inferred`，不能当作运行时 Trace。同步完成时还会写入文件数、符号数、`sourceRevision`、Git 分支、commit、最后同步时间和 100% 进度。这样每条最终代码证据都能追溯到具体的代码版本。

Codex 模式让模型从源码上下文中补充跨语言、Vue 模板事件和业务语义，但它仍只返回源码中可定位的符号，不等于运行时 Trace。动态反射、运行时依赖注入、代理、字符串拼接调用、复杂宏和跨服务 RPC 仍可能无法被准确解析；调用关系继续由入库阶段基于符号名称、同文件文本和 import 做受控推断。若模型不可用，回退路径仍是 Java、Vue/React、TypeScript/Node 的不执行规则解析，并保留同样的路径白名单和“不执行用户代码”约束。

## 代码检索 {#search}

## 直接 Codex 项目问答 {#direct-codex}

开启 `CODE_DIRECT_ANSWER_ENABLED=true` 后，代码库问题会先完成代码库选择，然后由后端执行 `codex exec`，把目标代码库作为只读工作目录，把用户问题作为任务交给 Codex。Codex 可以自行搜索文件、查看上下文和跟踪调用路径，最终按照回答 JSON 返回中文结论。这个模式不要求先把所有源码拼接进 HTTP 请求，也不会把整个项目复制到数据库。

Codex 进程使用 `--sandbox read-only`，提示词明确禁止修改文件、安装依赖、启动项目和执行改变项目状态的命令。服务端通过 `AbortSignal` 监听前端停止按钮，取消时终止 Codex 子进程；超时、未安装、未登录、返回空内容或多个代码库无法确定目标时，系统自动回到索引问答。直接模式的回答仍带有代码库、commit 和版本元数据，但前端不展示完整代码证据列表。

本次优化的目标是解决“代码文件里有逻辑，但自然语言问题返回证据不足”的情况。此前检索更依赖原始字符串，且只查看最近写入的部分符号；当用户说“提单页”，而目录叫 `buyOrderB`，或条件写在 Vue 的 `computed` 中时，模型拿不到关键片段。

代码库问答是一条独立链路：单个已就绪项目可直接作为 Codex 工作目录；多个项目时先用已有索引覆盖度确定目标，再由 Codex 直接读取项目回答。Codex 失败才进入 PostgreSQL 符号、调用关系和业务词索引链路。它不查询 Elasticsearch，不生成查询 embedding，也不执行文档 BM25、RRF 或 Cross Encoder。`knowledgeScope=code` 会直接进入该链路；`knowledgeScope=knowledge` 始终进入文档问答；`auto` 或旧客户端未传范围时，后端只在问题明确包含代码、源码、调用链、类名、方法名、接口实现、Java、Vue 等实现诉求时自动进入代码链路。

```mermaid
flowchart TD
    A["用户提交问题和 knowledgeScope"] --> B{"是否进入代码证据域？"}
    B -- "knowledge" --> C["进入文档知识库 RAG"]
    B -- "code 或 auto 命中代码诉求" --> D{"是否指定 codeRepositoryId？"}
    D -- "是" --> E["只读取指定受控代码库"]
    D -- "否" --> F["列出全部代码库"]
    E --> G["跳过 syncing<br/>跳过 failed 且无符号的仓库"]
    F --> G
    G --> H{"symbolCount 是否为 0？"}
    H -- "是" --> I["首次查询触发一次静态索引同步"]
    H -- "否" --> J["准备当前仓库检索"]
    I --> J

    subgraph TERMS["检索词生成"]
        J --> K["提取英文原词、驼峰词、连续中文和中文二字词"]
        K --> L["优先加载仓库业务词典<br/>业务词 → 真实代码锚点"]
        L --> M["补充全局业务映射并去重<br/>最多保留 32 个词"]
    end

    subgraph RANK["全量符号扫描与证据覆盖"]
        M --> N["从 PostgreSQL 读取该仓库全部 kh_code_symbol"]
        N --> O["按标识符、业务锚点和意图匹配"]
        O --> P["保留全部结构化命中符号"]
        P --> Q["按相对路径、起始行和限定名稳定排序"]
        Q --> R["计算意图覆盖度并生成诊断评分<br/>评分不裁剪证据"]
    end

    R --> S{"是否检索多个代码库？"}
    S -- "是" --> T["先比较返回符号数<br/>再比较意图覆盖度"]
    S -- "否" --> U["确定最终仓库和源码证据"]
    T --> U
    U --> V["首个稳定排序符号作为入口<br/>BFS 展开静态调用链"]
    V --> W["最多 3 层、20 个节点<br/>关系标记 exact 或 inferred"]
    W --> X["组装 C1/C2/C3 源码证据和调用链"]
    X --> Y["回答模型只依据全部源码证据生成结论"]
    Y --> Z{"结论能否由源码验证？"}
    Z -- "否" --> ZA["insufficientEvidence=true<br/>保留内部诊断，前端不展示代码列表"]
    Z -- "是" --> ZB["校验回答中的 Cn 编号<br/>保留版本、commit、证据、调用链和诊断"]
    ZA --> ZC["SSE data-done 并持久化问答"]
    ZB --> ZC

    %% @link A #/docs/code-business-qa?section=request "查看 knowledgeScope 请求参数"
    %% @link B #/docs/code-business-qa?section=request "查看代码与文档证据域分流"
    %% @link C #/docs/code-business-qa?section=request "查看文档问答边界"
    %% @link D #/docs/code-business-qa?section=repository-selection "查看代码库选择方式"
    %% @link E #/docs/code-business-qa?section=repository "查看指定受控代码库"
    %% @link F #/docs/code-business-qa?section=repository-selection "查看多代码库遍历"
    %% @link G #/docs/code-business-qa?section=sync "查看仓库状态和同步条件"
    %% @link H #/docs/code-business-qa?section=sync "查看首次索引判断"
    %% @link I #/docs/code-business-qa?section=sync-index-flow "查看静态索引构建流程"
    %% @link J #/docs/code-business-qa?section=search "查看代码检索入口"
    %% @link K #/docs/code-business-qa?section=query-terms "查看原词、驼峰词和中文词提取"
    %% @link L #/docs/code-business-qa?section=business-glossary "查看仓库业务词典"
    %% @link M #/docs/code-business-qa?section=business-terms "查看全局业务映射和词数上限"
    %% @link N #/docs/code-business-qa?section=search-scope "查看全量符号加载"
    %% @link O #/docs/code-business-qa?section=scoring "查看字段评分权重"
    %% @link P #/docs/code-business-qa?section=search-scope "查看候选过滤和排序"
    %% @link Q #/docs/code-business-qa?section=search-scope "查看焦点文件选择"
    %% @link R #/docs/code-business-qa?section=search-scope "查看证据阈值和数量上限"
    %% @link S #/docs/code-business-qa?section=repository-selection "查看单库与多库分支"
    %% @link T #/docs/code-business-qa?section=repository-selection "查看最佳代码库选择规则"
    %% @link U #/docs/code-business-qa?section=search-scope "查看最终源码证据"
    %% @link V #/docs/code-business-qa?section=call-chain "查看调用链入口和遍历方式"
    %% @link W #/docs/code-business-qa?section=call-chain "查看调用链深度与置信度"
    %% @link X #/docs/code-business-qa?section=answer "查看模型输入证据格式"
    %% @link Y #/docs/code-business-qa?section=answer "查看源码约束回答"
    %% @link Z #/docs/code-business-qa?section=answer "查看证据充分性判断"
    %% @link ZA #/docs/code-business-qa?section=answer "查看证据不足处理"
    %% @link ZB #/docs/code-business-qa?section=sse "查看最终代码结果结构"
    %% @link ZC #/docs/code-business-qa?section=persistence "查看 SSE 与持久化"
```

### 检索词如何产生 {#query-terms}

系统保留用户输入的英文词，并提取连续中文片段和二字切分词；如果输入了驼峰标识符，例如 `isShowVipEntry`，也会保留完整标识符并切分其中的英文单词。然后先查询当前仓库同步时生成的业务词典，最后再执行业务全局兜底扩展。检索词有上限，避免一句很长的问题让低价值词挤占模型上下文；本次上限从 20 个提高到 32 个，优先保留原词和仓库业务词典扩展词。

### 用户问题如何映射到代码符号 {#query-to-symbol}

系统不会让模型直接猜一个类名或方法名，也不会把整句问题直接转换成单个符号。实际过程是：

```text
用户问题
  → 英文标识符、驼峰词、连续中文和中文二字词
  → 仓库业务词典与全局业务词扩展
  → 最多 32 个去重后的检索词
  → 与当前仓库全部 kh_code_symbol 逐条匹配
  → 按符号名、路径、签名、源码片段评分
  → 选择最高分符号及其焦点文件证据
```

例如问题：

```text
提单页 VIP 提示条为什么不展示？
```

会保留 `提单`、`VIP`、`提示条`、`展示` 等中文词，并从仓库词典或全局映射中补充：

```text
buyorder、buildorder、submitorder、checkout
vipentry、bottomvipbtn、vipsalebar、isvipuser
show、display、visible、entry、isshow、bar、slogan
```

如果问题本身包含 `isShowVipEntry`，系统还会保留完整标识符，并按驼峰切分为 `is`、`show`、`vip`、`entry`。这些词仍然只是检索词，不是最终符号；系统随后从 PostgreSQL 读取该仓库的全部 `kh_code_symbol`，再进行字段匹配。

#### 检索词的四类来源

| 来源 | 当前实现 | 示例 | 用途 |
| --- | --- | --- | --- |
| 英文原词 | `/[a-z][a-z0-9_$-]{1,}/gi` | `isShowVipEntry` | 保留用户明确输入的代码标识符 |
| 驼峰切分词 | `split(/(?=[A-Z])/)` | `is`、`show`、`vip`、`entry` | 让完整标识符的局部词也能命中 |
| 中文片段 | `/[\u4e00-\u9fff]{2,}/g` 加中文二字切分 | `提单页`、`提单`、`单页` | 识别自然语言问题中的业务表达 |
| 业务扩展词 | 仓库 `businessGlossary` 优先，全局 `businessExpansion` 兜底 | `提单 → buyorder、submitorder` | 把业务词映射到真实代码命名 |

仓库词典优先于全局固定词表。例如同步时如果仓库发现 `buyOrderB`、`submitOrder` 和 `checkout`，词典可以把“提单”绑定到这些真实锚点；如果没有仓库词典，则使用全局的“提单/下单 → buyOrder/buildOrder/submitOrder/checkout”映射。最终词集合去重并截断到 32 个，避免长问题中的低价值词挤占检索预算。

#### 符号匹配与评分

每个检索词会与代码符号的四个字段比较：

| 匹配字段 | 分值 | 示例 |
| --- | ---: | --- |
| `name` 或 `qualifiedName` | +12 | `isShowVipEntry` 命中 `vipentry` |
| `relativePath` | +8 | `buyOrderB/.../BottomBtn.vue` 命中 `buyorder` |
| `signature` | +5 | `isShowVipEntry()` 命中 `show` |
| `content` | +2 | 源码片段命中 `isVipUser` 或 `BottomVipBtn` |

当前实现的核心评分逻辑是：

```ts
const identity = `${symbol.name} ${symbol.qualifiedName}`.toLowerCase();
const path = symbol.relativePath.toLowerCase();
const signature = symbol.signature.toLowerCase();
const content = symbol.content.toLowerCase();

return terms.reduce((score, term) => {
  if (identity.includes(term)) return score + 12;
  if (path.includes(term)) return score + 8;
  if (signature.includes(term)) return score + 5;
  if (content.includes(term)) return score + 2;
  return score;
}, 0);
```

这里的 `if` 顺序很重要：对同一个 `term`，一旦命中符号名/限定名，就不会继续给路径、签名或源码片段重复加分。因此同一个词同时出现在多个字段中时，只采用最高优先级的一档分值；不同检索词的得分会累加。最终只保留 `score > 0` 的符号，再按总分从高到低排序。这个分数是可解释的启发式排序值，不是 BM25、向量相似度或 LLM 评分，也没有做归一化。

`symbolCount` 不参与上述分数计算。它只在进入检索前用于判断仓库是否已有静态符号索引：`symbolCount = 0` 时先触发一次同步，完成后再扫描符号；索引准备好后，才计算每个符号的 `score`。如果没有显式指定仓库，系统会对各仓库分别完成这一步，再比较各自的最高分 `topScore`；最高分相同才比较最终返回的符号数。

对应实现见 `knowledge-hub-backend/src/code/code-ask.service.ts` 的 `prepare()`、`searchSymbols()` 和 `score()`。

因此 `src/pages/buyOrderB/components/common/BottomBtn.vue` 中的 `isShowVipEntry`，通常会因为同时命中 `buyorder`、`vipentry`、`show` 等词而排在只有普通 `vip` 文本命中的符号之前。该逻辑位于 `CodeAskService.searchTerms()` 和 `CodeAskService.score()`。

#### 从候选符号到最终证据

评分完成后，不会把所有命中符号都交给模型。系统会：

1. 过滤分数为 0 的符号并按分数降序排列。
2. 取最高分符号作为主符号。
3. 把主符号所在文件设为本轮焦点文件。
4. 只保留同一文件、且分数达到最高分 65% 以上的符号；最低分数为 10。
5. 同一文件最多返回 3 段源码证据。
6. 以最高分符号作为入口，继续展开最多 3 层、最多 20 个节点的静态调用链。

因此一个问题最终可能得到：

```text
BottomBtn.isShowVipEntry
BottomBtn.getVipEntryConfig
BottomBtn.checkVipUser
```

这三个符号来自同一个焦点文件，并不是把所有包含 `vip` 的页面都混入回答上下文。

#### 当前边界

该映射是可解释的关键词匹配，不是 LLM 直接命名，也不是向量语义检索。它当前不使用 Embedding、Elasticsearch 或 BM25。如果用户使用的业务词没有出现在仓库业务词典、全局业务映射、文件路径、符号名、签名、中文注释或有限源码片段中，就可能无法命中正确符号。对于动态反射、依赖注入、代理、字符串拼接调用和跨服务 RPC，也不能把检索结果当作运行时真实调用。

### 中文业务词映射 {#business-terms}

全局业务词典不是让模型猜答案，而是帮助它找到可验证源码。当前仓库词典优先于该全局兜底词典；全局词典仍保留“优惠券、退款、库存、登录、权限、订单”等跨项目表达，以及前端提单场景的常用映射：

- “提单”或“下单”会补充 `buyOrder`、`buildOrder`、`submitOrder`、`checkout`。
- “精选”会补充 `jingxuan`、`mpVersion`、`weapp`、`osIsInWeapp`；“C端”会补充小程序、运行端和 App 判断字段。
- “VIP”会补充 `vipEntry`、`BottomVipBtn`、`VipSaleBar`、`isVipUser`。
- “展示”会补充 `show`、`display`、`visible`、`entry`、`isShow`；“入口”会补充 `entry`、`vipEntry`、`BottomVipBtn`。

匹配采用“问题中是否包含业务词”，而不是要求整个中文片段完全相同。这样“精选 C 端页面中的提单页 VIP 展示逻辑是什么”中即使“提单”被包在较长中文句子里，也会触发 `buyOrder` 扩展。

### 全库候选、评分与仓库选择 {#search-scope}

每个候选符号都从符号名与限定名、相对路径、声明签名和源码片段四个位置计算分数。符号名和限定名命中加 12 分，路径命中加 8 分，签名命中加 5 分，源码片段命中加 2 分。这样 `buyOrderB/components/common/BottomBtn.vue` 会因路径命中“提单 → buyOrder”而排在仅包含普通 `vip` 字样的文件之前；`isShowVipEntry` 则会因符号名精确命中进一步提高。

系统不再按 `createdAt` 只取最近写入的 2500 个符号，而是扫描该代码库的全部符号后排序。排序后不会把所有泛化命中直接展示：最高分符号所在文件被认定为本轮“业务焦点”，只保留该文件内分数达到最高分 65% 以上的片段，且最多返回三段。这样“提单页 VIP 提示条”会返回 `buyOrderB/.../BottomBtn.vue` 的展示条件，不会把详情页 VIP、用户会员信息、VIP 接口地址等仅仅含有 `vip` 字样的代码混进引用列表。没有明确指定仓库时，系统会分别检索每个已就绪代码库，先比较最高分，再比较命中数量，选择真正最相关的仓库；不会再让“命中很多低相关 VIP 字样”的仓库压过包含 `buyOrder/isShowVipEntry` 的仓库。

### 评分示例：提单页 VIP 展示 {#scoring}

提问“精选 C 端页面中的提单页的 VIP 提示条展示逻辑是什么？”后，系统会保留 `vip`，并补充 `buyOrder`、`mpVersion`、`weapp`、`vipEntry`、`BottomVipBtn`、`VipSaleBar`、`isVipUser`、`show` 等词。典型高分路径是 `src/pages/buyOrderB/components/common/BottomBtn.vue`：该文件既命中 `buyOrder` 路径，又包含 `isShowVipEntry` 和 `BottomVipBtn`。它会成为业务焦点，引用列表只保留该文件内与提示条展示有关的高分片段。同步新索引后，模型可以据此定位到“入口开关开启、非 VIP 用户、运行端/小程序限制、城市白名单、来源限制、标准 SKU 白名单”等实际条件，而不是只根据零散的 VIP 变量回答。

当前仍是可解释的关键词检索，不依赖向量库。后续接入代码向量或 Embedding 时，应将向量结果和现有精确词命中并列展示，且仍保留文件和行号作为最终证据。

### 多代码库选择 {#repository-selection}

用户没有在问答页指定某个仓库时，系统会遍历所有 `ready` 状态的代码库进行相同检索。选择规则不是“谁返回的条数多”，而是“谁的最高分更高；最高分相同才比较命中条数”。因此，含有一个 `buyOrderB/isShowVipEntry` 精确命中的仓库，会优先于含有许多泛化 `vip` 命中的仓库。

## 静态调用链 {#call-chain}

同步时 `CodeSyncService` 在每个已提取符号的有限源码片段中寻找其他已知符号的调用形式 `name(`，并建立 `calls` 边。问答时以最高相关符号为入口，按广度优先最多展开三层、最多二十个节点，形成可读的多层调用链。每个节点现在包含自己的源码片段、签名、语言和行号，所以即使它没有进入前八条检索证据，也可以直接点击查看。

- `exact`：调用方和目标在同一文件中，可直接定位到同一份源码的调用文本。
- `inferred`：目标通过符号名或 import 范围推断，可能受到重名、动态注入或多态影响。

页面会把 `inferred` 显示为“推断”。它不是错误，而是系统主动披露静态分析的不确定性；用户应点击节点检查实际片段，而不是把它当作线上运行顺序的绝对证明。

## 基于代码证据的回答 {#answer}

代码回答分成两种实现：直接 Codex 模式由 `CodeDirectAnswerService` 在受控目录中自行搜索源码，返回 `toDirectResponse()` 生成的中文结论，`citations` 为空；静态索引兜底模式才由 `CodeAskService` 建立 `[C1]` 等稳定编号，并把源码片段交给 `AnswerGenerationService.generateCodeDetailed()`。两种模式都要求只能依据当前项目源码，不能虚构类、字段、条件或调用。源码位置、版本和诊断信息只作为后台元数据保存，前端代码库模式只展示回答正文。

模型未配置、调用失败或返回空文本时，不会中断问答：服务退回为简短的可定位结论。完全没有命中，或模型明确表示代码不能验证结论时，统一返回“没有足以回答的可验证证据”，并且不返回代码证据列表。

## SSE 协议与前端展示 {#sse}

代码模式仍使用 AI SDK 的 UI Message SSE 协议。直接 Codex 路径依次发送 `data-status(stage=code_indexing)`、`data-status(stage=code_direct_analysis)`、`data-retrieval(plan=codex_direct)`、空的 `data-citations` 和 `text-delta`；Codex 失败后，服务发送 `code_index_fallback` 并切换到静态索引回答。代码候选不会在结论生成前推送给前端。

`data-done.code` 仅在最终结论可由代码验证时作为内部元数据出现，包含 `repositoryId`、同步时间、源码版本、Git commit、候选证据和调用链。当前前端 `getMessageCode()` 明确返回 `null`，因此代码库模式只展示回答正文，不渲染代码证据列表或源码抽屉；证据仍在服务端用于回答约束、QA 审计和历史持久化。

### 前端代码证据面板 {#frontend}

范围选择会在提问时固定写入本轮请求。前端通过 `knowledgeScope=code` 进入代码域，处理中显示“正在检索代码库”；回答完成后只显示正文，后端返回的 `data-done.code` 不会转成用户可见证据卡片。历史消息仍保留服务端的代码元数据，但页面不会因此重新扫描代码库。

### 检索诊断 {#diagnostics}

服务端仍会在 `data-done.code.diagnostics` 中记录本轮检索过程：扫描了多少代码符号、其中多少符号命中、最终返回多少候选、实际使用了哪些检索词，以及主要命中的相对文件路径。字段包括 `scannedSymbols`、`matchedSymbols`、`returnedSymbols`、`terms`、`matchedPaths`；这些字段用于日志、QA 记录和问题排查，当前不在前端展示。

诊断数据用于排查“业务词没有映射”“同步后符号数量异常”“命中落在错误目录”等问题。证据不足时服务端会将 `insufficientEvidence=true` 写入结果，但前端仍只显示证据不足的回答正文，不展示候选源码列表；此时应先确认代码库是否已用新规则重新同步，再检查问题中是否包含可定位的业务词、页面名、接口名或方法名。

## 持久化与隐私边界 {#persistence}

会话仍由 `ChatService.persistAskResult()` 持久化：用户问题、回答、常规 QA 字段照旧保存；仅已验证结论对应的代码证据会写入助手消息 `metadata.code`，因此重新打开历史会话仍能查看。当前实现不把完整代码另存到 QA 记录列，源代码片段只在代码索引和对应消息元数据范围内使用。

接入真实企业仓库前，应确认代码库目录只包含已授权项目，并在 API 网关、数据库备份、LangFuse 脱敏策略中处理密钥、个人信息和商业机密。不要把 `.env`、依赖缓存、构建物或运行日志纳入可同步目录。

同步器会拒绝根目录和用户主目录，跳过隐藏目录、软链接、`.env`、密钥和凭据文件，并对常见 API Key、Token、密码字段做脱敏。同步任务有进程内并发锁；同步失败后不会在每次提问时自动重复扫描，必须通过同步按钮或同步接口重试。成功索引会记录 `sourceRevision`、Git 分支和 commit，便于回答追溯到具体代码版本。

## 关键代码位置 {#code}

- `knowledge-hub-backend/src/code/code.controller.ts`：Git 导入、后台任务调度和同步接口，导入/同步均立即返回 `202`。
- `knowledge-hub-backend/src/code/code-repository.service.ts`：Git 地址校验、远端分支读取、受控浅克隆、失败清理和词典查询接口。
- `knowledge-hub-backend/src/code/code-sync.service.ts`：受限扫描、脱敏、符号持久化、调用边推断、进度和版本快照。
- `knowledge-hub-backend/src/code/code-repository-analyzer.service.ts`：代码解析适配层；按配置调用服务端 Codex 结构化解析，并在失败时回退本地解析器。
- `knowledge-hub-backend/src/code/code-direct-answer.service.ts`：调用 `codex exec` 在目标项目只读目录中直接回答用户问题，并处理超时、取消和输出解析。
- `knowledge-hub-backend/src/code/code-static-parser.service.ts`：Java、Vue、React、TypeScript、Node 的轻量结构提取。
- `knowledge-hub-backend/src/code/code-glossary-candidate.service.ts`：从源码文本、语义规则、复合标识符、OpenAPI、UI 和数据库元数据生成统一候选词。
- `knowledge-hub-backend/src/code/code-glossary-contribution.service.ts`：安全读取第三方候选清单，并校验文件和符号证据。
- `knowledge-hub-backend/src/code/code-glossary.service.ts`：聚合多来源候选，合并代码锚点、来源、证据和置信度。
- `knowledge-hub-backend/src/graph/code-graph-sync.service.ts`：将已提交的代码索引镜像到 Neo4j。
- `knowledge-hub-backend/src/code/code-ask.service.ts`：代码证据检索、调用链和模型输入编排。
- `knowledge-hub-backend/src/code/entities/code-evidence.entity.ts`：QA 代码证据审计记录。
- `knowledge-hub-backend/src/retrieval/document-ask.service.ts`：SSE 中的自动代码问题分流和 `data-code` 输出。
- `knowledge-hub-frontend/src/views/AiQaPage.vue`：范围选择、代码模式等待状态和回答正文展示边界；代码证据元数据不在用户界面渲染。
- `knowledge-hub-backend/src/chat/chat.controller.ts`、`chat.service.ts`：SSE 开始前持久化用户问题，回答完成后补写助手消息和 QA 记录。

代码库管理接口还包括 `GET /code/repositories/:id/symbols`，可按符号名、限定名或路径分页查看索引；历史 QA 的代码证据可通过 `GET /chat/qa-records/:id/code-evidence` 查询。
