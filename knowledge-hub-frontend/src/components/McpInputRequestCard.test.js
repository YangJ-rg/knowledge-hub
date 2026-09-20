import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import McpInputRequestCard from './McpInputRequestCard.vue';

const request = {
  requestId: 'request-1',
  service: 'member',
  tool: 'getBalance',
  status: 'pending',
  fields: [{ name: 'userId', label: '用户 ID', type: 'string', required: true }],
  values: { userId: '10001' },
};

describe('McpInputRequestCard', () => {
  it('renders recovered values and emits confirmation', async () => {
    const wrapper = mount(McpInputRequestCard, {
      props: { request },
      global: {
        stubs: {
          'el-form': { template: '<form><slot /></form>' },
          'el-form-item': { template: '<label><slot /></label>' },
          'el-input': {
            props: ['modelValue'],
            template: '<input :value="modelValue" />',
          },
          'el-option': true,
          'el-select': true,
          'el-switch': true,
          'el-input-number': true,
          'el-date-picker': true,
          'el-button': { template: '<button @click="$emit(\'click\')"><slot /></button>' },
          'el-tag': { template: '<span><slot /></span>' },
          'el-alert': true,
        },
      },
    });

    expect(wrapper.get('input').element.value).toBe('10001');
    await wrapper.findAll('button')[1].trigger('click');
    expect(wrapper.emitted('confirm')?.length).toBeGreaterThan(0);
  });

  it('does not render a completed request card', () => {
    const wrapper = mount(McpInputRequestCard, {
      props: { request: { ...request, status: 'completed', answer: '查询完成' } },
    });

    expect(wrapper.find('.mcp-input-card').exists()).toBe(false);
  });

  it('does not render a cancelled request card', () => {
    const wrapper = mount(McpInputRequestCard, {
      props: { request: { ...request, status: 'cancelled' } },
    });

    expect(wrapper.find('.mcp-input-card').exists()).toBe(false);
  });
});
