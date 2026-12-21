import { latencySummary } from './latency';

it('uses nearest rank and includes exactly ten seconds', () => {
  expect(latencySummary([...Array(19).fill(10000), 11000])).toEqual({
    count: 20,
    p95Ms: 10000,
    within10s: 0.95,
  });
  expect(latencySummary([]).p95Ms).toBeNull();
});
