import { RETRIEVAL_CONFIG_NAMESPACE } from '../../config/retrieval.config';
import { AgenticRetrievalService } from './agentic-retrieval.service';

describe('AgenticRetrievalService', () => {
  const createConfigService = (maxRounds = 2) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              agentic: {
                maxRounds,
              },
            }
          : undefined,
      ),
    }) as never;

  it('skips planning and preserves tool budget when no MCP tool matches', async () => {
    const plan = jest.fn();
    const service = new AgenticRetrievalService(
      { plan } as never, {} as never, {} as never, {} as never, createConfigService(),
    );
    const budget = { toolCalls: 0, mcpCalls: 0, maxToolCalls: 6 };
    const result = await service.retrieve('办理流程是什么？', {
      toolScope: 'mcp', mcpTools: [], topK: 3, recallK: 5, budget,
    });
    expect(result.rounds[0]).toMatchObject({ steps: [], sufficient: false });
    expect(plan).not.toHaveBeenCalled();
    expect(budget.toolCalls).toBe(0);
  });

  it('only supplements the missing person within the shared budget', async () => {
    const plan = jest.fn(async ({query}) => ({
      steps:['keyword_search','semantic_search','graph_search'].map(tool => ({tool, query, reason:query})),
    }));
    const execute = jest.fn(async step => ({
      vector:[], bm25:[], graph:[], observation:{...step, hitCount:1, topDocuments:[],source:'internal'},
    }));
    const judge = jest.fn(async ({query}) => ({sufficient:query.startsWith('唐帅'),reason:'test'}));
    const service = new AgenticRetrievalService({plan} as never, {execute} as never,
      {judge} as never, {rank:()=>[]} as never, createConfigService());
    const budget = {toolCalls:0,mcpCalls:0,maxToolCalls:6};
    const options = {topK:5,recallK:20,sharedRecalls:new Map(),budget,documentCount:2,toolScope:'internal' as const};
    await Promise.all(['唐帅做什么工作','杨家做什么工作'].map(q=>service.retrieve(q,options)));
    expect(plan).toHaveBeenCalledTimes(2);
    expect(budget.toolCalls).toBe(5);
    expect(execute.mock.calls.filter(([step]) => step.tool==='graph_search').map(([step])=>step.query)).toEqual(['杨家做什么工作']);
  });

  it('shares three recalls across concurrent intents while judging each question independently', async () => {
    const tools = ['keyword_search', 'semantic_search', 'graph_search'];
    const plan = jest.fn(async ({query}) => ({
      steps: tools.map(tool => ({tool, query:'同一人物', reason:query, subQuestion:query})),
    }));
    const execute = jest.fn(async step => ({
      vector:[], bm25:[], graph:[], observation:{...step, hitCount:0, topDocuments:[]},
    }));
    const judge = jest.fn(async () => ({sufficient:true, reason:'ok'}));
    const service = new AgenticRetrievalService({plan} as never, {execute} as never,
      {judge} as never, {rank:()=>[]} as never, createConfigService());
    const budget = {toolCalls:0, mcpCalls:0, maxToolCalls:3};
    const onBudgetChange = jest.fn(async () => {});
    const options = {topK:5, recallK:20, sharedRecalls:new Map(), budget, onBudgetChange};
    const results = await Promise.all(['公司','职责'].map(q=>service.retrieve(q,options)));
    expect(execute).toHaveBeenCalledTimes(3);
    expect(onBudgetChange).toHaveBeenCalledTimes(1);
    expect(budget.toolCalls).toBe(3);
    expect(judge).toHaveBeenCalledTimes(2);
    expect(results.map(r=>r.rounds[0].steps.map(s=>s.subQuestion))).toEqual([
      ['公司','公司','公司'],['职责','职责','职责'],
    ]);
    await service.retrieve('职责',{...options, budget:undefined,documentIds:['doc']});
    expect(execute).toHaveBeenCalledTimes(6);
    await service.retrieve('职责',{...options, budget:undefined,sharedRecalls:new Map()});
    expect(execute).toHaveBeenCalledTimes(9);
  });

  it('stops after the first round when judge says sufficient', async () => {
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'keyword_search',
              query: '李先生',
              reason: '人名精确检索',
            },
          ],
        }),
      } as never,
      {
        execute: jest.fn().mockResolvedValue({
          vector: [],
          bm25: [
            {
              id: 'chunk-1',
              chunkId: 'chunk-1',
              documentId: 'doc-1',
              documentTitle: '李先生_28岁_76761',
              content: '李先生从事产品运营工作。',
              source: 'bm25',
              rank: 1,
            },
          ],
          graph: [],
          observation: {
            round: 1,
            tool: 'keyword_search',
            query: '李先生',
            reason: '人名精确检索',
            hitCount: 1,
            topDocuments: ['李先生_28岁_76761'],
          },
        }),
      } as never,
      {
        judge: jest.fn().mockResolvedValue({
          sufficient: true,
          reason: '已有足够数量的非空候选片段',
        }),
      } as never,
      {
        rank: jest.fn((lists) => lists.flat()),
      } as never,
      createConfigService(),
    );

    const result = await service.retrieve('李先生是干什么的？', {
      topK: 5,
      recallK: 20,
    });

    expect(result.bm25).toHaveLength(1);
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0].sufficient).toBe(true);
  });

  it('uses configured max rounds when judge keeps asking for more retrieval', async () => {
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'semantic_search',
              query: '未知问题',
              reason: '语义召回',
            },
          ],
        }),
      } as never,
      {
        execute: jest.fn().mockResolvedValue({
          vector: [],
          bm25: [],
          graph: [],
          observation: {
            round: 1,
            tool: 'semantic_search',
            query: '未知问题',
            reason: '语义召回',
            hitCount: 0,
            topDocuments: [],
          },
        }),
      } as never,
      {
        judge: jest.fn().mockResolvedValue({
          sufficient: false,
          reason: '继续检索',
        }),
      } as never,
      {
        rank: jest.fn((lists) => lists.flat()),
      } as never,
      createConfigService(3),
    );

    const result = await service.retrieve('未知问题', {
      topK: 5,
      recallK: 20,
    });

    expect(result.rounds).toHaveLength(3);
  });

  it('starts tools in the same round concurrently', async () => {
    let resolveFirst:
      | ((value: {
          vector: never[];
          bm25: never[];
          graph: never[];
          observation: {
            round: number;
            tool: 'keyword_search';
            query: string;
            reason: string;
            hitCount: number;
            topDocuments: never[];
          };
        }) => void)
      | undefined;
    const started: string[] = [];
    const executor = {
      execute: jest.fn((step) => {
        started.push(step.tool);
        if (step.tool === 'keyword_search') {
          return new Promise((resolve) => {
            resolveFirst = resolve;
          });
        }

        return Promise.resolve({
          vector: [],
          bm25: [],
          graph: [],
          observation: {
            round: 1,
            tool: step.tool,
            query: step.query,
            reason: step.reason,
            hitCount: 0,
            topDocuments: [],
          },
        });
      }),
    };
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'keyword_search',
              query: '李先生',
              reason: '关键词检索',
            },
            {
              tool: 'semantic_search',
              query: '李先生是干什么的？',
              reason: '语义检索',
            },
          ],
        }),
      } as never,
      executor as never,
      {
        judge: jest.fn().mockResolvedValue({
          sufficient: true,
          reason: '停止',
        }),
      } as never,
      {
        rank: jest.fn((lists) => lists.flat()),
      } as never,
      createConfigService(),
    );

    const pending = service.retrieve('李先生是干什么的？', {
      topK: 5,
      recallK: 20,
    });
    await Promise.resolve();

    expect(started).toEqual(['keyword_search', 'semantic_search']);
    resolveFirst?.({
      vector: [],
      bm25: [],
      graph: [],
      observation: {
        round: 1,
        tool: 'keyword_search',
        query: '李先生',
        reason: '关键词检索',
        hitCount: 0,
        topDocuments: [],
      },
    });
    const result = await pending;

    expect(result.rounds).toHaveLength(1);
  });

  it('emits MCP lifecycle details when an authorized tool executes', async () => {
    const events: unknown[] = [];
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'mcp.vip.getVipBenefits',
              query: 'VIP 查询',
              reason: '查询会员',
              kind: 'mcp',
              arguments: { userId: '12345678' },
            },
          ],
        }),
      } as never,
      {
        execute: jest.fn().mockResolvedValue({
          vector: [],
          bm25: [],
          graph: [],
          mcpEvidence: [],
          observation: {
            round: 1,
            tool: 'mcp.vip.getVipBenefits',
            query: 'VIP 查询',
            reason: '查询会员',
            source: 'mcp',
            hitCount: 0,
            topDocuments: [],
            error: null,
            arguments: { userId: '12345678' },
            output: '{"vip":true}',
          },
        }),
      } as never,
      {
        judge: jest
          .fn()
          .mockResolvedValue({ sufficient: true, reason: '完成' }),
      } as never,
      { rank: jest.fn().mockReturnValue([]) } as never,
      createConfigService(),
      {
        maxToolCallsPerAsk: 2,
        listAvailableTools: jest.fn().mockResolvedValue([
          {
            alias: 'mcp.vip.getVipBenefits',
            name: 'getVipBenefits',
            serviceSlug: 'vip',
            maxCallsPerAsk: 1,
          },
        ]),
      } as never,
    );

    await service.retrieve('12345678 这个用户是不是 VIP', {
      topK: 5,
      recallK: 20,
      onMcpToolCall: (event) => events.push(event),
    });

    expect(events).toEqual([
      {
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'started',
        arguments: { userId: '12345678' },
      },
      {
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'completed',
        arguments: { userId: '12345678' },
        output: '{"vip":true}',
        error: null,
      },
    ]);
  });

  it('emits MCP arguments and reason when tool execution fails', async () => {
    const events: unknown[] = [];
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'mcp.vip.getVipBenefits',
              query: 'VIP 查询',
              reason: '查询会员',
              kind: 'mcp',
              arguments: { userId: '12345678' },
            },
          ],
        }),
      } as never,
      {
        execute: jest.fn().mockResolvedValue({
          vector: [],
          bm25: [],
          graph: [],
          mcpEvidence: [],
          observation: {
            round: 1,
            tool: 'mcp.vip.getVipBenefits',
            query: 'VIP 查询',
            reason: '查询会员',
            source: 'mcp',
            hitCount: 0,
            topDocuments: [],
            error: '远端调用失败',
          },
        }),
      } as never,
      {
        judge: jest
          .fn()
          .mockResolvedValue({ sufficient: true, reason: '完成' }),
      } as never,
      { rank: jest.fn().mockReturnValue([]) } as never,
      createConfigService(),
      {
        maxToolCallsPerAsk: 2,
        listAvailableTools: jest.fn().mockResolvedValue([
          {
            alias: 'mcp.vip.getVipBenefits',
            name: 'getVipBenefits',
            serviceSlug: 'vip',
            maxCallsPerAsk: 1,
          },
        ]),
      } as never,
    );

    await service.retrieve('12345678 这个用户是不是 VIP', {
      topK: 5,
      recallK: 20,
      onMcpToolCall: (event) => events.push(event),
    });

    expect(events).toEqual([
      {
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'started',
        arguments: { userId: '12345678' },
      },
      {
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'failed',
        arguments: { userId: '12345678' },
        output: null,
        error: '远端调用失败',
      },
    ]);
  });

  it('executes only the highest-ranked MCP when a planner returns multiple MCP steps', async () => {
    const execute = jest
      .fn()
      .mockImplementation(async (step: { tool: string }) => ({
        vector: [],
        bm25: [],
        graph: [],
        mcpEvidence: [],
        observation: {
          round: 1,
          tool: step.tool,
          query: '用户权益有哪些',
          reason: '测试',
          source: 'mcp',
          hitCount: 0,
          topDocuments: [],
        },
      }));
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'mcp.member.getVipBenefits',
              query: '用户权益有哪些',
              reason: 'VIP',
              kind: 'mcp',
              arguments: { userId: '69531891632144' },
            },
            {
              tool: 'mcp.member.getUserServiceCardAssets',
              query: '用户权益有哪些',
              reason: '服务卡',
              kind: 'mcp',
              arguments: { userId: '69531891632144' },
            },
          ],
        }),
      } as never,
      { execute } as never,
      {
        judge: jest.fn().mockResolvedValue({
          sufficient: false,
          reason: '继续',
        }),
      } as never,
      { rank: jest.fn().mockReturnValue([]) } as never,
      createConfigService(),
      {
        maxToolCallsPerAsk: 2,
        listAvailableTools: jest.fn().mockResolvedValue([
          {
            alias: 'mcp.member.getVipBenefits',
            name: 'getVipBenefits',
            serviceSlug: 'member',
            selectionScore: 16,
            maxCallsPerAsk: 1,
          },
          {
            alias: 'mcp.member.getUserServiceCardAssets',
            name: 'getUserServiceCardAssets',
            serviceSlug: 'member',
            selectionScore: 32,
            maxCallsPerAsk: 1,
          },
        ]),
      } as never,
    );

    const result = await service.retrieve('用户权益有哪些', {
      topK: 5,
      recallK: 20,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.rounds).toHaveLength(2);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        tool: 'mcp.member.getUserServiceCardAssets',
      }),
      1,
      expect.any(Object),
    );
  });

  it('does not execute the same MCP tool and equivalent arguments twice across rounds', async () => {
    const execute = jest.fn().mockResolvedValue({
      vector: [],
      bm25: [],
      graph: [],
      mcpEvidence: [],
      observation: {
        round: 1,
        tool: 'mcp.wallet.getStoredValueBalance',
        query: '查询储值余额',
        reason: '查询余额',
        source: 'mcp',
        hitCount: 0,
        topDocuments: [],
        error: null,
      },
    });
    const service = new AgenticRetrievalService(
      {
        plan: jest.fn().mockResolvedValue({
          round: 1,
          steps: [
            {
              tool: 'mcp.wallet.getStoredValueBalance',
              query: '查询储值余额',
              reason: '查询余额',
              kind: 'mcp',
              arguments: { userId: '69531891632144', extra: ' value ' },
            },
          ],
        }),
      } as never,
      { execute } as never,
      {
        judge: jest
          .fn()
          .mockResolvedValue({ sufficient: false, reason: '继续' }),
      } as never,
      { rank: jest.fn().mockReturnValue([]) } as never,
      createConfigService(),
      {
        maxToolCallsPerAsk: 2,
        listAvailableTools: jest.fn().mockResolvedValue([
          {
            alias: 'mcp.wallet.getStoredValueBalance',
            name: 'getStoredValueBalance',
            serviceSlug: 'wallet',
            maxCallsPerAsk: 2,
          },
        ]),
      } as never,
    );

    const result = await service.retrieve(
      '69531891632144 这个用户的储值余额有多少',
      {
        topK: 5,
        recallK: 20,
      },
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.rounds).toHaveLength(2);
    expect(result.rounds[1].reason).toBe(
      'Planner 仅返回了已经执行过的重复工具调用',
    );
  });
});
