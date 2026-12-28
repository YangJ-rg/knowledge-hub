import { httpTiming } from './observability/http-timing';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { APP_CONFIG_NAMESPACE, type AppConfig } from './config/app.config';
import { RateLimiter } from './common/security/rate-limit';
import type { NestExpressApplication } from '@nestjs/platform-express';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);
  const appConfig = config.get<AppConfig>(APP_CONFIG_NAMESPACE);

  if (!appConfig) {
    throw new Error('App 配置未加载');
  }

  app.enableCors({
    exposedHeaders: ['Retry-After'],
    origin: appConfig.security.corsOrigins,
    credentials: appConfig.security.corsCredentials,
  });
  app.use(httpTiming);
  app.use(createSecurityHeadersMiddleware());
  if (appConfig.security.trustedProxies?.length) {
    app.set('trust proxy', appConfig.security.trustedProxies);
  }
  if (appConfig.security.rateLimitEnabled) {
    const limiter = app.get(RateLimiter);
    app.use(async (req: Request, res: Response, next: NextFunction) => {
      try {
        const blocked = await limiter.check(req, res, 'ip');
        if (blocked) res.status(429).json(blocked);
        else next();
      } catch (error) {
        next(error);
      }
    });
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);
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

void bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown';
  console.error(`应用启动失败：${message}`);
  process.exit(1);
});
