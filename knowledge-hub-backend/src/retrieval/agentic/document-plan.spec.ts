import { routeIntentPlan } from '../../intent/multi-intent-parser.service';
import { coverage, type DocumentPlan } from './document-plan';
import { AgenticRetrievalService } from './agentic-retrieval.service';
import { AgenticPlannerService } from './agentic-planner.service';
import { AgenticJudgeService } from './agentic-judge.service';
import type { RetrievalCandidate } from '../types/retrieval.types';

const hint = (entity: string, fact: string): DocumentPlan => ({
  complexity: 'simple',
  entities: [entity],
  requiredFacts: [fact],
  strategies: ['semantic', 'keyword'],
});
function task(entity: string, fact: string, id = 't1') {
  const text = entity + '的' + fact;
  return {
    id,
    type: 'knowledge_query',
    instruction: text,
    sourceText: text,
    input: { text },
    parameters: { scope: 'document' },
    dependsOn: [],
    includeInFinal: true,
    retrievalPlan: hint(entity, fact),
  };
}
const candidate = (content: string) =>
  ({ content, documentId: 'doc' }) as RetrievalCandidate;
it.each([
  ['年假', '天数', '5天'],
  ['Atlas', '技术栈', 'Vue'],
  ['手环', '续航', '48小时'],
])(
  'reuses a grounded %s lookup and verifies a direct fact',
  (entity, fact, value) => {
    const item = task(entity, fact);
    const lookup = jest.fn();
    expect(
      routeIntentPlan(
        item.sourceText,
        { tasks: [item], outputRequirements: {} },
        lookup,
      ),
    ).toBeNull();
    expect(lookup).toHaveBeenCalledWith(item.retrievalPlan);
    const check = (...rows: string[]) =>
      coverage(item.retrievalPlan, rows.map(candidate));
    const line = item.sourceText + '：' + value;
    expect(check(line).direct).toBe(true);
    expect(check(item.sourceText + '：未知').direct).toBe(false);
    expect(check(item.sourceText + '是什么？').direct).toBe(false);
    expect(check(line, item.sourceText + '：其他').direct).toBe(false);
    expect(check(entity, fact + '：' + value).direct).toBe(false);
  },
);
it.each([
  { entities: ['捏造的项目'] },
  { requiredFacts: ['预算'] },
  { strategies: ['mcp.call'] },
  { strategies: ['graph', 'graph'] },
])('discards unsafe or unsupported advice %j', (override) => {
  const item = task('Atlas', '技术栈');
  const lookup = jest.fn();
  routeIntentPlan(
    item.sourceText,
    {
      tasks: [
        { ...item, retrievalPlan: { ...item.retrievalPlan, ...override } },
      ],
      outputRequirements: {},
    },
    lookup,
  );
  expect(lookup).toHaveBeenCalledWith(undefined);
});
it('retains dependencies but removes initial hints for dependent queries', () => {
  const first = task('Atlas', '技术栈');
  const second = { ...task('Beta', '负责人', 't2'), dependsOn: ['t1'] };
  const plan = routeIntentPlan(
    first.sourceText + '然后查' + second.sourceText,
    { tasks: [first, second], outputRequirements: {} },
  );
  expect(plan?.tasks[0]).toHaveProperty('retrievalPlan');
  expect(plan?.tasks[1]).not.toHaveProperty('retrievalPlan');
  expect(plan?.tasks[1].dependsOn).toEqual(['t1']);
});
const config = {
  get: () => ({ agentic: { maxRounds: 2, plannerMaxToolsPerRound: 3 } }),
} as never;
it.each([2, 3, 5])(
  'shares the six-call limit across %i independent projects',
  async (width) => {
    const planner = new AgenticPlannerService(config, {} as never);
    const judge = new AgenticJudgeService(config);
    const execute = jest.fn(async (step) => ({
      vector: [
        candidate(step.query.startsWith('A') ? 'A的技术栈：Vue' : '其他文档'),
      ],
      bm25: [],
      graph: [],
      observation: {
        ...step,
        source: 'internal',
        hitCount: 1,
        topDocuments: [],
      },
    }));
    const service = new AgenticRetrievalService(
      planner,
      { execute } as never,
      judge,
      { rank: (lists: RetrievalCandidate[][]) => lists.flat() } as never,
      config,
    );
    const budget = { toolCalls: 0, maxToolCalls: 6, mcpCalls: 0 };
    const items = Array.from('ABCDE'.slice(0, width)).map((entity) =>
      task(entity, '技术栈'),
    );
    await Promise.all(
      items.map((item) =>
        service.retrieve(item.input.text, {
          topK: 5,
          recallK: 20,
          documentCount: width,
          documentPlan: item.retrievalPlan,
          toolScope: 'internal',
          budget,
        }),
      ),
    );
    expect(budget.toolCalls).toBeLessThanOrEqual(6);
    for (const item of items) {
      const calls = execute.mock.calls
        .filter(([step]) => step.query === item.input.text)
        .map(([step]) => step.tool);
      expect(calls[0]).toBe('semantic_search');
      expect(calls.includes('graph_search')).toBe(
        width === 2 && item.input.text.startsWith('B'),
      );
    }
  },
);

it('keeps the model planner for complex tasks, follow-ups and external tools', async () => {
  const service = new AgenticPlannerService(config, {} as never);
  const model = jest.fn(async () => ({ steps: [] }));
  Object.assign(service, {
    canUseLlm: () => true,
    invokeStructuredLlm: model,
    parseStructuredPlan: () => ({ round: 1, steps: [] }),
    ensureDeterministicMcpStep: (_input: unknown, plan: unknown) => plan,
  });
  const input = {
    query: 'Atlas 的技术栈',
    documentPlan: hint('Atlas', '技术栈'),
  };
  await service.plan(input);
  expect(model).not.toHaveBeenCalled();
  await service.plan({
    ...input,
    documentPlan: { ...input.documentPlan, complexity: 'complex' },
  });
  await service.plan({ ...input, previousObservations: [{} as never] });
  await service.plan({ ...input, mcpTools: [{} as never] });
  expect(model).toHaveBeenCalledTimes(3);
});

it('keeps conflicting values for semantic judging and checks explicit missing entities locally', async () => {
  const judge = new AgenticJudgeService(config);
  const model = jest.fn(async () => ({
    sufficient: false,
    reason: '资料冲突',
  }));
  Object.assign(judge, { canUseLlm: () => true, invokeStructuredLlm: model });
  const base = {
    query: 'Atlas 的版本',
    topK: 3,
    documentPlan: hint('Atlas', '版本'),
    observations: [],
  };
  const missing = await judge.judge({
    ...base,
    candidates: [candidate('Beta的版本：V2')],
  });
  expect(missing.sufficient).toBe(false);
  expect(model).not.toHaveBeenCalled();
  const conflict = await judge.judge({
    ...base,
    candidates: [candidate('Atlas的版本：V1'), candidate('Atlas的版本：V2')],
  });
  expect(conflict.sufficient).toBe(false);
  expect(model).toHaveBeenCalledTimes(1);
});
