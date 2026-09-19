import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import McpCallDetails from './McpCallDetails.vue';

describe('McpCallDetails', () => {
  it('renders the input and output of a successful call', () => {
    const wrapper = mount(McpCallDetails, {
      props: {
        call: {
          id: 'call-1',
          tool: 'getUserServiceCardAssets',
          status: 'completed',
          arguments: { userId: '69531891632144' },
          output: { benefits: ['保洁服务'] },
        },
      },
    });

    expect(wrapper.text()).toContain('MCP 调用成功');
    expect(wrapper.text()).toContain('69531891632144');
    expect(wrapper.text()).toContain('保洁服务');
  });

  it('renders the input, output placeholder and reason of a failed call', () => {
    const wrapper = mount(McpCallDetails, {
      props: {
        call: {
          id: 'call-2',
          tool: 'generateServiceRecommendationLink',
          status: 'failed',
          arguments: { city: '北京' },
          output: null,
          error: 'MCP 服务连接超时',
        },
      },
    });

    expect(wrapper.text()).toContain('MCP 调用失败');
    expect(wrapper.text()).toContain('北京');
    expect(wrapper.text()).toContain('无返回数据');
    expect(wrapper.text()).toContain('MCP 服务连接超时');
  });
});
