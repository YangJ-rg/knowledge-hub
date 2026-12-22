import { Injectable } from '@nestjs/common';

export interface EvaluationScore {
  name: string;
  value: number;
  comment?: string;
}

@Injectable()
export class EvaluationMetricsService {
  /** 与原 `scripts/evaluation-utils.js` 保持相同口径：只忽略大小写和空白。 */
  normalizeText(value: unknown) {
    return String(value ?? '')
      .toLowerCase()
      .replace(/\s+/g, '');
  }

  private labels(values: unknown): string[] {
    if (!Array.isArray(values)) return [];
    return [
      ...new Set(
        values
          .filter((v) => typeof v === 'string')
          .map((v) => this.normalizeText(v))
          .filter(Boolean),
      ),
    ];
  }

  answerTermRecall(output: any, expected: any) {
    const terms = this.labels(expected?.answerTerms);
    if (!terms.length) return null;
    const answer = this.normalizeText(output?.answer);
    return (
      terms.filter((term: string) => answer.includes(term)).length /
      terms.length
    );
  }

  documentRecall(output: any, expected: any) {
    const titles = this.labels(expected?.documentTitles);
    if (!titles.length) return null;
    const actual = new Set(
      (output?.citations ?? []).map((item: any) =>
        this.normalizeText(item.documentTitle),
      ),
    );
    return (
      titles.filter((title: string) => actual.has(title)).length / titles.length
    );
  }

  /** 首个相关文档越靠前分数越高；只检查最终前 10 条引用。 */
  meanReciprocalRankAt10(output: any, expected: any) {
    const expectedTitles = new Set(this.labels(expected?.documentTitles));
    if (!expectedTitles.size) return null;
    const rank = (output?.citations ?? [])
      .slice(0, 10)
      .findIndex((item: any) =>
        expectedTitles.has(this.normalizeText(item.documentTitle)),
      );
    return rank < 0 ? 0 : 1 / (rank + 1);
  }

  /** 使用二元文档相关性计算 NDCG@10，重复引用同一预期文档不重复得分。 */
  normalizedDiscountedCumulativeGainAt10(output: any, expected: any) {
    const expectedTitles = new Set(this.labels(expected?.documentTitles));
    if (!expectedTitles.size) return null;
    const matched = new Set<string>();
    const dcg = (output?.citations ?? [])
      .slice(0, 10)
      .reduce((sum: number, item: any, index: number) => {
        const title = this.normalizeText(item.documentTitle);
        if (!expectedTitles.has(title) || matched.has(title)) return sum;
        matched.add(title);
        return sum + 1 / Math.log2(index + 2);
      }, 0);
    const idealCount = Math.min(expectedTitles.size, 10);
    let idcg = 0;
    for (let index = 0; index < idealCount; index += 1) {
      idcg += 1 / Math.log2(index + 2);
    }
    return idcg ? dcg / idcg : 0;
  }

  refusalAccuracy(output: any, expected: any) {
    if (typeof expected?.refusal !== 'boolean') return null;
    return Boolean(output?.insufficientEvidence) === Boolean(expected?.refusal)
      ? 1
      : 0;
  }

  citationIndexValidity(output: any, expected: any) {
    const valid = new Set(
      (output?.citations ?? []).map((item: any) => Number(item.index)),
    );
    const indexes = [...String(output?.answer ?? '').matchAll(/\[(\d+)]/g)].map(
      (match) => Number(match[1]),
    );
    if (expected?.direct || output?.insufficientEvidence)
      return indexes.length === 0 ? 1 : 0;
    return indexes.length > 0 && indexes.every((index) => valid.has(index))
      ? 1
      : 0;
  }

  multiIntentScores(output: any, expected: any): EvaluationScore[] {
    const tasks = output?.multiIntent?.plan?.tasks ?? [];
    const scores: EvaluationScore[] = [];
    if (Array.isArray(expected?.taskTypes)) {
      const remaining = tasks.map((task: any) => task.type);
      let matched = 0;
      for (const type of expected.taskTypes) {
        const index = remaining.indexOf(type);
        if (index >= 0) {
          matched++;
          remaining.splice(index, 1);
        }
      }
      scores.push({
        name: 'intent_task_type_f1',
        value:
          tasks.length + expected.taskTypes.length
            ? (2 * matched) / (tasks.length + expected.taskTypes.length)
            : 1,
      });
      scores.push({
        name: 'intent_task_count_match',
        value: tasks.length === expected.taskTypes.length ? 1 : 0,
      });
      const results = output?.multiIntent?.results ?? [];
      scores.push({
        name: 'intent_task_completion',
        value: tasks.length
          ? results.filter((r: any) => r.status === 'succeeded').length /
            tasks.length
          : 0,
      });
    }
    if (Array.isArray(expected?.dependencies)) {
      const actual = new Set<string>(
        tasks.flatMap((task: any) =>
          task.dependsOn.map((id: string) => `${id}->${task.id}`),
        ),
      );
      const wanted = new Set<string>(expected.dependencies);
      const matched = [...wanted].filter((edge) => actual.has(edge)).length;
      scores.push({
        name: 'intent_dependency_f1',
        value:
          actual.size + wanted.size
            ? (2 * matched) / (actual.size + wanted.size)
            : 1,
      });
    }
    return scores;
  }

  deterministicScores(output: any, expected: any): EvaluationScore[] {
    return [
      ...this.multiIntentScores(output, expected),
      {
        name: 'answer_term_recall',
        value: this.answerTermRecall(output, expected),
      },
      {
        name: 'retrieval_document_recall',
        value: this.documentRecall(output, expected),
      },
      {
        name: 'retrieval_mrr_at_10',
        value: this.meanReciprocalRankAt10(output, expected),
      },
      {
        name: 'retrieval_ndcg_at_10',
        value: this.normalizedDiscountedCumulativeGainAt10(output, expected),
      },
      {
        name: 'refusal_accuracy',
        value: this.refusalAccuracy(output, expected),
      },
      {
        name: 'citation_index_validity',
        value: this.citationIndexValidity(output, expected),
      },
    ].filter((score): score is EvaluationScore => score.value !== null);
  }

  mean(values: number[]) {
    return values.length
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;
  }
}

export function validScore(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 1;
}

export function semanticMetrics(expected: any): string[] {
  const names: string[] = [];
  if (
    typeof expected?.referenceAnswer === 'string' &&
    expected.referenceAnswer.trim()
  )
    names.push('answer_correctness');
  if (!expected?.direct && !expected?.refusal)
    names.push('context_relevance', 'groundedness', 'citation_correctness');
  return names;
}
