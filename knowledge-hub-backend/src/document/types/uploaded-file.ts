/**
 * 文档上传接口实际会用到的文件结构。
 *
 * 这里不直接依赖 `Express.Multer.File`，是为了避免不同 TypeScript / Express
 * 类型组合下全局命名空间扩展不稳定，导致编辑器或编译器报
 * `Namespace 'global.Express' has no exported member 'Multer'` 一类错误。
 */
export interface UploadedFile {
  originalname: string;
  size: number;
  buffer: Buffer;
  mimetype?: string;
}
