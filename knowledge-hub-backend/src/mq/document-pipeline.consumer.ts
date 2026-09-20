import { Injectable, Logger } from '@nestjs/common';
import { ConsumeMessage } from 'amqplib';
import { GraphSyncService } from '../graph/graph-sync.service';
import { PipelineOrchestrator } from '../pipeline/pipeline.orchestrator';
import {
  KG_EXTRACT_QUEUE,
  RAG_REINDEX_QUEUE,
  SEARCH_INDEX_QUEUE,
} from './mq.constants';
import {
  KgExtractMessage,
  ReindexMessage,
  SearchIndexMessage,
} from './messages/pipeline.messages';
import { RabbitMqService } from './rabbitmq.service';

const RETRY_COUNT_HEADER = 'x-kh-retry-count';

/**
 * 文档发布后管线的 MQ 消费者
 *
 * <p>消费：RAG 向量化 + Search 全文索引。</p>
 * <p>注册时机：在构造函数里 `registerHandler`，</p>
 * 保证早于 {@link RabbitMqService.onModuleInit} 的 `bindConsumers`。
 *
 * 这里选择在构造函数阶段注册 handler，是为了让 RabbitMQ 连接就绪后能直接绑定消费逻辑：
 * - 不需要额外的初始化顺序协调；
 * - 避免“消息队列已经开始消费，但 handler 还没注册”的空窗期；
 * - 让业务消费者只关心“处理什么消息”，不关心底层 MQ 的连接生命周期。
 */
@Injectable()
export class DocumentPipelineConsumer {
  private readonly logger = new Logger(DocumentPipelineConsumer.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly orchestrator: PipelineOrchestrator,
    private readonly graphSync: GraphSyncService,
  ) {
    this.rabbit.registerHandler(RAG_REINDEX_QUEUE, (msg) =>
      this.handleRag(msg),
    );
    this.rabbit.registerHandler(SEARCH_INDEX_QUEUE, (msg) =>
      this.handleSearch(msg),
    );
    this.rabbit.registerHandler(KG_EXTRACT_QUEUE, (msg) => this.handleKg(msg));
  }

  /**
   * RAG：分块 → 向量化 → ES kh_chunk（dense_vector）。
   *
   * 这里的消息体只带 `documentIds`，所以第一步一定是把 ID 转成完整上下文，
   * 再交给编排器处理后续分块与 embedding。
   */
  private async handleRag(msg: ConsumeMessage) {
    const body = this.parseJson<ReindexMessage>(msg);
    const retryCount = this.readRetryCount(msg);
    this.logger.log(
      `[RAG] type=${body.type}, taskId=${body.taskId}, pipelineRunId=${body.pipelineRunId ?? '-'}, retry=${retryCount}, documentIds=${JSON.stringify(body.documentIds ?? [])}`,
    );
    await this.orchestrator.handleRagReindex(
      body.type,
      body.documentIds,
      body.pipelineRunId,
      retryCount,
    );
  }

  /**
   * Search：文档级关键词索引（Elasticsearch kh_document）。
   *
   * 新消息只带 documentId，编排器会回源加载完整正文再写 ES。
   */
  private async handleSearch(msg: ConsumeMessage) {
    const body = this.parseJson<SearchIndexMessage>(msg);
    const retryCount = this.readRetryCount(msg);
    this.logger.log(
      `[Search] type=${body.type}, taskId=${body.taskId}, pipelineRunId=${body.pipelineRunId ?? '-'}, retry=${retryCount}, documentId=${body.documentId}`,
    );
    await this.orchestrator.handleSearchIndex(
      body.type,
      body.documentId,
      body.pipelineRunId,
      retryCount,
    );
  }

  /** KG：文档结构图谱同步（Document / Page / Block / Section / Chunk）。 */
  private async handleKg(msg: ConsumeMessage) {
    const body = this.parseJson<KgExtractMessage>(msg);
    const retryCount = this.readRetryCount(msg);
    this.logger.log(
      `[KG] type=${body.type}, taskId=${body.taskId}, pipelineRunId=${body.pipelineRunId ?? '-'}, retry=${retryCount}, documentIds=${JSON.stringify(body.documentIds ?? [])}`,
    );
    await this.graphSync.handleKgSync(
      body.type,
      body.documentIds,
      body.pipelineRunId,
      retryCount,
    );
  }

  /**
   * 将 MQ 原始消息体解析成 JSON。
   *
   * 这里只做最轻量的转换，不额外包一层容错：
   * - 上游发布的是内部约定格式，JSON 结构错误应当视为消费异常；
   * - 让异常直接冒泡，有助于 MQ 重试 / nack 语义保持清晰。
   */
  private parseJson<T>(msg: ConsumeMessage): T {
    return JSON.parse(msg.content.toString('utf8')) as T;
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
}
