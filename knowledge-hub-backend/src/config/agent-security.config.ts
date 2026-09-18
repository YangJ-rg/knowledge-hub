import { registerAs } from '@nestjs/config';

export const AGENT_SECURITY_CONFIG_NAMESPACE = 'agentSecurity';

export interface AgentSecurityConfig {
  enabled: boolean;
  blockHighRiskInput: boolean;
  maxQueryChars: number;
  maxOutputChars: number;
  maxToolCalls: number;
  toolTimeoutMs: number;
  requestTimeoutMs: number;
  perUserWindowMs: number;
  perUserMaxRequests: number;
}

function bool(value: string | undefined, fallback: boolean) {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const agentSecurityConfig = registerAs(
  AGENT_SECURITY_CONFIG_NAMESPACE,
  (): AgentSecurityConfig => ({
    enabled: bool(process.env.AGENT_SECURITY_ENABLED, true),
    blockHighRiskInput: bool(
      process.env.AGENT_SECURITY_BLOCK_HIGH_RISK_INPUT,
      true,
    ),
    maxQueryChars: Number(process.env.AGENT_SECURITY_MAX_QUERY_CHARS ?? 4000),
    maxOutputChars: Number(
      process.env.AGENT_SECURITY_MAX_OUTPUT_CHARS ?? 20000,
    ),
    maxToolCalls: Number(process.env.AGENT_SECURITY_MAX_TOOL_CALLS ?? 6),
    toolTimeoutMs: Number(process.env.AGENT_SECURITY_TOOL_TIMEOUT_MS ?? 15000),
    requestTimeoutMs: Number(
      process.env.AGENT_SECURITY_REQUEST_TIMEOUT_MS ?? 120000,
    ),
    perUserWindowMs: Number(process.env.AGENT_SECURITY_USER_WINDOW_MS ?? 60000),
    perUserMaxRequests: Number(
      process.env.AGENT_SECURITY_USER_MAX_REQUESTS ?? 20,
    ),
  }),
);

export default agentSecurityConfig;
