import * as path from 'node:path';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MINERU_CONFIG_NAMESPACE,
  type MineruConfig,
} from '../../config/mineru.config';
import { extensionToContentType, type ImageUploader } from './utils/image.util';
import {
  ParsedAsset,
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
      const formData = new FormData();
      formData.append(
        'files',
        new Blob([new Uint8Array(file.buffer)], {
          type: this.contentTypeForExtension(extension),
        }),
        file.originalname,
      );
      formData.append('lang_list', this.config.lang ?? 'ch');
      formData.append('backend', this.config.backend ?? 'pipeline');
      formData.append('parse_method', this.config.method ?? 'auto');
      formData.append('formula_enable', 'true');
      formData.append('table_enable', 'true');
      formData.append('return_md', 'true');
      formData.append('return_middle_json', 'true');
      formData.append('return_model_output', 'false');
      formData.append('return_content_list', 'true');
      formData.append('return_images', uploadImage ? 'true' : 'false');
      formData.append('response_format_zip', 'false');

      const response = await fetch(this.buildApiUrl('/file_parse'), {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw new Error(
          `MinerU API 返回 ${response.status}: ${body.slice(0, 500)}`,
        );
      }

      const payload = await response.json();
      const result = this.pickApiResult(payload, file.originalname);
      const middleJson = this.pickMiddleJson(result);
      let markdown = this.pickMarkdown(result);

      if (!markdown?.trim()) {
        throw new Error('MinerU API 响应中未找到 md_content');
      }

      const blocks = this.normalizeApiContentList(result);
      const assets = uploadImage
        ? await this.uploadApiImages(result, uploadImage)
        : [];
      markdown = this.rewriteApiImageReferences(markdown, assets);

      return {
        markdown,
        provider: 'mineru',
        blocks,
        assets,
        meta: {
          elapsedMs: Date.now() - start,
          mode: 'api',
          apiUrl: this.config.apiUrl,
          backend: this.config.backend ?? 'pipeline',
          method: this.config.method ?? 'auto',
          lang: this.config.lang ?? 'ch',
          blockStats: this.countBlockTypes(blocks),
          task: this.pickTaskMeta(payload),
          resultKeys: Object.keys(result).slice(0, 20),
          middleJsonKeys: Object.keys(middleJson).slice(0, 20),
          pageCount: this.countPages(blocks, middleJson),
          responseKeys: Object.keys(result).slice(0, 20),
        },
      };
    } finally {
      clearTimeout(timeout);
    }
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

  private pickApiResult(
    payload: any,
    originalname: string,
  ): Record<string, any> {
    if (payload?.results && typeof payload.results === 'object') {
      const normalizedName = path.basename(
        originalname,
        path.extname(originalname),
      );
      /*
       * MinerU 3.4.4 实测 results 的 key 是“去扩展名文件名”，例如：
       * - 上传 李先生_28岁_76761.pdf
       * - 返回 results["李先生_28岁_76761"]
       *
       * 这里仍保留 originalname 和 Object.values 兜底，兼容未来版本或多文件响应。
       */
      return (payload.results[originalname] ??
        payload.results[normalizedName] ??
        Object.values(payload.results)[0] ??
        {}) as Record<string, any>;
    }

    return payload && typeof payload === 'object' ? payload : {};
  }

  private pickMarkdown(result: Record<string, any>): string {
    return String(result.md_content ?? result.markdown ?? result.md ?? '');
  }

  private pickMiddleJson(result: Record<string, any>): Record<string, any> {
    const raw = result.middle_json ?? result.middleJson;
    const value = typeof raw === 'string' ? this.safeJsonParse(raw) : raw;

    return value && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {};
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

  private async uploadApiImages(
    result: Record<string, any>,
    uploadImage: ImageUploader,
  ): Promise<ParsedAsset[]> {
    const images = result.images;
    if (!images || typeof images !== 'object') return [];

    const assets: ParsedAsset[] = [];
    for (const [name, value] of Object.entries(images)) {
      if (typeof value !== 'string') continue;

      const match = value.match(/^data:([^;]+);base64,(.+)$/);
      const contentType =
        match?.[1] ?? extensionToContentType(path.extname(name));
      const base64 = match?.[2] ?? value;
      const bytes = Buffer.from(base64, 'base64');
      if (!bytes.length) continue;

      const url = await uploadImage(bytes, path.basename(name), contentType);
      assets.push({
        type: 'image',
        path: name,
        url,
        contentType,
      });
    }

    return assets;
  }

  private rewriteApiImageReferences(
    markdown: string,
    assets: ParsedAsset[],
  ): string {
    return assets.reduce((rewritten, asset) => {
      if (!asset.path || !asset.url) return rewritten;
      return rewritten.replaceAll(asset.path, asset.url);
    }, markdown);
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
     * MinerU 3.4.4 实测：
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

  private pickTaskMeta(payload: any): Record<string, unknown> | null {
    if (!payload || typeof payload !== 'object') return null;

    return {
      taskId: payload.task_id ?? null,
      status: payload.status ?? null,
      backend: payload.backend ?? null,
      fileNames: Array.isArray(payload.file_names) ? payload.file_names : [],
      createdAt: payload.created_at ?? null,
      startedAt: payload.started_at ?? null,
      completedAt: payload.completed_at ?? null,
      statusUrl: payload.status_url ?? null,
      resultUrl: payload.result_url ?? null,
      version: payload.version ?? null,
    };
  }
}
