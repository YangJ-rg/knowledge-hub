import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { PublishedMcpToolBindingDto } from './create-published-mcp-app.dto';

export class UpdatePublishedMcpAppDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @IsString({ each: true }) documentIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => PublishedMcpToolBindingDto) tools?: PublishedMcpToolBindingDto[];
  @IsOptional() @IsInt() @Min(1) @Max(300) rateLimitPerMinute?: number;
  @IsOptional() @IsInt() @Min(1000) @Max(50000) maxResultChars?: number;
}
