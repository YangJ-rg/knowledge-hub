import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCodeAnalysisTaskDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  instruction?: string;
}
