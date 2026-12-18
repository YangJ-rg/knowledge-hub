import { createHash } from 'node:crypto';
import { AsyncCache } from '../common/async-cache';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OpenAIEmbeddings } from '@langchain/openai';
import {
  PIPELINE_CONFIG_NAMESPACE,
  type PipelineConfig,
} from '../config/pipeline.config';
import { ModelConfigService } from '../rbac/model-config.service';

/**
 * 文本向量化服务（基于 LangChain OpenAIEmbeddings）
 *
 * <p>作用：把 chunk 文本变成固定维度浮点向量，供后续相似度检索。</p>
 *
 * <p>相关环境变量：</p>
 * - EMBEDDING_API_KEY
 * - EMBEDDING_BASE_URL、EMBEDDING_MODEL、EMBEDDING_DIMENSION、EMBEDDING_BATCH_SIZE
 */
@Injectable()
export class EmbeddingService {
  private readonly logger = new Logger(EmbeddingService.name);
  /** 向量维度，需与 ES dense_vector.dims 一致（kh_chunk.embedding） */
  private readonly dimension: number;
  private readonly embeddings: OpenAIEmbeddings | null;
  private readonly queries = new AsyncCache<number[]>(512, 300_000);
  private runtimeClient?: { key: string; client: OpenAIEmbeddings };
  private readonly batchSize: number;

  constructor(
    config: ConfigService,
    private readonly modelConfig?: ModelConfigService,
  ) {
    const pipelineConfig = config.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );

    if (!pipelineConfig) {
      throw new Error('Pipeline 配置未加载');
    }

    const { embedding } = pipelineConfig;
    this.dimension = embedding.dimension;
    // DashScope text-embedding-v3 单次最多 10 条；超过会 400 InvalidParameter
    const configuredBatch = Number(embedding.batchSize ?? 10);
    const batchSize = (this.batchSize = Math.min(
      Number.isFinite(configuredBatch) && configuredBatch > 0
        ? configuredBatch
        : 10,
      10,
    ));

    if (configuredBatch > 10) {
      this.logger.warn(
        `EMBEDDING_BATCH_SIZE=${configuredBatch} 超过 DashScope 上限，已钳制为 10`,
      );
    }

    const apiKey = embedding.apiKey;
    if (!apiKey) {
      this.logger.warn('未配置 EMBEDDING_API_KEY');
      this.embeddings = null;
      return;
    }

    const baseUrl = embedding.baseUrl;
    const model = embedding.model;

    this.embeddings = new OpenAIEmbeddings({
      apiKey,
      model,
      dimensions: this.dimension,
      batchSize,
      // Markdown chunk 保留换行，避免语义被过度压扁
      stripNewLines: false,
      configuration: {
        baseURL: baseUrl,
      },
    });
  }

  /** 单条嵌入 */
  async embed(text: string): Promise<number[]> {
    const client = await this.getClient();
    const key = createHash('sha256')
      .update(JSON.stringify([client.key, text]))
      .digest('hex');
    const vector = await this.queries.get(key, async () => {
      const [result] = await client.client.embedDocuments([text]);
      if (!result?.length || !result.every(Number.isFinite))
        throw new Error('无效的向量结果');
      return result;
    });
    return vector.slice();
  }

  /** 批量嵌入（内部按 EMBEDDING_BATCH_SIZE 切片） */
  async embedBatch(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    const { client } = await this.getClient();
    const vectors = await client.embedDocuments(texts);

    this.logger.debug(`嵌入完成：count=${vectors.length}`);

    return vectors;
  }

  private async getClient() {
    const runtime = await this.modelConfig?.getRuntime('embedding');
    if (!runtime?.apiKey || !runtime.model) {
      if (!this.embeddings)
        throw new Error('未配置 EMBEDDING_API_KEY，无法执行向量化');
      return { key: 'default', client: this.embeddings };
    }
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          runtime.apiKey,
          runtime.model,
          runtime.baseUrl,
          this.dimension,
        ]),
      )
      .digest('hex');
    if (this.runtimeClient?.key !== key) {
      this.runtimeClient = {
        key,
        client: new OpenAIEmbeddings({
          apiKey: runtime.apiKey,
          model: runtime.model,
          dimensions: this.dimension,
          batchSize: this.batchSize,
          stripNewLines: false,
          configuration: { baseURL: runtime.baseUrl },
        }),
      };
    }
    return this.runtimeClient;
  }
}
