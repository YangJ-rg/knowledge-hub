import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateUploadTaskDto {
  @IsString()
  @MaxLength(500)
  fileName: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50 * 1024 * 1024)
  fileSize: number;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contentType?: string;

  @IsString()
  @MaxLength(128)
  userId: string;
}
