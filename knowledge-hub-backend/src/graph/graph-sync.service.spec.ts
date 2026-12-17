import * as structured from '../prompts/structured-output';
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

describe('graph extraction fallback', () => {
  it('stops further batches on model failure and uses an abortable request', async () => {
    const invoke = jest
      .spyOn(structured, 'invokeStructuredPrompt')
      .mockRejectedValue(new Error('429 quota exceeded'));
    try {
      const svc = new GraphSyncService(
        {} as never,
        {} as never,
        {} as never,
        {
          get: () => ({
            llm: {
              extractionEnabled: false,
              chunkBatchSize: 1,
              maxBatches: 20,
            },
          }),
        } as never,
      );
      (svc as any).llmExtractor = {};
      await (svc as any).appendLlmEntitiesAndRelations({
        documentId: 'doc',
        chunks: [
          { chunkId: 'c1', content: '员工属于研发部' },
          { chunkId: 'c2', content: '项目由研发部负责' },
        ],
        addEntity: jest.fn(),
        relations: [],
      });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke.mock.calls[0][5]?.signal).toBeInstanceOf(AbortSignal);
    } finally {
      invoke.mockRestore();
    }
  });
});

describe('graph evidence', () => {
  const extract = async (texts: string[], payload?: object) => {
    const service = new GraphSyncService(
      {} as never,
      {} as never,
      {} as never,
      {
        get: () => ({
          llm: { extractionEnabled: false, chunkBatchSize: 8, maxBatches: 1 },
        }),
      } as never,
    );
    const mock = jest
      .spyOn(structured, 'invokeStructuredPrompt')
      .mockResolvedValue(payload ?? {});
    try {
      if (payload) (service as any).llmExtractor = {};
      return await service['extractEntitiesAndRelations'](
        'doc',
        [],
        texts.map((content, i) => ({ chunkId: 'c' + i, content })) as never,
      );
    } finally {
      mock.mockRestore();
    }
  };
  it('extracts adjacent report fields and work rows without copying contact details', async () => {
    const result = await extract([
      '述职人 —— 张三\n\n部门：ABC 创新技术部',
      '## 李四\n电话: 12345678901\n## 求职岗位:Web前端',
      '| 公司名称: | 示例公司 | 所在部门: | 技术部 |',
    ]);
    expect(result.relations.map((r) => r.relationType)).toEqual([
      '所属部门',
      '求职意向',
      '隶属于',
    ]);
    expect(JSON.stringify(result)).not.toContain('12345678901');
  });
  it('keeps repeat mentions and only links explicit positive statements', async () => {
    const result = await extract([
      '唐帅与杨家是同事。',
      '姓名：唐帅',
      '唐帅和杨家不是同事。',
      '唐帅的同事是不是杨家？',
      '系统甲依赖于系统乙。',
      '系统甲不依赖于系统丙。',
    ]);
    expect(result.relations.map((r) => r.relationType)).toEqual([
      '同事',
      '依赖于',
    ]);
    expect(result.entities.find((e) => e.name === '唐帅')?.chunkIds).toEqual([
      'c0',
      'c1',
    ]);
  });
  it('binds typed endpoints and exact quotes to this batch only', async () => {
    const relation = {
      source: '李明',
      target: '项目甲',
      type: '负责',
      chunkId: 'foreign',
      evidenceText: '李明负责项目甲',
    };
    const result = await extract(['通知：李明负责项目甲。', '项目甲已验收'], {
      entities: [
        { name: '李明', type: 'person' },
        { name: '项目甲', type: 'project' },
        { name: '虚构人物', type: 'person' },
      ],
      relations: [relation, { ...relation, evidenceText: '项目甲由李明负责' }],
    });
    expect(result.entities).toHaveLength(2);
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0]).toMatchObject({
      chunkId: 'c0',
      sourceEntityId: result.entities[0].id,
      targetEntityId: result.entities[1].id,
      evidenceStartOffset: 3,
      evidenceEndOffset: 10,
    });
  });
});
