import ExcelJS from 'exceljs';
import { cleanMarkdown, toMarkdownTable } from '../utils/markdown.util';
import type { WorkbookTable } from '../types/parse-result';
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
  workbookTables?: WorkbookTable[];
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
  const tables = new Map<number, Pick<WorkbookTable, 'sheet' | 'range'>>();

  for (const sheet of workbook.worksheets) {
    parts.push(`## ${sheet.name}\n`);

    const merges = sheet.model.merges ?? [];
    const rows: { number: number; cells: string[] }[] = [];

    // 保留空行作为段落分隔：连续的非空行会合并成一个 Markdown 表格，
    // 遇到空行则结束当前表格块，再开始下一块。
    sheet.eachRow({ includeEmpty: true }, (row) => {
      const values = row.values as Array<ExcelJS.CellValue | undefined>;
      const cells: string[] = [];
      // exceljs row.values 下标从 1 开始；actualCellCount 可能小于稀疏行的真实末列
      const last = Math.max(row.actualCellCount, (values?.length ?? 1) - 1);

      if (last === 0) {
        if (rows.length > 0 && rows[rows.length - 1].cells.length > 0) {
          rows.push({ number: row.number, cells: [] });
        }

        return;
      }

      for (let c = 1; c <= last; c++) {
        cells.push(cellToString(row.getCell(c).value));
      }

      rows.push({ number: row.number, cells });
    });

    const blocks: (typeof rows)[] = [];
    let currentBlock: typeof rows = [];

    for (const row of rows) {
      if (row.cells.length === 0) {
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
          (max, row) => Math.max(max, row.cells.length),
          0,
        );

        if (maxCols === 0) {
          continue;
        }

        // 各行列数可能不等，右侧补空串再出表
        const normalized = block.map((r) => {
          const copy = [...r.cells];

          while (copy.length < maxCols) copy.push('');

          return copy;
        });

        const range = worksheetRange(sheet, merges, block, maxCols);
        if (range) tables.set(parts.length, { sheet: sheet.name, range });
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

  const markdown = cleanMarkdown(parts.join('\n'));
  if (options.workbookTables) {
    let cursor = 0;
    for (const [index, part] of parts.entries()) {
      const text = cleanMarkdown(part);
      if (!text) continue;
      const startOffset = markdown.indexOf(text, cursor);
      if (startOffset < 0) break;
      cursor = startOffset + text.length;
      const table = tables.get(index);
      if (table) options.workbookTables.push({ ...table, startOffset, endOffset: cursor });
    }
  }
  return markdown;
}

function worksheetRange(
  sheet: ExcelJS.Worksheet,
  merges: string[],
  rows: { number: number; cells: string[] }[],
  maxCols: number,
) {
  let top = rows[0].number;
  let bottom = rows[rows.length - 1].number;
  let left = maxCols + 1;
  let right = 0;
  for (const row of rows) {
    row.cells.forEach((value, index) => {
      if (!value.trim()) return;
      left = Math.min(left, index + 1);
      right = Math.max(right, index + 1);
    });
  }
  if (!right) return undefined;

  // A merged value belongs to the entire rectangle in the original workbook.
  for (const merge of merges) {
    const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(merge);
    if (!match) continue;
    const [, firstColumn, firstRow, lastColumn, lastRow] = match;
    const columnNumber = (name: string) =>
      [...name].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0);
    const mergeLeft = columnNumber(firstColumn);
    const mergeRight = columnNumber(lastColumn);
    if (+firstRow > bottom || +lastRow < top || mergeLeft > right || mergeRight < left) continue;
    top = Math.min(top, +firstRow);
    bottom = Math.max(bottom, +lastRow);
    left = Math.min(left, mergeLeft);
    right = Math.max(right, mergeRight);
  }

  const start = sheet.getCell(top, left).address;
  const end = sheet.getCell(bottom, right).address;
  return start === end ? start : `${start}:${end}`;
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
