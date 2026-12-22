import { retrievalBudgets, type RetrievalAllowance } from './retrieval-budget';
import {
  AGENT_SECURITY_CONFIG_NAMESPACE,
  type AgentSecurityConfig,
} from '../config/agent-security.config';
import { PromptBudgetExceededError } from '../prompts/token-budget';
import {
  BadRequestException,
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import {
  Annotation,
  Command,
  END,
  interrupt,
  START,
  StateGraph,
} from '@langchain/langgraph';
import { IntentRunEntity } from './entities/intent-run.entity';
import { validateIntentPlan } from './intent-plan-validator';
import type {
  IntentBudget,
  IntentEvent,
  IntentPlan,
  IntentResult,
  IntentTask,
} from './intent.types';
import type { AskDocumentDto } from '../retrieval/dto/ask-document.dto';

const State = Annotation.Root({
  plan: Annotation<IntentPlan>(),
  results: Annotation<Record<string, IntentResult>>(),
  ready: Annotation<string[]>(),
  budget: Annotation<IntentBudget>(),
});
type GraphState = typeof State.State;
export interface IntentRuntime {
  signal?: AbortSignal;
  execute: (
    task: IntentTask,
    inputs: IntentResult[],
    budget: IntentBudget,
    executionId: string,
    saveBudget: () => Promise<void>,
    allowance?: RetrievalAllowance,
  ) => Promise<IntentResult>;
  onEvent?: (event: IntentEvent) => void;
}

@Injectable()
export class IntentOrchestratorService implements OnModuleDestroy {
  private pool?: Pool;
  private saver?: PostgresSaver;
  private setup?: Promise<void>;
  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly config: ConfigService,
  ) {}

  private toolLimit() {
    const configured = this.config.get<AgentSecurityConfig>(
      AGENT_SECURITY_CONFIG_NAMESPACE,
    )?.maxToolCalls;
    return configured !== undefined && Number.isSafeInteger(configured)
      ? Math.min(6, Math.max(0, configured))
      : 6;
  }

  /** @description PostgreSQL 检查点支持应用重启后恢复；同一进程内仅初始化一次。 */
  private async checkpoint() {
    if (!this.saver) {
      const pg = this.config.get<{
        host: string;
        port: number;
        username: string;
        password: string;
        database: string;
      }>('postgres')!;
      this.pool = new Pool({
        host: pg.host,
        port: pg.port,
        user: pg.username,
        password: pg.password,
        database: pg.database,
        max: 3,
      });
      this.saver = new PostgresSaver(this.pool);
    }
    this.setup ??= this.saver.setup().catch((error) => {
      this.setup = undefined;
      throw error;
    });
    await this.setup;
    return this.saver;
  }
  async onModuleDestroy() {
    await this.pool?.end();
  }

  /** @description 首次运行时保存原计划；刷新同一待处理消息时复用原执行而非重放副作用。 */
  async start(
    plan: IntentPlan,
    request: AskDocumentDto,
    sessionId: string | undefined,
    pendingQuestionId: string | undefined,
    runtime: IntentRuntime,
  ) {
    plan = validateIntentPlan(plan);
    if (!request.userId)
      throw new BadRequestException('多意图执行需要登录用户');
    let row =
      pendingQuestionId && sessionId
        ? await this.em.findOneBy(IntentRunEntity, {
            userId: request.userId,
            sessionId,
            pendingQuestionId,
          })
        : null;
    if (!row) {
      row = await this.em.save(
        IntentRunEntity,
        this.em.create(IntentRunEntity, {
          id: randomUUID(),
          userId: request.userId,
          sessionId: sessionId ?? null,
          pendingQuestionId: pendingQuestionId ?? null,
          budget: { toolCalls: 0, mcpCalls: 0, maxToolCalls: this.toolLimit() },
          status: 'queued',
          plan,
          request: { ...request },
          results: {},
          waitingRequestId: null,
          error: null,
        }),
      );
    }
    if (
      row.status === 'running' &&
      Date.now() - row.updatedAt.getTime() > 180000
    ) {
      await this.em.query(
        "UPDATE kh_intent_run SET status = 'failed' WHERE id = $1 AND status = 'running' AND updated_at < NOW() - INTERVAL '3 minutes'",
        [row.id],
      );
      row = await this.em.findOneByOrFail(IntentRunEntity, { id: row.id });
    }
    if (['completed', 'waiting_input', 'clarification'].includes(row.status))
      return row;
    return this.drive(row, runtime);
  }

  /** @description 按可信 userId 和补参请求定位任务，客户端不能指定他人的图执行 ID。 */
  async findWaiting(requestId: string, userId: string) {
    return this.em.findOneBy(IntentRunEntity, {
      userId,
      waitingRequestId: requestId,
    });
  }

  /** @description MCP 确认接口已经完成权限校验及真实调用；这里只消费其可信结果，不重复调用工具。 */
  async resume(
    row: IntentRunEntity,
    completed: { text: string; valid: boolean },
    runtime: IntentRuntime,
  ) {
    if (row.status === 'completed') return row;
    if (!['waiting_input', 'failed'].includes(row.status))
      throw new BadRequestException('任务未处于等待补参状态');
    return this.drive(row, runtime, completed);
  }

  private async drive(
    row: IntentRunEntity,
    runtime: IntentRuntime,
    resumed?: { text: string; valid: boolean },
  ) {
    // 数据库 CAS 同时阻止双击、多个应用实例与刷新重放。
    const claim = await this.em
      .createQueryBuilder()
      .update(IntentRunEntity)
      .set({ status: 'running', error: null })
      .where('id = :id AND status IN (:...statuses)', {
        id: row.id,
        statuses: ['queued', 'waiting_input', 'failed'],
      })
      .execute();
    if (claim.affected !== 1)
      throw new BadRequestException('该任务正在执行，请稍后查看结果');
    const emit = (event: Omit<IntentEvent, 'runId'>) =>
      runtime.onEvent?.({ runId: row.id, ...event });
    try {
      if (row.plan.clarification) {
        row.status = 'clarification';
        return await this.em.save(row);
      }
      const saver = await this.checkpoint();
      const graph = new StateGraph(State)
        .addNode('schedule', (state: GraphState) => {
          const results = { ...state.results };
          let changed: boolean;
          do {
            changed = false;
            for (const task of state.plan.tasks) {
              if (results[task.id]) continue;
              if (
                task.dependsOn.some((id) =>
                  ['failed', 'skipped', 'insufficient_evidence'].includes(
                    results[id]?.status,
                  ),
                )
              ) {
                results[task.id] = {
                  taskId: task.id,
                  status: 'skipped',
                  text: '前置任务未成功，已跳过',
                  citations: [],
                };
                emit({
                  taskId: task.id,
                  type: task.type,
                  status: 'skipped',
                  message: '前置任务未成功',
                });
                changed = true;
              }
            }
          } while (changed);
          const ready = state.plan.tasks.filter(
            (task) =>
              !results[task.id] &&
              task.dependsOn.every((id) => results[id]?.status === 'succeeded'),
          );
          // 带副作用的记忆操作单独执行，其他独立任务最多并发两个。
          const memory = ready.find((task) => task.type === 'memory_update');
          return {
            results,
            ready: (memory ? [memory] : ready.slice(0, 2)).map(
              (task) => task.id,
            ),
          };
        })
        .addNode('execute', async (state: GraphState) => {
          const durable = await this.em.findOneByOrFail(IntentRunEntity, {
            id: row.id,
          });
          const budget = {
            toolCalls: Math.max(
              state.budget.toolCalls,
              durable.budget.toolCalls,
            ),
            mcpCalls: Math.max(state.budget.mcpCalls, durable.budget.mcpCalls),
            maxToolCalls: Math.min(
              state.budget.maxToolCalls,
              durable.budget.maxToolCalls,
              this.toolLimit(),
            ),
          };
          const results = { ...state.results, ...durable.results };
          const allowanceFor = retrievalBudgets(
            state.plan.tasks,
            results,
            budget,
            row.request,
          );
          const executions = await Promise.allSettled(
            state.ready.map(async (id) => {
              runtime.signal?.throwIfAborted();
              const task = state.plan.tasks.find((item) => item.id === id)!;
              if (results[id]) return;
              const allowance = allowanceFor(task);
              const startedAt = Date.now();
              emit({
                taskId: id,
                type: task.type,
                status: 'running',
                message: task.instruction,
              });
              try {
                const inputs = (task.input.fromTaskIds ?? []).map(
                  (ref) => results[ref],
                );
                results[id] = await runtime.execute(
                  task,
                  inputs,
                  budget,
                  row.id,
                  async () => {
                    await this.em.query(
                      `UPDATE kh_intent_run SET budget = jsonb_build_object(
                        'toolCalls', GREATEST(COALESCE((budget->>'toolCalls')::int, 0), ($1::jsonb->>'toolCalls')::int),
                        'mcpCalls', GREATEST(COALESCE((budget->>'mcpCalls')::int, 0), ($1::jsonb->>'mcpCalls')::int),
                        'maxToolCalls', ($1::jsonb->>'maxToolCalls')::int
                      ), updated_at = NOW() WHERE id = $2`,
                      [JSON.stringify(budget), row.id],
                    );
                  },
                  allowance,
                );
              } catch (error) {
                if (runtime.signal?.aborted) throw error;
                results[id] = {
                  taskId: id,
                  status: 'failed',
                  text: '任务执行失败',
                  ...(error instanceof PromptBudgetExceededError
                    ? { failureReason: 'context_budget_exceeded' as const }
                    : {}),
                  citations: [],
                  error: error instanceof Error ? error.message : String(error),
                };
              } finally {
                allowance.release();
              }
              results[id].durationMs = Date.now() - startedAt;
              await this.em.query(
                'UPDATE kh_intent_run SET results = results || $1::jsonb, updated_at = NOW() WHERE id = $2',
                [JSON.stringify({ [id]: results[id] }), row.id],
              );
              emit({
                taskId: id,
                type: task.type,
                status: results[id].status,
                message:
                  results[id].status === 'waiting_input'
                    ? '等待补充参数'
                    : task.instruction,
              });
            }),
          );
          runtime.signal?.throwIfAborted();
          const rejected = executions.find(
            (item): item is PromiseRejectedResult => item.status === 'rejected',
          );
          if (rejected) throw rejected.reason;
          // 每个批次持久化状态，便于追踪已完成任务和异常。
          await this.em.query(
            'UPDATE kh_intent_run SET results = $1::jsonb, updated_at = NOW() WHERE id = $2',
            [JSON.stringify(results), row.id],
          );
          return { results, budget };
        })
        .addNode('wait', async (state: GraphState) => {
          const waiting = Object.values(state.results).find(
            (item) => item.status === 'waiting_input',
          )!;
          const value = interrupt<
            { requestId?: string; taskId: string },
            { text: string; valid: boolean }
          >({ requestId: waiting.requestId, taskId: waiting.taskId });
          const completed = {
            ...waiting,
            status: value.valid ? ('succeeded' as const) : ('failed' as const),
            text: value.text,
          };
          await this.em.query(
            'UPDATE kh_intent_run SET results = results || $1::jsonb WHERE id = $2',
            [JSON.stringify({ [waiting.taskId]: completed }), row.id],
          );
          return { results: { ...state.results, [waiting.taskId]: completed } };
        })
        .addEdge(START, 'schedule')
        .addConditionalEdges('schedule', (state) =>
          state.ready.length
            ? 'execute'
            : Object.values(state.results).some(
                  (item) => item.status === 'waiting_input',
                )
              ? 'wait'
              : END,
        )
        .addEdge('execute', 'schedule')
        .addEdge('wait', 'schedule')
        .compile({ checkpointer: saver });
      const config = {
        configurable: { thread_id: row.id },
        recursionLimit: 40,
        signal: runtime.signal,
      };
      const existing = await graph.getState(config);
      const input = resumed
        ? new Command<
            unknown,
            typeof State.Update,
            'schedule' | 'execute' | 'wait' | typeof START
          >({ resume: resumed })
        : existing.values?.plan
          ? null
          : {
              plan: row.plan,
              results: {},
              ready: [],
              budget: {
                toolCalls: 0,
                mcpCalls: 0,
                maxToolCalls: this.toolLimit(),
              },
            };
      const result = await graph.invoke(input, config);
      row.results = result.results;
      row.budget = result.budget;
      const waiting = Object.values(row.results).find(
        (item) => item.status === 'waiting_input',
      );
      row.waitingRequestId = waiting?.requestId ?? row.waitingRequestId;
      row.status = waiting ? 'waiting_input' : 'completed';
      emit({
        status: row.status,
        message: waiting ? '等待用户补参' : '任务执行结束',
      });
      return await this.em.save(row);
    } catch (error) {
      await this.em.update(IntentRunEntity, row.id, {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
