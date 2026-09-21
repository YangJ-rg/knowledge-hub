import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class PublishedMcpToolBindingDto {
  @IsString() serviceId: string;
  @IsString() @MinLength(1) @MaxLength(120) toolName: string;
  @IsOptional() @Transform(({ value }) => typeof value === 'string' && !value.trim() ? undefined : value?.trim()) @IsString() @Matches(/^[a-zA-Z0-9_-][a-zA-Z0-9_-]{0,119}$/) publicToolName?: string;
}

export class CreatePublishedMcpAppDto {
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsString() @Matches(/^[a-z0-9][a-z0-9-]{0,79}$/) slug: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({ each: true }) documentIds: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => PublishedMcpToolBindingDto) tools?: PublishedMcpToolBindingDto[];
  @IsOptional() @IsInt() @Min(1) @Max(300) rateLimitPerMinute?: number;
  @IsOptional() @IsInt() @Min(1000) @Max(50000) maxResultChars?: number;
}
