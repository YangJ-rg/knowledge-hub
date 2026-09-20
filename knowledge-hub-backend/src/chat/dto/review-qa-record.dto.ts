import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { QaReviewStatus } from '../entities/qa-record.entity';

export class ReviewQaRecordDto {
  @IsIn(['approved', 'rejected'])
  status: Extract<QaReviewStatus, 'approved' | 'rejected'>;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  comment?: string;
}
