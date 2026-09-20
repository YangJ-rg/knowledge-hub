import { ConfigService } from '@nestjs/config';
import { PIPELINE_CONFIG_NAMESPACE } from '../config/pipeline.config';
import { ChunkingService } from './chunking.service';

describe('ChunkingService', () => {
  const configService = {
    get: jest.fn((key: string) =>
      key === PIPELINE_CONFIG_NAMESPACE
        ? {
            chunking: {
              chunkSizeTokens: 120,
              chunkOverlapTokens: 0,
              tokenizerModel: 'gpt-4o-mini',
            },
          }
        : undefined,
    ),
  } as unknown as ConfigService;

  it('aligns MinerU parse block metadata to chunks', async () => {
    const service = new ChunkingService(configService);
    const tableHtml = '<table><tr><td>姓名</td><td>张三</td></tr></table>';
    const content = [
      '第一页正文内容，介绍员工考勤规则。',
      '',
      tableHtml,
      '',
      '第二页正文内容，说明迟到和早退规则。',
    ].join('\n');

    const chunks = await service.chunk({
      content,
      documentId: 'doc-1',
      documentTitle: '考勤制度',
      parserProvider: 'mineru',
      parseBlocks: [
        {
          type: 'text',
          layoutType: 'text',
          content: '第一页正文内容，介绍员工考勤规则。',
          pageIndex: 0,
          pageNumber: 1,
          bbox: [1, 2, 3, 4],
        },
        {
          type: 'table',
          layoutType: 'table',
          content: tableHtml,
          tableHtml,
          pageIndex: 1,
          pageNumber: 2,
          bbox: [10, 20, 30, 40],
        },
        {
          type: 'text',
          layoutType: 'text',
          content: '第二页正文内容，说明迟到和早退规则。',
          pageIndex: 2,
          pageNumber: 3,
          bbox: [5, 6, 7, 8],
        },
      ],
    });

    expect(chunks.length).toBeGreaterThan(0);
    expect(
      chunks.find((chunk) => chunk.content.includes('第一页正文内容')),
    ).toEqual(
      expect.objectContaining({
        layoutType: 'text',
        pageIndex: 0,
        pageNumber: 1,
        bbox: [1, 2, 3, 4],
      }),
    );
    expect(chunks.find((chunk) => chunk.content.includes('<table>'))).toEqual(
      expect.objectContaining({
        blockType: 'table',
        layoutType: 'table',
        pageIndex: 1,
        pageNumber: 2,
        bbox: [10, 20, 30, 40],
      }),
    );
  });
});
