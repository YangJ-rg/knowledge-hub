import { ChatOpenAI } from '@langchain/openai';
import { RunnableLambda } from '@langchain/core/runnables';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../../config/retrieval.config';
import { AgenticJudgeService } from './agentic-judge.service';

describe('AgenticJudgeService', () => {
  const createConfigService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              agentic: {
                plannerLlmEnabled: false,
                judgeLlmEnabled: false,
                apiKey: '',
                baseUrl: undefined,
                model: 'qwen-plus',
                temperature: 0,
                maxRounds: 2,
                plannerMaxToolsPerRound: 3,
                judgeCandidateTopN: 8,
                llmTimeoutMs: 8000,
                llmFallbackEnabled: true,
                llmCircuitBreakerFailures: 3,
                llmCircuitBreakerCooldownMs: 30000,
                ...agentic,
              },
            }
          : undefined,
      ),
    }) as never;

  const createService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    new AgenticJudgeService(createConfigService(agentic));

  it('checks the requested person before accepting direct evidence', async () => {
    const spy = mockStructuredOutput({sufficient:false, reason:'需要消歧'});
    const service = createService({judgeLlmEnabled:true, apiKey:'test'});
    const check = (content:string) => service.judge({
      query:'杨家做什么工作', topK:3,
      observations:['keyword_search','semantic_search'].map(tool => ({
        tool, round:1, reason:'', source:'internal', query:'杨家', hitCount:1, topDocuments:['项目材料'],
      })),
      candidates:[{content, documentId:'doc', id:'1',chunkId:'1',rank:1, source:'vector'}],
    });
    expect((await check('唐帅负责知识图谱建设')).sufficient).toBe(false);
    expect((await check('杨家负责知识图谱建设')).sufficient).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    await check('杨家曾经负责知识图谱建设');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('requests more evidence without a model call for zero internal hits', async () => {
    const invoke = mockStructuredOutput({ sufficient: true, reason: 'guess' });
    const decision = await createService({ judgeLlmEnabled: true, apiKey: 'test-key' }).judge({
      query: '合成问题', topK: 3, candidates: [],
      observations: [{ round: 1, tool: 'keyword_search', source: 'internal', hitCount: 0, query: '合成问题', reason: '', topDocuments: [] }],
    });
    expect(decision.sufficient).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('avoids model inference at the internal retrieval limit', async () => {
    const invoke = mockStructuredOutput({ sufficient: true, reason: 'guess' });
    const decision = await createService({ judgeLlmEnabled: true, apiKey: 'test-key' }).judge({
      query: '合成问题', topK: 3, candidates: [], terminal:true,
      observations: [{round:2, tool:'keyword_search', source:'internal', hitCount:1, query:'合成问题',reason:'',topDocuments:[]}],
    });
    expect(decision.reason).toContain('规则检查');
    expect(invoke).not.toHaveBeenCalled();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('asks for another round when no non-empty candidate exists', async () => {
    const decision = await createService().judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [],
      observations: [],
    });

    expect(decision.sufficient).toBe(false);
  });

  it('marks evidence as sufficient when candidates contain core terms', async () => {
    const decision = await createService().judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [
        {
          id: 'chunk-1',
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          documentTitle: '李先生_28岁_76761',
          content: '李先生从事产品运营工作。',
          source: 'bm25',
          rank: 1,
        },
        {
          id: 'chunk-2',
          chunkId: 'chunk-2',
          documentId: 'doc-1',
          content: '李先生熟悉数据分析。',
          source: 'vector',
          rank: 2,
        },
        {
          id: 'chunk-3',
          chunkId: 'chunk-3',
          documentId: 'doc-1',
          content: '李先生有多年增长经验。',
          source: 'vector',
          rank: 3,
        },
      ],
      observations: [],
    });

    expect(decision.sufficient).toBe(true);
  });

  it('uses LLM judge output when enabled and JSON is valid', async () => {
    mockStructuredOutput({
      sufficient: false,
      reason: '候选只提到姓名，没有说明职业',
    });

    const decision = await createService({
      judgeLlmEnabled: true,
      apiKey: 'test-key',
    }).judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [
        {
          id: 'chunk-1',
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          documentTitle: '李先生_28岁_76761',
          content: '李先生参加了项目评审。',
          source: 'bm25',
          rank: 1,
        },
      ],
      observations: [],
    });

    expect(decision).toEqual({
      sufficient: false,
      reason: '候选只提到姓名，没有说明职业',
    });
  });

  it('falls back to rule judge when LLM output is invalid', async () => {
    mockStructuredOutput({ sufficient: 'invalid' });

    const decision = await createService({
      judgeLlmEnabled: true,
      apiKey: 'test-key',
    }).judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [],
      observations: [],
    });

    expect(decision.sufficient).toBe(false);
    expect(decision.reason).toBe('当前没有非空候选片段');
  });

  it('opens circuit and avoids repeated LLM judge calls after failures', async () => {
    const withStructuredOutput = mockStructuredOutputError(
      new Error('network down'),
    );
    const service = createService({
      judgeLlmEnabled: true,
      apiKey: 'test-key',
      llmCircuitBreakerFailures: 1,
      llmCircuitBreakerCooldownMs: 60000,
    });

    await service.judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [],
      observations: [],
    });
    await service.judge({
      query: '李先生是干什么的？',
      topK: 5,
      candidates: [],
      observations: [],
    });

    expect(withStructuredOutput).toHaveBeenCalledTimes(1);
  });
});

function mockStructuredOutput(value: Record<string, unknown>) {
  return jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValue(RunnableLambda.from(async () => value) as never);
}

function mockStructuredOutputError(error: Error) {
  return jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValue(
      RunnableLambda.from(async () => {
        throw error;
      }) as never,
    );
}
