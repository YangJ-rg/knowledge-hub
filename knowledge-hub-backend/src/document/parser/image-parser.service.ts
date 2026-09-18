import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IMAGE_OCR_CONFIG_NAMESPACE,
  type ImageOcrConfig,
} from '../../config/image-ocr.config';
import { IMAGE_OCR_TEXT_PROMPT } from '../../prompts/image-ocr.prompt';
import { getExtension } from './utils/markdown.util';
import { ParseInput, ParseResult, ParsedBlock } from './types/parse-result';

const IMAGE_CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

interface ImageTableResult {
  title?: string | null;
  headers?: string[];
  rows?: string[][];
  markdown?: string;
  confidence?: number | null;
}

interface ImageKeyValueResult {
  key: string;
  value: string;
  confidence?: number | null;
}

interface ImageRegionResult {
  regionType?: string | null;
  description?: string | null;
  text?: string | null;
  bbox?: number[] | null;
  confidence?: number | null;
}

interface ImageStructuredResult {
  imageType?: string;
  summary?: string;
  ocrText?: string;
  tables?: ImageTableResult[];
  keyValues?: ImageKeyValueResult[];
  regions?: ImageRegionResult[];
  objects?: string[];
  warnings?: string[];
  uncertainFields?: ImageKeyValueResult[];
  confidence?: number | null;
  markdown?: string;
}

interface CachedVisionResult {
  modelContent: string;
  structured: ImageStructuredResult | null;
  cachedAt: number;
}

@Injectable()
export class ImageParserService {
  private static readonly CACHE_TTL_MS = 1000 * 60 * 60;
  private static readonly MAX_CACHE_ENTRIES = 128;
  private static readonly visionCache = new Map<string, CachedVisionResult>();

  private readonly logger = new Logger(ImageParserService.name);
  private readonly config: ImageOcrConfig;

  constructor(configService: ConfigService) {
    const imageOcrConfig = configService.get<ImageOcrConfig>(
      IMAGE_OCR_CONFIG_NAMESPACE,
    );
    if (!imageOcrConfig) {
      throw new Error('Image OCR 配置未加载');
    }

    this.config = imageOcrConfig;
  }

  async parse(file: ParseInput): Promise<ParseResult> {
    const start = Date.now();
    const extension = getExtension(file.originalname);
    const contentType =
      IMAGE_CONTENT_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream';
    const imageMeta = this.detectImageMeta(file.buffer, extension, contentType);
    const preprocessing = this.analyzePreprocessing(file.buffer, imageMeta);
    const imageHash = this.hashBuffer(file.buffer);

    if (!this.isEnabled) {
      const markdown = this.fallbackMarkdown(file.originalname, imageMeta);
      return {
        markdown,
        provider: 'image-ocr',
        blocks: [
          {
            type: 'image',
            layoutType: 'image',
            content: markdown,
            assetPath: file.originalname,
          },
        ],
        assets: [
          {
            type: 'image',
            path: file.originalname,
            contentType,
          },
        ],
        meta: {
          ...imageMeta,
          imageHash,
          preprocessing,
          elapsedMs: Date.now() - start,
          ocrEnabled: false,
          ocrProvider: 'none',
        },
      };
    }

    try {
      const cacheKey = this.buildCacheKey(imageHash);
      const cached = this.getCachedVisionResult(cacheKey);
      const modelResult =
        cached ??
        (await this.callVisionModelWithRetry(file, contentType, preprocessing));
      if (!cached) this.setCachedVisionResult(cacheKey, modelResult);

      const { modelContent, structured } = modelResult;
      const markdown = this.structuredToMarkdown(structured, modelContent);
      const normalizedMarkdown = this.normalizeMarkdown(
        markdown,
        file.originalname,
      );
      const analysisMeta = this.toAnalysisMeta(structured);
      const blocks = this.buildImageBlocks(
        file.originalname,
        normalizedMarkdown,
        structured,
      );

      return {
        markdown: normalizedMarkdown,
        provider: 'image-ocr',
        blocks,
        assets: [
          {
            type: 'image',
            path: file.originalname,
            contentType,
          },
        ],
        meta: {
          ...imageMeta,
          imageHash,
          preprocessing,
          elapsedMs: Date.now() - start,
          ocrEnabled: true,
          ocrProvider: 'openai-compatible-vision',
          ocrModel: this.config.model,
          ocrCacheHit: Boolean(cached),
          ...analysisMeta,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `图片识别失败，使用降级内容：name=${file.originalname}, error=${message}`,
      );

      const markdown = this.fallbackMarkdown(
        file.originalname,
        imageMeta,
        message,
      );
      return {
        markdown,
        provider: 'image-ocr',
        blocks: [
          {
            type: 'image',
            layoutType: 'image',
            content: markdown,
            assetPath: file.originalname,
          },
        ],
        assets: [
          {
            type: 'image',
            path: file.originalname,
            contentType,
          },
        ],
        meta: {
          ...imageMeta,
          imageHash,
          preprocessing,
          elapsedMs: Date.now() - start,
          ocrEnabled: true,
          ocrProvider: 'openai-compatible-vision',
          ocrModel: this.config.model,
          ocrError: message,
        },
      };
    }
  }

  get isEnabled() {
    return (
      this.config.enabled && Boolean(this.config.apiKey && this.config.baseUrl)
    );
  }

  private async callVisionModelWithRetry(
    file: ParseInput,
    contentType: string,
    preprocessing: Record<string, unknown>,
  ): Promise<Omit<CachedVisionResult, 'cachedAt'>> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const modelContent = await this.callVisionModel(
          file,
          contentType,
          preprocessing,
        );
        return {
          modelContent,
          structured: this.parseStructuredResult(modelContent),
        };
      } catch (error) {
        lastError = error;
        if (attempt >= 2) break;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `图片识别第 ${attempt} 次失败，准备重试：name=${file.originalname}, error=${message}`,
        );
      }
    }

    throw lastError;
  }

  private async callVisionModel(
    file: ParseInput,
    contentType: string,
    preprocessing: Record<string, unknown>,
  ) {
    const baseUrl = this.config.baseUrl?.replace(/\/$/, '');
    if (!baseUrl) {
      throw new Error('IMAGE_OCR_BASE_URL 未配置');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    const promptMessages = await IMAGE_OCR_TEXT_PROMPT.formatMessages({
      preprocessing: JSON.stringify(preprocessing),
    });
    const systemContent = this.promptMessageContent(promptMessages[0]?.content);
    const userText = this.promptMessageContent(promptMessages[1]?.content);
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.config.apiKey}`,
        'content-type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: this.config.model,
        temperature: 0,
        max_tokens: this.config.maxOutputTokens,
        messages: [
          {
            role: 'system',
            content: systemContent,
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: userText,
              },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${contentType};base64,${file.buffer.toString('base64')}`,
                },
              },
            ],
          },
        ],
      }),
    }).finally(() => clearTimeout(timer));

    if (!response.ok) {
      throw new Error(
        `图片识别接口返回 ${response.status}: ${await response.text()}`,
      );
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((item) =>
          item && typeof item === 'object' && 'text' in item
            ? String((item as { text?: unknown }).text ?? '')
            : '',
        )
        .join('\n');
    }

    throw new Error('图片识别接口响应中没有可用文本');
  }

  private promptMessageContent(content: unknown) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((item) =>
          item && typeof item === 'object' && 'text' in item
            ? String((item as { text?: unknown }).text ?? '')
            : '',
        )
        .join('\n');
    }
    return String(content ?? '');
  }

  private parseStructuredResult(content: string): ImageStructuredResult | null {
    const trimmed = content.trim();
    const candidates = [
      trimmed,
      trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, ''),
    ];

    const objectStart = trimmed.indexOf('{');
    const objectEnd = trimmed.lastIndexOf('}');
    if (objectStart >= 0 && objectEnd > objectStart) {
      candidates.push(trimmed.slice(objectStart, objectEnd + 1));
    }

    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return this.normalizeStructuredResult(
            parsed as Record<string, unknown>,
          );
        }
      } catch {
        // Continue with the next candidate; some providers still wrap JSON.
      }
    }

    return null;
  }

  private normalizeStructuredResult(
    value: Record<string, unknown>,
  ): ImageStructuredResult {
    return {
      imageType: this.optionalString(value.imageType),
      summary: this.optionalString(value.summary),
      ocrText: this.optionalString(value.ocrText),
      tables: this.normalizeTables(value.tables),
      keyValues: this.normalizeKeyValues(value.keyValues),
      regions: this.normalizeRegions(value.regions),
      objects: this.normalizeStringArray(value.objects),
      warnings: this.normalizeStringArray(value.warnings),
      uncertainFields: this.normalizeKeyValues(value.uncertainFields),
      confidence: this.normalizeConfidence(value.confidence),
      markdown: this.optionalString(value.markdown),
    };
  }

  private structuredToMarkdown(
    structured: ImageStructuredResult | null,
    rawContent: string,
  ) {
    if (!structured) return rawContent;

    const sections: string[] = ['# 图片识别内容'];
    if (structured.imageType) {
      sections.push('', '## 图片类型', '', structured.imageType);
    }
    if (structured.summary) {
      sections.push('', '## 图片摘要', '', structured.summary);
    }
    if (typeof structured.confidence === 'number') {
      sections.push('', '## 识别置信度', '', String(structured.confidence));
    }
    if (structured.ocrText) {
      sections.push('', '## OCR 文本', '', structured.ocrText);
    }
    if (structured.keyValues?.length) {
      sections.push(
        '',
        '## 关键信息',
        '',
        '| 字段 | 内容 |',
        '| --- | --- |',
        ...structured.keyValues.map(
          (item) =>
            `| ${this.escapeMarkdownTableCell(item.key)} | ${this.escapeMarkdownTableCell(
              item.value,
            )} |`,
        ),
      );
    }
    structured.tables?.forEach((table, index) => {
      const title = table.title ? `：${table.title}` : '';
      sections.push('', `## 表格 ${index + 1}${title}`, '');
      sections.push(this.tableToMarkdown(table));
    });
    if (structured.regions?.length) {
      sections.push('', '## 图片区域', '');
      structured.regions.forEach((region, index) => {
        const title = region.regionType ?? `区域 ${index + 1}`;
        const confidence =
          typeof region.confidence === 'number'
            ? `；置信度：${region.confidence}`
            : '';
        sections.push(
          `### ${title}`,
          '',
          [region.description, confidence ? confidence.slice(1) : null]
            .filter(Boolean)
            .join('；') || '未提供区域描述。',
        );
        if (region.text) sections.push('', region.text);
        if (region.bbox?.length)
          sections.push('', `bbox：${region.bbox.join(', ')}`);
        sections.push('');
      });
    }
    if (structured.objects?.length) {
      sections.push(
        '',
        '## 主要对象',
        '',
        ...structured.objects.map((item) => `- ${item}`),
      );
    }
    if (structured.warnings?.length) {
      sections.push(
        '',
        '## 注意事项',
        '',
        ...structured.warnings.map((item) => `- ${item}`),
      );
    }
    if (structured.uncertainFields?.length) {
      sections.push(
        '',
        '## 低置信字段',
        '',
        '| 字段 | 内容 | 置信度 |',
        '| --- | --- | --- |',
        ...structured.uncertainFields.map(
          (item) =>
            `| ${this.escapeMarkdownTableCell(item.key)} | ${this.escapeMarkdownTableCell(
              item.value,
            )} | ${item.confidence ?? ''} |`,
        ),
      );
    }

    if (sections.length === 1 && structured.markdown) {
      return structured.markdown;
    }
    if (sections.length === 1) return rawContent;
    if (structured.markdown) {
      sections.push('', '## 补充内容', '', structured.markdown);
    }

    return sections.join('\n');
  }

  private tableToMarkdown(table: ImageTableResult) {
    if (table.markdown?.trim()) return table.markdown.trim();

    const headers = table.headers?.length ? table.headers : [];
    const rows = table.rows?.filter((row) => row.length) ?? [];
    const columnCount = Math.max(
      headers.length,
      ...rows.map((row) => row.length),
      0,
    );
    if (!columnCount) return '未提取到可用表格内容。';

    const normalizedHeaders = Array.from({ length: columnCount }, (_, index) =>
      headers[index] ? headers[index] : `列 ${index + 1}`,
    );
    const lines = [
      `| ${normalizedHeaders.map((cell) => this.escapeMarkdownTableCell(cell)).join(' | ')} |`,
      `| ${Array.from({ length: columnCount }, () => '---').join(' | ')} |`,
      ...rows.map((row) => {
        const cells = Array.from({ length: columnCount }, (_, index) =>
          this.escapeMarkdownTableCell(row[index] ?? ''),
        );
        return `| ${cells.join(' | ')} |`;
      }),
    ];

    return lines.join('\n');
  }

  private buildImageBlocks(
    fileName: string,
    normalizedMarkdown: string,
    structured: ImageStructuredResult | null,
  ): ParsedBlock[] {
    if (!structured) {
      return [
        {
          type: 'image' as const,
          layoutType: 'image',
          content: normalizedMarkdown,
          assetPath: fileName,
        },
      ];
    }

    const blocks: ParsedBlock[] = [
      {
        type: 'image' as const,
        layoutType: 'image-original',
        content: this.originalImageMarkdown(fileName),
        assetPath: fileName,
      },
    ];

    if (structured.summary) {
      blocks.push({
        type: 'text' as const,
        layoutType: 'image-summary',
        content: `## 图片摘要\n\n${structured.summary}`,
        assetPath: fileName,
      });
    }
    if (structured.ocrText) {
      blocks.push({
        type: 'text' as const,
        layoutType: 'image-ocr-text',
        content: `## OCR 文本\n\n${structured.ocrText}`,
        assetPath: fileName,
      });
    }
    if (structured.keyValues?.length) {
      blocks.push({
        type: 'table' as const,
        layoutType: 'image-key-values',
        content: this.keyValuesToMarkdown(structured.keyValues),
        assetPath: fileName,
      });
    }
    structured.tables?.forEach((table, index) => {
      blocks.push({
        type: 'table' as const,
        layoutType: 'image-table',
        content: this.tableToMarkdown(table),
        assetPath: fileName,
        pageIndex: index,
        pageNumber: index + 1,
      });
    });
    structured.regions?.forEach((region, index) => {
      const content = [
        `## 图片区域 ${index + 1}${region.regionType ? `：${region.regionType}` : ''}`,
        '',
        region.description,
        region.text,
      ]
        .filter((item): item is string => Boolean(item?.trim()))
        .join('\n\n');
      if (!content.trim()) return;

      blocks.push({
        type: 'text' as const,
        layoutType: `image-region-${region.regionType ?? 'other'}`,
        content,
        assetPath: fileName,
        bbox: region.bbox,
        pageIndex: index,
        pageNumber: index + 1,
      });
    });
    if (structured.objects?.length) {
      blocks.push({
        type: 'list' as const,
        layoutType: 'image-objects',
        content: structured.objects.map((item) => `- ${item}`).join('\n'),
        assetPath: fileName,
      });
    }
    if (structured.warnings?.length || structured.uncertainFields?.length) {
      const warnings = structured.warnings?.map((item) => `- ${item}`) ?? [];
      const uncertainFields =
        structured.uncertainFields?.map(
          (item) =>
            `- ${item.key}: ${item.value} (${item.confidence ?? '未知'})`,
        ) ?? [];
      blocks.push({
        type: 'list' as const,
        layoutType: 'image-warnings',
        content: [...warnings, ...uncertainFields].join('\n'),
        assetPath: fileName,
      });
    }

    return blocks;
  }

  private keyValuesToMarkdown(keyValues: ImageKeyValueResult[]) {
    return [
      '| 字段 | 内容 | 置信度 |',
      '| --- | --- | --- |',
      ...keyValues.map(
        (item) =>
          `| ${this.escapeMarkdownTableCell(item.key)} | ${this.escapeMarkdownTableCell(
            item.value,
          )} | ${item.confidence ?? ''} |`,
      ),
    ].join('\n');
  }

  private toAnalysisMeta(structured: ImageStructuredResult | null) {
    if (!structured) {
      return {
        imageStructured: false,
      };
    }

    return {
      imageStructured: true,
      imageType: structured.imageType ?? null,
      imageSummary: structured.summary ?? null,
      ocrTextLength: structured.ocrText?.length ?? 0,
      tableCount: structured.tables?.length ?? 0,
      keyValueCount: structured.keyValues?.length ?? 0,
      objectCount: structured.objects?.length ?? 0,
      warningCount: structured.warnings?.length ?? 0,
      confidence: structured.confidence ?? null,
      uncertainFieldCount: structured.uncertainFields?.length ?? 0,
      regionCount: structured.regions?.length ?? 0,
      imageAnalysis: {
        imageType: structured.imageType ?? null,
        summary: structured.summary ?? null,
        confidence: structured.confidence ?? null,
        tables: structured.tables ?? [],
        keyValues: structured.keyValues ?? [],
        regions: structured.regions ?? [],
        objects: structured.objects ?? [],
        warnings: structured.warnings ?? [],
        uncertainFields: structured.uncertainFields ?? [],
      },
    };
  }

  private normalizeTables(value: unknown): ImageTableResult[] {
    if (!Array.isArray(value)) return [];

    return value
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return null;
        }
        const table = item as Record<string, unknown>;
        const normalizedTable: ImageTableResult = {
          title: this.optionalString(table.title) ?? null,
          headers: this.normalizeStringArray(table.headers),
          rows: this.normalizeRows(table.rows),
          markdown: this.optionalString(table.markdown),
          confidence: this.normalizeConfidence(table.confidence),
        };
        return normalizedTable;
      })
      .filter((item): item is ImageTableResult => item !== null);
  }

  private normalizeKeyValues(value: unknown): ImageKeyValueResult[] {
    if (!Array.isArray(value)) return [];

    return value
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return null;
        }
        const pair = item as Record<string, unknown>;
        const key = this.optionalString(pair.key);
        const valueText = this.optionalString(pair.value);
        if (!key || !valueText) return null;
        const normalizedPair: ImageKeyValueResult = {
          key,
          value: valueText,
          confidence: this.normalizeConfidence(pair.confidence),
        };
        return normalizedPair;
      })
      .filter((item): item is ImageKeyValueResult => item !== null);
  }

  private normalizeRegions(value: unknown): ImageRegionResult[] {
    if (!Array.isArray(value)) return [];

    return value
      .map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          return null;
        }
        const region = item as Record<string, unknown>;
        const normalizedRegion: ImageRegionResult = {
          regionType: this.optionalString(region.regionType) ?? null,
          description: this.optionalString(region.description) ?? null,
          text: this.optionalString(region.text) ?? null,
          bbox: this.normalizeBbox(region.bbox),
          confidence: this.normalizeConfidence(region.confidence),
        };
        return normalizedRegion;
      })
      .filter((item): item is ImageRegionResult => item !== null);
  }

  private normalizeRows(value: unknown): string[][] {
    if (!Array.isArray(value)) return [];

    return value
      .map((row) => (Array.isArray(row) ? row.map((cell) => String(cell)) : []))
      .filter((row) => row.length);
  }

  private normalizeStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => this.optionalString(item))
      .filter((item): item is string => Boolean(item));
  }

  private optionalString(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed || undefined;
  }

  private escapeMarkdownTableCell(value: string) {
    return value.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  }

  private normalizeConfidence(value: unknown) {
    const numberValue =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim()
          ? Number(value)
          : null;
    if (numberValue === null || Number.isNaN(numberValue)) return null;
    return Math.max(0, Math.min(1, numberValue));
  }

  private normalizeBbox(value: unknown) {
    if (!Array.isArray(value)) return null;
    const bbox = value
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item));
    return bbox.length === 4 ? bbox : null;
  }

  private normalizeMarkdown(markdown: string, fileName: string) {
    const trimmed = markdown.trim();
    const content = trimmed || '未识别到可用内容。';
    const body = /^#\s/m.test(content)
      ? content
      : `# 图片识别内容\n\n${content}`;
    return `${this.originalImageMarkdown(fileName)}\n\n${body}`;
  }

  private fallbackMarkdown(
    fileName: string,
    imageMeta: Record<string, unknown>,
    reason?: string,
  ) {
    const sizeText =
      imageMeta.width && imageMeta.height
        ? `尺寸：${String(imageMeta.width)} x ${String(imageMeta.height)}`
        : '尺寸：未知';
    const reasonText = reason
      ? `图片识别失败：${reason}`
      : '图片 OCR/视觉识别服务未启用，暂未提取图片文字。';

    return [
      '# 图片识别内容',
      '',
      this.originalImageMarkdown(fileName),
      '',
      `文件名：${fileName}`,
      sizeText,
      '',
      reasonText,
      '',
      '原图已作为文档资产保存，可在文档详情中查看。',
    ].join('\n');
  }

  private originalImageMarkdown(fileName: string) {
    return `![原图](${this.markdownImagePath(fileName)})`;
  }

  private markdownImagePath(fileName: string) {
    return encodeURIComponent(fileName)
      .replace(/%2F/gi, '/')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29');
  }

  private detectImageMeta(
    buffer: Buffer,
    extension: string,
    contentType: string,
  ) {
    const size = this.detectImageSize(buffer, extension);
    const orientation = this.detectExifOrientation(buffer, extension);
    return {
      extension,
      contentType,
      size: buffer.length,
      width: size?.width ?? null,
      height: size?.height ?? null,
      aspectRatio:
        size?.width && size.height
          ? Number((size.width / size.height).toFixed(3))
          : null,
      exifOrientation: orientation,
      needsRotation: orientation != null && ![1, 0].includes(orientation),
    };
  }

  private analyzePreprocessing(
    buffer: Buffer,
    imageMeta: Record<string, unknown>,
  ) {
    const width = typeof imageMeta.width === 'number' ? imageMeta.width : null;
    const height =
      typeof imageMeta.height === 'number' ? imageMeta.height : null;
    const longImage = Boolean(width && height && height / width >= 3);
    const wideImage = Boolean(width && height && width / height >= 3);
    const largeImage = buffer.length > 8 * 1024 * 1024;
    const needsRotation = imageMeta.needsRotation === true;
    const recommendations: string[] = [];

    if (needsRotation) recommendations.push('建议按 EXIF 方向纠正后再识别');
    if (largeImage)
      recommendations.push('建议压缩到较短边 1600-2000 像素后再识别');
    if (longImage) recommendations.push('建议按垂直区域切片识别长图');
    if (wideImage) recommendations.push('建议按水平区域切片识别宽图');

    return {
      applied: ['metadata-detection', 'prompt-region-guidance'],
      recommendations,
      longImage,
      wideImage,
      largeImage,
      needsRotation,
      byteSize: buffer.length,
    };
  }

  private hashBuffer(buffer: Buffer) {
    return createHash('sha256').update(buffer).digest('hex');
  }

  private buildCacheKey(imageHash: string) {
    return `${this.config.model}:${imageHash}`;
  }

  private getCachedVisionResult(cacheKey: string) {
    const cached = ImageParserService.visionCache.get(cacheKey);
    if (!cached) return null;

    if (Date.now() - cached.cachedAt > ImageParserService.CACHE_TTL_MS) {
      ImageParserService.visionCache.delete(cacheKey);
      return null;
    }

    return cached;
  }

  private setCachedVisionResult(
    cacheKey: string,
    result: Omit<CachedVisionResult, 'cachedAt'>,
  ) {
    if (
      ImageParserService.visionCache.size >=
      ImageParserService.MAX_CACHE_ENTRIES
    ) {
      const oldestKey = ImageParserService.visionCache.keys().next().value as
        string | undefined;
      if (oldestKey) ImageParserService.visionCache.delete(oldestKey);
    }

    ImageParserService.visionCache.set(cacheKey, {
      ...result,
      cachedAt: Date.now(),
    });
  }

  private detectImageSize(buffer: Buffer, extension: string) {
    if (extension === 'png' && buffer.length >= 24) {
      return {
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
      };
    }

    if ((extension === 'jpg' || extension === 'jpeg') && buffer.length > 4) {
      return this.detectJpegSize(buffer);
    }

    if (extension === 'gif' && buffer.length >= 10) {
      return {
        width: buffer.readUInt16LE(6),
        height: buffer.readUInt16LE(8),
      };
    }

    if (extension === 'bmp' && buffer.length >= 26) {
      return {
        width: buffer.readInt32LE(18),
        height: Math.abs(buffer.readInt32LE(22)),
      };
    }

    if (extension === 'webp' && buffer.length >= 30) {
      return this.detectWebpSize(buffer);
    }

    return null;
  }

  private detectJpegSize(buffer: Buffer) {
    let offset = 2;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3 && offset + 8 < buffer.length) {
        return {
          height: buffer.readUInt16BE(offset + 5),
          width: buffer.readUInt16BE(offset + 7),
        };
      }
      offset += 2 + length;
    }
    return null;
  }

  private detectExifOrientation(buffer: Buffer, extension: string) {
    if (!['jpg', 'jpeg'].includes(extension) || buffer.length < 20) return null;

    let offset = 2;
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      const marker = buffer[offset + 1];
      const length = buffer.readUInt16BE(offset + 2);
      if (marker === 0xe1) {
        return this.readExifOrientation(
          buffer.subarray(offset + 4, offset + 2 + length),
        );
      }
      offset += 2 + length;
    }

    return null;
  }

  private readExifOrientation(segment: Buffer) {
    if (segment.toString('ascii', 0, 6) !== 'Exif\0\0') return null;

    const tiffOffset = 6;
    const endian = segment.toString('ascii', tiffOffset, tiffOffset + 2);
    const littleEndian = endian === 'II';
    if (!littleEndian && endian !== 'MM') return null;

    const readUInt16 = (offset: number) =>
      littleEndian
        ? segment.readUInt16LE(offset)
        : segment.readUInt16BE(offset);
    const readUInt32 = (offset: number) =>
      littleEndian
        ? segment.readUInt32LE(offset)
        : segment.readUInt32BE(offset);
    const ifdOffset = tiffOffset + readUInt32(tiffOffset + 4);
    if (ifdOffset + 2 > segment.length) return null;

    const entryCount = readUInt16(ifdOffset);
    for (let index = 0; index < entryCount; index += 1) {
      const entryOffset = ifdOffset + 2 + index * 12;
      if (entryOffset + 12 > segment.length) return null;
      const tag = readUInt16(entryOffset);
      if (tag !== 0x0112) continue;
      return readUInt16(entryOffset + 8);
    }

    return null;
  }

  private detectWebpSize(buffer: Buffer) {
    const riff = buffer.toString('ascii', 0, 4);
    const webp = buffer.toString('ascii', 8, 12);
    if (riff !== 'RIFF' || webp !== 'WEBP') return null;

    const type = buffer.toString('ascii', 12, 16);
    if (type === 'VP8X' && buffer.length >= 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }

    if (type === 'VP8 ' && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }

    if (type === 'VP8L' && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }

    return null;
  }
}
