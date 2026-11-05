import {
  PromptTokenBudget,
  PromptBudgetExceededError,
  registerPromptBudget,
} from './token-budget';
import { invokeStructuredPrompt } from './structured-output';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import type { ChatOpenAI } from '@langchain/openai';

describe('full-request Token budget', () => {
  const budget = new PromptTokenBudget({
    modelWindowTokens: 4096,
    outputReserveTokens: 512,
    safetyMarginTokens: 128,
  });

  it('counts structured content/schema and binds output and safety to the window', () => {
    const messages = [{ content: '当前问题' }];
    const baseline = budget.countMessages(messages);
    expect(budget.inputLimit).toBe(3456);
    expect(
      budget.countMessages(messages, { description: 'tool'.repeat(200) }),
    ).toBeGreaterThan(baseline);
    expect(() =>
      budget.assertMessages([{ content: 'long '.repeat(5000) }]),
    ).toThrow(PromptBudgetExceededError);
    expect(budget.count('用户输入 <|endoftext|>')).toBeGreaterThan(0);
  });

  it('rejects impossible allowances rather than silently claiming they fit', () => {
    expect(
      () =>
        new PromptTokenBudget({
          modelWindowTokens: 4096,
          outputReserveTokens: 4096,
        }),
    ).toThrow('预算配置无效');
  });

  it('blocks oversized structured-model requests before invoking the provider', async () => {
    const invoke = jest.fn();
    const model = {
      withStructuredOutput: jest.fn(() => ({ invoke })),
    } as unknown as ChatOpenAI;
    registerPromptBudget(model, budget);
    await expect(
      invokeStructuredPrompt(
        model,
        ChatPromptTemplate.fromMessages([['human', '{query}']]),
        { type: 'object' },
        'test',
        { query: '很长的问题 '.repeat(700) },
      ),
    ).rejects.toThrow(PromptBudgetExceededError);
    expect(model.withStructuredOutput).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
