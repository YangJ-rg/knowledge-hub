import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString } from 'class-validator';

/** 上传解析接口的可选表单字段 */
export class UploadParseDto {
  @IsOptional()
  @IsString()
  uploadTaskId?: string;

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @IsString()
  teamId?: string;

  @IsOptional()
  @IsString()
  authorId?: string;

  @IsOptional()
  @IsString()
  tags?: string;

  @IsOptional()
  @IsString()
  remark?: string;

  @IsOptional()
  @IsString()
  createBy?: string;

  @IsOptional()
  @Transform(({ value }) => {
    const rawValue: unknown = value;
    if (rawValue === true || rawValue === 'true' || rawValue === '1') {
      return true;
    }
    if (rawValue === false || rawValue === 'false' || rawValue === '0') {
      return false;
    }
    return rawValue;
  })
  @IsBoolean()
  isPublic?: boolean;
}
