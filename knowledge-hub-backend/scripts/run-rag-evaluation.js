const {
  DEFAULT_DATASET,
  answerTermRecall,
  citationIndexValidity,
  documentRecall,
  mean,
  meanReciprocalRankAt10,
  normalizedDiscountedCumulativeGainAt10,
  refusalAccuracy,
} = require('./evaluation-utils');

/**
 * `pnpm eval:run` 的入口。
 *
 * 它从 Langfuse Dataset 读取黄金用例，在进程内启动 Nest 依赖图并直接调用
 * DocumentAskService.ask()，所以测到的是接近真实请求的路由、检索、回答、拒答和
 * citation 全链路，而不是单独测试某个纯函数。Langfuse 负责保存 Dataset、Experiment
 * 和分数；具体判卷逻辑仍在本脚本和 evaluation-utils.js 中执行。
 */

// 评估不需要消息队列消费者。显式关闭可避免脚本运行时意外消费生产/测试队列，
// 也使进程能在实验结束后干净退出。
process.env.RABBITMQ_ENABLED = 'false';
// 只有提供了完整 Langfuse 凭据才显式启用 tracing；这样本地缺少凭据时不会被
// 强行打开一个无法上报的客户端。eval:run 本身仍需要能读取到目标 Dataset。
if (process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY) {
  process.env.LANGFUSE_ENABLED = 'true';
}
// 脚本由 node 启动，但后端源码是 TypeScript 且使用 tsconfig 路径别名；这三个
// require 让后续加载 AppModule 时具备装饰器元数据、TS 即时编译和路径解析能力。
require('reflect-metadata');
require('ts-node/register/transpile-only');
require('tsconfig-paths/register');
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../src/app.module');
const { DocumentAskService } = require('../src/retrieval/document-ask.service');

async function main() {
  const { LangfuseClient } = await import('@langfuse/client');
  // 不创建 HTTP listener：只初始化 Nest Provider，以真实依赖注入方式取得
  // DocumentAskService。日志只保留 error/warn，避免多用例执行时刷屏。
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const documentAskService = app.get(DocumentAskService);
  const client = new LangfuseClient();
  try {
    const datasetName = process.env.LANGFUSE_EVAL_DATASET || DEFAULT_DATASET;
    // Dataset 必须先由 `pnpm eval:sync` 创建；不存在时让错误直接暴露，而不是
    // 静默创建空数据集导致“评估通过但实际没跑任何题”。
    const dataset = await client.dataset.get(datasetName);
    const judge = createSemanticJudge();
    // 以下四项是纯规则、无模型调用的 Evaluator。每个 Evaluator 收到当前题的
    // output（真实问答结果）和 expectedOutput（黄金标签），返回 Langfuse 可存储的
    // { name, value }。具体公式统一在 evaluation-utils.js，避免同步/运行口径漂移。
    const evaluators = [
      async ({ output, expectedOutput }) => ({
        name: 'answer_term_recall',
        value: answerTermRecall(output, expectedOutput),
      }),
      async ({ output, expectedOutput }) => ({
        name: 'retrieval_document_recall',
        value: documentRecall(output, expectedOutput),
      }),
      async ({ output, expectedOutput }) => ({
        name: 'retrieval_mrr_at_10',
        value: meanReciprocalRankAt10(output, expectedOutput),
      }),
      async ({ output, expectedOutput }) => ({
        name: 'retrieval_ndcg_at_10',
        value: normalizedDiscountedCumulativeGainAt10(output, expectedOutput),
      }),
      async ({ output, expectedOutput }) => ({
        name: 'refusal_accuracy',
        value: refusalAccuracy(output, expectedOutput),
      }),
      async ({ output, expectedOutput }) => ({
        name: 'citation_index_validity',
        value: citationIndexValidity(output, expectedOutput),
      }),
    ];
    // Judge 凭据完整时才加入语义评分；缺失时仍运行四项确定性指标并执行其门禁，
    // 而不是让一次本地配置缺失阻断全部评估。
    if (judge) evaluators.push(judge);

    // release 是本次结果与部署版本关联的关键标签；runName 允许调用方显式指定，
    // 否则包含 release 与 ISO 时间，保证每次 Experiment 在 Langfuse 中唯一且可比较。
    const release = process.env.LANGFUSE_TRACING_RELEASE || 'local';
    const durations = [];
    const result = await dataset.runExperiment({
      name: 'Knowledge Hub RAG release evaluation',
      runName:
        process.env.LANGFUSE_EVAL_RUN_NAME ||
        `knowledge-hub-${release}-${new Date().toISOString()}`,
      description:
        'End-to-end retrieval, refusal, citation and semantic quality gate.',
      // 把 Judge 是否启用及其模型一起保存，避免日后比较两次结果时遗漏“判卷人变了”。
      metadata: { release, judgeModel: judge ? judge.model : 'disabled' },
      // 默认小并发是为了减少对 ES、LLM 和数据库等依赖的突发压力；可按环境容量调大。
      maxConcurrency: Number(process.env.RAG_EVAL_CONCURRENCY || 2),
      // input 是 Dataset Item 中同步的 input；直接交给真实问答服务，不走 HTTP/SSE。
      task: async ({ input }) => {
        const start = performance.now();
        try {
          return await documentAskService.ask(input, {readOnly: true});
        } finally {
          durations.push(Math.round(performance.now() - start));
        }
      },
      evaluators,
    });

    // 先打印逐题结果，便于从失败的平均指标快速下钻到具体问题和 citation。
    console.log(await result.format({ includeItemResults: true }));
    // 门禁放在 Experiment 完成之后执行：即使失败，完整结果也已保存到 Langfuse 供排查。
    enforceThresholds(result.itemResults, Boolean(judge), {
      datasetName,
      judge: judge?.model ?? null,
      cases: durations.length,
      ...require('../src/observability/http-timing').percentiles(durations),
    });
  } finally {
    // 无论实验、Judge 或门禁是否抛错，都尝试上报剩余 Langfuse 事件并释放 Nest
    // 资源。allSettled 保证其中一个清理动作失败时，不会阻止另一个动作执行。
    await Promise.allSettled([client.flush(), app.close()]);
    await client.shutdown();
  }
}

/**
 * 构造可选的语义 Judge Evaluator。
 *
 * Judge 与回答模型使用相同的 OpenAI Chat Completions 协议，但推荐使用独立模型，
 * 防止同一个模型既生成答案又给自己的答案打高分。三项连接信息任一缺失时返回 null，
 * 调用方会只跑确定性评估。
 */
function createSemanticJudge() {
  // EVAL_JUDGE_* 优先，ANSWER_LLM_* 是兼容旧/简化部署的回退配置。
  const apiKey =
    process.env.EVAL_JUDGE_API_KEY || process.env.ANSWER_LLM_API_KEY;
  const baseUrl =
    process.env.EVAL_JUDGE_BASE_URL || process.env.ANSWER_LLM_BASE_URL;
  const model = process.env.EVAL_JUDGE_MODEL || process.env.ANSWER_LLM_MODEL;
  if (!apiKey || !baseUrl || !model) return null;

  const evaluator = async ({ input, output, expectedOutput }) => {
    // 只向 Judge 提供最终 citation 中的证据，而非完整知识库；groundedness 因而能
    // 检查“当前回答是否由实际展示的证据支持”。每条截断到 1200 字符以控制成本、
    // 延迟和模型上下文，但过度截断可能影响评分，应在高风险题人工复核。
    const evidence = (output?.citations ?? []).map((item) => ({
      index: item.index,
      title: item.documentTitle,
      content: String(item.content ?? '').slice(0, 1200),
    }));
    const response = await fetch(
      `${baseUrl.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          // 评估应尽量可复现；将温度设为 0 可降低同题多次判卷的随机性，但不能
          // 消除模型服务端或模型版本变动造成的所有波动。
          temperature: 0,
          messages: [
            {
              role: 'system',
              content:
                'You evaluate enterprise RAG answers. Return only JSON with numeric fields answer_correctness, context_relevance, groundedness, citation_correctness, each from 0 to 1, plus a short reason. Groundedness must be based only on supplied evidence.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                question: input?.query,
                reference: expectedOutput?.referenceAnswer,
                expectedRefusal: expectedOutput?.refusal,
                answer: output?.answer,
                refused: output?.insufficientEvidence,
                evidence,
              }),
            },
          ],
        }),
      },
    );
    if (!response.ok)
      throw new Error(
        `Judge returned ${response.status}: ${await response.text()}`,
      );
    const payload = await response.json();
    const text = payload.choices?.[0]?.message?.content ?? '';
    // 兼容部分模型把 JSON 包在 ```json 代码块中的输出。若仍不是合法 JSON，异常会
    // 让本次实验失败，避免把无法解释的 Judge 响应悄悄当作低分或高分。
    const parsed = JSON.parse(String(text).replace(/^```json\s*|\s*```$/g, ''));
    // 一个 Judge 调用一次返回四项分数。Langfuse 接受 Evaluator 返回数组，会把每项
    // 分别存为独立 Score；同一 reason 作为排查时可读的说明一并保存。
    return [
      'answer_correctness',
      'context_relevance',
      'groundedness',
      'citation_correctness',
    ].map((name) => ({
      name,
      value: clampScore(parsed[name]),
      comment: parsed.reason,
    }));
  };
  // 附加模型名供 runExperiment metadata 使用；这是函数对象上的运行时元数据，
  // 不会传给 Langfuse 的 Evaluator 协议。
  evaluator.model = model;
  return evaluator;
}

// Judge 必须输出 0..1。无效、缺失、非数字的输出按 0 处理，越界数值则截断，
// 防止异常响应污染平均值或绕过发布阈值。
function clampScore(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : 0;
}

/**
 * 对每项已启用指标取全部样本的算术平均，并实施发布门禁。
 *
 * 任一指标没有产生有效值，或平均值低于下限，都视为失败。这样可避免配置/程序
 * 漏跑某个 Evaluator 时被“空集合”误判为通过。抛出错误后 main 的 catch 会设置
 * 非零退出码，CI/CD 可据此阻止发布。
 */
function enforceThresholds(itemResults, semanticEnabled, report) {
  const thresholds = {
    answer_term_recall: Number(
      process.env.RAG_EVAL_MIN_ANSWER_TERM_RECALL || 0.75,
    ),
    retrieval_document_recall: Number(
      process.env.RAG_EVAL_MIN_DOCUMENT_RECALL || 0.7,
    ),
    retrieval_mrr_at_10: Number(process.env.RAG_EVAL_MIN_MRR_AT_10 || 0.7),
    retrieval_ndcg_at_10: Number(process.env.RAG_EVAL_MIN_NDCG_AT_10 || 0.75),
    refusal_accuracy: Number(process.env.RAG_EVAL_MIN_REFUSAL_ACCURACY || 1),
    citation_index_validity: Number(
      process.env.RAG_EVAL_MIN_CITATION_VALIDITY || 0.95,
    ),
    // 语义指标只在实际配置了 Judge 时生效；没有 Judge 时不存在相应的 evaluation，
    // 若强行纳入会导致每次本地确定性评估都因“无数据”失败。
    ...(semanticEnabled
      ? {
          answer_correctness: Number(
            process.env.RAG_EVAL_MIN_ANSWER_CORRECTNESS || 0.7,
          ),
          context_relevance: Number(
            process.env.RAG_EVAL_MIN_CONTEXT_RELEVANCE || 0.7,
          ),
          groundedness: Number(process.env.RAG_EVAL_MIN_GROUNDEDNESS || 0.75),
          citation_correctness: Number(
            process.env.RAG_EVAL_MIN_CITATION_CORRECTNESS || 0.75,
          ),
        }
      : {}),
  };
  const failures = [];
  report.scores = {};
  for (const [name, threshold] of Object.entries(thresholds)) {
    // itemResults 是 Langfuse Experiment 的逐题结果；每题可包含多个 Evaluator
    // 输出。这里按指标名汇总，过滤非数字值后再计算均值。
    const values = itemResults
      .flatMap((item) => item.evaluations ?? [])
      .filter((evaluation) => evaluation.name === name)
      .map((evaluation) => Number(evaluation.value))
      .filter(Number.isFinite);
    const average = mean(values);
    report.scores[name] = average;
    if (values.length !== report.cases) failures.push(name + ' 评分缺失');
    console.log(
      `${name}: ${average.toFixed(3)} (minimum ${threshold.toFixed(3)})`,
    );
    // 空数组同样失败：例如 Evaluator 名字改错、Judge 未正常返回或 Dataset 没有题目时，
    // 不能把 0 条结果当作质量合格。
    if (!values.length || average < threshold)
      failures.push(`${name}=${average.toFixed(3)}`);
  }
  const fs = require('node:fs');
  console.log(JSON.stringify(report));
  if (process.env.RAG_EVAL_BASELINE) {
    const previous = JSON.parse(
      fs.readFileSync(process.env.RAG_EVAL_BASELINE, 'utf8'),
    );
    if (
      ['cases', 'datasetName', 'judge'].some(
        (key) => report[key] !== previous[key],
      )
    )
      failures.push('基准数据集、题数或评估模型不一致');
    for (const [name, score] of Object.entries(previous.scores)) {
      if (!(report.scores[name] >= score)) failures.push(name + ' 低于基准');
    }
    console.log('总耗时 P95 变化(ms)', report.p95Ms - previous.p95Ms);
  }
  if (process.env.RAG_EVAL_REPORT)
    fs.writeFileSync(
      process.env.RAG_EVAL_REPORT,
      JSON.stringify(report, null, 2),
      { flag: 'wx' },
    );
  if (failures.length)
    throw new Error(`RAG evaluation gate failed: ${failures.join(', ')}`);
}

main().catch((error) => {
  // 保留 stack，便于定位 Nest 初始化、下游服务、Judge JSON 或门禁哪一层失败。
  console.error(error instanceof Error ? error.stack || error.message : error);
  process.exitCode = 1;
});
