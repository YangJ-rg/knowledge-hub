import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, it, vi, expect } from 'vitest';
import GraphInsights from './GraphInsights.vue';
import { t } from '../i18n';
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
        ].map((name) => ['el-' + name, { template: name === 'button' ? '<button><slot /></button>' : '<div><slot /></div>' }]),
      ),
    },
  });
afterEach(() => vi.unstubAllGlobals());
const evidence = {
  doc: '1', title: '合成制度', page: 2, quote: '原文', excerpt: '原文', paragraphs: ['原文'],
};
const evidencePath = '/api/graph/evidence?id=r1';
const readOriginal = (view) => view.findAll('button').find((button) => button.text().includes(t('core.graph.original')));

it('shows the authorized evidence and rechecks access before opening the exact PDF page', async () => {
  const initialUrl = window.location.href;
  const createObjectURL = vi.fn(() => 'blob:http://localhost/synthetic-pdf');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  const fetch = vi.fn(async (url) => url === evidencePath ? Response.json(evidence) : new Response('%PDF-1.7', {
    headers: { 'Content-Type': 'application/pdf' },
  }));
  vi.stubGlobal('fetch', fetch);
  const view = render();
  try {
    await view.vm.open('r1');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([evidencePath]);
    expect(view.get('h3').text()).toContain(t('core.graph.page', { page: 2 }));
    expect(view.get('blockquote').text()).toBe('原文');
    expect(view.get('pre.selected').text()).toBe('原文');
    expect(view.find('a[href]').exists()).toBe(false);
    await readOriginal(view).trigger('click');
    await flushPromises();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([evidencePath, evidencePath, '/api/documents/1/pdf-original']);
    expect(view.get('iframe').attributes('src')).toBe('blob:http://localhost/synthetic-pdf#page=2');
    expect(window.location.href).toBe(initialUrl);
    expect(view.find('a[href]').exists()).toBe(false);
    await view.findAll('button').find((button) => button.text().includes(t('core.graph.explore.backToEvidence'))).trigger('click');
    expect(view.find('iframe').exists()).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:http://localhost/synthetic-pdf');
  } finally {
    view.unmount();
  }
});

it.each([[401, false], [403, false], [404, false], [403, true]])('clears evidence on access failure %i (document check: %s)', async (status, denyDocument) => {
  const initialUrl = window.location.href;
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(evidence));
  if (denyDocument) fetch.mockResolvedValueOnce(Response.json(evidence));
  fetch.mockResolvedValueOnce(Response.json({ message: 'Unavailable' }, { status }));
  vi.stubGlobal('fetch', fetch);
  const view = render();
  try {
    await view.vm.openRelation('r1', '合成关系');
    await readOriginal(view).trigger('click');
    await flushPromises();
    const paths = [evidencePath, evidencePath];
    if (denyDocument) paths.push('/api/documents/1/pdf-original');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(paths);
    expect(window.location.href).toBe(initialUrl);
    expect(view.text()).not.toContain('合成制度');
    expect(view.text()).not.toContain('合成关系');
    expect(view.find('pre').exists()).toBe(false);
    expect(view.find('a[href]').exists()).toBe(false);
    expect(view.emitted('scope-invalidated')).toHaveLength(1);
  } finally {
    view.unmount();
  }
});

it('ignores the old PDF when another relationship is selected during loading', async () => {
  const createObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL }));
  let finishPdf;
  const pendingPdf = new Promise((resolve) => { finishPdf = resolve; });
  const fetch = vi.fn(async (url) => {
    if (url.endsWith('/pdf-original')) return pendingPdf;
    return Response.json(url === evidencePath ? evidence : { ...evidence, doc: '2', title: '另一份合成制度' });
  });
  vi.stubGlobal('fetch', fetch);
  const view = render();
  try {
    await view.vm.openRelation('r1');
    await readOriginal(view).trigger('click');
    await flushPromises();
    const pending = fetch.mock.calls.find(([url]) => url.endsWith('/pdf-original'));
    expect(pending).toBeDefined();
    await view.vm.openRelation('r2');
    expect(pending[1].signal.aborted).toBe(true);
    finishPdf(new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } }));
    await flushPromises();
    expect(view.get('h3').text()).toContain('另一份合成制度');
    expect(view.find('iframe').exists()).toBe(false);
    expect(createObjectURL).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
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
