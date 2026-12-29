import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { WorkbookTable } from '../parser/types/parse-result';

export type DocumentContentDocument = HydratedDocument<DocumentContent>;

/**
 * 文档正文（MongoDB）
 * 与 Postgres kh_document 一对一：_id ↔ content_id，documentId ↔ id
 */
@Schema({
  collection: 'document_content',
  timestamps: true,
  versionKey: false,
})
export class DocumentContent {
  /** ObjectId，对应 kh_document.content_id */
  _id: Types.ObjectId;

  /** 关联的文档元数据 ID（kh_document.id） */
  @Prop({ type: String, required: true, index: true })
  documentId: string;

  /** Markdown 正文 */
  @Prop({ type: String, required: true, default: '' })
  content: string;

  /** 正文字符数 */
  @Prop({ type: Number, default: 0 })
  contentLength: number;

  /** 正文摘要 / 预览 */
  @Prop({ type: String, default: '' })
  contentSummary: string;

  /** 解析来源：builtin / mineru，用于排查解析质量和后续检索加权。 */
  @Prop({ type: String, default: 'builtin', index: true })
  parseProvider: string;

  /** 解析观测元信息，例如耗时、块统计、MinerU 降级原因等。 */
  @Prop({ type: Object, default: {} })
  parseMeta: Record<string, unknown>;

  /** 解析出的结构化块，主要来自 MinerU content_list.json。 */
  @Prop({ type: [Object], default: [] })
  parseBlocks: unknown[];

  /** 解析过程中产生或上传的图片、表格、公式等资产。 */
  @Prop({ type: [Object], default: [] })
  parseAssets: unknown[];

  /** 上传服务写入的原件关联。创建和更新 DTO 不接收此字段。 */
  @Prop({ type: Object, default: null })
  originalObject?: { key: string; name: string } | null;

  /** Uploaded workbook locations, kept out of editable parsing metadata. */
  @Prop({ type: [Object], default: undefined })
  workbookTables?: WorkbookTable[];

  /** 版本号 */
  @Prop({ type: Number, default: 1 })
  version: number;

  /** 逻辑删除 */
  @Prop({ type: Boolean, default: false })
  deleted: boolean;
}

export const DocumentContentSchema =
  SchemaFactory.createForClass(DocumentContent);
