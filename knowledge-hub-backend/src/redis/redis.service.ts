import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import {
  SHORT_TERM_MEMORY_CONFIG_NAMESPACE,
  type ShortTermMemoryConfig,
} from '../config/short-term-memory.config';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly config: ShortTermMemoryConfig;
  private readonly client: Redis | null;
  private lastWarningAt = 0;

  constructor(configService: ConfigService) {
    const config = configService.get<ShortTermMemoryConfig>(
      SHORT_TERM_MEMORY_CONFIG_NAMESPACE,
    );
    if (!config) throw new Error('短时记忆配置未加载');

    this.config = config;
    this.client = config.enabled
      ? new Redis(config.redisUrl, {
          lazyConnect: true,
          enableOfflineQueue: false,
          connectTimeout: config.connectTimeoutMs,
          maxRetriesPerRequest: 1,
          retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
        })
      : null;

    this.client?.on('error', (error) => this.warn(error));
  }

  get enabled() {
    return this.config.enabled;
  }

  async onModuleInit() {
    if (!this.client) return;
    const connect = Promise.race([
      this.ensureConnected(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Redis 初始连接超时')),
          this.config.connectTimeoutMs,
        ),
      ),
    ]);
    if (this.config.failOpen) {
      void connect
        .then(() => this.logger.log('短时记忆 Redis 已连接'))
        .catch((error) => this.warn(error));
      return;
    }
    await connect;
    this.logger.log('短时记忆 Redis 已连接');
  }

  async onModuleDestroy() {
    if (!this.client) return;
    try {
      if (this.client.status === 'ready') await this.client.quit();
      else this.client.disconnect();
    } catch {
      this.client.disconnect();
    }
  }

  async run<T>(
    operation: (client: Redis) => Promise<T>,
    fallback: T,
  ): Promise<T> {
    if (!this.client) return fallback;
    try {
      await this.ensureConnected();
      return await operation(this.client);
    } catch (error) {
      this.handleError(error);
      return fallback;
    }
  }

  async health() {
    if (!this.client) return { enabled: false, available: false };
    try {
      await this.ensureConnected();
      const startedAt = Date.now();
      const pong = await this.client.ping();
      return {
        enabled: true,
        available: pong === 'PONG',
        latencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      this.handleError(error);
      return { enabled: true, available: false };
    }
  }

  async fixedWindowHit(key: string, windowMs: number) {
    return this.run(async (client) => {
      // 原子计数并读取实际剩余时间，避免进程中断留下永久计数器。
      const [count, ttlMs] = (await client.eval(
        `local count = redis.call('INCR', KEYS[1])
         local ttl = redis.call('PTTL', KEYS[1])
         if ttl < 0 then
           redis.call('PEXPIRE', KEYS[1], ARGV[1])
           ttl = tonumber(ARGV[1])
         end
         return {count, ttl}`,
        1,
        'kh:rate-limit:' + key,
        windowMs,
      )) as [number, number];
      return { count, ttlMs };
    }, null);
  }

  private async ensureConnected() {
    if (!this.client) return;
    if (this.client.status === 'wait' || this.client.status === 'end') {
      await this.client.connect();
    }
    if (this.client.status !== 'ready') {
      throw new Error(`Redis 当前状态为 ${this.client.status}`);
    }
  }

  private handleError(error: unknown) {
    this.warn(error);
    if (!this.config.failOpen) {
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  private warn(error: unknown) {
    const now = Date.now();
    if (now - this.lastWarningAt < 30_000) return;
    this.lastWarningAt = now;
    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(`短时记忆 Redis 不可用，已降级：${message}`);
  }
}
