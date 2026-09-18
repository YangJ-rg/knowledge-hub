import { registerAs } from '@nestjs/config';

export interface RabbitMqConfig {
  enabled: boolean;
  url: string;
  connectTimeoutMs: number;
  retryDelayMs: number;
  maxRetries: number;
  outboxRetryDelayMs: number;
  outboxMaxAttempts: number;
  outboxFlushIntervalMs: number;
}

export const RABBITMQ_CONFIG_NAMESPACE = 'rabbitmq';

/**
 * 统一注册 RabbitMQ 连接配置。
 *
 * 触发时机：
 * - 应用启动时由 `ConfigModule.forRoot({ load: [...] })` 执行；
 * - 结果以 `rabbitmq` 为 key 缓存在 Nest 配置容器里，供 RabbitMqService 读取。
 *
 * 这样做的目的，是把 MQ 的“是否启用 / 连接地址 / 连接超时”集中到同一处，
 * 避免 RabbitMqService 里再直接散落 `RABBITMQ_*` 环境变量名。
 */
const rabbitMqConfig = registerAs(
  RABBITMQ_CONFIG_NAMESPACE,
  (): RabbitMqConfig => ({
    // 约定只有显式写成字符串 "false" 才关闭 MQ；
    // 这样本地不配 `.env` 时，默认仍然会尝试连本机 RabbitMQ。
    enabled: process.env.RABBITMQ_ENABLED?.toLowerCase() !== 'false',
    url: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
    connectTimeoutMs: Number(process.env.RABBITMQ_CONNECT_TIMEOUT_MS ?? 15000),
    // 消费侧失败后的延迟重试时间：消息先进入 retry queue，TTL 到期后死信回主 exchange。
    retryDelayMs: Number(process.env.RABBITMQ_RETRY_DELAY_MS ?? 30000),
    // 消费侧最大自动重试次数，超过后进入 failed queue 等待人工排查。
    maxRetries: Number(process.env.RABBITMQ_MAX_RETRIES ?? 3),
    // 发布侧 outbox 补投基础延迟；实际会按失败次数做最多 10 倍的线性退避。
    outboxRetryDelayMs: Number(
      process.env.RABBITMQ_OUTBOX_RETRY_DELAY_MS ?? 30000,
    ),
    // 发布侧 outbox 最大补投次数，耗尽后标记 Failed，不再自动扫描。
    outboxMaxAttempts: Number(process.env.RABBITMQ_OUTBOX_MAX_ATTEMPTS ?? 20),
    // 发布侧 outbox 定时扫描间隔。
    outboxFlushIntervalMs: Number(
      process.env.RABBITMQ_OUTBOX_FLUSH_INTERVAL_MS ?? 10000,
    ),
  }),
);

export default rabbitMqConfig;
