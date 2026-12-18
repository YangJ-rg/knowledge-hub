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

it('displays completed text immediately without waiting for typewriter ticks', async () => {
  let finish;
  const chat = await openPage([pending], [], () => new Promise(resolve => { finish = resolve; }));
  const text = '完整回答'.repeat(120);
  chat.messages.value.push({ id: 'stream', role: 'assistant', parts: [{ type: 'text', text }] });
  chat.messages.value.at(-1).parts.push({ type: 'data-done', data: { answer: text } });
  await flushPromises();
  expect(wrapper.get('.assistant .bubble').text()).toContain(text);
  expect(wrapper.find('.processing-elapsed-status').exists()).toBe(false);
  finish();
  await flushPromises();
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
