import { DocumentBuildService } from './document-build.service';
import { PipelineDocument } from './types/pipeline.types';

describe('DocumentBuildService', () => {
  const service = new DocumentBuildService(
    {} as never,
    {} as never,
    {} as never,
  );

  const baseDoc: PipelineDocument = {
    id: 'doc-1',
    title: '测试文档',
    content: '正文',
    contentVersion: 1,
    parseProvider: 'mineru',
    parseMeta: {},
    parseBlocks: [],
    parseAssets: [],
    status: 1,
  };

  it('includes parseAssets in build fingerprint', () => {
    const first = service.buildFingerprint({
      ...baseDoc,
      parseAssets: [{ type: 'image', url: 's3://old.png' }],
    });
    const second = service.buildFingerprint({
      ...baseDoc,
      parseAssets: [{ type: 'image', url: 's3://new.png' }],
    });

    expect(first).not.toBe(second);
  });
});
