import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

export class SubmitQaFeedbackDto {
  /** -1 点踩，0 撤销反馈，1 点赞。 */
  @Type(() => Number)
  @IsInt()
  @IsIn([-1, 0, 1])
  rating: -1 | 0 | 1;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}
