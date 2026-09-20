import { registerAs } from '@nestjs/config';

export interface ImageOcrConfig {
  enabled: boolean;
  apiKey: string;
  baseUrl?: string;
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
}

export const IMAGE_OCR_CONFIG_NAMESPACE = 'imageOcr';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const imageOcrConfig = registerAs(
  IMAGE_OCR_CONFIG_NAMESPACE,
  (): ImageOcrConfig => ({
    enabled: parseBoolean(process.env.IMAGE_OCR_ENABLED, false),
    apiKey:
      process.env.IMAGE_OCR_API_KEY || process.env.ANSWER_LLM_API_KEY || '',
    baseUrl:
      process.env.IMAGE_OCR_BASE_URL ||
      process.env.ANSWER_LLM_BASE_URL ||
      undefined,
    model: process.env.IMAGE_OCR_MODEL || 'qwen-vl-plus',
    timeoutMs: Number(process.env.IMAGE_OCR_TIMEOUT_MS ?? 30000),
    maxOutputTokens: Number(process.env.IMAGE_OCR_MAX_OUTPUT_TOKENS ?? 2000),
  }),
);

export default imageOcrConfig;
