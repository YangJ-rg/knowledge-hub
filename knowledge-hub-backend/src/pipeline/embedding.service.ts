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
  private embeddings: OpenAIEmbeddings | null;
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
    const [vec] = await this.embedBatch([text]);

    return vec;
  }

  /** 批量嵌入（内部按 EMBEDDING_BATCH_SIZE 切片） */
  async embedBatch(texts: string[]): Promise<number[][]> {
    if (!texts.length) return [];
    await this.refreshRuntimeConfig();
    if (!this.embeddings) {
      throw new Error('未配置 EMBEDDING_API_KEY，无法执行向量化');
    }

    const vectors = await this.embeddings.embedDocuments(texts);

    this.logger.debug(`嵌入完成：count=${vectors.length}`);

    return vectors;
  }

  private async refreshRuntimeConfig() {
    if (!this.modelConfig) return;
    const runtime = await this.modelConfig.getRuntime('embedding');
    if (!runtime) return;
    if (runtime.apiKey && runtime.model) {
      this.embeddings = new OpenAIEmbeddings({
        apiKey: runtime.apiKey,
        model: runtime.model,
        dimensions: this.dimension,
        batchSize: this.batchSize,
        stripNewLines: false,
        configuration: { baseURL: runtime.baseUrl },
      });
    }
  }
}
