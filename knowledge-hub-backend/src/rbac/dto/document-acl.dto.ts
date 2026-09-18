import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class DocumentAclDto {
  @IsIn(['user', 'role', 'team'])
  principalType: 'user' | 'role' | 'team';

  @IsString()
  @MaxLength(128)
  principalId: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  permissionCode?: string;

  @IsOptional()
  @IsIn(['allow'])
  effect?: 'allow';

  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
