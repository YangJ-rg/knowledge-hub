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
import { elasticsearchClientOptions } from './elasticsearch-client.options';

/** ES 文档级全文检索索引名 */
const ES_INDEX = 'kh_document';

/**
 * 文档级全文搜索索引
 *
 * <p>与 RAG 向量索引的区别：</p>
 * - 这里是「整篇文档」一条记录（标题/摘要/完整解析正文），给关键词搜索用
 * - RAG 是「多块 + 向量」，给语义检索用
 *
 * <p>仅写入 Elasticsearch `kh_document`；ES 不可用时跳过写入并打日志。</p>
 */
@Injectable()
export class SearchIndexService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SearchIndexService.name);
  private es: Client | null = null;
  private readonly esEnabled: boolean;
  private readonly esConfig: PipelineConfig['searchIndex'];

  constructor(private readonly config: ConfigService) {
    const pipelineConfig = this.config.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );

    if (!pipelineConfig) {
      throw new Error('Pipeline 配置未加载');
    }

    this.esConfig = pipelineConfig.searchIndex;
    this.esEnabled = this.esConfig.enabled;
  }

  async onModuleInit() {
    if (!this.esEnabled) {
      this.logger.warn('Elasticsearch 已禁用，搜索索引将跳过写入');
      return;
    }

    if (!(await this.ensureAvailable())) {
      this.logger.warn('Elasticsearch 不可用，搜索索引将在下次请求时重试连接');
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

  /**
   * Upsert 一篇文档的搜索记录。
   * @param doc 字段约定见 PipelineOrchestrator.buildSearchIndexData
   */
  async indexDocument(doc: Record<string, unknown>) {
    if (!(await this.ensureAvailable())) {
      if (this.esEnabled) {
        throw new Error(
          `搜索索引写入失败，Elasticsearch 当前不可用：documentId=${String(doc.id)}`,
        );
      }
      this.logger.warn(
        `跳过搜索索引写入（ES 不可用）：documentId=${String(doc.id)}`,
      );
      return;
    }
    const es = this.es;
    if (!es) return;

    const id = String(doc.id);

    await es.index({
      index: ES_INDEX,
      id,
      document: {
        ...doc,
        indexedAt: new Date().toISOString(),
      },
      refresh: true,
    });

    this.logger.log(`搜索索引已写入 ES：documentId=${id}`);
  }

  /** 下架 / 删除时从 ES 移除 */
  async deleteDocument(documentId: string) {
    if (!(await this.ensureAvailable())) {
      if (this.esEnabled) {
        throw new Error(
          `搜索索引删除失败，Elasticsearch 当前不可用：documentId=${documentId}`,
        );
      }
      this.logger.warn(
        `跳过搜索索引删除（ES 不可用）：documentId=${documentId}`,
      );
      return;
    }
    const es = this.es;
    if (!es) return;

    try {
      await es.delete({
        index: ES_INDEX,
        id: documentId,
        refresh: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      if (!this.isNotFoundError(error)) {
        this.logger.warn(`ES 删除失败：documentId=${documentId}, ${message}`);
        throw error;
      }
    }

    this.logger.log(`搜索索引已删除：documentId=${documentId}`);
  }

  async hasIndexedDocument(documentId: string, buildFingerprint: string) {
    if (!(await this.ensureAvailable())) return false;
    const es = this.es;
    if (!es) return false;

    try {
      const response = await es.count({
        index: ES_INDEX,
        query: {
          bool: {
            filter: [
              { term: { id: documentId } },
              { term: { buildFingerprint } },
            ],
          },
        },
      });

      return response.count > 0;
    } catch (error) {
      if (this.isNotFoundError(error)) return false;
      throw error;
    }
  }

  /** 索引不存在则创建基础 mapping（text + keyword） */
  private async ensureEsIndex() {
    if (!this.es) return;

    const exists = await this.es.indices.exists({ index: ES_INDEX });

    if (!exists) {
      await this.es.indices.create({
        index: ES_INDEX,
        mappings: {
          properties: {
            id: { type: 'keyword' },
            title: { type: 'text' },
            summary: { type: 'text' },
            content: { type: 'text' },
            tags: { type: 'keyword' },
            status: { type: 'integer' },
            contentVersion: { type: 'integer' },
            buildId: { type: 'keyword' },
            buildFingerprint: { type: 'keyword' },
            parseProvider: { type: 'keyword' },
            categoryId: { type: 'keyword' },
            authorId: { type: 'keyword' },
            teamId: { type: 'keyword' },
            isPublic: { type: 'boolean' },
            visibility: { type: 'keyword' },
            allowedRoleCodes: { type: 'keyword' },
            allowedUserIds: { type: 'keyword' },
            allowedTeamIds: { type: 'keyword' },
            permissionVersion: { type: 'integer' },
            publishTime: { type: 'date' },
          },
        },
      });

      this.logger.log(`已创建 ES 索引：${ES_INDEX}`);
      return;
    }

    await this.ensureSearchFieldMappings();
  }

  private async ensureAvailable() {
    if (!this.esEnabled) return false;
    if (this.es) return true;

    const client = new Client(elasticsearchClientOptions(this.esConfig));
    try {
      const health = await client.cluster.health();
      this.es = client;
      this.logger.log(
        `SearchIndex ES 已连接：${this.esConfig.node}, status=${health.status}`,
      );
      await this.ensureEsIndex();
      return true;
    } catch (error) {
      await client.close().catch(() => undefined);
      this.es = null;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Elasticsearch 不可用，搜索索引暂不可用：${message}`);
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

  /** 已有 kh_document 索引追加构建追踪字段，避免老环境必须删索引重建。 */
  private async ensureSearchFieldMappings() {
    if (!this.es) return;

    await this.es.indices.putMapping({
      index: ES_INDEX,
      properties: {
        contentVersion: { type: 'integer' },
        buildId: { type: 'keyword' },
        buildFingerprint: { type: 'keyword' },
        parseProvider: { type: 'keyword' },
        teamId: { type: 'keyword' },
        isPublic: { type: 'boolean' },
        visibility: { type: 'keyword' },
        allowedRoleCodes: { type: 'keyword' },
        allowedUserIds: { type: 'keyword' },
        allowedTeamIds: { type: 'keyword' },
        permissionVersion: { type: 'integer' },
      },
    });
  }
}
