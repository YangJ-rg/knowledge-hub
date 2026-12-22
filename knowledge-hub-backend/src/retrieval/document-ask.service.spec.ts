import { DocumentAskService } from './document-ask.service';

describe('DocumentAskService', () => {
  const langfuse = {
    trace: jest.fn((_name, _attributes, fn) => fn()),
    span: jest.fn((_name, _attributes, fn) => fn()),
    update: jest.fn(),
    scoreActiveTrace: jest.fn(),
    activeTraceId: 'trace-123',
    toTraceUserId: jest.fn((userId?: string) => userId && `hashed-${userId}`),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const createService = () => {
    const retrievalService = {
      search: jest.fn().mockResolvedValue({
        query: '张三迟到规则是什么？',
        mode: 'auto',
        plan: 'hybridThenGraph',
        pipeline: {
          vectorHits: 1,
          bm25Hits: 1,
          graphHits: 1,
          rrfCandidates: 1,
          reranked: 1,
          returned: 1,
          crossEncoderEnabled: true,
        },
        agent: {
          rounds: [
            {
              round: 1,
              steps: [
                {
                  round: 1,
                  tool: 'semantic_search',
                  query: '张三迟到规则是什么？',
                  reason: '语义检索',
                  subQuestion: '查找迟到规则',
                  expectedEvidence: '制度条款',
                  dependsOn: null,
                  hitCount: 1,
                  topDocuments: ['考勤制度'],
                  topSnippet: '迟到超过 30 分钟需要提交补卡说明。',
                  error: null,
                },
              ],
              sufficient: true,
              reason: '已有足够证据',
            },
          ],
        },
        results: [
          {
            id: 'chunk-1',
            chunkId: 'chunk-1',
            documentId: 'doc-1',
            documentTitle: '考勤制度',
            content: '迟到超过 30 分钟需要提交补卡说明。',
            source: 'vector',
            sourceTypes: ['vector', 'bm25'],
            rank: 1,
            finalScore: 0.9,
          },
        ],
      }),
    };
    const contextBuilder = {
      build: jest.fn().mockReturnValue({
        insufficient: false,
        contextText:
          '[1]\n文档：考勤制度\n证据：迟到超过 30 分钟需要提交补卡说明。',
        citations: [
          {
            index: 1,
            documentId: 'doc-1',
            documentTitle: '考勤制度',
            chunkId: 'chunk-1',
            content: '迟到超过 30 分钟需要提交补卡说明。',
          },
        ],
      }),
    };
    const answerGeneration = {
      isEnabled: true,
      modelName: 'qwen-plus',
      generate: jest
        .fn()
        .mockResolvedValue('迟到超过 30 分钟需要提交补卡说明。[1]'),
      generateDetailed: jest.fn().mockResolvedValue({
        text: '迟到超过 30 分钟需要提交补卡说明。[1]',
        telemetry: {
          model: 'qwen-plus',
          usageDetails: { input: 20, output: 12, total: 32 },
          finishReason: 'stop',
          fallback: false,
        },
      }),
      generateStream: jest.fn(async function* () {
        yield { type: 'delta' as const, text: '迟到超过 30 分钟' };
        yield { type: 'delta' as const, text: '需要提交补卡说明。[1]' };
        yield {
          type: 'final' as const,
          text: '迟到超过 30 分钟需要提交补卡说明。[1]',
          telemetry: {
            model: 'qwen-plus',
            usageDetails: { input: 20, output: 12, total: 32 },
            fallback: false,
          },
        };
      }),
      generateGeneral: jest.fn().mockResolvedValue('你好，我在。'),
      generateGeneralDetailed: jest.fn().mockResolvedValue({
        text: '你好，我在。',
        telemetry: { model: 'qwen-plus', fallback: false },
      }),
      generateGeneralStream: jest.fn(async function* () {
        yield { type: 'delta' as const, text: '你好，我在。' };
        yield {
          type: 'final' as const,
          text: '你好，我在。',
          telemetry: { model: 'qwen-plus', fallback: false },
        };
      }),
    };
    const queryIntent = {
      judge: jest.fn(async (query: string): Promise<any> => ({
        needsRetrieval: query !== '你好',
        reason: query === '你好' ? 'conversational' : 'knowledge_required',
      })),
    };
    const memoryService = {
      retrieveForQuery: jest.fn().mockResolvedValue([]),
      formatForPrompt: jest.fn().mockReturnValue(''),
    };
    const conversationContext = {
      prepareForTurn: jest.fn(
        (
          _sessionId: string | undefined,
          query: string,
          _lifecycle?: {
            onCompressionStatus?: (status: {
              phase: string;
              reason: string;
            }) => void;
          },
        ) =>
          Promise.resolve({
            text: '',
            standaloneQuery: query,
            stats: {
              enabled: false,
              snapshotVersion: 0,
              coveredThroughSequence: 0,
              recentMessageCount: 0,
              estimatedTokens: 0,
              budgetTokens: 20480,
              compacted: false,
              truncated: false,
              queryRewritten: false,
            },
          }),
      ),
    };
    const shortTermMemory = {
      retrieveForQuery: jest.fn().mockResolvedValue([]),
      formatForPrompt: jest.fn().mockReturnValue(''),
    };

    const service = new DocumentAskService(
      retrievalService as never,
      contextBuilder as never,
      answerGeneration as never,
      queryIntent as never,
      memoryService as never,
      langfuse as never,
      conversationContext as never,
      shortTermMemory as never,
    );

    return {
      service,
      retrievalService,
      contextBuilder,
      answerGeneration,
      queryIntent,
      memoryService,
      conversationContext,
      shortTermMemory,
      langfuse,
    };
  };

  it.each(['stream', 'json'].flatMap(channel => [
    [channel, '证券从业的官网报名入口是什么？', '证券从业', '官网报名入口'],
    [channel, '证券从业报名需要注意什么?', '证券从业报名', '需要注意什么'],
    [channel, '异地就医备案要注意什么？', '异地就医备案', '要注意什么'],
  ]))(
    'routes %s question %s to internal retrieval',
    async (channel, query, entity, fact) => {
      const { service, retrievalService, queryIntent } = createService();
      const multiIntent = { parsePlan: jest.fn(), tryRun: jest.fn() };
      Object.assign(service, { multiIntent });
      if (channel === 'stream') {
        jest.spyOn(service as never, 'loadAiSdk').mockResolvedValue({
          createUIMessageStream: ({ execute }) =>
            execute({ writer: { write: jest.fn() } }),
          pipeUIMessageStreamToResponse: ({ stream }) => stream,
        } as never);
        await service.pipeAskUiMessageStream({ query }, {} as never);
      } else {
        await service.ask({ query });
      }
      expect(multiIntent.parsePlan).not.toHaveBeenCalled();
      expect(multiIntent.tryRun).not.toHaveBeenCalled();
      expect(queryIntent.judge).toHaveBeenCalledWith(query, true);
      expect(retrievalService.search).toHaveBeenCalledWith(
        expect.objectContaining({ query }),
        expect.objectContaining({
          toolScope: 'internal',
          documentPlan: {
            complexity: 'simple',
            entities: [entity],
            requiredFacts: [fact],
            strategies: ['keyword', 'semantic'],
          },
        }),
      );
    },
  );

  it('runs retrieval, builds context, and returns generated answer with citations', async () => {
    const { service } = createService();

    const result = await service.ask({
      query: '张三迟到规则是什么？',
      mode: 'auto',
      topK: 5,
      maxCitations: 3,
    });

    expect(result.answer).toContain('[1]');
    expect(result.citations).toHaveLength(1);
    expect(result.confidence).toBe('medium');
    expect(result.retrieval.plan).toBe('hybridThenGraph');
    expect(result.retrieval.agent?.rounds[0].steps[0]).toEqual(
      expect.objectContaining({
        tool: 'semantic_search',
        subQuestion: '查找迟到规则',
      }),
    );
    expect(result.llm).toEqual({
      enabled: true,
      model: 'qwen-plus',
      fallback: false,
      finishReason: 'stop',
      usage: { input: 20, output: 12, total: 32 },
      prompt: { name: 'rag-answer', version: 1 },
    });
    expect(result.observability?.traceId).toBe('trace-123');
  });

  it('uses rewritten query for retrieval but original query for citation context', async () => {
    const { service, retrievalService, contextBuilder, queryIntent } =
      createService();
    queryIntent.judge.mockResolvedValueOnce({
      needsRetrieval: true,
      reason: 'knowledge_lookup',
      rewrittenQuery: '李先生 工作 职责 身份',
    });
    retrievalService.search.mockResolvedValueOnce({
      query: '李先生 工作 职责 身份',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 2,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 2,
        reranked: 2,
        returned: 2,
        crossEncoderEnabled: false,
      },
      results: [],
    });

    await service.ask({
      query: '李先生是干什么的？',
      mode: 'auto',
    });

    expect(retrievalService.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: '李先生 工作 职责 身份',
      }),
    );
    expect(contextBuilder.build).toHaveBeenCalledWith(
      expect.objectContaining({
        query: '李先生是干什么的？',
      }),
      expect.any(Object),
    );
  });

  it('passes relevant user memory context into answer generation', async () => {
    const { service, answerGeneration, memoryService } = createService();
    memoryService.retrieveForQuery.mockResolvedValueOnce([
      {
        memory: {
          memoryType: 'preference',
          content: '用户希望回答尽量简洁。',
        },
        score: 3,
        matchedTerms: ['简洁'],
      },
    ]);
    memoryService.formatForPrompt.mockReturnValueOnce(
      '用户长期记忆：\n1. 类型：preference；内容：用户希望回答尽量简洁。',
    );

    await service.ask({
      query: '张三迟到规则是什么？',
      userId: '10001',
      mode: 'auto',
    });

    expect(memoryService.retrieveForQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '10001',
        query: '张三迟到规则是什么？',
      }),
    );
    expect(answerGeneration.generateDetailed).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Object),
      expect.objectContaining({
        memoryContext: expect.stringContaining('用户希望回答尽量简洁'),
      }),
    );
  });

  it('clears citations when generated answer says evidence is insufficient', async () => {
    const { service, answerGeneration } = createService();
    answerGeneration.generateDetailed.mockResolvedValueOnce({
      text: '当前知识库证据不足。提供的材料中未包含唐帅的出生年份或年龄信息。',
      telemetry: {
        model: 'qwen-plus',
        fallback: true,
        fallbackReason: 'insufficient_evidence',
      },
    });

    const result = await service.ask({
      query: '唐帅多大了？',
      mode: 'auto',
      topK: 5,
      maxCitations: 3,
    });

    expect(result.insufficientEvidence).toBe(true);
    expect(result.confidence).toBe('low');
    expect(result.citations).toHaveLength(0);
  });

  it('answers conversational questions without retrieval', async () => {
    const { service, retrievalService, contextBuilder, answerGeneration } =
      createService();

    const result = await service.ask({
      query: '你好',
      mode: 'auto',
    });

    expect(retrievalService.search).not.toHaveBeenCalled();
    expect(contextBuilder.build).not.toHaveBeenCalled();
    expect(answerGeneration.generateGeneralDetailed).toHaveBeenCalledWith(
      '你好',
      {
        memoryContext: '',
      },
    );
    expect(result.answer).toBe('你好，我在。');
    expect(result.citations).toHaveLength(0);
    expect(result.insufficientEvidence).toBe(false);
    expect(result.retrieval.plan).toBe('direct');
    expect(langfuse.scoreActiveTrace).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'quality.citation_presence',
          value: 'not_applicable',
        }),
        expect.objectContaining({
          name: 'quality.citation_index_validity',
          value: 'not_applicable',
        }),
      ]),
    );
  });

  it('marks citation validity as failed for phantom citations in a refusal', async () => {
    const { service, answerGeneration } = createService();
    answerGeneration.generateDetailed.mockResolvedValueOnce({
      text: '当前知识库证据不足。参考：[1] [2]',
      telemetry: { model: 'qwen-plus', fallback: false },
    });

    const result = await service.ask({
      query: '迟到规则是什么？',
      mode: 'auto',
    });

    expect(result.insufficientEvidence).toBe(true);
    expect(result.citations).toHaveLength(0);
    expect(langfuse.scoreActiveTrace).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'quality.citation_index_validity',
          value: 'fail',
        }),
      ]),
    );
  });

  it('pipes ask progress as AI SDK UI message stream chunks', async () => {
    const {
      service,
      conversationContext,
      queryIntent,
      retrievalService,
      answerGeneration,
      shortTermMemory,
    } = createService();
    shortTermMemory.retrieveForQuery.mockResolvedValueOnce([
      {
        memory: {
          key: 'entity.current_branch',
          type: 'entity',
          content: '当前正在比较深圳分公司',
        },
        score: 0.9,
        matchedTerms: ['深圳'],
      },
    ]);
    shortTermMemory.formatForPrompt.mockReturnValueOnce(
      '1. [entity] 当前正在比较深圳分公司',
    );
    conversationContext.prepareForTurn.mockImplementationOnce(
      (_sessionId, _query, lifecycle) => {
        return Promise.resolve({
          text: '最近对话原文：\n用户：广州的标准是什么？',
          standaloneQuery: '深圳分公司的考勤迟到规则是什么？',
          stats: {
            enabled: true,
            snapshotVersion: 1,
            coveredThroughSequence: 4,
            recentMessageCount: 2,
            estimatedTokens: 120,
            budgetTokens: 20480,
            compacted: false,
            truncated: false,
            queryRewritten: true,
          },
        });
      },
    );
    const compactForPrompt = jest.fn(async (_session, _target, lifecycle) => {
      lifecycle.onCompressionStatus({
        phase: 'started',
        reason: 'prompt_budget',
      });
      lifecycle.onCompressionStatus({
        phase: 'completed',
        reason: 'prompt_budget',
      });
      return '摘要';
    });
    Object.assign(conversationContext, { compactForPrompt });
    answerGeneration.generateStream.mockImplementationOnce(async function* (
      _query: unknown,
      _context: unknown,
      options: { compactConversation: (target: number) => Promise<string> },
    ) {
      await options.compactConversation(600);
      yield { type: 'delta' as const, text: '迟到超过 30 分钟' };
      yield { type: 'delta' as const, text: '需要提交补卡说明。[1]' };
      yield {
        type: 'final' as const,
        text: '迟到超过 30 分钟需要提交补卡说明。[1]',
        telemetry: {
          model: 'qwen-plus',
          fallback: false,
          usageDetails: { input: 20, output: 12, total: 32 },
        },
      };
    } as never);
    const createUIMessageStream = jest.fn(({ execute }) => {
      const chunks: unknown[] = [];
      const done = Promise.resolve(
        execute({
          writer: {
            write: (chunk: unknown) => chunks.push(chunk),
            merge: jest.fn(),
            onError: undefined,
          },
        }),
      );

      return { chunks, done };
    });
    const pipeUIMessageStreamToResponse = jest.fn(async ({ stream }) => {
      await (stream as { done: Promise<void> }).done;
    });
    jest.spyOn(service as never, 'loadAiSdk').mockResolvedValue({
      createUIMessageStream,
      pipeUIMessageStreamToResponse,
    } as never);

    await service.pipeAskUiMessageStream(
      {
        query: '那深圳呢？',
        mode: 'auto',
        topK: 5,
        maxCitations: 3,
      },
      {} as never,
      {
        sessionId: 'session-1',
        onFinish: jest.fn(async () => ({ qaRecordId: 'qa-1' })),
      },
    );

    const stream = pipeUIMessageStreamToResponse.mock.calls[0][0].stream as {
      chunks: Array<{ type: string; delta?: string; data?: unknown }>;
    };

    expect(
      stream.chunks.filter((chunk) => chunk.type === 'data-status'),
    ).toHaveLength(3);
    expect(compactForPrompt).toHaveBeenCalledTimes(1);
    expect(queryIntent.judge).toHaveBeenCalledWith(
      '深圳分公司的考勤迟到规则是什么？',
    );
    expect(conversationContext.prepareForTurn).toHaveBeenCalledWith(
      'session-1',
      '那深圳呢？',
      expect.objectContaining({
        additionalQueryContext: expect.stringContaining('深圳分公司'),
      }),
    );
    expect(retrievalService.search).toHaveBeenCalledWith(
      expect.objectContaining({
        query: '深圳分公司的考勤迟到规则是什么？',
      }),
      expect.objectContaining({ onMcpToolCall: expect.any(Function) }),
    );
    expect(answerGeneration.generateStream).toHaveBeenCalledWith(
      '那深圳呢？',
      expect.any(Object),
      expect.objectContaining({
        conversationContext: expect.stringContaining('广州的标准'),
        shortTermMemoryContext: expect.stringContaining('深圳分公司'),
      }),
    );
    const retrievalChunk = stream.chunks.find(
      (chunk) => chunk.type === 'data-retrieval',
    );
    expect(retrievalChunk?.data).toEqual(
      expect.objectContaining({
        context: expect.objectContaining({
          compacted: false,
          queryRewritten: true,
        }),
      }),
    );
    expect(stream.chunks).toContainEqual(
      expect.objectContaining({ delta: '迟到超过 30 分钟' }),
    );
    const doneChunk = stream.chunks.find((chunk) => chunk.type === 'data-done');
    expect(doneChunk?.data).toEqual(
      expect.objectContaining({
        answer: '迟到超过 30 分钟需要提交补卡说明。[1]',
        observability: {
          traceId: 'trace-123',
          qaRecordId: 'qa-1',
        },
      }),
    );
    expect(
      stream.chunks
        .filter((chunk) => chunk.type === 'data-status')
        .map((chunk) => chunk.data),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ stage: 'context_compressing' }),
        expect.objectContaining({ stage: 'context_ready' }),
      ]),
    );
    const streamGenerationCall = langfuse.span.mock.calls.find(
      ([name]) => name === 'answer.generate_stream',
    );
    expect(streamGenerationCall?.[2]).toEqual(expect.any(Function));
    expect(langfuse.update).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen-plus',
        usageDetails: { input: 20, output: 12, total: 32 },
      }),
    );
  });

  it('streams conversational answers without retrieval chunks requiring evidence', async () => {
    const { service, retrievalService } = createService();
    const createUIMessageStream = jest.fn(({ execute }) => {
      const chunks: unknown[] = [];
      const done = Promise.resolve(
        execute({
          writer: {
            write: (chunk: unknown) => chunks.push(chunk),
            merge: jest.fn(),
            onError: undefined,
          },
        }),
      );

      return { chunks, done };
    });
    const pipeUIMessageStreamToResponse = jest.fn(async ({ stream }) => {
      await (stream as { done: Promise<void> }).done;
    });
    jest.spyOn(service as never, 'loadAiSdk').mockResolvedValue({
      createUIMessageStream,
      pipeUIMessageStreamToResponse,
    } as never);

    await service.pipeAskUiMessageStream(
      {
        query: '你好',
        mode: 'auto',
      },
      {} as never,
    );

    const stream = pipeUIMessageStreamToResponse.mock.calls[0][0].stream as {
      chunks: Array<{ type: string; delta?: string; data?: unknown }>;
    };

    expect(retrievalService.search).not.toHaveBeenCalled();
    expect(stream.chunks.map((chunk) => chunk.type)).toEqual([
      'start',
      'data-status',
      'data-retrieval',
      'data-citations',
      'text-start',
      'text-delta',
      'text-end',
      'data-done',
      'finish',
    ]);
    expect(stream.chunks[2].data).toEqual(
      expect.objectContaining({
        plan: 'direct',
        resultCount: 0,
      }),
    );
    expect(stream.chunks[7].data).toEqual(
      expect.objectContaining({
        answer: '你好，我在。',
        insufficientEvidence: false,
      }),
    );
  });

  it('streams the actual MCP tool name and status without its arguments or result', async () => {
    const { service, retrievalService } = createService();
    const result = await retrievalService.search.getMockImplementation()?.();
    retrievalService.search.mockImplementationOnce(async (_dto, hooks) => {
      hooks.onMcpToolCall({
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'started',
      });
      hooks.onMcpToolCall({
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'completed',
      });
      return result;
    });
    const createUIMessageStream = jest.fn(({ execute }) => {
      const chunks: unknown[] = [];
      return {
        chunks,
        done: Promise.resolve(
          execute({
            writer: { write: (chunk: unknown) => chunks.push(chunk) },
          }),
        ),
      };
    });
    const pipeUIMessageStreamToResponse = jest.fn(async ({ stream }) => {
      await stream.done;
    });
    jest.spyOn(service as never, 'loadAiSdk').mockResolvedValue({
      createUIMessageStream,
      pipeUIMessageStreamToResponse,
    } as never);

    await service.pipeAskUiMessageStream(
      { query: '12345678 是 VIP 吗？', mode: 'auto' },
      {} as never,
    );

    const stream = pipeUIMessageStreamToResponse.mock.calls[0][0].stream as {
      chunks: Array<{ type: string; data?: unknown }>;
    };
    expect(
      stream.chunks
        .filter((chunk) => chunk.type === 'data-mcp-call')
        .map((chunk) => chunk.data),
    ).toEqual([
      { id: '1-0', tool: 'getVipBenefits', service: 'vip', status: 'started' },
      {
        id: '1-0',
        tool: 'getVipBenefits',
        service: 'vip',
        status: 'completed',
      },
    ]);
    expect(
      JSON.stringify(
        stream.chunks.filter((chunk) => chunk.type === 'data-mcp-call'),
      ),
    ).not.toContain('12345678');
  });

  it('ends the current response with an inline MCP input request', async () => {
    const { service, retrievalService, answerGeneration } = createService();
    const result = await retrievalService.search.getMockImplementation()?.();
    retrievalService.search.mockImplementationOnce(async (_dto, hooks) => {
      await hooks.onMcpInputRequired({
        toolName: 'getVipBenefits',
        serviceSlug: 'vip',
      });
      return result;
    });
    const createUIMessageStream = jest.fn(({ execute }) => {
      const chunks: unknown[] = [];
      return {
        chunks,
        done: Promise.resolve(
          execute({
            writer: { write: (chunk: unknown) => chunks.push(chunk) },
          }),
        ),
      };
    });
    const pipeUIMessageStreamToResponse = jest.fn(async ({ stream }) => {
      await stream.done;
    });
    jest.spyOn(service as never, 'loadAiSdk').mockResolvedValue({
      createUIMessageStream,
      pipeUIMessageStreamToResponse,
    } as never);
    let resolvePersistence: (() => void) | undefined;
    const onFinish = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePersistence = resolve;
        }),
    );

    await service.pipeAskUiMessageStream(
      { query: '12345678 是 VIP 吗？', mode: 'auto' },
      {} as never,
      {
        onMcpInputRequired: jest.fn().mockResolvedValue({
          requestId: 'request-1',
          service: 'vip',
          tool: 'getVipBenefits',
          fields: [],
        }),
        onFinish,
      },
    );

    const stream = pipeUIMessageStreamToResponse.mock.calls[0][0].stream as {
      chunks: Array<{ type: string; data?: unknown; delta?: string }>;
    };
    expect(stream.chunks.map((chunk) => chunk.type)).toContain(
      'data-mcp-input-request',
    );
    expect(
      stream.chunks.find((chunk) => chunk.type === 'text-delta')?.delta,
    ).toContain('getVipBenefits');
    expect(
      stream.chunks.find((chunk) => chunk.type === 'data-mcp-input-request')
        ?.data,
    ).toEqual(expect.objectContaining({ requestId: 'request-1' }));
    expect(answerGeneration.generateStream).not.toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalledWith(
      expect.objectContaining({
        answer: expect.stringContaining('getVipBenefits'),
        insufficientEvidence: true,
      }),
      expect.anything(),
    );
    resolvePersistence?.();
  });
});
