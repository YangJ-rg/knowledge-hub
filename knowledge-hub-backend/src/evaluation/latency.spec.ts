import { latencySummary } from './latency';
import { EvaluationService } from './evaluation.service';

it('uses nearest rank and includes exactly ten seconds', () => {
  expect(latencySummary([...Array(19).fill(10000), 11000])).toEqual({
    count: 20,
    p95Ms: 10000,
    within10s: 0.95,
  });
  expect(latencySummary([]).p95Ms).toBeNull();
});

it('scopes chat metrics to the owner and excludes missing first text values', async () => {
  const query = jest.fn().mockResolvedValue([
    { duration: 12, first: null },
    { duration: 20, first: 3 },
  ]);
  const service = new EvaluationService({ query } as never, {} as never);
  expect(await service.chatLatency('u1')).toMatchObject({
    count: 2,
    firstTextCount: 1,
    firstTextP95Ms: 3,
  });
  expect(query).toHaveBeenCalledWith(
    expect.stringContaining('s.user_id = $1'),
    ['u1'],
  );
});
