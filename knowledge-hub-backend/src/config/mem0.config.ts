import { registerAs } from '@nestjs/config';

export interface Mem0Config {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  topK: number;
  failOpen: boolean;
}

export const MEM0_CONFIG_NAMESPACE = 'mem0';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const mem0Config = registerAs(MEM0_CONFIG_NAMESPACE, (): Mem0Config => ({
  enabled: parseBoolean(process.env.MEM0_ENABLED, false),
  baseUrl: (process.env.MEM0_BASE_URL ?? 'http://localhost:8888').replace(
    /\/$/,
    '',
  ),
  apiKey: process.env.MEM0_API_KEY ?? '',
  timeoutMs: Number(process.env.MEM0_TIMEOUT_MS ?? 5000),
  topK: Number(process.env.MEM0_TOP_K ?? 5),
  failOpen: parseBoolean(process.env.MEM0_FAIL_OPEN, true),
}));

export default mem0Config;
