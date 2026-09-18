/**
 * 解析器图片上传回调：
 * 调用方传入图片字节、建议文件名、MIME 类型；
 * 返回一个最终可写入 Markdown 的可访问 URL。
 */
export type ImageUploader = (
  bytes: Buffer,
  fileName: string,
  contentType: string,
) => Promise<string>;

/** 根据 MIME 类型推导扩展名；未知类型时返回空串。 */
export function contentTypeToExtension(contentType: string): string {
  switch (contentType) {
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/gif':
      return '.gif';
    case 'image/webp':
      return '.webp';
    case 'image/svg+xml':
      return '.svg';
    case 'image/bmp':
      return '.bmp';
    case 'image/tiff':
      return '.tiff';
    case 'application/pdf':
      return '.pdf';
    default:
      return '';
  }
}

/** 根据扩展名推导 MIME 类型；未知类型时退回 `application/octet-stream`。 */
export function extensionToContentType(extension: string): string {
  switch (extension.replace(/^\./, '').toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    case 'tif':
    case 'tiff':
      return 'image/tiff';
    default:
      return 'application/octet-stream';
  }
}

/** 生成 Markdown 图片语法；alt 中的 `]` 做基础转义，避免破坏语法。 */
export function buildMarkdownImage(url: string, alt = ''): string {
  const safeAlt = alt.replace(/\]/g, '\\]');
  return `![${safeAlt}](${url})`;
}

/** 清理上传失败后可能留下的空图片节点，如 `![]()` / `![alt]()`。 */
export function stripEmptyMarkdownImages(text: string): string {
  return text.replace(/!\[[^\]]*]\(\s*\)/g, '');
}
