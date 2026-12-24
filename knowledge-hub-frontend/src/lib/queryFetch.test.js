import { afterEach, expect, it, vi } from 'vitest';
import { createQueryFetch } from './queryFetch';
import { requestJson } from './requests';
import { subscribeReviews, reviewNotification } from './reviewNotifications';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('shares identical queries while allowing independent cancellation and reading', async () => {
  const send = vi.fn(async () => Response.json({ value: 1 }));
  const { request } = createQueryFetch(send);
  const abort = new AbortController();
  const url = '/api/graph/nodes?page=1';
  const first = request(url, { signal: abort.signal });
  const second = request(url);
  const third = request(url);
  abort.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(await (await second).json()).toEqual({ value: 1 });
  expect(await (await third).json()).toEqual({ value: 1 });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][1].signal.aborted).toBe(false);
});

it('aborts transport after the final consumer cancels', async () => {
  const send = vi.fn(async () => Response.json([]));
  const { request } = createQueryFetch(send);
  const abort = new AbortController();
  const promise = request('/api/graph/overview', { signal: abort.signal });
  abort.abort();
  await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  expect(send.mock.calls[0][1].signal.aborted).toBe(true);
});

it('isolates filter, user, writes and stream requests', async () => {
  const send = vi.fn(async () => Response.json([]));
  const { request } = createQueryFetch(send);
  await Promise.all([
    request('/api/documents?page=1'), request('/api/documents?page=2'),
    request('/api/documents?page=1', { headers: { authorization: 'other' } }),
    ...[1, 2].map(() => request('/api/documents', { method: 'POST' })),
    ...[1, 2].map(() => request('/api/chat/ask/sse')),
  ]);
  expect(send).toHaveBeenCalledTimes(7);
});

it('caches categories for five minutes, invalidates on change and skips failures', async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => Response.json([]));
  const { request } = createQueryFetch(send);
  const url = '/api/documents/categories';
  send.mockResolvedValueOnce(Response.json({}, { status: 429 }));
  await request(url);
  await request(url);
  await request(url);
  expect(send).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(300000);
  await request(url);
  await request(url, { method: 'PATCH' });
  await request(url);
  expect(send).toHaveBeenCalledTimes(5);
});

it('shares one review poll across headers, navigation and background tabs', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({pendingCount:3})));
  localStorage.setItem('kh_login_session',JSON.stringify({user:{id:'reviewer'}}));
  const stopA=subscribeReviews();
  const stopB=subscribeReviews();
  await vi.advanceTimersByTimeAsync(5000);
  expect(reviewNotification.value.pendingCount).toBe(3);
  stopA();
  stopB();
  const stopC=subscribeReviews();
  await vi.advanceTimersByTimeAsync(24000);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(2);
  const hidden=vi.spyOn(document,'hidden','get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(fetch).toHaveBeenCalledTimes(2);
  hidden.mockRestore();
  document.dispatchEvent(new Event('visibilitychange'));
  expect(fetch).toHaveBeenCalledTimes(3);
  stopC();
});

it('shows the retry window in Chinese', async () => {
  vi.stubGlobal('fetch', async () => Response.json({message:'Too many requests'}, {status:429,headers:{'Retry-After':'12'}}));
  await expect(requestJson('/api/graph/nodes')).rejects.toThrow('12 秒后重试');
});
