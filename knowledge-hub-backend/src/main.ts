import { httpTiming } from './observability/http-timing';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { APP_CONFIG_NAMESPACE, type AppConfig } from './config/app.config';
import { RedisService } from './redis/redis.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const appConfig = config.get<AppConfig>(APP_CONFIG_NAMESPACE);

  if (!appConfig) {
    throw new Error('App 配置未加载');
  }

  app.enableCors({
    origin: appConfig.security.corsOrigins,
    credentials: appConfig.security.corsCredentials,
  });
  app.use(httpTiming);
  app.use(createSecurityHeadersMiddleware());
  if (appConfig.security.rateLimitEnabled) {
    const redis = app.get(RedisService);
    app.use(
      createRateLimitMiddleware(
        appConfig.security.rateLimitWindowMs,
        appConfig.security.rateLimitMax,
        redis,
      ),
    );
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  await app.listen(appConfig.port, appConfig.host);
}

function createSecurityHeadersMiddleware() {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=()',
    );
    next();
  };
}

function createRateLimitMiddleware(
  windowMs: number,
  max: number,
  redis: RedisService,
) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const cleanup = setInterval(
    () => {
      const now = Date.now();
      for (const [key, value] of hits) {
        if (value.resetAt <= now) hits.delete(key);
      }
    },
    Math.max(windowMs, 10_000),
  );
  cleanup.unref();

  return async (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const distributedCount = await redis.fixedWindowHit(key, windowMs);
    if (distributedCount !== null) {
      if (distributedCount > max) {
        res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
        res.status(429).json({ statusCode: 429, message: 'Too many requests' });
        return;
      }
      next();
      return;
    }
    const current = hits.get(key);

    if (!current || current.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    current.count += 1;
    if (current.count > max) {
      const retryAfterSeconds = Math.ceil((current.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        statusCode: 429,
        message: 'Too many requests',
      });
      return;
    }

    next();
  };
}
void bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown';
  console.error(`应用启动失败：${message}`);
  process.exit(1);
});
