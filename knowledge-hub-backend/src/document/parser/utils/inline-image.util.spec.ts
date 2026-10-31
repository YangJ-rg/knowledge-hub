import {
  externalizeInlineImages,
  stripInlineImagePayload,
} from './inline-image.util';

describe('inline image externalization', () => {
  it('removes binary payload from legacy index views without changing the original', () => {
    const source = {
      content: '正文 ![](data:image/png;base64,YQ==)',
      blocks: [{ assetPath: 'data:image/png;base64,YQ==', pageNumber: 2 }],
    };
    const result = stripInlineImagePayload(source);
    expect(JSON.stringify(result)).not.toContain('base64');
    expect(result.content).toContain('正文');
    expect(result.blocks[0].pageNumber).toBe(2);
    expect(source.blocks[0].assetPath).toContain('base64');
  });
  it('uploads each image once and keeps markdown and layout references consistent', async () => {
    const uri = `data:image/png;base64,${Buffer.from('image bytes').toString('base64')}`;
    const upload = jest
      .fn()
      .mockResolvedValue('https://storage.test/image.png');
    const result = await externalizeInlineImages(
      `标题\n![图片](${uri})\n<img src="${uri}"/>`,
      [
        {
          type: 'image',
          assetPath: uri,
          content: `说明 ${uri}`,
          pageNumber: 2,
        },
      ],
      upload,
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.markdown).not.toContain('base64');
    expect(result.markdown).toContain(
      '![图片](https://storage.test/image.png)',
    );
    expect(result.blocks[0].assetPath).toBe('https://storage.test/image.png');
    expect(result.blocks[0].pageNumber).toBe(2);
    expect(result.assets).toHaveLength(1);
  });
  it('leaves normal text and existing remote images untouched', async () => {
    const text = '中文正文\n![截图](https://example.test/a.png)';
    const upload = jest.fn();
    expect((await externalizeInlineImages(text, [], upload)).markdown).toBe(
      text,
    );
    expect(upload).not.toHaveBeenCalled();
  });
  it('fails before returning rewritten content when asset storage is unavailable', async () => {
    await expect(
      externalizeInlineImages(
        '![](data:image/png;base64,YQ==)',
        [],
        jest.fn().mockRejectedValue(new Error('upload failed')),
      ),
    ).rejects.toThrow('upload failed');
  });
});
