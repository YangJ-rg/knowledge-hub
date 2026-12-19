import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { useChat } from '@ai-sdk/vue';
import AiQaPage from './AiQaPage.vue';

vi.mock('@ai-sdk/vue', () => ({ useChat: vi.fn() }));
vi.mock('../lib/askSseTransport', () => ({ createAskSseTransport: () => ({}) }));
vi.mock('../components/AppHeader.vue', () => ({ default: { template: '<div />' } }));

let wrapper;
afterEach(() => {
  wrapper?.unmount();
  vi.unstubAllGlobals();
});

const pending = { id: 'u', role: 'user', content: '问题', metadata: { pending: true } };
const answer = { id: 'a', role: 'assistant', content: '已保存的完整答案' };

async function openPage(first, second, sendMessage = vi.fn()) {
  const chat = {
    messages: ref([]), status: ref('ready'), error: ref(null),
    clearError: vi.fn(), stop: vi.fn(), sendMessage,
  };
  useChat.mockReturnValue(chat);
  vi.stubGlobal('fetch', async (url) => {
    const data = url.includes('sessions?') ? { items: [{id:'1'}, {id:'2'}] }
      : url.includes('/1/messages') ? first
      : url.includes('/2/messages') ? second : [];
    return { ok: true, json: async () => data };
  });
  wrapper = mount(AiQaPage, { global: {
    config: { compilerOptions: { isCustomElement: tag => tag.startsWith('el-') } },
    stubs: Object.fromEntries('container aside avatar button card dialog drawer empty footer icon input main option popover radio scrollbar select switch tag tooltip alert form'.split(' ').map(name =>
      ['el-' + name, {template:'<div><slot /></div>'}])),
  }});
  await flushPromises();
  return chat;
}

async function switchTo(index) {
  await wrapper.findAll('.conversation-item')[index].trigger('click');
  await flushPromises();
}

it('never replays answered questions or submits pending history on manual navigation', async () => {
  const chat = await openPage([pending, answer], [pending]);
  await switchTo(1);
  await switchTo(0);
  expect(chat.sendMessage).not.toHaveBeenCalled();
  expect(wrapper.get('.assistant .bubble').text()).toContain(answer.content);
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
});

it('keeps live progress in its own session and resumes only the unanswered tail on initialization', async () => {
  let finish;
  const send = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const chat = await openPage([pending], [pending, answer], send);
  expect(send).toHaveBeenCalledTimes(1);
  chat.messages.value.push({id:'stream', role:'assistant', parts:[]});
  await flushPromises();
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(true);
  await switchTo(1);
  expect(wrapper.get('.assistant .bubble').text()).toContain(answer.content);
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
  await switchTo(0);
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(true);
  finish();
  await flushPromises();
  await switchTo(1);
  expect(wrapper.get('.assistant .bubble').text()).toContain(answer.content);
  expect(send).toHaveBeenCalledTimes(1);
});

it('hides an empty failed reply and keeps its error in the originating session', async () => {
  const chat = await openPage([pending, answer], [pending, answer]);
  chat.messages.value.push({ id: 'failed', role: 'assistant', parts: [] });
  chat.error.value = new Error('请求失败');
  chat.status.value = 'error';
  await flushPromises();
  expect(wrapper.findAll('.assistant')).toHaveLength(1);
  expect(wrapper.get('.stream-error').attributes('title')).toBe('请求失败');
  chat.clearError.mockImplementation(() => { chat.error.value = null; });
  await switchTo(1);
  expect(wrapper.find('.stream-error').exists()).toBe(false);
});

it('reveals a single large response one character at a time even after completion', async () => {
  let finish;
  const history = [pending];
  const chat = await openPage(history, [], () => new Promise(resolve => { finish = resolve; }));
  const text = '第一位负责前端开发，第二位负责平台运营。';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  try {
    chat.messages.value.push({ id: 'stream', role: 'assistant', parts: [
      { type: 'text', text }, { type: 'data-done', data: { answer: text } },
    ] });
    history.push({ ...answer, content: text });
    finish();
    await flushPromises();
    const bubble = () => wrapper.get('.assistant .bubble').text();
    expect(bubble()).toBe('第');
    expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(18);
    expect(bubble()).toBe('第一');
    await vi.advanceTimersByTimeAsync(text.length * 18);
    expect(bubble()).toBe(text);
  } finally {
    vi.useRealTimers();
  }
});

it('counts only until the first text and hides elapsed time thereafter', async () => {
  let finish;
  const chat = await openPage([pending], [], () => new Promise(resolve => { finish = resolve; }));
  chat.messages.value.push({ id: 'reply', role: 'assistant', parts: [] });
  await flushPromises();
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(true);
  expect(wrapper.text()).toMatch(/已处理 \d+s/);
  const cleared = vi.spyOn(window, 'clearInterval');
  const parts = chat.messages.value.at(-1).parts;
  parts.push({ type: 'text', text: '答' });
  await flushPromises();
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
  expect(cleared).toHaveBeenCalled();
  cleared.mockRestore();
  expect(wrapper.text()).not.toContain('已处理');
  expect(wrapper.text()).not.toContain('正在检索');
  parts.push({ type: 'data-done', data: { answer: '答', durationMs: 6100 } });
  await flushPromises();
  expect(wrapper.text()).not.toContain('用时');
  expect(wrapper.find('.assistant time').exists()).toBe(true);
  finish();
  await flushPromises();
});

it('shows ordered previews before completion and continues into the final answer without replay', async () => {
  let finish;
  const history = [pending];
  const chat = await openPage(history, [], () => new Promise(resolve => { finish = resolve; }));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  try {
    const preview = '张三负责研发';
    const text = preview + '，李四负责设计';
    chat.messages.value.push({ id: 'stream', role: 'assistant', parts: [
      { type: 'data-intent-preview', data: preview },
    ] });
    await vi.advanceTimersByTimeAsync(180);
    const bubble = () => wrapper.get('.assistant .bubble').text();
    expect(bubble()).toBe(preview);
    expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
    chat.messages.value.at(-1).parts.push({ type: 'text', text }, { type: 'data-done', data: { answer: text } });
    history.push({ ...answer, content: text });
    finish();
    await flushPromises();
    expect(bubble()).toBe(preview);
    await vi.advanceTimersByTimeAsync(240);
    expect(bubble()).toBe(text);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps typing after completion without a skip button', async () => {
  let finish;
  const chat = await openPage([pending], [], () => new Promise(resolve => { finish = resolve; }));
  const text = '已完成的内容'.repeat(60);
  chat.messages.value.push({ id: 's', role: 'assistant', parts: [
    { type: 'text', text }, { type: 'data-done', data: { answer: text } },
  ] });
  await flushPromises();
  expect(wrapper.get('.assistant .bubble').text()).not.toBe(text);
  expect(wrapper.find('.assistant .chat-jump').exists()).toBe(false);
  finish();
  await flushPromises();
});

it('prepends older history without sending a question', async () => {
  const recent = Array.from({ length: 30 }, (_, i) => ({
    ...answer, id: String(i + 5), sequenceNo: i + 5,
  }));
  const chat = await openPage(recent, []);
  const earlier = vi.fn(async () => ({ok: true, json: async () => [{ ...answer, id: '4', sequenceNo: 4, content: '更早回答' }]}));
  vi.stubGlobal('fetch', earlier);
  await wrapper.get('.messages .chat-jump').trigger('click');
  await flushPromises();
  expect(earlier.mock.calls[0][0]).toContain('beforeSequence=5');
  expect(wrapper.findAll('.assistant .bubble')[0].text()).toBe('更早回答');
  expect(chat.sendMessage).not.toHaveBeenCalled();
});

it('renders streamed and saved app cards without sending another question', async () => {
  const card = { serviceId: 'svc', toolName: 'lookup', ticket: 'history' };
  const chat = await openPage([{ ...answer, metadata: { apps: [card] } }], [answer]);
  expect(wrapper.findComponent({ name: 'McpAppCard' }).props('card')).toEqual(card);
  await switchTo(1);
  expect(wrapper.find('.app-card').exists()).toBe(false);
  chat.messages.value.push({ id: 'live', role: 'assistant', parts: [
    { type: 'data-mcp-app', data: { ...card, ticket: 'live' } },
  ] });
  await flushPromises();
  expect(wrapper.findComponent({ name: 'McpAppCard' }).props('card').ticket).toBe('live');
  expect(chat.sendMessage).not.toHaveBeenCalled();
});
