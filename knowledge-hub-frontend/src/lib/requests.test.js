import { it, expect, vi } from 'vitest';
import { createQueue, requestJson, useLatestRequest } from './requests';
import { mount } from '@vue/test-utils';

it('shares a limit across batches and releases slots on failures', async () => {
  const submit = createQueue(3);
  let active = 0;
  let peak = 0;
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) =>
    submit(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (index === 1) throw Error('test');
      return index;
    }),
  ));
  expect(peak).toBe(3);
  expect(results.at(-1).value).toBe(11);
});

it('cancels superseded and unmounted requests', () => {
  let start;
  const wrapper = mount({ setup() { start = useLatestRequest(); }, template: '<div />' });
  const old = start();
  const current = start();
  expect(old.aborted).toBe(true);
  expect(current.aborted).toBe(false);
  wrapper.unmount();
  expect(current.aborted).toBe(true);
});

it('surfaces API validation messages', async () => {
  vi.stubGlobal('fetch', async () => ({ ok: false, json: async () => ({ message: ['输入无效'] }) }));
  try {
    await expect(requestJson('/test')).rejects.toThrow('输入无效');
  } finally {
    vi.unstubAllGlobals();
  }
});
