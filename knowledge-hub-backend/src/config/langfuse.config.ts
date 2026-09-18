import { registerAs } from '@nestjs/config';

export interface LangfuseConfig {
  enabled: boolean;
  publicKey?: string;
  secretKey?: string;
  baseUrl: string;
  environment: string;
  release: string;
  flushAt: number;
  flushIntervalSeconds: number;
  timeoutSeconds: number;
  maskInputs: boolean;
  contentCapture: 'full' | 'redacted' | 'none';
  hashUserIds: boolean;
  mediaUploadEnabled: boolean;
}

export const LANGFUSE_CONFIG_NAMESPACE = 'langfuse';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const langfuseConfig = registerAs(
  LANGFUSE_CONFIG_NAMESPACE,
  (): LangfuseConfig => ({
    enabled: parseBoolean(process.env.LANGFUSE_ENABLED, false),
    publicKey: process.env.LANGFUSE_PUBLIC_KEY || undefined,
    secretKey: process.env.LANGFUSE_SECRET_KEY || undefined,
    baseUrl: process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com',
    environment:
      process.env.LANGFUSE_TRACING_ENVIRONMENT ||
      process.env.NODE_ENV ||
      'development',
    release:
      process.env.LANGFUSE_TRACING_RELEASE ||
      process.env.LANGFUSE_RELEASE ||
      process.env.npm_package_version ||
      'local',
    flushAt: Number(process.env.LANGFUSE_FLUSH_AT ?? 20),
    flushIntervalSeconds: Number(process.env.LANGFUSE_FLUSH_INTERVAL ?? 5),
    timeoutSeconds: Number(process.env.LANGFUSE_TIMEOUT ?? 5),
    maskInputs: parseBoolean(process.env.LANGFUSE_MASK_INPUTS, true),
    contentCapture: parseContentCapture(
      process.env.LANGFUSE_CONTENT_CAPTURE,
      parseBoolean(process.env.LANGFUSE_MASK_INPUTS, true)
        ? 'redacted'
        : 'full',
    ),
    hashUserIds: parseBoolean(process.env.LANGFUSE_HASH_USER_IDS, true),
    mediaUploadEnabled: parseBoolean(
      process.env.LANGFUSE_MEDIA_UPLOAD_ENABLED,
      false,
    ),
  }),
);

function parseContentCapture(
  value: string | undefined,
  fallback: LangfuseConfig['contentCapture'],
): LangfuseConfig['contentCapture'] {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return fallback;
  if (
    normalized === 'full' ||
    normalized === 'redacted' ||
    normalized === 'none'
  ) {
    return normalized;
  }
  return fallback;
}

export default langfuseConfig;
