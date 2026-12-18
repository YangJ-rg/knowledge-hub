import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import IntentTaskDetails from './IntentTaskDetails.vue';

describe('IntentTaskDetails', () => {
  it('shows streamed progress and then the authoritative resumed result', async () => {
    const wrapper = mount(IntentTaskDetails, { props: { events: [{ taskId: 't1', status: 'running', message: '查询报销制度' }] } });
    expect(wrapper.text()).toContain('进行中');
    await wrapper.setProps({ summary: { plan: { tasks: [{ id: 't1', instruction: '查询报销制度' }, { id: 't2', instruction: '翻译申请步骤' }] }, results: [{ taskId: 't1', status: 'succeeded' }, { taskId: 't2', status: 'waiting_input' }] } });
    expect(wrapper.text()).toContain('已完成');
    expect(wrapper.text()).toContain('等待补充参数');
    expect(wrapper.text()).not.toContain('进行中');
    await wrapper.setProps({ summary: { plan: { tasks: [{ id: 't1', instruction: '查询报销制度' }, { id: 't2', instruction: '翻译申请步骤' }] }, results: [{ taskId: 't1', status: 'succeeded' }, { taskId: 't2', status: 'skipped' }] } });
    expect(wrapper.text()).toContain('已跳过');
  });
  it('hides the panel when the last streamed task succeeds', async () => {
    const events = [
      { taskId: 't1', status: 'succeeded' },
      { taskId: 't2', status: 'running' },
    ];
    const wrapper = mount(IntentTaskDetails, { props: { events } });
    expect(wrapper.find('details').exists()).toBe(true);
    await wrapper.setProps({ events: [...events, { taskId: 't2', status: 'succeeded' }] });
    expect(wrapper.find('details').exists()).toBe(false);
  });

  it('keeps completed progress hidden when reopening history', () => {
    const summary = {
      plan: { tasks: [{ id: 't1' }, { id: 't2' }] },
      results: ['t1', 't2'].map(taskId => ({ taskId, status: 'succeeded' })),
    };
    const wrapper = mount(IntentTaskDetails, { props: { summary } });
    expect(wrapper.find('details').exists()).toBe(false);
  });

  it('does not render a task panel for ordinary chat', () => {
    expect(mount(IntentTaskDetails).find('details').exists()).toBe(false);
  });
});

it('shows only the question for a single clarification in history', () => {
  const wrapper = mount(IntentTaskDetails, { props: { summary: {
    status: 'clarification', plan: { tasks: [{ id: 't1', instruction: '核实关系' }] }, results: [],
  } } });
  expect(wrapper.find('details').exists()).toBe(false);
});

it('distinguishes clarification from queued work and keeps finished results', () => {
  const wrapper = mount(IntentTaskDetails, { props: { summary: {
    status: 'clarification',
    plan: { tasks: ['t1','t2','t3'].map(id => ({ id, instruction: id })), clarification: { relatedTaskIds: ['t2'] } },
    results: [{taskId:'t1',status:'succeeded'}],
  } } });
  expect(wrapper.findAll('strong').map(item => item.text())).toEqual(['已完成','待用户澄清','暂未执行']);
});
