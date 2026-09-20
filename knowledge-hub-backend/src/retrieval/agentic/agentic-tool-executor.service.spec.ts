import { AgenticToolExecutorService } from './agentic-tool-executor.service';
import { McpArgumentBinderService } from './mcp-argument-binder.service';

describe('AgenticToolExecutorService', () => {
  it('binds a unique user id before an authorized MCP balance tool is called', async () => {
    const mcpAgent = {
      call: jest.fn().mockResolvedValue({
        content:
          '<untrusted_mcp_tool_result>{"balance":88}</untrusted_mcp_tool_result>',
        truncated: false,
        discarded: false,
        inspection: { signals: [] },
      }),
    };
    const service = new AgenticToolExecutorService(
      {} as never,
      {} as never,
      new McpArgumentBinderService(),
      mcpAgent as never,
      undefined,
    );
    const tool = {
      alias: 'mcp.member.getStoredValueBalance',
      name: 'getStoredValueBalance',
      serviceId: 'service-1',
      serviceSlug: 'member',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
      inputSchema: {
        type: 'object',
        properties: { userId: { type: 'string' } },
        required: ['userId'],
        additionalProperties: false,
      },
    };

    await service.execute(
      {
        tool: tool.alias,
        kind: 'mcp',
        query: '69531891632144 这个用户的储值余额有多少？',
        reason: '查询储值余额',
        arguments: {},
      },
      1,
      { topK: 5, recallK: 20, mcpTools: [tool] },
    );

    expect(mcpAgent.call).toHaveBeenCalledWith(
      tool,
      { userId: '69531891632144' },
      undefined,
    );
  });

  it('blocks an incomplete multi-parameter tool locally instead of calling MCP', async () => {
    const mcpAgent = { call: jest.fn() };
    const onMcpInputRequired = jest
      .fn()
      .mockResolvedValue({ requestId: 'request-1' });
    const service = new AgenticToolExecutorService(
      {} as never,
      {} as never,
      new McpArgumentBinderService(),
      mcpAgent as never,
      undefined,
    );
    const tool = {
      alias: 'mcp.order.getOrder',
      name: 'getOrder',
      serviceId: 'service-1',
      serviceSlug: 'order',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
      inputSchema: {
        type: 'object',
        properties: {
          orderNo: { type: 'string', description: '订单编号' },
          tenantId: { type: 'string', description: '租户标识' },
        },
        required: ['orderNo', 'tenantId'],
        additionalProperties: false,
      },
    };

    const result = await service.execute(
      {
        tool: tool.alias,
        kind: 'mcp',
        query: '查询订单 20240001',
        reason: '查询订单',
        arguments: {},
      },
      1,
      {
        topK: 5,
        recallK: 20,
        originalQuery: '查询订单 20240001',
        mcpTools: [tool],
        onMcpInputRequired,
      },
    );

    expect(mcpAgent.call).not.toHaveBeenCalled();
    expect(result.observation.error).toContain('调用 MCP 工具前需要补充参数');
    expect(result.observation.error).toContain('tenantId');
    expect(result.observation.inputRequestId).toBe('request-1');
    expect(onMcpInputRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        serviceId: 'service-1',
        toolName: 'getOrder',
        arguments: { orderNo: '20240001' },
        missing: [expect.objectContaining({ name: 'tenantId' })],
      }),
    );
  });

  it('turns an MCP parameter validation failure into a retryable input request', async () => {
    const mcpAgent = {
      call: jest.fn().mockResolvedValue({
        content: '参数异常:city_id 格式不正确',
        displayContent: '参数异常:city_id 格式不正确',
        truncated: false,
        discarded: false,
        inspection: { signals: [] },
      }),
    };
    const onMcpInputRequired = jest
      .fn()
      .mockResolvedValue({ requestId: 'request-2' });
    const service = new AgenticToolExecutorService(
      {} as never,
      {} as never,
      new McpArgumentBinderService(),
      mcpAgent as never,
      undefined,
    );
    const tool = {
      alias: 'mcp.link.generateServiceRecommendationLink',
      name: 'generateServiceRecommendationLink',
      serviceId: 'service-1',
      serviceSlug: 'link',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
      inputSchema: {
        type: 'object',
        properties: {
          cityId: { type: 'string', description: '城市 ID' },
          terminalCode: { type: 'string' },
          businessSkuId: { type: 'string' },
        },
        required: ['cityId', 'terminalCode', 'businessSkuId'],
        additionalProperties: false,
      },
    };

    const result = await service.execute(
      {
        tool: tool.alias,
        kind: 'mcp',
        query: '生成服务链接',
        reason: '生成服务链接',
        arguments: {
          cityId: '2',
          terminalCode: '58app',
          businessSkuId: '3412547764496171230',
        },
      },
      1,
      {
        topK: 5,
        recallK: 20,
        originalQuery: '生成服务链接',
        mcpTools: [tool],
        onMcpInputRequired,
      },
    );

    expect(result.observation.inputRequestId).toBe('request-2');
    expect(onMcpInputRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'generateServiceRecommendationLink',
        missing: [expect.objectContaining({ name: 'cityId' })],
      }),
    );
  });

  it('turns every MCP execution failure into a retryable input request', async () => {
    const mcpAgent = {
      call: jest.fn().mockRejectedValue(new Error('MCP 服务连接超时')),
    };
    const onMcpInputRequired = jest
      .fn()
      .mockResolvedValue({ requestId: 'request-3' });
    const service = new AgenticToolExecutorService(
      {} as never,
      {} as never,
      new McpArgumentBinderService(),
      mcpAgent as never,
      undefined,
    );
    const tool = {
      alias: 'mcp.member.checkBinding',
      name: 'checkBinding',
      serviceId: 'service-1',
      serviceSlug: 'member',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
      inputSchema: {
        type: 'object',
        properties: {
          userId: { type: 'string', description: '用户 ID' },
        },
        required: ['userId'],
        additionalProperties: false,
      },
    };

    const result = await service.execute(
      {
        tool: tool.alias,
        kind: 'mcp',
        query: '杨家是不是绑定阿姨？',
        reason: '查询绑定关系',
        arguments: { userId: 'test-user' },
      },
      1,
      {
        topK: 5,
        recallK: 20,
        originalQuery: '杨家是不是绑定阿姨？',
        mcpTools: [tool],
        onMcpInputRequired,
      },
    );

    expect(result.observation.inputRequestId).toBe('request-3');
    expect(onMcpInputRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'checkBinding',
        arguments: { userId: 'test-user' },
      }),
    );
  });
});
