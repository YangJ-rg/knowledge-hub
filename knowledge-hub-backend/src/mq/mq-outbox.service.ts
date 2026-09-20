import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { EntityManager, LessThanOrEqual } from 'typeorm';
import {
  RABBITMQ_CONFIG_NAMESPACE,
  type RabbitMqConfig,
} from '../config/rabbitmq.config';
import { MqOutboxEntity, MqOutboxStatus } from './entities/mq-outbox.entity';
import { RabbitMqService } from './rabbitmq.service';

/**
 * 发布侧兜底补偿服务。
 *
 * 使用场景：
 * - 文档发布/删除已经写库成功；
 * - RabbitMQ 当前不可用，或者 publish confirm 失败；
 * - 主流程不能因为异步索引消息失败而回滚；
 * - 但消息也不能只停留在日志里。
 *
 * 因此失败消息会先落到 Postgres 的 kh_mq_outbox。
 * 本服务定时扫描到期记录，等 RabbitMQ 恢复后补投。
 */
@Injectable()
export class MqOutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqOutboxService.name);
  private readonly retryDelayMs: number;
  private readonly maxAttempts: number;
  private readonly flushIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  /**
   * 防止 setInterval 周期重叠。
   * 如果上一轮补投还没结束，下一轮直接跳过，避免同一批 pending 记录被并发补投。
   */
  private flushing = false;

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    private readonly rabbit: RabbitMqService,
    config: ConfigService,
  ) {
    const rabbitmqConfig = config.get<RabbitMqConfig>(
      RABBITMQ_CONFIG_NAMESPACE,
    );

    if (!rabbitmqConfig) {
      throw new Error('RabbitMQ 配置未加载');
    }

    this.retryDelayMs = rabbitmqConfig.outboxRetryDelayMs;
    this.maxAttempts = rabbitmqConfig.outboxMaxAttempts;
    this.flushIntervalMs = rabbitmqConfig.outboxFlushIntervalMs;
  }

  async onModuleInit() {
    /*
     * 项目当前 TypeORM synchronize=false。
     * 这里启动时主动建表，保证本地/新环境即便还没执行 init.sql，
     * outbox 兜底也能工作；已有表会被 IF NOT EXISTS 安全跳过。
     */
    await this.ensureOutboxTable();
    if (!this.rabbit.isEnabled) {
      /*
       * 显式禁用 RabbitMQ 时，不做自动补投。
       * 这通常表示当前环境不希望使用 MQ；保留 outbox 记录比不断打失败日志更可控。
       */
      this.logger.warn('RabbitMQ 已禁用，MQ outbox 暂停自动补投');
      return;
    }

    // 定时补投待发送消息，并在服务启动时立即尝试一次，减少恢复后的等待时间。
    this.timer = setInterval(() => {
      void this.flushDueMessages();
    }, this.flushIntervalMs);
    void this.flushDueMessages();
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async enqueue(
    exchange: string,
    routingKey: string,
    payload: unknown,
    context?: string,
  ) {
    /*
     * outbox 只在 publish 返回 false 时写入。
     * 这里不尝试判断失败原因：可能是启动未就绪、连接断开、confirm 失败等。
     * 统一交给后台补投，避免发布接口阻塞在复杂的重试逻辑里。
     */
    const item = this.em.create(MqOutboxEntity, {
      id: randomUUID(),
      exchange,
      routingKey,
      payload,
      context,
      status: MqOutboxStatus.Pending,
      attempts: 0,
      nextRetryAt: new Date(),
    });

    await this.em.save(item);
    this.logger.warn(
      `MQ 投递失败已写入 outbox：id=${item.id}, exchange=${exchange}, rk=${routingKey}, context=${context ?? '-'}`,
    );
  }

  private async flushDueMessages() {
    if (this.flushing) return;
    this.flushing = true;

    try {
      /*
       * 只扫描 Pending 且 nextRetryAt 到期的记录。
       * 按 createdAt 正序可以尽量保持同类消息的先后顺序；
       * 每轮最多 50 条，避免 RabbitMQ 恢复时一次性压垮 broker 或下游消费者。
       */
      const dueMessages = await this.em.find(MqOutboxEntity, {
        where: {
          status: MqOutboxStatus.Pending,
          nextRetryAt: LessThanOrEqual(new Date()),
        },
        order: { createdAt: 'ASC' },
        take: 50,
      });

      for (const item of dueMessages) {
        await this.flushOne(item);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`MQ outbox 补投扫描失败：${message}`);
    } finally {
      this.flushing = false;
    }
  }

  private async flushOne(item: MqOutboxEntity) {
    /*
     * 补投仍然走 RabbitMqService.publish()。
     * 这样可以复用 available 快速失败、confirm 语义、日志脱敏等统一行为。
     */
    const ok = await this.rabbit.publish(
      item.exchange,
      item.routingKey,
      item.payload,
    );

    if (ok) {
      // 成功后只标记 Sent，不删除记录；保留一段历史更利于排查“某条消息是否补投过”。
      item.status = MqOutboxStatus.Sent;
      item.sentAt = new Date();
      item.lastError = null;
      await this.em.save(item);
      this.logger.log(
        `MQ outbox 补投成功：id=${item.id}, exchange=${item.exchange}, rk=${item.routingKey}`,
      );
      return;
    }

    item.attempts += 1;
    item.lastError = 'RabbitMQ publish returned false';

    if (item.attempts >= this.maxAttempts) {
      /*
       * 多次补投仍失败后进入 Failed。
       * Failed 不再被自动扫描，避免永久不可投的消息无限重试；
       * 后续可以人工修复 payload / exchange / routingKey 或 RabbitMQ 环境后再手动处理。
       */
      item.status = MqOutboxStatus.Failed;
      item.nextRetryAt = null;
      await this.em.save(item);
      this.logger.error(
        `MQ outbox 补投耗尽：id=${item.id}, attempts=${item.attempts}`,
      );
      return;
    }

    /*
     * 简单线性退避：
     * - 第 1 次失败后 delay * 1；
     * - 第 2 次失败后 delay * 2；
     * - 最多按 10 倍 delay 等待。
     *
     * 这样 RabbitMQ 短暂抖动时能较快恢复，长期故障时又不会高频刷库/刷日志。
     */
    item.nextRetryAt = new Date(
      Date.now() + this.retryDelayMs * Math.min(item.attempts, 10),
    );
    await this.em.save(item);
  }

  private async ensureOutboxTable() {
    /*
     * 与 init-scripts/postgresql/init.sql 保持一致。
     * id 由应用侧 randomUUID() 生成，因此不依赖 Postgres uuid-ossp/pgcrypto 扩展。
     */
    await this.em.query(`
      CREATE TABLE IF NOT EXISTS kh_mq_outbox (
        id UUID PRIMARY KEY,
        exchange VARCHAR NOT NULL,
        routing_key VARCHAR NOT NULL,
        payload JSONB NOT NULL,
        context VARCHAR,
        status SMALLINT NOT NULL DEFAULT 0,
        attempts INT NOT NULL DEFAULT 0,
        next_retry_at TIMESTAMP,
        last_error TEXT,
        sent_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await this.em.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_mq_outbox_due
      ON kh_mq_outbox (status, next_retry_at, created_at)
    `);
  }
}
