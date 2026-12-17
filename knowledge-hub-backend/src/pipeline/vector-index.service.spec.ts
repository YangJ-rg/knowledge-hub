import { HybridRetrieverService } from '../retrieval/hybrid-retriever.service';
import { ConfigService } from '@nestjs/config';
import { PIPELINE_CONFIG_NAMESPACE } from '../config/pipeline.config';
import { VectorIndexService } from './vector-index.service';

describe('VectorIndexService', () => {
  const config = {
    get: jest.fn((key: string) =>
      key === PIPELINE_CONFIG_NAMESPACE
        ? {
            vectorIndex: {
              enabled: true,
              node: 'http://localhost:9200',
              embeddingDims: 1024,
            },
          }
        : undefined,
    ),
  } as unknown as ConfigService;

  it('builds published and visibility filters for retrieval', () => {
    const service = new VectorIndexService(config) as unknown as {
      buildPermissionFilters: (options: {
        userId?: string | null;
        teamIds?: string[];
        permissionCodes?: string[];
      }) => unknown[];
    };

    expect(
      service.buildPermissionFilters({
        userId: 'u1',
        teamIds: ['t1', 't2'],
      }),
    ).toEqual([
      { term: { doc_status: 1 } },
      {
        bool: {
          should: [
            { term: { is_public: true } },
            { term: { visibility: 'public' } },
            { term: { author_id: 'u1' } },
            { term: { allowed_user_ids: 'u1' } },
            { terms: { team_id: ['t1', 't2'] } },
            { terms: { allowed_team_ids: ['t1', 't2'] } },
          ],
          minimum_should_match: 1,
        },
      },
    ]);
  });

  it('treats document:module_view as document search permission', () => {
    const service = new VectorIndexService(config) as unknown as {
      buildPermissionFilters: (options: {
        userId?: string | null;
        permissionCodes?: string[];
      }) => unknown[];
    };

    const filters = service.buildPermissionFilters({
      userId: 'u1',
      permissionCodes: ['document:module_view'],
    });

    expect(filters).not.toContainEqual({ match_none: {} });
    expect(filters[0]).toEqual({ term: { doc_status: 1 } });
  });

  it('boosts the subject without removing the original question or filters', async () => {
    const service = new VectorIndexService(config);
    const search = jest.fn().mockResolvedValue({ hits: { hits: [] } });
    Object.assign(service, {
      es: { search },
      ensureAvailable: async () => true,
    });
    const hybrid = new HybridRetrieverService({} as never, service);
    await hybrid.retrieveKeyword('唐帅是谁？', {
      topK: 5,
      documentIds: ['d1'],
      user: { userId: 'u1' },
    });
    const { must, should, filter } = search.mock.calls[0][0].query.bool;
    expect(must[0].multi_match.query).toBe('唐帅是谁？');
    expect(should[0].multi_match).toMatchObject({
      type: 'phrase',
      query: '唐帅',
    });
    expect(filter).toContainEqual({ term: { doc_status: 1 } });
    expect(filter).toContainEqual({ terms: { document_id: ['d1'] } });
    expect(filter).toContainEqual(
      expect.objectContaining({
        bool: expect.objectContaining({ minimum_should_match: 1 }),
      }),
    );
  });
});
