import { EvaluationJudgeService } from './evaluation-judge.service';
import { JudgeSlots, judgePolicy, retryAfterMs } from './judge-resilience';
import { EvaluationMetricsService } from './evaluation-metrics.service';
import {
  summarizeEvaluation,
  evaluationThresholds,
} from './evaluation-summary';

const item = (id: string) => ({
  id,
  input: { query: id },
  output: { answer: 'ok' },
  expectedOutput: { direct: true, referenceAnswer: 'ok' },
});
const complete = () =>
  Response.json({
    choices: [{ message: { content: '{"answer_correctness":1}' } }],
  });
const env = process.env;

describe('evaluation Judge request stability', () => {
  beforeEach(() => {
    process.env = {
      EVAL_JUDGE_API_KEY: 'test',
      EVAL_JUDGE_BASE_URL: 'https://example.invalid',
      EVAL_JUDGE_MODEL: 'test',
      EVAL_JUDGE_MAX_RETRIES: '0',
    };
  });
  afterEach(() => {
    process.env = env;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('bounds configuration and parses both Retry-After formats', () => {
    process.env.EVAL_JUDGE_MAX_RETRIES = '100';
    process.env.EVAL_JUDGE_CASE_BUDGET_MS = '-1';
    expect(judgePolicy()).toMatchObject({ retries: 1, budgetMs: 45000 });
    expect(retryAfterMs('7')).toBe(7000);
    expect(retryAfterMs(new Date(10000).toUTCString(), 2000)).toBe(8000);
    expect(retryAfterMs('invalid')).toBe(0);
  });

  it('limits simultaneous network requests across experiments and releases slots on failure', async () => {
    let peak = 0,
      active = 0,
      count = 0;
    jest.spyOn(global, 'fetch').mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      if (!count++) throw new Error('private response');
      return complete();
    });
    const service = new EvaluationJudgeService();
    const runs = [service.createJudge()!, service.createJudge()!];
    const scores = await Promise.all(
      Array.from({ length: 8 }, (_, i) => runs[i % 2].evaluator(item('q' + i))),
    );
    expect(peak).toBe(2);
    expect(scores.flat()).toHaveLength(7);
    expect([...runs[0].errors.values()]).toEqual(['Judge 请求失败']);
  });

  it('removes expired waiters from the queue', async () => {
    jest.useFakeTimers();
    process.env.EVAL_JUDGE_CONCURRENCY = '1';
    const slots = new JudgeSlots();
    expect(await slots.acquire(100)).toBe(true);
    const expired = slots.acquire(10);
    const ready = slots.acquire(200);
    await jest.advanceTimersByTimeAsync(11);
    expect(await expired).toBe(false);
    slots.release();
    expect(await ready).toBe(true);
    slots.release();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('respects provider backoff beyond the deadline without sending early requests', async () => {
    process.env.EVAL_JUDGE_MAX_RETRIES = '1';
    const mock = jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response('private', {
        status: 429,
        headers: { 'retry-after': '120' },
      }),
    );
    const run = new EvaluationJudgeService().createJudge()!;
    const first = item('q1');
    expect(await run.evaluator(first)).toEqual([]);
    expect(run.errors.get(first.input)).toContain('429');
    expect(await run.evaluator(item('q2'))).toEqual([]);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(run.stats).toMatchObject({
      requests: 1,
      retries: 0,
      rateLimited: 1,
      incomplete: 2,
    });
  });

  it('stops unauthorized requests only within that run and fails the missing-score gate', async () => {
    const mock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('private', { status: 403 }))
      .mockResolvedValueOnce(complete());
    const service = new EvaluationJudgeService();
    const run = service.createJudge()!;
    const cases = [item('a'), item('b')];
    const metrics = new EvaluationMetricsService();
    const results = [];
    for (const c of cases)
      results.push({
        item: c,
        output: c.output,
        evaluations: [
          ...metrics.deterministicScores(c.output, c.expectedOutput),
          ...(await run.evaluator(c)),
        ],
      });
    const summary = summarizeEvaluation(
      cases,
      results,
      metrics,
      evaluationThresholds(true),
      run.errors,
    );
    expect(summary.failures).toContain('answer_correctness 评分缺失 2/2');
    expect(summary.scores.citation_index_validity).toBe(1);
    expect(summary.items[1].errorMessage).toContain('403');
    expect(run.stats.circuitSkipped).toBe(1);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(await service.createJudge()!.evaluator(item('c'))).toHaveLength(1);
  });

  it('opens on consecutive server errors and allows one recovery probe', async () => {
    process.env.EVAL_JUDGE_FAILURE_LIMIT = '2';
    const now = jest.spyOn(Date, 'now').mockReturnValue(100000);
    const mock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockImplementation(() => Promise.resolve(complete()));
    const run = new EvaluationJudgeService().createJudge()!;
    for (const id of ['a', 'b', 'c']) await run.evaluator(item(id));
    expect(mock).toHaveBeenCalledTimes(2);
    now.mockReturnValue(116000);
    const probe = await Promise.all([
      run.evaluator(item('d')),
      run.evaluator(item('e')),
    ]);
    expect(probe.flat()).toHaveLength(1);
    expect(mock).toHaveBeenCalledTimes(3);
    expect(await run.evaluator(item('f'))).toHaveLength(1);
  });

  it('counts recovered cases and requests only the missing fields', async () => {
    process.env.EVAL_JUDGE_MAX_RETRIES = '1';
    const mock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content:
                  '{"answer_correctness":0,"context_relevance":1,"citation_correctness":0.9}',
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: '{"groundedness":0.7,"answer_correctness":1}',
              },
            },
          ],
        }),
      );
    const run = new EvaluationJudgeService().createJudge()!;
    const scores = await run.evaluator({
      ...item('a'),
      expectedOutput: { referenceAnswer: 'ok' },
    });
    expect(scores.map((s) => s.value)).toEqual([0, 1, 0.9, 0.7]);
    expect(mock.mock.calls[1][1]?.body).not.toContain('answer_correctness');
    expect(run.stats).toMatchObject({
      cases: 1,
      requests: 2,
      retries: 1,
      recovered: 1,
      incomplete: 0,
      invalidResponses: 1,
    });
  });

  it('aborts a stalled request within the case budget and releases its slot', async () => {
    process.env.EVAL_JUDGE_CONCURRENCY = '1';
    process.env.EVAL_JUDGE_CASE_BUDGET_MS = '100';
    process.env.EVAL_JUDGE_MAX_RETRIES = '1';
    const mock = jest
      .spyOn(global, 'fetch')
      .mockImplementationOnce(
        (_, init) =>
          new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('private')),
            ),
          ),
      )
      .mockResolvedValueOnce(complete());
    const run = new EvaluationJudgeService().createJudge()!;
    const first = item('a');
    expect(await run.evaluator(first)).toEqual([]);
    expect(run.errors.get(first.input)).toContain('超时');
    expect(run.stats.timeouts).toBe(1);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(await run.evaluator(item('b'))).toHaveLength(1);
  });
  it('does not evaluate missing answers or invent zeroes', async () => {
    const mock = jest.spyOn(global, 'fetch');
    const run = new EvaluationJudgeService().createJudge()!;
    expect(
      await run.evaluator({ ...item('a'), output: { answer: '   ' } }),
    ).toEqual([]);
    expect(mock).not.toHaveBeenCalled();
    expect(run.stats.incomplete).toBe(1);
  });
});
