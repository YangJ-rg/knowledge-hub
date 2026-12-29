import { mount } from '@vue/test-utils';
import ElementPlus from 'element-plus';
import { expect, it, vi } from 'vitest';
import KnowledgeGraphPage from './KnowledgeGraphPage.vue';

vi.mock('../lib/moduleAccess.js', () => ({
  fetchCurrentAccess: async () => ({ isSystemAdmin: true }),
}));
vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: element => ({
    getDom: () => element, on: vi.fn(), clear: vi.fn(), setOption: vi.fn(), dispose: vi.fn(),
  }),
}));

it('coalesces graph actions, cancels stale requests and loads only the active tab', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', vi.fn((media) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  const requests = [];
  vi.stubGlobal('fetch', async (url, { signal }) => {
    if (url.includes('/graph/')) requests.push({ url, signal });
    return Response.json(url.endsWith('categories') ? [] : { nodes: [], items: [] });
  });
  const wrapper = mount(KnowledgeGraphPage, {
    global: { plugins: [ElementPlus], stubs: { AppHeader: true, GraphInsights: true } },
  });
  try {
    await vi.advanceTimersByTimeAsync(200);
    const search = wrapper.get('.graph-toolbar .el-button--primary');
    for (let i = 0; i < 5; i++) await search.trigger('click');
    expect(requests[0].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(requests).toHaveLength(2);
    await wrapper.findAll('.graph-side-item')[1].trigger('click');
    await vi.advanceTimersByTimeAsync(200);
    expect(requests[2].url).toContain('/graph/nodes?');
    await wrapper.findAll('.graph-side-item')[0].trigger('click');
    await vi.advanceTimersByTimeAsync(200);
    expect(requests[3].url).toContain('/graph/overview?');
    expect(requests).toHaveLength(4);
  } finally {
    wrapper.unmount();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
