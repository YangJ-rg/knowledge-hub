import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class QueryGraphDto {
  @IsOptional()
  @IsString()
  keyword?: string;

  @IsOptional()
  @IsString()
  nodeType?: string;

  @IsOptional()
  @IsString()
  categoryId?: string;

  /** all：混合展示；document：仅文档图谱；code：仅代码图谱。 */
  @IsOptional()
  @IsString()
  source?: 'all' | 'document' | 'code';

  /** 从节点管理进入全局图谱时使用，按节点 ID 精确定位所属图谱。 */
  @IsOptional()
  @IsString()
  focusNodeId?: string;

  /** 探索只需要画布子图，避免每次展开或导出时重复统计。 */
  @IsOptional()
  @IsIn(['1'])
  subgraph?: '1';

  @IsOptional()
  @IsIn(['1'])
  exportCheck?: '1';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(10)
  @Max(160)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}
