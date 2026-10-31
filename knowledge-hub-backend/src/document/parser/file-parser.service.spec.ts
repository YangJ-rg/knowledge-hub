import { FileParserService } from './file-parser.service';

describe('FileParserService built-in fallback', () => {
  it('uses the built-in parser when MinerU is unavailable', async () => {
    const mineru = {
      isEnabledFor: jest.fn().mockReturnValue(true),
      parse: jest.fn().mockRejectedValue(new Error('MinerU unavailable')),
    };
    const service = new FileParserService(
      { isEnabled: () => false } as never,
      mineru as never,
      {} as never,
    );
    const result = await service.parseDetailed({
      originalname: 'document.md',
      buffer: Buffer.from('# 正文\n降级后保留内容'),
    });
    expect(result.provider).toBe('builtin');
    expect(result.markdown).toContain('降级后保留内容');
    expect(result.meta?.mineruFallbackReason).toBe('MinerU unavailable');
  });
});
