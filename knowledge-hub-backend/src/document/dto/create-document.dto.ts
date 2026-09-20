import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
} from 'class-validator';
import { DocumentStatus } from '../entities/document.entity';

/** 创建文档 */
export class CreateDocumentDto {
  /** 标题 */
  @IsString()
  title: string;

  /** Markdown 正文 */
  @IsString()
  content: string;

  /** 解析来源：builtin / mineru */
  @IsOptional()
  @IsString()
  parseProvider?: string;

  /** 解析元信息，由上传解析链路写入，普通创建文档时可为空 */
  @IsOptional()
  parseMeta?: Record<string, unknown>;

  /** 结构化解析块，由 MinerU 等解析器写入 */
  @IsOptional()
  parseBlocks?: unknown[];

  /** 解析资产，例如图片 URL、公式、表格等 */
  @IsOptional()
  parseAssets?: unknown[];

  /** 摘要 */
  @IsOptional()
  @IsString()
  summary?: string;

  /** 分类 ID */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /** 团队 ID */
  @IsOptional()
  @IsString()
  teamId?: string;

  /** 作者 ID */
  @IsOptional()
  @IsString()
  authorId?: string;

  /** 封面图 URL */
  @IsOptional()
  @IsString()
  coverImage?: string;

  /** 标签（逗号分隔） */
  @IsOptional()
  @IsString()
  tags?: string;

  /**
   * 初始状态（兼容旧客户端字段）。文档创建后统一进入草稿/待审核状态，
   * 不允许通过创建接口直接发布。
   */
  @IsOptional()
  @IsEnum(DocumentStatus)
  status?: DocumentStatus;

  /** 备注 */
  @IsOptional()
  @IsString()
  remark?: string;

  /** 是否公开 */
  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;

  /** RBAC 可见性：public / private。未传时根据 isPublic 推导。 */
  @IsOptional()
  @IsString()
  visibility?: 'public' | 'private';

  /** 文档级允许访问角色。 */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedRoleCodes?: string[];

  /** 文档级允许访问用户。 */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedUserIds?: string[];

  /** 文档级允许访问团队。 */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedTeamIds?: string[];

  /** 创建人 ID */
  @IsOptional()
  @IsString()
  createBy?: string;
}
