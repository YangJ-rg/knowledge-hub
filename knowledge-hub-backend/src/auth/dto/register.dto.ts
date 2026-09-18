import {
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

export class RegisterDto {
  @IsString()
  @Length(3, 64)
  @Matches(/^[a-zA-Z0-9_\u4e00-\u9fa5-]+$/, {
    message: '用户名仅支持中文、字母、数字、下划线和连字符',
  })
  username: string;

  @IsString()
  @Length(8, 128)
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message: '密码至少包含字母和数字',
  })
  password: string;

  @IsOptional()
  @IsString()
  @Length(2, 100)
  displayName?: string;

  @IsOptional()
  @IsEmail({}, { message: '请输入有效的企业邮箱' })
  @Length(5, 255)
  email?: string;
}
