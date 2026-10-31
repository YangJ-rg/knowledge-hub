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
    parser: { parse: jest.fn() },
    orchestrator: { findWaiting: jest.fn(), resume: jest.fn() },
    retrieval: { search: jest.fn() },
    context: { build: jest.fn() },
    generation: { generateGeneralDetailed: jest.fn() },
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
