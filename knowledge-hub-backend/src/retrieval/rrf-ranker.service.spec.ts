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
});
