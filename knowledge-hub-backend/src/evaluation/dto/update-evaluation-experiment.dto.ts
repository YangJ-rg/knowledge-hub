import { PartialType } from '@nestjs/mapped-types';
import { IsIn, IsOptional } from 'class-validator';
import { CreateEvaluationExperimentDto } from './create-evaluation-experiment.dto';

export class UpdateEvaluationExperimentDto extends PartialType(
  CreateEvaluationExperimentDto,
) {
  @IsOptional()
  @IsIn(['draft', 'active', 'archived'])
  status?: 'draft' | 'active' | 'archived';
}
