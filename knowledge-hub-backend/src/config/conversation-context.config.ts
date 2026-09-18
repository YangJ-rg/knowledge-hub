import { registerAs } from '@nestjs/config';

export interface ConversationContextConfig {
  enabled: boolean;
  modelWindowTokens: number;
  outputReserveTokens: number;
  systemReserveTokens: number;
  ragReserveTokens: number;
  safetyMarginTokens: number;
  softThresholdRatio: number;
  hardThresholdRatio: number;
  targetRatio: number;
  recentTurns: number;
}

export const CONVERSATION_CONTEXT_CONFIG_NAMESPACE = 'conversationContext';

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

const conversationContextConfig = registerAs(
  CONVERSATION_CONTEXT_CONFIG_NAMESPACE,
  (): ConversationContextConfig => ({
    enabled: parseBoolean(process.env.CHAT_CONTEXT_ENABLED, true),
    modelWindowTokens: Number(
      process.env.CHAT_CONTEXT_MODEL_WINDOW_TOKENS ?? 32768,
    ),
    outputReserveTokens: Number(
      process.env.CHAT_CONTEXT_OUTPUT_RESERVE_TOKENS ?? 4096,
    ),
    systemReserveTokens: Number(
      process.env.CHAT_CONTEXT_SYSTEM_RESERVE_TOKENS ?? 2048,
    ),
    ragReserveTokens: Number(
      process.env.CHAT_CONTEXT_RAG_RESERVE_TOKENS ?? 4096,
    ),
    safetyMarginTokens: Number(
      process.env.CHAT_CONTEXT_SAFETY_MARGIN_TOKENS ?? 2048,
    ),
    softThresholdRatio: Number(
      process.env.CHAT_CONTEXT_SOFT_THRESHOLD_RATIO ?? 0.7,
    ),
    hardThresholdRatio: Number(
      process.env.CHAT_CONTEXT_HARD_THRESHOLD_RATIO ?? 0.9,
    ),
    targetRatio: Number(process.env.CHAT_CONTEXT_TARGET_RATIO ?? 0.45),
    recentTurns: Number(process.env.CHAT_CONTEXT_RECENT_TURNS ?? 6),
  }),
);

export default conversationContextConfig;
