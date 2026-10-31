import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertEvaluationCaseDto {
  @IsOptional()
  @IsArray()
  @IsIn(
    [
      'knowledge_query',
      'business_query',
      'summarize',
      'translate',
      'write',
      'general_qa',
      'memory_update',
    ],
    { each: true },
  )
  expectedTaskTypes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  expectedDependencies?: string[];

  @IsString()
  @MaxLength(160)
  caseKey: string;

  @IsString()
  @MaxLength(4000)
  query: string;

  @IsOptional()
  @IsIn(['auto', 'hybrid', 'graph', 'agentic'])
  mode?: 'auto' | 'hybrid' | 'graph' | 'agentic';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  topK?: number;

  @IsOptional()
  @IsString()
  @MaxLength(12000)
  referenceAnswer?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  answerTerms?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  documentTitles?: string[];

  @IsBoolean()
  refusal: boolean;

  @IsOptional()
  @IsBoolean()
  direct?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsIn(['low', 'medium', 'high'])
  risk?: 'low' | 'medium' | 'high';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remark?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
