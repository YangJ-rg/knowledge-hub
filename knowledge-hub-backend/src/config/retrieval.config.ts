import { registerAs } from '@nestjs/config';

export interface CrossEncoderConfig {
  enabled: boolean;
  apiUrl?: string;
  timeoutMs: number;
  topN: number;
  batchSize: number;
  maxChars: number;
  retryCount: number;
  circuitBreakerFailures: number;
  circuitBreakerCooldownMs: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
}

export interface AnswerLlmConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl?: string;
  model: string;
  temperature: number;
  maxCitations: number;
  contextChunkChars: number;
  contextTotalChars: number;
}

export interface AgenticRagConfig {
  defaultEnabled: boolean;
  plannerLlmEnabled: boolean;
  judgeLlmEnabled: boolean;
  apiKey: string;
  baseUrl?: string;
  model: string;
  temperature: number;
  maxRounds: number;
  plannerMaxToolsPerRound: number;
  judgeCandidateTopN: number;
  llmTimeoutMs: number;
  llmFallbackEnabled: boolean;
  llmCircuitBreakerFailures: number;
  llmCircuitBreakerCooldownMs: number;
}

export interface RetrievalConfig {
  crossEncoder: CrossEncoderConfig;
  answer: AnswerLlmConfig;
  agentic: AgenticRagConfig;
}

export const RETRIEVAL_CONFIG_NAMESPACE = 'retrieval';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/**
 * 检索与问答生成配置。
 *
 * 这里集中维护 Cross Encoder、Answer LLM 与 Agentic RAG 的环境变量，避免检索服务里直接散落
 * `CROSS_ENCODER_*`、`ANSWER_*`、`AGENTIC_RAG_*` 等变量名。
 */
const retrievalConfig = registerAs(
  RETRIEVAL_CONFIG_NAMESPACE,
  (): RetrievalConfig => ({
    crossEncoder: {
      enabled: parseBoolean(process.env.CROSS_ENCODER_ENABLED, false),
      apiUrl: process.env.CROSS_ENCODER_API_URL || undefined,
      timeoutMs: Number(process.env.CROSS_ENCODER_TIMEOUT_MS ?? 2000),
      topN: Number(process.env.CROSS_ENCODER_TOP_N ?? 30),
      batchSize: Number(process.env.CROSS_ENCODER_BATCH_SIZE ?? 30),
      maxChars: Number(process.env.CROSS_ENCODER_MAX_CHARS ?? 1200),
      retryCount: Number(process.env.CROSS_ENCODER_RETRY_COUNT ?? 1),
      circuitBreakerFailures: Number(
        process.env.CROSS_ENCODER_CIRCUIT_BREAKER_FAILURES ?? 3,
      ),
      circuitBreakerCooldownMs: Number(
        process.env.CROSS_ENCODER_CIRCUIT_BREAKER_COOLDOWN_MS ?? 30000,
      ),
      cacheTtlMs: Number(process.env.CROSS_ENCODER_CACHE_TTL_MS ?? 600000),
      cacheMaxEntries: Number(
        process.env.CROSS_ENCODER_CACHE_MAX_ENTRIES ?? 500,
      ),
    },
    answer: {
      enabled: parseBoolean(process.env.ANSWER_LLM_ENABLED, true),
      apiKey: process.env.ANSWER_LLM_API_KEY ?? '',
      baseUrl: process.env.ANSWER_LLM_BASE_URL || undefined,
      model: process.env.ANSWER_LLM_MODEL ?? 'qwen-plus',
      temperature: Number(process.env.ANSWER_LLM_TEMPERATURE ?? 0.2),
      maxCitations: Number(process.env.ANSWER_MAX_CITATIONS ?? 8),
      contextChunkChars: Number(process.env.ANSWER_CONTEXT_CHUNK_CHARS ?? 1000),
      contextTotalChars: Number(process.env.ANSWER_CONTEXT_TOTAL_CHARS ?? 6000),
    },
    agentic: {
      defaultEnabled: parseBoolean(
        process.env.AGENTIC_RAG_DEFAULT_ENABLED,
        true,
      ),
      plannerLlmEnabled: parseBoolean(
        process.env.AGENTIC_RAG_PLANNER_LLM_ENABLED,
        false,
      ),
      judgeLlmEnabled: parseBoolean(
        process.env.AGENTIC_RAG_JUDGE_LLM_ENABLED,
        true,
      ),
      apiKey: process.env.AGENTIC_RAG_LLM_API_KEY ?? '',
      baseUrl: process.env.AGENTIC_RAG_LLM_BASE_URL || undefined,
      model: process.env.ANSWER_LLM_MODEL ?? 'qwen-plus',
      temperature: Number(process.env.AGENTIC_RAG_LLM_TEMPERATURE ?? 0),
      maxRounds: Number(process.env.AGENTIC_RAG_MAX_ROUNDS ?? 2),
      plannerMaxToolsPerRound: Number(
        process.env.AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND ?? 3,
      ),
      judgeCandidateTopN: Number(
        process.env.AGENTIC_RAG_JUDGE_CANDIDATE_TOP_N ?? 8,
      ),
      llmTimeoutMs: Number(process.env.AGENTIC_RAG_LLM_TIMEOUT_MS ?? 8000),
      llmFallbackEnabled: parseBoolean(
        process.env.AGENTIC_RAG_LLM_FALLBACK_ENABLED,
        true,
      ),
      llmCircuitBreakerFailures: Number(
        process.env.AGENTIC_RAG_LLM_CIRCUIT_BREAKER_FAILURES ?? 3,
      ),
      llmCircuitBreakerCooldownMs: Number(
        process.env.AGENTIC_RAG_LLM_CIRCUIT_BREAKER_COOLDOWN_MS ?? 30000,
      ),
    },
  }),
);

export default retrievalConfig;
