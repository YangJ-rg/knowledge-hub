import ExcelJS from 'exceljs';
import { cleanMarkdown, toMarkdownTable } from '../utils/markdown.util';
import { Logger } from '@nestjs/common';
import {
  buildMarkdownImage,
  extensionToContentType,
  ImageUploader,
} from '../utils/image.util';

const logger = new Logger('XlsxParser');

export interface ParseXlsxOptions {
  /**
   * 若提供，则把工作表中嵌入的图片上传到对象存储，
   * 并在对应 sheet 的 Markdown 末尾追加图片链接。
   */
  uploadImage?: ImageUploader;
}

/**
 * 将 XLSX 解析为 Markdown。
 *
 * 整体流程：
 * 1. exceljs 加载工作簿；
 * 2. 每个 Sheet → `## SheetName` + Markdown 表格（首行作表头）；
 * 3. 单元格值经 cellToString 统一成字符串（公式取 result、富文本拼接等）；
 * 4. 列数按整表最大列对齐后交给 toMarkdownTable。
 *
 * 空 Sheet 仍保留标题与空行，避免丢 sheet 名信息。
 * 调用方（FileParserService）在 exceljs 失败时会降级 officeparser。
 */
export async function parseXlsx(
  buffer: Buffer,
  options: ParseXlsxOptions = {},
): Promise<string> {
  const workbook = new ExcelJS.Workbook();

  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

  const parts: string[] = [];

  for (const sheet of workbook.worksheets) {
    parts.push(`## ${sheet.name}\n`);

    const rows: string[][] = [];

    // 保留空行作为段落分隔：连续的非空行会合并成一个 Markdown 表格，
    // 遇到空行则结束当前表格块，再开始下一块。
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const values = row.values as Array<ExcelJS.CellValue | undefined>;
      const cells: string[] = [];
      // exceljs row.values 下标从 1 开始；actualCellCount 可能小于稀疏行的真实末列
      const last = Math.max(row.actualCellCount, (values?.length ?? 1) - 1);

      if (last === 0) {
        if (rows.length > 0 && rows[rows.length - 1].length > 0) {
          rows.push([]);
        }

        return;
      }

      for (let c = 1; c <= last; c++) {
        cells.push(cellToString(row.getCell(c).value));
      }

      rows.push(cells);
    });

    const blocks: string[][][] = [];
    let currentBlock: string[][] = [];

    for (const row of rows) {
      if (row.length === 0) {
        if (currentBlock.length > 0) {
          blocks.push(currentBlock);
          currentBlock = [];
        }

        continue;
      }

      currentBlock.push(row);
    }

    if (currentBlock.length > 0) {
      blocks.push(currentBlock);
    }

    if (blocks.length === 0) {
      parts.push('\n');
    } else {
      for (const block of blocks) {
        const maxCols = block.reduce(
          (max, row) => Math.max(max, row.length),
          0,
        );

        if (maxCols === 0) {
          continue;
        }

        // 各行列数可能不等，右侧补空串再出表
        const normalized = block.map((r) => {
          const copy = [...r];

          while (copy.length < maxCols) copy.push('');

          return copy;
        });

        parts.push(toMarkdownTable(normalized));
      }
    }

    if (options.uploadImage) {
      const imageUrls = await extractSheetImageUrls(
        workbook,
        sheet,
        options.uploadImage,
      );

      for (const url of imageUrls) {
        parts.push(`${buildMarkdownImage(url)}\n`);
      }

      if (imageUrls.length > 0) {
        parts.push('\n');
      }
    }
  }

  return cleanMarkdown(parts.join('\n'));
}

/** 提取某个 sheet 中嵌入的图片并上传，保持 exceljs 返回的图片顺序。 */
async function extractSheetImageUrls(
  workbook: ExcelJS.Workbook,
  sheet: ExcelJS.Worksheet,
  uploadImage: ImageUploader,
): Promise<string[]> {
  const images = sheet.getImages();

  if (!images.length) return [];

  const urls: string[] = [];
  const seen = new Set<number>();

  for (let index = 0; index < images.length; index++) {
    const imageRef = images[index];
    const imageId = Number(imageRef.imageId);

    if (!Number.isFinite(imageId) || seen.has(imageId)) continue;

    seen.add(imageId);

    const media = workbook.getImage(imageId);

    if (!media?.buffer) continue;

    const bytes = Buffer.from(media.buffer);

    if (!bytes.length) continue;

    const extension = media.extension?.toLowerCase() || 'bin';
    const contentType = extensionToContentType(extension);

    try {
      const url = await uploadImage(
        bytes,
        `xlsx_${sanitizeSheetName(sheet.name)}_img_${index + 1}.${extension}`,
        contentType,
      );

      urls.push(url);
    } catch (err) {
      logger.warn(
        `XLSX 图片上传失败: sheet=${sheet.name}, imageId=${imageId}, err=${err instanceof Error ? err.message : err}`,
      );
    }
  }

  return urls;
}

/**
 * 将 exceljs 单元格值转为展示用字符串。
 *
 * 兼容：原始类型、Date、公式（取 result）、超链接（取 text）、富文本、共享公式。
 * 无法识别的对象退回空串，避免把 `[object Object]` 这类噪声写进 Markdown。
 */
function cellToString(value: ExcelJS.CellValue): string {
  if (value == null) return '';

  if (typeof value === 'string') return value;

  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : String(value);
  }

  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();

  if (typeof value === 'object') {
    // 公式单元格：优先展示计算结果
    if ('result' in value && value.result != null) {
      return cellToString(value.result);
    }
    // 超链接等：{ text, hyperlink }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    // 富文本：拼接各 run
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((t) => t.text).join('');
    }
    // 仅有公式、尚未/无法拿到 result
    if ('sharedFormula' in value || 'formula' in value) {
      const result = (value as { result?: ExcelJS.CellValue }).result;
      return result != null ? cellToString(result) : '';
    }
  }

  return '';
}

/** sheet 名可能包含空格/特殊字符，这里清洗后再参与对象 key 命名。 */
function sanitizeSheetName(name: string): string {
  return (name || 'sheet').replace(/[^\w\u4e00-\u9fff.-]+/g, '_').slice(0, 48);
}
