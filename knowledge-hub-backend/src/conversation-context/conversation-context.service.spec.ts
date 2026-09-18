import { CONVERSATION_CONTEXT_CONFIG_NAMESPACE } from '../config/conversation-context.config';
import { RETRIEVAL_CONFIG_NAMESPACE } from '../config/retrieval.config';
import { ChatMessageRole } from '../chat/entities/chat-message.entity';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import { ConversationContextService } from './conversation-context.service';

jest.mock('../prompts/structured-output', () => ({
  invokeStructuredPrompt: jest.fn(),
}));

describe('ConversationContextService', () => {
  const mockedInvoke = invokeStructuredPrompt as jest.MockedFunction<
    typeof invokeStructuredPrompt
  >;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  function createService(options: {
    enabled?: boolean;
    llmEnabled?: boolean;
    messages?: Array<Record<string, unknown>>;
  }) {
    let snapshot: Record<string, unknown> | null = null;
    const messages = options.messages ?? [];
    const em = {
      findOne: jest.fn(() => Promise.resolve(snapshot)),
      find: jest.fn(() => {
        const covered = Number(snapshot?.coveredThroughSequence ?? 0);
        return Promise.resolve(
          messages.filter((message) => Number(message.sequenceNo) > covered),
        );
      }),
      create: jest.fn((_entity, value) => value),
      save: jest.fn((value) => {
        snapshot = value;
        return Promise.resolve(value);
      }),
    };
    const config = {
      get: jest.fn((namespace: string) => {
        if (namespace === CONVERSATION_CONTEXT_CONFIG_NAMESPACE) {
          return {
            enabled: options.enabled ?? true,
            modelWindowTokens: 4096,
            outputReserveTokens: 2500,
            systemReserveTokens: 500,
            ragReserveTokens: 0,
            safetyMarginTokens: 0,
            softThresholdRatio: 0.2,
            hardThresholdRatio: 0.3,
            targetRatio: 0.1,
            recentTurns: 1,
          };
        }
        if (namespace === RETRIEVAL_CONFIG_NAMESPACE) {
          return {
            answer: {
              enabled: options.llmEnabled ?? false,
              apiKey: options.llmEnabled ? 'test-key' : '',
              baseUrl: 'https://example.invalid/v1',
              model: 'test-model',
              temperature: 0,
            },
          };
        }
        return undefined;
      }),
    };
    const langfuse = {
      span: jest.fn((_name, _attributes, fn) => fn()),
    };
    const service = new ConversationContextService(
      em as never,
      config as never,
      langfuse as never,
    );
    return { service, em, getSnapshot: () => snapshot };
  }

  it('returns the original query without database access when disabled', async () => {
    const { service, em } = createService({ enabled: false });

    const result = await service.prepareForTurn('session-1', '继续说一下');

    expect(result.standaloneQuery).toBe('继续说一下');
    expect(result.text).toBe('');
    expect(result.stats.enabled).toBe(false);
    expect(em.find).not.toHaveBeenCalled();
  });

  it('assembles persisted history when compression LLM is unavailable', async () => {
    const { service } = createService({
      messages: [
        {
          id: 'm1',
          sessionId: 'session-1',
          sequenceNo: 1,
          role: ChatMessageRole.User,
          content: '广州分公司的报销政策是什么？',
        },
        {
          id: 'm2',
          sessionId: 'session-1',
          sequenceNo: 2,
          role: ChatMessageRole.Assistant,
          content: '住宿上限是 600 元。',
        },
      ],
    });

    const result = await service.prepareForTurn('session-1', '那深圳呢？');

    expect(result.text).toContain('广州分公司的报销政策');
    expect(result.text).toContain('住宿上限是 600 元');
    expect(result.standaloneQuery).toBe('那深圳呢？');
    expect(result.stats.recentMessageCount).toBe(2);
  });

  it('uses short-term memory when rewriting an otherwise context-free follow-up', async () => {
    const { service } = createService({ llmEnabled: true, messages: [] });
    mockedInvoke.mockResolvedValueOnce({
      standaloneQuery: '员工手册的适用范围是什么？',
      changed: true,
    });

    const result = await service.prepareForTurn('session-1', '它适用于谁？', {
      additionalQueryContext: '1. [entity] 当前文件是员工手册',
    });

    expect(result.standaloneQuery).toBe('员工手册的适用范围是什么？');
    expect(mockedInvoke).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'conversation_query_rewrite',
      expect.objectContaining({
        conversationContext: expect.stringContaining('员工手册'),
      }),
    );
  });

  it('compacts the old prefix and rewrites a history-dependent query', async () => {
    const longText = '需要保留的项目约束和数字。'.repeat(120);
    const messages = [1, 2, 3, 4].map((sequenceNo) => ({
      id: `m${sequenceNo}`,
      sessionId: 'session-1',
      sequenceNo,
      role:
        sequenceNo % 2 === 1 ? ChatMessageRole.User : ChatMessageRole.Assistant,
      content: `${longText}${sequenceNo}`,
    }));
    const { service, em, getSnapshot } = createService({
      llmEnabled: true,
      messages,
    });
    mockedInvoke.mockImplementation((...args: unknown[]) => {
      const name = args[3];
      if (name === 'conversation_context_summary') {
        return Promise.resolve({
          summary: '用户正在比较广州和深圳的差旅标准。',
          conversationGoal: '确认深圳差旅标准',
          confirmedFacts: ['广州住宿上限为 600 元'],
          decisions: [],
          constraints: ['回答必须引用本轮知识库证据'],
          userCorrections: [],
          assistantCommitments: [],
          openQuestions: ['深圳住宿上限是多少'],
          referencedEntities: ['广州分公司', '深圳分公司'],
        });
      }
      return Promise.resolve({
        standaloneQuery: '深圳分公司的差旅住宿上限是多少？',
        changed: true,
      });
    });

    const onCompressionStatus = jest.fn();
    const result = await service.prepareForTurn('session-1', '那深圳呢？', {
      onCompressionStatus,
    });

    expect(em.save).toHaveBeenCalledTimes(1);
    expect(getSnapshot()).toEqual(
      expect.objectContaining({
        version: 1,
        coveredThroughSequence: 2,
        sourceMessageCount: 2,
      }),
    );
    expect(result.standaloneQuery).toBe('深圳分公司的差旅住宿上限是多少？');
    expect(result.stats.compacted).toBe(true);
    expect(result.stats.snapshotVersion).toBe(1);
    expect(result.text).toContain('会话滚动摘要');
    expect(onCompressionStatus.mock.calls.map(([status]) => status)).toEqual([
      { phase: 'started', reason: 'hard_threshold' },
      { phase: 'completed', reason: 'hard_threshold' },
    ]);
  });
});
