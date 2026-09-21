import { registerAs } from '@nestjs/config';

export type McpTransport = 'streamable_http' | 'stdio';

export interface McpConfig {
  enabled: boolean;
  serverEnabled: boolean;
  serverPath: string;
  serverApiKey: string;
  publicBaseUrl: string;
  clientEnabled: boolean;
  defaultTimeoutMs: number;
  maxOutputChars: number;
  maxConcurrentCalls: number;
  allowStdio: boolean;
  agentEnabled: boolean;
  agentMaxToolCalls: number;
  agentToolTimeoutMs: number;
  agentMaxOutputChars: number;
  trustedUserHeaderEnabled: boolean;
  endpointHostAllowlist: string[];
}

export const MCP_CONFIG_NAMESPACE = 'mcp';

function bool(value: string | undefined, fallback: boolean) {
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const mcpConfig = registerAs(MCP_CONFIG_NAMESPACE, (): McpConfig => ({
  enabled: bool(process.env.MCP_ENABLED, false),
  serverEnabled: bool(process.env.MCP_SERVER_ENABLED, false),
  serverPath: process.env.MCP_SERVER_PATH ?? '/mcp',
  serverApiKey: process.env.MCP_SERVER_API_KEY ?? '',
  // MCP_BASE_URL is retained as a compatibility alias for earlier deployments.
  publicBaseUrl: (process.env.MCP_PUBLIC_BASE_URL ?? process.env.MCP_BASE_URL ?? '')
    .trim()
    .replace(/\/+$/, ''),
  clientEnabled: bool(process.env.MCP_CLIENT_ENABLED, false),
  defaultTimeoutMs: Number(process.env.MCP_DEFAULT_TIMEOUT_MS ?? 15000),
  maxOutputChars: Number(process.env.MCP_MAX_OUTPUT_CHARS ?? 20000),
  maxConcurrentCalls: Number(process.env.MCP_MAX_CONCURRENT_CALLS ?? 4),
  allowStdio: bool(process.env.MCP_ALLOW_STDIO, false),
  // AI 问答使用外部工具是显式 opt-in；已有 MCP 服务不会因升级自动暴露给模型。
  agentEnabled: bool(process.env.MCP_AGENT_ENABLED, false),
  agentMaxToolCalls: Number(process.env.MCP_AGENT_MAX_TOOL_CALLS ?? 2),
  agentToolTimeoutMs: Number(process.env.MCP_AGENT_TOOL_TIMEOUT_MS ?? 8000),
  agentMaxOutputChars: Number(process.env.MCP_AGENT_MAX_OUTPUT_CHARS ?? 12000),
  trustedUserHeaderEnabled: bool(
    process.env.TRUSTED_USER_HEADER_ENABLED,
    false,
  ),
  endpointHostAllowlist: (process.env.MCP_ENDPOINT_HOST_ALLOWLIST ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean),
}));

export default mcpConfig;
