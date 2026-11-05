import { registerAs } from '@nestjs/config';

export interface ConversationContextConfig {
  enabled: boolean;
  modelWindowTokens: number;
  outputReserveTokens: number;
  safetyMarginTokens: number;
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
    safetyMarginTokens: Number(
      process.env.CHAT_CONTEXT_SAFETY_MARGIN_TOKENS ?? 2048,
    ),
    recentTurns: Number(process.env.CHAT_CONTEXT_RECENT_TURNS ?? 6),
  }),
);

export default conversationContextConfig;
