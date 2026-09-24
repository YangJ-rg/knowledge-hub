import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import type { RetrievalMode } from '../types/retrieval.types';

export class SearchDocumentDto {
  /** 用户原始问题。 */
  @IsString()
  query: string;

  /** 检索模式：auto 走旧规则路由；agentic 走多工具 Agentic RAG。 */
  @IsOptional()
  @IsIn(['auto', 'hybrid', 'graph', 'agentic'])
  mode?: RetrievalMode;

  /** 最终返回条数，服务层会再次限制在 1~50。 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  topK?: number;

  /** 当前用户 ID，第一版用于路由上下文，后续可接入权限过滤。 */
  @IsOptional()
  @IsString()
  userId?: string;

  /** 当前用户所属团队，后续可用于 teamId 级文档权限过滤。 */
  @IsOptional()
  @Transform(({ value }) => {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return value;

    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  })
  @IsArray()
  @IsString({ each: true })
  teamIds?: string[];

  /** 当前用户角色，预留给管理员/普通用户等差异化检索策略。 */
  @IsOptional()
  @IsString()
  role?: string;

  /** 由服务端 Skill 解析后写入的文档白名单。 */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  documentIds?: string[];

  /** 仅供服务端 Skill 运行时使用，控制 Agentic 链路的 MCP 候选工具。 */
  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  mcpToolBindings?: Array<{ serviceId: string; toolName: string }>;
}
