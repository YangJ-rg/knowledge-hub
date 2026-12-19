import { percentiles } from './http-timing';
it('reports nearest ranks without changing the sample window', () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
  expect(percentiles(samples)).toEqual({ p50Ms: 50, p95Ms: 95, p99Ms: 99 });
  expect(samples[0]).toBe(100);
  expect(percentiles([]).p95Ms).toBeNull();
});
