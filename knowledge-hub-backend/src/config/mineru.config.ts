import { registerAs } from '@nestjs/config';

export interface MineruConfig {
  enabled: boolean;
  supportedExtensions: string[];
  timeoutMs: number;
  apiUrl: string;
  backend?: string;
  method?: string;
  lang?: string;
}

export const MINERU_CONFIG_NAMESPACE = 'mineru';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function parseList(value: string | undefined, fallback: string[]): string[] {
  if (!value?.trim()) return fallback;
  return value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * MinerU 解析配置。
 *
 * 这里默认关闭，避免未启动 Docker MinerU 服务时影响现有上传流程。
 * 开启后 FileParserService 会调用 docker-compose 中的 mineru-api，
 * 调用失败再降级到当前内置 parser。
 */
const mineruConfig = registerAs(MINERU_CONFIG_NAMESPACE, (): MineruConfig => ({
  enabled: parseBoolean(process.env.MINERU_ENABLED, false),
  supportedExtensions: parseList(process.env.MINERU_EXTENSIONS, [
    'pdf',
    'docx',
    'pptx',
    'xlsx',
  ]),
  timeoutMs: Number(process.env.MINERU_TIMEOUT_MS ?? 180000),
  apiUrl: process.env.MINERU_API_URL || 'http://localhost:8000',
  backend: process.env.MINERU_BACKEND || undefined,
  method: process.env.MINERU_METHOD || undefined,
  lang: process.env.MINERU_LANG || undefined,
}));

export default mineruConfig;
