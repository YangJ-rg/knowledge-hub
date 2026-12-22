const { DEFAULT_DATASET } = require('./evaluation-utils');
const {
  EvaluationMetricsService,
} = require('../src/evaluation/evaluation-metrics.service');
const {
  EvaluationJudgeService,
} = require('../src/evaluation/evaluation-judge.service');
const {
  summarizeEvaluation,
  evaluationThresholds,
} = require('../src/evaluation/evaluation-summary');

/**
 * `pnpm eval:run` 的入口。
 *
 * 它从 Langfuse Dataset 读取黄金用例，在进程内启动 Nest 依赖图并直接调用
 * DocumentAskService.ask()，所以测到的是接近真实请求的路由、检索、回答、拒答和
 * citation 全链路，而不是单独测试某个纯函数。Langfuse 负责保存 Dataset、Experiment
 * 和分数；评分与页面共用后端评估模块。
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
    const active = dataset.items.filter((item) => item.status === 'ACTIVE');
    if (!active.length) throw new Error('没有可运行的 ACTIVE 测试用例');
    const metrics = app.get(EvaluationMetricsService);
    const judge = app.get(EvaluationJudgeService).createJudge();
    const evaluators = [
      async ({ output, expectedOutput }) =>
        metrics.deterministicScores(output, expectedOutput),
      ...(judge ? [judge.evaluator] : []),
    ];

    // release 是本次结果与部署版本关联的关键标签；runName 允许调用方显式指定，
    // 否则包含 release 与 ISO 时间，保证每次 Experiment 在 Langfuse 中唯一且可比较。
    const release = process.env.LANGFUSE_TRACING_RELEASE || 'local';
    const durations = [];
    const result = await dataset.runExperiment({
      data: active,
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
          return await documentAskService.ask(input, { readOnly: true });
        } finally {
          durations.push(Math.round(performance.now() - start));
        }
      },
      evaluators,
    });

    // 先打印逐题结果，便于从失败的平均指标快速下钻到具体问题和 citation。
    console.log(await result.format({ includeItemResults: true }));
    // 门禁放在 Experiment 完成之后执行：即使失败，完整结果也已保存到 Langfuse 供排查。
    const summary = summarizeEvaluation(
      active,
      result.itemResults,
      metrics,
      evaluationThresholds(Boolean(judge), true),
      judge?.errors,
    );
    enforceThresholds(summary.failures, {
      scores: summary.scores,
      coverage: summary.coverage,
      judgeStats: judge?.stats,
      datasetName,
      judge: judge?.model ?? null,
      cases: active.length,
      ...require('../src/observability/http-timing').percentiles(durations),
    });
  } finally {
    // 无论实验、Judge 或门禁是否抛错，都尝试上报剩余 Langfuse 事件并释放 Nest
    // 资源。allSettled 保证其中一个清理动作失败时，不会阻止另一个动作执行。
    await Promise.allSettled([client.flush(), app.close()]);
    await client.shutdown();
  }
}

function enforceThresholds(failures, report) {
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
