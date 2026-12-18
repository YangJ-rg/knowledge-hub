import { latencySummary } from './latency';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { LangfuseClient } from '@langfuse/client';
import {
  LANGFUSE_CONFIG_NAMESPACE,
  LangfuseConfig,
} from '../config/langfuse.config';
import { DocumentAskService } from '../retrieval/document-ask.service';
import { EvaluationCaseEntity } from './entities/evaluation-case.entity';
import { EvaluationExperimentEntity } from './entities/evaluation-experiment.entity';
import { EvaluationRunEntity } from './entities/evaluation-run.entity';
import { EvaluationRunItemEntity } from './entities/evaluation-run-item.entity';
import { EvaluationJudgeService } from './evaluation-judge.service';
import {
  EvaluationMetricsService,
  EvaluationScore,
} from './evaluation-metrics.service';

@Injectable()
export class EvaluationRunnerService {
  private readonly logger = new Logger(EvaluationRunnerService.name);

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly configService: ConfigService,
    private readonly documentAskService: DocumentAskService,
    private readonly metrics: EvaluationMetricsService,
    private readonly judgeService: EvaluationJudgeService,
  ) {}

  async executeRun(runId: string) {
    const run = await this.em.findOneByOrFail(EvaluationRunEntity, {
      id: runId,
    });
    if (run.status !== 'queued') return run;

    const experiment = await this.em.findOneByOrFail(
      EvaluationExperimentEntity,
      { id: run.experimentId },
    );
    run.status = 'running';
    run.startedAt = new Date();
    await this.em.save(run);

    let client: LangfuseClient | undefined;
    try {
      client = this.createClient();
      const dataset = await client.dataset.get(experiment.datasetName);
      // Langfuse SDK 会取回 Dataset 的 ACTIVE 与 ARCHIVED Item。归档项必须保留以
      // 保护历史运行，但新一轮评估只应使用仍启用的 ACTIVE Item。
      const activeDatasetItems = dataset.items.filter(
        (item) => item.status === 'ACTIVE',
      );
      if (!activeDatasetItems.length) {
        throw new Error('Langfuse Dataset 中没有可运行的 ACTIVE 测试用例');
      }
      const judge = this.judgeService.createJudge();
      const thresholds = this.thresholds(Boolean(judge));
      // API 传入的并发在创建 run 时临时放入快照，随后快照会改为完整门禁阈值。
      const maxConcurrency = this.readConcurrency(run);
      run.judgeModel = judge?.model ?? 'disabled';
      run.thresholdSnapshot = thresholds;
      await this.em.save(run);

      const release = run.releaseName || 'local';
      // SDK 的 runExperiment 在运行时允许覆盖 data；保留 Dataset Item 原始结构可让
      // Langfuse 继续建立 Dataset Run/Run Item 关联，同时排除已经归档的历史用例。
      const durations: number[] = [];
      const result = await (dataset as any).runExperiment({
        data: activeDatasetItems,
        name: 'Knowledge Hub RAG release evaluation',
        runName: `evaluation-${experiment.id.slice(0, 8)}-${run.id.slice(0, 8)}`,
        description: `UI evaluation experiment: ${experiment.name}`,
        metadata: {
          release,
          evaluationExperimentId: experiment.id,
          evaluationRunId: run.id,
          sourceRevision: run.sourceRevision,
          judgeModel: judge?.model ?? 'disabled',
        },
        maxConcurrency,
        task: async ({ input }: { input: any }) => {
          const { __evaluationCaseId: _caseId, ...askInput } = input ?? {};
          const started = performance.now();
          const answer = await this.documentAskService.ask(
            { ...askInput, userId: experiment.createdBy ?? undefined },
            { readOnly: true },
          );
          durations.push(performance.now() - started);
          return answer;
        },
        evaluators: [
          async ({
            output,
            expectedOutput,
          }: {
            output: any;
            expectedOutput?: any;
          }) =>
            this.metrics
              .deterministicScores(output, expectedOutput)
              .map((score) => ({ name: score.name, value: score.value })),
          ...(judge
            ? [
                async ({ input, output, expectedOutput }: any) =>
                  judge.evaluator({ input, output, expectedOutput }),
              ]
            : []),
        ],
      });

      const localCases = await this.em.find(EvaluationCaseEntity, {
        where: { experimentId: experiment.id },
        withDeleted: true,
      });
      const caseById = new Map(localCases.map((item) => [item.id, item]));
      const scores = this.collectScores(result.itemResults);
      const summaryScores = this.summarizeScores(scores);
      const failures = this.gateFailures(summaryScores, thresholds);
      const latency = latencySummary(durations);
      if (latency.count) {
        summaryScores.latency_p95_ms = latency.p95Ms!;
        summaryScores.within_10s = latency.within10s!;
      }
      await this.persistRunItems(run, result.itemResults, caseById, client);

      run.langfuseRunId = result.datasetRunId ?? result.experimentId;
      run.langfuseRunName = result.runName;
      run.langfuseRunUrl = result.datasetRunUrl ?? null;
      run.summaryScores = summaryScores;
      run.gateFailures = failures;
      run.status = failures.length ? 'gate_failed' : 'succeeded';
      run.errorMessage = failures.length
        ? `RAG evaluation gate failed: ${failures.join(', ')}`
        : null;
      run.finishedAt = new Date();
      await this.em.save(run);
      return run;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      run.status = 'failed';
      run.errorMessage = message;
      run.finishedAt = new Date();
      await this.em.save(run);
      this.logger.error(`评估运行失败：runId=${runId}，${message}`);
      return run;
    } finally {
      await client?.shutdown();
    }
  }

  private async persistRunItems(
    run: EvaluationRunEntity,
    itemResults: any[],
    caseById: Map<string, EvaluationCaseEntity>,
    client: LangfuseClient,
  ) {
    for (const itemResult of itemResults) {
      // Langfuse SDK 5.x 将原始 DatasetItem 放在 itemResult.item 中，
      // 而不是把 input/expectedOutput 平铺到 itemResult 顶层。
      const sourceItem = itemResult.item ?? {};
      const input = sourceItem.input ?? itemResult.input ?? {};
      const expectedOutput =
        sourceItem.expectedOutput ?? itemResult.expectedOutput;
      const caseId = String(input.__evaluationCaseId ?? '');
      const sourceCase = caseById.get(caseId);
      const traceId =
        itemResult.traceId ?? itemResult.output?.observability?.traceId;
      let traceUrl: string | null = null;
      if (traceId) {
        try {
          traceUrl = await client.getTraceUrl(traceId);
        } catch {
          // Trace URL 生成失败不应丢弃已完成的 Experiment 结果。
        }
      }
      const { __evaluationCaseId: _caseId, ...cleanInput } = input;
      const runItem = this.em.create(EvaluationRunItemEntity, {
        id: randomUUID(),
        runId: run.id,
        caseId: sourceCase?.id ?? null,
        caseSnapshot: {
          caseKey: sourceCase?.caseKey ?? null,
          input: cleanInput,
          expectedOutput: expectedOutput ?? sourceCase?.expectedOutput,
          metadata: sourceCase?.metadata ?? {},
        },
        actualOutput: itemResult.output ?? null,
        scores: itemResult.evaluations ?? [],
        langfuseTraceId: traceId ?? null,
        langfuseTraceUrl: traceUrl,
        status: 'succeeded',
      });
      await this.em.save(runItem);
    }
  }

  private collectScores(itemResults: any[]) {
    return itemResults.flatMap((item) =>
      (item.evaluations ?? [])
        .filter((score: any) => Number.isFinite(Number(score.value)))
        .map((score: any) => ({
          name: String(score.name),
          value: Number(score.value),
        })),
    ) as EvaluationScore[];
  }

  private summarizeScores(scores: EvaluationScore[]) {
    const grouped = new Map<string, number[]>();
    for (const score of scores) {
      grouped.set(score.name, [
        ...(grouped.get(score.name) ?? []),
        score.value,
      ]);
    }
    return Object.fromEntries(
      [...grouped.entries()].map(([name, values]) => [
        name,
        this.metrics.mean(values),
      ]),
    );
  }

  private thresholds(semanticEnabled: boolean): Record<string, number> {
    return {
      answer_term_recall: Number(
        process.env.RAG_EVAL_MIN_ANSWER_TERM_RECALL || 0.75,
      ),
      retrieval_document_recall: Number(
        process.env.RAG_EVAL_MIN_DOCUMENT_RECALL || 0.7,
      ),
      refusal_accuracy: Number(process.env.RAG_EVAL_MIN_REFUSAL_ACCURACY || 1),
      citation_index_validity: Number(
        process.env.RAG_EVAL_MIN_CITATION_VALIDITY || 0.95,
      ),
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
  }

  private gateFailures(
    summaryScores: Record<string, number>,
    thresholds: Record<string, number>,
  ) {
    return Object.entries(thresholds)
      .filter(([name, threshold]) => {
        const value = summaryScores[name];
        return !Number.isFinite(value) || value < threshold;
      })
      .map(([name]) => `${name}=${(summaryScores[name] ?? 0).toFixed(3)}`);
  }

  private readConcurrency(run: EvaluationRunEntity) {
    const requested = Number((run.thresholdSnapshot as any).__maxConcurrency);
    return Number.isInteger(requested) && requested > 0 && requested <= 10
      ? requested
      : Number(process.env.RAG_EVAL_CONCURRENCY || 2);
  }

  private createClient() {
    const config = this.configService.get<LangfuseConfig>(
      LANGFUSE_CONFIG_NAMESPACE,
    );
    if (!config?.publicKey || !config.secretKey) {
      throw new Error(
        'Langfuse 未配置 LANGFUSE_PUBLIC_KEY 或 LANGFUSE_SECRET_KEY',
      );
    }
    return new LangfuseClient({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      timeout: config.timeoutSeconds,
    });
  }
}
