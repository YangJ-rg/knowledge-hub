import { registerAs } from '@nestjs/config';

export interface KgLlmConfig {
  extractionEnabled: boolean;
  apiKey: string;
  baseUrl?: string;
  model: string;
  chunkBatchSize: number;
  maxBatches: number;
}

export interface KgConfig {
  llm: KgLlmConfig;
}

export const KG_CONFIG_NAMESPACE = 'kg';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/**
 * 知识图谱抽取配置。
 *
 * Neo4j 连接信息仍归 `neo4j.config.ts` 管；这里仅收口 KG 抽取阶段需要的 LLM 参数。
 */
const kgConfig = registerAs(KG_CONFIG_NAMESPACE, (): KgConfig => ({
  llm: {
    extractionEnabled: parseBoolean(
      process.env.KG_LLM_EXTRACTION_ENABLED,
      false,
    ),
    apiKey: process.env.KG_LLM_API_KEY ?? '',
    baseUrl: process.env.KG_LLM_BASE_URL || undefined,
    model: process.env.KG_LLM_MODEL ?? 'qwen-plus',
    chunkBatchSize: Number(process.env.KG_LLM_CHUNK_BATCH_SIZE ?? 8),
    maxBatches: Number(process.env.KG_LLM_MAX_BATCHES ?? 20),
  },
}));

export default kgConfig;
