/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call */
const {
  answerTermRecall,
  citationIndexValidity,
  documentRecall,
  refusalAccuracy,
} = require('../../scripts/evaluation-utils');

describe('RAG evaluation metrics', () => {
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

  it('scores expected answer terms and retrieved documents', () => {
    expect(answerTermRecall(output, expected)).toBe(1);
    expect(documentRecall(output, expected)).toBe(1);
  });

  it('checks refusal behavior and citation indexes', () => {
    expect(refusalAccuracy(output, expected)).toBe(1);
    expect(citationIndexValidity(output, expected)).toBe(1);
    expect(
      citationIndexValidity({ ...output, answer: '错误引用 [2]' }, expected),
    ).toBe(0);
  });

  it('rejects phantom citation markers in refusal and direct answers', () => {
    expect(
      citationIndexValidity(
        {
          answer: '当前知识库证据不足。参考：[1]',
          insufficientEvidence: true,
          citations: [],
        },
        { refusal: true },
      ),
    ).toBe(0);
    expect(
      citationIndexValidity(
        { answer: '你好 [1]', insufficientEvidence: false, citations: [] },
        { direct: true },
      ),
    ).toBe(0);
  });
});
