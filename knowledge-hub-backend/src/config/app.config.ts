import { registerAs } from '@nestjs/config';

export interface AppSnowflakeConfig {
  workerId: number;
  offset: number;
}

export interface AppConfig {
  host: string;
  port: number;
  snowflake: AppSnowflakeConfig;
  security: AppSecurityConfig;
}

export const APP_CONFIG_NAMESPACE = 'app';

export const rateLimitDefaults = {
  query: 600,
  metadata: 300,
  graph: 120,
  chat: 30,
  build: 20,
  login: 10,
  write: 120,
};
export type Bucket = keyof typeof rateLimitDefaults;

export interface AppSecurityConfig {
  /** 是否要求所有非公开接口携带用户认证。生产环境默认开启。 */
  authRequired: boolean;
  /** JWT HS256 签名密钥；生产环境必须通过密钥管理系统注入。 */
  jwtSecret: string;
  /** 仅允许受信任网关注入 x-user-id，默认关闭。 */
  trustedUserHeaderEnabled: boolean;
  corsOrigins: string[] | true;
  corsCredentials: boolean;
  apiKeyAuthEnabled: boolean;
  apiKey: string;
  rateLimitEnabled: boolean;
  rateLimitWindowMs: number;
  rateLimitMax: number;
  rateLimits?: Record<Bucket, number>;
  trustedProxies?: string[];
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function parseCorsOrigins(value: string | undefined): string[] | true {
  if (!value || value.trim() === '*' || value.trim().toLowerCase() === 'true') {
    return true;
  }
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

/**
 * 从环境变量解析应用级通用配置。
 *
 * 这类配置的特点是：
 * - 不属于某个具体基础设施客户端（如 Postgres / Mongo / RustFS）；
 * - 但又会被应用启动流程或通用工具直接依赖；
 * - 因此统一放到 `app` 命名空间，避免 `main.ts`、雪花 ID 工具等位置继续散落 `process.env`。
 */
export function resolveAppConfigFromEnv(): AppConfig {
  return {
    host: process.env.HOST?.trim() || '127.0.0.1',
    port: Number(process.env.PORT ?? 3000),
    snowflake: {
      workerId: Number(process.env.SNOWFLAKE_WORKER_ID ?? 1),
      offset: Number(process.env.SNOWFLAKE_OFFSET ?? 1704067200000),
    },
    security: {
      authRequired: parseBoolean(
        process.env.AUTH_REQUIRED,
        process.env.NODE_ENV === 'production',
      ),
      jwtSecret: process.env.JWT_SECRET ?? '',
      trustedUserHeaderEnabled: parseBoolean(
        process.env.TRUSTED_USER_HEADER_ENABLED,
        false,
      ),
      corsOrigins: parseCorsOrigins(process.env.CORS_ORIGIN),
      corsCredentials: parseBoolean(process.env.CORS_CREDENTIALS, false),
      apiKeyAuthEnabled: parseBoolean(process.env.API_KEY_AUTH_ENABLED, false),
      apiKey: process.env.API_KEY ?? '',
      rateLimitEnabled: parseBoolean(process.env.RATE_LIMIT_ENABLED, true),
      rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000),
      rateLimitMax: Number(process.env.RATE_LIMIT_MAX || 1800),
      trustedProxies: process.env.TRUSTED_PROXY_IPS?.split(',')
        .map((ip) => ip.trim())
        .filter(Boolean),
      rateLimits: Object.fromEntries(
        Object.entries(rateLimitDefaults).map(([name, limit]) => [
          name,
          Number(
            process.env['RATE_LIMIT_' + name.toUpperCase() + '_MAX'] || limit,
          ),
        ]),
      ) as Record<Bucket, number>,
    },
  };
}

/**
 * 注册应用级配置命名空间。
 *
 * 触发时机：
 * - 应用启动时由 `ConfigModule.forRoot({ load: [...] })` 调用；
 * - 结果以 `app` 为 key 缓存在 Nest 配置容器中，供 `main.ts` 和运行期服务读取。
 *
 * 同时保留 `resolveAppConfigFromEnv()` 这个纯函数，
 * 是为了让像雪花 ID 这类非 Nest Provider 的公共工具也能复用同一套配置来源，
 * 实现“环境变量只在 config 目录出现一次”。
 */
const appConfig = registerAs(APP_CONFIG_NAMESPACE, resolveAppConfigFromEnv);

export default appConfig;
