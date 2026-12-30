import { measureStage } from '../observability/stage-timing';
import { createHash } from 'node:crypto';
import { retrievalPhrases } from './utils/retrieval-phrases';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { AuthorizationService } from '../rbac/authorization.service';
import { EmbeddingService } from '../pipeline/embedding.service';
import {
  ChunkSearchHit,
  VectorIndexService,
} from '../pipeline/vector-index.service';
import {
  RetrievalCandidate,
  RetrievalUserContext,
} from './types/retrieval.types';

@Injectable()
export class HybridRetrieverService {
  private readonly logger = new Logger(HybridRetrieverService.name);

  constructor(
    private readonly embeddingService: EmbeddingService,
    private readonly vectorIndexService: VectorIndexService,
    @Optional() private readonly authorization?: AuthorizationService,
  ) {}

  /**
   * 混合召回入口：同时跑向量召回和 BM25 关键词召回。
   *
   * 两路召回互补：
   * - vector 适合语义相近但字面不一致的问题；
   * - BM25 适合精确词、姓名、编号、表格字段、代码符号等字面匹配。
   *
   * 使用 Promise.allSettled 是有意的降级策略：
   * 任一路失败都不应该拖垮整体检索，失败路返回空列表，剩余结果继续进入 RRF。
   */
  async retrieve(
    query: string,
    options: {
      topK: number;
      vectorTopK?: number;
      bm25TopK?: number;
      user?: RetrievalUserContext;
      documentIds?: string[];
    },
  ): Promise<{ vector: RetrievalCandidate[]; bm25: RetrievalCandidate[] }> {
    const vectorPromise = this.retrieveVector(query, options);
    const bm25Promise = this.retrieveBm25(query, options);
    const [vectorResult, bm25Result] = await Promise.allSettled([
      vectorPromise,
      bm25Promise,
    ]);

    return {
      vector:
        vectorResult.status === 'fulfilled'
          ? vectorResult.value
          : this.logAndReturnEmpty('vector', vectorResult.reason),
      bm25:
        bm25Result.status === 'fulfilled'
          ? bm25Result.value
          : this.logAndReturnEmpty('bm25', bm25Result.reason),
    };
  }

  async warmEmbedding(query: string) {
    await this.embeddingService.embed(query);
  }

  /** Agentic 工具入口：只执行语义向量召回。 */
  async retrieveSemantic(
    query: string,
    options: { topK: number; user?: RetrievalUserContext; documentIds?: string[] },
  ) {
    return this.retrieveVector(query, options);
  }

  /** Agentic 工具入口：只执行 BM25 关键词召回。 */
  async retrieveKeyword(
    query: string,
    options: { topK: number; user?: RetrievalUserContext; documentIds?: string[] },
  ) {
    return this.retrieveBm25(query, options);
  }

  private readonly pending = new Map<string, Promise<ChunkSearchHit[]>>();

  /** 只合并同一权限快照下尚未完成的 ES 请求，完成后不保留文档内容。 */
  private async searchOnce(
    scope: unknown[],
    user: RetrievalUserContext | undefined,
    load: () => Promise<ChunkSearchHit[]>,
  ) {
    if (!user?.userId) return load();
    const key = createHash('sha256')
      .update(JSON.stringify([scope, user.userId, user.permissionVersion, user.roleGrants, user.role]))
      .digest('hex');
    const existing = this.pending.get(key);
    if (existing) return existing;
    const request = load();
    this.pending.set(key, request);
    try {
      return await request;
    } finally {
      this.pending.delete(key);
    }
  }

  private async retrieveVector(
    query: string,
    options: {
      topK: number;
      vectorTopK?: number;
      user?: RetrievalUserContext;
      documentIds?: string[];
    },
  ) {
    // 向量召回需要先把用户问题转换成 embedding，再走 ES dense_vector kNN。
    const vector = await measureStage('embedding', () => this.embeddingService.embed(query));
    const topK = options.vectorTopK ?? options.topK;
    const filters = {
      k: topK,
      /*
       * numCandidates 控制 ANN 候选池大小。
       * 值越大召回率越高但越慢；这里按 topK 放大，并设置最小值保障小 topK 的召回质量。
       */
      numCandidates: Math.max(topK * 8, 80),
      userId: options.user?.userId,
      teamIds: options.user?.teamIds,
      roleCodes: options.user?.roleCodes,
      permissionCodes: options.user?.permissionCodes,
      isSystemAdmin: options.user?.isSystemAdmin,
      documentIds: options.documentIds,
    };
    const hits = await this.searchOnce(
      ['Vector', vector, filters], options.user,
      () => measureStage('es.vector', () => this.vectorIndexService.searchChunksByVector(vector, filters)),
    );

    return this.toCandidates(
      await this.authorization?.filterReadableDocumentEvidence(hits, options.user) ?? [],
      'vector',
    );
  }

  private async retrieveBm25(
    query: string,
    options: {
      topK: number;
      bm25TopK?: number;
      user?: RetrievalUserContext;
      documentIds?: string[];
    },
  ) {
    // BM25 直接在 kh_chunk 的 content/title/heading 字段上做关键词匹配。
    const filters = {
      phrases: retrievalPhrases(query),
      k: options.bm25TopK ?? options.topK,
      userId: options.user?.userId,
      teamIds: options.user?.teamIds,
      roleCodes: options.user?.roleCodes,
      permissionCodes: options.user?.permissionCodes,
      isSystemAdmin: options.user?.isSystemAdmin,
      documentIds: options.documentIds,
    };
    const hits = await this.searchOnce(
      ['Keyword', query, filters], options.user,
      () => measureStage('es.keyword', () => this.vectorIndexService.searchChunksByKeyword(query, filters)),
    );

    return this.toCandidates(
      await this.authorization?.filterReadableDocumentEvidence(hits, options.user) ?? [],
      'bm25',
    );
  }

  private toCandidates(
    hits: ChunkSearchHit[],
    source: 'vector' | 'bm25',
  ): RetrievalCandidate[] {
    /*
     * 不同召回源都必须转换为统一候选结构。
     * rank 是“该召回源内部排名”，RRF 后续只依赖 rank，不直接比较不同源的原始 score。
     */
    return hits.map((hit, index) => ({
      id: hit.chunkId,
      chunkId: hit.chunkId,
      documentId: hit.documentId,
      documentTitle: hit.documentTitle,
      content: hit.content,
      source,
      score: hit.score,
      rank: index + 1,
      pageNumber: hit.pageNumber,
      pageIndex: hit.pageIndex,
      bbox: hit.bbox,
      layoutType: hit.layoutType,
      workbookTableStart: hit.workbookTableStart,
      headingPath: hit.headingPath,
      buildFingerprint: hit.buildFingerprint,
      contentHash: hit.contentHash,
      parentChunkId: hit.parentChunkId,
    }));
  }

  private logAndReturnEmpty(source: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.warn(`${source} 检索失败，已降级为空结果：${message}`);

    return [];
  }
}
