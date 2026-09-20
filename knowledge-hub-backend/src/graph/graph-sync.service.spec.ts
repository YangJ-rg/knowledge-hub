import { GraphSyncService } from './graph-sync.service';
import { KG_CONFIG_NAMESPACE } from '../config/kg.config';

describe('GraphSyncService', () => {
  const configService = {
    get: jest.fn((namespace: string) =>
      namespace === KG_CONFIG_NAMESPACE
        ? {
            llm: {
              extractionEnabled: false,
              apiKey: '',
              baseUrl: undefined,
              model: 'qwen-plus',
              chunkBatchSize: 8,
              maxBatches: 20,
            },
          }
        : undefined,
    ),
  } as never;
  const service = new GraphSyncService(
    {} as never,
    {} as never,
    {} as never,
    configService,
  ) as unknown as {
    buildBlocks: (documentId: string, blocks: unknown[]) => unknown[];
    buildAssets: (
      documentId: string,
      assets: unknown[],
      blocks: unknown[],
    ) => Array<{
      type: string;
      path: string | null;
      url: string | null;
      blockId: string | null;
      pageNumber: number | null;
      pageIndex: number | null;
      source: string;
    }>;
  };

  it('builds graph assets from uploaded assets and parser blocks', () => {
    const blocks = service.buildBlocks('doc-1', [
      {
        type: 'image',
        assetPath: 'images/a.jpg',
        pageIndex: 1,
        pageNumber: 2,
      },
      {
        type: 'formula',
        content: 'E = mc^2',
        pageIndex: 2,
        pageNumber: 3,
      },
    ]);

    const assets = service.buildAssets(
      'doc-1',
      [
        {
          type: 'image',
          path: 'images/a.jpg',
          url: 's3://bucket/images/a.jpg',
          pageNumber: 2,
          contentType: 'image/jpeg',
        },
      ],
      blocks,
    );

    expect(assets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'image',
          path: 'images/a.jpg',
          url: 's3://bucket/images/a.jpg',
          pageNumber: 2,
          pageIndex: 1,
          source: 'uploaded',
        }),
        expect.objectContaining({
          type: 'formula',
          pageNumber: 3,
          pageIndex: 2,
          source: 'parser',
        }),
      ]),
    );
    expect(
      assets.find((asset) => asset.path === 'images/a.jpg')?.blockId,
    ).toBeTruthy();
  });
});
