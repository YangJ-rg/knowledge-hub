import { DocumentController } from './document.controller';

describe('DocumentController agentic retrieval endpoint', () => {
  const createController = () => {
    const retrievalService = {
      search: jest.fn().mockResolvedValue({
        query: '李先生是干什么的？',
        mode: 'agentic',
        plan: 'agentic',
        pipeline: {
          vectorHits: 1,
          bm25Hits: 1,
          graphHits: 0,
          rrfCandidates: 1,
          reranked: 1,
          returned: 1,
          crossEncoderEnabled: false,
        },
        agent: {
          rounds: [
            {
              round: 1,
              steps: [
                {
                  round: 1,
                  tool: 'keyword_search',
                  query: '李先生',
                  reason: '关键词检索',
                  subQuestion: '确认李先生对应片段',
                  expectedEvidence: '包含李先生职业信息的文本',
                  dependsOn: null,
                  hitCount: 1,
                  topDocuments: ['李先生_28岁_76761'],
                  topSnippet: '李先生是一名算法工程师。',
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
            content: '李先生是一名算法工程师。',
            source: 'bm25',
            rank: 1,
          },
        ],
      }),
    };
    return {
      controller: new DocumentController(
        {} as never,
        retrievalService as never,
        {} as never,
      ),
      retrievalService,
    };
  };

  it('passes agentic search requests through document controller', async () => {
    const { controller, retrievalService } = createController();
    const result = await controller.search({
      query: '李先生是干什么的？',
      mode: 'agentic',
      topK: 5,
    });

    expect(retrievalService.search).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'agentic' }),
    );
    expect(result.agent?.rounds[0].steps[0]).toEqual(
      expect.objectContaining({ tool: 'keyword_search' }),
    );
  });
});
