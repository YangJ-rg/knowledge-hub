import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DocumentEntity } from '../document/entities/document.entity';
import {
  KG_EXTRACT_EXCHANGE,
  KG_RK_BY_IDS,
  KG_RK_DELETE,
  RAG_REINDEX_EXCHANGE,
  RAG_RK_BY_IDS,
  RAG_RK_DELETE,
  SEARCH_INDEX_EXCHANGE,
  SEARCH_RK_DELETE,
  SEARCH_RK_INDEX,
} from './mq.constants';
import {
  KgExtractMessage,
  ReindexMessage,
  SearchIndexMessage,
} from './messages/pipeline.messages';
import { MqOutboxService } from './mq-outbox.service';
import { RabbitMqService } from './rabbitmq.service';

/**
 * 文档发布后的知识管线「生产者」
 *
 * <p>触发：RAG 向量化 + Search 全文索引 + KG 图谱同步。</p>
 * <p>约定：投递失败不回滚文档状态，但会写入 outbox 等待后台补投。</p>
 */
@Injectable()
export class DocumentPipelinePublisher {
  private readonly logger = new Logger(DocumentPipelinePublisher.name);

  constructor(
    private readonly rabbit: RabbitMqService,
    private readonly outbox: MqOutboxService,
  ) {}

  /**
   * 发布成功后调用：并行投递 RAG / Search / KG。
   *
   * Search / RAG / KG 现在都只投递 documentId，由消费端统一回源构建：
   * - MQ 消息体保持稳定轻量，避免大正文堆积在队列里；
   * - 消费端能拿到 Mongo 完整解析正文，而不是发布端截断快照；
   * - 下游索引统一携带 contentVersion/buildId，便于判断是否过期。
   */
  async afterPublish(document: DocumentEntity) {
    const pipelineRunId = randomUUID();
    await Promise.all([
      this.triggerRagReindex(document.id, pipelineRunId),
      this.triggerSearchIndex(document, pipelineRunId),
      this.triggerKgExtract(document.id, pipelineRunId),
    ]);
    return pipelineRunId;
  }

  /** 归档/删除后：通知 RAG / Search / KG 按文档 ID 清理索引和图谱 */
  async afterUnpublish(documentId: string) {
    const pipelineRunId = randomUUID();
    await Promise.all([
      this.triggerRagDelete(documentId, pipelineRunId),
      this.triggerSearchDelete(documentId, pipelineRunId),
      this.triggerKgDelete(documentId, pipelineRunId),
    ]);
    return pipelineRunId;
  }

  /**
   * RAG：按文档 ID 重建向量块。
   *
   * 这里不把正文放进消息体，而只发 `documentId`：
   * - RAG 侧需要的不是一份“发布时快照”，而是完整源文档，用来重新分块并重新计算 embedding；
   * - 消费者本来就会回源读取 Postgres + Mongo，因此消息只带 ID 就够了，能明显减小 MQ 体积；
   * - 当文档在发布后又发生编辑时，按 ID 回源重建更符合“重算索引”的语义，也更容易保持 chunk 与元数据一致。
   *
   * 这也意味着 RAG 的幂等性更容易控制：
   * - 同一个 `documentId` 重复投递，只会基于当前源数据重新构建；
   * - 发布队列即便积压，最终索引出来的也是“最新可见的源文档”，而不是某条历史正文快照。
   */
  private async triggerRagReindex(documentId: string, pipelineRunId: string) {
    const message: ReindexMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'BY_DOC_IDS',
      documentIds: [documentId],
    };
    const ok = await this.publishOrStore(
      RAG_REINDEX_EXCHANGE,
      RAG_RK_BY_IDS,
      message,
      `rag-reindex:${documentId}:${message.taskId}`,
    );
    this.logger.log(
      `RAG 重建索引${ok ? '已投递' : '投递失败'}：documentId=${documentId}, taskId=${message.taskId}`,
    );
  }

  /**
   * RAG：按文档 ID 清理向量块。
   *
   * 删除消息同样只需要 ID，因为目标非常明确：
   * - 先按文档主键删除 `kh_chunk` 中的旧数据；
   * - 不需要再回源取正文；
   * - 和重建消息保持同一条“按 ID 定位”的语义，方便消费者统一处理。
   */
  private async triggerRagDelete(documentId: string, pipelineRunId: string) {
    const message: ReindexMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'DELETE_BY_DOC_IDS',
      documentIds: [documentId],
    };
    await this.publishOrStore(
      RAG_REINDEX_EXCHANGE,
      RAG_RK_DELETE,
      message,
      `rag-delete:${documentId}:${message.taskId}`,
    );
  }

  /**
   * Search：按文档 ID 回源写入完整文档级索引。
   *
   * 旧实现为了控制消息体积，只在 MQ 里放正文前 1000 字；
   * 现在改成消费端读取 Mongo 完整解析正文，Search 才真正能做整篇关键词召回。
   * 这里的消息仍然只包含 documentId，和 RAG/KG 保持同一套“回源构建”语义。
   */
  private async triggerSearchIndex(
    document: DocumentEntity,
    pipelineRunId: string,
  ) {
    const message: SearchIndexMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'INDEX',
      documentId: document.id,
    };
    const ok = await this.publishOrStore(
      SEARCH_INDEX_EXCHANGE,
      SEARCH_RK_INDEX,
      message,
      `search-index:${document.id}:${message.taskId}`,
    );
    this.logger.log(
      `ES 搜索索引${ok ? '已投递' : '投递失败'}：documentId=${document.id}, taskId=${message.taskId}`,
    );
  }

  /**
   * Search：按文档 ID 删除索引。
   *
   * Search 的删除场景和 RAG 类似，只需要主键即可：
   * - ES 侧直接删除整篇文档索引记录；
   * - 不需要再携带正文或快照；
   * - 这样可以让删除消息保持最小化。
   */
  private async triggerSearchDelete(documentId: string, pipelineRunId: string) {
    const message: SearchIndexMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'DELETE',
      documentId,
    };
    await this.publishOrStore(
      SEARCH_INDEX_EXCHANGE,
      SEARCH_RK_DELETE,
      message,
      `search-delete:${documentId}:${message.taskId}`,
    );
  }

  /**
   * KG：按文档 ID 同步基础图谱。
   *
   * 第一版消费侧回源读取正文并复用 ChunkingService，
   * 先写入 Document / Section / Chunk，为后续实体关系抽取打底。
   */
  private async triggerKgExtract(documentId: string, pipelineRunId: string) {
    const message: KgExtractMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'BY_DOC_IDS',
      documentIds: [documentId],
    };
    const ok = await this.publishOrStore(
      KG_EXTRACT_EXCHANGE,
      KG_RK_BY_IDS,
      message,
      `kg-extract:${documentId}:${message.taskId}`,
    );
    this.logger.log(
      `KG 图谱同步${ok ? '已投递' : '投递失败'}：documentId=${documentId}, taskId=${message.taskId}`,
    );
  }

  /** KG：按文档 ID 删除 Neo4j 中的文档子图。 */
  private async triggerKgDelete(documentId: string, pipelineRunId: string) {
    const message: KgExtractMessage = {
      taskId: randomUUID(),
      pipelineRunId,
      type: 'DELETE_BY_DOC_IDS',
      documentIds: [documentId],
    };
    await this.publishOrStore(
      KG_EXTRACT_EXCHANGE,
      KG_RK_DELETE,
      message,
      `kg-delete:${documentId}:${message.taskId}`,
    );
  }

  private async publishOrStore(
    exchange: string,
    routingKey: string,
    message: ReindexMessage | SearchIndexMessage | KgExtractMessage,
    context: string,
  ) {
    /*
     * 发布侧兜底入口。
     *
     * RabbitMqService.publish() 的约定是“尽力投递，不向上抛 MQ 异常”：
     * - true：消息已进入 RabbitMQ，后续由消费侧 retry/failed queue 负责；
     * - false：消息尚未可靠进入 RabbitMQ，需要落 outbox 等后台补投。
     *
     * 这样文档发布/删除接口可以保持主流程成功返回，同时异步索引任务不会丢。
     */
    const ok = await this.rabbit.publish(exchange, routingKey, message);

    if (!ok) {
      await this.outbox.enqueue(exchange, routingKey, message, context);
    }

    return ok;
  }
}
