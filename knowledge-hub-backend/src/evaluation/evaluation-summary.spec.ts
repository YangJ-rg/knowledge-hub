import { EvaluationMetricsService } from './evaluation-metrics.service';
import {
  summarizeEvaluation,
  evaluationThresholds,
} from './evaluation-summary';

const metrics = new EvaluationMetricsService();
const direct = {
  id: '1',
  expectedOutput: { direct: true, refusal: false, answerTerms: [' '] },
};
const regular = {
  id: '2',
  expectedOutput: {
    answerTerms: ['A', ' a ', 'b'],
    documentTitles: ['doc', ' Doc ', ' '],
    refusal: false,
  },
};
const output = {
  answer: 'A[1]',
  citations: [{ index: 1, documentTitle: 'doc' }],
};
function result(item: typeof direct | typeof regular) {
  const actual = item === direct ? { answer: 'hello' } : output;
  return {
    item,
    output: actual,
    evaluations: metrics.deterministicScores(actual, item.expectedOutput),
  };
}

describe('evaluation coverage', () => {
  it('skips unlabeled metrics and counts normalized labels once', () => {
    const summary = summarizeEvaluation(
      [direct, regular],
      [result(direct), result(regular)],
      metrics,
      { answer_term_recall: 0.5 },
    );
    expect(summary.scores.answer_term_recall).toBe(0.5);
    expect(summary.coverage.retrieval_document_recall).toEqual({
      valid: 1,
      applicable: 1,
      failed: 0,
      skipped: 1,
    });
    expect(summary.failures).toEqual([]);
    expect(metrics.deterministicScores({}, {})).toEqual([
      { name: 'citation_index_validity', value: 0 },
    ]);
  });
  it('skips inapplicable gates and fails an empty experiment', () => {
    const gates = evaluationThresholds(true, true);
    const summary = summarizeEvaluation(
      [direct],
      [result(direct)],
      metrics,
      gates,
      new Map(),
    );
    expect(summary.scores).not.toHaveProperty('retrieval_mrr_at_10');
    expect(summary.failures).toEqual([]);
    expect(
      summarizeEvaluation([], [], metrics, gates).failures.length,
    ).toBeGreaterThan(0);
  });
  it('retains missing tasks and fails partial coverage despite passing valid scores', () => {
    const summary = summarizeEvaluation(
      [direct, regular],
      [result(direct)],
      metrics,
      { refusal_accuracy: 1 },
    );
    expect(summary.scores.refusal_accuracy).toBe(1);
    expect(summary.failures).toContain('refusal_accuracy 评分缺失 1/2');
    expect(summary.items[1].errorMessage).toContain('问答执行失败');
  });
  it('preserves genuine zero and rejects invalid numeric values', () => {
    const row = result(regular);
    row.evaluations.push(
      { name: 'groundedness', value: 0 },
      { name: 'context_relevance', value: null as any },
      { name: 'citation_correctness', value: '1' as any },
    );
    const summary = summarizeEvaluation(
      [regular],
      [row],
      metrics,
      { groundedness: 0.5 },
      new Map(),
    );
    expect(summary.scores.groundedness).toBe(0);
    expect(summary.failures).toContain('groundedness=0.000');
    expect(summary.coverage.context_relevance.failed).toBe(1);
    expect(summary.coverage.citation_correctness.failed).toBe(1);
    expect(summary.scores).not.toHaveProperty('answer_correctness');
  });
});
