import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import McpAppCard from './McpAppCard.vue';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/ext-apps/app-bridge';

const card = { ticket: 'test', serviceId: 'svc', toolName: 'lookup' };
const payload = {
  html: '<p>card</p>',
  input: { id: 2 },
  result: { content: [], structuredContent: { count: 1 } },
};
let wrapper;
afterEach(() => {
  wrapper?.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('loads automatically and passes input and result through the official bridge in order', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => payload })),
  );
  wrapper = mount(McpAppCard, { props: { card }, attachTo: document.body });
  await vi.waitFor(() =>
    expect(wrapper.get('iframe').element.srcdoc).toContain('default-src'),
  );
  const frame = wrapper.get('iframe').element;
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  const child = frame.contentWindow;
  const send = vi.spyOn(child, 'postMessage').mockImplementation(() => {});
  const receive = (data) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: child,
        data: { jsonrpc: '2.0', ...data },
      }),
    );
  receive({
    id: 1,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'demo', version: '1' },
      appCapabilities: {},
      protocolVersion: LATEST_PROTOCOL_VERSION,
    },
  });
  await flushPromises();
  expect(send.mock.calls[0]?.[0]?.result?.protocolVersion).toBe(
    LATEST_PROTOCOL_VERSION,
  );
  receive({ method: 'ui/notifications/initialized', params: {} });
  await flushPromises();
  expect(send.mock.calls.map(([msg]) => msg.method).filter(Boolean)).toEqual([
    'ui/notifications/tool-input',
    'ui/notifications/tool-result',
  ]);
  expect(send.mock.calls.at(-1)[0].params.structuredContent).toEqual({
    count: 1,
  });
  expect(frame.style.visibility).toBe('visible');
});

it('retries only resource reads on failure', async () => {
  const request = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', request);
  wrapper = mount(McpAppCard, { props: { card } });
  await flushPromises();
  await wrapper.get('button').trigger('click');
  await flushPromises();
  expect(request).toHaveBeenCalledTimes(2);
  for (const [url] of request.mock.calls)
    expect(url).toEqual('/api/mcp/services/svc/app-resource');
});

it('defers history frames and resources until near the viewport', async () => {
  let intersect;
  const fetch = vi.fn(async () => ({ok:true,json:async () => payload}));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback) { intersect = callback; }
    observe() {}
    disconnect() {}
  });
  wrapper = mount(McpAppCard, {props:{card, lazy:true}, attachTo: document.body});
  await flushPromises();
  expect(fetch).not.toHaveBeenCalled();
  expect(wrapper.find('iframe').exists()).toBe(false);
  intersect([{isIntersecting:true}]);
  await flushPromises();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(wrapper.find('iframe').exists()).toBe(true);
});
