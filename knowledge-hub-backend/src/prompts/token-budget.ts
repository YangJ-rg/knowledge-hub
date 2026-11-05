import type { ConfigService } from '@nestjs/config';
import type { ChatOpenAI } from '@langchain/openai';
import { getEncoding } from 'js-tiktoken';
import type { ConversationContextConfig } from '../config/conversation-context.config';

const encoding = getEncoding('cl100k_base');
const budgets = new WeakMap<ChatOpenAI, PromptTokenBudget>();

export class PromptBudgetExceededError extends Error {
  constructor() {
    super('本次请求的必要内容超过模型上下文预算，请缩短问题或拆分任务后重试。');
    this.name = 'PromptBudgetExceededError';
  }
}

/** Local estimate of the actual serialized input, with explicit output and safety allowances. */
export class PromptTokenBudget {
  readonly windowTokens: number;
  readonly outputTokens: number;
  readonly safetyTokens: number;
  readonly inputLimit: number;

  constructor(config?: Partial<ConversationContextConfig>) {
    this.windowTokens = config?.modelWindowTokens ?? 32768;
    this.outputTokens = config?.outputReserveTokens ?? 4096;
    this.safetyTokens = config?.safetyMarginTokens ?? 2048;
    this.inputLimit = this.windowTokens - this.outputTokens - this.safetyTokens;
    if (
      !Number.isSafeInteger(this.windowTokens) ||
      !Number.isSafeInteger(this.outputTokens) ||
      !Number.isSafeInteger(this.safetyTokens) ||
      this.outputTokens < 1 ||
      this.safetyTokens < 0 ||
      this.inputLimit < 256
    )
      throw new Error(
        '模型 Token 预算配置无效：窗口须容纳输出、安全余量和至少 256 Token 输入',
      );
  }

  static fromConfig(config: ConfigService) {
    return new PromptTokenBudget(
      config.get<ConversationContextConfig>('conversationContext'),
    );
  }

  count(text: string) {
    return text ? encoding.encode(text, [], []).length : 0;
  }

  countMessages(
    messages: ReadonlyArray<{ content: unknown }>,
    schema?: unknown,
  ) {
    // JSON includes role/content delimiters, escaping and structured payloads.
    return (
      this.count(JSON.stringify(messages)) +
      12 * messages.length +
      (schema ? this.count(JSON.stringify(schema)) + 32 : 0)
    );
  }

  assertMessages(
    messages: ReadonlyArray<{ content: unknown }>,
    schema?: unknown,
  ) {
    const inputTokens = this.countMessages(messages, schema);
    if (inputTokens > this.inputLimit) throw new PromptBudgetExceededError();
    return inputTokens;
  }

  truncate(text: string, limit: number, tail = false) {
    if (limit <= 0) return '';
    if (this.count(text) <= limit) return text;
    let low = 0,
      high = text.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const value = tail
        ? text.slice(text.length - middle)
        : text.slice(0, middle);
      if (this.count(value) <= limit) low = middle;
      else high = middle - 1;
    }
    return tail ? text.slice(text.length - low) : text.slice(0, low);
  }
}

export function registerPromptBudget(
  llm: ChatOpenAI,
  budget: PromptTokenBudget,
) {
  budgets.set(llm, budget);
  return llm;
}

export function promptBudgetFor(llm: ChatOpenAI) {
  return budgets.get(llm);
}
