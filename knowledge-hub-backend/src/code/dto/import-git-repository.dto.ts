import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

/** 从远端 Git 仓库导入时允许的用户输入；实际路径完全由服务端生成。 */
export class ImportGitRepositoryDto {
  /** 支持 https://host/org/repo.git 与 git@host:org/repo.git，不接受本地 file:// 地址。 */
  @IsString()
  @MaxLength(1000)
  @Matches(/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/i, {
    message: 'gitUrl 必须是 HTTPS、SSH 或 git@ 形式的 Git 地址',
  })
  gitUrl: string;

  /** 可选分支；只允许常见 Git 引用字符，防止被当作命令选项。 */
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._/@-]*$/, {
    message: 'branch 只能包含字母、数字、点、下划线、斜杠和短横线',
  })
  branch: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[\u4e00-\u9fffA-Za-z0-9][\u4e00-\u9fffA-Za-z0-9._ -]*$/, {
    message: 'name 只能包含中英文、数字、空格、点、下划线和短横线',
  })
  name?: string;

  /** 仅用于本次克隆，不会写入数据库；支持 PEM 格式私钥。 */
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  sshPrivateKey?: string;

  /** 加密私钥的密码短语；仅在本次克隆期间交给临时 SSH Agent。 */
  @IsOptional()
  @IsString()
  @MaxLength(512)
  sshPassphrase?: string;

  /** 是否直接加入公共代码库；默认仅创建人可见。 */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  isPublic?: boolean;
}
