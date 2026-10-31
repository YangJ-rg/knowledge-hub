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
  it('does not render a task panel for ordinary chat', () => {
    expect(mount(IntentTaskDetails).find('details').exists()).toBe(false);
  });
});
