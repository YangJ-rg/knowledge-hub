import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DocumentBuildStatusService } from './document-build-status.service';
import { DocumentBuildService } from './document-build.service';
import { EmbeddingService } from './embedding.service';
import { SearchIndexService } from './search-index.service';
import { VectorIndexService } from './vector-index.service';
import { PipelineDocument } from './types/pipeline.types';

/**
 * 发布后知识管线编排器
 *
 * <p>RAG：分块 → Embedding → ES kh_chunk</p>
 * <p>Search：回源全文 → ES kh_document</p>
 *
 * <p>由 {@link DocumentPipelineConsumer} 在消费到 MQ 消息后调用；</p>
 * <p>本类负责「加载文档 → 调具体服务」，不直接碰 RabbitMQ。</p>
 */
@Injectable()
export class PipelineOrchestrator {
  private readonly logger = new Logger(PipelineOrchestrator.name);

  constructor(
    private readonly documentBuildService: DocumentBuildService,
    private readonly buildStatusService: DocumentBuildStatusService,
    private readonly embeddingService: EmbeddingService,
    private readonly vectorIndexService: VectorIndexService,
    private readonly searchIndexService: SearchIndexService,
  ) {}

  /**
   * 处理 RAG 重建 / 删除消息。
   *
   * 重建流水线（单文档）：清旧块 → Chunking → Embedding → 写入 ES kh_chunk
   *
   * 这里的 RAG 消息只带 `documentIds`，消费侧再回源查正文和元数据，原因是：
   * - 分块与向量化依赖完整正文，单靠一份轻量快照不够；
   * - chunk 上还要补标题、分类、作者、团队、状态、发布时间等字段，回源读取更容易保证一致；
   * - RAG 的职责是“按当前源数据重新构建索引”，因此让消费者自己查库，比把超长正文塞进消息更合适。
   *
   * 处理分支也尽量保持简单：
   * - `DELETE_BY_DOC_IDS` 只做清理，避免保留过期向量块；
   * - `BY_DOC_IDS` 才进入完整重建流程；
   * - 其他类型一律忽略并告警，避免未知消息误触发索引重建。
   */
  async handleRagReindex(
    type: string,
    documentIds?: string[],
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    if (!documentIds?.length || !['BY_DOC_IDS', 'DELETE_BY_DOC_IDS'].includes(type)) {
      this.logger.warn(`忽略未支持的 RAG 消息：type=${type}`);
      return;
    }

    const ids = [...new Set(documentIds)];
    const failedDocumentIds: string[] = [];
    for (const id of ids) {
      try {
        await this.buildStatusService.withRagDocumentLock(id, async (manager) => {
          if (type === 'DELETE_BY_DOC_IDS') {
            await this.deleteRagDocument(id, pipelineRunId, retryCount, manager);
            return;
          }
          // Re-read after waiting for the lock, so a queued delivery uses current content.
          const doc = await this.documentBuildService.loadDocumentById(id, manager);
          if (doc) await this.reindexOne(doc, pipelineRunId, retryCount, manager);
          else await this.markMissingDocument('rag', id, pipelineRunId, retryCount, manager);
        });
      } catch (error) {
        if (type === 'DELETE_BY_DOC_IDS') throw error;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`RAG 索引失败：documentId=${id}, ${message}`);
        failedDocumentIds.push(id);
      }
    }

    if (failedDocumentIds.length) {
      throw new Error(
        `RAG 索引失败：${failedDocumentIds.length}/${ids.length}，documentIds=${failedDocumentIds.join(',')}`,
      );
    }
  }

  /**
   * 处理 Search 索引消息。
   *
   * INDEX：按 documentId 回源读取 Postgres 元数据 + Mongo 完整解析正文，再写 ES kh_document。
   * 这样 Search 不再只索引发布端截断的正文前缀，而是真正覆盖整篇文档：
   * - MQ 只传 ID，避免正文进入队列造成消息膨胀；
   * - 消费端拿 contentVersion，写入 ES 后可以判断索引是否滞后；
   * - 生成 buildId，方便把一次消费、日志和 ES 文档串起来排查。
   *
   * DELETE：按 documentId 删除。
   */
  async handleSearchIndex(
    type: string,
    documentId: string,
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    if (type === 'DELETE') {
      await this.deleteSearchDocument(documentId, pipelineRunId, retryCount);
      return;
    }

    if (type === 'INDEX') {
      const doc = await this.documentBuildService.loadDocumentById(documentId);
      if (doc) {
        await this.indexSearchDocument(doc, pipelineRunId, retryCount);
        return;
      }

      this.logger.warn(
        `Search INDEX 回源失败，跳过索引：documentId=${documentId}`,
      );
      await this.markMissingDocument(
        'search',
        documentId,
        pipelineRunId,
        retryCount,
      );
      return;
    }

    this.logger.warn(`忽略未支持的 Search 消息：type=${type}`);
  }

  /**
   * 单篇：分块 → 批量嵌入 → 落库。
   *
   * 这是 RAG 的核心执行路径：
   * - 先删除旧索引，保证重复发布时不会叠加旧数据；
   * - 再按当前正文分块；
   * - 统一嵌入后批量写入 ES。
   */
  private async reindexOne(
    doc: PipelineDocument,
    pipelineRunId: string | undefined,
    retryCount: number,
    manager: EntityManager,
  ) {
    const buildFingerprint = this.documentBuildService.buildFingerprint(doc);
    if (!this.vectorIndexService.isEnabled) {
      const statusId = await this.buildStatusService.start({
        documentId: doc.id,
        target: 'rag',
        pipelineRunId,
        buildId: randomUUID(),
        contentVersion: doc.contentVersion,
        buildFingerprint,
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: 'Elasticsearch 向量索引已禁用',
      }, manager);
      return;
    }

    if (!doc.content?.trim()) {
      this.logger.warn(`文档内容为空，跳过 RAG：documentId=${doc.id}`);
      const buildId = randomUUID();
      const statusId = await this.buildStatusService.start({
        documentId: doc.id,
        target: 'rag',
        pipelineRunId,
        buildId,
        contentVersion: doc.contentVersion,
        buildFingerprint,
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '文档内容为空',
      }, manager);
      return;
    }

    const successfulRagBuild =
      await this.buildStatusService.findSuccessfulFingerprint(
        doc.id,
        'rag',
        buildFingerprint,
        'index',
        manager,
      );
    const buildId = randomUUID();
    // Older successful rows lack the expected parent count. Chunking determines
    // it without calling the embedding model and can be reused if repair is needed.
    const legacyArtifact = successfulRagBuild && successfulRagBuild.parentChunkCount == null
      ? await this.documentBuildService.buildChunksForDocument(doc, buildId)
      : null;
    const expectedParents = successfulRagBuild?.parentChunkCount ?? legacyArtifact?.parentChunks?.length;
    const expectedChildren = successfulRagBuild?.chunkCount ?? legacyArtifact?.chunks.length;
    const indexed = successfulRagBuild && expectedParents !== undefined && expectedChildren
      ? await this.vectorIndexService.countRagBuildParts(doc.id, buildFingerprint, successfulRagBuild.buildId)
      : null;
    if (indexed && indexed.children === expectedChildren && indexed.parents === expectedParents) {
      const statusId = await this.buildStatusService.start({
        documentId: doc.id,
        target: 'rag',
        pipelineRunId,
        buildId,
        contentVersion: doc.contentVersion,
        buildFingerprint,
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '相同 fingerprint 已成功构建',
      }, manager);
      this.logger.log(
        `RAG 索引跳过：documentId=${doc.id}, contentVersion=${doc.contentVersion ?? 'n/a'}, fingerprint=${buildFingerprint}`,
      );
      return;
    }

    const statusId = await this.buildStatusService.start({
      documentId: doc.id,
      target: 'rag',
      pipelineRunId,
      buildId,
      contentVersion: doc.contentVersion,
      buildFingerprint,
    }, manager);

    try {
      // 先清旧块，避免重复发布时脏数据残留；从这里开始任何失败都会落构建状态。
      await manager.query('SELECT 1');
      await this.vectorIndexService.deleteByDocId(doc.id);

      const artifact = legacyArtifact ?? await this.documentBuildService.buildChunksForDocument(
        doc,
        buildId,
      );
      if (!artifact) {
        await this.buildStatusService.markSkipped({
          id: statusId,
          chunkCount: 0,
          retryCount,
          errorMessage: '构建产物为空',
        }, manager);
        return;
      }

      const { chunks, parentChunks = [], contentVersion } = artifact;
      if (!chunks.length) {
        await this.buildStatusService.markSkipped({
          id: statusId,
          chunkCount: 0,
          retryCount,
          errorMessage: '分块结果为空',
        }, manager);
        return;
      }

      const embeddings = await this.embeddingService.embedBatch(
        chunks.map((c) => c.content),
      );
      for (let i = 0; i < chunks.length; i++) {
        chunks[i].embedding = embeddings[i];
      }

      // If PostgreSQL disconnected during embedding, this attempt lost its
      // session lock. Leave the pending write to the redelivery.
      await manager.query('SELECT 1');
      await this.vectorIndexService.indexChunks(chunks);
      await manager.query('SELECT 1');
      await this.vectorIndexService.indexParentChunks(parentChunks);
      await this.buildStatusService.markSuccess({
        id: statusId,
        chunkCount: chunks.length,
        parentChunkCount: parentChunks.length,
        retryCount,
      }, manager);
      this.logger.log(
        `RAG 索引完成：documentId=${doc.id}, contentVersion=${contentVersion ?? 'n/a'}, buildId=${buildId}, chunks=${chunks.length}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        retryCount,
        errorMessage: message,
      }, manager);
      throw error;
    }
  }

  private async indexSearchDocument(
    doc: PipelineDocument,
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    const buildId = randomUUID();
    const buildFingerprint = this.documentBuildService.buildFingerprint(doc);
    const statusId = await this.buildStatusService.start({
      documentId: doc.id,
      target: 'search',
      pipelineRunId,
      buildId,
      contentVersion: doc.contentVersion,
      buildFingerprint,
    });

    if (!this.searchIndexService.isEnabled) {
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: 'Elasticsearch 搜索索引已禁用',
      });
      return;
    }

    if (
      (await this.buildStatusService.hasSuccessfulFingerprint(
        doc.id,
        'search',
        buildFingerprint,
      )) &&
      (await this.searchIndexService.hasIndexedDocument(
        doc.id,
        buildFingerprint,
      ))
    ) {
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '相同 fingerprint 已成功构建',
      });
      this.logger.log(
        `Search 索引跳过：documentId=${doc.id}, contentVersion=${doc.contentVersion ?? 'n/a'}, fingerprint=${buildFingerprint}`,
      );
      return;
    }

    try {
      await this.searchIndexService.indexDocument(
        this.buildSearchIndexData(doc, buildId, buildFingerprint),
      );
      await this.buildStatusService.markSuccess({ id: statusId, retryCount });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        retryCount,
        errorMessage: message,
      });
      throw error;
    }
  }

  /**
   * 组装写入 ES kh_document 的完整搜索文档。
   *
   * 和旧版“发布端截断快照”不同，这里使用 Mongo 中的完整解析正文：
   * - content 字段可参与整篇关键词检索；
   * - contentVersion 对应 document_content.version，用于识别索引是否落后；
   * - buildId 是本次 Search 构建批次 ID，用于排查具体是哪次消费写入。
   */
  private buildSearchIndexData(
    doc: PipelineDocument,
    buildId: string,
    buildFingerprint: string,
  ): Record<string, unknown> {
    return {
      id: doc.id,
      title: doc.title,
      summary: doc.summary ?? null,
      content: doc.content,
      contentVersion: doc.contentVersion ?? null,
      buildId,
      buildFingerprint,
      parseProvider: doc.parseProvider ?? 'builtin',
      categoryId: doc.categoryId ?? null,
      teamId: doc.teamId ?? null,
      tags: doc.tags ?? null,
      status: doc.status,
      isPublic: doc.isPublic,
      visibility: doc.visibility ?? (doc.isPublic ? 'public' : 'private'),
      allowedRoleCodes: doc.allowedRoleCodes ?? [],
      allowedUserIds: doc.allowedUserIds ?? [],
      allowedTeamIds: doc.allowedTeamIds ?? [],
      permissionVersion: doc.permissionVersion ?? 1,
      viewCount: doc.viewCount,
      likeCount: doc.likeCount,
      commentCount: doc.commentCount,
      authorId: doc.authorId ?? null,
      publishTime: this.toIsoDate(doc.publishTime),
      createdAt: this.toIsoDate(doc.createdAt),
      updatedAt: this.toIsoDate(doc.updatedAt),
    };
  }

  /**
   * ES date 字段需要 ISO-8601；Date#toString() 会被拒绝。
   *
   * 这里做一次统一归一化，避免上游传入 Date / string / null 时，
   * 在分块或索引阶段出现格式不一致的问题。
   */
  private toIsoDate(value?: Date | string | null): string | null {
    if (value == null) return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  private async deleteRagDocument(
    documentId: string,
    pipelineRunId: string | undefined,
    retryCount: number,
    manager: EntityManager,
  ) {
    const statusId = await this.buildStatusService.start({
      documentId,
      target: 'rag',
      action: 'delete',
      pipelineRunId,
      buildId: randomUUID(),
    }, manager);

    if (!this.vectorIndexService.isEnabled) {
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: 'Elasticsearch 向量索引已禁用',
      }, manager);
      return;
    }

    try {
      await manager.query('SELECT 1');
      await this.vectorIndexService.deleteByDocId(documentId);
      await this.buildStatusService.markSuccess({ id: statusId, retryCount }, manager);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        retryCount,
        errorMessage: message,
      }, manager);
      throw error;
    }
  }

  private async deleteSearchDocument(
    documentId: string,
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    const statusId = await this.buildStatusService.start({
      documentId,
      target: 'search',
      action: 'delete',
      pipelineRunId,
      buildId: randomUUID(),
    });

    if (!this.searchIndexService.isEnabled) {
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: 'Elasticsearch 搜索索引已禁用',
      });
      return;
    }

    try {
      await this.searchIndexService.deleteDocument(documentId);
      await this.buildStatusService.markSuccess({ id: statusId, retryCount });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        retryCount,
        errorMessage: message,
      });
      throw error;
    }
  }

  private async markMissingDocument(
    target: 'search' | 'rag',
    documentId: string,
    pipelineRunId?: string,
    retryCount = 0,
    manager?: EntityManager,
  ) {
    const statusId = await this.buildStatusService.start({
      documentId,
      target,
      pipelineRunId,
      buildId: randomUUID(),
    }, manager);
    await this.buildStatusService.markSkipped({
      id: statusId,
      retryCount,
      errorMessage: '文档不存在或已删除',
    }, manager);
  }
}
