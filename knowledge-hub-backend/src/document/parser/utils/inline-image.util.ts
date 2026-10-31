import { createHash } from 'node:crypto';
import type { ParsedAsset, ParsedBlock } from '../types/parse-result';
import { contentTypeToExtension, type ImageUploader } from './image.util';

/** 历史文档的索引视图不包含图片二进制；原始正文仍保留在 MongoDB。 */
export function stripInlineImagePayload<T>(value: T): T {
  if (typeof value === 'string')
    return value.replace(
      /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g,
      'inline-image-omitted',
    ) as T;
  if (Array.isArray(value)) return value.map(stripInlineImagePayload) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        stripInlineImagePayload(item),
      ]),
    ) as T;
  return value;
}

/** 将内嵌图片转为资产 URL，避免 Base64 被分块、向量化或交给图谱抽取。 */
export async function externalizeInlineImages(
  markdown: string,
  blocks: ParsedBlock[],
  upload: ImageUploader,
) {
  const replacements = new Map<string, string>();
  const assets: ParsedAsset[] = [];
  const pattern = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/g;
  const inputs = [
    markdown,
    ...blocks.flatMap((block) => [
      block.content ?? '',
      block.tableHtml ?? '',
      block.assetPath ?? '',
    ]),
  ];
  for (const input of inputs) {
    for (const match of input.matchAll(pattern)) {
      if (replacements.has(match[0])) continue;
      const bytes = Buffer.from(match[2], 'base64');
      if (!bytes.length) continue;
      const name = `inline-${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}${contentTypeToExtension(match[1]) || '.bin'}`;
      const url = await upload(bytes, name, match[1]);
      replacements.set(match[0], url);
      assets.push({ type: 'image', path: name, url, contentType: match[1] });
    }
  }
  const rewrite = (value: string) =>
    value.replace(pattern, (value) => replacements.get(value) ?? value);
  return {
    markdown: rewrite(markdown),
    blocks: blocks.map((block) => ({
      ...block,
      ...(block.content != null ? { content: rewrite(block.content) } : {}),
      ...(block.tableHtml != null
        ? { tableHtml: rewrite(block.tableHtml) }
        : {}),
      ...(block.assetPath != null
        ? { assetPath: rewrite(block.assetPath) }
        : {}),
    })),
    assets,
  };
}
