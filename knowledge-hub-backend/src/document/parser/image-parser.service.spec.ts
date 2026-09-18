import { ConfigService } from '@nestjs/config';
import { IMAGE_OCR_CONFIG_NAMESPACE } from '../../config/image-ocr.config';
import { ImageParserService } from './image-parser.service';

describe('ImageParserService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const createConfigService = (
    imageOcr: Partial<{
      enabled: boolean;
      apiKey: string;
      baseUrl?: string;
      model: string;
      timeoutMs: number;
      maxOutputTokens: number;
    }>,
  ) =>
    ({
      get: jest.fn((key: string) =>
        key === IMAGE_OCR_CONFIG_NAMESPACE
          ? {
              enabled: false,
              apiKey: '',
              baseUrl: undefined,
              model: 'qwen-vl-plus',
              timeoutMs: 30000,
              maxOutputTokens: 2000,
              ...imageOcr,
            }
          : undefined,
      ),
    }) as unknown as ConfigService;

  it('stores image metadata with fallback markdown when OCR is disabled', async () => {
    const service = new ImageParserService(createConfigService({}));
    const result = await service.parse({
      originalname: 'demo.png',
      buffer: createPngBuffer(320, 180),
    });

    expect(result.provider).toBe('image-ocr');
    expect(result.markdown).toContain('![原图](demo.png)');
    expect(result.markdown).toContain('图片 OCR/视觉识别服务未启用');
    expect(result.meta).toEqual(
      expect.objectContaining({
        extension: 'png',
        contentType: 'image/png',
        width: 320,
        height: 180,
        ocrEnabled: false,
      }),
    );
    expect(result.assets?.[0]).toEqual(
      expect.objectContaining({
        type: 'image',
        path: 'demo.png',
        contentType: 'image/png',
      }),
    );
  });

  it('calls OpenAI-compatible vision API and returns OCR markdown', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                imageType: 'invoice',
                summary: '一张发票截图',
                ocrText: '发票金额：100 元',
                confidence: 0.92,
                keyValues: [{ key: '金额', value: '100 元', confidence: 0.98 }],
                tables: [
                  {
                    title: '明细',
                    headers: ['项目', '金额'],
                    rows: [['服务费', '100 元']],
                    confidence: 0.9,
                  },
                ],
                regions: [
                  {
                    regionType: 'body',
                    description: '发票主体区域',
                    text: '发票金额：100 元',
                    bbox: [0, 20, 100, 180],
                    confidence: 0.9,
                  },
                ],
                objects: ['发票'],
                warnings: ['税号区域较模糊'],
                uncertainFields: [
                  { key: '税号', value: '疑似 123', confidence: 0.4 },
                ],
              }),
            },
          },
        ],
      }),
    } as Response);
    const service = new ImageParserService(
      createConfigService({
        enabled: true,
        apiKey: 'test-key',
        baseUrl: 'http://vision.test/v1',
        model: 'qwen-vl-plus',
      }),
    );

    const result = await service.parse({
      originalname: 'invoice (1).jpg',
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://vision.test/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer test-key',
        }),
      }),
    );
    expect(result.markdown).toContain('# 图片识别内容');
    expect(result.markdown).toContain('![原图](invoice%20%281%29.jpg)');
    expect(result.markdown).toContain('## 图片类型');
    expect(result.markdown).toContain('发票金额：100 元');
    expect(result.markdown).toContain('| 金额 | 100 元 |');
    expect(result.markdown).toContain('| 服务费 | 100 元 |');
    expect(result.meta).toEqual(
      expect.objectContaining({
        ocrEnabled: true,
        ocrModel: 'qwen-vl-plus',
        imageStructured: true,
        imageType: 'invoice',
        imageSummary: '一张发票截图',
        tableCount: 1,
        keyValueCount: 1,
        confidence: 0.92,
        regionCount: 1,
        warningCount: 1,
        uncertainFieldCount: 1,
      }),
    );
    expect(result.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          layoutType: 'image-original',
          type: 'image',
        }),
        expect.objectContaining({ layoutType: 'image-summary', type: 'text' }),
        expect.objectContaining({ layoutType: 'image-ocr-text', type: 'text' }),
        expect.objectContaining({
          layoutType: 'image-key-values',
          type: 'table',
        }),
        expect.objectContaining({ layoutType: 'image-table', type: 'table' }),
        expect.objectContaining({
          layoutType: 'image-region-body',
          type: 'text',
        }),
        expect.objectContaining({ layoutType: 'image-warnings', type: 'list' }),
      ]),
    );
  });

  it('falls back to raw model content when JSON parsing fails', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: '无法解析成 JSON，但这里有图片文字。',
            },
          },
        ],
      }),
    } as Response);
    const service = new ImageParserService(
      createConfigService({
        enabled: true,
        apiKey: 'test-key',
        baseUrl: 'http://vision.test/v1',
        model: 'qwen-vl-plus',
      }),
    );

    const result = await service.parse({
      originalname: 'note.png',
      buffer: createPngBuffer(160, 90),
    });

    expect(result.markdown).toContain('无法解析成 JSON，但这里有图片文字。');
    expect(result.meta).toEqual(
      expect.objectContaining({
        imageStructured: false,
        ocrEnabled: true,
      }),
    );
  });

  it('retries a transient OCR failure and caches successful image results', async () => {
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  imageType: 'screenshot',
                  summary: '系统错误截图',
                  ocrText: 'Bad Request',
                  confidence: 0.88,
                }),
              },
            },
          ],
        }),
      } as Response);
    const service = new ImageParserService(
      createConfigService({
        enabled: true,
        apiKey: 'test-key',
        baseUrl: 'http://vision.test/v1',
        model: 'qwen-vl-plus',
      }),
    );
    const file = {
      originalname: 'error.png',
      buffer: createPngBuffer(321, 181),
    };

    const first = await service.parse(file);
    const second = await service.parse(file);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(first.markdown).toContain('Bad Request');
    expect(first.meta).toEqual(
      expect.objectContaining({
        ocrCacheHit: false,
        imageType: 'screenshot',
        confidence: 0.88,
      }),
    );
    expect(second.meta).toEqual(
      expect.objectContaining({
        ocrCacheHit: true,
        imageType: 'screenshot',
      }),
    );
  });
});

function createPngBuffer(width: number, height: number) {
  const buffer = Buffer.alloc(24);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}
