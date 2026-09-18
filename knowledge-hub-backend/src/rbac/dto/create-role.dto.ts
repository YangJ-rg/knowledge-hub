import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class CreateRoleDto {
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z][a-z0-9_-]*$/, {
    message: '角色编码只能包含小写字母、数字、下划线和短横线，且必须以字母开头',
  })
  code: string;

  @IsString()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}
