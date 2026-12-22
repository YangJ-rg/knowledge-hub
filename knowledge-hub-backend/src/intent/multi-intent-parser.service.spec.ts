import { AIMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@langchain/openai';
import { validateIntentPlan } from './intent-plan-validator';
import {
  MultiIntentParserService,
  routeIntentPlan,
} from './multi-intent-parser.service';

const question = '唐帅的同事是不是杨家？';
const task = {
  id: 't1',
  type: 'knowledge_query',
  instruction: '核实同事关系',
  sourceText: '唐帅和杨家是同事吗？',
  input: { text: '唐帅与杨家的关系' },
  parameters: {},
  dependsOn: [],
  includeInFinal: true,
};
const summary = {
  ...task,
  id: 't2',
  type: 'summarize',
  sourceText: '总结结果',
};
const plan = (...tasks: unknown[]) => ({ tasks, outputRequirements: {} });

describe('intent source routing', () => {
  it.each(['knowledge_query', 'general_qa'])(
    'discards paraphrased single %s and uses the normal pipeline',
    (type) => {
      expect(routeIntentPlan(question, plan({ ...task, type }))).toBeNull();
    },
  );
  it('preserves real quotes when only terminal punctuation differs', () => {
    const result = routeIntentPlan(
      '查制度，再总结结果',
      plan({ ...task, sourceText: '查制度？' }, summary),
    );
    expect(result?.tasks[0].sourceText).toBe('查制度');
    expect(result?.clarification).toBeUndefined();
  });
  it('blocks the entire composite plan when a task is invented', () => {
    expect(
      routeIntentPlan(
        question,
        plan({ ...task, sourceText: question }, summary),
      )?.clarification?.relatedTaskIds,
    ).toEqual(['t2']);
  });
  it.each(['business_query', 'memory_update'])(
    'does not relax %s authorization',
    (type) => {
      const source =
        type === 'memory_update' ? '记住偏好' : '调用 get_list 工具';
      const parameters =
        type === 'memory_update' ? { scope: 'session', action: 'upsert' } : {};
      expect(
        routeIntentPlan(
          source,
          plan({ ...task, type, parameters, sourceText: source + '！' }),
        )?.clarification,
      ).toBeDefined();
      expect(
        routeIntentPlan(
          source,
          plan({ ...task, type, parameters, sourceText: source }),
        )?.clarification,
      ).toBeUndefined();
    },
  );
  it('still validates dependency graphs', () => {
    expect(() =>
      routeIntentPlan(question, plan({ ...task, dependsOn: ['t1'] })),
    ).toThrow('任务依赖存在环');
  });
});

describe('relationship lookup', () => {
  const original = '杨家和唐帅是不是同事？';
  const clarification = {
    question: '杨家和唐帅是否在同一部门或团队工作？',
    relatedTaskIds: ['t1'],
  };
  it('recovers the empty task input from the actual question', () => {
    expect(
      routeIntentPlan(original, {
        ...plan({ ...task, sourceText: original, input: { text: '' } }),
        clarification,
      }),
    ).toBeNull();
  });
  it.each([
    original,
    '唐帅的同事是不是杨家？',
    '请问杨家与唐帅有什么关系？',
    '唐帅是谁？',
  ])('avoids planning a single relationship query %s', async (text) => {
    const getRuntime = jest.fn();
    const parser = new MultiIntentParserService(
      { get: () => undefined } as never,
      { getRuntime } as never,
    );
    expect(await parser.parse(text, '改写后附加了公司信息', '')).toBeNull();
    expect(getRuntime).not.toHaveBeenCalled();
  });
  it.each([
    '他和她是不是同事？',
    '上面的人是谁？',
    '张三是谁？然后翻译成英文',
    '杨家和他是不是同事？',
    '翻译杨家和唐帅是不是同事？',
    '记住杨家和唐帅是不是同事？',
    '杨家和唐帅是不是同事？然后总结',
  ])('preserves normal planning for %s', async (text) => {
    const getRuntime = jest.fn().mockRejectedValue(new Error('model lookup'));
    const parser = new MultiIntentParserService(
      { get: () => undefined } as never,
      { getRuntime } as never,
    );
    await expect(parser.parse(text, text, '')).rejects.toThrow('model lookup');
  });
  it('preserves clarification when one name is missing', () => {
    const text = '杨家和他是不是同事？';
    expect(
      routeIntentPlan(text, {
        ...plan({ ...task, sourceText: text, input: { text } }),
        clarification,
      })?.clarification,
    ).toEqual(clarification);
  });
});

it('only reuses a document classification with exact source coverage', () => {
  const hint = jest.fn();
  const lookup = {
    ...task,
    sourceText: '报销上限',
    parameters: { scope: 'document' },
  };
  routeIntentPlan('报销上限', plan(lookup), hint);
  routeIntentPlan('报销上限是多少', plan(lookup), hint);
  routeIntentPlan(
    '报销上限',
    plan({ ...lookup, parameters: { scope: 'code' } }),
    hint,
  );
  expect(hint).toHaveBeenCalledTimes(1);
});

describe('model clarification boundary', () => {
  afterEach(() => jest.restoreAllMocks());
  const query = '证券从业的报名流程是什么？';
  const retrievalPlan = {
    complexity: 'simple',
    entities: ['证券从业'],
    requiredFacts: ['报名流程'],
    strategies: ['keyword'],
  };
  const lookup = plan({
    ...task,
    instruction: '查询证券从业资格考试的报名流程',
    sourceText: query,
    input: { text: query },
    parameters: { scope: 'document' },
    retrievalPlan,
  });

  // 只模拟模型响应，让 LangChain 实际执行结构化输出校验。
  function fixture(clarification: unknown) {
    const args = { ...lookup, clarification };
    const text = JSON.stringify(args);
    const message = new AIMessage({
      content: text,
      tool_calls: [
        { name: 'multi_intent_plan', args, id: 'call1', type: 'tool_call' },
      ],
    });
    const generate = jest
      .spyOn(ChatOpenAI.prototype, '_generate')
      .mockResolvedValue({ generations: [{ message, text }] });
    const parser = new MultiIntentParserService(
      { get: () => undefined } as never,
      {
        getRuntime: () =>
          Promise.resolve({
            enabled: true,
            apiKey: 'mock',
            model: 'mock',
          }),
      } as never,
    );
    return { parser, generate };
  }

  it('routes a null clarification to normal document retrieval without retry', async () => {
    const { parser, generate } = fixture(null);
    const hint = jest.fn();
    await expect(
      parser.parse(query, query, '', undefined, hint),
    ).resolves.toBeNull();
    expect(hint).toHaveBeenCalledWith(retrievalPlan);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(validateIntentPlan({ ...lookup, clarification: null })).toEqual(
      validateIntentPlan(lookup),
    );
  });

  it('keeps valid clarification and rejects invalid objects without leaking the model payload', async () => {
    const clarification = { question: '请选择对象', relatedTaskIds: ['t1'] };
    expect(
      validateIntentPlan({ ...lookup, clarification }).clarification,
    ).toEqual(clarification);
    const { parser } = fixture({ question: '私有原文' });
    await expect(parser.parse(query, query, '')).rejects.toThrow(
      /^未能解析本次请求，请重试或分开提问。$/,
    );
  });
});
