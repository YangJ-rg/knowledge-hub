import type { WorkbookTable } from './types/parse-result';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { RustfsService } from '../../storage/rustfs.service';
import { parseDocx } from './parsers/docx.parser';
import { parsePdf } from './parsers/pdf.parser';
import { parsePlainText } from './parsers/plain-text.parser';
import { parsePptx } from './parsers/pptx.parser';
import { parseXlsx } from './parsers/xlsx.parser';
import { getExtension } from './utils/markdown.util';
import { ImageUploader } from './utils/image.util';
import { MineruParserService } from './mineru-parser.service';
import { ImageParserService } from './image-parser.service';
import { ParseInput, ParseResult } from './types/parse-result';

/** 支持解析的文件扩展名 */
const SUPPORTED_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'xlsx',
  'pptx',
  'txt',
  'md',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
]);

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'tif',
  'tiff',
]);

/**
 * 文件 → Markdown 解析服务。
 *
 * 复杂文档优先交给 Docker MinerU API；失败后再按扩展名分发到内置 parser。
 * 解析器在对象存储可用时会注入图片上传回调。
 * 解析结果为空或格式不支持时抛 BadRequestException。
 */
@Injectable()
export class FileParserService {
  private readonly logger = new Logger(FileParserService.name);

  constructor(
    private readonly rustfs: RustfsService,
    private readonly mineruParser: MineruParserService,
    private readonly imageParser: ImageParserService,
  ) {}

  /** 是否为已支持的扩展名（大小写不敏感） */
  isSupported(extension: string): boolean {
    return SUPPORTED_EXTENSIONS.has(extension?.toLowerCase());
  }

  /** 逗号分隔的支持格式列表，用于错误提示 */
  supportedList(): string {
    return [...SUPPORTED_EXTENSIONS].join(', ');
  }

  /**
   * 将上传文件解析为 Markdown 字符串。
   *
   * - pdf / docx / pptx / xlsx：MinerU 开启时优先走 mineru-api，失败降级内置 parser
   * - txt / md：直接按 UTF-8 读取
   */
  async parse(file: ParseInput): Promise<string> {
    return (await this.parseDetailed(file)).markdown;
  }

  /**
   * 将上传文件解析为结构化结果。
   *
   * 当前对外接口仍只使用 Markdown；但这里保留 provider / blocks / assets / meta，
   * 目的是让 MinerU 的 JSON 结构后续可以继续进入 chunk 元数据、ES 字段和知识图谱入库。
   */
  async parseDetailed(file: ParseInput): Promise<ParseResult> {
    const extension = getExtension(file.originalname);
    const uploadImage = this.createImageUploader(extension);

    if (!this.isSupported(extension)) {
      throw new BadRequestException(
        `不支持的文件格式: ${extension || '(无扩展名)'}，支持的格式: ${this.supportedList()}`,
      );
    }

    if (!file.buffer?.length) {
      throw new BadRequestException('文件内容为空，无法解析');
    }

    const start = Date.now();
    let mineruFallbackReason: string | null = null;

    if (IMAGE_EXTENSIONS.has(extension)) {
      const result = await this.imageParser.parse(file);
      this.logger.log(
        `图片解析完成: name=${file.originalname}, format=${extension}, chars=${result.markdown.length}, ocr=${String(result.meta?.ocrEnabled ?? false)}, elapsed=${Date.now() - start}ms`,
      );

      return result;
    }

    if (this.mineruParser.isEnabledFor(extension)) {
      try {
        const result = await this.mineruParser.parse(
          file,
          extension,
          uploadImage,
        );

        this.logger.log(
          `MinerU 解析成功: name=${file.originalname}, format=${extension}, chars=${result.markdown.length}, elapsed=${Date.now() - start}ms`,
        );

        if (!result.markdown?.trim()) {
          throw new BadRequestException(
            '文件解析结果为空，请确认文件包含可提取的文本内容',
          );
        }

        return result;
      } catch (error) {
        mineruFallbackReason =
          error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `MinerU 解析失败，降级内置 parser: name=${file.originalname}, format=${extension}, error=${mineruFallbackReason}`,
        );
      }
    }

    let markdown: string;
    const workbookTables: WorkbookTable[] = [];

    switch (extension) {
      case 'docx':
        markdown = await parseDocx(file.buffer, { uploadImage });

        break;
      case 'pdf':
        markdown = await parsePdf(file.buffer, {
          // 存储未启用时不传 uploadImage，PDF 仅输出文本/表格
          uploadImage,
        });
        break;
      case 'pptx':
        markdown = await parsePptx(file.buffer, { uploadImage });
        break;
      case 'xlsx':
        markdown = await this.parseXlsxWithFallback(
          file.buffer,
          workbookTables,
          uploadImage,
        );
        break;
      case 'txt':
      case 'md':
        markdown = parsePlainText(file.buffer);
        break;
      default:
        throw new BadRequestException(`不支持的文件格式: ${extension}`);
    }

    const elapsed = Date.now() - start;

    this.logger.log(
      `文件解析完成: name=${file.originalname}, format=${extension}, provider=builtin, chars=${markdown.length}, elapsed=${elapsed}ms`,
    );

    if (!markdown?.trim()) {
      throw new BadRequestException(
        '文件解析结果为空，请确认文件包含可提取的文本内容',
      );
    }

    return {
      markdown,
      provider: 'builtin',
      ...(workbookTables.length ? { workbookTables } : {}),
      meta: {
        elapsedMs: elapsed,
        mineruFallbackReason,
      },
    };
  }

  /**
   * XLSX：exceljs 优先（结构化表格 Markdown）；
   * 失败时降级 officeparser AST → md，保证兼容异常/损坏文件。
   */
  private async parseXlsxWithFallback(
    buffer: Buffer,
    workbookTables: WorkbookTable[],
    uploadImage?: ImageUploader,
  ): Promise<string> {
    try {
      const start = Date.now();
      const result = await parseXlsx(buffer, { uploadImage, workbookTables });

      this.logger.log(
        `XLSX(exceljs) 解析成功: chars=${result.length}, elapsed=${Date.now() - start}ms`,
      );

      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      this.logger.warn(`XLSX(exceljs) 解析失败，降级 officeparser: ${message}`);

      const { parseOffice } = await import('officeparser');
      const ast = await parseOffice(buffer, { fileType: 'xlsx' });
      const { value } = await ast.to('md');

      return value ?? '';
    }
  }

  /** 为需要图片上传的解析器生成统一回调；对象存储未启用时返回 undefined。 */
  private createImageUploader(extension: string): ImageUploader | undefined {
    if (!this.rustfs.isEnabled()) {
      return undefined;
    }

    return (bytes, fileName, contentType) =>
      this.rustfs.uploadBytes(bytes, {
        fileName,
        contentType,
        prefix: `${extension}-images`,
      });
  }
}
