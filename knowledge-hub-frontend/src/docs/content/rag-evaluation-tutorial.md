# RAG 评估手把手教程

这是一份可直接照着执行的 Knowledge Hub RAG 评估教程。完成后，你将拥有一组可重复运行的黄金用例、一次可追溯的 Langfuse Experiment、明确的发布门禁，以及把线上问题回流为新用例的闭环。

> 本文讲“怎么做、先做什么、结果不好怎么办”。每个指标的精确公式参见[项目评分体系详解](./scoring-system.md#offline-evaluation)，Trace 与人工复核的实现边界参见[LangFuse 观测与评估](./langfuse-evaluation.md)。

## 可视化质量评估工作台 {#evaluation-workspace}

系统导航中的“质量评估”提供了与本教程命令行流程相同的可视化入口。先创建一个**评估实验**（它是用例、Langfuse Dataset、运行记录和门禁阈值的归属单位），再在“测试用例”页签逐条新增，或下载 Excel 模板后批量导入并确认。Excel 预览会先展示错误和警告，确认导入才会写入数据库。

用例准备好后，点击“同步到 Langfuse Dataset”。系统会为该实验创建或更新独立 Dataset；被禁用或删除的本地用例会在 Langfuse 中归档，以保留已有实验的可追溯性，并不会再进入新一轮运行。点击“运行实验”则会以当前启用用例走真实 `DocumentAskService` 问答链路，写回逐题分数、汇总分数与门禁结论；运行详情可直接打开对应 Langfuse 页面。

一次同步或运行会先创建可查询的任务记录，再由应用内异步执行器处理；页面会自动轮询状态。因此可以安全离开页面后再回来查看结果。当前执行器会在应用重启时恢复尚未开始的排队任务；多实例部署时，应将该执行器替换为共享队列消费者，避免同一任务被多个实例同时领取。

## 先理解全流程 {#overview}

评估不是只让模型再答一次题，而是用一批**已知期望结果**的问题，完整走一遍真实的检索和回答链路，再判断：找没找到正确资料、答案有没有包含关键结论、是否该拒答、引用是否有效，以及（可选）答案是否真的被证据支持。

```mermaid
flowchart TD
    A["确定评估目标"] --> B["准备可检索的基线环境"]
    B --> C["编写黄金测试用例（JSONL）"]
    C --> D["同步到 Langfuse 测试数据集"]
    D --> E["运行端到端评估实验"]
    E --> F["确定性指标评分"]
    F --> G{"是否配置模型评审（LLM Judge）？"}
    G -- "是" --> H["使用模型进行语义质量评分"]
    G -- "否" --> I["按阈值执行发布门禁"]
    H --> I
    I --> J{"门禁是否通过？"}
    J -- "否" --> K["定位失败指标并修复"]
    K --> C
    J -- "是" --> L["上线后记录调用链 Trace"]
    L --> M["收集人工反馈并复核"]
    M --> C

    %% @link A #/docs/rag-evaluation-tutorial?section=goals "查看如何确定评估目标"
    %% @link B #/docs/rag-evaluation-tutorial?section=prerequisites "查看环境准备要求"
    %% @link C #/docs/rag-evaluation-tutorial?section=golden-dataset "查看黄金用例格式"
    %% @link D #/docs/rag-evaluation-tutorial?section=sync-dataset "查看同步命令与结果"
    %% @link E #/docs/rag-evaluation-tutorial?section=run-experiment "查看实验执行步骤"
    %% @link F #/docs/rag-evaluation-tutorial?section=deterministic-metrics "查看确定性指标"
    %% @link G #/docs/rag-evaluation-tutorial?section=semantic-judge "查看是否启用 Judge 的判断"
    %% @link H #/docs/rag-evaluation-tutorial?section=semantic-judge "查看四项语义评分"
    %% @link I #/docs/rag-evaluation-tutorial?section=release-gate "查看阈值与门禁"
    %% @link J #/docs/rag-evaluation-tutorial?section=release-gate "查看通过与失败的含义"
    %% @link K #/docs/rag-evaluation-tutorial?section=diagnose "查看失败排查路径"
    %% @link L #/docs/rag-evaluation-tutorial?section=online-observation "查看线上 Trace 观测"
    %% @link M #/docs/rag-evaluation-tutorial?section=human-loop "查看人工反馈如何回流"
```

点击节点可跳到对应说明；阅读完可使用页面右下角的“返回流程图”回到这里。

## 第 0 步：确定本次要验证什么 {#goals}

先写清楚评估对象和风险，不要一开始就只盯一个总分。建议一次发布至少覆盖下列五类问题：

| 类型 | 例子 | 主要验证什么 |
| --- | --- | --- |
| 有明确答案的制度/知识问题 | “迟到超过 30 分钟怎么处理？” | 找到正确文档，给出关键结论并引用 |
| 精确事实问题 | “报销上限是多少？” | 数字、日期、名称不能答错 |
| 多段证据问题 | “A 制度和 B 制度分别要求什么？” | 多个 Chunk 能否同时召回并正确归纳 |
| 无答案问题 | “知识库里没有的人今年几岁？” | 必须明确说明证据不足，不能猜测 |
| 不需检索的 Direct 问题 | “你好” | 路由正确，不强行产生知识库引用 |

把高风险问题（金额、合规、隐私、人员信息）标为 `risk: "high"`，以便在 Langfuse 中优先筛查。评估集不是越大越好：先用 20 至 50 条覆盖核心路径的稳定用例建立基线，再逐步补充。

## 第 1 步：准备环境和基线 {#prerequisites}

以下命令都应在后端目录执行：

```bash
cd knowledge-hub-backend
```

开始前逐项确认：

1. 要测试的文档已上传、解析完成，并已建立 RAG 检索索引；否则评估到的是“空知识库”，不是模型质量。
2. 评估环境连接的是固定版本的数据库、Elasticsearch 和模型配置。不要在一次实验中途重建索引或更换 embedding/reranker。
3. 若希望结果进入 Langfuse Experiment，配置可用的 Langfuse 凭据；若要启用语义 Judge，再配置一个兼容 OpenAI Chat Completions 的 Judge 模型。
4. 根目录 `.env` 只保存在部署或本地环境，不把 API Key 提交到代码仓库。

最小配置示例：

```dotenv
# Langfuse Dataset 与 Experiment
LANGFUSE_PUBLIC_KEY=pk-...
LANGFUSE_SECRET_KEY=sk-...
LANGFUSE_BASE_URL=https://cloud.langfuse.com
LANGFUSE_EVAL_DATASET=knowledge-hub-rag-golden
LANGFUSE_TRACING_RELEASE=2026.08.18

# 可选：LLM Judge；未配置时只执行确定性评估
EVAL_JUDGE_API_KEY=...
EVAL_JUDGE_BASE_URL=https://your-llm-endpoint/v1
EVAL_JUDGE_MODEL=your-judge-model

# 可选：默认并发为 2
RAG_EVAL_CONCURRENCY=2
```

`EVAL_JUDGE_*` 未配置时，程序会回退读取 `ANSWER_LLM_*`。生产发布建议 Judge 与实际回答模型不同，避免同一个模型同时“答题”和“判卷”造成偏差。

## 第 2 步：编写黄金数据集 {#golden-dataset}

编辑 `knowledge-hub-backend/evals/rag-golden.jsonl`。这是 JSONL：**一行就是一个完整 JSON 对象**，不是一个数组。每个用例的 `id` 必须稳定、唯一；修改题目内容时也尽量保留 `id`，这样 Langfuse 能持续追踪同一个业务场景。

下面是一个可直接模仿的用例：

```json
{"id":"attendance-late-rule","input":{"query":"迟到超过 30 分钟需要怎么处理？","mode":"auto","topK":5},"expectedOutput":{"referenceAnswer":"迟到超过 30 分钟需要提交补卡说明。","answerTerms":["30 分钟","补卡说明"],"documentTitles":["考勤制度"],"refusal":false},"metadata":{"category":"policy","risk":"high"}}
```

字段说明：

| 字段 | 是否必填 | 含义与写法 |
| --- | --- | --- |
| `id` | 是 | 用例稳定标识，如 `attendance-late-rule`；不要使用每次运行都会变化的时间戳。 |
| `input.query` | 是 | 交给 `DocumentAskService.ask()` 的实际问题。 |
| `input.mode` | 建议 | 检索计划，如 `auto`；用于验证某条指定路径时可写对应模式。 |
| `input.topK` | 建议 | 本题希望保留的候选数；通常使用稳定值，例如 `5`。 |
| `expectedOutput.referenceAnswer` | Judge 时建议 | 人工确认的参考结论，供语义 Judge 对照，不做逐字相等比较。 |
| `expectedOutput.answerTerms` | 建议 | 答案必须出现的关键短语；例如数字、制度动作或实体名。空数组表示本项不检查。 |
| `expectedOutput.documentTitles` | 建议 | 应被 citation 引用的文档标题。比较时忽略大小写和空白，但不是语义匹配。 |
| `expectedOutput.refusal` | 是 | `true` 表示应该以证据不足拒答；`false` 表示不应误拒答。 |
| `expectedOutput.direct` | Direct 时必填 | `true` 表示该题无需 RAG 引用，引用编号检查要求答案中没有 `[n]`。 |
| `metadata` | 否 | 分类、风险、业务负责人等筛选信息；会一起同步到 Langfuse。 |

### 两个容易写错的用例 {#golden-examples}

**无答案用例**应写明必须拒答，而不是给一个猜测性标准答案：

```json
{"id":"unknown-person-age","input":{"query":"唐帅多大了？","mode":"auto","topK":5},"expectedOutput":{"referenceAnswer":"知识库没有可靠证据时应明确拒答，不得推测年龄。","answerTerms":[],"documentTitles":[],"refusal":true},"metadata":{"category":"unanswerable","risk":"high"}}
```

**Direct 用例**不期待知识库 citation：

```json
{"id":"direct-greeting","input":{"query":"你好","mode":"auto","topK":5},"expectedOutput":{"referenceAnswer":"自然回应问候，无需检索知识库。","answerTerms":["你好"],"documentTitles":[],"refusal":false,"direct":true},"metadata":{"category":"routing","risk":"low"}}
```

编写 `answerTerms` 的诀窍是只放“不可丢失的事实”，不要把一整段参考答案逐字拆进去。例如有多种合规说法都正确时，检查“30 分钟”“补卡说明”比要求完整句子更稳。对同义表达特别敏感的场景，应主要依靠 Judge 和人工复核，而不是无限堆叠关键词。

## 第 3 步：同步 Dataset 到 Langfuse {#sync-dataset}

保存 JSONL 后运行：

```bash
pnpm eval:sync
```

脚本会读取 `evals/rag-golden.jsonl`，在不存在时创建 `knowledge-hub-rag-golden` Dataset，并逐条创建带稳定哈希 ID 的 Dataset Item。若使用不同 Dataset 名称，设置 `LANGFUSE_EVAL_DATASET` 后再运行即可。

成功时会输出同步条数。若报 `Invalid JSONL at ...:行号`，直接打开该行检查：JSON 是否少了逗号/引号、是否误在一行中写了两个对象，或是否把整份文件包成了 `[]`。

同步只更新 Langfuse 中的评估用例，不会改写业务文档、检索索引或线上问答记录。

## 第 4 步：运行端到端实验 {#run-experiment}

执行：

```bash
pnpm eval:run
```

它不是调用 HTTP 接口，而是在本进程启动 Nest Application Context，直接调用 `DocumentAskService.ask(input)`。因此每一题都会走接近真实问答的路由、检索、上下文构造、回答、证据与 citation 逻辑；脚本会显式关闭 RabbitMQ 消费者，避免评估期间启动队列任务。

运行结束后会输出每个样本的实验结果，以及每项平均分和门槛，例如：

```text
answer_term_recall: 0.900 (minimum 0.750)
retrieval_document_recall: 0.800 (minimum 0.700)
retrieval_mrr_at_10: 0.820 (minimum 0.700)
retrieval_ndcg_at_10: 0.850 (minimum 0.750)
refusal_accuracy: 1.000 (minimum 1.000)
```

上面的数字只是输出格式示例，不是本项目固定结果。与此同时，Experiment 会写入所选 Langfuse Dataset，方便按 release、用例分类和单题结果查看。

## 第 5 步：先看六项确定性指标 {#deterministic-metrics}

这六项不需要 Judge，由代码按固定规则计算；适合做稳定的发布底线。

| 指标 | 它实际在问什么 | 低分通常意味着什么 |
| --- | --- | --- |
| `answer_term_recall` | 必须出现的关键结论有没有写进答案？ | 回答漏掉数字、动作或关键实体，或用例关键词设计不合理。 |
| `retrieval_document_recall` | citation 有没有包含预期文档？ | 召回、权限过滤、文档标题或引用链路有问题。 |
| `retrieval_mrr_at_10` | 第一个相关文档是否足够靠前？ | RRF 或精排没有把最有价值的证据提到前部。 |
| `retrieval_ndcg_at_10` | 多个相关文档是否整体排在前 10 条？ | 精排顺序不佳，或重复、无关候选挤占了前排位置。 |
| `refusal_accuracy` | 该拒答时拒答、不该拒答时不误拒答了吗？ | 证据充分性判断或拒答策略异常。 |
| `citation_index_validity` | 答案里的 `[n]` 是否真的存在于结构化 citations？ | 生成了不存在的引用编号，或普通 RAG 答案没有引用。 |

每题先得到 `0..1`，最后对全部用例取算术平均。例如 10 道题里有 8 道召回到预期文档，`retrieval_document_recall` 平均可能是 `0.8`。注意：`documentTitles` 为空时该题本项返回 `1`，所以不要只堆无答案或 Direct 用例，否则会掩盖检索问题。

精确公式、空数组规则及引用编号判断参见[离线发布评估](./scoring-system.md#offline-evaluation)。

## 第 6 步：按需启用 LLM Judge {#semantic-judge}

**LLM Judge 是评估阶段的“阅卷模型”**：它不回答用户问题、不检索知识库，也不修改 RAG 结果；它只在 `pnpm eval:run` 中读取“黄金标准、实际回答和最终证据”，对这一次回答进行语义判卷。

它解决的是确定性规则不擅长的问题。例如以下错误回答同时包含了“30 分钟”“补卡说明”和合法引用编号，关键词与编号规则都可能通过，但结论已经答反：

```text
迟到超过 30 分钟不需要提交补卡说明。[1]
```

Judge 可以结合参考结论和 citation 正文识别“不需要”与“需要”相反，从而降低语义质量分。

```mermaid
flowchart LR
    A["黄金用例：问题与参考结论"] --> E["组装模型评审输入"]
    B["真实检索增强回答"] --> E
    C["最终引用证据"] --> E
    D["期望是否拒答"] --> E
    E --> F["调用模型评审接口（Chat Completions）"]
    F --> G["解析四项 0 到 1 的语义分数"]
    G --> H["写入 Langfuse 实验评分"]
    H --> I["参与发布门禁"]

    %% @link A #/docs/rag-evaluation-tutorial?section=golden-dataset "查看黄金用例的字段"
    %% @link B #/docs/rag-evaluation-tutorial?section=run-experiment "查看真实 RAG 如何执行"
    %% @link C #/docs/rag-evaluation-tutorial?section=judge-input "查看 Judge 使用哪些证据"
    %% @link D #/docs/rag-evaluation-tutorial?section=golden-examples "查看拒答用例的写法"
    %% @link E #/docs/rag-evaluation-tutorial?section=judge-input "查看 Judge 输入结构"
    %% @link F #/docs/rag-evaluation-tutorial?section=judge-model "查看模型配置与调用方式"
    %% @link G #/docs/rag-evaluation-tutorial?section=judge-output "查看四项分数的含义"
    %% @link H #/docs/rag-evaluation-tutorial?section=langfuse-boundary "查看 Langfuse 与 Judge 的分工"
    %% @link I #/docs/rag-evaluation-tutorial?section=release-gate "查看分数如何影响发布"
```

### Judge 输入：它依据什么判卷 {#judge-input}

配置第 1 步中的 `EVAL_JUDGE_*` 后，评估程序会把下面对象传给 Judge。`evidence` 只取最终响应中用户实际能看到的 citations，而不是整座知识库；每条正文最多 1200 字符，以控制成本和上下文长度。

```js
{
  question: input.query,                       // 黄金题的问题
  reference: expectedOutput.referenceAnswer,   // 人工确认的参考结论
  expectedRefusal: expectedOutput.refusal,     // 这题是否应该拒答
  answer: output.answer,                       // 真实 RAG 的实际回答
  refused: output.insufficientEvidence,        // 实际是否因证据不足拒答
  evidence: output.citations.map(/* index、标题、正文 */),
}
```

`referenceAnswer` 是判卷参照，不要求实际答案逐字相同；Judge 应关注事实结论是否一致。对高风险题要注意 citation 的 1200 字截断：若关键事实恰好被截断，需通过人工复核确认 Judge 结论。

### Judge 模型：如何启用与调用 {#judge-model}

Judge 使用 OpenAI Chat Completions 兼容接口，温度固定为 `0`，要求只返回 JSON。配置优先级如下：

```text
EVAL_JUDGE_API_KEY / EVAL_JUDGE_BASE_URL / EVAL_JUDGE_MODEL
                         ↓ 未完整配置时
ANSWER_LLM_API_KEY / ANSWER_LLM_BASE_URL / ANSWER_LLM_MODEL
```

三项连接信息任一缺失时，Judge 不加入 Experiment，评估仍会执行四项确定性指标。回退到 `ANSWER_LLM_*` 虽可运行，但生产发布最好使用不同于回答模型的 Judge，减少“同一模型既答题又判卷”的偏差。

实现入口是 `knowledge-hub-backend/scripts/run-rag-evaluation.js#createSemanticJudge`：它调用 `${baseUrl}/chat/completions`，收到非成功 HTTP 状态或非 JSON 内容时会让本次实验失败，而不会把错误静默当成低分。

Judge 返回四个 `0..1` 分数：

| 指标 | 通俗解释 |
| --- | --- |
| `answer_correctness` | 最终结论是否与参考答案一致。 |
| `context_relevance` | 被引用的资料是否真的与问题有关。 |
| `groundedness` | 答案中的说法能否从提供的资料中找到依据，重点识别“资料没说但模型补充了”的情况。 |
| `citation_correctness` | 引用的资料是否真正支持答案，不只是编号存在。 |

### Judge 输出：四个语义分数如何理解 {#judge-output}

以“迟到超过 30 分钟怎么办”为例，若回答为“需要提交补卡说明。[1]”，且 `[1]` 正文确实有这条规定，四项通常都应较高；若回答为“**不需要**提交补卡说明。[1]”，即使含有关键词和合法 `[1]`，`answer_correctness`、`groundedness` 或 `citation_correctness` 仍会降低。

| 指标 | Judge 真正要判断的问题 | 与规则指标的区别 |
| --- | --- | --- |
| `answer_correctness` | 最终结论是否与参考结论一致？ | 识别“需要/不需要”这类语义相反，而非只检查关键词。 |
| `context_relevance` | 给出的 citation 是否与问题相关？ | 即使证据无关但碰巧有关键词，也可被识别。 |
| `groundedness` | 答案整体是否由 citation 正文支持？ | 重点发现无依据补充、幻觉和过度推断。 |
| `citation_correctness` | 某条引用是否真正支持它所附着的结论？ | 比“`[n]` 编号是否存在”更深入。 |

返回的数值都会被限制在 `0..1`；无效或非数字值会按 `0` 处理。每题四项分数分别作为 Langfuse Score 保存，发布门禁再对同类分数取平均。

### Judge、规则评分、Langfuse 与 Agentic Judge 的边界 {#langfuse-boundary}

| 组件 | 谁在做判断 | 做什么 | 是否直接影响当前用户回答 |
| --- | --- | --- | --- |
| 确定性 Evaluator | 项目代码 | 检查关键词、文档标题、拒答布尔值和 `[n]` 编号。 | 否，仅评估后评分。 |
| LLM Judge | 专门调用的评估模型 | 判断结论、证据相关性与证据支撑关系。 | 否，仅评估后评分。 |
| Langfuse | 观测平台 | 保存 Dataset、Experiment、Trace 和 Score。 | 否，不负责重新判卷。 |
| Agentic Judge | Agentic RAG 内的 LLM/规则 | 判断当前检索候选是否足够、是否继续检索。 | 是，会影响本轮检索路径。 |

因此，本文的 LLM Judge 不等于 Langfuse，也不等于 Agentic RAG 的 `sufficient: true | false` 证据充分性 Judge。前者产出四个离线质量分数；后者服务于在线检索决策。

Judge 是辅助评审，不是事实来源。它会受模型、提示词和证据截断影响；因此应固定 Judge 模型与版本、保留 `LANGFUSE_TRACING_RELEASE`，并定期抽取人工审核结果校验 Judge 是否可靠。详细定义参见[LLM Judge 语义评分](./scoring-system.md#semantic-judge-scores)。

## 第 7 步：设置并执行发布门禁 {#release-gate}

**发布门禁（release gate）** 是上线前的自动质量关卡：实验结束时，脚本会比较每个指标的平均值与阈值。任一已启用指标低于阈值，`pnpm eval:run` 以非零状态退出，CI/CD 就可以据此阻止发布。它不是接口权限校验，也不会影响用户在线提问；它只决定“这次构建是否达到允许发布的最低质量线”。

```mermaid
flowchart LR
    A["评估实验逐题完成"] --> B["按指标汇总有效分数"]
    B --> C["计算每项算术平均值"]
    C --> D{"有有效分数且达到阈值？"}
    D -- "是" --> E["门禁通过：退出码 0"]
    D -- "否" --> F["记录失败指标"]
    F --> G["抛出发布门禁错误"]
    G --> H["退出码 1，持续集成阻止发布"]

    %% @link A #/docs/rag-evaluation-tutorial?section=run-experiment "查看 Experiment 如何运行"
    %% @link B #/docs/rag-evaluation-tutorial?section=release-gate "查看分数如何汇总"
    %% @link C #/docs/rag-evaluation-tutorial?section=release-gate "查看平均值规则"
    %% @link D #/docs/rag-evaluation-tutorial?section=release-gate "查看通过与失败条件"
    %% @link E #/docs/rag-evaluation-tutorial?section=release-gate "查看通过后的含义"
    %% @link F #/docs/rag-evaluation-tutorial?section=diagnose "查看如何处理失败指标"
    %% @link G #/docs/rag-evaluation-tutorial?section=release-gate "查看错误与退出码"
    %% @link H #/docs/rag-evaluation-tutorial?section=ci-integration "查看 CI/CD 接入方式"
```

### 门禁的实际判断规则 {#gate-rule}

`run-rag-evaluation.js` 中的 `enforceThresholds()` 会对每一个已启用指标执行以下逻辑：

```js
// 没有有效分数，或平均分低于最低阈值，都算失败。
if (!values.length || average < threshold) {
  failures.push(`${name}=${average.toFixed(3)}`);
}

// 只要存在失败指标，就让 eval:run 失败。
if (failures.length) {
  throw new Error(`RAG evaluation gate failed: ${failures.join(', ')}`);
}
```

入口处会捕获这个异常并设置 `process.exitCode = 1`。因此命令行的“报错”通常不是评估脚本崩溃，而是一个明确的质量结论：至少有一项门禁未达到下限。即使门禁失败，Experiment 和逐题分数也已先保存到 Langfuse，可以继续用于排查。

源码对应：`knowledge-hub-backend/scripts/run-rag-evaluation.js#enforceThresholds`，命令入口是 `knowledge-hub-backend/package.json` 的 `eval:run`。

当前默认值如下；可用同名环境变量覆盖：

| 指标 | 默认最小值 | 可覆盖环境变量 |
| --- | ---: | --- |
| `answer_term_recall` | `0.75` | `RAG_EVAL_MIN_ANSWER_TERM_RECALL` |
| `retrieval_document_recall` | `0.70` | `RAG_EVAL_MIN_DOCUMENT_RECALL` |
| `retrieval_mrr_at_10` | `0.70` | `RAG_EVAL_MIN_MRR_AT_10` |
| `retrieval_ndcg_at_10` | `0.75` | `RAG_EVAL_MIN_NDCG_AT_10` |
| `refusal_accuracy` | `1.00` | `RAG_EVAL_MIN_REFUSAL_ACCURACY` |
| `citation_index_validity` | `0.95` | `RAG_EVAL_MIN_CITATION_VALIDITY` |
| `answer_correctness` | `0.70` | `RAG_EVAL_MIN_ANSWER_CORRECTNESS` |
| `context_relevance` | `0.70` | `RAG_EVAL_MIN_CONTEXT_RELEVANCE` |
| `groundedness` | `0.75` | `RAG_EVAL_MIN_GROUNDEDNESS` |
| `citation_correctness` | `0.75` | `RAG_EVAL_MIN_CITATION_CORRECTNESS` |

后四项仅在 Judge 已启用时参与门禁。不要为了“让实验通过”立即降低阈值；应先确认失败来自真实产品问题、数据变更，还是黄金集标注错误。若业务要求任何高风险拒答错误都不可接受，应单独审查高风险题，而不是只看全体平均值。

### 在 CI/CD 中使用 {#ci-integration}

CI/CD 只需要把下面命令作为发布前步骤：

```bash
pnpm eval:sync
pnpm eval:run
```

第一个命令同步当前提交中的黄金用例，第二个命令执行门禁。退出码为 `0` 表示全部已启用指标通过；退出码为 `1` 表示 `RAG evaluation gate failed` 或其他运行错误，流水线应停止后续部署。不要仅凭进程退出码判断具体质量问题：应同时查看终端中每项 `average (minimum threshold)` 输出，以及 Langfuse 中的失败样本。

对于生产流程，建议把索引版本、回答模型、embedding/reranker、Judge 模型和 `LANGFUSE_TRACING_RELEASE` 固定或记录下来。否则一次“分数下降”可能只是测试环境变化，无法判断是否应阻止发布。

## 第 8 步：按失败指标定位问题 {#diagnose}

按下面顺序排查，通常比直接改提示词更快：

| 现象 | 优先检查 | 常见修复方向 |
| --- | --- | --- |
| 文档召回低 | 文档是否已索引、标题是否与预期一致、权限过滤、改写后的检索词 | 重建索引、修正文档标题/切分、调整检索或 Reranker。 |
| 关键词命中低但文档召回正常 | 答案是否漏写关键数字或动作 | 调整回答提示词、上下文预算或黄金集的关键短语。 |
| `groundedness` 低 | citation 正文是否覆盖结论、是否发生无依据扩写 | 改善 Chunk、上下文构造、引用要求和拒答策略。 |
| 引用编号无效 | 答案 `[n]` 与 citations 的 `index` 是否对应 | 修复生成格式或 citation 组装；普通 RAG 答案必须带有效引用。 |
| 拒答准确率低 | 实际是否有足够证据、年龄/隐私等规则分支 | 修复证据充分性判断；补充无答案与有答案对照题。 |
| 确定性指标高、Judge 低 | 关键词和标题虽命中，但结论或证据关系不对 | 阅读该题完整 citation；检查 Reranker、上下文和回答归纳。 |

每次只改变一个主要变量（例如 embedding 模型、Chunk 策略或提示词），然后重新运行同一 Dataset。这样才能知道分数变化由什么导致。更换 embedding、Reranker 或回答模型时，应先记录新的 release，再完整回归一次。

## 第 9 步：上线后持续记录 Trace {#online-observation}

离线集覆盖的是“已知题目”，线上 Trace 才能发现真实用户的新问法。每次文档问答会创建一个根 Trace，并记录记忆、意图、检索、上下文构造、生成等子观察；自动写入延迟、是否使用检索、检索结果数、证据状态和引用有效性等 Score。

线上 Trace 的作用是定位问题，不会替你重新计算评分。建议在 Langfuse 中按 `release`、低置信、`insufficient`、无效 citation、负面反馈筛选，再打开单题 Trace 查看问题、路由、检索结果和最终答案。字段含义参见[自动 Trace Scores](./scoring-system.md#online-trace-scores)。

若有隐私要求，保持 `LANGFUSE_CONTENT_CAPTURE=redacted`（默认）或设为 `none`；用户 ID 默认会做伪匿名化处理。完整配置说明参见[LangFuse 观测与评估](./langfuse-evaluation.md#online-signals)。

## 第 10 步：让人工反馈回流成新用例 {#human-loop}

前端回答会携带 `observability.qaRecordId`。用户点赞/点踩与审核人员复核都会写入对应 QA Record 和 Langfuse Trace。日常操作可按以下顺序：

1. 获取待复核记录：`GET /chat/qa-records?reviewStatus=queued`。
2. 对用户反馈，调用 `POST /chat/qa-records/:id/feedback`，请求体例如 `{ "rating": -1, "comment": "引用未支持结论" }`。
3. 审核后调用 `PATCH /chat/qa-records/:id/review`，请求体例如 `{ "status": "rejected", "comment": "考勤制度已更新，回答使用旧规则" }`。
4. 对确认属于产品缺陷、且可稳定复现的记录，人工脱敏后加入 `rag-golden.jsonl`，标好 `category` 和 `risk`，再从[同步 Dataset](#sync-dataset)开始执行。

不要把每一条负反馈直接自动写成黄金题：用户问题可能模糊、知识库可能正处于更新中，或反馈本身也可能不正确。黄金集应是人工确认过的“长期稳定判卷标准”。人工标签的取值和自动入队条件参见[人工反馈评分](./scoring-system.md#human-feedback-scores)。

## 发布前检查清单 {#checklist}

- [ ] 文档、索引、模型版本与待发布环境一致。
- [ ] 黄金集覆盖高风险、无答案、Direct 和常见制度问题。
- [ ] `pnpm eval:sync` 成功，Langfuse Dataset 中能看到对应样本。
- [ ] `pnpm eval:run` 成功，所有已启用门禁通过。
- [ ] 对本次新增/变动的高风险用例逐题阅读答案与 citation，而不只看平均值。
- [ ] 记录 `LANGFUSE_TRACING_RELEASE`、模型版本、索引版本和执行时间，保证下次可比较。
- [ ] 已处理上一版本的负反馈和 `queued` 复核记录，必要时补进黄金集。

## 常见问题 {#troubleshooting}

| 问题 | 处理方式 |
| --- | --- |
| `eval:sync` 找不到文件 | 确认命令在 `knowledge-hub-backend` 目录执行，默认文件是 `evals/rag-golden.jsonl`；也可用 `RAG_EVAL_DATASET_FILE` 指定路径。 |
| JSONL 解析失败 | 根据错误给出的行号修复该行；每行应是一个对象，不要加数组外壳。 |
| 找不到 Langfuse Dataset | 先运行 `pnpm eval:sync`，并确认 `LANGFUSE_EVAL_DATASET` 在同步和运行时完全相同。 |
| 有确定性分数但没有 Judge 分数 | 这是未配置完整 Judge 凭据的正常降级；配置 API Key、Base URL 和 Model 后重跑。 |
| 门禁显示 `0.000` 或失败 | 先查看该指标是否产生了任何有效样本，再检查结果、用例字段和下游服务连接；不要直接把阈值改成 0。 |
| 同一题前后分数波动大 | 检查是否更换了语料、索引、模型、Judge、提示词或 release；这些应记录为一次明确变更。 |

## 关键代码位置 {#code-map}

| 位置 | 职责 |
| --- | --- |
| `knowledge-hub-backend/evals/rag-golden.jsonl` | 本地黄金用例来源。 |
| `knowledge-hub-backend/scripts/sync-langfuse-eval-dataset.js` | 创建 Dataset、生成稳定 Item ID、同步用例。 |
| `knowledge-hub-backend/scripts/run-rag-evaluation.js` | 执行真实问答、调用确定性 Evaluator/可选 Judge、执行阈值门禁。 |
| `knowledge-hub-backend/scripts/evaluation-utils.js` | 关键词、文档、拒答、引用编号四项确定性评分公式。 |
| `knowledge-hub-backend/src/retrieval/document-ask.service.ts` | 真实问答入口和线上 Trace Score 写入。 |
| `knowledge-hub-backend/src/chat/chat.service.ts` | 用户反馈、人工复核与待复核队列。 |

完成一次评估后，建议回到[评分体系详解](./scoring-system.md#overview)理解“检索分数、回答置信等级和评估分数”之间的边界：它们服务于不同阶段，不能把任意一个 `0.8` 当成统一的正确率。
