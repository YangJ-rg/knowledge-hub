import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { APP_CONFIG_NAMESPACE, type AppConfig } from '../../config/app.config';
import { REQUIRED_PERMISSION_KEY } from './auth.decorator';
import type { AuthenticatedRequest } from './auth.types';
import { AuthorizationService } from '../../rbac/authorization.service';

/** 根据方法元数据执行接口级 RBAC 校验。多个权限采用 OR 语义。 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorization: AuthorizationService,
    configService: ConfigService,
  ) {
    this.authRequired = Boolean(
      configService.get<AppConfig>(APP_CONFIG_NAMESPACE)?.security.authRequired,
    );
  }

  private readonly authRequired: boolean;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required?.length) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    // 本地开发兼容模式允许未认证请求继续访问已有公开功能；生产环境由
    // AuthGuard 强制要求身份，任何带权限元数据的接口均不得匿名调用。
    if (!user) {
      if (!this.authRequired) return true;
      throw new ForbiddenException('当前请求没有用户身份');
    }

    const userContext = await this.authorization.resolveUserContext(
      user.id,
      user.teamIds,
    );
    // JWT 只证明身份，角色与管理员状态始终以数据库最新授权为准。
    user.roleCodes = userContext.roleCodes;
    user.teamIds = userContext.teamIds;
    user.isSystemAdmin = userContext.isSystemAdmin;
    if (
      required.some((permission) =>
        this.authorization.hasPermission(userContext, permission),
      )
    ) {
      return true;
    }
    throw new ForbiddenException('当前用户没有执行该操作的权限');
  }
}
