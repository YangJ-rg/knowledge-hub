import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/** 文档列表查询 */
export class QueryDocumentDto {
  /** 关键词：文档名称 / 上传人（模糊） */
  @IsOptional()
  @IsString()
  keyword?: string;

  /** 标题（模糊） */
  @IsOptional()
  @IsString()
  title?: string;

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

  /** 当前用户 ID：用于只返回本人可见或公共文档 */
  @IsOptional()
  @IsString()
  userId?: string;

  /** 当前用户所属团队；列表接口兼容前端上下文参数，但不作为文档可见性条件 */
  @IsOptional()
  @IsString()
  teamIds?: string;

  /** 查询范围：mine 仅本人上传，public 仅公共，visible 当前用户可见 */
  @IsOptional()
  @IsIn(['mine', 'public', 'visible'])
  scope?: 'mine' | 'public' | 'visible';

  /** 状态 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  status?: number;

  /** 页码，从 1 开始 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  /** 每页条数 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}
