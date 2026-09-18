import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { APP_CONFIG_NAMESPACE, type AppConfig } from '../../config/app.config';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly enabled: boolean;
  private readonly apiKey: string;

  constructor(configService: ConfigService) {
    const appConfig = configService.get<AppConfig>(APP_CONFIG_NAMESPACE);
    this.enabled = Boolean(appConfig?.security.apiKeyAuthEnabled);
    this.apiKey = appConfig?.security.apiKey ?? '';
  }

  canActivate(context: ExecutionContext): boolean {
    if (!this.enabled) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const token = this.extractToken(request);
    if (token && token === this.apiKey) return true;

    throw new UnauthorizedException('Invalid API key');
  }

  private extractToken(request: Request): string | null {
    const headerValue = request.header('x-api-key');
    if (headerValue) return headerValue;

    const authorization = request.header('authorization');
    if (!authorization) return null;

    const [scheme, token] = authorization.split(/\s+/, 2);
    if (scheme?.toLowerCase() !== 'bearer') return null;

    return token || null;
  }
}
