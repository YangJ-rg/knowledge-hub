import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/** 读取远端分支所需参数；不需要 branch，因为 branch 正是接口返回内容。 */
export class ListGitBranchesDto {
  @IsString()
  @MaxLength(1000)
  @Matches(/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/i, {
    message: 'gitUrl 必须是 HTTPS、SSH 或 git@ 形式的 Git 地址',
  })
  gitUrl: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  sshPrivateKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  sshPassphrase?: string;
}
