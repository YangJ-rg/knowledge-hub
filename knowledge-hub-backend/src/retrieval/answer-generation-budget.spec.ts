import { AnswerGenerationService } from './answer-generation.service';
import { PromptTokenBudget } from '../prompts/token-budget';
import type { AnswerContext } from './types/answer.types';

const limits = {
  modelWindowTokens: 4096,
  outputReserveTokens: 512,
  safetyMarginTokens: 128,
};
function harness() {
  const service = new AnswerGenerationService({
    get: (name: string) =>
      name === 'conversationContext'
        ? limits
        : name === 'retrieval'
          ? {
              answer: {
                enabled: true,
                apiKey: 'test-key',
                model: 'test-model',
                temperature: 0,
              },
            }
          : undefined,
  } as never);
  const internals = service as unknown as {
    llm: { invoke: jest.Mock; maxTokens: number };
    budget: PromptTokenBudget;
    loadAiSdk: () => Promise<unknown>;
  };
  internals.llm.invoke = jest.fn().mockResolvedValue({ content: '已完成 [1]' });
  return { service, internals };
}
const evidence = (): AnswerContext => ({
  insufficient: false,
  contextText: '[1] 当前制度允许报销',
  citations: [{ index: 1, documentId: 'd', content: '当前制度允许报销' }],
});

describe('final answer input checkpoint', () => {
  it('does one full-input count and no compaction when the request fits', async () => {
    const { service, internals } = harness();
    const count = jest.spyOn(internals.budget, 'countMessages');
    const compact = jest.fn();
    await service.generateDetailed('报销规则？', evidence(), {
      conversationContext: '用户正在咨询制度',
      compactConversation: compact,
    });
    expect(compact).not.toHaveBeenCalled();
    expect(count).toHaveBeenCalledTimes(1);
    expect(internals.llm.maxTokens).toBe(limits.outputReserveTokens);
    expect(internals.llm.invoke).toHaveBeenCalledTimes(1);
  });

  it('waits for actual tool evidence before deciding to compact, then recounts the full request', async () => {
    const { service, internals } = harness();
    const compact = jest.fn().mockResolvedValue('用户在查询当前服务，cityid=2');
    const context = {
      ...evidence(),
      mcpToolResults: [
        {
          alias: 'mcp.test.lookup',
          service: 'test',
          tool: 'lookup',
          content: '服务条目 '.repeat(350),
          truncated: false,
        },
      ],
    };
    const count = jest.spyOn(internals.budget, 'countMessages');
    const result = await service.generateDetailed('查询服务', context, {
      conversationContext: '旧的对话 '.repeat(700),
      compactConversation: compact,
    });
    expect(compact).toHaveBeenCalledTimes(1);
    expect(count.mock.calls.length).toBeGreaterThan(1);
    expect(result.telemetry.fallback).toBe(false);
    const messages = internals.llm.invoke.mock.calls[0][0];
    expect(internals.budget.countMessages(messages)).toBeLessThanOrEqual(
      internals.budget.inputLimit,
    );
    expect(JSON.stringify(messages)).toContain('服务条目');
  });

  it('preserves current question and rules while bounding history if summarization fails', async () => {
    const { service, internals } = harness();
    await service.generateGeneralDetailed('保留这个问题 cityid=2', {
      conversationContext: '旧消息 '.repeat(1000),
      compactConversation: jest
        .fn()
        .mockRejectedValue(new Error('summary failed')),
    });
    const messages = internals.llm.invoke.mock.calls[0][0];
    expect(internals.budget.countMessages(messages)).toBeLessThanOrEqual(
      internals.budget.inputLimit,
    );
    expect(JSON.stringify(messages)).toContain('cityid=2');
    expect(messages[0].content).toContain('不要编造');
  });

  it('refuses mandatory oversized input without sending it or claiming task success', async () => {
    const { service, internals } = harness();
    const result = await service.generateGeneralDetailed(
      '必须保留的用户问题'.repeat(600),
    );
    expect(result.telemetry.fallbackReason).toBe('context_budget_exceeded');
    expect(result.text).toContain('拆分任务');
    expect(internals.llm.invoke).not.toHaveBeenCalled();
  });

  it('refuses an oversized single tool result without cutting its JSON', async () => {
    const { service, internals } = harness();
    const context: AnswerContext = {
      insufficient: false,
      contextText: '',
      citations: [],
      mcpToolResults: [
        {
          alias: 'mcp.test.lookup',
          service: 'test',
          tool: 'lookup',
          content: JSON.stringify({
            services: Array.from({ length: 900 }, (_, id) => ({
              id,
              name: '服务',
            })),
          }),
          truncated: false,
        },
      ],
    };
    const original = context.mcpToolResults![0].content;
    const result = await service.generateDetailed('查询服务', context);
    expect(result.telemetry.fallbackReason).toBe('context_budget_exceeded');
    expect(internals.llm.invoke).not.toHaveBeenCalled();
    expect(context.mcpToolResults![0].content).toBe(original);
  });

  it('drops whole lower-priority evidence entries without mutating original citations', async () => {
    const { service, internals } = harness();
    const context = evidence();
    context.citations.push({
      index: 2,
      documentId: 'other',
      content: '低优先级证据 '.repeat(700),
    });
    context.contextText += context.citations[1].content;
    await service.generateDetailed('查询制度', context);
    const messages = internals.llm.invoke.mock.calls[0][0];
    expect(internals.budget.countMessages(messages)).toBeLessThanOrEqual(
      internals.budget.inputLimit,
    );
    expect(JSON.stringify(messages)).not.toContain('低优先级证据');
    expect(context.citations).toHaveLength(2);
  });

  it('applies the same checkpoint and output cap to streaming generation', async () => {
    const { service, internals } = harness();
    const streamText = jest.fn().mockReturnValue({
      textStream: (async function* () {
        yield '回答';
      })(),
      usage: Promise.resolve({}),
      finishReason: Promise.resolve('stop'),
    });
    internals.loadAiSdk = jest.fn().mockResolvedValue({
      createOpenAI: () => ({ chat: () => ({}) }),
      streamText,
    });
    const onModelPrompt = jest.fn();
    for await (const _chunk of service.generateGeneralStream('当前问题', {
      onModelPrompt,
      conversationContext: '旧消息 '.repeat(1000),
    })) {
      /* consume */
    }
    expect(streamText).toHaveBeenCalledTimes(1);
    const request = streamText.mock.calls[0][0];
    expect(request.maxOutputTokens).toBe(512);
    expect(onModelPrompt).toHaveBeenCalledTimes(1);
    expect(onModelPrompt).toHaveBeenCalledWith({
      system: request.system,
      user: request.prompt,
    });
    expect(
      internals.budget.countMessages([
        { content: request.system },
        { content: request.prompt },
      ]),
    ).toBeLessThanOrEqual(internals.budget.inputLimit);
  });
});
