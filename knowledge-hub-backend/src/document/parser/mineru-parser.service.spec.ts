import { ConfigService } from '@nestjs/config';
import { MINERU_CONFIG_NAMESPACE } from '../../config/mineru.config';
import { MineruParserService } from './mineru-parser.service';

describe('MineruParserService', () => {
  const configService = {
    get: jest.fn((key: string) =>
      key === MINERU_CONFIG_NAMESPACE
        ? {
            enabled: true,
            supportedExtensions: ['pdf', 'docx', 'pptx', 'xlsx'],
            timeoutMs: 5000,
            apiUrl: 'http://mineru.test',
            method: 'auto',
          }
        : undefined,
    ),
  } as unknown as ConfigService;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('propagates a v4 failure without probing or calling a legacy endpoint', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'unavailable',
    } as Response);
    const service = new MineruParserService(configService);
    await expect(
      service.parse(
        { originalname: 'demo.pptx', buffer: Buffer.from('ppt') },
        'pptx',
      ),
    ).rejects.toThrow('HTTP 503');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://mineru.test/v1/uploads',
      expect.any(Object),
    );
  });

  it('externalizes inline images from the v4 path before returning a PPT', async () => {
    const service = new MineruParserService(configService);
    const uri = 'data:image/png;base64,YQ==';
    jest.spyOn(service as any, 'parseV4').mockResolvedValue({
      markdown: `正文 ![](${uri})`,
      provider: 'mineru',
      blocks: [{ type: 'image', assetPath: uri }],
      assets: [],
    });
    const upload = jest
      .fn()
      .mockResolvedValue('https://storage.test/slide.png');
    const result = await service.parse(
      { originalname: 'demo.pptx', buffer: Buffer.from('ppt') },
      'pptx',
      upload,
    );
    expect(upload).toHaveBeenCalledTimes(1);
    expect(result.markdown).toContain('https://storage.test/slide.png');
    expect(JSON.stringify(result.blocks)).not.toContain('base64');
    expect(result.assets).toHaveLength(1);
  });

  it('uses the MinerU 4 upload and async job APIs', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'upload-1',
          upload_url: '/v1/uploads/upload-1/content',
        }),
      } as Response)
      .mockResolvedValueOnce({ ok: true } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'upload-1',
          status: 'completed',
          file: { id: 'file-input' },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ job_id: 'job-1', status: 'queued' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          job_id: 'job-1',
          status: 'completed',
          tier: 'basic',
          files: [
            {
              status: 'completed',
              parse: { parser_version: '4.0.3', model_used: 'pipeline' },
              output_files: {
                markdown: { file_id: 'file-md' },
                middle_json: { file_id: 'file-middle' },
                structured_content: { file_id: 'file-structured' },
              },
            },
          ],
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        text: async () => '# Demo',
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        text: async () => JSON.stringify({ pdf_info: [{ page: 0 }] }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        text: async () =>
          JSON.stringify({
            pages: [
              {
                page_idx: 0,
                blocks: [
                  { type: 'text', content: '正文' },
                  {
                    type: 'table',
                    content: '<table><tr><td>A</td></tr></table>',
                  },
                ],
              },
            ],
          }),
      } as Response);

    const service = new MineruParserService(configService);
    const result = await service.parse(
      { originalname: 'demo.pdf', buffer: Buffer.from('fake-pdf') },
      'pdf',
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'http://mineru.test/v1/uploads',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://mineru.test/v1/parse/jobs',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"file_id":"file-input"'),
      }),
    );
    expect(result.markdown).toBe('# Demo');
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          String(url).includes('/v1/health') ||
          String(url).includes('/file_parse'),
      ),
    ).toBe(false);
    expect(result.blocks).toEqual([
      expect.objectContaining({ type: 'text', content: '正文', pageNumber: 1 }),
      expect.objectContaining({ type: 'table', pageNumber: 1 }),
    ]);
    expect(result.meta).toMatchObject({
      mode: 'api-v4',
      task: { taskId: 'job-1' },
    });
  });

  it('reuses a completed MinerU 4 upload returned for the same checksum', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 'upload-existing',
          status: 'completed',
          file: { id: 'file-input-existing' },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          job_id: 'job-existing',
          status: 'completed',
          files: [
            {
              status: 'completed',
              output_files: {
                markdown: { file_id: 'file-md' },
                middle_json: { file_id: 'file-middle' },
                structured_content: { file_id: 'file-structured' },
              },
            },
          ],
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        text: async () => '# Existing',
      } as Response)
      .mockResolvedValueOnce({ ok: true, text: async () => '{}' } as Response)
      .mockResolvedValueOnce({
        ok: true,
        text: async () => JSON.stringify({ content_list: [] }),
      } as Response);

    const service = new MineruParserService(configService);
    const result = await service.parse(
      { originalname: 'existing.pdf', buffer: Buffer.from('same-file') },
      'pdf',
    );

    expect(result.markdown).toBe('# Existing');
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://mineru.test/v1/parse/jobs',
      expect.objectContaining({
        body: expect.stringContaining('"file_id":"file-input-existing"'),
      }),
    );
  });
});
