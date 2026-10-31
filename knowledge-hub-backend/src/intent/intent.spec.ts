import { MemorySaver } from '@langchain/langgraph';
import { ConfigService } from '@nestjs/config';
import { EntityManager } from 'typeorm';
import {
  IntentOrchestratorService,
  IntentRuntime,
} from './intent-orchestrator.service';
import { validateIntentPlan } from './intent-plan-validator';
import { composeIntentResponse } from './response-composer';
import type { IntentPlan, IntentTask } from './intent.types';
import { EvaluationMetricsService } from '../evaluation/evaluation-metrics.service';

const task = (
  id: string,
  dependsOn: string[] = [],
  type = 'summarize',
): IntentTask =>
  ({
    id,
    type,
    instruction: id,
    sourceText: id,
    input: { fromTaskIds: dependsOn },
    dependsOn,
    parameters: {},
    includeInFinal: true,
  }) as IntentTask;
const plan = (...tasks: IntentTask[]): IntentPlan => ({
  tasks,
  outputRequirements: {},
});

// Real LangGraph execution/checkpoints with in-memory storage; no external model or business tools.
function harness() {
  const rows = new Map<string, any>();
  const em: any = {
    create: (_: unknown, value: any) => ({ ...value, updatedAt: new Date() }),
    save: async (...args: any[]) => {
      const row = args.at(-1);
      rows.set(row.id, structuredClone(row));
      return structuredClone(row);
    },
    findOneBy: async (_: unknown, where: any) =>
      structuredClone(
        [...rows.values()].find((row) =>
          Object.entries(where).every(([key, value]) => row[key] === value),
        ) ?? null,
      ),
    findOneByOrFail: async (_: unknown, where: any) =>
      structuredClone(rows.get(where.id)),
    update: async (_: unknown, id: string, update: any) =>
      Object.assign(rows.get(id), update),
    createQueryBuilder: () => {
      let id: string;
      return {
        update() {
          return this;
        },
        set() {
          return this;
        },
        where(_: string, params: any) {
          id = params.id;
          return this;
        },
        async execute() {
          const row = rows.get(id);
          if (row.status === 'running') return { affected: 0 };
          row.status = 'running';
          return { affected: 1 };
        },
      };
    },
    query: async (sql: string, params: any[]) => {
      const row = rows.get(params.at(-1));
      if (sql.includes('results = results ||'))
        Object.assign(row.results, JSON.parse(params[0]));
      else if (sql.includes('results = $1'))
        row.results = JSON.parse(params[0]);
      if (
        sql.includes('budget = $1') ||
        sql.includes('budget = jsonb_build_object')
      )
        row.budget = JSON.parse(params[0]);
      if (sql.includes('budget = $2')) row.budget = JSON.parse(params[1]);
    },
  };
  const service = new IntentOrchestratorService(
    em as EntityManager,
    new ConfigService(),
  );
  const saver = new MemorySaver();
  (service as any).checkpoint = async () => saver;
  return { service, em, saver };
}

describe('multi intent plan validation', () => {
  it('rejects cycles, unknown references, excessive depth and injected fields', () => {
    expect(() =>
      validateIntentPlan(plan(task('t1', ['t2']), task('t2', ['t1']))),
    ).toThrow('环');
    expect(() => validateIntentPlan(plan(task('t1', ['t9'])))).toThrow(
      '不存在',
    );
    expect(() =>
      validateIntentPlan(
        plan(
          task('t1'),
          task('t2', ['t1']),
          task('t3', ['t2']),
          task('t4', ['t3']),
        ),
      ),
    ).toThrow('深度');
    expect(() =>
      validateIntentPlan({ ...plan(task('t1')), userId: 'another-user' }),
    ).toThrow();
    expect(() =>
      validateIntentPlan(
        plan(...Array.from({ length: 6 }, (_, i) => task(`t${i + 1}`))),
      ),
    ).toThrow();
  });
  it('requires clarification rather than bypassing the single MCP budget', () => {
    expect(
      validateIntentPlan(
        plan(
          task('t1', [], 'business_query'),
          task('t2', [], 'business_query'),
        ),
      ).clarification,
    ).toBeDefined();
  });
});

describe('real LangGraph orchestration', () => {
  it('executes dependencies from prior outputs, caps concurrency at two, and reuses completed requests', async () => {
    const { service } = harness();
    let active = 0,
      peak = 0;
    const execute = jest.fn(async (current, inputs) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return {
        taskId: current.id,
        status: 'succeeded' as const,
        text: current.id + inputs.map((input: any) => input.text).join(''),
        citations: [],
      };
    });
    const runtime: IntentRuntime = { execute };
    const p = plan(
      task('t1'),
      task('t2'),
      task('t3'),
      task('t4', ['t1', 't2']),
    );
    const row = await service.start(
      p,
      { query: 'q', userId: 'u' },
      's',
      'question',
      runtime,
    );
    expect(peak).toBe(2);
    expect(row.results.t4.text).toBe('t4t1t2');
    expect(row.status).toBe('completed');
    await service.start(
      p,
      { query: 'q', userId: 'u' },
      's',
      'question',
      runtime,
    );
    expect(execute).toHaveBeenCalledTimes(4);
  });
  it('skips dependent work after insufficient evidence but preserves independent successes', async () => {
    const { service } = harness();
    const execute = jest.fn(async (current) => ({
      taskId: current.id,
      status:
        current.id === 't1'
          ? ('insufficient_evidence' as const)
          : ('succeeded' as const),
      text: current.id,
      citations: [],
    }));
    const row = await service.start(
      plan(task('t1'), task('t2', ['t1']), task('t3', ['t2']), task('t4')),
      { query: 'q', userId: 'u' },
      undefined,
      undefined,
      { execute },
    );
    expect(row.results.t2.status).toBe('skipped');
    expect(row.results.t3.status).toBe('skipped');
    expect(row.results.t4.status).toBe('succeeded');
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('resumes the original interrupted graph without replaying MCP or completed tasks', async () => {
    const { service } = harness();
    const execute = jest.fn(async (current, inputs) =>
      current.id === 't1'
        ? {
            taskId: current.id,
            status: 'waiting_input' as const,
            requestId: 'mcp1',
            text: '',
            citations: [],
          }
        : {
            taskId: current.id,
            status: 'succeeded' as const,
            text: inputs[0].text + ' translated',
            citations: [],
          },
    );
    const waiting = await service.start(
      plan(task('t1', [], 'business_query'), task('t2', ['t1'])),
      { query: 'q', userId: 'u' },
      's',
      'q',
      { execute },
    );
    expect(waiting.status).toBe('waiting_input');
    expect(await service.findWaiting('mcp1', 'other')).toBeNull();
    const completed = await service.resume(
      waiting,
      { text: 'trusted result', valid: true },
      { execute },
    );
    expect(completed.results.t2.text).toBe('trusted result translated');
    expect(completed.status).toBe('completed');
    await service.resume(
      completed,
      { text: 'duplicate', valid: true },
      { execute },
    );
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('does not run downstream transformations on rejected tool output', async () => {
    const { service } = harness();
    const execute = jest.fn(async (current) => ({
      taskId: current.id,
      status: 'waiting_input' as const,
      requestId: 'mcp1',
      text: '',
      citations: [],
    }));
    const waiting = await service.start(
      plan(task('t1', [], 'business_query'), task('t2', ['t1'])),
      { query: 'q', userId: 'u' },
      's',
      'q',
      { execute },
    );
    const completed = await service.resume(
      waiting,
      { text: 'unsafe', valid: false },
      { execute },
    );
    expect(completed.results.t2.status).toBe('skipped');
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('response and evaluation', () => {
  it('renumbers distinct local references without collisions, deduplicates shared evidence, exposes partial failures', () => {
    const c = (id: string, index: number) => ({
      documentId: id,
      chunkId: id,
      content: id,
      index,
    });
    const response = composeIntentResponse({
      id: 'run',
      status: 'completed',
      plan: plan(task('t1'), task('t2'), task('t3')),
      request: { query: 'q' },
      budget: { toolCalls: 2, mcpCalls: 0, maxToolCalls: 6 },
      results: {
        t1: {
          taskId: 't1',
          status: 'succeeded',
          text: 'A[1] B[2]',
          citations: [c('a', 1), c('b', 2)],
        },
        t2: {
          taskId: 't2',
          status: 'succeeded',
          text: 'B[1] A[2] invalid[99]',
          citations: [c('b', 1), c('a', 2)],
        },
        t3: {
          taskId: 't3',
          status: 'failed',
          text: '',
          citations: [],
          error: 'secret',
        },
      },
    });
    expect(response.citations).toHaveLength(2);
    expect(response.answer).toContain('B[2] A[1] invalid');
    expect(response.answer).toContain('执行失败');
    expect(response.answer).not.toContain('secret');
  });
  it('scores repeated task types as a multiset, and penalizes extra dependency edges', () => {
    const metrics = new EvaluationMetricsService();
    const scores = metrics.multiIntentScores(
      {
        multiIntent: {
          plan: plan(task('t1'), task('t2', ['t1'])),
          results: [{ status: 'succeeded' }],
        },
      },
      { taskTypes: ['summarize', 'translate'], dependencies: [] },
    );
    expect(scores.find((s) => s.name === 'intent_task_type_f1')?.value).toBe(
      0.5,
    );
    expect(scores.find((s) => s.name === 'intent_dependency_f1')?.value).toBe(
      0,
    );
  });
});
