import { IsIn, IsString, Length, IsOptional, Matches } from 'class-validator';
export class ReviewDto {
  @IsIn(['approve', 'reject', 'correct', 'merge', 'split', 'rename'])
  action!: string;
  @IsString() @Length(1, 100) id!: string;
  @IsOptional()
  @IsString()
  @Length(1, 100)
  @Matches(/^[\p{L}\d ._+\-]+$/u)
  value?: string;
}
