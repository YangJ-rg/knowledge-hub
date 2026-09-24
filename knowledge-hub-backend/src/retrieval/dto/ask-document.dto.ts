import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { SearchDocumentDto } from './search-document.dto';

/** 文档问答接口参数：继承检索参数，再补充回答阶段的证据数量控制。 */
export class AskDocumentDto extends SearchDocumentDto {
  /** 已发布 Skill 的 ID，运行时会重新验证资源 ACL 和 MCP 所有权。 */
  @IsOptional()
  @IsUUID()
  skillId?: string;

  /** 服务端运行时字段，不能由客户端信任或持久化。 */
  @IsOptional()
  @IsString()
  skillInstructions?: string;
  /**
   * 问答证据域：knowledge 走原文档 RAG；code 只走受控代码静态索引。
   * auto 目前等同 knowledge，避免已有调用在升级后意外混入源码内容。
   */
  @IsOptional()
  @IsIn(['knowledge', 'code', 'auto'])
  knowledgeScope?: 'knowledge' | 'code' | 'auto';

  /** 代码模式下要查询的代码库；未传时兼容地使用默认本地代码库。 */
  @IsOptional()
  @IsUUID()
  codeRepositoryId?: string;

  /** 最多交给大模型的引用片段数量，避免 context 被低质量长尾结果撑大。 */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  maxCitations?: number;
}
