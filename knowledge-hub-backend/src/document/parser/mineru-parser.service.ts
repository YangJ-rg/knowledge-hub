import { externalizeInlineImages } from './utils/inline-image.util';
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MINERU_CONFIG_NAMESPACE,
  type MineruConfig,
} from '../../config/mineru.config';
import { extensionToContentType, type ImageUploader } from './utils/image.util';
import {
  ParsedBlock,
  ParsedBlockType,
  ParseInput,
  ParseResult,
} from './types/parse-result';

/**
 * MinerU API 适配器。
 *
 * MinerU 通过 docker-compose 中的 mineru-api 独立运行；
 * 后端只负责 HTTP 调用、响应归一化、图片上传和结构化 JSON 归一化。
 */
@Injectable()
export class MineruParserService {
  private readonly config: MineruConfig;

  constructor(private readonly configService: ConfigService) {
    const config = this.configService.get<MineruConfig>(
      MINERU_CONFIG_NAMESPACE,
    );

    if (!config) {
      throw new Error('MinerU 配置未加载');
    }

    this.config = config;
  }

  isEnabledFor(extension: string): boolean {
    return (
      this.config.enabled &&
      this.config.supportedExtensions.includes(extension.toLowerCase())
    );
  }

  async parse(
    file: ParseInput,
    extension: string,
    uploadImage?: ImageUploader,
  ): Promise<ParseResult> {
    const start = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const result = await this.parseV4(
        file,
        extension,
        start,
        controller.signal,
      );
      if (uploadImage) {
        const inline = await externalizeInlineImages(
          result.markdown,
          result.blocks ?? [],
          uploadImage,
        );
        result.markdown = inline.markdown;
        result.blocks = inline.blocks;
        result.assets = [...(result.assets ?? []), ...inline.assets];
      }
      return result;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** MinerU 4.x 上传资源、创建异步任务并下载解析结果。 */
  private async parseV4(
    file: ParseInput,
    extension: string,
    start: number,
    signal: AbortSignal,
  ): Promise<ParseResult> {
    const contentType = this.contentTypeForExtension(extension);
    const sha256sum = createHash('sha256').update(file.buffer).digest('hex');
    const upload = await this.fetchJson(
      '/v1/uploads',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: file.originalname,
          bytes: file.buffer.length,
          mime_type: contentType,
          purpose: 'parse',
          sha256sum,
        }),
        signal,
      },
      '创建上传任务',
    );
    const uploadId = this.toOptionalString(upload.id);
    if (!uploadId) throw new Error('MinerU 4 API 响应中缺少 upload id');

    const completedUpload =
      upload.status === 'completed'
        ? upload
        : await this.uploadAndCompleteV4(
            upload,
            uploadId,
            file.buffer,
            contentType,
            sha256sum,
            signal,
          );
    const fileId = this.toOptionalString(completedUpload.file?.id);
    if (!fileId) {
      throw new Error('MinerU 4 完成上传响应中缺少 file id');
    }

    const job = await this.fetchJson(
      '/v1/parse/jobs',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ source: { type: 'file_id', file_id: fileId } }],
          ocr_mode: this.config.method === 'ocr' ? 'ocr' : 'auto',
          output_formats: ['markdown', 'middle_json', 'structured_content'],
        }),
        signal,
      },
      '创建解析任务',
    );
    const completedJob = await this.waitForV4Job(job, signal);
    const fileResult = Array.isArray(completedJob.files)
      ? completedJob.files[0]
      : undefined;
    if (!fileResult || fileResult.status !== 'completed') {
      const reason = this.toOptionalString(fileResult?.error?.message);
      throw new Error(`MinerU 解析任务失败${reason ? `: ${reason}` : ''}`);
    }

    const outputFiles = fileResult.output_files ?? {};
    const markdown = await this.downloadTextOutput(
      outputFiles.markdown,
      signal,
    );
    if (!markdown.trim())
      throw new Error('MinerU 4 API 响应中未找到 Markdown 输出');
    const middleJson = await this.downloadJsonOutput(
      outputFiles.middle_json,
      signal,
    );
    const structuredContent = await this.downloadJsonOutput(
      outputFiles.structured_content,
      signal,
    );
    const result = {
      md_content: markdown,
      middle_json: middleJson,
      content_list: this.pickStructuredContentList(structuredContent),
    };
    const blocks = this.normalizeApiContentList(result);

    return {
      markdown,
      provider: 'mineru',
      blocks,
      assets: [],
      meta: {
        elapsedMs: Date.now() - start,
        mode: 'api-v4',
        apiUrl: this.config.apiUrl,
        method: this.config.method ?? 'auto',
        blockStats: this.countBlockTypes(blocks),
        task: {
          taskId: completedJob.job_id ?? null,
          status: completedJob.status ?? null,
          tier: completedJob.tier ?? null,
          parserVersion: fileResult.parse?.parser_version ?? null,
          modelUsed: fileResult.parse?.model_used ?? null,
          durationMs: fileResult.parse?.duration_ms ?? null,
        },
        resultKeys: Object.keys(result),
        middleJsonKeys: Object.keys(middleJson),
        pageCount: this.countPages(blocks, middleJson),
        responseKeys: Object.keys(completedJob).slice(0, 20),
      },
    };
  }

  private async uploadAndCompleteV4(
    upload: Record<string, any>,
    uploadId: string,
    buffer: Buffer,
    contentType: string,
    sha256sum: string,
    signal: AbortSignal,
  ) {
    const uploadUrl = this.resolveApiUrl(
      this.toOptionalString(upload.upload_url) ??
        `/v1/uploads/${encodeURIComponent(uploadId)}/content`,
    );
    const uploadResponse = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        ...this.stringHeaders(upload.upload_headers),
      },
      body: new Uint8Array(buffer),
      signal,
    });
    await this.throwOnFailedResponse(uploadResponse, '上传文件');

    return this.fetchJson(
      `/v1/uploads/${encodeURIComponent(uploadId)}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha256sum }),
        signal,
      },
      '完成上传',
    );
  }

  private async waitForV4Job(
    initialJob: Record<string, any>,
    signal: AbortSignal,
  ): Promise<Record<string, any>> {
    const jobId = this.toOptionalString(initialJob.job_id);
    if (!jobId) throw new Error('MinerU 4 API 响应中缺少 job id');

    let job = initialJob;
    while (job.status === 'queued' || job.status === 'running') {
      await this.wait(500, signal);
      job = await this.fetchJson(
        `/v1/parse/jobs/${encodeURIComponent(jobId)}`,
        { signal },
        '查询解析任务',
      );
    }
    if (job.status !== 'completed' && job.status !== 'partial') {
      const reasons = Array.isArray(job.files)
        ? job.files
            .map((file) => this.toOptionalString(file?.error?.message))
            .filter((reason): reason is string => Boolean(reason))
            .join('; ')
        : '';
      throw new Error(
        `MinerU 解析任务状态异常: ${String(job.status ?? 'unknown')}${
          reasons ? `: ${reasons}` : ''
        }`,
      );
    }
    return job;
  }

  private async downloadTextOutput(output: any, signal: AbortSignal) {
    const fileId = this.toOptionalString(output?.file_id);
    if (!fileId) return '';
    const response = await fetch(
      this.buildApiUrl(`/v1/files/${encodeURIComponent(fileId)}/content`),
      { signal },
    );
    await this.throwOnFailedResponse(response, '下载解析结果');
    return response.text();
  }

  private async downloadJsonOutput(output: any, signal: AbortSignal) {
    const text = await this.downloadTextOutput(output, signal);
    if (!text.trim()) return {};
    const parsed = this.safeJsonParse(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('MinerU 4 API 返回的 JSON 输出格式无效');
    }
    return parsed as Record<string, any>;
  }

  private async fetchJson(
    pathname: string,
    init: RequestInit,
    action: string,
  ): Promise<Record<string, any>> {
    const response = await fetch(this.buildApiUrl(pathname), init);
    await this.throwOnFailedResponse(response, action);
    const payload = await response.json();
    if (!payload || typeof payload !== 'object') {
      throw new Error(`MinerU ${action}响应格式无效`);
    }
    return payload as Record<string, any>;
  }

  private async throwOnFailedResponse(response: Response, action: string) {
    if (response.ok) return;
    const body = await response.text();
    throw new Error(
      `MinerU ${action}失败，HTTP ${response.status}: ${body.slice(0, 500)}`,
    );
  }

  private resolveApiUrl(value: string) {
    return new URL(
      value,
      `${this.config.apiUrl.replace(/\/+$/, '')}/`,
    ).toString();
  }

  private stringHeaders(value: unknown): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  }

  private wait(ms: number, signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('MinerU 解析请求超时'));
        },
        { once: true },
      );
    });
  }

  private buildApiUrl(pathname: string): string {
    return `${this.config.apiUrl.replace(/\/+$/, '')}${pathname}`;
  }

  private contentTypeForExtension(extension: string): string {
    switch (extension.toLowerCase()) {
      case 'pdf':
        return 'application/pdf';
      case 'docx':
        return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      case 'pptx':
        return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
      case 'xlsx':
        return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }

    return extensionToContentType(extension);
  }

  private normalizeApiContentList(result: Record<string, any>): ParsedBlock[] {
    const raw = result.content_list ?? result.contentList;
    const value = typeof raw === 'string' ? this.safeJsonParse(raw) : raw;
    const items = Array.isArray(value)
      ? value
      : Array.isArray(value?.content_list)
        ? value.content_list
        : [];

    return items
      .map((item) => this.toParsedBlock(item))
      .filter((block): block is ParsedBlock => Boolean(block));
  }

  /** MinerU 4.x structured_content uses pages[].blocks[] instead of content_list. */
  private pickStructuredContentList(value: Record<string, any>): any[] {
    if (Array.isArray(value?.content_list)) return value.content_list;
    if (Array.isArray(value?.contentList)) return value.contentList;
    if (!Array.isArray(value?.pages)) return [];

    return value.pages.flatMap((page: any) => {
      if (!page || !Array.isArray(page.blocks)) return [];
      return page.blocks.map((block: any) => ({
        ...block,
        page_idx:
          typeof block?.page_idx === 'number' ? block.page_idx : page.page_idx,
      }));
    });
  }

  private safeJsonParse(value: string): any {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private toParsedBlock(item: any): ParsedBlock | null {
    if (!item || typeof item !== 'object') return null;

    const layoutType = this.toOptionalString(
      item.type ?? item.block_type ?? item.category,
    );
    const type = this.normalizeBlockType(layoutType);
    const content = this.pickBlockContent(item);
    const pageIndex = this.pickPageIndex(item);
    const pageNumber = pageIndex != null ? pageIndex + 1 : this.pickPage(item);
    const bbox = this.pickBbox(item);
    const tableHtml = this.toOptionalString(item.table_body);
    const assetPath = this.toOptionalString(item.img_path ?? item.image_path);
    const textLevel =
      typeof item.text_level === 'number' ? item.text_level : null;

    return {
      type,
      layoutType,
      content,
      tableHtml,
      assetPath,
      textLevel,
      pageNumber,
      pageIndex,
      bbox,
    };
  }

  private normalizeBlockType(type: unknown): ParsedBlockType {
    const value = String(type ?? '').toLowerCase();

    if (value.includes('table')) return 'table';
    if (value.includes('formula') || value.includes('equation'))
      return 'formula';
    if (value.includes('image')) return 'image';
    if (value.includes('header')) return 'header';
    if (value.includes('footer')) return 'footer';
    if (value.includes('caption')) return 'caption';
    if (value.includes('title')) return 'title';
    if (value.includes('list')) return 'list';
    if (value.includes('code')) return 'code';
    if (value.includes('text') || value.includes('para')) return 'text';

    return 'unknown';
  }

  private pickBlockContent(item: Record<string, any>): string | undefined {
    /*
     * 结构块字段归一化：
     * - text/header/footer 使用 text；
     * - table 使用 table_body（HTML table）；
     * - image 通常只有 img_path，caption 可能是数组。
     */
    const candidates = [
      item.text,
      item.content,
      item.md,
      item.markdown,
      item.html,
      item.table_body,
      item.latex,
      item.equation,
      this.joinStringList(item.table_caption),
      item.image_caption,
      this.joinStringList(item.image_caption),
      this.joinStringList(item.image_footnote),
      item.caption,
    ];
    const value = candidates.find((candidate) => typeof candidate === 'string');

    return value?.trim() || undefined;
  }

  private pickPageIndex(item: Record<string, any>): number | null {
    return typeof item.page_idx === 'number' ? item.page_idx : null;
  }

  private pickPage(item: Record<string, any>): number | null {
    return typeof item.page === 'number' ? item.page : null;
  }

  private pickBbox(item: Record<string, any>): number[] | null {
    if (!Array.isArray(item.bbox)) return null;

    const bbox = item.bbox
      .map((value) => (typeof value === 'number' ? value : Number(value)))
      .filter((value) => Number.isFinite(value));

    return bbox.length === item.bbox.length ? bbox : null;
  }

  private toOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private joinStringList(value: unknown): string | undefined {
    if (!Array.isArray(value)) return undefined;

    const text = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean)
      .join('\n');

    return text || undefined;
  }

  private countBlockTypes(blocks: ParsedBlock[]): Record<string, number> {
    return blocks.reduce<Record<string, number>>((acc, block) => {
      acc[block.type] = (acc[block.type] ?? 0) + 1;
      return acc;
    }, {});
  }

  private countPages(
    blocks: ParsedBlock[],
    middleJson: Record<string, any>,
  ): number | null {
    const maxBlockPage = blocks.reduce(
      (max, block) => Math.max(max, block.pageNumber ?? 0),
      0,
    );

    if (maxBlockPage > 0) return maxBlockPage;

    return Array.isArray(middleJson.pdf_info)
      ? middleJson.pdf_info.length
      : null;
  }
}
