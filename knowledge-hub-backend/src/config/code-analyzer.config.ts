import { registerAs } from '@nestjs/config';

export type CodeAnalyzerProvider = 'static' | 'codex';

export interface CodeAnalyzerConfig {
  /** `codex` 使用服务端配置的 OpenAI-compatible Codex 模型；`static` 只使用本地规则解析。 */
  provider: CodeAnalyzerProvider;
  apiKey: string;
  baseUrl?: string;
  model: string;
  temperature: number;
  timeoutMs: number;
  maxConcurrency: number;
  maxFileChars: number;
  fallbackEnabled: boolean;
  circuitBreakerFailures: number;
  circuitBreakerCooldownMs: number;
}

export const CODE_ANALYZER_CONFIG_NAMESPACE = 'codeAnalyzer';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

export default registerAs(
  CODE_ANALYZER_CONFIG_NAMESPACE,
  (): CodeAnalyzerConfig => ({
    provider: (
      process.env.CODE_ANALYZER_PROVIDER ?? 'static'
    ).toLowerCase() as CodeAnalyzerProvider,
    apiKey: process.env.CODE_ANALYZER_API_KEY ?? '',
    baseUrl: process.env.CODE_ANALYZER_BASE_URL || undefined,
    model: process.env.CODE_ANALYZER_MODEL ?? 'gpt-5-codex',
    temperature: Number(process.env.CODE_ANALYZER_TEMPERATURE ?? 0),
    timeoutMs: Number(process.env.CODE_ANALYZER_TIMEOUT_MS ?? 30000),
    maxConcurrency: Number(process.env.CODE_ANALYZER_MAX_CONCURRENCY ?? 4),
    maxFileChars: Number(process.env.CODE_ANALYZER_MAX_FILE_CHARS ?? 80000),
    fallbackEnabled: parseBoolean(
      process.env.CODE_ANALYZER_FALLBACK_ENABLED,
      true,
    ),
    circuitBreakerFailures: Number(
      process.env.CODE_ANALYZER_CIRCUIT_BREAKER_FAILURES ?? 3,
    ),
    circuitBreakerCooldownMs: Number(
      process.env.CODE_ANALYZER_CIRCUIT_BREAKER_COOLDOWN_MS ?? 60000,
    ),
  }),
);
