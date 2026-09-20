import { EvaluationMetricsService } from './evaluation-metrics.service';

describe('EvaluationMetricsService', () => {
  const service = new EvaluationMetricsService();
  const output = {
    answer: '迟到超过 30 分钟需要提交补卡说明。[1]',
    insufficientEvidence: false,
    citations: [{ index: 1, documentTitle: '考勤制度' }],
  };
  const expected = {
    answerTerms: ['30 分钟', '补卡说明'],
    documentTitles: ['考勤制度'],
    refusal: false,
  };

  it('uses the same deterministic scoring semantics as the CLI evaluation', () => {
    expect(service.answerTermRecall(output, expected)).toBe(1);
    expect(service.documentRecall(output, expected)).toBe(1);
    expect(service.meanReciprocalRankAt10(output, expected)).toBe(1);
    expect(
      service.normalizedDiscountedCumulativeGainAt10(output, expected),
    ).toBe(1);
    expect(service.refusalAccuracy(output, expected)).toBe(1);
    expect(service.citationIndexValidity(output, expected)).toBe(1);
  });

  it('rejects phantom citations for ordinary, direct and refusal answers', () => {
    expect(
      service.citationIndexValidity(
        { ...output, answer: '错误引用 [2]' },
        expected,
      ),
    ).toBe(0);
    expect(
      service.citationIndexValidity(
        { answer: '你好 [1]', citations: [], insufficientEvidence: false },
        { direct: true },
      ),
    ).toBe(0);
    expect(
      service.citationIndexValidity(
        {
          answer: '当前知识库证据不足。[1]',
          citations: [],
          insufficientEvidence: true,
        },
        { refusal: true },
      ),
    ).toBe(0);
  });

  it('scores relevant document ranking with MRR@10 and NDCG@10', () => {
    const ranked = {
      citations: [
        { documentTitle: '无关制度' },
        { documentTitle: '考勤制度' },
        { documentTitle: '请假制度' },
      ],
    };
    const target = { documentTitles: ['考勤制度', '请假制度'] };

    expect(service.meanReciprocalRankAt10(ranked, target)).toBe(0.5);
    expect(
      service.normalizedDiscountedCumulativeGainAt10(ranked, target),
    ).toBeCloseTo(
      (1 / Math.log2(3) + 1 / Math.log2(4)) /
        (1 / Math.log2(2) + 1 / Math.log2(3)),
    );
  });
});
