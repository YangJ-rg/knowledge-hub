import { registerAs } from '@nestjs/config';

export interface ShortTermMemoryConfig {
  enabled: boolean;
  redisUrl: string;
  keyPrefix: string;
  ttlSeconds: number;
  maxItems: number;
  retrievalLimit: number;
  maxChars: number;
  extractionTimeoutMs: number;
  connectTimeoutMs: number;
  failOpen: boolean;
  llmExtractionEnabled: boolean;
  managementApiEnabled: boolean;
}

export const SHORT_TERM_MEMORY_CONFIG_NAMESPACE = 'shortTermMemory';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const shortTermMemoryConfig = registerAs(
  SHORT_TERM_MEMORY_CONFIG_NAMESPACE,
  (): ShortTermMemoryConfig => ({
    enabled: parseBoolean(process.env.SHORT_TERM_MEMORY_ENABLED, true),
    redisUrl:
      process.env.SHORT_TERM_MEMORY_REDIS_URL ??
      'redis://:memory_redis_123456@localhost:6379/0',
    keyPrefix: process.env.SHORT_TERM_MEMORY_KEY_PREFIX ?? 'kh:stm:v1',
    ttlSeconds: Number(process.env.SHORT_TERM_MEMORY_TTL_SECONDS ?? 86400),
    maxItems: Number(process.env.SHORT_TERM_MEMORY_MAX_ITEMS ?? 32),
    retrievalLimit: Number(process.env.SHORT_TERM_MEMORY_RETRIEVAL_LIMIT ?? 8),
    maxChars: Number(process.env.SHORT_TERM_MEMORY_MAX_CHARS ?? 3000),
    extractionTimeoutMs: Number(
      process.env.SHORT_TERM_MEMORY_EXTRACTION_TIMEOUT_MS ?? 3000,
    ),
    connectTimeoutMs: Number(
      process.env.SHORT_TERM_MEMORY_CONNECT_TIMEOUT_MS ?? 1500,
    ),
    failOpen: parseBoolean(process.env.SHORT_TERM_MEMORY_FAIL_OPEN, true),
    llmExtractionEnabled: parseBoolean(
      process.env.SHORT_TERM_MEMORY_LLM_EXTRACTION_ENABLED,
      true,
    ),
    managementApiEnabled: parseBoolean(
      process.env.SHORT_TERM_MEMORY_MANAGEMENT_API_ENABLED,
      true,
    ),
  }),
);

export default shortTermMemoryConfig;
