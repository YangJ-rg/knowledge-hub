import { rateLimitDefaults } from './app.config';
type Env = Record<string, unknown>;

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'off']);

function stringValue(config: Env, key: string): string | undefined {
  const value = config[key];
  if (value == null) return undefined;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return undefined;
}

function hasValue(config: Env, key: string): boolean {
  return Boolean(stringValue(config, key)?.trim());
}

function boolValue(config: Env, key: string, fallback: boolean): boolean {
  const raw = stringValue(config, key);
  if (raw == null || raw === '') return fallback;
  const normalized = raw.toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new Error(`${key} must be a boolean value`);
}

function validateInt(
  config: Env,
  key: string,
  options: { min?: number; max?: number } = {},
) {
  const raw = stringValue(config, key);
  if (raw == null || raw === '') return;
  const value = Number(raw);
  if (!Number.isInteger(value)) {
    throw new Error(`${key} must be an integer`);
  }
  if (options.min != null && value < options.min) {
    throw new Error(`${key} must be >= ${options.min}`);
  }
  if (options.max != null && value > options.max) {
    throw new Error(`${key} must be <= ${options.max}`);
  }
}

function validateNumber(
  config: Env,
  key: string,
  options: { min?: number; max?: number } = {},
) {
  const raw = stringValue(config, key);
  if (raw == null || raw === '') return;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${key} must be a finite number`);
  }
  if (options.min != null && value < options.min) {
    throw new Error(`${key} must be >= ${options.min}`);
  }
  if (options.max != null && value > options.max) {
    throw new Error(`${key} must be <= ${options.max}`);
  }
}

function validateUrl(config: Env, key: string) {
  const raw = stringValue(config, key);
  if (!raw) return;
  try {
    new URL(raw);
  } catch {
    throw new Error(`${key} must be a valid URL`);
  }
}

function requireAny(config: Env, keys: string[], reason: string) {
  if (keys.some((key) => hasValue(config, key))) return;
  if (keys.length === 1) {
    throw new Error(`${reason}: set ${keys[0]}`);
  }
  throw new Error(`${reason}: set one of ${keys.join(', ')}`);
}

function validateEnum(config: Env, key: string, values: string[]) {
  const raw = stringValue(config, key)?.trim().toLowerCase();
  if (!raw || values.includes(raw)) return;
  throw new Error(`${key} must be one of: ${values.join(', ')}`);
}

export function validateEnv(config: Env): Env {
  validateInt(config, 'PORT', { min: 1, max: 65535 });
  validateInt(config, 'SNOWFLAKE_WORKER_ID', { min: 0 });
  validateInt(config, 'SNOWFLAKE_OFFSET', { min: 0 });

  validateInt(config, 'POSTGRES_PORT', { min: 1, max: 65535 });
  validateUrl(config, 'EMBEDDING_BASE_URL');
  validateUrl(config, 'ANSWER_LLM_BASE_URL');
  validateUrl(config, 'IMAGE_OCR_BASE_URL');
  validateUrl(config, 'AGENTIC_RAG_LLM_BASE_URL');
  validateUrl(config, 'KG_LLM_BASE_URL');
  validateUrl(config, 'ELASTICSEARCH_NODE');
  validateUrl(config, 'RUSTFS_ENDPOINT');
  validateUrl(config, 'RUSTFS_PUBLIC_URL');
  validateUrl(config, 'MINERU_API_URL');
  validateUrl(config, 'NEO4J_URI');
  validateUrl(config, 'CROSS_ENCODER_API_URL');
  validateUrl(config, 'LANGFUSE_BASE_URL');
  validateUrl(config, 'SHORT_TERM_MEMORY_REDIS_URL');
  validateUrl(config, 'MEM0_BASE_URL');
  validateUrl(config, 'CODE_ANALYZER_BASE_URL');
  validateUrl(config, 'CODEX_BASE_URL');
  validateUrl(config, 'MCP_BASE_URL');
  validateUrl(config, 'MCP_PUBLIC_BASE_URL');
  validateInt(config, 'MCP_DEFAULT_TIMEOUT_MS', { min: 1000, max: 120000 });
  validateInt(config, 'MCP_MAX_OUTPUT_CHARS', { min: 1000, max: 1000000 });
  validateInt(config, 'MCP_MAX_CONCURRENT_CALLS', { min: 1, max: 64 });
  validateInt(config, 'MCP_AGENT_MAX_TOOL_CALLS', { min: 1, max: 10 });
  validateInt(config, 'MCP_AGENT_TOOL_TIMEOUT_MS', { min: 1000, max: 120000 });
  validateInt(config, 'MCP_AGENT_MAX_OUTPUT_CHARS', { min: 500, max: 200000 });
  if (
    boolValue(config, 'MCP_ENABLED', false) &&
    boolValue(config, 'MCP_SERVER_ENABLED', false)
  ) {
    requireAny(
      config,
      ['MCP_SERVER_API_KEY'],
      'MCP Server 已启用但未配置认证密钥',
    );
  }
  validateInt(config, 'CODEX_TIMEOUT_MS', { min: 5000 });
  validateInt(config, 'CODEX_MAX_ANSWER_CHARS', { min: 1000 });
  validateInt(config, 'CODEX_WORKER_CONCURRENCY', { min: 1, max: 16 });
  validateInt(config, 'CODEX_WORKER_TIMEOUT_MS', { min: 10000 });
  validateInt(config, 'CODEX_WORKER_MAX_OUTPUT_CHARS', { min: 1000 });
  validateInt(config, 'CODEX_WORKER_POLL_INTERVAL_MS', { min: 1000 });
  validateEnum(config, 'CODE_ANALYZER_PROVIDER', ['static', 'codex']);
  validateEnum(config, 'LANGFUSE_CONTENT_CAPTURE', [
    'full',
    'redacted',
    'none',
  ]);

  validateInt(config, 'EMBEDDING_DIMENSION', { min: 1 });
  validateInt(config, 'EMBEDDING_BATCH_SIZE', { min: 1 });
  validateInt(config, 'RAG_CHUNK_SIZE', { min: 1 });
  validateInt(config, 'RAG_CHUNK_OVERLAP', { min: 0 });
  validateInt(config, 'PIPELINE_BUILD_RUNNING_STALE_MS', { min: 1000 });
  validateInt(config, 'PIPELINE_BUILD_STALE_SWEEP_INTERVAL_MS', { min: 1000 });

  validateInt(config, 'RABBITMQ_CONNECT_TIMEOUT_MS', { min: 1 });
  validateInt(config, 'RABBITMQ_RETRY_DELAY_MS', { min: 1 });
  validateInt(config, 'RABBITMQ_MAX_RETRIES', { min: 0 });
  validateInt(config, 'RABBITMQ_OUTBOX_RETRY_DELAY_MS', { min: 1 });
  validateInt(config, 'RABBITMQ_OUTBOX_MAX_ATTEMPTS', { min: 1 });
  validateInt(config, 'RABBITMQ_OUTBOX_FLUSH_INTERVAL_MS', { min: 1 });

  validateInt(config, 'MINERU_TIMEOUT_MS', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_TIMEOUT_MS', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_TOP_N', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_BATCH_SIZE', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_MAX_CHARS', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_RETRY_COUNT', { min: 0 });
  validateInt(config, 'CROSS_ENCODER_CIRCUIT_BREAKER_FAILURES', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_CIRCUIT_BREAKER_COOLDOWN_MS', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_CACHE_TTL_MS', { min: 1 });
  validateInt(config, 'CROSS_ENCODER_CACHE_MAX_ENTRIES', { min: 1 });
  validateNumber(config, 'ANSWER_LLM_TEMPERATURE', { min: 0, max: 2 });
  validateInt(config, 'ANSWER_MAX_CITATIONS', { min: 1 });
  validateInt(config, 'ANSWER_CONTEXT_CHUNK_CHARS', { min: 1 });
  validateInt(config, 'ANSWER_CONTEXT_TOTAL_CHARS', { min: 1 });
  validateInt(config, 'IMAGE_OCR_TIMEOUT_MS', { min: 1 });
  validateInt(config, 'IMAGE_OCR_MAX_OUTPUT_TOKENS', { min: 1 });
  validateNumber(config, 'AGENTIC_RAG_LLM_TEMPERATURE', { min: 0, max: 2 });
  validateInt(config, 'AGENTIC_RAG_MAX_ROUNDS', { min: 1 });
  validateInt(config, 'AGENTIC_RAG_PLANNER_MAX_TOOLS_PER_ROUND', { min: 1 });
  validateInt(config, 'AGENTIC_RAG_JUDGE_CANDIDATE_TOP_N', { min: 1 });
  validateInt(config, 'AGENTIC_RAG_LLM_TIMEOUT_MS', { min: 1 });
  validateInt(config, 'AGENTIC_RAG_LLM_CIRCUIT_BREAKER_FAILURES', { min: 1 });
  validateInt(config, 'AGENTIC_RAG_LLM_CIRCUIT_BREAKER_COOLDOWN_MS', {
    min: 1,
  });
  validateInt(config, 'KG_LLM_CHUNK_BATCH_SIZE', { min: 1 });
  validateInt(config, 'KG_LLM_MAX_BATCHES', { min: 1 });
  validateInt(config, 'RATE_LIMIT_WINDOW_MS', { min: 1000 });
  validateInt(config, 'RATE_LIMIT_MAX', { min: 1 });
  for (const bucket of Object.keys(rateLimitDefaults)) {
    validateInt(config, 'RATE_LIMIT_' + bucket.toUpperCase() + '_MAX', {
      min: 1,
    });
  }
  validateInt(config, 'LANGFUSE_FLUSH_AT', { min: 1 });
  validateInt(config, 'LANGFUSE_FLUSH_INTERVAL', { min: 1 });
  validateInt(config, 'LANGFUSE_TIMEOUT', { min: 1 });
  validateInt(config, 'CHAT_CONTEXT_MODEL_WINDOW_TOKENS', { min: 4096 });
  validateInt(config, 'CHAT_CONTEXT_OUTPUT_RESERVE_TOKENS', { min: 1 });
  validateInt(config, 'CHAT_CONTEXT_SAFETY_MARGIN_TOKENS', { min: 0 });
  const contextInputBudget =
    Number(stringValue(config, 'CHAT_CONTEXT_MODEL_WINDOW_TOKENS') || 32768) -
    Number(stringValue(config, 'CHAT_CONTEXT_OUTPUT_RESERVE_TOKENS') || 4096) -
    Number(stringValue(config, 'CHAT_CONTEXT_SAFETY_MARGIN_TOKENS') || 2048);
  if (contextInputBudget < 256)
    throw new Error(
      'CHAT_CONTEXT Token budget must leave at least 256 input tokens',
    );
  validateInt(config, 'CHAT_CONTEXT_RECENT_TURNS', { min: 1, max: 20 });
  validateInt(config, 'SHORT_TERM_MEMORY_TTL_SECONDS', { min: 60 });
  validateInt(config, 'SHORT_TERM_MEMORY_MAX_ITEMS', { min: 1, max: 200 });
  validateInt(config, 'SHORT_TERM_MEMORY_RETRIEVAL_LIMIT', {
    min: 1,
    max: 50,
  });
  validateInt(config, 'SHORT_TERM_MEMORY_MAX_CHARS', { min: 200 });
  validateInt(config, 'SHORT_TERM_MEMORY_EXTRACTION_TIMEOUT_MS', { min: 100 });
  validateInt(config, 'SHORT_TERM_MEMORY_CONNECT_TIMEOUT_MS', { min: 100 });
  validateInt(config, 'MEM0_TIMEOUT_MS', { min: 100 });
  validateInt(config, 'MEM0_TOP_K', { min: 1, max: 50 });
  validateNumber(config, 'CODE_ANALYZER_TEMPERATURE', { min: 0, max: 2 });
  validateInt(config, 'CODE_ANALYZER_TIMEOUT_MS', { min: 1000 });
  validateInt(config, 'CODE_ANALYZER_MAX_CONCURRENCY', { min: 1, max: 32 });
  validateInt(config, 'CODE_ANALYZER_MAX_FILE_CHARS', { min: 1000 });
  validateInt(config, 'CODE_ANALYZER_CIRCUIT_BREAKER_FAILURES', { min: 1 });
  validateInt(config, 'CODE_ANALYZER_CIRCUIT_BREAKER_COOLDOWN_MS', {
    min: 1000,
  });
  validateInt(config, 'AGENT_SECURITY_MAX_QUERY_CHARS', {
    min: 100,
    max: 50000,
  });
  validateInt(config, 'AGENT_SECURITY_MAX_OUTPUT_CHARS', {
    min: 500,
    max: 200000,
  });
  validateInt(config, 'AGENT_SECURITY_MAX_TOOL_CALLS', { min: 1, max: 30 });
  validateInt(config, 'AGENT_SECURITY_TOOL_TIMEOUT_MS', { min: 1000 });
  validateInt(config, 'AGENT_SECURITY_REQUEST_TIMEOUT_MS', { min: 5000 });
  validateInt(config, 'AGENT_SECURITY_USER_WINDOW_MS', { min: 1000 });
  validateInt(config, 'AGENT_SECURITY_USER_MAX_REQUESTS', {
    min: 1,
    max: 10000,
  });

  boolValue(config, 'CORS_CREDENTIALS', false);
  boolValue(config, 'RATE_LIMIT_ENABLED', true);
  boolValue(config, 'RABBITMQ_ENABLED', true);
  boolValue(config, 'RUSTFS_ENABLED', true);
  boolValue(config, 'ELASTICSEARCH_ENABLED', true);
  boolValue(config, 'ANSWER_LLM_ENABLED', true);
  boolValue(config, 'IMAGE_OCR_ENABLED', false);
  boolValue(config, 'AGENTIC_RAG_DEFAULT_ENABLED', true);
  boolValue(config, 'AGENTIC_RAG_PLANNER_LLM_ENABLED', false);
  boolValue(config, 'AGENTIC_RAG_JUDGE_LLM_ENABLED', true);
  boolValue(config, 'AGENTIC_RAG_LLM_FALLBACK_ENABLED', true);
  boolValue(config, 'LANGFUSE_ENABLED', false);
  boolValue(config, 'LANGFUSE_MASK_INPUTS', true);
  boolValue(config, 'LANGFUSE_HASH_USER_IDS', true);
  boolValue(config, 'MEM0_ENABLED', false);
  boolValue(config, 'MEM0_FAIL_OPEN', true);
  boolValue(config, 'LANGFUSE_MEDIA_UPLOAD_ENABLED', false);
  boolValue(config, 'CHAT_CONTEXT_ENABLED', true);
  boolValue(config, 'SHORT_TERM_MEMORY_ENABLED', true);
  boolValue(config, 'SHORT_TERM_MEMORY_FAIL_OPEN', true);
  boolValue(config, 'SHORT_TERM_MEMORY_LLM_EXTRACTION_ENABLED', true);
  boolValue(config, 'SHORT_TERM_MEMORY_MANAGEMENT_API_ENABLED', true);
  boolValue(config, 'CODE_ANALYZER_FALLBACK_ENABLED', true);
  boolValue(config, 'CODE_DIRECT_ANSWER_ENABLED', false);
  boolValue(config, 'CODEX_WORKER_ENABLED', true);
  boolValue(config, 'CODEX_REQUIRES_OPENAI_AUTH', true);
  boolValue(config, 'AGENT_SECURITY_ENABLED', true);
  boolValue(config, 'AGENT_SECURITY_BLOCK_HIGH_RISK_INPUT', true);
  boolValue(config, 'MCP_AGENT_ENABLED', false);

  if (stringValue(config, 'NODE_ENV') === 'production') {
    requireAny(
      config,
      ['POSTGRES_PASSWORD'],
      'production database credentials are required',
    );
    requireAny(
      config,
      ['MONGO_URI'],
      'production MongoDB credentials are required',
    );
    if (boolValue(config, 'RABBITMQ_ENABLED', true)) {
      requireAny(
        config,
        ['RABBITMQ_URL'],
        'production RabbitMQ credentials are required',
      );
    }
    if (boolValue(config, 'NEO4J_ENABLED', false)) {
      requireAny(
        config,
        ['NEO4J_PASSWORD'],
        'production Neo4j credentials are required',
      );
    }
    if (boolValue(config, 'SHORT_TERM_MEMORY_ENABLED', true)) {
      requireAny(
        config,
        ['SHORT_TERM_MEMORY_REDIS_URL'],
        'production short-term memory credentials are required',
      );
    }
    if (boolValue(config, 'RUSTFS_ENABLED', true)) {
      requireAny(
        config,
        ['RUSTFS_ACCESS_KEY'],
        'production object storage credentials are required',
      );
      requireAny(
        config,
        ['RUSTFS_SECRET_KEY'],
        'production object storage credentials are required',
      );
    }
  }

  const modelConfigKey = stringValue(config, 'MODEL_CONFIG_ENCRYPTION_KEY');
  if (modelConfigKey && modelConfigKey.length < 32) {
    throw new Error(
      'MODEL_CONFIG_ENCRYPTION_KEY must be at least 32 characters',
    );
  }

  if (boolValue(config, 'CROSS_ENCODER_ENABLED', false)) {
    requireAny(config, ['CROSS_ENCODER_API_URL'], 'Cross Encoder is enabled');
  }

  if (boolValue(config, 'IMAGE_OCR_ENABLED', false)) {
    requireAny(
      config,
      ['IMAGE_OCR_API_KEY', 'ANSWER_LLM_API_KEY'],
      'Image OCR is enabled',
    );
  }

  if (boolValue(config, 'LANGFUSE_ENABLED', false)) {
    requireAny(config, ['LANGFUSE_PUBLIC_KEY'], 'Langfuse is enabled');
    requireAny(config, ['LANGFUSE_SECRET_KEY'], 'Langfuse is enabled');
  }

  if (boolValue(config, 'KG_LLM_EXTRACTION_ENABLED', false)) {
    requireAny(config, ['KG_LLM_API_KEY'], 'KG LLM extraction is enabled');
  }

  if (boolValue(config, 'MEM0_ENABLED', false)) {
    requireAny(config, ['MEM0_API_KEY'], 'Mem0 integration is enabled');
  }

  if (boolValue(config, 'ELASTICSEARCH_ENABLED', true)) {
    requireAny(config, ['ELASTICSEARCH_USERNAME'], 'Elasticsearch is enabled');
    requireAny(config, ['ELASTICSEARCH_PASSWORD'], 'Elasticsearch is enabled');
  }

  if (boolValue(config, 'API_KEY_AUTH_ENABLED', false)) {
    requireAny(config, ['API_KEY'], 'API key auth is enabled');
  }

  if (boolValue(config, 'AUTH_REQUIRED', config.NODE_ENV === 'production')) {
    requireAny(config, ['JWT_SECRET'], 'user authentication is required');
    if ((stringValue(config, 'JWT_SECRET') ?? '').length < 32) {
      throw new Error(
        'JWT_SECRET must be at least 32 characters when AUTH_REQUIRED=true',
      );
    }
  }

  return config;
}
