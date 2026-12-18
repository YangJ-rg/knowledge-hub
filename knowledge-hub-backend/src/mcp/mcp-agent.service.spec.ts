import { McpAgentService } from './mcp-agent.service';

describe('McpAgentService', () => {
  const create = (overrides: Record<string, unknown> = {}) => {
    const configs = {
      listAgentEligible: jest.fn().mockResolvedValue([
        {
          id: 'service-1',
          slug: 'crm',
          enabled: true,
          trusted: true,
          timeoutMs: 10000,
          allowedTools: ['search'],
        },
      ]),
    };
    const client = {
      listTools: jest.fn().mockResolvedValue([
        {
          name: 'search',
          description: '查询 CRM',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
            additionalProperties: false,
          },
          serviceId: 'service-1',
          serviceSlug: 'crm',
        },
        { name: 'delete', serviceId: 'service-1', serviceSlug: 'crm' },
      ]),
      callTool: jest.fn().mockResolvedValue({
        content: [
          { type: 'text', text: '客户状态正常 token=abcdefghijklmnop' },
        ],
      }),
    };
    const security = {
      sanitizeUntrustedToolOutput: jest.fn().mockReturnValue({
        content: '客户状态正常 token=[REDACTED]',
        inspection: { level: 'none', signals: [], normalized: '' },
        truncated: false,
        discarded: false,
      }),
      wrapUntrustedData: jest.fn(
        (content) =>
          `<untrusted_mcp_tool_result>${content}</untrusted_mcp_tool_result>`,
      ),
    };
    const registry = {
      sync: jest.fn().mockResolvedValue([]),
      validateTool: jest.fn().mockReturnValue([]),
      selectCandidates: jest.fn((query, tools) => Promise.resolve(tools)),
    };
    const config = {
      get: jest.fn().mockReturnValue({
        agentEnabled: true,
        agentMaxToolCalls: 2,
        agentToolTimeoutMs: 8000,
        agentMaxOutputChars: 12000,
        ...overrides,
      }),
    };
    return {
      service: new McpAgentService(
        config as never,
        configs as never,
        client as never,
        security as never,
        registry as never,
      ),
      client,
      configs,
      security,
      registry,
    };
  };

  it('shares discovery but rechecks service access and version on each request', async () => {
    const { service, client, configs } = create();
    const user = { userId: 'u1', permissionCodes: ['mcp:service_use'] };
    await Promise.all([service.listAvailableTools(user), service.listAvailableTools(user)]);
    expect(client.listTools).toHaveBeenCalledTimes(1);
    configs.listAgentEligible.mockResolvedValueOnce([]);
    expect(await service.listAvailableTools(user)).toEqual([]);
    configs.listAgentEligible.mockResolvedValueOnce([{ id: 'service-1', slug: 'crm', updatedAt: new Date(), timeoutMs: 10000, blockedTools: ['search', 'delete'] }]);
    expect(await service.listAvailableTools(user)).toEqual([]);
    expect(client.listTools).toHaveBeenCalledTimes(2);
  });

  it('only exposes tools allowed by the MCP service', async () => {
    const { service } = create();
    const tools = await service.listAvailableTools({
      userId: 'u1',
      permissionCodes: ['mcp:service_use'],
    });

    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      alias: 'mcp.crm.search',
      name: 'search',
      riskLevel: 'read_only',
    });
  });

  it('validates arguments and puts returned data in an untrusted boundary', async () => {
    const { service, client, security } = create();
    const [tool] = await service.listAvailableTools({
      userId: 'u1',
      permissionCodes: ['mcp:service_use'],
    });
    const result = await service.call(
      tool,
      { query: 'Acme' },
      {
        userId: 'u1',
        permissionCodes: ['mcp:service_use'],
      },
    );

    expect(client.callTool).toHaveBeenCalledWith(
      'service-1',
      'search',
      { query: 'Acme' },
      expect.objectContaining({ userId: 'u1' }),
    );
    expect(security.wrapUntrustedData).toHaveBeenCalled();
    expect(result.content).toContain('untrusted_mcp_tool_result');
    await expect(
      service.call(
        tool,
        { unexpected: true },
        {
          userId: 'u1',
          permissionCodes: ['mcp:service_use'],
        },
      ),
    ).rejects.toThrow('缺少必填参数');
  });
});
