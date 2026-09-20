import {
  ConflictException,
  HttpException,
  InternalServerErrorException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager, InjectRepository } from '@nestjs/typeorm';
import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { EntityManager, Repository } from 'typeorm';
import { APP_CONFIG_NAMESPACE, type AppConfig } from '../config/app.config';
import { AuthUserEntity } from './entities/auth-user.entity';
import type { LoginDto } from './dto/login.dto';
import type { RegisterDto } from './dto/register.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly jwtSecret: string;
  private readonly tokenTtlSeconds = 8 * 60 * 60;
  private readonly refreshTokenTtlSeconds = 30 * 24 * 60 * 60;

  constructor(
    @InjectRepository(AuthUserEntity)
    private readonly users: Repository<AuthUserEntity>,
    @InjectEntityManager() private readonly em: EntityManager,
    configService: ConfigService,
  ) {
    this.jwtSecret =
      configService.get<AppConfig>(APP_CONFIG_NAMESPACE)?.security.jwtSecret ??
      '';
  }

  async register(input: RegisterDto) {
    try {
      return await this.em.transaction(async (manager) => {
        const users = manager.getRepository(AuthUserEntity);
        const username = input.username.trim();
        const exists = await users.findOne({ where: { username } });
        if (exists) throw new ConflictException('用户名已存在');
        const email = input.email?.trim().toLowerCase() || null;
        if (email) {
          const emailExists = await users.findOne({ where: { email } });
          if (emailExists) throw new ConflictException('邮箱已被注册');
        }

        const user = users.create({
          id: randomUUID(),
          username,
          displayName: input.displayName?.trim() || username,
          email,
          passwordHash: await this.hashPassword(input.password),
          status: 'active',
          tokenVersion: 1,
        });
        await users.save(user);

        // 所有注册用户都保留默认全权限角色；角色写入失败时整个注册事务回滚，
        // 避免产生“能登录但权限上下文不完整”的半成品账号。
        await this.ensureDefaultUserRole(user.id, manager);
        return this.issueToken(user);
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `注册事务失败：${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw new InternalServerErrorException(
        '注册服务暂不可用，请确认已执行数据库迁移并初始化默认用户角色',
      );
    }
  }

  async login(input: LoginDto) {
    const username = input.username.trim();
    const user = await this.users.findOne({ where: { username } });
    if (!user || user.status !== 'active') {
      throw new UnauthorizedException('用户名或密码错误');
    }
    const valid = await this.verifyPassword(input.password, user.passwordHash);
    if (!valid) throw new UnauthorizedException('用户名或密码错误');
    // 兼容此前创建但尚未完成默认角色分配的账号。
    await this.ensureDefaultUserRole(user.id, this.em);
    return this.issueToken(user, input.remember !== false);
  }

  async refresh(refreshToken: string) {
    const payload = this.verifyToken(refreshToken, 'refresh');
    const userId = typeof payload.sub === 'string' ? payload.sub : '';
    const user = await this.users.findOne({ where: { id: userId } });
    if (
      !user ||
      user.status !== 'active' ||
      payload.tokenVersion !== user.tokenVersion
    ) {
      throw new UnauthorizedException('登录会话已失效，请重新登录');
    }
    return this.issueToken(user, payload.remember !== false);
  }

  async authenticateAccessToken(accessToken: string) {
    const payload = this.verifyToken(accessToken, 'access');
    const userId = typeof payload.sub === 'string' ? payload.sub : '';
    const user = await this.users.findOne({ where: { id: userId } });
    if (
      !user ||
      user.status !== 'active' ||
      payload.tokenVersion !== user.tokenVersion
    ) {
      throw new UnauthorizedException('用户认证已失效');
    }
    return {
      id: user.id,
      username: user.username,
      name: user.displayName,
    };
  }

  private async ensureDefaultUserRole(userId: string, manager: EntityManager) {
    const defaultRole = await manager.query(
      `SELECT id FROM kh_role WHERE code = 'default_user' AND enabled = true LIMIT 1`,
    );
    if (!defaultRole[0]?.id) {
      throw new InternalServerErrorException(
        '默认用户角色未初始化，请先执行数据库迁移',
      );
    }
    await manager.query(
      `UPDATE kh_user_role ur
       SET expires_at = NULL
       FROM kh_role r
       WHERE ur.role_id = r.id
         AND ur.user_id = $1::varchar
         AND ur.scope_type = 'global'
         AND ur.scope_id IS NULL
         AND r.code = 'default_user'`,
      [userId],
    );
    await manager.query(
      `INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
       SELECT $1::uuid, $2::varchar, $3::uuid, 'global'
       WHERE NOT EXISTS (
         SELECT 1
         FROM kh_user_role ur
         JOIN kh_role r ON r.id = ur.role_id
         WHERE ur.user_id = $2::varchar
           AND ur.scope_type = 'global'
           AND ur.scope_id IS NULL
           AND r.code = 'default_user'
       )
       ON CONFLICT DO NOTHING`,
      [randomUUID(), userId, defaultRole[0].id],
    );
  }

  private issueToken(user: AuthUserEntity, remember = true) {
    const now = Math.floor(Date.now() / 1000);
    const common = {
      sub: user.id,
      username: user.username,
      name: user.displayName,
      iat: now,
      tokenVersion: user.tokenVersion,
    };
    return {
      accessToken: this.signJwt({
        ...common,
        jti: randomUUID(),
        type: 'access',
        exp: now + this.tokenTtlSeconds,
      }),
      refreshToken: this.signJwt({
        ...common,
        jti: randomUUID(),
        type: 'refresh',
        remember,
        exp: now + this.refreshTokenTtlSeconds,
      }),
      expiresIn: this.tokenTtlSeconds,
      refreshExpiresIn: this.refreshTokenTtlSeconds,
      remember,
      user: { id: user.id, username: user.username, name: user.displayName },
    };
  }

  private verifyToken(token: string, expectedType: 'access' | 'refresh') {
    if (!this.jwtSecret) {
      throw new UnauthorizedException('JWT 认证未配置签名密钥');
    }
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('登录会话无效');
    const [headerValue, payloadValue, signatureValue] = parts;
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(headerValue, 'base64url').toString());
      payload = JSON.parse(Buffer.from(payloadValue, 'base64url').toString());
    } catch {
      throw new UnauthorizedException('登录会话无效');
    }
    if (header.alg !== 'HS256' || payload.type !== expectedType) {
      throw new UnauthorizedException('登录会话无效');
    }
    const expected = createHmac('sha256', this.jwtSecret)
      .update(`${headerValue}.${payloadValue}`)
      .digest();
    let actual: Buffer;
    try {
      actual = Buffer.from(signatureValue, 'base64url');
    } catch {
      throw new UnauthorizedException('登录会话无效');
    }
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new UnauthorizedException('登录会话无效');
    }
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= now) {
      throw new UnauthorizedException('登录会话已过期，请重新登录');
    }
    return payload;
  }

  private signJwt(payload: Record<string, unknown>) {
    if (!this.jwtSecret) {
      throw new UnauthorizedException('JWT 认证未配置签名密钥');
    }
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const header = encode({ alg: 'HS256', typ: 'JWT' });
    const body = encode(payload);
    const signature = createHmac('sha256', this.jwtSecret)
      .update(`${header}.${body}`)
      .digest('base64url');
    return `${header}.${body}.${signature}`;
  }

  private async hashPassword(password: string) {
    const salt = randomBytes(16).toString('base64url');
    const derived = await this.scryptPassword(password, salt);
    return `scrypt$${salt}$${derived.toString('base64url')}`;
  }

  private async verifyPassword(password: string, encoded: string) {
    const [algorithm, salt, expectedEncoded] = encoded.split('$');
    if (algorithm !== 'scrypt' || !salt || !expectedEncoded) return false;
    const expected = Buffer.from(expectedEncoded, 'base64url');
    const actual = await this.scryptPassword(password, salt);
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }

  private scryptPassword(password: string, salt: string) {
    return new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, (error, derived) => {
        if (error) reject(error);
        else resolve(derived);
      });
    });
  }
}
