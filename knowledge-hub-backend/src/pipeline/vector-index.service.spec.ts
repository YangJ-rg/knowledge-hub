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
});
