import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export enum MqOutboxStatus {
  /** 等待补投或下一次补投时间未到 */
  Pending = 0,
  /** 已成功补投到 RabbitMQ */
  Sent = 1,
  /** 达到最大补投次数，停止自动补投，等待人工处理 */
  Failed = 2,
}

/**
 * MQ 发布侧 outbox。
 *
 * 这张表只兜底“消息还没成功进入 RabbitMQ”的情况：
 * - RabbitMQ 未连接 / channel 未就绪；
 * - publish confirm 失败；
 * - 应用启动时 MQ 超时但主流程仍需可用。
 *
 * 消息一旦成功投递到 RabbitMQ，后续消费失败由 retry queue / failed queue 负责，
 * 不再回写这张表。
 */
@Entity('kh_mq_outbox')
export class MqOutboxEntity {
  /** 应用侧生成 UUID，避免依赖数据库 UUID 扩展 */
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  /** 原本要投递的 exchange */
  @Column({ type: 'varchar' })
  exchange: string;

  /** 原本要投递的 routing key */
  @Column({ name: 'routing_key', type: 'varchar' })
  routingKey: string;

  /** 原始业务消息体，保持 JSON 结构，补投时原样 publish */
  @Column({ type: 'jsonb' })
  payload: unknown;

  /** 便于日志和人工排查的业务上下文，例如 documentId / taskId */
  @Column({ type: 'varchar', nullable: true })
  context?: string | null;

  /** Pending / Sent / Failed */
  @Column({ type: 'smallint', default: MqOutboxStatus.Pending })
  status: MqOutboxStatus;

  /** 已补投失败的次数，不包含最初写 outbox 前那次 publish 失败 */
  @Column({ type: 'int', default: 0 })
  attempts: number;

  /** 下一次允许补投的时间；Failed/Sent 后可为空 */
  @Column({ name: 'next_retry_at', type: 'timestamp', nullable: true })
  nextRetryAt?: Date | null;

  /** 最近一次补投失败原因 */
  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError?: string | null;

  /** 成功补投时间 */
  @Column({ name: 'sent_at', type: 'timestamp', nullable: true })
  sentAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
