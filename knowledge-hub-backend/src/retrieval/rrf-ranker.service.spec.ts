import { RrfRankerService } from './rrf-ranker.service';
import { RetrievalCandidate } from './types/retrieval.types';

describe('RrfRankerService', () => {
  const service = new RrfRankerService();

  const candidate = (
    chunkId: string,
    source: RetrievalCandidate['source'],
    rank: number,
  ): RetrievalCandidate => ({
    id: chunkId,
    chunkId,
    documentId: 'doc-1',
    content: `${chunkId} content`,
    source,
    rank,
  });

  it('merges duplicate chunks and ranks by larger RRF score', () => {
    const results = service.rank([
      [candidate('a', 'vector', 1), candidate('b', 'vector', 2)],
      [candidate('b', 'bm25', 1), candidate('a', 'bm25', 10)],
    ]);

    expect(results[0]).toEqual(
      expect.objectContaining({
        chunkId: 'b',
        sourceTypes: ['vector', 'bm25'],
      }),
    );
    expect(results[0].rrfScore).toBeGreaterThan(results[1].rrfScore ?? 0);
  });

  it('counts only the best rank per source across agent rounds', () => {
    const [hit] = service.rank([
      [
        candidate('a', 'vector', 8),
        candidate('a', 'vector', 1),
        candidate('a', 'vector', 2),
      ],
      [candidate('a', 'bm25', 3)],
    ]);
    expect(hit.rrfScore).toBeCloseTo(1 / 61 + 1 / 63, 10);
    expect(hit.sourceTypes).toEqual(['vector', 'bm25']);
  });

  it.each([
    ['请问唐帅是谁？', '唐帅负责技术研发', '唐经理负责帅才计划'],
    ['查询 ID-12 的详情', '编号 id-12 已发布', '编号 ID-123 已发布'],
    ['《差旅管理办法》有哪些要求', '详见差旅管理办法', '差旅管理旧办法'],
    [
      'jx_get_service_list 如何调用',
      '接口 JX_GET_SERVICE_LIST',
      '接口 jx_get_service_list_v2',
    ],
  ])(
    'protects exact evidence before truncation for %s',
    (query, content, noise) => {
      const lists = [
        [{ ...candidate('noise', 'vector', 1), content: noise }],
        [
          { ...candidate('noise', 'bm25', 1), content: noise },
          { ...candidate('target', 'bm25', 3), content },
        ],
      ];
      expect(service.rank(lists, { limit: 1 })[0].chunkId).toBe('noise');
      expect(service.rank(lists, { query, limit: 1 })[0].chunkId).toBe(
        'target',
      );
    },
  );

  it.each(['他是谁？', '员工如何申请报销？'])(
    'keeps ordinary ranking for %s',
    (query) => {
      const lists = [[{ ...candidate('a', 'vector', 1), content: query }]];
      expect(service.rank(lists, { query })).toEqual(service.rank(lists));
    },
  );
});
