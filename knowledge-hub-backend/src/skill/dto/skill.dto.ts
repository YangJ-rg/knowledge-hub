import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class SkillToolDto { @IsString() serviceId: string; @IsString() @MinLength(1) @MaxLength(120) toolName: string; }
export class SkillDto {
  @IsString() @MinLength(1) @MaxLength(120) name: string;
  @IsString() @Matches(/^[a-z0-9][a-z0-9-]{0,79}$/) slug: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsString() @MaxLength(12000) instructions: string;
  @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) documentIds: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => SkillToolDto) mcpTools?: SkillToolDto[];
  @IsOptional() @IsObject() memoryPolicy?: Record<string, boolean>;
  @IsOptional() @IsObject() outputPolicy?: Record<string, unknown>;
  @IsOptional() @IsIn(['private', 'public', 'restricted']) visibility?: 'private' | 'public' | 'restricted';
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) allowedUserIds?: string[];
}
