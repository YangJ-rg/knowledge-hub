import { AgenticJudgeService } from './agentic-judge.service';
import { AgenticRetrievalService } from './agentic-retrieval.service';
import type { RetrievalCandidate } from '../types/retrieval.types';
import { checkMcp, checkDocument, distinctEvidence } from './evidence-check';
import type { DocumentPlan } from './document-plan';

const config = {
  get: () => ({ agentic: { maxRounds: 2, llmFallbackEnabled: true } }),
} as never;
const query = '唐帅和杨家的工作内容分别是什么？';
const candidate = (content: string) =>
  ({ documentId: 'd', content }) as RetrievalCandidate;
const first = candidate('唐帅负责知识图谱建设。');
const second = candidate('杨家负责前端平台研发。');
const observation = {
  source: 'internal' as const,
  tool: 'keyword_search',
  query,
  reason: '',
  topDocuments: [],
  hitCount: 1,
  round: 1,
};
function setup() {
  const judge = new AgenticJudgeService(config);
  const model = jest.fn(async () => ({ sufficient: false, reason: '待核实' }));
  Object.assign(judge, { canUseLlm: () => true, invokeStructuredLlm: model });
  return { judge, model };
}

it('duplicates cannot replace the missing entity or its duties', async () => {
  const { judge, model } = setup();
  const candidates = [first, first, first, candidate('杨家参加了会议')];
  expect(distinctEvidence(candidates)).toHaveLength(2);
  const result = await judge.judge({
    query,
    topK: 5,
    candidates,
    observations: [observation],
  });
  expect(result).toMatchObject({
    sufficient: false,
    supplement: '杨家 工作内容',
  });
  expect(model).not.toHaveBeenCalled();
});

it('uses only the missing entity in the second round and reuses the first result', async () => {
  const { judge, model } = setup();
  const plan = jest.fn(async () => ({
    steps: [{ tool: 'keyword_search', query, reason: 'test' }],
  }));
  const execute = jest.fn(async (step) => ({
    bm25: [step.query === query ? first : second],
    graph: [],
    vector: [],
    observation: { ...observation, query: step.query },
  }));
  const service = new AgenticRetrievalService(
    { plan } as never,
    { execute } as never,
    judge,
    { rank: (lists: RetrievalCandidate[][]) => lists.flat() } as never,
    config,
  );
  const budget = { maxToolCalls: 2, toolCalls: 0, mcpCalls: 0 };
  const result = await service.retrieve(query, {
    topK: 3,
    recallK: 5,
    budget,
    toolScope: 'internal',
  });
  expect(execute.mock.calls.map(([step]) => step.query)).toEqual([
    query,
    '杨家 工作内容',
  ]);
  expect(result.rounds.map((r) => r.sufficient)).toEqual([false, true]);
  expect(result.bm25).toEqual([first, second]);
  expect(budget.toolCalls).toBe(2);
  expect(plan).toHaveBeenCalledTimes(1);
  expect(model).not.toHaveBeenCalled();
});

it('checks per-entity fields and keeps unchanged queries when everything is missing', () => {
  const plan: DocumentPlan = {
    entities: ['Atlas', 'Nova'],
    requiredFacts: ['版本', '价格'],
    strategies: ['keyword'],
    complexity: 'simple',
  };
  const text = 'Atlas和Nova的版本和价格';
  expect(
    checkDocument(
      text,
      [candidate('Atlas的版本：V1。Nova的版本：V2。Atlas的价格：15元')],
      plan,
    ),
  ).toMatchObject({ state: 'insufficient', supplement: 'Nova 价格' });
  expect(checkDocument(text, [], plan)).not.toHaveProperty('supplement');
});

it('early exits on a unique explicit fact and asks the model once for conflicts', async () => {
  const { judge, model } = setup();
  const check = (...lines: string[]) =>
    judge.judge({
      query: '公司的报销申请期限是多少天？',
      topK: 3,
      candidates: lines.map(candidate),
      observations: [observation],
    });
  const fact = '公司的报销申请期限为30天。';
  expect((await check(fact)).sufficient).toBe(true);
  expect(model).not.toHaveBeenCalled();
  expect((await check(fact, '公司的报销申请期限为60天。')).sufficient).toBe(
    false,
  );
  expect(model).toHaveBeenCalledTimes(1);
});

it('does not use historical duties or cross-subject assertions for early exit', () => {
  for (const text of [
    '杨家曾经负责知识图谱建设',
    '杨家不负责知识图谱建设',
    '杨家表示唐帅负责知识图谱建设',
  ]) {
    expect(checkDocument(query, [first, candidate(text)])?.state).toBe(
      'uncertain',
    );
  }
});

const call = '调用 jx_get_service_list 工具，cateid,2,cityid,2';
const mcp = {
  ...observation,
  source: 'mcp' as const,
  tool: 'alias',
  arguments: { cateid: 2, cityid: 2 },
  hitCount: 0,
};
const evidence = (value: unknown) => ({
  alias: 'alias',
  tool: 'jx_get_service_list',
  service: 'demo',
  content: 'safe',
  displayOutput: JSON.stringify(value),
  truncated: false,
});
it.each([
  { code: 0, data: { list: [] } },
  { success: true, items: [{ id: 1 }] },
  { structuredContent: { rows: [] } },
  { content: [{ type: 'text', text: '{"code":200,"data":{"list":[]}}' }] },
])('accepts valid MCP results without inference %j', async (value) => {
  const { judge, model } = setup();
  const result = await judge.judge({
    query: call,
    topK: 3,
    candidates: [],
    observations: [mcp],
    mcpEvidence: [evidence(value)],
  });
  expect(result.sufficient).toBe(true);
  expect(model).not.toHaveBeenCalled();
});

it('rejects explicit MCP failures and mismatches, defers unknown protocols', () => {
  const ok = evidence({ data: [] });
  expect(
    checkMcp(call, mcp, evidence({ success: false, data: [] })).state,
  ).toBe('insufficient');
  expect(checkMcp(call, mcp, evidence({ code: 500, data: [] })).state).toBe(
    'insufficient',
  );
  expect(checkMcp(call, mcp, { ...ok, tool: 'other' }).state).toBe(
    'insufficient',
  );
  expect(checkMcp(call.replace('cityid,2', 'cityid,3'), mcp, ok).state).toBe(
    'insufficient',
  );
  expect(
    checkMcp(call, mcp, evidence({ code: 'custom', data: [] })).state,
  ).toBe('uncertain');
  expect(checkMcp(call, mcp, { ...ok, truncated: true }).state).toBe(
    'uncertain',
  );
  expect(checkMcp(call + ' 并汇总原因', mcp, ok).state).toBe('uncertain');
});

it('removes business errors from answer evidence without replaying MCP', async () => {
  const { judge, model } = setup();
  const plan = jest.fn(async () => ({
    steps: [
      {
        tool: 'alias',
        kind: 'mcp',
        query: call,
        arguments: mcp.arguments,
        reason: 'test',
      },
    ],
  }));
  const execute = jest.fn(async () => ({
    vector: [],
    bm25: [],
    graph: [],
    observation: mcp,
    mcpEvidence: [evidence({ success: false, data: [] })],
  }));
  const service = new AgenticRetrievalService(
    { plan } as never,
    { execute } as never,
    judge,
    { rank: () => [] } as never,
    config,
  );
  const result = await service.retrieve(call, {
    toolScope: 'mcp',
    topK: 3,
    recallK: 5,
    mcpTools: [
      {
        alias: 'alias',
        name: 'jx_get_service_list',
        maxCallsPerAsk: 1,
      } as never,
    ],
  });
  expect(result.mcpEvidence).toEqual([]);
  expect(result.rounds[0]).toMatchObject({
    sufficient: false,
    reason: 'MCP 返回业务失败',
  });
  expect(execute).toHaveBeenCalledTimes(1);
  expect(plan).toHaveBeenCalledTimes(1);
  expect(model).not.toHaveBeenCalled();
});
