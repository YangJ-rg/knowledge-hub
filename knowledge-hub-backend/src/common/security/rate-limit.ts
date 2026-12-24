import {
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import {
  APP_CONFIG_NAMESPACE,
  type AppConfig,
  type Bucket,
  rateLimitDefaults as defaults,
} from '../../config/app.config';
import { RedisService } from '../../redis/redis.service';
import type { AuthenticatedRequest } from './auth.types';

export function bucketFor(method: string, route: string): Bucket {
  const path = route.toLowerCase().replace(/\/+$/, '');
  if (/^\/auth\/(login|register)$/.test(path)) return 'login';
  if (path === '/chat/ask/sse') return 'chat';
  const read = method === 'GET' || method === 'HEAD';
  if (
    !read &&
    (/^\/documents(?:\/upload\/parse|\/upload-tasks(?:\/:id\/retry)?|\/:id\/publish)?$/.test(
      path,
    ) ||
      /^\/code\/repositories\/(import-git|:id\/(sync|analysis))$/.test(path) ||
      path === '/graph/code/sync')
  )
    return 'build';
  if (path.startsWith('/graph/')) return 'graph';
  if (
    read &&
    /^\/(documents\/(categories|review-notification)|rbac\/me|skills|rbac\/model-config)$/.test(
      path,
    )
  )
    return 'metadata';
  if (read || path === '/documents/search') return 'query';
  return 'write';
}

export function clientIp(req: Request) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

@Injectable()
export class RateLimiter {
  private readonly logger = new Logger('RateLimit');
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private cleanupAt = 0;
  readonly security: AppConfig['security'];

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.security = config.getOrThrow<AppConfig>(APP_CONFIG_NAMESPACE).security;
  }

  private localHit(key: string, windowMs: number) {
    const now = Date.now();
    if (now >= this.cleanupAt) {
      for (const [id, hit] of this.hits)
        if (hit.resetAt <= now) this.hits.delete(id);
      this.cleanupAt = now + windowMs;
    }
    let hit = this.hits.get(key);
    if (!hit || hit.resetAt <= now) {
      hit = { count: 0, resetAt: now + windowMs };
      this.hits.set(key, hit);
    }
    return { count: ++hit.count, ttlMs: hit.resetAt - now };
  }

  async check(
    req: Request,
    res: Response,
    bucket: Bucket | 'ip',
    userId?: string,
  ) {
    if (!this.security.rateLimitEnabled) return;
    const limit =
      bucket === 'ip'
        ? this.security.rateLimitMax
        : (this.security.rateLimits?.[bucket] ?? defaults[bucket]);
    const scope = userId ? 'user' : 'ip';
    const key = 'v2:' + bucket + ':' + scope + ':' + (userId || clientIp(req));
    const windowMs = this.security.rateLimitWindowMs;
    const { count, ttlMs } =
      (await this.redis.fixedWindowHit(key, windowMs)) ??
      this.localHit(key, windowMs);
    if (count <= limit) return;
    const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    // 只记录路由模板，不输出用户 ID、IP、参数或正文。持续超限时采样。
    if (count === limit + 1 || (count - limit) % 100 === 0) {
      const route = (req.route as { path?: unknown } | undefined)?.path;
      this.logger.warn(
        JSON.stringify({
          status: 429,
          method: req.method,
          route: typeof route === 'string' ? route : 'pre-routing',
          scope,
          bucket,
          count,
          limit,
          retryAfter,
        }),
      );
    }
    return {
      statusCode: 429,
      message: '请求过于频繁，请在 ' + retryAfter + ' 秒后重试',
      retryAfter,
      bucket,
    };
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly limiter: RateLimiter) {}
  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const route = (req.route as { path?: unknown } | undefined)?.path;
    const bucket = bucketFor(
      req.method,
      typeof route === 'string' ? route : req.path,
    );
    const blocked = await this.limiter.check(
      req,
      http.getResponse<Response>(),
      bucket,
      bucket === 'login' ? undefined : req.user?.id,
    );
    if (blocked) throw new HttpException(blocked, 429);
    return true;
  }
}
