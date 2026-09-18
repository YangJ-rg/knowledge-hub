import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateEvaluationExperimentDto {
  @IsString()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  createdBy?: string;

  @IsOptional()
  @IsIn(['auto', 'hybrid', 'graph', 'agentic'])
  defaultMode?: 'auto' | 'hybrid' | 'graph' | 'agentic';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  defaultTopK?: number;
}
