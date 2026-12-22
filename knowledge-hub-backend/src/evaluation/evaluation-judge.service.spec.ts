import { EvaluationJudgeService } from './evaluation-judge.service';
const args = {
  input: { query: 'q' },
  output: { answer: 'a' },
  expectedOutput: { referenceAnswer: 'r' },
};
function response(content: string) {
  return Response.json({ choices: [{ message: { content } }] });
}
describe('semantic judge', () => {
  const original = process.env;
  beforeEach(() => {
    process.env = {
      ...original,
      EVAL_JUDGE_API_KEY: 'mock',
      EVAL_JUDGE_BASE_URL: 'https://example.invalid',
      EVAL_JUDGE_MODEL: 'test',
    };
  });
  afterEach(() => {
    process.env = original;
    jest.restoreAllMocks();
  });
  it('retries only missing fields and keeps the original zero', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        response(
          '{"answer_correctness":0,"groundedness":2,"citation_correctness":null,"context_relevance":"1"}',
        ),
      )
      .mockResolvedValueOnce(
        response('{"answer_correctness":1,"groundedness":0.8}'),
      );
    const judge = new EvaluationJudgeService().createJudge()!;
    const scores = await judge.evaluator(args);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(scores.map((s) => s.value)).toEqual([0, 0.8]);
    expect(judge.errors.get(args.input)).toContain('缺失');
  });
  it('skips direct and refusal cases without a reference', async () => {
    const mock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error());
    const judge = new EvaluationJudgeService().createJudge()!;
    for (const expectedOutput of [
      { direct: true },
      { refusal: true, referenceAnswer: ' ' },
    ])
      expect(await judge.evaluator({ ...args, expectedOutput })).toEqual([]);
    expect(mock).not.toHaveBeenCalled();
  });
  it('does not retry or expose an authentication response', async () => {
    const mock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('private', { status: 401 }));
    const judge = new EvaluationJudgeService().createJudge()!;
    expect(await judge.evaluator(args)).toEqual([]);
    expect(judge.errors.get(args.input)).toBe('Judge HTTP 401');
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it.each([429, 503, 200])(
    'recovers after HTTP %i or invalid JSON',
    async (status) => {
      const mock = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new Response('bad', { status }))
        .mockResolvedValueOnce(response('{"answer_correctness":1}'));
      const judge = new EvaluationJudgeService().createJudge()!;
      expect(
        await judge.evaluator({
          ...args,
          expectedOutput: { ...args.expectedOutput, direct: true },
        }),
      ).toHaveLength(1);
      expect(mock).toHaveBeenCalledTimes(2);
      expect(judge.errors.size).toBe(0);
    },
  );
  it('bounds timed out requests', async () => {
    const mock = jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(Object.assign(new Error(), { name: 'TimeoutError' }));
    const judge = new EvaluationJudgeService().createJudge()!;
    expect(await judge.evaluator(args)).toEqual([]);
    expect(mock.mock.calls[0][1]?.signal).toBeDefined();
    expect(mock).toHaveBeenCalledTimes(2);
    expect(judge.errors.get(args.input)).toContain('超时');
  });
});
