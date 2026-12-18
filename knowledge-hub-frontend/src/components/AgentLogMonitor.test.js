import { flushPromises, mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import AgentLogMonitor from './AgentLogMonitor.vue';

it('shows overlapping stages by request offset and filters a session across dates', async () => {
  const item = {
    id: 'req', sessionId: 'chat', latencyMs: 2000, status: 'completed',
    metadata: { stages: [
      { name: 'intent.parse', offsetMs: 500, durationMs: 1000 },
      { name: 'memory.retrieve', offsetMs: 0, durationMs: 1000 },
    ] },
  };
  const fetch = vi.fn(async () => ({ok:true,json:async () => ({items:[item],total:1})}));
  vi.stubGlobal('fetch', fetch);
  const wrapper = mount(AgentLogMonitor, {global:{plugins:[ElementPlus], stubs:{teleport:true,ElSelect:true,ElPagination:true,ElDatePicker:true}}});
  try {
    await flushPromises();
    expect(fetch.mock.calls[0][0]).toContain('date=');
    await wrapper.findAll('.id-link')[1].trigger('click');
    await flushPromises();
    expect(fetch.mock.calls.at(-1)[0]).toContain('sessionId=chat');
    expect(fetch.mock.calls.at(-1)[0]).not.toContain('date=');
    await wrapper.get('.id-link').trigger('click');
    await flushPromises();
    const bars = wrapper.findAll('.track i');
    expect(bars.map(bar => bar.element.style.left)).toEqual(['0%', '25%']);
    expect(bars.map(bar => bar.element.style.width)).toEqual(['50%', '50%']);
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});
