import { AsyncCache } from './async-cache';

it('coalesces concurrent loads and evicts expired and excess keys', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(0);
  try {
    const cache = new AsyncCache<number>(1, 10);
    const load = jest.fn(async () => 1);
    await Promise.all(Array.from({ length: 50 }, () => cache.get('a', load)));
    expect(load).toHaveBeenCalledTimes(1);
    now.mockReturnValue(10);
    await cache.get('a', load);
    await cache.get('b', load);
    await cache.get('a', load);
    expect(load).toHaveBeenCalledTimes(4);
  } finally {
    now.mockRestore();
  }
});

it('allows retry after failure', async () => {
  const cache = new AsyncCache<number>(1, 100);
  await expect(
    cache.get('a', async () => {
      throw Error('offline');
    }),
  ).rejects.toThrow();
  expect(await cache.get('a', async () => 2)).toBe(2);
});
