import { flushPromises, mount } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import ElementPlus from 'element-plus';
import AgentLogMonitor from './AgentLogMonitor.vue';

it('shows overlapping stages by request offset and filters a session across dates', async () => {
  const item = {
    id: 'req', sessionId: 'chat', latencyMs: 10000, status: 'completed',
    metadata: { calls: [{tool:'keyword_search',offsetMs:7500,durationMs:44,status:'completed'}], stages: [
      { name: 'intent.parse', offsetMs: 2500, durationMs: 4000 },
      { name: 'memory.retrieve', offsetMs: 500, durationMs: 2000 },
      { name: 'query.intent', offsetMs: 1000, durationMs: 500 },
    ] },
  };
  const fetch = vi.fn(async url => ({ok:true,json:async () => url.endsWith('/req') ? item : url.includes('/messages?') ? [] : {items:[item],total:1}}));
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
    expect(wrapper.findAll('.steps th').map(th => th.text())).toEqual([
      '日志步骤', '实际动作', '执行状态', '步骤耗时', '调用到回执',
    ]);
    expect(wrapper.get('.steps').text()).not.toContain('长期记忆');
    expect(wrapper.get('.steps').text()).toContain('多意图解析');
    expect(wrapper.get('.steps').text()).toContain('关键词召回');
    const bars = wrapper.findAll('.track i');
    expect(wrapper.get('.steps').text()).not.toContain('未记录区间');
    expect(wrapper.get('.steps').text()).toContain('请求收尾');
    expect(wrapper.get('.steps').text()).not.toContain('意图路由');
    expect(wrapper.get('.steps').text()).not.toContain('最终输出');
    expect(wrapper.findAll('.steps tbody td:first-child').map(td => td.text())).toEqual(['1','2','3']);
    expect(bars.map(bar => bar.element.style.left)).toEqual(['5%', '10%', '25%']);
    expect(wrapper.text()).toContain('查看输出指标');
    expect(fetch.mock.calls.some(([url]) => url.includes('/messages'))).toBe(false);
    await wrapper.findAll('button').find(b => b.text() === '会话历史记录').trigger('click');
    await flushPromises();
    expect(fetch.mock.calls.at(-1)[0]).toBe('/api/chat/sessions/chat/messages?limit=30');
    expect(bars.map(bar => bar.element.style.width)).toEqual(['20%', '5%', '40%']);
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});

it('toggles all six output metrics independently of the final answer', async () => {
  const item = {
    id: 'metrics', latencyMs: 4000, status: 'completed',
    metadata: {
      stages: [{ name: 'answer.generate_stream', offsetMs: 0, durationMs: 4000 }],
      finalOutput: '回答', usage: { input: 4167, output: 197 },
    },
  };
  vi.stubGlobal('fetch', async url => ({ ok: true, json: async () => url.endsWith('/metrics') ? item : { items: [item], total: 1 } }));
  const wrapper = mount(AgentLogMonitor, {
    global: { plugins: [ElementPlus], stubs: { teleport: true, ElSelect: true, ElPagination: true, ElDatePicker: true } },
  });
  try {
    await flushPromises();
    await wrapper.get('.id-link').trigger('click');
    await flushPromises();
    const [metrics, answer] = wrapper.findAll('.steps details');
    const toggle = metrics.get('summary');
    expect(toggle.text()).toBe('查看输出指标');
    expect(metrics.element.open).toBe(false);
    await toggle.trigger('click');
    expect(metrics.element.open).toBe(true);
    expect(metrics.findAll('.output-stats > div')).toHaveLength(6);
    expect(answer.element.open).toBe(false);
    await toggle.trigger('click');
    expect(metrics.element.open).toBe(false);
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
  }
});
