import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { Reflector } from '@nestjs/core';
import { APP_CONFIG_NAMESPACE, type AppConfig } from '../../config/app.config';
import type { AuthenticatedRequest, AuthenticatedUser } from './auth.types';
import { PUBLIC_ROUTE_KEY } from './auth.decorator';

/**
 * 统一认证入口。项目不引入重量级 passport 依赖，直接校验标准 JWT HS256。
 * 生产环境必须设置 AUTH_REQUIRED=true 和长度至少 32 的 JWT_SECRET；
 * x-user-id 仅在明确开启 TRUSTED_USER_HEADER_ENABLED 的内网网关场景可用。
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly config: AppConfig['security'];

  constructor(
    configService: ConfigService,
    private readonly reflector: Reflector,
  ) {
    const appConfig = configService.get<AppConfig>(APP_CONFIG_NAMESPACE);
    this.config = appConfig?.security ?? {
      authRequired: false,
      jwtSecret: '',
      trustedUserHeaderEnabled: false,
      corsOrigins: true,
      corsCredentials: false,
      apiKeyAuthEnabled: false,
      apiKey: '',
      rateLimitEnabled: true,
      rateLimitWindowMs: 60_000,
      rateLimitMax: 1800,
    };
  }

  canActivate(context: ExecutionContext): boolean {
    if (
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = this.resolveUser(request);
    if (user) {
      request.user = user;
      return true;
    }

    if (!this.config.authRequired) return true;
    throw new UnauthorizedException('缺少有效的用户认证凭证');
  }

  private resolveUser(request: Request): AuthenticatedUser | undefined {
    const authorization = request.header('authorization');
    if (authorization) {
      const [scheme, token] = authorization.split(/\s+/, 2);
      if (scheme?.toLowerCase() !== 'bearer' || !token) {
        throw new UnauthorizedException('Authorization 必须使用 Bearer Token');
      }
      return this.verifyJwt(token);
    }

    if (this.config.trustedUserHeaderEnabled) {
      const id = request.header('x-user-id')?.trim();
      if (id) {
        return {
          id,
          name: request.header('x-user-name')?.trim(),
          roleCodes: this.parseCsv(request.header('x-role-codes')),
          teamIds: this.parseCsv(request.header('x-team-ids')),
        };
      }
    }
    return undefined;
  }

  private verifyJwt(token: string): AuthenticatedUser {
    if (!this.config.jwtSecret) {
      throw new UnauthorizedException('JWT 认证未配置签名密钥');
    }
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('JWT 格式无效');

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = this.decodeJson(encodedHeader);
    const payload = this.decodeJson(encodedPayload);
    if (header.alg !== 'HS256' || header.typ !== 'JWT') {
      throw new UnauthorizedException('JWT 算法不受支持');
    }

    const expected = createHmac('sha256', this.config.jwtSecret)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest();
    const actual = this.decodeBase64Url(encodedSignature);
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new UnauthorizedException('JWT 签名无效');
    }

    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp === 'number' && payload.exp <= now) {
      throw new UnauthorizedException('JWT 已过期');
    }
    if (payload.type && payload.type !== 'access') {
      throw new UnauthorizedException('JWT 类型无效');
    }
    const id = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!id) throw new UnauthorizedException('JWT 缺少 sub 用户标识');

    return {
      id,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      username:
        typeof payload.username === 'string' ? payload.username : undefined,
      roleCodes: this.parseClaimsArray(payload.roleCodes ?? payload.roles),
      teamIds: this.parseClaimsArray(payload.teamIds ?? payload.teams),
      tokenId: typeof payload.jti === 'string' ? payload.jti : undefined,
      tokenVersion:
        typeof payload.tokenVersion === 'number'
          ? payload.tokenVersion
          : undefined,
      claims: payload,
    };
  }

  private decodeJson(value: string): Record<string, any> {
    try {
      return JSON.parse(this.decodeBase64Url(value).toString('utf8')) as Record<
        string,
        any
      >;
    } catch {
      throw new UnauthorizedException('JWT 内容无效');
    }
  }

  private decodeBase64Url(value: string) {
    return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  }

  private parseClaimsArray(value: unknown) {
    if (Array.isArray(value)) return value.map(String).filter(Boolean);
    if (typeof value === 'string') return this.parseCsv(value);
    return [];
  }

  private parseCsv(value?: string) {
    return String(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
}
