import { mount } from '@vue/test-utils';
import { afterEach, it, vi, expect } from 'vitest';
import GraphInsights from './GraphInsights.vue';
const render = () =>
  mount(GraphInsights, {
    global: {
      directives: { loading: () => {} },
      stubs: Object.fromEntries(
        [
          'drawer',
          'button',
          'input',
          'tabs',
          'tab-pane',
          'empty',
          'select',
          'option',
        ].map((name) => ['el-' + name, { template: '<div><slot /></div>' }]),
      ),
    },
  });
afterEach(() => vi.unstubAllGlobals());
it('shows the parsed page and PDF anchor', async () => {
  vi.stubGlobal('fetch', async (url) => ({
    ok: true,
    json: async () =>
      url.includes('evidence')
        ? {
            doc: '1',
            title: '制度',
            page: 2,
            excerpt: '原文',
            paragraphs: ['原文'],
          }
        : { originalFile: { name: '制度.pdf', url: '/policy.pdf' } },
  }));
  const view = render();
  await view.vm.open('r1');
  expect(view.get('pre.selected').text()).toBe('原文');
  expect(view.get('a').attributes('href')).toBe('/policy.pdf#page=2');
  view.unmount();
});
it('hides review actions for readers', async () => {
  vi.stubGlobal('fetch', async () => ({
    ok: true,
    json: async () => ({
      facts: [{ id: 'r1', kind: '负责', left: '甲', right: '乙' }],
      paths: [],
      communities: [],
      entities: [],
      documents: [],
    }),
  }));
  const view = render();
  await view.vm.open();
  expect(view.text()).not.toContain('修正关系');
  await view.setProps({ manage: true });
  expect(view.text()).toContain('修正关系');
  view.unmount();
});
