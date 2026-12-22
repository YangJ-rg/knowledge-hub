import { RetrievalService } from './retrieval.service';
import { RrfRankerService } from './rrf-ranker.service';

describe('RetrievalService', () => {
  const langfuse = {
    span: jest.fn((_name, _attributes, fn) => fn()),
  };

  it.each(['keyword', 'semantic'] as const)(
    'uses only %s when another task needs the last call',
    async (strategy) => {
      const hybrid = {
        retrieve: jest.fn(),
        retrieveKeyword: jest.fn(async () => []),
        retrieveSemantic: jest.fn(async () => []),
      };
      const graph = { retrieve: jest.fn() };
      const service = new RetrievalService(
        { route: () => 'hybridThenGraph' } as never,
        hybrid as never,
        graph as never,
        new RrfRankerService(),
        {
          isEnabled: false,
          rerankWithMetadata: async () => ({ candidates: [] }),
        } as never,
        {} as never,
        langfuse as never,
      );
      const budget = { toolCalls: 4, maxToolCalls: 6, mcpCalls: 0 };
      const release = jest.fn();
      const onBudgetChange = jest.fn(async () => {});
      await service.search(
        { query: 'q' },
        {
          budget,
          allowance: { initial: 1, remaining: () => 1, release },
          onBudgetChange,
          documentPlan: {
            complexity: 'simple',
            entities: ['q'],
            requiredFacts: ['q'],
            strategies: [strategy],
          },
        },
      );
      expect(hybrid.retrieveKeyword).toHaveBeenCalledTimes(
        strategy === 'keyword' ? 1 : 0,
      );
      expect(hybrid.retrieveSemantic).toHaveBeenCalledTimes(
        strategy === 'semantic' ? 1 : 0,
      );
      expect(hybrid.retrieve).not.toHaveBeenCalled();
      expect(graph.retrieve).not.toHaveBeenCalled();
      expect(budget.toolCalls).toBe(5);
      expect(release).toHaveBeenCalledTimes(1);
      expect(onBudgetChange).toHaveBeenCalledTimes(1);
    },
  );

  it('deduplicates hybrid vector and BM25 hits through RRF', async () => {
    const service = new RetrievalService(
      { route: jest.fn().mockReturnValue('hybridOnly') } as never,
      {
        retrieve: jest.fn().mockResolvedValue({
          vector: [
            {
              id: 'chunk-1',
              chunkId: 'chunk-1',
              documentId: 'doc-1',
              documentTitle: '员工考勤表',
              content: '张三 8 月考勤正常',
              source: 'vector',
              rank: 1,
            },
          ],
          bm25: [
            {
              id: 'chunk-1',
              chunkId: 'chunk-1',
              documentId: 'doc-1',
              documentTitle: '员工考勤表',
              content: '张三 8 月考勤正常',
              source: 'bm25',
              rank: 1,
            },
          ],
        }),
      } as never,
      { retrieve: jest.fn() } as never,
      new RrfRankerService(),
      {
        isEnabled: false,
        rerankWithMetadata: jest.fn(async (_query, candidates) => ({
          candidates,
          enabled: false,
          applied: false,
          cacheHit: false,
          rerankedCount: 0,
          latencyMs: 0,
          fallbackReason: 'disabled',
        })),
      } as never,
      { retrieve: jest.fn() } as never,
      langfuse as never,
    );

    const result = await service.search({
      query: '张三 考勤',
      mode: 'hybrid',
      topK: 10,
    });

    expect(result.pipeline.vectorHits).toBe(1);
    expect(result.pipeline.bm25Hits).toBe(1);
    expect(result.pipeline.rrfCandidates).toBe(1);
    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toEqual(
      expect.objectContaining({
        chunkId: 'chunk-1',
        sourceTypes: ['vector', 'bm25'],
        finalScore: expect.any(Number),
      }),
    );
  });

  it('uses agentic retrieval when plan is agentic', async () => {
    const agenticRetrieval = {
      retrieve: jest.fn().mockResolvedValue({
        vector: [
          {
            id: 'chunk-1',
            chunkId: 'chunk-1',
            documentId: 'doc-1',
            documentTitle: '李先生_28岁_76761',
            content: '李先生从事产品运营工作。',
            source: 'vector',
            rank: 1,
          },
        ],
        bm25: [],
        graph: [],
        rounds: [
          {
            round: 1,
            steps: [
              {
                round: 1,
                tool: 'semantic_search',
                query: '李先生是干什么的？',
                reason: '语义检索',
                hitCount: 1,
                topDocuments: ['李先生_28岁_76761'],
                topSnippet: '李先生从事产品运营工作。',
                error: null,
              },
            ],
            sufficient: true,
            reason: '已有足够数量的非空候选片段',
          },
        ],
      }),
    };
    const service = new RetrievalService(
      { route: jest.fn().mockReturnValue('agentic') } as never,
      { retrieve: jest.fn() } as never,
      { retrieve: jest.fn() } as never,
      new RrfRankerService(),
      {
        isEnabled: false,
        rerankWithMetadata: jest.fn(async (_query, candidates) => ({
          candidates,
          enabled: false,
          applied: false,
          cacheHit: false,
          rerankedCount: 0,
          latencyMs: 0,
          fallbackReason: 'disabled',
        })),
      } as never,
      agenticRetrieval as never,
      langfuse as never,
    );

    const result = await service.search({
      query: '李先生是干什么的？',
      mode: 'agentic',
      topK: 5,
    });

    expect(agenticRetrieval.retrieve).toHaveBeenCalledWith(
      '李先生是干什么的？',
      expect.objectContaining({
        topK: 5,
        recallK: 40,
        vectorRecallK: 40,
        bm25RecallK: 40,
        graphRecallK: 20,
      }),
    );
    expect(result.plan).toBe('agentic');
    expect(result.agent?.rounds).toHaveLength(1);
    expect(result.results[0]).toEqual(
      expect.objectContaining({
        chunkId: 'chunk-1',
        finalScore: expect.any(Number),
      }),
    );
  });
});
