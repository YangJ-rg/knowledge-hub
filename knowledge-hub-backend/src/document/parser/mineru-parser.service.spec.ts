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
            backend: 'pipeline',
            method: 'auto',
            lang: 'ch',
          }
        : undefined,
    ),
  } as unknown as ConfigService;

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('normalizes MinerU 3.4 file_parse response fields', async () => {
    const payload = {
      task_id: 'task-1',
      status: 'completed',
      backend: 'pipeline',
      file_names: ['demo.pdf'],
      created_at: '2026-08-14T05:00:00Z',
      started_at: '2026-08-14T05:00:00Z',
      completed_at: '2026-08-14T05:00:01Z',
      status_url: 'http://mineru.test/tasks/task-1',
      result_url: 'http://mineru.test/tasks/task-1/result',
      version: '3.4.4',
      results: {
        demo: {
          md_content: '# Demo',
          middle_json: JSON.stringify({
            pdf_info: [{ page: 0 }, { page: 1 }],
            _backend: 'pipeline',
            _version_name: '3.4.4',
          }),
          content_list: JSON.stringify([
            {
              type: 'text',
              text: '标题',
              text_level: 1,
              page_idx: 0,
              bbox: [1, '2', 3, 4],
            },
            {
              type: 'table',
              table_caption: ['考勤'],
              table_body: '<table><tr><td>A</td></tr></table>',
              page_idx: 1,
            },
            {
              type: 'image',
              img_path: 'images/a.jpg',
              image_caption: ['图 1'],
              image_footnote: ['来源'],
              bbox: [5, 6, 7, 8],
              page_idx: 1,
            },
            {
              type: 'header',
              text: '页眉',
              page_idx: 0,
            },
          ]),
        },
      },
    };

    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce({ ok: false } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => payload,
      } as Response);

    const service = new MineruParserService(configService);
    const result = await service.parse(
      {
        originalname: 'demo.pdf',
        buffer: Buffer.from('fake-pdf'),
      },
      'pdf',
    );

    expect(result.markdown).toBe('# Demo');
    expect(result.blocks).toEqual([
      expect.objectContaining({
        type: 'text',
        layoutType: 'text',
        content: '标题',
        textLevel: 1,
        pageIndex: 0,
        pageNumber: 1,
        bbox: [1, 2, 3, 4],
      }),
      expect.objectContaining({
        type: 'table',
        layoutType: 'table',
        content: '<table><tr><td>A</td></tr></table>',
        tableHtml: '<table><tr><td>A</td></tr></table>',
        pageIndex: 1,
        pageNumber: 2,
      }),
      expect.objectContaining({
        type: 'image',
        layoutType: 'image',
        content: '图 1',
        assetPath: 'images/a.jpg',
        pageIndex: 1,
        pageNumber: 2,
        bbox: [5, 6, 7, 8],
      }),
      expect.objectContaining({
        type: 'header',
        layoutType: 'header',
        content: '页眉',
        pageIndex: 0,
        pageNumber: 1,
      }),
    ]);
    expect(result.meta).toMatchObject({
      blockStats: {
        text: 1,
        table: 1,
        image: 1,
        header: 1,
      },
      pageCount: 2,
      task: {
        taskId: 'task-1',
        status: 'completed',
        version: '3.4.4',
      },
      resultKeys: ['md_content', 'middle_json', 'content_list'],
      middleJsonKeys: ['pdf_info', '_backend', '_version_name'],
    });
  });

  it('uses the MinerU 4 upload and async job APIs', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce({ ok: true } as Response)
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
      .mockResolvedValueOnce({ ok: true } as Response)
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
      .mockResolvedValueOnce({ ok: true, text: async () => '# Existing' } as Response)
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
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://mineru.test/v1/parse/jobs',
      expect.objectContaining({
        body: expect.stringContaining('"file_id":"file-input-existing"'),
      }),
    );
  });
});
