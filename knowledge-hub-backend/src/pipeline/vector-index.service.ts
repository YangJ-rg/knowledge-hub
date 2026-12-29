import { Client } from '@elastic/elasticsearch';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PIPELINE_CONFIG_NAMESPACE,
  type PipelineConfig,
} from '../config/pipeline.config';
import { DocumentChunk } from './types/pipeline.types';
import { elasticsearchClientOptions } from './elasticsearch-client.options';

/** RAG 分块向量索引名 */
const CHUNK_INDEX = 'kh_chunk';
const PARENT_CHUNK_INDEX = 'kh_parent_chunk';

export interface ChunkSearchHit {
  chunkId: string;
  documentId: string;
  documentTitle?: string | null;
  content: string;
  score?: number | null;
  pageNumber?: number | null;
  pageIndex?: number | null;
  bbox?: number[] | null;
  layoutType?: string | null;
  workbookTableStart?: number | null;
  headingPath?: string | null;
  buildFingerprint?: string | null;
  contentHash?: string | null;
  categoryId?: string | null;
  authorId?: string | null;
  teamId?: string | null;
  docStatus?: number | null;
  isPublic?: boolean | null;
  visibility?: string | null;
  allowedRoleCodes?: string[];
  allowedUserIds?: string[];
  allowedTeamIds?: string[];
  permissionVersion?: number | null;
  chunkLevel?: 'parent' | 'child' | null;
  parentChunkId?: string | null;
  parentIndex?: number | null;
  childIndex?: number | null;
}

export interface ParentChunkSearchHit {
  chunkId: string;
  documentId: string;
  documentTitle?: string | null;
  content: string;
  headingPath?: string | null;
  tokenCount?: number | null;
}

/**
 * 向量索引存储
 *
 * <p>写入 Elasticsearch `kh_chunk`，字段含 dense_vector(embedding)，供后续 kNN / 混合检索。</p>
 *
 * <p>职责：</p>
 * - 启动时确保索引 mapping 存在（含 dense_vector）
 * - 按 document_id 删除旧块（重建前先清）
 * - bulk 写入带 embedding 的 chunk
 */
@Injectable()
export class VectorIndexService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VectorIndexService.name);
  private es: Client | null = null;
  private readonly esEnabled: boolean;
  private readonly embeddingDims: number;

  constructor(private readonly config: ConfigService) {
    const pipelineConfig = this.config.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );

    if (!pipelineConfig) {
      throw new Error('Pipeline 配置未加载');
    }

    this.esEnabled = pipelineConfig.vectorIndex.enabled;
    this.embeddingDims = Number(pipelineConfig.vectorIndex.embeddingDims);
  }

  async onModuleInit() {
    if (!this.esEnabled) {
      this.logger.warn('Elasticsearch 已禁用，RAG 向量索引将跳过写入');

      return;
    }

    if (!(await this.ensureAvailable())) {
      this.logger.warn(
        'Elasticsearch 不可用，RAG 向量索引将在下次请求时重试连接',
      );
    }
  }

  async onModuleDestroy() {
    await this.es?.close();
  }

  get isEnabled() {
    return this.esEnabled;
  }

  get isAvailable() {
    return Boolean(this.es);
  }

  /** 删除某文档全部向量块（发布重建 / 下架时调用）。 */
  async deleteByDocId(documentId: string) {
    if (!(await this.ensureAvailable())) {
      if (this.esEnabled) {
        throw new Error(
          `删除向量块失败，Elasticsearch 当前不可用：documentId=${documentId}`,
        );
      }
      this.logger.warn(`跳过删除向量块（ES 不可用）：documentId=${documentId}`);

      return;
    }
    const es = this.es;
    if (!es) return;

    try {
      await es.deleteByQuery({
        index: CHUNK_INDEX,
        query: {
          term: { document_id: documentId },
        },
        refresh: true,
      });
      await es
        .deleteByQuery({
          index: PARENT_CHUNK_INDEX,
          query: { term: { document_id: documentId } },
          refresh: true,
        })
        .catch((error) => {
          if (!this.isNotFoundError(error)) throw error;
        });
      this.logger.log(`已从 ES 删除文档向量块：documentId=${documentId}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      // 索引尚不存在时忽略
      if (this.isNotFoundError(error)) {
        this.logger.debug(
          `子块索引尚不存在，继续清理父块：documentId=${documentId}`,
        );
      } else {
        this.logger.error(
          `ES 删除文档块失败：documentId=${documentId}, error=${message}`,
        );
        throw error;
      }
    }
  }

  /** bulk 写入 / 覆盖 chunk（_id = chunkId）。 */
  async indexChunks(chunks: DocumentChunk[]) {
    if (!chunks.length) return;

    if (!(await this.ensureAvailable())) {
      if (this.esEnabled) {
        throw new Error(
          `向量索引写入失败，Elasticsearch 当前不可用：chunks=${chunks.length}`,
        );
      }
      this.logger.warn(
        `跳过向量索引写入（ES 不可用）：chunks=${chunks.length}`,
      );

      return;
    }

    await this.createIndexIfNotExists();
    const es = this.es;
    if (!es) return;

    const operations = chunks.flatMap((chunk) => [
      { index: { _index: CHUNK_INDEX, _id: chunk.chunkId } },
      this.buildDocMap(chunk),
    ]);

    const response = await es.bulk({
      refresh: true,
      operations,
    });

    if (response.errors) {
      const failed = response.items
        .filter((item) => item.index?.error)
        .map(
          (item) =>
            `${item.index?._id}: ${item.index?.error?.reason ?? 'unknown'}`,
        );

      this.logger.error(`ES 批量索引部分失败：${failed.join(', ')}`);
      throw new Error(`ES 批量索引部分失败：${failed.length} 条`);
    }

    this.logger.log(
      `ES 批量索引成功：${chunks.length} chunks → ${CHUNK_INDEX}`,
    );
  }

  async indexParentChunks(chunks: DocumentChunk[]) {
    if (!chunks.length) return;
    if (!(await this.ensureAvailable())) {
      if (this.esEnabled)
        throw new Error(
          `父块索引写入失败，Elasticsearch 当前不可用：chunks=${chunks.length}`,
        );
      return;
    }
    await this.createParentIndexIfNotExists();
    if (!this.es) return;
    const operations = chunks.flatMap((chunk) => [
      { index: { _index: PARENT_CHUNK_INDEX, _id: chunk.chunkId } },
      this.buildParentDocMap(chunk),
    ]);
    const response = await this.es.bulk({ refresh: true, operations });
    if (response.errors) throw new Error('ES 批量索引父块部分失败');
    this.logger.log(
      `ES 批量索引父块成功：${chunks.length} parents → ${PARENT_CHUNK_INDEX}`,
    );
  }

  async getParentChunksByIds(
    ids: string[],
  ): Promise<Map<string, ParentChunkSearchHit>> {
    const result = new Map<string, ParentChunkSearchHit>();
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (!uniqueIds.length || !(await this.ensureAvailable()) || !this.es)
      return result;
    try {
      const response = await this.es.search<Record<string, unknown>>({
        index: PARENT_CHUNK_INDEX,
        size: uniqueIds.length,
        query: { terms: { chunk_id: uniqueIds } },
        _source: [
          'chunk_id',
          'document_id',
          'document_title',
          'content',
          'heading_path',
          'token_count',
        ],
      });
      for (const hit of response.hits.hits) {
        const source = hit._source ?? {};
        const id = String(source.chunk_id ?? hit._id ?? '');
        if (id)
          result.set(id, {
            chunkId: id,
            documentId: String(source.document_id ?? ''),
            documentTitle:
              (source.document_title as string | undefined) ?? null,
            content: String(source.content ?? ''),
            headingPath: (source.heading_path as string | undefined) ?? null,
            tokenCount:
              typeof source.token_count === 'number'
                ? source.token_count
                : null,
          });
      }
    } catch (error) {
      if (!this.isNotFoundError(error))
        this.logger.warn(
          `父块上下文回填失败：${error instanceof Error ? error.message : String(error)}`,
        );
    }
    return result;
  }

  async searchChunksByVector(
    vector: number[],
    options: {
      k?: number;
      numCandidates?: number;
      userId?: string | null;
      teamIds?: string[];
      roleCodes?: string[];
      permissionCodes?: string[];
      isSystemAdmin?: boolean;
      documentIds?: string[];
    } = {},
  ): Promise<ChunkSearchHit[]> {
    if (!vector.length || !(await this.ensureAvailable())) return [];
    const es = this.es;
    if (!es) return [];

    const k = options.k ?? 10;
    /*
     * ES kNN 召回：
     * - k 是最终返回数量；
     * - num_candidates 是 ANN 候选池大小，越大召回越稳但越慢；
     * - filter 用于限定已发布且当前用户可见的文档。
     */
    const response = await es.search<Record<string, unknown>>({
      index: CHUNK_INDEX,
      size: k,
      knn: {
        field: 'embedding',
        query_vector: vector,
        k,
        num_candidates: options.numCandidates ?? Math.max(k * 5, 50),
        filter: this.buildPermissionFilters(options),
      },
      _source: [
        'chunk_id',
        'document_id',
        'document_title',
        'content',
        'content_hash',
        'build_fingerprint',
        'page_number',
        'page_index',
        'bbox',
        'layout_type',
        'workbook_table_start',
        'heading_path',
        'category_id',
        'author_id',
        'team_id',
        'doc_status',
        'is_public',
        'visibility',
        'allowed_role_codes',
        'allowed_user_ids',
        'allowed_team_ids',
        'permission_version',
        'chunk_level',
        'parent_chunk_id',
        'parent_index',
        'child_index',
      ],
    });

    return response.hits.hits.map((hit) => this.toChunkSearchHit(hit));
  }

  async searchChunksByKeyword(
    query: string,
    options: {
      k?: number;
      phrases?: string[];
      userId?: string | null;
      teamIds?: string[];
      roleCodes?: string[];
      permissionCodes?: string[];
      isSystemAdmin?: boolean;
      documentIds?: string[];
    } = {},
  ): Promise<ChunkSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed || !(await this.ensureAvailable())) return [];
    const es = this.es;
    if (!es) return [];
    // 短语仅加权，保留原查询及权限过滤，允许同义改写继续召回。
    const boosts = [
      ...this.buildImageLayoutBoosts(trimmed),
      ...(options.phrases ?? []).map((phrase) => ({
        multi_match: {
          query: phrase,
          type: 'phrase' as const,
          fields: [
            'content^6',
            'document_title^4',
            'heading_path_ik^3',
            'heading_ik^3',
          ],
        },
      })),
    ];

    /*
     * BM25 关键词召回：
     * - content 权重最高，保证正文证据优先；
     * - document_title 可提升标题命中的文档；
     * - heading_path/heading 可提升章节语义；
     * - 原始 _score 只在本召回源内部有意义，跨源融合交给 RRF。
     */
    const response = await es.search<Record<string, unknown>>({
      index: CHUNK_INDEX,
      size: options.k ?? 20,
      query: {
        bool: {
          must: [
            {
              multi_match: {
                query: trimmed,
                fields: [
                  'content_ik^5',
                  'content^4',
                  'document_title_ik^4',
                  'document_title^3',
                  'heading_path_ik^3',
                  'heading_path^2',
                  'heading_ik^3',
                  'heading^2',
                ],
                type: 'best_fields',
                operator: 'or',
              },
            },
          ],
          ...(boosts.length ? { should: boosts } : {}),
          filter: this.buildPermissionFilters(options),
        },
      },
      _source: [
        'chunk_id',
        'document_id',
        'document_title',
        'content',
        'content_hash',
        'build_fingerprint',
        'page_number',
        'page_index',
        'bbox',
        'layout_type',
        'workbook_table_start',
        'heading_path',
        'category_id',
        'author_id',
        'team_id',
        'doc_status',
        'is_public',
        'visibility',
        'allowed_role_codes',
        'allowed_user_ids',
        'allowed_team_ids',
        'permission_version',
        'chunk_level',
        'parent_chunk_id',
        'parent_index',
        'child_index',
      ],
    });

    return response.hits.hits.map((hit) => this.toChunkSearchHit(hit));
  }

  private toChunkSearchHit(hit: {
    _id?: string;
    _score?: number | null;
    _source?: Record<string, unknown>;
  }): ChunkSearchHit {
    const source = hit._source ?? {};

    // ES 使用 snake_case 存储；服务层统一转换成 camelCase，方便检索模块复用。
    return {
      chunkId: String(source.chunk_id ?? hit._id),
      documentId: String(source.document_id ?? ''),
      documentTitle: (source.document_title as string | undefined) ?? null,
      content: String(source.content ?? ''),
      score: hit._score ?? null,
      pageNumber:
        typeof source.page_number === 'number' ? source.page_number : null,
      pageIndex:
        typeof source.page_index === 'number' ? source.page_index : null,
      bbox: Array.isArray(source.bbox) ? (source.bbox as number[]) : null,
      layoutType: (source.layout_type as string | undefined) ?? null,
      workbookTableStart: typeof source.workbook_table_start === 'number' ? source.workbook_table_start : null,
      headingPath: (source.heading_path as string | undefined) ?? null,
      buildFingerprint:
        (source.build_fingerprint as string | undefined) ?? null,
      contentHash: (source.content_hash as string | undefined) ?? null,
      categoryId: (source.category_id as string | undefined) ?? null,
      authorId: (source.author_id as string | undefined) ?? null,
      teamId: (source.team_id as string | undefined) ?? null,
      docStatus:
        typeof source.doc_status === 'number' ? source.doc_status : null,
      isPublic: typeof source.is_public === 'boolean' ? source.is_public : null,
      visibility: (source.visibility as string | undefined) ?? null,
      allowedRoleCodes: Array.isArray(source.allowed_role_codes)
        ? (source.allowed_role_codes as string[])
        : [],
      allowedUserIds: Array.isArray(source.allowed_user_ids)
        ? (source.allowed_user_ids as string[])
        : [],
      allowedTeamIds: Array.isArray(source.allowed_team_ids)
        ? (source.allowed_team_ids as string[])
        : [],
      permissionVersion:
        typeof source.permission_version === 'number'
          ? source.permission_version
          : null,
      chunkLevel:
        source.chunk_level === 'parent' || source.chunk_level === 'child'
          ? source.chunk_level
          : 'child',
      parentChunkId: (source.parent_chunk_id as string | undefined) ?? null,
      parentIndex:
        typeof source.parent_index === 'number' ? source.parent_index : null,
      childIndex:
        typeof source.child_index === 'number' ? source.child_index : null,
    };
  }

  private buildPermissionFilters(options: {
    userId?: string | null;
    teamIds?: string[];
    roleCodes?: string[];
    permissionCodes?: string[];
    isSystemAdmin?: boolean;
    documentIds?: string[];
  }) {
    /*
     * 检索权限过滤：
     * - 必须是已发布文档；
     * - 公开文档所有人可见；
     * - 非公开文档只允许上传人/作者本人命中。
     *
     * 注意：历史 chunk 如果没有 is_public 字段，会被这条规则过滤掉；
     * 重新发布/重建索引后会写入 is_public。
     */
    const filters: Record<string, unknown>[] = [{ term: { doc_status: 1 } }];
    if (options.documentIds?.length) {
      filters.push({
        terms: { document_id: [...new Set(options.documentIds)] },
      });
    }
    if (
      options.permissionCodes !== undefined &&
      !options.permissionCodes?.includes('document:module_view') &&
      !options.permissionCodes?.includes('document:search') &&
      !options.permissionCodes?.includes('document:read_all')
    ) {
      return [{ match_none: {} }];
    }
    if (options.isSystemAdmin) return filters;

    const should: Record<string, unknown>[] = [
      { term: { is_public: true } },
      { term: { visibility: 'public' } },
    ];
    if (options.userId) {
      should.push({ term: { author_id: options.userId } });
      should.push({ term: { allowed_user_ids: options.userId } });
    }
    if (options.teamIds?.length) {
      should.push({ terms: { team_id: options.teamIds } });
      should.push({ terms: { allowed_team_ids: options.teamIds } });
    }
    if (options.roleCodes?.length) {
      should.push({ terms: { allowed_role_codes: options.roleCodes } });
    }
    filters.push({
      bool: {
        should,
        minimum_should_match: 1,
      },
    });
    return filters;
  }

  private buildImageLayoutBoosts(query: string) {
    const normalized = query.toLowerCase();
    const should: Record<string, unknown>[] = [];
    const pushLayout = (layoutType: string, boost: number) => {
      should.push({ term: { layout_type: { value: layoutType, boost } } });
    };

    if (/发票|票据|金额|税号|订单|日期|付款|收款|字段/.test(normalized)) {
      pushLayout('image-key-values', 2.2);
      pushLayout('image-table', 1.6);
      pushLayout('image-ocr-text', 1.3);
    }
    if (/表格|清单|明细|行|列|统计|合计|汇总/.test(normalized)) {
      pushLayout('image-table', 2.2);
      pushLayout('image-key-values', 1.4);
    }
    if (/截图|页面|按钮|报错|错误|异常|提示|界面/.test(normalized)) {
      pushLayout('image-ocr-text', 2);
      pushLayout('image-region-body', 1.5);
      pushLayout('image-summary', 1.2);
    }
    if (/图片|照片|对象|场景|画面/.test(normalized)) {
      pushLayout('image-summary', 1.8);
      pushLayout('image-objects', 1.5);
    }

    return should;
  }

  async hasChunksForFingerprint(documentId: string, buildFingerprint: string) {
    return (
      (await this.countChunksForFingerprint(documentId, buildFingerprint)) > 0
    );
  }

  async countChunksForFingerprint(
    documentId: string,
    buildFingerprint: string,
  ) {
    return this.countBuildChunks(CHUNK_INDEX, documentId, buildFingerprint);
  }

  async countRagBuildParts(documentId: string, buildFingerprint: string, buildId: string) {
    const [children, parents] = await Promise.all([
      this.countBuildChunks(CHUNK_INDEX, documentId, buildFingerprint, buildId),
      this.countBuildChunks(PARENT_CHUNK_INDEX, documentId, buildFingerprint, buildId),
    ]);
    return { children, parents };
  }

  private async countBuildChunks(
    index: string,
    documentId: string,
    buildFingerprint: string,
    buildId?: string,
  ) {
    if (!(await this.ensureAvailable())) return 0;
    const es = this.es;
    if (!es) return 0;

    try {
      const response = await es.count({
        index,
        query: {
          bool: {
            filter: [
              { term: { document_id: documentId } },
              { term: { build_fingerprint: buildFingerprint } },
              ...(buildId ? [{ term: { build_id: buildId } }] : []),
            ],
          },
        },
      });

      return response.count;
    } catch (error) {
      if (this.isNotFoundError(error)) return 0;
      throw error;
    }
  }

  /**
   * 创建 kh_chunk 索引（含 dense_vector）。
   * document_id 用 keyword：雪花 ID 以字符串传递，避免 JS long 精度问题。
   */
  private async createIndexIfNotExists() {
    if (!this.es) return;

    const exists = await this.es.indices.exists({ index: CHUNK_INDEX });

    if (exists) {
      await this.ensureChunkFieldMappings();
      return;
    }

    try {
      await this.es.indices.create({
        index: CHUNK_INDEX,
        settings: {
          number_of_shards: 1,
          number_of_replicas: 0,
          refresh_interval: '5s',
        },
        mappings: {
          properties: {
            chunk_id: { type: 'keyword' },
            document_id: { type: 'keyword' },
            document_title: {
              type: 'text',
              fields: { keyword: { type: 'keyword' } },
            },
            document_title_ik: {
              type: 'text',
              analyzer: 'ik_max_word',
              search_analyzer: 'ik_smart',
            },
            content: { type: 'text' },
            content_ik: {
              type: 'text',
              analyzer: 'ik_max_word',
              search_analyzer: 'ik_smart',
            },
            heading: { type: 'keyword' },
            heading_ik: {
              type: 'text',
              analyzer: 'ik_max_word',
              search_analyzer: 'ik_smart',
            },
            heading_path: { type: 'keyword' },
            heading_path_ik: {
              type: 'text',
              analyzer: 'ik_max_word',
              search_analyzer: 'ik_smart',
            },
            content_hash: { type: 'keyword' },
            content_version: { type: 'integer' },
            build_id: { type: 'keyword' },
            build_fingerprint: { type: 'keyword' },
            source_start_offset: { type: 'integer' },
            source_end_offset: { type: 'integer' },
            token_count: { type: 'integer' },
            block_type: { type: 'keyword' },
            layout_type: { type: 'keyword' },
            workbook_table_start: { type: 'long' },
            text_level: { type: 'integer' },
            page_number: { type: 'integer' },
            page_index: { type: 'integer' },
            bbox: { type: 'float' },
            parser_provider: { type: 'keyword' },
            parser_meta: { type: 'object', enabled: false },
            chunk_index: { type: 'integer' },
            total_chunks: { type: 'integer' },
            category_id: { type: 'keyword' },
            author_id: { type: 'keyword' },
            team_id: { type: 'keyword' },
            doc_status: { type: 'integer' },
            is_public: { type: 'boolean' },
            visibility: { type: 'keyword' },
            allowed_role_codes: { type: 'keyword' },
            allowed_user_ids: { type: 'keyword' },
            allowed_team_ids: { type: 'keyword' },
            permission_version: { type: 'integer' },
            chunk_level: { type: 'keyword' },
            parent_chunk_id: { type: 'keyword' },
            parent_index: { type: 'integer' },
            child_index: { type: 'integer' },
            publish_time: { type: 'date' },
            indexed_at: { type: 'date' },
            embedding: {
              type: 'dense_vector',
              dims: this.embeddingDims,
              index: true,
              similarity: 'cosine',
            },
          },
        },
      });

      this.logger.log(
        `ES 索引创建成功：index=${CHUNK_INDEX}, dims=${this.embeddingDims}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (message.includes('resource_already_exists')) {
        return;
      }

      this.logger.error(`ES 索引创建失败：${message}`);
      throw error;
    }
  }

  private async ensureAvailable() {
    if (!this.esEnabled) return false;
    if (this.es) return true;

    const pipelineConfig = this.config.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );
    if (!pipelineConfig) return false;

    const vectorIndexConfig = pipelineConfig.vectorIndex;
    const node = vectorIndexConfig.node;
    const client = new Client(elasticsearchClientOptions(vectorIndexConfig));
    try {
      const health = await client.cluster.health();
      this.es = client;
      this.logger.log(
        `VectorIndex ES 已连接：${node}, status=${health.status}`,
      );
      await this.createIndexIfNotExists();
      await this.createParentIndexIfNotExists();
      return true;
    } catch (error) {
      await client.close().catch(() => undefined);
      this.es = null;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Elasticsearch 不可用，RAG 向量索引暂不可用：${message}`,
      );
      return false;
    }
  }

  private isNotFoundError(error: unknown) {
    const statusCode = this.esStatusCode(error);
    if (statusCode === 404) return true;
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('index_not_found');
  }

  private esStatusCode(error: unknown) {
    if (!error || typeof error !== 'object') return null;
    const meta = (error as { meta?: { statusCode?: unknown } }).meta;
    return typeof meta?.statusCode === 'number' ? meta.statusCode : null;
  }

  /** 已有 kh_chunk 索引追加新分块元数据字段，避免老环境必须删索引重建。 */
  private async ensureChunkFieldMappings() {
    if (!this.es) return;

    await this.es.indices.putMapping({
      index: CHUNK_INDEX,
      properties: {
        heading_path: { type: 'keyword' },
        document_title_ik: {
          type: 'text',
          analyzer: 'ik_max_word',
          search_analyzer: 'ik_smart',
        },
        content_ik: {
          type: 'text',
          analyzer: 'ik_max_word',
          search_analyzer: 'ik_smart',
        },
        heading_ik: {
          type: 'text',
          analyzer: 'ik_max_word',
          search_analyzer: 'ik_smart',
        },
        heading_path_ik: {
          type: 'text',
          analyzer: 'ik_max_word',
          search_analyzer: 'ik_smart',
        },
        content_hash: { type: 'keyword' },
        content_version: { type: 'integer' },
        build_id: { type: 'keyword' },
        build_fingerprint: { type: 'keyword' },
        source_start_offset: { type: 'integer' },
        source_end_offset: { type: 'integer' },
        token_count: { type: 'integer' },
        block_type: { type: 'keyword' },
        layout_type: { type: 'keyword' },
        workbook_table_start: { type: 'long' },
        text_level: { type: 'integer' },
        page_number: { type: 'integer' },
        page_index: { type: 'integer' },
        bbox: { type: 'float' },
        parser_provider: { type: 'keyword' },
        parser_meta: { type: 'object', enabled: false },
        category_id: { type: 'keyword' },
        author_id: { type: 'keyword' },
        team_id: { type: 'keyword' },
        doc_status: { type: 'integer' },
        is_public: { type: 'boolean' },
        visibility: { type: 'keyword' },
        allowed_role_codes: { type: 'keyword' },
        allowed_user_ids: { type: 'keyword' },
        allowed_team_ids: { type: 'keyword' },
        permission_version: { type: 'integer' },
        chunk_level: { type: 'keyword' },
        parent_chunk_id: { type: 'keyword' },
        parent_index: { type: 'integer' },
        child_index: { type: 'integer' },
        publish_time: { type: 'date' },
      },
    });
  }

  private buildDocMap(chunk: DocumentChunk): Record<string, unknown> {
    const doc: Record<string, unknown> = {
      chunk_id: chunk.chunkId,
      document_id: chunk.documentId,
      document_title: chunk.documentTitle,
      document_title_ik: chunk.documentTitle,
      content: chunk.content,
      content_ik: chunk.content,
      heading: chunk.heading ?? null,
      heading_ik: chunk.heading ?? null,
      heading_path: chunk.headingPath ?? null,
      heading_path_ik: chunk.headingPath ?? null,
      content_hash: chunk.contentHash,
      content_version: chunk.contentVersion ?? null,
      build_id: chunk.buildId ?? null,
      build_fingerprint: chunk.buildFingerprint ?? null,
      source_start_offset: chunk.sourceStartOffset,
      source_end_offset: chunk.sourceEndOffset,
      token_count: chunk.tokenCount,
      block_type: chunk.blockType ?? 'text',
      layout_type: chunk.layoutType ?? null,
      ...(chunk.workbookTableStart != null ? { workbook_table_start: chunk.workbookTableStart } : {}),
      text_level: chunk.textLevel ?? null,
      page_number: chunk.pageNumber ?? null,
      page_index: chunk.pageIndex ?? null,
      bbox: chunk.bbox ?? null,
      parser_provider: chunk.parserProvider ?? 'builtin',
      parser_meta: chunk.parserMeta ?? null,
      chunk_index: chunk.chunkIndex,
      total_chunks: chunk.totalChunks,
      category_id: chunk.categoryId ?? null,
      author_id: chunk.authorId ?? null,
      team_id: chunk.teamId ?? null,
      doc_status: chunk.docStatus ?? null,
      is_public: chunk.isPublic ?? false,
      visibility: chunk.visibility ?? (chunk.isPublic ? 'public' : 'private'),
      allowed_role_codes: chunk.allowedRoleCodes ?? [],
      allowed_user_ids: chunk.allowedUserIds ?? [],
      allowed_team_ids: chunk.allowedTeamIds ?? [],
      permission_version: chunk.permissionVersion ?? 1,
      chunk_level: chunk.chunkLevel ?? 'child',
      parent_chunk_id: chunk.parentChunkId ?? null,
      parent_index: chunk.parentIndex ?? null,
      child_index: chunk.childIndex ?? null,
      publish_time: chunk.publishTime ?? null,
      indexed_at: new Date().toISOString(),
    };

    if (chunk.embedding?.length) {
      doc.embedding = chunk.embedding;
    }
    return doc;
  }

  private async createParentIndexIfNotExists() {
    if (
      !this.es ||
      (await this.es.indices.exists({ index: PARENT_CHUNK_INDEX }))
    )
      return;
    try {
      await this.es.indices.create({
        index: PARENT_CHUNK_INDEX,
        settings: {
          number_of_shards: 1,
          number_of_replicas: 0,
          refresh_interval: '5s',
        },
        mappings: {
          properties: {
            chunk_id: { type: 'keyword' },
            document_id: { type: 'keyword' },
            document_title: {
              type: 'text',
              fields: { keyword: { type: 'keyword' } },
            },
            content: { type: 'text' },
            content_ik: {
              type: 'text',
              analyzer: 'ik_max_word',
              search_analyzer: 'ik_smart',
            },
            heading: { type: 'keyword' },
            heading_path: { type: 'keyword' },
            content_hash: { type: 'keyword' },
            content_version: { type: 'integer' },
            build_id: { type: 'keyword' },
            build_fingerprint: { type: 'keyword' },
            source_start_offset: { type: 'integer' },
            source_end_offset: { type: 'integer' },
            token_count: { type: 'integer' },
            block_type: { type: 'keyword' },
            category_id: { type: 'keyword' },
            author_id: { type: 'keyword' },
            team_id: { type: 'keyword' },
            doc_status: { type: 'integer' },
            is_public: { type: 'boolean' },
            visibility: { type: 'keyword' },
            allowed_role_codes: { type: 'keyword' },
            allowed_user_ids: { type: 'keyword' },
            allowed_team_ids: { type: 'keyword' },
            permission_version: { type: 'integer' },
            parent_index: { type: 'integer' },
            total_chunks: { type: 'integer' },
            indexed_at: { type: 'date' },
          },
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('resource_already_exists')) throw error;
    }
  }

  private buildParentDocMap(chunk: DocumentChunk): Record<string, unknown> {
    return {
      chunk_id: chunk.chunkId,
      document_id: chunk.documentId,
      document_title: chunk.documentTitle,
      content: chunk.content,
      content_ik: chunk.content,
      heading: chunk.heading ?? null,
      heading_path: chunk.headingPath ?? null,
      content_hash: chunk.contentHash,
      content_version: chunk.contentVersion ?? null,
      build_id: chunk.buildId ?? null,
      build_fingerprint: chunk.buildFingerprint ?? null,
      source_start_offset: chunk.sourceStartOffset,
      source_end_offset: chunk.sourceEndOffset,
      token_count: chunk.tokenCount,
      block_type: chunk.blockType ?? 'text',
      category_id: chunk.categoryId ?? null,
      author_id: chunk.authorId ?? null,
      team_id: chunk.teamId ?? null,
      doc_status: chunk.docStatus ?? null,
      is_public: chunk.isPublic ?? false,
      visibility: chunk.visibility ?? (chunk.isPublic ? 'public' : 'private'),
      allowed_role_codes: chunk.allowedRoleCodes ?? [],
      allowed_user_ids: chunk.allowedUserIds ?? [],
      allowed_team_ids: chunk.allowedTeamIds ?? [],
      permission_version: chunk.permissionVersion ?? 1,
      parent_index: chunk.parentIndex ?? 0,
      total_chunks: chunk.totalChunks,
      indexed_at: new Date().toISOString(),
    };
  }
}
