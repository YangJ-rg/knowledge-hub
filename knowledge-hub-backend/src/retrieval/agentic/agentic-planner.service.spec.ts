import { ChatOpenAI } from '@langchain/openai';
import { RunnableLambda } from '@langchain/core/runnables';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../../config/retrieval.config';
import { AgenticPlannerService } from './agentic-planner.service';
import { McpArgumentBinderService } from './mcp-argument-binder.service';

describe('AgenticPlannerService', () => {
  const createConfigService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              agentic: {
                plannerLlmEnabled: false,
                judgeLlmEnabled: false,
                apiKey: '',
                baseUrl: undefined,
                model: 'qwen-plus',
                temperature: 0,
                maxRounds: 2,
                plannerMaxToolsPerRound: 3,
                judgeCandidateTopN: 8,
                llmTimeoutMs: 8000,
                llmFallbackEnabled: true,
                llmCircuitBreakerFailures: 3,
                llmCircuitBreakerCooldownMs: 30000,
                ...agentic,
              },
            }
          : undefined,
      ),
    }) as never;

  const createService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    new AgenticPlannerService(
      createConfigService(agentic),
      new McpArgumentBinderService(),
    );

  it('reuses validated simple document intent without model planning', async () => {
    const spy = jest.spyOn(ChatOpenAI.prototype, 'withStructuredOutput');
    const service = createService({plannerLlmEnabled:true, apiKey:'test'});
    const plan = await service.plan({query:'公司的报销制度是什么？', documentIntent:true});
    expect(plan.steps.map(step => step.tool)).toEqual(['keyword_search','semantic_search','graph_search']);
    expect(spy).not.toHaveBeenCalled();
  });

  it('uses all three retrieval sources for standalone names without a planning call', async () => {
    const spy = jest.spyOn(ChatOpenAI.prototype, 'withStructuredOutput');
    const service = createService({ plannerLlmEnabled: true, apiKey: 'test' });
    for (const query of ['唐帅是谁？', '杨家和唐帅是不是同事？', '唐帅做什么工作', '杨家做什么工作']) {
      const result = await service.plan({ query });
      expect(result.steps.map((step) => step.tool)).toEqual([
        'keyword_search',
        'semantic_search',
        'graph_search',
      ]);
    }
    expect(spy).not.toHaveBeenCalled();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('plans keyword and semantic search for person occupation questions', async () => {
    const plan = await createService().plan({ query: '李先生是干什么的？' });

    expect(plan.round).toBe(1);
    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'keyword_search',
          query: '李先生',
        }),
        expect.objectContaining({
          tool: 'semantic_search',
        }),
      ]),
    );
  });

  it('adds graph search for relation questions', async () => {
    const plan = await createService().plan({
      query: '张三和李四有什么关系？',
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tool: 'graph_search' }),
      ]),
    );
  });

  it('uses an explicitly authorized query-only MCP search tool in rule mode', async () => {
    const plan = await createService({ plannerMaxToolsPerRound: 4 }).plan({
      query: '查询 Acme 客户的当前状态',
      mcpTools: [
        {
          alias: 'mcp.crm.search_customer',
          name: 'search_customer',
          serviceSlug: 'crm',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
            additionalProperties: false,
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.crm.search_customer',
          kind: 'mcp',
          arguments: { query: '查询 Acme 客户的当前状态' },
        }),
      ]),
    );
  });

  it('maps a numeric user id to an authorized identity MCP tool in rule mode', async () => {
    const plan = await createService().plan({
      query: '69531891632144 这个用户是不是 VIP？',
      mcpTools: [
        {
          alias: 'mcp.daojia.get_vip_status',
          name: 'get_vip_status',
          description: '查询用户 VIP 状态，只读操作',
          serviceSlug: 'daojia',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
            additionalProperties: false,
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.daojia.get_vip_status',
          kind: 'mcp',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
  });

  it('maps a user id when the MCP schema omits required but exposes only userId', async () => {
    const plan = await createService().plan({
      query: '69531891632144 这个用户是不是 VIP？',
      mcpTools: [
        {
          alias: 'mcp.daojia.getVipBenefits',
          name: 'getVipBenefits',
          description: '查询 VIP 权益信息',
          serviceSlug: 'daojia',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.daojia.getVipBenefits',
          kind: 'mcp',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
  });

  it('selects the most relevant identity tool instead of the first candidate', async () => {
    const plan = await createService().plan({
      query: '69531891632144 用户的服务卡权益有哪些',
      mcpTools: [
        {
          alias: 'mcp.member.getVipBenefits',
          name: 'getVipBenefits',
          description: '查询用户 VIP 权益信息',
          serviceSlug: 'member',
          selectionScore: 16,
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
          },
        },
        {
          alias: 'mcp.member.getUserServiceCardAssets',
          name: 'getUserServiceCardAssets',
          description: '查询用户服务卡资产和权益',
          serviceSlug: 'member',
          selectionScore: 32,
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.member.getUserServiceCardAssets',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
    expect(
      plan.steps.some((step) => step.tool === 'mcp.member.getVipBenefits'),
    ).toBe(false);
  });

  it('calls a fully specified multi-parameter MCP tool without naming its interface', async () => {
    const query =
      '我需要生成一个服务推荐链接，其中业务SKU ID是3412547764496171230，端是58app的服务链接，城市ID是2';
    const plan = await createService({ plannerMaxToolsPerRound: 4 }).plan({
      query,
      mcpTools: [
        {
          alias: 'mcp.djjxservice.generateServiceRecommendationLink',
          name: 'generateServiceRecommendationLink',
          description: '服务推荐链接生成',
          serviceSlug: 'djjxservice',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: {
              cityId: { type: 'string', description: '城市ID' },
              terminalCode: {
                type: 'string',
                description: '使用端',
                enum: ['mweb', '58app', 'wechatapp'],
              },
              businessSkuId: { type: 'string', description: '业务 SKU ID' },
            },
            required: ['cityId', 'businessSkuId', 'terminalCode'],
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.generateServiceRecommendationLink',
          kind: 'mcp',
          arguments: {
            cityId: '2',
            businessSkuId: '3412547764496171230',
            terminalCode: '58app',
          },
        }),
      ]),
    );
  });

  it('selects a relevant multi-parameter MCP even when the user must fill missing fields', async () => {
    const plan = await createService({ plannerMaxToolsPerRound: 4 }).plan({
      query: '我需要给我一个服务推荐链接',
      mcpTools: [
        {
          alias: 'mcp.djjxservice.generateServiceRecommendationLink',
          name: 'generateServiceRecommendationLink',
          description: 'Generate a service recommendation link.',
          serviceSlug: 'djjxservice',
          selectionScore: 12,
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
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.generateServiceRecommendationLink',
          kind: 'mcp',
          arguments: {},
        }),
      ]),
    );
  });

  it('does not misroute a business SKU number to an unrelated userId tool', async () => {
    const query =
      '帮我推荐一个服务链接，城市ID是1，端是58app，业务SKU是3412547764496171230';
    const common = {
      serviceSlug: 'djjxservice',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
    };
    const plan = await createService({ plannerMaxToolsPerRound: 4 }).plan({
      query,
      mcpTools: [
        {
          ...common,
          alias: 'mcp.djjxservice.getBoundServiceProvider',
          name: 'getBoundServiceProvider',
          description: '查询用户绑定的服务者',
          selectionScore: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string', description: '用户ID' } },
            required: ['userId'],
          },
        },
        {
          ...common,
          alias: 'mcp.djjxservice.generateServiceRecommendationLink',
          name: 'generateServiceRecommendationLink',
          description: '服务推荐链接生成',
          selectionScore: 30,
          inputSchema: {
            type: 'object',
            properties: {
              cityId: { type: 'string', description: '城市ID' },
              terminalCode: {
                type: 'string',
                description: '使用端',
                enum: ['mweb', '58app'],
              },
              businessSkuId: { type: 'string', description: '业务 SKU ID' },
            },
            required: ['cityId', 'businessSkuId', 'terminalCode'],
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.generateServiceRecommendationLink',
          arguments: {
            cityId: '1',
            businessSkuId: '3412547764496171230',
            terminalCode: '58app',
          },
        }),
      ]),
    );
    expect(plan.steps).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.getBoundServiceProvider',
        }),
      ]),
    );
  });

  it('selects the VIP tool instead of another userId tool', async () => {
    const query =
      '69531891632144的用户是不是vip，如果是vip我还需要知道过期时间';
    const common = {
      serviceSlug: 'djjxservice',
      riskLevel: 'read_only' as const,
      maxOutputChars: 12000,
      timeoutMs: 8000,
      maxCallsPerAsk: 1,
      inputSchema: {
        type: 'object',
        properties: { userId: { type: 'string', description: '用户ID' } },
        required: ['userId'],
      },
    };
    const plan = await createService({ plannerMaxToolsPerRound: 4 }).plan({
      query,
      mcpTools: [
        {
          ...common,
          alias: 'mcp.djjxservice.getBoundServiceProvider',
          name: 'getBoundServiceProvider',
          description: '绑定阿姨查询',
          selectionScore: 20,
        },
        {
          ...common,
          alias: 'mcp.djjxservice.getVipBenefits',
          name: 'getVipBenefits',
          description: '查询VIP权益信息',
          selectionScore: 20,
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.getVipBenefits',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
    expect(plan.steps).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.djjxservice.getBoundServiceProvider',
        }),
      ]),
    );
  });

  it('keeps a fully specified MCP tool when the LLM only returns internal retrieval', async () => {
    mockStructuredOutput({
      steps: [
        { tool: 'semantic_search', query: '服务推荐链接', reason: '先查文档' },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query:
        '生成服务推荐链接，业务SKU ID为3412547764496171230，端为58app，城市ID为2',
      mcpTools: [
        {
          alias: 'mcp.djjxservice.generateServiceRecommendationLink',
          name: 'generateServiceRecommendationLink',
          description: '服务推荐链接生成',
          serviceSlug: 'djjxservice',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: {
              cityId: { type: 'string', description: '城市ID' },
              terminalCode: { type: 'string', enum: ['mweb', '58app'] },
              businessSkuId: { type: 'string', description: '业务 SKU ID' },
            },
            required: ['cityId', 'businessSkuId', 'terminalCode'],
          },
        },
      ],
    });

    expect(plan.steps[0]).toEqual(
      expect.objectContaining({
        tool: 'mcp.djjxservice.generateServiceRecommendationLink',
        arguments: {
          cityId: '2',
          businessSkuId: '3412547764496171230',
          terminalCode: '58app',
        },
      }),
    );
  });

  it('keeps the identity MCP step when the LLM planner only returns internal tools', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'keyword_search',
          query: '69531891632144',
          reason: '先查询本地文档',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query: '69531891632144 这个用户是不是 VIP？',
      mcpTools: [
        {
          alias: 'mcp.daojia.getVipBenefits',
          name: 'getVipBenefits',
          description: '查询 VIP 权益信息',
          serviceSlug: 'daojia',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
          },
        },
      ],
    });

    expect(plan.steps[0]).toEqual(
      expect.objectContaining({
        tool: 'mcp.daojia.getVipBenefits',
        kind: 'mcp',
        arguments: { userId: '69531891632144' },
      }),
    );
  });

  it('replaces a lower-ranked generic MCP choice with the highest semantic candidate', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'mcp.member.getVipBenefits',
          query: '杨家的服务卡权益有哪些',
          arguments: {},
          reason: '查询用户权益',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query: '杨家的服务卡权益有哪些',
      mcpTools: [
        {
          alias: 'mcp.member.getVipBenefits',
          name: 'getVipBenefits',
          description: '查询用户 VIP 权益信息',
          serviceSlug: 'member',
          selectionScore: 16,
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
          description: '查询用户服务卡资产和权益',
          serviceSlug: 'member',
          selectionScore: 32,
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
    });

    expect(plan.steps[0]).toEqual(
      expect.objectContaining({
        tool: 'mcp.member.getUserServiceCardAssets',
        kind: 'mcp',
        arguments: {},
      }),
    );
    expect(
      plan.steps.some((step) => step.tool === 'mcp.member.getVipBenefits'),
    ).toBe(false);
  });

  it('keeps only the highest-ranked MCP when the LLM returns multiple MCP steps', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'mcp.member.getVipBenefits',
          query: '用户权益有哪些',
          arguments: { userId: '69531891632144' },
          reason: '查询 VIP 权益',
        },
        {
          tool: 'mcp.member.getUserServiceCardAssets',
          query: '用户权益有哪些',
          arguments: { userId: '69531891632144' },
          reason: '查询服务卡权益',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query: '69531891632144 用户权益有哪些',
      mcpTools: [
        {
          alias: 'mcp.member.getVipBenefits',
          name: 'getVipBenefits',
          serviceSlug: 'member',
          selectionScore: 16,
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
          serviceSlug: 'member',
          selectionScore: 32,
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
    });

    expect(plan.steps.filter((step) => step.kind === 'mcp')).toHaveLength(1);
    expect(plan.steps[0]).toEqual(
      expect.objectContaining({
        tool: 'mcp.member.getUserServiceCardAssets',
      }),
    );
  });

  it('expands query in second round when previous observations exist', async () => {
    const plan = await createService().plan({
      query: '李先生是干什么的？',
      previousObservations: [
        {
          round: 1,
          tool: 'keyword_search',
          query: '李先生',
          reason: '测试',
          hitCount: 0,
          topDocuments: [],
        },
      ],
    });

    expect(plan.round).toBe(2);
    expect(plan.steps[0].query).toContain('工作');
  });

  it('uses LLM planner output when enabled and JSON is valid', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'graph_search',
          query: '李先生 职业 关系',
          subQuestion: '李先生和公司之间是什么关系',
          expectedEvidence: '图谱关系证据',
          dependsOn: [1],
          reason: '需要从图谱补充实体关系',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({ query: '李先生和公司有什么关系？' });

    expect(plan.steps).toEqual([
      {
        tool: 'graph_search',
        query: '李先生 职业 关系',
        subQuestion: '李先生和公司之间是什么关系',
        expectedEvidence: '图谱关系证据',
        dependsOn: [1],
        reason: '需要从图谱补充实体关系',
      },
    ]);
  });

  it('uses the highest-ranked identity capability instead of an ambiguous LLM MCP choice', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'mcp.member.getVipStatus',
          query: '69531891632144 这个用户的储值余额有多少？',
          arguments: { userId: '69531891632144' },
          reason: 'LLM 推测为会员查询',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query: '69531891632144 这个用户的储值余额有多少？',
      mcpTools: [
        {
          alias: 'mcp.member.getStoredValueBalance',
          name: 'getStoredValueBalance',
          description: 'Get the current stored value balance for a user.',
          serviceSlug: 'member',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          selectionScore: 24,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
        {
          alias: 'mcp.member.getVipStatus',
          name: 'getVipStatus',
          description: 'Get the current VIP status for a user.',
          serviceSlug: 'member',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          selectionScore: 5,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.member.getStoredValueBalance',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
    expect(
      plan.steps.some((step) => step.tool === 'mcp.member.getVipStatus'),
    ).toBe(false);
  });

  it('overrides empty LLM arguments with the extracted identity parameter for the same tool', async () => {
    mockStructuredOutput({
      steps: [
        {
          tool: 'mcp.member.getStoredValueBalance',
          query: '69531891632144 这个用户的储值余额有多少？',
          arguments: {},
          reason: '查询储值余额',
        },
      ],
    });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({
      query: '69531891632144 这个用户的储值余额有多少？',
      mcpTools: [
        {
          alias: 'mcp.member.getStoredValueBalance',
          name: 'getStoredValueBalance',
          description: 'Get the current stored value balance for a user.',
          serviceSlug: 'member',
          riskLevel: 'read_only',
          maxOutputChars: 12000,
          timeoutMs: 8000,
          maxCallsPerAsk: 1,
          inputSchema: {
            type: 'object',
            properties: { userId: { type: 'string' } },
            required: ['userId'],
            additionalProperties: false,
          },
        },
      ],
    });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tool: 'mcp.member.getStoredValueBalance',
          arguments: { userId: '69531891632144' },
        }),
      ]),
    );
  });

  it('falls back to rule planner when LLM output is invalid', async () => {
    mockStructuredOutput({ steps: [] });

    const plan = await createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
    }).plan({ query: '李先生是干什么的？' });

    expect(plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tool: 'keyword_search', query: '李先生' }),
      ]),
    );
  });

  it('opens circuit and avoids repeated LLM planner calls after failures', async () => {
    const withStructuredOutput = mockStructuredOutputError(
      new Error('network down'),
    );
    const service = createService({
      plannerLlmEnabled: true,
      apiKey: 'test-key',
      llmCircuitBreakerFailures: 1,
      llmCircuitBreakerCooldownMs: 60000,
    });

    await service.plan({ query: '李先生是干什么的？' });
    await service.plan({ query: '李先生是干什么的？' });

    expect(withStructuredOutput).toHaveBeenCalledTimes(1);
  });
});

function mockStructuredOutput(value: Record<string, unknown>) {
  return jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValue(RunnableLambda.from(async () => value) as never);
}

function mockStructuredOutputError(error: Error) {
  return jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValue(
      RunnableLambda.from(async () => {
        throw error;
      }) as never,
    );
}
