import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

export class ModelConfigDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  provider?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' && !value.trim() ? undefined : value,
  )
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  baseUrl?: string;

  @IsString()
  @MaxLength(120)
  model: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
