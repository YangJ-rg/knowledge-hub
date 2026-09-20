import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';

export class LoginDto {
  @IsString()
  @Length(3, 64)
  username: string;

  @IsString()
  @Length(8, 128)
  password: string;

  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}
