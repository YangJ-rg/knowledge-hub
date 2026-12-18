import { ChatOpenAI } from '@langchain/openai';
import { RunnableLambda } from '@langchain/core/runnables';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import { QueryIntentService } from './query-intent.service';

describe('QueryIntentService', () => {
  const createConfigService = (answer?: Partial<RetrievalConfig['answer']>) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              answer: {
                enabled: true,
                apiKey: '',
                baseUrl: undefined,
                model: 'qwen-plus',
                temperature: 0.2,
                maxCitations: 8,
                contextChunkChars: 1000,
                contextTotalChars: 6000,
                ...answer,
              },
            }
          : undefined,
      ),
    }) as never;

  const createService = (answer?: Partial<RetrievalConfig['answer']>) =>
    new QueryIntentService(createConfigService(answer));

  it('uses a document hint only after deterministic rules', async () => {
    const service = createService();
    expect((await service.judge('例会频次', true)).reason).toBe('intent_plan_document_lookup');
    expect((await service.judge('你好', true)).needsRetrieval).toBe(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    '测试甲是谁？',
    '测试甲是干啥的?',
    '测试乙是哪个公司的?',
    '杨家和唐帅是不是同事？',
    '唐帅的同事是不是杨家？',
  ])(
    'retrieves named identity facts without asking the model to guess ambiguity: %s',
    async (query) => {
      const router = jest.spyOn(ChatOpenAI.prototype, 'withStructuredOutput');
      expect(await createService({ apiKey: 'test-key' }).judge(query)).toEqual({
        needsRetrieval: true,
        intent: 'knowledge_lookup',
        reason: 'explicit_named_entity_lookup',
        rewrittenQuery: query,
      });
      expect(router).not.toHaveBeenCalled();
    },
  );

  it('answers greetings directly without calling LLM router', async () => {
    const withStructuredOutput = jest.spyOn(
      ChatOpenAI.prototype,
      'withStructuredOutput',
    );

    const intent = await createService({ apiKey: 'test-key' }).judge('你好');

    expect(withStructuredOutput).not.toHaveBeenCalled();
    expect(intent).toEqual(
      expect.objectContaining({
        needsRetrieval: false,
        intent: 'greeting',
      }),
    );
  });

  it('keeps explicit memory statements out of the knowledge retrieval branch', async () => {
    const withStructuredOutput = jest.spyOn(
      ChatOpenAI.prototype,
      'withStructuredOutput',
    );

    const intent = await createService({ apiKey: 'test-key' }).judge(
      '请记住：我喜欢简洁直接的回答',
    );

    expect(withStructuredOutput).not.toHaveBeenCalled();
    expect(intent).toEqual(
      expect.objectContaining({
        needsRetrieval: false,
        reason: 'user_memory_statement',
      }),
    );
  });

  it('routes user id and VIP questions to retrieval for MCP lookup', async () => {
    const withStructuredOutput = jest.spyOn(
      ChatOpenAI.prototype,
      'withStructuredOutput',
    );

    const intent = await createService({ apiKey: 'test-key' }).judge(
      '69531891632144 这个用户是不是 VIP？',
    );

    expect(withStructuredOutput).not.toHaveBeenCalled();
    expect(intent).toEqual({
      needsRetrieval: true,
      intent: 'knowledge_lookup',
      reason: 'explicit_mcp_lookup',
      rewrittenQuery: '69531891632144 这个用户是不是 VIP？',
    });
  });

  it('uses LLM router to skip retrieval for general questions', async () => {
    mockStructuredOutput({
      needsRetrieval: false,
      intent: 'general_qa',
      rewrittenQuery: '',
      reason: '通用技术问题，不依赖企业知识库',
    });

    const intent = await createService({ apiKey: 'test-key' }).judge(
      'Vue3 是什么？',
    );

    expect(intent).toEqual({
      needsRetrieval: false,
      intent: 'general_qa',
      reason: '通用技术问题，不依赖企业知识库',
    });
  });

  it('uses LLM router to enter retrieval for knowledge lookup', async () => {
    mockStructuredOutput({
      needsRetrieval: true,
      intent: 'knowledge_lookup',
      rewrittenQuery: '李先生 工作 职责 身份',
      reason: '询问企业内部人物信息，需要查询知识库',
    });

    const intent = await createService({ apiKey: 'test-key' }).judge(
      '李先生是干什么的？',
    );

    expect(intent).toEqual({
      needsRetrieval: true,
      intent: 'knowledge_lookup',
      rewrittenQuery: '李先生 工作 职责 身份',
      reason: '询问企业内部人物信息，需要查询知识库',
    });
  });

  it('falls back to retrieval when LLM router output is invalid', async () => {
    mockStructuredOutput({ invalid: true });

    const intent = await createService({ apiKey: 'test-key' }).judge(
      '测试乙是干什么的？',
    );

    expect(intent).toEqual(
      expect.objectContaining({
        needsRetrieval: true,
        intent: 'ambiguous',
        rewrittenQuery: '测试乙是干什么的？',
      }),
    );
  });
});

function mockStructuredOutput(value: Record<string, unknown>) {
  return jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValue(RunnableLambda.from(async () => value) as never);
}
