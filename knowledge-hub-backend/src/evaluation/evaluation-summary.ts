import {
  EvaluationMetricsService,
  EvaluationScore,
  semanticMetrics,
  validScore,
} from './evaluation-metrics.service';

export type Coverage = Record<
  string,
  { valid: number; applicable: number; failed: number; skipped: number }
>;

interface DatasetCase {
  id: string;
  input?: unknown;
  expectedOutput?: unknown;
}

interface CaseResult {
  item: DatasetCase;
  output?: unknown;
  evaluations?: EvaluationScore[];
  traceId?: string;
}

// SDK 会跳过执行失败的题目，必须从原始 ACTIVE 用例计算分母。
export function summarizeEvaluation(
  cases: DatasetCase[],
  results: CaseResult[],
  metrics: EvaluationMetricsService,
  thresholds: Record<string, number>,
  judgeErrors?: Map<unknown, string>,
) {
  const byId = new Map(results.map((result) => [result.item.id, result]));
  const coverage: Coverage = {};
  const sums: Record<string, number> = {};
  const scores: Record<string, number> = {};
  const failures: string[] = [];
  const init = (name: string) =>
    (coverage[name] ??= {
      valid: 0,
      applicable: 0,
      failed: 0,
      skipped: cases.length,
    });
  for (const name of [
    ...Object.keys(thresholds),
    'retrieval_mrr_at_10',
    'retrieval_ndcg_at_10',
  ])
    init(name);
  const items = cases.map((item) => {
    const result = byId.get(item.id);
    const expected = item.expectedOutput;
    const names = metrics.deterministicScores({}, expected).map((s) => s.name);
    if (judgeErrors) names.push(...semanticMetrics(expected));
    const available = new Map(
      (result?.evaluations ?? [])
        .filter((s) => validScore(s.value))
        .map((s) => [s.name, s]),
    );
    const evaluations: EvaluationScore[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const count = init(name);
      count.applicable++;
      count.skipped--;
      const score = result?.output != null && available.get(name);
      if (!score) {
        count.failed++;
        missing.push(name);
        continue;
      }
      evaluations.push(score);
      count.valid++;
      sums[name] = (sums[name] ?? 0) + score.value;
    }
    const errorMessage =
      result?.output == null
        ? '问答执行失败或未返回结果'
        : missing.length
          ? (judgeErrors?.get(item.input) ?? '评分缺失') +
            ' · ' +
            missing.join(', ')
          : null;
    return { ...result, item, evaluations, errorMessage };
  });
  if (!cases.length || !Object.keys(sums).length) failures.push('没有有效评分');
  for (const [name, count] of Object.entries(coverage)) {
    if (count.failed)
      failures.push(`${name} 评分缺失 ${count.failed}/${count.applicable}`);
    if (!count.valid) continue;
    const value = sums[name] / count.valid;
    scores[name] = value;
    if (
      name in thresholds &&
      (!validScore(thresholds[name]) || value < thresholds[name])
    )
      failures.push(`${name}=${value.toFixed(3)}`);
  }
  return { items, coverage, scores, failures };
}

export function evaluationThresholds(
  semanticEnabled: boolean,
  includeRanking = false,
): Record<string, number> {
  return {
    answer_term_recall: Number(
      process.env.RAG_EVAL_MIN_ANSWER_TERM_RECALL || 0.75,
    ),
    retrieval_document_recall: Number(
      process.env.RAG_EVAL_MIN_DOCUMENT_RECALL || 0.7,
    ),
    ...(includeRanking
      ? {
          retrieval_mrr_at_10: Number(
            process.env.RAG_EVAL_MIN_MRR_AT_10 || 0.7,
          ),
          retrieval_ndcg_at_10: Number(
            process.env.RAG_EVAL_MIN_NDCG_AT_10 || 0.75,
          ),
        }
      : {}),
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
