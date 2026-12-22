import { IntentOutputError } from './multi-intent-parser.service';
import {
  MultiIntentService,
  mergeInputCitations,
} from './multi-intent.service';
import type { IntentPlan, IntentTask } from './intent.types';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';

function harness() {
  const dependencies = {
    em: { findOneBy: jest.fn().mockResolvedValue(null) },
    repositories: { getReadable: jest.fn() },
    parser: { parse: jest.fn(), directPlan: jest.fn() },
    orchestrator: { findWaiting: jest.fn(), resume: jest.fn() },
    retrieval: { search: jest.fn() },
    context: { build: jest.fn() },
    generation: {
      generateGeneralDetailed: jest.fn(),
      generateDetailed: jest.fn(),
    },
    code: { ask: jest.fn() },
    memory: { createIdempotent: jest.fn(), remove: jest.fn() },
    shortMemory: { applyExplicitOperation: jest.fn() },
    auth: {
      resolveUserContext: jest.fn().mockResolvedValue({ userId: 'u' }),
      hasPermission: jest.fn().mockReturnValue(true),
      canAccessDocument: jest.fn().mockReturnValue(false),
    },
    langfuse: { span: jest.fn((_name, _options, operation) => operation()) },
  };
  const d = dependencies;
  const service = new MultiIntentService(
    d.em as never,
    d.repositories as never,
    d.parser as never,
    d.orchestrator as never,
    d.retrieval as never,
    d.context as never,
    d.generation as never,
    d.code as never,
    d.memory as never,
    d.shortMemory as never,
    d.auth as never,
    d.langfuse as never,
  );
  const p: IntentPlan = { tasks: [], outputRequirements: {} };
  const runtime = (service as any).runtime(
    { query: '查制度，再总结', userId: 'u' },
    p,
    { context: '', rewrittenQuery: '' },
  );
  return { service, d, runtime };
}
const t = (type: string, parameters: object = {}): IntentTask =>
  ({
    id: 't1',
    type,
    instruction: '查制度',
    sourceText: '查制度',
    input: { text: '制度' },
    dependsOn: [],
    parameters,
    includeInFinal: true,
  }) as IntentTask;

describe('multi intent service boundaries', () => {
  it('does not call code tools after the shared budget is exhausted', async () => {
    const { runtime, d } = harness();
    await expect(
      runtime.execute(
        t('knowledge_query', { scope: 'code' }),
        [],
        { toolCalls: 6, maxToolCalls: 6, mcpCalls: 0 },
        'run',
        jest.fn(),
      ),
    ).rejects.toThrow('预算');
    expect(d.code.ask).not.toHaveBeenCalled();
  });
  it('checks RBAC again for each task and never broadens a denied scope', async () => {
    const { runtime, d } = harness();
    d.auth.hasPermission.mockReturnValue(false);
    await expect(
      runtime.execute(
        t('knowledge_query'),
        [],
        { toolCalls: 0, maxToolCalls: 6, mcpCalls: 0 },
        'run',
        jest.fn(),
      ),
    ).rejects.toThrow('权限');
    expect(d.retrieval.search).not.toHaveBeenCalled();
  });
  it('rejects memory operations invented by the model', async () => {
    const { runtime, d } = harness();
    await expect(
      runtime.execute(
        t('memory_update', { action: 'upsert', scope: 'long_term' }),
        [],
        { toolCalls: 0, maxToolCalls: 6, mcpCalls: 0 },
        'run',
        jest.fn(),
      ),
    ).rejects.toThrow('明确记忆');
    expect(d.memory.createIdempotent).not.toHaveBeenCalled();
  });
  it('refuses to resume a deleted or foreign session before touching tools', async () => {
    const { service, d } = harness();
    d.orchestrator.findWaiting.mockResolvedValue({
      sessionId: 'foreign',
      request: {},
      results: {},
    });
    await expect(
      service.resumeConfirmed(
        'mcp',
        'u',
        { text: 'result', valid: true },
        jest.fn(),
      ),
    ).rejects.toThrow('会话');
    expect(d.orchestrator.resume).not.toHaveBeenCalled();
  });
  it('revalidates retained document evidence before using checkpoint outputs', async () => {
    const { service, d } = harness();
    d.orchestrator.findWaiting.mockResolvedValue({
      request: {},
      results: { t1: { citations: [{ documentId: 'revoked' }] } },
    });
    await expect(
      service.assertCanResume('mcp', 'u', jest.fn()),
    ).rejects.toThrow('失去访问权限');
    expect(d.orchestrator.resume).not.toHaveBeenCalled();
  });
  it('uses freshly resolved Skill scope rather than the stale stored request on resume', async () => {
    const { service, d } = harness();
    const stored = {
      sessionId: null,
      request: { query: 'q', userId: 'u', documentIds: ['old'] },
      plan: { tasks: [], outputRequirements: {} },
      results: {},
    };
    d.orchestrator.findWaiting.mockImplementation(async () =>
      structuredClone(stored),
    );
    d.orchestrator.resume.mockImplementation(async (row) => ({
      ...row,
      id: 'r',
      status: 'completed',
      budget: {},
    }));
    await service.resumeConfirmed(
      'mcp',
      'u',
      { text: 'ok', valid: true },
      async (request) => {
        request.documentIds = ['new'];
      },
    );
    expect(d.orchestrator.resume.mock.calls[0][0].request.documentIds).toEqual([
      'new',
    ]);
  });
  it('blocks side effects in release evaluation even with a privileged identity', async () => {
    const { service, d } = harness();
    const runtime = (service as any).runtime(
      { query: '记住', userId: 'u' },
      { outputRequirements: {} },
      { readOnly: true, context: '' },
    );
    await expect(
      runtime.execute(t('business_query'), [], {}, 'run', jest.fn()),
    ).rejects.toThrow('评估模式');
    expect(d.retrieval.search).not.toHaveBeenCalled();
    expect(d.auth.hasPermission).not.toHaveBeenCalledWith(
      expect.anything(),
      RBAC_PERMISSIONS.MCP_SERVICE_USE,
    );
  });
  it('turns code citation numbers into stable file locations before a transformation', () => {
    const result = mergeInputCitations([
      {
        taskId: 't1',
        status: 'succeeded',
        text: '实现见[1]',
        citations: [],
        code: {
          citations: [{ relativePath: 'src/a.ts', startLine: 12 }],
        } as never,
      },
    ]);
    expect(result.text).toBe('实现见（src/a.ts:12）');
    expect(result.citations).toEqual([]);
  });
});

describe('business query document fallback', () => {
  const question = '办理居住证需要哪些材料？';
  const empty = {
    results: [],
    agent: { rounds: [{ steps: [], sufficient: false }] },
  };
  const returned = (output: unknown) => ({
    results: [],
    agent: {
      rounds: [{ steps: [{ source: 'mcp', tool: 'search' }] }],
      mcpEvidence: [
        {
          alias: 'search',
          displayOutput: JSON.stringify(output),
          content: 'wrapped',
        },
      ],
    },
  });
  function run(query = question, scope: object = {}) {
    const { service, d } = harness();
    const task = {
      ...t('business_query'),
      sourceText: query,
      instruction: '查询办理材料',
      input: { text: '办理材料' },
    };
    const runtime = (service as any).runtime(
      { query, userId: 'u', ...scope },
      { tasks: [task], outputRequirements: {} },
      { context: 'old answer', memoryContext: 'old memory' },
    );
    const budget = { toolCalls: 1, maxToolCalls: 6, mcpCalls: 1 };
    const save = jest.fn();
    const allowance = { remaining: () => 2, initial: 1, release: jest.fn() };
    d.context.build.mockReturnValue({ insufficient: true });
    return {
      d,
      budget,
      allowance,
      save,
      execute: () => runtime.execute(task, [], budget, 'run', save, allowance),
    };
  }
  it.each([
    empty,
    returned({ success: true, data: [] }),
    returned({ code: 200, data: null }),
    returned({ content: [{ type: 'text', text: '暂无数据' }] }),
  ])(
    'retries once with the source text, existing budget and document scope',
    async (first) => {
      const { d, budget, allowance, save, execute } = run(question, {
        skillId: 's',
        documentIds: ['allowed'],
      });
      const citation = { index: 1, documentId: 'allowed' };
      d.retrieval.search.mockResolvedValueOnce(first).mockResolvedValueOnce({
        mode: 'hybrid',
        plan: 'hybridOnly',
        results: [citation],
        pipeline: { returned: 1 },
      });
      d.context.build.mockReturnValue({
        insufficient: false,
        citations: [citation],
      });
      d.generation.generateDetailed.mockResolvedValue({
        text: '材料清单[1]',
        telemetry: { fallback: false },
      });
      const result = await execute();
      expect(result).toMatchObject({
        status: 'succeeded',
        citations: [citation],
      });
      expect(d.retrieval.search).toHaveBeenCalledTimes(2);
      expect(d.retrieval.search.mock.calls[0][1].toolScope).toBe('mcp');
      expect(d.retrieval.search.mock.calls[1]).toEqual([
        expect.objectContaining({
          query: question,
          userId: 'u',
          mode: 'hybrid',
          documentIds: ['allowed'],
        }),
        expect.objectContaining({
          budget,
          allowance,
          toolScope: 'internal',
          onBudgetChange: save,
        }),
      ]);
      expect(d.generation.generateDetailed.mock.calls[0][2]).toMatchObject({
        memoryContext: undefined,
        conversationContext: undefined,
      });
      expect(
        d.context.build.mock.calls[0][0].agent.mcpEvidence,
      ).toBeUndefined();
    },
  );
  it.each([
    '调用 jx_get_service_list 查询服务',
    '查询我的账户余额',
    '订单状态是什么？',
    '北京今天的天气怎么样？',
    '帮我生成报名链接',
    '生成考试报名入口',
    '帮我办理居住证',
    '查询实时库存',
  ])('never substitutes document text for %s', async (query) => {
    const { execute, d } = run(query);
    d.retrieval.search.mockResolvedValue(empty);
    expect((await execute()).status).toBe('insufficient_evidence');
    expect(d.retrieval.search).toHaveBeenCalledTimes(1);
  });
  it.each([
    returned({ data: ['result'] }),
    returned({ success: false, data: [] }),
    { results: [], agent: { rounds: [{ steps: [{ error: 'blocked' }] }] } },
    {
      results: [],
      agent: { rounds: [{ steps: [{ source: 'mcp', tool: 'search' }] }] },
    },
  ])(
    'preserves tool data and does not reinterpret rejected output as a miss',
    async (first) => {
      const { execute, d } = run();
      d.retrieval.search.mockResolvedValue(first);
      await execute();
      expect(d.retrieval.search).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['permission', 'budget', 'reserved', 'skill', 'app', 'pending'])(
    'does not bypass %s',
    async (guard) => {
      const { execute, d, budget, allowance } = run(
        question,
        guard === 'skill' ? { skillId: 's', documentIds: [] } : {},
      );
      if (guard === 'permission')
        d.auth.hasPermission.mockImplementation(
          (_, p) => p !== RBAC_PERMISSIONS.DOCUMENT_SEARCH,
        );
      if (guard === 'budget') budget.toolCalls = 6;
      if (guard === 'reserved') allowance.remaining = () => 0;
      d.retrieval.search.mockImplementation((_, hooks) => {
        if (guard === 'app') hooks.onApp({});
        return guard === 'pending'
          ? {
              results: [],
              agent: { rounds: [{ steps: [{ inputRequestId: 'id' }] }] },
            }
          : empty;
      });
      await execute();
      expect(d.retrieval.search).toHaveBeenCalledTimes(1);
    },
  );
  it('stops after one document attempt even when both sources are empty', async () => {
    const { execute, d } = run();
    d.retrieval.search.mockResolvedValue(empty);
    expect((await execute()).status).toBe('insufficient_evidence');
    expect(d.retrieval.search).toHaveBeenCalledTimes(2);
    expect(d.generation.generateDetailed).not.toHaveBeenCalled();
  });
});

describe('invalid intent model output', () => {
  const options = { context: '', rewrittenQuery: '制度包含哪些条款？' };
  it('discards the invalid plan and requests internal retrieval only once', async () => {
    const { service, d } = harness();
    const lookup = jest.fn();
    d.parser.parse.mockRejectedValue(new IntentOutputError());
    await expect(
      service.tryRun({ query: '制度包含哪些条款？' }, options, lookup),
    ).resolves.toBeNull();
    expect(lookup).toHaveBeenCalledWith(undefined, true);
    expect(d.parser.parse).toHaveBeenCalledTimes(1);
  });
  it.each([
    '查一下申请条件，然后翻译成英文',
    '调用 jx_get_service_list 需要什么参数？',
    '记住我的报名条件',
    '帮我查询订单状态是什么？',
    '删除记忆需要什么？',
    '比较两份制度的区别',
  ])('never executes a partial plan for %s', async (query) => {
    const { service, d } = harness();
    const lookup = jest.fn();
    d.parser.parse.mockRejectedValue(new IntentOutputError());
    await expect(
      service.parsePlan({ query }, options, lookup),
    ).rejects.toBeInstanceOf(IntentOutputError);
    expect(lookup).not.toHaveBeenCalled();
  });
  it('does not swallow provider errors', async () => {
    const { service, d } = harness();
    d.parser.parse.mockRejectedValue(new Error('provider offline'));
    await expect(
      service.parsePlan({ query: '报销有哪些要求？' }, options, jest.fn()),
    ).rejects.toThrow('provider offline');
  });
});
