import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import amqp, {
  AmqpConnectionManager,
  ChannelWrapper,
} from 'amqp-connection-manager';
import { ConfirmChannel, ConsumeMessage } from 'amqplib';
import {
  RABBITMQ_CONFIG_NAMESPACE,
  type RabbitMqConfig,
} from '../config/rabbitmq.config';
import {
  KG_EXTRACT_EXCHANGE,
  KG_EXTRACT_FAILED_EXCHANGE,
  KG_EXTRACT_FAILED_QUEUE,
  KG_EXTRACT_QUEUE,
  KG_EXTRACT_RETRY_EXCHANGE,
  KG_EXTRACT_RETRY_QUEUE,
  KG_RK_BY_IDS,
  KG_RK_DELETE,
  RAG_REINDEX_EXCHANGE,
  RAG_REINDEX_FAILED_EXCHANGE,
  RAG_REINDEX_FAILED_QUEUE,
  RAG_REINDEX_QUEUE,
  RAG_REINDEX_RETRY_EXCHANGE,
  RAG_REINDEX_RETRY_QUEUE,
  RAG_RK_BY_IDS,
  RAG_RK_DELETE,
  SEARCH_INDEX_EXCHANGE,
  SEARCH_INDEX_FAILED_EXCHANGE,
  SEARCH_INDEX_FAILED_QUEUE,
  SEARCH_INDEX_QUEUE,
  SEARCH_INDEX_RETRY_EXCHANGE,
  SEARCH_INDEX_RETRY_QUEUE,
  SEARCH_RK_DELETE,
  SEARCH_RK_INDEX,
} from './mq.constants';

export type MessageHandler = (msg: ConsumeMessage) => Promise<void> | void;

interface QueueFailureTopology {
  retryExchange: string;
  failedExchange: string;
  failedRoutingKey: string;
}

/**
 * 消费重试次数头。
 *
 * 这不是 RabbitMQ 内置头，而是本服务自己维护的业务头：
 * - 第一次从主队列消费失败时没有这个头，按 0 次处理；
 * - 每次进入 retry queue 前递增一次；
 * - 消息 TTL 到期死信回主 exchange 后，这个头会跟着原消息继续流转。
 */
const RETRY_COUNT_HEADER = 'x-kh-retry-count';

@Injectable()
export class RabbitMqService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMqService.name);
  private connection: AmqpConnectionManager | null = null;
  private channel: ChannelWrapper | null = null;
  private readonly enabled: boolean;
  private readonly url: string;
  private readonly connectTimeoutMs: number;
  private readonly retryDelayMs: number;
  private readonly maxRetries: number;
  private readonly handlers = new Map<string, MessageHandler>();
  /**
   * channel 对象存在不代表当前一定能发消息。
   *
   * amqp-connection-manager 会在后台持续重连，所以启动时连接失败也保留
   * connection/channel；但是对业务发布来说，只有收到 connect 事件后才算可用。
   * publish() 会用这个标记快速失败，让发布侧写 outbox，而不是长时间阻塞接口。
   */
  private available = false;

  constructor(private readonly config: ConfigService) {
    const rabbitmqConfig = this.config.get<RabbitMqConfig>(
      RABBITMQ_CONFIG_NAMESPACE,
    );

    if (!rabbitmqConfig) {
      throw new Error('RabbitMQ 配置未加载');
    }

    this.enabled = rabbitmqConfig.enabled;
    this.url = rabbitmqConfig.url;
    this.connectTimeoutMs = rabbitmqConfig.connectTimeoutMs;
    this.retryDelayMs = rabbitmqConfig.retryDelayMs;
    this.maxRetries = rabbitmqConfig.maxRetries;
  }

  get isEnabled() {
    return this.enabled;
  }

  async onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('RabbitMQ 已禁用（RABBITMQ_ENABLED=false）');
      return;
    }

    const safeUrl = this.redactAmqpUrl(this.url);
    const timeoutMs = this.connectTimeoutMs;

    this.logger.log(`正在连接 RabbitMQ：${safeUrl}（超时 ${timeoutMs}ms）`);

    this.connection = amqp.connect([this.url]);
    this.connection.on('connect', (arg) => {
      const connectedUrl =
        typeof arg === 'object' && arg && 'url' in arg
          ? String((arg as { url?: string }).url ?? this.url)
          : this.url;
      this.available = true;
      this.logger.log(`RabbitMQ 已连接：${this.redactAmqpUrl(connectedUrl)}`);
    });
    this.connection.on('disconnect', (err) => {
      this.available = false;
      this.logger.warn(`RabbitMQ 断开：${this.errorMessage(err?.err ?? err)}`);
    });
    this.connection.on('connectFailed', (err) => {
      this.available = false;
      this.logger.error(
        `RabbitMQ 连接失败：${this.errorMessage(err?.err ?? err)}（url=${safeUrl}）`,
      );
    });

    this.channel = this.connection.createChannel({
      json: true,
      setup: async (ch: ConfirmChannel) => {
        /*
         * setup 会在首次连接和后续重连后自动执行。
         * 因此拓扑声明、消费者绑定都放在这里，避免 RabbitMQ 重启后只恢复连接、
         * 但队列绑定或 consumer 没恢复的半可用状态。
         */
        this.logger.log('RabbitMQ channel setup：声明拓扑并绑定消费者');
        await this.assertTopology(ch);
        await this.bindConsumers(ch);
      },
    });

    try {
      await Promise.race([
        this.channel.waitForConnect(),
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(
              new Error(
                `RabbitMQ 连接超时（${timeoutMs}ms）：${safeUrl}。请检查服务是否启动、5672 是否被其他容器占用、账号密码是否正确`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
      this.logger.log('RabbitMQ channel 就绪');
    } catch (error) {
      const message = this.errorMessage(error);
      this.available = false;
      /*
       * 启动阶段连不上 MQ 不再让 Nest 应用退出。
       *
       * 兜底思路是：
       * - 连接管理器继续后台重连；
       * - publish() 在 available=false 时返回 false；
       * - 发布侧把消息落到 kh_mq_outbox；
       * - MQ 恢复后 outbox 定时任务再补投。
       */
      this.logger.error(
        `RabbitMQ 初始化未就绪，将降级为 outbox 并继续后台重连：${message}`,
      );
    }
  }

  /** 日志里隐藏 AMQP 密码 */
  private redactAmqpUrl(url: string) {
    return url.replace(/\/\/([^:/@]+):([^@]+)@/, '//$1:***@');
  }

  private hasStringMessage(value: unknown): value is { message: string } {
    return (
      typeof value === 'object' &&
      value !== null &&
      'message' in value &&
      typeof value.message === 'string'
    );
  }

  private errorMessage(error: unknown) {
    if (error instanceof Error) return error.message;
    if (this.hasStringMessage(error)) {
      return error.message;
    }
    if (typeof error === 'string') return error;
    if (
      typeof error === 'number' ||
      typeof error === 'boolean' ||
      typeof error === 'bigint'
    ) {
      return error.toString();
    }
    if (typeof error === 'symbol') {
      return error.description ?? 'unknown';
    }
    return 'unknown';
  }

  async onModuleDestroy() {
    await this.channel?.close();
    await this.connection?.close();
  }

  /** 注册队列消费者（在模块 init 前/后均可；连接就绪后生效） */
  registerHandler(queue: string, handler: MessageHandler) {
    this.handlers.set(queue, handler);
  }

  async publish(
    exchange: string,
    routingKey: string,
    payload: unknown,
  ): Promise<boolean> {
    /*
     * 发布方法刻意返回 boolean，而不是把异常向上抛。
     *
     * 对文档发布/删除这类主流程来说，数据库状态已经落定，MQ 是异步索引管线。
     * 如果这里抛错，会让用户看到发布失败，但实际上文档状态可能已经成功变更。
     * 返回 false 后由 DocumentPipelinePublisher 写 outbox，语义更清楚：
     * “主流程成功，异步消息待补偿”。
     */
    if (!this.enabled || !this.channel || !this.available) {
      this.logger.warn(
        `跳过发消息（MQ 不可用）：exchange=${exchange}, rk=${routingKey}`,
      );
      return false;
    }

    try {
      await this.channel.publish(exchange, routingKey, payload, {
        contentType: 'application/json',
        persistent: true,
      });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `发消息失败：exchange=${exchange}, rk=${routingKey}, error=${message}`,
      );
      return false;
    }
  }

  private async assertTopology(ch: ConfirmChannel) {
    /*
     * 主队列保持最小参数声明，不给已经存在的队列追加 x-dead-letter-*。
     * RabbitMQ 对同名队列的参数很严格，参数不一致会 PRECONDITION_FAILED，
     * 直接导致应用启动失败。
     *
     * 因此消费失败兜底采用“手动转发到 retry/failed 队列”的方式：
     * - 不破坏已有主队列；
     * - 失败语义完全由代码控制；
     * - retry/failed 拓扑可以单独演进。
     */

    // 在RabbitMQ里声明一个交换机，如果不存在就创建；如果已经存在，就确认它的类型和参数一致。
    // topic类型交换机会根据routingKey做模式匹配路由。
    // durable: true 表示exchange是持久化的，RabbitMQ重启后还会存在
    await ch.assertExchange(RAG_REINDEX_EXCHANGE, 'topic', { durable: true });
    // 在Rabbit里声明一个队列，如果不存在就创建，如果已经存在就确认它的类型和参数一致
    // durable: true 表示queue是持久化的，RabbitMQ重启后还会存在
    await ch.assertQueue(RAG_REINDEX_QUEUE, { durable: true });
    //把 RAG_REINDEX_QUEUE绑定到 RAG_REINDEX_EXCHANGE,并且只接收routingKey=RAG_RK_BY_IDS的消息
    await ch.bindQueue(RAG_REINDEX_QUEUE, RAG_REINDEX_EXCHANGE, RAG_RK_BY_IDS);
    //把 RAG_REINDEX_QUEUE绑定到 RAG_REINDEX_EXCHANGE,并且只接收routingKey=RAG_RK_DELETE的消息
    await ch.bindQueue(RAG_REINDEX_QUEUE, RAG_REINDEX_EXCHANGE, RAG_RK_DELETE);
    await this.assertFailureTopology(ch, {
      mainExchange: RAG_REINDEX_EXCHANGE,
      retryExchange: RAG_REINDEX_RETRY_EXCHANGE,
      retryQueue: RAG_REINDEX_RETRY_QUEUE,
      failedExchange: RAG_REINDEX_FAILED_EXCHANGE,
      failedQueue: RAG_REINDEX_FAILED_QUEUE,
      failedRoutingKey: RAG_REINDEX_QUEUE,
      routingKeys: [RAG_RK_BY_IDS, RAG_RK_DELETE],
    });

    await ch.assertExchange(SEARCH_INDEX_EXCHANGE, 'topic', { durable: true });
    await ch.assertQueue(SEARCH_INDEX_QUEUE, { durable: true });
    await ch.bindQueue(
      SEARCH_INDEX_QUEUE,
      SEARCH_INDEX_EXCHANGE,
      SEARCH_RK_INDEX,
    );
    await ch.bindQueue(
      SEARCH_INDEX_QUEUE,
      SEARCH_INDEX_EXCHANGE,
      SEARCH_RK_DELETE,
    );
    await this.assertFailureTopology(ch, {
      mainExchange: SEARCH_INDEX_EXCHANGE,
      retryExchange: SEARCH_INDEX_RETRY_EXCHANGE,
      retryQueue: SEARCH_INDEX_RETRY_QUEUE,
      failedExchange: SEARCH_INDEX_FAILED_EXCHANGE,
      failedQueue: SEARCH_INDEX_FAILED_QUEUE,
      failedRoutingKey: SEARCH_INDEX_QUEUE,
      routingKeys: [SEARCH_RK_INDEX, SEARCH_RK_DELETE],
    });

    await ch.assertExchange(KG_EXTRACT_EXCHANGE, 'topic', { durable: true });
    await ch.assertQueue(KG_EXTRACT_QUEUE, { durable: true });
    await ch.bindQueue(KG_EXTRACT_QUEUE, KG_EXTRACT_EXCHANGE, KG_RK_BY_IDS);
    await ch.bindQueue(KG_EXTRACT_QUEUE, KG_EXTRACT_EXCHANGE, KG_RK_DELETE);
    await this.assertFailureTopology(ch, {
      mainExchange: KG_EXTRACT_EXCHANGE,
      retryExchange: KG_EXTRACT_RETRY_EXCHANGE,
      retryQueue: KG_EXTRACT_RETRY_QUEUE,
      failedExchange: KG_EXTRACT_FAILED_EXCHANGE,
      failedQueue: KG_EXTRACT_FAILED_QUEUE,
      failedRoutingKey: KG_EXTRACT_QUEUE,
      routingKeys: [KG_RK_BY_IDS, KG_RK_DELETE],
    });

    this.logger.log('RabbitMQ 拓扑已声明（RAG + Search + KG）');
  }

  private async assertFailureTopology(
    ch: ConfirmChannel,
    topology: {
      mainExchange: string;
      retryExchange: string;
      retryQueue: string;
      failedExchange: string;
      failedQueue: string;
      failedRoutingKey: string;
      routingKeys: string[];
    },
  ) {
    /*
     * retry queue 的延迟机制：
     * 1. 消费失败时，本服务把原消息发布到 retryExchange，并设置 per-message expiration；
     * 2. retryQueue 不绑定消费者，只负责暂存；
     * 3. TTL 到期后，RabbitMQ 根据 x-dead-letter-exchange 把消息发回 mainExchange；
     * 4. 原 routingKey 保持不变，所以消息会重新进入原主队列。
     */
    // 创建重试交换机
    await ch.assertExchange(topology.retryExchange, 'topic', { durable: true });
    // 创建重试队列
    await ch.assertQueue(topology.retryQueue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': topology.mainExchange,
      },
    });

    for (const routingKey of topology.routingKeys) {
      await ch.bindQueue(
        topology.retryQueue,
        topology.retryExchange,
        routingKey,
      );
    }

    /*
     * failed queue 是最终人工排查入口。
     * 消息超过最大重试次数后不会再回主队列，避免一条坏消息无限占用消费资源。
     */
    await ch.assertExchange(topology.failedExchange, 'direct', {
      durable: true,
    });
    await ch.assertQueue(topology.failedQueue, { durable: true });
    await ch.bindQueue(
      topology.failedQueue,
      topology.failedExchange,
      topology.failedRoutingKey,
    );
  }

  private async bindConsumers(ch: ConfirmChannel) {
    for (const [queue, handler] of this.handlers.entries()) {
      // 限制单个消费者一次最多拿10条尚未处理的信息。
      await ch.prefetch(10);
      // 注册一个消费者：以后 queue 里来消息，就把消息推给这个函数
      await ch.consume(queue, (msg) => {
        if (!msg) return;

        void (async () => {
          try {
            await handler(msg);
            this.settleMessage(ch, msg, false);
          } catch (error) {
            const message = this.errorMessage(error);
            this.logger.error(`消费失败 queue=${queue}: ${message}`);
            /*
             * 业务 handler 抛错后不直接 nack 丢弃。
             * 统一交给 handleConsumerFailure：
             * - 未耗尽重试：转发 retry queue 后 ack 原消息；
             * - 重试耗尽：转发 failed queue 后 ack 原消息；
             * - 兜底转发本身失败：nack 并 requeue 原消息。
             */
            // 当消费者执行失败时走重试逻辑
            await this.handleConsumerFailure(ch, queue, msg, message);
          }
        })().catch((error: unknown) => {
          this.logger.error(
            `消费者异常已隔离 queue=${queue}: ${this.errorMessage(error)}`,
          );
        });
      });
      this.logger.log(`已注册消费者：${queue}`);
    }
  }

  private async handleConsumerFailure(
    ch: ConfirmChannel,
    queue: string,
    msg: ConsumeMessage,
    errorMessage: string,
  ) {
    const retryCount = this.readRetryCount(msg);

    try {
      // 判断当前消息重试次数是否小于最大重试次数
      if (retryCount < this.maxRetries) {
        const nextRetryCount = retryCount + 1;
        // 如果当前重试次数小于最大重试次数，则将消息放到重试队列中去
        await this.publishToRetryQueue(
          ch,
          queue,
          msg,
          errorMessage,
          nextRetryCount,
        );
        /*
         * 只有确认 retry 消息已经发布成功，才 ack 原消息。
         * 这样可以保证“主队列中的失败消息”和“retry 队列中的补偿消息”
         * 至少有一个存在，避免中间态丢消息。
         */
        this.settleMessage(ch, msg, false);
        this.logger.warn(
          `消费失败已进入延迟重试：queue=${queue}, retry=${nextRetryCount}/${this.maxRetries}, delay=${this.retryDelayMs}ms`,
        );
        return;
      }

      await this.publishToFailedQueue(ch, queue, msg, errorMessage, retryCount);
      /*
       * 进入 failed queue 后再 ack 原消息。
       * failed queue 保存了原始 payload、routingKey、headers 和错误信息，
       * 后续可以按 failed queue 内容做人工排查或手动重放。
       */
      this.settleMessage(ch, msg, false);
      this.logger.error(
        `消费重试耗尽，已进入失败队列：queue=${queue}, retries=${retryCount}`,
      );
    } catch (publishError) {
      const message = this.errorMessage(publishError);
      this.logger.error(
        `消费失败兜底投递异常，将原消息重新入队：queue=${queue}, error=${message}`,
      );
      /*
       * 如果连 retry/failed 兜底投递都失败，说明当前 channel/broker 可能正在抖动。
       * 此时不能 ack，否则消息会丢；选择 requeue=true 让原消息回主队列，
       * 等连接恢复或下次消费时重新进入同一套失败处理流程。
       */
      this.settleMessage(ch, msg, true);
    }
  }

  /** 断开的 channel 不能确认消息；未确认消息由 broker 在重连后重新投递。 */
  private settleMessage(
    ch: ConfirmChannel,
    msg: ConsumeMessage,
    requeue: boolean,
  ) {
    try {
      if (requeue) ch.nack(msg, false, true);
      else ch.ack(msg);
    } catch (error) {
      this.logger.warn(
        `消息确认失败，保留未确认消息等待 broker 重投：${this.errorMessage(error)}`,
      );
    }
  }

  private readRetryCount(msg: ConsumeMessage) {
    const value = msg.properties.headers?.[RETRY_COUNT_HEADER];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string') {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  private async publishToRetryQueue(
    ch: ConfirmChannel,
    queue: string,
    msg: ConsumeMessage,
    errorMessage: string,
    retryCount: number,
  ) {
    const topology = this.failureTopologyForQueue(queue);
    await this.publishRaw(
      ch,
      topology.retryExchange,
      msg.fields.routingKey,
      msg,
      {
        [RETRY_COUNT_HEADER]: retryCount,
        'x-kh-last-error': errorMessage,
        'x-kh-last-failed-at': new Date().toISOString(),
      },
      {
        // per-message TTL：只延迟这一条消息，不要求 retry queue 本身固定 TTL。
        expiration: String(this.retryDelayMs),
      },
    );
  }

  private async publishToFailedQueue(
    ch: ConfirmChannel,
    queue: string,
    msg: ConsumeMessage,
    errorMessage: string,
    retryCount: number,
  ) {
    const topology = this.failureTopologyForQueue(queue);
    /*
     * failed queue 不直接塞原始业务消息，而是包装一层排障信息：
     * - 保留原 payload，方便手动重放；
     * - 保留原 exchange / routingKey，知道应该投回哪里；
     * - 保留 headers 和 error，能判断是否是格式问题、下游依赖问题或重试耗尽。
     */
    const failedPayload = Buffer.from(
      JSON.stringify({
        originalQueue: queue,
        originalExchange: msg.fields.exchange,
        originalRoutingKey: msg.fields.routingKey,
        retryCount,
        failedAt: new Date().toISOString(),
        error: errorMessage,
        headers: msg.properties.headers ?? {},
        payload: msg.content.toString('utf8'),
      }),
    );

    await this.publishBuffer(
      ch,
      topology.failedExchange,
      topology.failedRoutingKey,
      failedPayload,
      {
        contentType: 'application/json',
        persistent: true,
      },
    );
  }

  private failureTopologyForQueue(queue: string): QueueFailureTopology {
    if (queue === RAG_REINDEX_QUEUE) {
      return {
        retryExchange: RAG_REINDEX_RETRY_EXCHANGE,
        failedExchange: RAG_REINDEX_FAILED_EXCHANGE,
        failedRoutingKey: RAG_REINDEX_QUEUE,
      };
    }

    if (queue === SEARCH_INDEX_QUEUE) {
      return {
        retryExchange: SEARCH_INDEX_RETRY_EXCHANGE,
        failedExchange: SEARCH_INDEX_FAILED_EXCHANGE,
        failedRoutingKey: SEARCH_INDEX_QUEUE,
      };
    }

    if (queue === KG_EXTRACT_QUEUE) {
      return {
        retryExchange: KG_EXTRACT_RETRY_EXCHANGE,
        failedExchange: KG_EXTRACT_FAILED_EXCHANGE,
        failedRoutingKey: KG_EXTRACT_QUEUE,
      };
    }

    throw new Error(`未配置失败兜底拓扑：queue=${queue}`);
  }

  private async publishRaw(
    ch: ConfirmChannel,
    exchange: string,
    routingKey: string,
    msg: ConsumeMessage,
    extraHeaders: Record<string, string | number>,
    extraOptions: { expiration?: string } = {},
  ) {
    /*
     * 转发 retry 消息时尽量保留原消息属性。
     * 这样 correlationId/messageId/type 等追踪信息不会因为重试丢失；
     * 同时覆盖/追加本服务自己的重试头，形成完整的失败链路。
     */
    await this.publishBuffer(ch, exchange, routingKey, msg.content, {
      contentType: msg.properties.contentType ?? 'application/json',
      contentEncoding: msg.properties.contentEncoding,
      correlationId: msg.properties.correlationId,
      messageId: msg.properties.messageId,
      type: msg.properties.type,
      persistent: true,
      headers: {
        ...(msg.properties.headers ?? {}),
        ...extraHeaders,
      },
      ...extraOptions,
    });
  }

  private publishBuffer(
    ch: ConfirmChannel,
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Parameters<ConfirmChannel['publish']>[3],
  ) {
    return new Promise<void>((resolve, reject) => {
      ch.publish(exchange, routingKey, content, options, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}
