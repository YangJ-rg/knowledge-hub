import { ChatOpenAI } from '@langchain/openai';
import { RunnableLambda } from '@langchain/core/runnables';
import {
  measureStage,
  timedTurn,
  type StageTiming,
} from '../observability/stage-timing';
import { inspectPlan, acceptRepair } from './intent-coverage';
import {
  MultiIntentParserService,
  routeIntentPlan,
} from './multi-intent-parser.service';
import { composeIntentResponse } from './response-composer';
import type { IntentPlan, IntentTask } from './intent.types';

const query = (text: string, id = 't1'): IntentTask => ({
  type: 'knowledge_query',
  id,
  sourceText: text,
  instruction: text,
  input: { text },
  parameters: { scope: 'document' },
  dependsOn: [],
  includeInFinal: true,
});
const plan = (...tasks: IntentTask[]): IntentPlan => ({
  tasks,
  outputRequirements: {},
});
const task = query('查询报销制度');
const source = '查询报销制度，总结申请步骤，再翻译成英文';

it('repairs sequential omissions before the single-task early return', () => {
  const p = routeIntentPlan(source, plan(task))!;
  expect(p.tasks.map((t) => t.type)).toEqual([
    'knowledge_query',
    'summarize',
    'translate',
  ]);
  expect(p.tasks.map((t) => t.input.fromTaskIds)).toEqual([
    undefined,
    ['t1'],
    ['t2'],
  ]);
  expect(p.tasks.map((t) => t.includeInFinal)).toEqual([false, false, true]);
  expect(p.tasks[2].parameters).toEqual({ targetLanguage: 'en' });
  expect(p.clarification).toBeUndefined();
  expect(inspectPlan(source, p).metrics.intent_coverage).toBe(1);
});

it('repairs omitted names and wires the added input into the comparison', () => {
  const p = routeIntentPlan(
    '查询唐帅、杨家和张三的工作内容，使用表格对比，不超过300字，并用英文回答',
    plan(query('唐帅'), query('杨家', 't2')),
  )!;
  expect(p.tasks[2].input.text).toBe('张三的工作内容');
  expect(p.tasks[3].input.fromTaskIds).toEqual(['t1', 't2', 't3']);
  expect(p.outputRequirements).toEqual({
    language: 'en',
    format: 'table',
    maxLength: 300,
  });
  expect(p.clarification).toBeUndefined();
});

it('accepts joint queries and leaves relationships together', () => {
  expect(
    routeIntentPlan(
      '唐帅和杨家的工作职责是什么',
      plan(query('唐帅和杨家的工作职责是什么')),
    ),
  ).toBeNull();
  expect(
    routeIntentPlan(
      '唐帅和杨家有什么关系？',
      plan(query('唐帅和杨家有什么关系？')),
    ),
  ).toBeNull();
});

it('keeps output constraints separate from actions', () => {
  const c = inspectPlan(
    '查询报销制度，使用 JSON 返回，简要回答，控制在 120 字以内，按时间倒序，并用英文回答',
    plan(task),
  );
  expect(c.plan.outputRequirements).toEqual({
    style: 'brief',
    language: 'en',
    format: 'json',
    maxLength: 120,
    sort: 'time_desc',
  });
  expect(c.metrics.missing_constraint_count).toBe(5);
  expect(c.plan.tasks).toHaveLength(1);
});
it.each([
  '不要再翻译成英文',
  '不要翻译成英文',
  '“总结申请步骤，再翻译成英文”',
  '`记住这个偏好`',
  '不要调用 get_list 工具',
  '例如翻译成英文',
])('ignores non-actions %s', (suffix) => {
  const c = inspectPlan('查询报销制度，' + suffix, plan(task));
  expect(c.metrics.missing_action_count).toBe(0);
  expect(c.plan.tasks).toHaveLength(1);
  expect(c.plan.clarification).toBeUndefined();
});
it.each(['不要记住偏好', '解释“记住偏好”', '请勿再记住偏好'])(
  'blocks unsupported memory tasks %s',
  (original) => {
    const memory = {
      ...query('记住偏好'),
      type: 'memory_update' as const,
      parameters: { scope: 'session' as const, action: 'upsert' as const },
    };
    expect(
      routeIntentPlan(original, plan(memory))?.clarification,
    ).toBeDefined();
  },
);
it('rejects treating a memory command as authorization to call a business service', () => {
  expect(
    routeIntentPlan(
      '记住偏好',
      plan({ ...query('记住偏好'), type: 'business_query', parameters: {} }),
    )?.clarification,
  ).toBeDefined();
});
it.each(['记住偏好', '调用 get_list 工具'])(
  'never invents a side effect for %s',
  (suffix) => {
    const p = routeIntentPlan('查询报销制度，' + suffix, plan(task))!;
    expect(p.clarification).toBeDefined();
    expect(p.tasks).toHaveLength(1);
  },
);
it('turns excessive plans into a clarification without running a partial plan', () => {
  const tasks = ['甲方', '乙方', '丙方', '丁方', '戊方'].map((n, i) =>
    query(n, 't' + (i + 1)),
  );
  expect(
    routeIntentPlan('甲方、乙方、丙方、丁方、戊方和己方的版本', plan(...tasks))
      ?.clarification,
  ).toBeDefined();
});
it('does not drop numeric JSON arrays or concatenate invalid JSON', () => {
  const p = plan(task, query('查询其他', 't2'));
  p.outputRequirements = { format: 'json' };
  const result = composeIntentResponse({
    plan: p,
    request: { query: source },
    results: {
      t1: { status: 'succeeded', text: '{"items":[1]}', citations: [] },
      t2: { status: 'succeeded', text: 'plain', citations: [] },
    },
  } as never);
  expect(JSON.parse(result.answer)).toEqual([{ items: [1] }, 'plain']);
});

const complex = '查询报销制度，分析适用范围';
const patched = plan(
  { ...task, includeInFinal: false },
  {
    type: 'general_qa',
    id: 't2',
    sourceText: '分析适用范围',
    instruction: '分析适用范围',
    input: { fromTaskIds: ['t1'] },
    dependsOn: ['t1'],
    parameters: {},
    includeInFinal: true,
  },
);
it('rejects a repair that alters scope or invents an external action', () => {
  const check = inspectPlan(complex, plan(task));
  expect(acceptRepair(complex, check, patched)).toBeDefined();
  expect(
    acceptRepair(
      complex,
      check,
      plan({ ...task, parameters: { scope: 'code' } }, patched.tasks[1]),
    ),
  ).toBeUndefined();
  expect(
    acceptRepair(
      complex,
      check,
      plan(task, {
        ...patched.tasks[1],
        type: 'business_query',
        parameters: {},
      }),
    ),
  ).toBeUndefined();
});

describe('optional repair budget', () => {
  afterEach(() => jest.restoreAllMocks());
  function parser(enabled: boolean) {
    const config = {
      get: (name: string) =>
        name === 'MULTI_INTENT_REPAIR_ENABLED' ? String(enabled) : undefined,
    };
    const models = {
      getRuntime: () =>
        Promise.resolve({
          enabled: true,
          apiKey: 'mock',
          model: 'mock',
        }),
    };
    return new MultiIntentParserService(config as never, models as never);
  }
  it.each([true, false])(
    'limits supplemental calls with enabled=%s',
    async (enabled) => {
      const mock = jest
        .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
        .mockReturnValueOnce(RunnableLambda.from(() => plan(task)) as never)
        .mockReturnValue(RunnableLambda.from(() => patched) as never);
      const stages: StageTiming[] = [];
      const p = await timedTurn(Date.now(), stages, () =>
        measureStage('intent.parse', () =>
          parser(enabled).parse(complex, complex, ''),
        ),
      );
      expect(mock).toHaveBeenCalledTimes(enabled ? 2 : 1);
      expect(Boolean(p?.clarification)).toBe(!enabled);
      expect(stages[0].intentCoverage).toMatchObject({
        intent_llm_repair: enabled,
        intent_coverage: 0.5,
        missing_action_count: 1,
        intent_complete: enabled,
      });
    },
  );
  it('uses one model request for a local fix and logs no source text', async () => {
    const mock = jest
      .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
      .mockReturnValue(RunnableLambda.from(() => plan(task)) as never);
    const stages: StageTiming[] = [];
    await timedTurn(Date.now(), stages, () =>
      measureStage('intent.parse', () =>
        parser(true).parse(source, source, ''),
      ),
    );
    expect(mock).toHaveBeenCalledTimes(1);
    expect(stages[0].intentCoverage?.intent_rule_repair).toBe(true);
    expect(JSON.stringify(stages)).not.toContain('报销');
  });
  it('records fast path validation without an LLM request', () => {
    const stages: StageTiming[] = [];
    const p = timedTurn(Date.now(), stages, () =>
      parser(true).directPlan('唐帅和杨家的工作内容是啥？'),
    );
    expect(p?.tasks).toHaveLength(2);
    expect(stages[0].intentCoverage?.intent_complete).toBe(true);
  });
});

it('inserts a missing summary before an existing translation', () => {
  const translated: IntentTask = {
    id: 't2',
    type: 'translate',
    instruction: '翻译成英文',
    sourceText: '再翻译成英文',
    parameters: { targetLanguage: 'en' },
    input: { fromTaskIds: ['t1'] },
    dependsOn: ['t1'],
    includeInFinal: true,
  };
  const result = routeIntentPlan(
    source,
    plan({ ...task, includeInFinal: false }, translated),
  )!;
  expect(result.clarification).toBeUndefined();
  expect(result.tasks.map((t) => t.type)).toEqual([
    'knowledge_query',
    'summarize',
    'translate',
  ]);
  expect(result.tasks[2].input.fromTaskIds).toEqual([result.tasks[1].id]);
  expect(result.tasks[2].dependsOn).toEqual([result.tasks[1].id]);
});

it('feeds all compared entities into the actual model input', () => {
  const text = '查询唐帅和杨家的工作内容，对比差异';
  const compare: IntentTask = {
    id: 't3',
    type: 'general_qa',
    instruction: '对比差异',
    sourceText: '对比差异',
    parameters: {},
    input: { fromTaskIds: ['t1'] },
    dependsOn: ['t1', 't2'],
    includeInFinal: true,
  };
  const result = routeIntentPlan(
    text,
    plan(
      { ...query('唐帅'), includeInFinal: false },
      { ...query('杨家', 't2'), includeInFinal: false },
      compare,
    ),
  )!;
  expect(result.clarification).toBeUndefined();
  expect(result.tasks[2].input.fromTaskIds).toEqual(['t1', 't2']);
});

it('ignores quoted content within a genuine memory command', () => {
  const text = '记住“我喜欢简洁的回答”';
  const memory: IntentTask = {
    ...query(text),
    type: 'memory_update',
    parameters: { scope: 'session', action: 'upsert' },
  };
  expect(routeIntentPlan(text, plan(memory))?.clarification).toBeUndefined();
});

it('never runs a partial plan on repair timeout', async () => {
  const config = {
    get: (name: string) =>
      name === 'MULTI_INTENT_REPAIR_ENABLED'
        ? 'true'
        : name === 'MULTI_INTENT_REPAIR_TIMEOUT_MS'
          ? '10'
          : undefined,
  };
  const parser = new MultiIntentParserService(
    config as never,
    {
      getRuntime: () =>
        Promise.resolve({
          enabled: true,
          apiKey: 'mock',
          model: 'mock',
        }),
    } as never,
  );
  const mock = jest
    .spyOn(ChatOpenAI.prototype, 'withStructuredOutput')
    .mockReturnValueOnce(RunnableLambda.from(() => plan(task)) as never)
    .mockReturnValue(
      RunnableLambda.from(async () => {
        await new Promise((r) => setTimeout(r, 40));
        return patched;
      }) as never,
    );
  try {
    const result = await parser.parse(complex, complex, '');
    expect(result?.clarification).toBeDefined();
    expect(mock).toHaveBeenCalledTimes(2);
  } finally {
    mock.mockRestore();
  }
});

it.each([true, false])(
  'covers the combined comparison and summary within three levels (summary present %s)',
  (hasSummary) => {
    const original =
      '查询唐帅和杨家的工作内容，然后进行对比，总结两人的共同点，最后翻译成英文';
    const initial = plan(
      { ...query('唐帅'), includeInFinal: !hasSummary },
      { ...query('杨家', 't2'), includeInFinal: !hasSummary },
    );
    if (hasSummary)
      initial.tasks.push({
        id: 't3',
        type: 'summarize',
        instruction: '总结两人的共同点',
        sourceText: '总结两人的共同点',
        parameters: {},
        dependsOn: ['t1', 't2'],
        input: { fromTaskIds: ['t1', 't2'] },
        includeInFinal: true,
      });
    const result = routeIntentPlan(original, initial)!;
    expect(result.clarification).toBeUndefined();
    expect(result.tasks.map((t) => t.type)).toEqual([
      'knowledge_query',
      'knowledge_query',
      'summarize',
      'translate',
    ]);
    expect(result.tasks[2].instruction).toContain('进行对比，总结两人的共同点');
    expect(result.tasks[3].input.fromTaskIds).toEqual(['t3']);
    expect(inspectPlan(original, result).metrics.intent_coverage).toBe(1);
  },
);
