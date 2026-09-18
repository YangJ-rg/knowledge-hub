import JSZip from 'jszip';
import { Logger } from '@nestjs/common';
import { posix as pathPosix } from 'path';
import { parseOffice } from 'officeparser';
import { cleanMarkdown, toMarkdownTable } from '../utils/markdown.util';
import {
  buildMarkdownImage,
  extensionToContentType,
  ImageUploader,
} from '../utils/image.util';

const logger = new Logger('PptxParser');

export interface ParsePptxOptions {
  /**
   * 若提供，则解析 slide 中引用的图片并上传到对象存储；
   * 未提供时保持当前纯文本/表格输出。
   */
  uploadImage?: ImageUploader;
}

/**
 * 将 PPTX 解析为 Markdown。
 *
 * 优先走自研 ZIP/XML 路径（按幻灯片输出 `## 幻灯片 N` + 标题/正文/表格）；
 * 解压或提取失败时降级到 officeparser AST → md。
 */
export async function parsePptx(
  buffer: Buffer,
  options: ParsePptxOptions = {},
): Promise<string> {
  try {
    return await parsePptxWithZip(buffer, options);
  } catch (err) {
    logger.warn(
      `PPTX 自研解析失败，降级 officeparser: ${err instanceof Error ? err.message : err}`,
    );

    return parsePptxWithOfficeParser(buffer);
  }
}

/** 降级路径：officeparser 统一转 Markdown */
async function parsePptxWithOfficeParser(buffer: Buffer): Promise<string> {
  const ast = await parseOffice(buffer, { fileType: 'pptx' });
  const { value } = await ast.to('md');

  return cleanMarkdown(value ?? '');
}

/**
 * 自研路径：解压 PPTX（OOXML），按 slideN.xml 顺序提取。
 *
 * 单页结构：
 * 1. `## 幻灯片 N`
 * 2. 表格（Markdown table）
 * 3. title / ctrTitle 占位符 → `### 标题`
 * 4. 其余段落正文（已出现在标题中的文本跳过，避免重复）
 *
 * 提取表格后会从 XML 中剔除 `<a:tbl>`，防止单元格文字再出现在正文里。
 */
async function parsePptxWithZip(
  buffer: Buffer,
  options: ParsePptxOptions,
): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => slideNumber(a) - slideNumber(b));

  if (slidePaths.length === 0) {
    throw new Error('未找到 PPTX slide');
  }

  const parts: string[] = [];

  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const xml = await zip.file(slidePath)!.async('string');

    parts.push(`## 幻灯片 ${i + 1}\n`);

    const tables = extractTables(xml);

    for (const table of tables) {
      parts.push(toMarkdownTable(table));
    }

    // 去掉表格区域，避免单元格文本在正文中重复出现
    const bodyXml = xml.replace(/<a:tbl[\s\S]*?<\/a:tbl>/g, '');
    const titleTexts = extractPlaceholderTexts(bodyXml, /ctrTitle|title/i);
    const bodyParagraphs = extractParagraphTexts(bodyXml);
    const used = new Set(titleTexts.map((t) => t.trim()).filter(Boolean));

    for (const t of titleTexts) {
      const text = t.trim();

      if (text) parts.push(`### ${text}\n`);
    }

    const bodyLines: string[] = [];
    for (const t of bodyParagraphs) {
      const text = t.trim();

      if (!text || used.has(text)) continue;

      bodyLines.push(text);
    }

    if (bodyLines.length > 0) {
      parts.push(`${bodyLines.join('\n')}\n\n`);
    }

    if (options.uploadImage) {
      const imageUrls = await extractSlideImageUrls(
        zip,
        slidePath,
        xml,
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

  const result = cleanMarkdown(parts.join('\n'));

  if (!result) {
    throw new Error('PPTX 提取结果为空');
  }

  return result;
}

/**
 * 提取某一页 slide 中通过 relationship 关联的嵌入图片，并保持在 XML 中出现的顺序。
 *
 * 这里只处理 `r:embed` 的本地媒体资源，不处理外链图片或复杂图表导出。
 */
async function extractSlideImageUrls(
  zip: JSZip,
  slidePath: string,
  slideXml: string,
  uploadImage: ImageUploader,
): Promise<string[]> {
  const relsPath = slidePath.replace(/\/([^/]+)$/i, '/_rels/$1.rels');
  const relsFile = zip.file(relsPath);

  if (!relsFile) return [];

  const relsXml = await relsFile.async('string');
  const imageTargets = new Map<string, string>();
  const relBlocks = relsXml.match(/<Relationship\b[^>]*\/?>/gi) ?? [];

  for (const rel of relBlocks) {
    const id = rel.match(/\bId="([^"]+)"/i)?.[1];
    const target = rel.match(/\bTarget="([^"]+)"/i)?.[1];
    const type = rel.match(/\bType="([^"]+)"/i)?.[1];

    if (!id || !target || !type || !/\/image$/i.test(type)) {
      continue;
    }

    imageTargets.set(id, normalizeRelationshipTarget(slidePath, target));
  }

  if (imageTargets.size === 0) return [];

  const orderedTargets: string[] = [];
  const seen = new Set<string>();
  const picBlocks = slideXml.match(/<p:pic[\s\S]*?<\/p:pic>/gi) ?? [];

  for (const pic of picBlocks) {
    const embed = pic.match(/\br:embed="([^"]+)"/i)?.[1];
    const target = embed ? imageTargets.get(embed) : undefined;

    if (target && !seen.has(target)) {
      seen.add(target);
      orderedTargets.push(target);
    }
  }

  const blipRegex = /<a:blip\b[^>]*\br:embed="([^"]+)"/gi;
  let blipMatch: RegExpExecArray | null;

  while ((blipMatch = blipRegex.exec(slideXml)) !== null) {
    const target = imageTargets.get(blipMatch[1]);

    if (target && !seen.has(target)) {
      seen.add(target);
      orderedTargets.push(target);
    }
  }

  const urls: string[] = [];

  for (let index = 0; index < orderedTargets.length; index++) {
    const target = orderedTargets[index];
    const imageFile = zip.file(target);

    if (!imageFile) continue;

    const bytes = await imageFile.async('nodebuffer');
    const extMatch = target.match(/\.([^./]+)$/);
    const extension = extMatch?.[1]?.toLowerCase() ?? 'bin';
    const contentType = extensionToContentType(extension);

    try {
      const url = await uploadImage(
        bytes,
        `pptx_slide_${slideNumber(slidePath)}_img_${index + 1}.${extension}`,
        contentType,
      );

      urls.push(url);
    } catch (err) {
      logger.warn(
        `PPTX 图片上传失败: slide=${slideNumber(slidePath)}, target=${target}, err=${err instanceof Error ? err.message : err}`,
      );
    }
  }

  return urls;
}

/** 从路径 `ppt/slides/slide12.xml` 解析页码，供排序 */
function slideNumber(path: string): number {
  const m = path.match(/slide(\d+)\.xml$/i);
  return m ? Number(m[1]) : 0;
}

/** 将 OOXML relationship target 规范化为 ZIP 内部路径，例如 `../media/image1.png` → `ppt/media/image1.png`。 */
function normalizeRelationshipTarget(basePath: string, target: string): string {
  const decoded = target.replace(/\\/g, '/');
  const baseDir = pathPosix.dirname(basePath);
  return pathPosix.normalize(pathPosix.join(baseDir, decoded));
}

/**
 * 按段落提取文本：同一 `<a:p>` 内的多个 `<a:t>` run 合并，
 * `<a:br/>` 转为换行。
 */
function extractParagraphTexts(xml: string): string[] {
  const paragraphs: string[] = [];
  const pBlocks = xml.match(/<a:p[\s>][\s\S]*?<\/a:p>/g) ?? [];

  for (const p of pBlocks) {
    const text = extractRunsText(p);

    if (text.trim()) paragraphs.push(text);
  }

  return paragraphs;
}

/**
 * 从指定占位符类型的 shape 中提取文本（按段落合并）。
 * typePattern 通常匹配 title / ctrTitle。
 */
function extractPlaceholderTexts(xml: string, typePattern: RegExp): string[] {
  const texts: string[] = [];
  // 按 shape 切开，再看 `<p:ph type="...">`
  const shapes = xml.split(/<p:sp[\s>]/).slice(1);

  for (const shape of shapes) {
    const ph = shape.match(/<p:ph[^>]*\btype="([^"]+)"/i);
    if (!ph || !typePattern.test(ph[1])) continue;
    const paras = extractParagraphTexts(shape);
    const joined = paras.join('\n').trim();
    if (joined) texts.push(joined);
  }
  return texts;
}

/** 从 slide XML 中提取所有 `<a:tbl>`，归一为 string[][][]（多表 → 行 → 单元格） */
function extractTables(xml: string): string[][][] {
  const tables: string[][][] = [];
  const tableBlocks = xml.match(/<a:tbl[\s\S]*?<\/a:tbl>/g) ?? [];

  for (const block of tableBlocks) {
    const rows: string[][] = [];
    const trBlocks = block.match(/<a:tr[\s\S]*?<\/a:tr>/g) ?? [];
    for (const tr of trBlocks) {
      const cells: string[] = [];
      const tcBlocks = tr.match(/<a:tc[\s\S]*?<\/a:tc>/g) ?? [];
      for (const tc of tcBlocks) {
        // 单元格内多段落用空格拼成一格
        const cellParas = extractParagraphTexts(tc);
        cells.push(cellParas.join(' ').trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }

  return tables;
}

/** 收集块内文本 run，并把显式换行 `<a:br/>` 转为 `\n` */
function extractRunsText(xml: string): string {
  let result = '';
  const re = /<a:br\s*\/>|<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g;
  let m: RegExpExecArray | null;

  while ((m = re.exec(xml)) !== null) {
    if (m[0].startsWith('<a:br')) {
      result += '\n';
    } else {
      result += decodeXml(m[1]);
    }
  }

  return result;
}

/** OOXML 文本实体反转义 */
function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}
