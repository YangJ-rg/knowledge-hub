import mammoth from 'mammoth';
import { Logger } from '@nestjs/common';
import TurndownService from 'turndown';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { gfm } = require('turndown-plugin-gfm') as {
  gfm: (service: TurndownService) => void;
};
import { cleanMarkdown } from '../utils/markdown.util';
import {
  contentTypeToExtension,
  ImageUploader,
  stripEmptyMarkdownImages,
} from '../utils/image.util';

const logger = new Logger('DocxParser');

export interface ParseDocxOptions {
  /**
   * 若提供，则把 DOCX 中的图片上传后写入 Markdown。
   * 未提供时会移除 HTML 中的图片节点，避免把 base64 图片直接塞进 Markdown。
   */
  uploadImage?: ImageUploader;
}

/**
 * 将 DOCX 解析为 Markdown。
 *
 * 整体流程：
 * 1. mammoth 把 DOCX 转为 HTML（保留标题 / 列表 / 表格等结构）；
 * 2. turndown(+GFM) 把 HTML 转为 Markdown；
 * 3. cleanMarkdown 做换行与空白规范化。
 *
 * styleMap 同时覆盖英文与中文 Word 内置样式名，避免中文版 Word 标题丢失层级。
 */
export async function parseDocx(
  buffer: Buffer,
  options: ParseDocxOptions = {},
): Promise<string> {
  let imageIndex = 0;
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: [
        // 英文样式
        "p[style-name='Title'] => h1:fresh",
        "p[style-name='Subtitle'] => h2:fresh",
        "p[style-name='Heading 1'] => h1:fresh",
        "p[style-name='Heading 2'] => h2:fresh",
        "p[style-name='Heading 3'] => h3:fresh",
        "p[style-name='Heading 4'] => h4:fresh",
        // 中文 Word 内置「标题 N」
        "p[style-name='标题 1'] => h1:fresh",
        "p[style-name='标题 2'] => h2:fresh",
        "p[style-name='标题 3'] => h3:fresh",
        "p[style-name='标题 4'] => h4:fresh",
      ],
      convertImage: options.uploadImage
        ? mammoth.images.imgElement(async (image) => {
            const currentIndex = ++imageIndex;
            const contentType = image.contentType || 'application/octet-stream';
            const extension = contentTypeToExtension(contentType) || '.bin';

            try {
              const bytes = await image.readAsBuffer();
              const url = await options.uploadImage!(
                bytes,
                `docx_img_${currentIndex}${extension}`,
                contentType,
              );

              return { src: url };
            } catch (err) {
              logger.warn(
                `DOCX 图片上传失败: index=${currentIndex}, contentType=${contentType}, err=${err instanceof Error ? err.message : err}`,
              );
              // 返回空 src，后续统一清理成“跳过该图”，不影响整篇文档解析。
              return { src: '' };
            }
          })
        : undefined,
    },
  );

  // mammoth 默认会把图片内联成 data URI；本项目更希望“有存储就上传、无存储就跳过”，
  // 因此在未注入 uploadImage 时主动移除 <img> 节点，避免 Markdown 中出现超长 base64。
  const htmlWithoutImages = options.uploadImage
    ? html
    : html.replace(/<img\b[^>]*>/gi, '');

  const turndown = new TurndownService({
    headingStyle: 'atx', // # 标题
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  // GFM：表格、删除线、任务列表等扩展语法
  turndown.use(gfm);

  const markdown = turndown.turndown(htmlWithoutImages);

  return cleanMarkdown(stripEmptyMarkdownImages(markdown));
}
