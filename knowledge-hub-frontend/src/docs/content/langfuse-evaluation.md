# LangFuse 观测与评估

> 本文说明 LangFuse 如何记录线上问答、承载离线评估及接收人工反馈。若需要按命令一步步完成一次评估，请先阅读[RAG 评估手把手教程](./rag-evaluation-tutorial.md#overview)；每一项在线 Score、确定性指标、LLM Judge 指标及其精确公式集中参见[项目评分体系详解](./scoring-system.md#online-evaluation)。

## 在线观测信号 {#online-signals}

每次文档问答都会创建一条根 Trace（调用追踪），并记录用户/会话归属；其下会挂载记忆、意图识别、检索、上下文构造和回答生成等子观察记录。生成记录包含模型名称、Token 用量、可用时的首 Token 时间、结束原因和降级状态。

自动写入的 Trace Score（评分）按用途分为不同命名空间：

- `ops.*`：延迟和链路处理量等运行指标。
- `behavior.*`：路由方式和证据状态等行为描述，不将其当作质量分数。
- `quality.*`：仅记录适用的引用检查；非检索回答和拒答使用 `not_applicable`（不适用），而不是伪造“通过”。
- `user.feedback` 与 `quality.manual_review`：来自真实用户和审核人员，而不是代码启发式规则。

内容采集由 `LANGFUSE_CONTENT_CAPTURE=full|redacted|none` 控制：`full` 表示完整采集，`redacted` 表示脱敏采集，`none` 表示不采集内容；默认是 `redacted`。用户 ID 默认会进行伪匿名化。只有部署的隐私政策允许保存原始 ID 时，才应设置 `LANGFUSE_HASH_USER_IDS=false`。

## 用户反馈与人工复核

问答响应会携带 `observability.traceId` 和 `observability.qaRecordId`。用户反馈会持久化，并写入对应的 LangFuse Trace。点踩、证据不足、低置信度和模型供应方异常降级的回答，都会进入 `queued`（待复核）状态。

待复核队列接口：

```text
GET /chat/qa-records?reviewStatus=queued
PATCH /chat/qa-records/:id/review
```

审核请求体为 `{ "status": "approved" | "rejected", "comment": "..." }`，其中 `approved` 表示审核通过，`rejected` 表示审核拒绝。

## 黄金数据集与发布门禁

从编写用例到定位门禁失败的具体操作参见[RAG 评估手把手教程](./rag-evaluation-tutorial.md#golden-dataset)。

发布门禁会在全部样本完成后比较各指标平均分与最低阈值；任一指标无有效值或低于阈值时，`eval:run` 抛出 `RAG evaluation gate failed` 并以退出码 `1` 结束，可直接作为 CI/CD 的发布前步骤。判断逻辑、默认阈值和排查顺序参见[发布门禁](./rag-evaluation-tutorial.md#release-gate)。

在 `evals/rag-golden.jsonl` 中维护稳定的测试用例、期望答案和期望文档，然后执行：

```bash
pnpm eval:sync
pnpm eval:run
```

`eval:sync` 会将本地 JSONL 用例新增或更新到 `knowledge-hub-rag-golden` LangFuse Dataset。`eval:run` 会启动不监听 HTTP 端口的 Nest 应用上下文，通过 LangFuse Experiment 直接调用 `DocumentAskService.ask()`；任意已配置阈值未通过时，命令会以非零退出码结束。评估进程会禁用 RabbitMQ。

配置了 `EVAL_JUDGE_*` 或 `ANSWER_LLM_*` 凭据后，评估还会计算答案正确性、上下文相关性、证据支撑度和引用正确性。生产发布检查建议使用与回答模型不同的 Judge 模型。

LLM Judge 的输入、四项评分、与 Langfuse/Agentic Judge 的边界及流程图参见[RAG 评估手把手教程：按需启用 LLM Judge](./rag-evaluation-tutorial.md#semantic-judge)。

确定性发布指标和语义评分阈值参见[离线发布评估](./scoring-system.md#offline-evaluation)与[LLM Judge 语义评分](./scoring-system.md#semantic-judge-scores)。

关键配置：

```text
LANGFUSE_EVAL_DATASET=knowledge-hub-rag-golden
EVAL_JUDGE_API_KEY=...
EVAL_JUDGE_BASE_URL=...
EVAL_JUDGE_MODEL=...
RAG_EVAL_MIN_GROUNDEDNESS=0.75
RAG_EVAL_MIN_ANSWER_CORRECTNESS=0.70
```
