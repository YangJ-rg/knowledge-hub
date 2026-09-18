import { McpToolRegistryService } from './mcp-tool-registry.service';

describe('McpToolRegistryService', () => {
  const create = () => {
    const repository = {
      find: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue(undefined),
    };
    return {
      service: new McpToolRegistryService(repository as never),
      repository,
    };
  };

  it('ranks a balance capability above other user-id tools without per-tool rules', async () => {
    const { service } = create();
    const tools = await service.selectCandidates(
      '69531891632144 这个用户的储值余额有多少？',
      [
        {
          alias: 'mcp.member.getVipStatus',
          name: 'getVipStatus',
          serviceId: 'member',
          serviceSlug: 'member',
          description: 'Get the current VIP status for a user.',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
        {
          alias: 'mcp.member.getStoredValueBalance',
          name: 'getStoredValueBalance',
          serviceId: 'member',
          serviceSlug: 'member',
          description: 'Get the current stored value balance for a user.',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
      ],
    );

    expect(tools[0]).toMatchObject({ name: 'getStoredValueBalance' });
    expect(tools[0].selectionScore).toBeGreaterThan(
      tools[1].selectionScore ?? 0,
    );
  });

  it('ranks service card assets above generic benefits for a service card query', async () => {
    const { service } = create();
    const tools = await service.selectCandidates(
      '69531891632144 用户的服务卡权益有哪些',
      [
        {
          alias: 'mcp.member.getVipBenefits',
          name: 'getVipBenefits',
          serviceId: 'member',
          serviceSlug: 'member',
          description: '查询用户 VIP 权益信息。',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
        {
          alias: 'mcp.member.getUserServiceCardAssets',
          name: 'getUserServiceCardAssets',
          serviceId: 'member',
          serviceSlug: 'member',
          description: '查询用户服务卡资产和权益。',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
      ],
    );

    expect(tools[0]).toMatchObject({ name: 'getUserServiceCardAssets' });
    expect(tools[0].selectionScore).toBeGreaterThan(
      tools[1].selectionScore ?? 0,
    );
  });

  it('keeps service card ranking when the query names an owner instead of a numeric id', async () => {
    const { service } = create();
    const tools = await service.selectCandidates('杨家的服务卡权益有哪些', [
      {
        alias: 'mcp.member.getVipBenefits',
        name: 'getVipBenefits',
        serviceId: 'member',
        serviceSlug: 'member',
        description: '查询用户 VIP 权益信息。',
        riskLevel: 'read_only',
        maxOutputChars: 12000,
        timeoutMs: 8000,
        maxCallsPerAsk: 1,
        inputSchema: {
          type: 'object',
          properties: { userId: { type: 'string' } },
          required: ['userId'],
        },
      },
      {
        alias: 'mcp.member.getUserServiceCardAssets',
        name: 'getUserServiceCardAssets',
        serviceId: 'member',
        serviceSlug: 'member',
        description: '查询用户服务卡资产和权益。',
        riskLevel: 'read_only',
        maxOutputChars: 12000,
        timeoutMs: 8000,
        maxCallsPerAsk: 1,
        inputSchema: {
          type: 'object',
          properties: { userId: { type: 'string' } },
          required: ['userId'],
        },
      },
    ]);

    expect(tools[0]).toMatchObject({ name: 'getUserServiceCardAssets' });
    expect(tools[0].selectionScore).toBeGreaterThan(
      tools[1].selectionScore ?? 0,
    );
  });

  it('recalls a generation and link capability from its Chinese intent', async () => {
    const { service } = create();
    const tools = await service.selectCandidates('我需要给我一个服务推荐链接', [
      {
        alias: 'mcp.djjxservice.generateServiceRecommendationLink',
        name: 'generateServiceRecommendationLink',
        serviceId: 'djjxservice',
        serviceSlug: 'djjxservice',
        description: 'Generate a service recommendation link.',
        riskLevel: 'read_only',
        maxOutputChars: 12000,
        timeoutMs: 8000,
        maxCallsPerAsk: 1,
        inputSchema: {
          type: 'object',
          properties: {
            cityId: { type: 'string' },
            businessSkuId: { type: 'string' },
            terminalCode: { type: 'string' },
          },
          required: ['cityId', 'businessSkuId', 'terminalCode'],
        },
      },
      {
        alias: 'mcp.djjxservice.getServiceStatus',
        name: 'getServiceStatus',
        serviceId: 'djjxservice',
        serviceSlug: 'djjxservice',
        description: 'Get the current status of a service.',
        riskLevel: 'read_only',
        maxOutputChars: 12000,
        timeoutMs: 8000,
        maxCallsPerAsk: 1,
        inputSchema: {
          type: 'object',
          properties: { serviceId: { type: 'string' } },
          required: ['serviceId'],
        },
      },
    ]);

    expect(tools[0]).toMatchObject({
      name: 'generateServiceRecommendationLink',
    });
    expect(tools[0].selectionScore).toBeGreaterThanOrEqual(10);
  });

  it('persists an MCP tool schema and generated capability profile as a catalog entry', async () => {
    const { service, repository } = create();
    repository.find.mockResolvedValueOnce([
      { serviceId: 'service-1', toolName: 'getStoredValueBalance' },
    ]);

    await service.sync('service-1', 'member', [
      {
        name: 'getStoredValueBalance',
        description: 'Get the current stored value balance for a user.',
        inputSchema: {
          type: 'object',
          properties: { userId: { type: 'string' } },
          required: ['userId'],
        },
      },
    ]);

    expect(repository.upsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          serviceId: 'service-1',
          toolName: 'getStoredValueBalance',
          capabilityText: expect.stringContaining('getStoredValueBalance'),
        }),
      ],
      expect.any(Object),
    );
  });

  it('rejects required fields missing from schema properties', () => {
    const { service } = create();
    expect(
      service.validateTool({
        name: 'lookup',
        inputSchema: {
          type: 'object',
          required: ['user_id'],
          properties: { userId: { type: 'string' } },
        },
      }),
    ).toContain('必填参数 user_id 未在 properties 中声明');
  });
});
