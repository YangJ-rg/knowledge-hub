import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class AssignRoleDto {
  @IsString()
  @MaxLength(80)
  roleCode: string;

  @IsOptional()
  @IsIn(['global', 'team', 'knowledge_base', 'document'])
  scopeType?: 'global' | 'team' | 'knowledge_base' | 'document';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  scopeId?: string;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
