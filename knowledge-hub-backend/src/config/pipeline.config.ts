import { registerAs } from '@nestjs/config';

export interface PipelineEmbeddingConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  dimension: number;
  batchSize: number;
}

export interface PipelineVectorIndexConfig {
  enabled: boolean;
  node: string;
  username: string;
  password: string;
  embeddingDims: number;
}

export interface PipelineSearchIndexConfig {
  enabled: boolean;
  node: string;
  username: string;
  password: string;
}

export interface PipelineChunkingConfig {
  chunkSizeTokens: number;
  chunkOverlapTokens: number;
  tokenizerModel: string;
  parentChildEnabled?: boolean;
  parentChunkSizeTokens?: number;
  parentChunkOverlapTokens?: number;
  childChunkSizeTokens?: number;
  childChunkOverlapTokens?: number;
  parentContextEnabled?: boolean;
  adjacentChunkCount?: number;
}

export interface PipelineBuildStatusConfig {
  runningStaleMs: number;
  staleSweepIntervalMs: number;
}

export interface PipelineConfig {
  embedding: PipelineEmbeddingConfig;
  vectorIndex: PipelineVectorIndexConfig;
  searchIndex: PipelineSearchIndexConfig;
  chunking: PipelineChunkingConfig;
  buildStatus: PipelineBuildStatusConfig;
}

export const PIPELINE_CONFIG_NAMESPACE = 'pipeline';

const embeddingDimension = Number(process.env.EMBEDDING_DIMENSION || 1024);

/**
 * 统一注册 pipeline 相关配置。
 *
 * 触发时机：
 * - 应用启动时由 `ConfigModule.forRoot({ load: [...] })` 执行；
 * - 执行结果以 `pipeline` 为 key 缓存在 Nest 配置容器里，供 Embedding / ES 索引服务读取。
 *
 * 这里把 embedding 和 Elasticsearch 的环境变量收口到同一份配置中，原因是它们属于同一条 RAG / Search 管线：
 * - embedding 负责把 chunk 文本转成向量；
 * - vectorIndex 负责把向量写入 Elasticsearch；
 * - searchIndex 负责把整篇文档快照写入 Elasticsearch；
 * - chunking 负责把长文切成适合后续向量化和检索的文本块；
 * - vectorIndex 共享同一个向量维度来源，避免多个地方各自读 `EMBEDDING_DIMENSION` 再互相对齐；
 * - searchIndex 复用同一套 ES 节点配置，避免全文检索和向量检索再分别维护环境变量。
 */
const pipelineConfig = registerAs(
  PIPELINE_CONFIG_NAMESPACE,
  (): PipelineConfig => ({
    embedding: {
      apiKey: process.env.EMBEDDING_API_KEY ?? '',
      baseUrl:
        process.env.EMBEDDING_BASE_URL ??
        'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: process.env.EMBEDDING_MODEL ?? 'text-embedding-v3',
      dimension: embeddingDimension,
      batchSize: Number(process.env.EMBEDDING_BATCH_SIZE ?? 10),
    },
    vectorIndex: {
      enabled: process.env.ELASTICSEARCH_ENABLED?.toLowerCase() !== 'false',
      node: process.env.ELASTICSEARCH_NODE || 'http://localhost:9200',
      username: process.env.ELASTICSEARCH_USERNAME || '',
      password: process.env.ELASTICSEARCH_PASSWORD || '',
      embeddingDims: embeddingDimension,
    },
    searchIndex: {
      enabled: process.env.ELASTICSEARCH_ENABLED?.toLowerCase() !== 'false',
      node: process.env.ELASTICSEARCH_NODE || 'http://localhost:9200',
      username: process.env.ELASTICSEARCH_USERNAME || '',
      password: process.env.ELASTICSEARCH_PASSWORD || '',
    },
    chunking: {
      chunkSizeTokens: Number(process.env.RAG_CHUNK_SIZE ?? 512),
      chunkOverlapTokens: Number(process.env.RAG_CHUNK_OVERLAP ?? 64),
      tokenizerModel:
        process.env.EMBEDDING_TOKENIZER_MODEL ?? 'text-embedding-v3',
      parentChildEnabled:
        process.env.RAG_PARENT_CHILD_CHUNKING_ENABLED?.toLowerCase() !==
        'false',
      parentChunkSizeTokens: Number(process.env.RAG_PARENT_CHUNK_SIZE ?? 1600),
      parentChunkOverlapTokens: Number(
        process.env.RAG_PARENT_CHUNK_OVERLAP ?? 192,
      ),
      childChunkSizeTokens: Number(
        process.env.RAG_CHILD_CHUNK_SIZE ?? process.env.RAG_CHUNK_SIZE ?? 450,
      ),
      childChunkOverlapTokens: Number(
        process.env.RAG_CHILD_CHUNK_OVERLAP ??
          process.env.RAG_CHUNK_OVERLAP ??
          64,
      ),
      parentContextEnabled:
        process.env.RAG_PARENT_CONTEXT_ENABLED?.toLowerCase() !== 'false',
      adjacentChunkCount: Number(process.env.RAG_ADJACENT_CHUNK_COUNT ?? 1),
    },
    buildStatus: {
      runningStaleMs: Number(
        process.env.PIPELINE_BUILD_RUNNING_STALE_MS ?? 30 * 60 * 1000,
      ),
      staleSweepIntervalMs: Number(
        process.env.PIPELINE_BUILD_STALE_SWEEP_INTERVAL_MS ?? 5 * 60 * 1000,
      ),
    },
  }),
);

export const pipelineConfigLoaders = [pipelineConfig];
