import { CrossEncoderRerankerService } from './cross-encoder-reranker.service';
import { RetrievalCandidate } from './types/retrieval.types';
import { RETRIEVAL_CONFIG_NAMESPACE } from '../config/retrieval.config';

describe('CrossEncoderRerankerService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createConfig = (
    crossEncoder: Partial<{
      enabled: boolean;
      apiUrl?: string;
      timeoutMs: number;
      topN: number;
      batchSize: number;
      maxChars: number;
      retryCount: number;
      circuitBreakerFailures: number;
      circuitBreakerCooldownMs: number;
      cacheTtlMs: number;
      cacheMaxEntries: number;
    }>,
  ) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              crossEncoder: {
                enabled: false,
                apiUrl: undefined,
                timeoutMs: 10000,
                topN: 50,
                batchSize: 16,
                maxChars: 1200,
                retryCount: 0,
                circuitBreakerFailures: 3,
                circuitBreakerCooldownMs: 30000,
                cacheTtlMs: 600000,
                cacheMaxEntries: 500,
                ...crossEncoder,
              },
            }
          : undefined,
      ),
    }) as never;

  it('returns RRF ordered candidates when Cross Encoder is disabled', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        content: '张三 8 月考勤正常',
        source: 'bm25',
        rank: 1,
        rrfScore: 0.1,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({ enabled: false }),
    );

    await expect(service.rerank('张三 考勤', candidates)).resolves.toBe(
      candidates,
    );
    expect(service.isEnabled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('calls TEI rerank API and sorts candidates by returned score', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        ranks: [
          { index: 1, score: 0.98 },
          { index: 0, score: 0.21 },
        ],
      }),
    } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        content: '李四 8 月迟到',
        source: 'bm25',
        rank: 1,
        rrfScore: 0.9,
      },
      {
        id: 'chunk-2',
        chunkId: 'chunk-2',
        documentId: 'doc-1',
        content: '张三 8 月考勤正常',
        source: 'vector',
        rank: 2,
        rrfScore: 0.1,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({
        enabled: true,
        apiUrl: 'http://localhost:9009/rerank',
      }),
    );

    const results = await service.rerank('张三 考勤', candidates);

    expect(service.isEnabled).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://localhost:9009/rerank',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          query: '张三 考勤',
          texts: ['内容：李四 8 月迟到', '内容：张三 8 月考勤正常'],
          raw_scores: false,
          return_text: false,
          truncate: true,
        }),
      }),
    );
    expect(results.map((result) => result.chunkId)).toEqual([
      'chunk-2',
      'chunk-1',
    ]);
    expect(results[0].crossEncoderScore).toBe(0.98);
  });

  it('reranks only CROSS_ENCODER_TOP_N candidates and keeps the tail in RRF order', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ ranks: [{ index: 0, score: 0.5 }] }),
    } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        content: '第一条',
        source: 'bm25',
        rank: 1,
        rrfScore: 0.3,
      },
      {
        id: 'chunk-2',
        chunkId: 'chunk-2',
        documentId: 'doc-1',
        content: '第二条',
        source: 'vector',
        rank: 2,
        rrfScore: 0.2,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({
        enabled: true,
        apiUrl: 'http://localhost:9009/rerank',
        topN: 1,
        batchSize: 1,
      }),
    );

    const results = await service.rerank('测试', candidates);

    expect(results.map((result) => result.chunkId)).toEqual([
      'chunk-1',
      'chunk-2',
    ]);
    expect(results[0].crossEncoderScore).toBe(0.5);
    expect(results[1].crossEncoderScore).toBeUndefined();
  });

  it('uses the visual rerank model config and the OpenAI-compatible reranks API', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          { index: 1, relevance_score: 0.99 },
          { index: 0, relevance_score: 0.12 },
        ],
      }),
    } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        documentTitle: '员工制度',
        headingPath: '考勤 / 请假',
        content: '出差申请说明',
        source: 'bm25',
        rank: 1,
        rrfScore: 0.2,
      },
      {
        id: 'chunk-2',
        chunkId: 'chunk-2',
        documentId: 'doc-1',
        documentTitle: '员工制度',
        headingPath: '考勤 / 请假',
        content: '请假需要提前提交审批',
        source: 'vector',
        rank: 2,
        rrfScore: 0.1,
      },
    ];
    const modelConfig = {
      getRuntime: jest.fn().mockResolvedValue({
        provider: 'openai-compatible',
        apiKey: 'test-key',
        baseUrl: 'https://example.com/compatible-api/v1',
        model: 'qwen3-rerank',
        enabled: true,
      }),
    };
    const service = new CrossEncoderRerankerService(
      createConfig({ enabled: false }),
      modelConfig as never,
    );

    const result = await service.rerankWithMetadata('如何请假？', candidates);

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.com/compatible-api/v1/reranks',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
        body: JSON.stringify({
          model: 'qwen3-rerank',
          query: '如何请假？',
          documents: [
            '文档标题：员工制度\n章节路径：考勤 / 请假\n内容：出差申请说明',
            '文档标题：员工制度\n章节路径：考勤 / 请假\n内容：请假需要提前提交审批',
          ],
          top_n: 2,
          return_documents: false,
        }),
      }),
    );
    expect(result.enabled).toBe(true);
    expect(result.applied).toBe(true);
    expect(result.candidates[0].chunkId).toBe('chunk-2');
  });

  it('caches scores by query and candidate index version', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ ranks: [{ index: 0, score: 0.8 }] }),
    } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-1',
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        content: '知识库内容',
        contentHash: 'content-v1',
        source: 'vector',
        rank: 1,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({
        enabled: true,
        apiUrl: 'http://localhost:9009/rerank',
      }),
    );

    await service.rerankWithMetadata('测试问题', candidates);
    const cached = await service.rerankWithMetadata(' 测试问题 ', candidates);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(cached.cacheHit).toBe(true);
  });

  it('retries a transient provider failure once and then succeeds', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false, status: 503 } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ranks: [{ index: 0, score: 0.9 }] }),
      } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-retry',
        documentId: 'doc-1',
        content: '重试候选',
        source: 'vector',
        rank: 1,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({
        enabled: true,
        apiUrl: 'http://localhost:9009/rerank',
        retryCount: 1,
      }),
    );

    const result = await service.rerankWithMetadata('重试问题', candidates);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.applied).toBe(true);
    expect(result.fallbackReason).toBeUndefined();
  });

  it('opens the circuit after consecutive failures and keeps the RRF order', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({ ok: false, status: 503 } as Response);
    const candidates: RetrievalCandidate[] = [
      {
        id: 'chunk-circuit',
        documentId: 'doc-1',
        content: '熔断候选',
        source: 'bm25',
        rank: 1,
        rrfScore: 0.2,
      },
    ];
    const service = new CrossEncoderRerankerService(
      createConfig({
        enabled: true,
        apiUrl: 'http://localhost:9009/rerank',
        retryCount: 0,
        circuitBreakerFailures: 2,
      }),
    );

    await service.rerankWithMetadata('第一次失败', candidates);
    await service.rerankWithMetadata('第二次失败', candidates);
    const circuitOpen = await service.rerankWithMetadata(
      '熔断期间',
      candidates,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(circuitOpen.candidates).toBe(candidates);
    expect(circuitOpen.fallbackReason).toBe('circuit_open');
  });
});
