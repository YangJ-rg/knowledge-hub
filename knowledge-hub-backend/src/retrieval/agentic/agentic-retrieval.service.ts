import { beginTool, measureStage } from '../../observability/stage-timing';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../../config/retrieval.config';
import { RrfRankerService } from '../rrf-ranker.service';
import type { RetrievalCandidate } from '../types/retrieval.types';
import { distinctEvidence } from './evidence-check';
import { AgenticJudgeService } from './agentic-judge.service';
import { AgenticPlannerService } from './agentic-planner.service';
import { AgenticToolExecutorService } from './agentic-tool-executor.service';
import {
  AgenticSearchOptions,
  AgenticSearchResult,
  AgenticToolObservation,
  AgenticToolStep,
} from './agentic.types';
import type { McpAgentToolDefinition } from '../../mcp/mcp.types';
import { AgentSecurityService } from '../../security/agent-security.service';
import { McpAgentService } from '../../mcp/mcp-agent.service';
import { AuthorizationService } from '../../rbac/authorization.service';

@Injectable()
export class AgenticRetrievalService {
  private readonly logger = new Logger(AgenticRetrievalService.name);
  private readonly maxRounds: number;

  constructor(
    private readonly planner: AgenticPlannerService,
    private readonly executor: AgenticToolExecutorService,
    private readonly judge: AgenticJudgeService,
    private readonly rrfRanker: RrfRankerService,
    configService: ConfigService,
    @Optional() private readonly mcpAgent?: McpAgentService,
    @Optional() private readonly security?: AgentSecurityService,
    @Optional() private readonly authorization?: AuthorizationService,
  ) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }

    this.maxRounds = Math.max(
      1,
      Math.floor(retrievalConfig.agentic.maxRounds || 2),
    );
  }

  /**
   * Agentic RAG 检索入口。
   *
   * 当前版本支持 LLM Planner / LLM Judge，也保留规则兜底：
   * - Planner 根据 query 特征或 LLM 判断选择工具；
   * - Executor 执行 BM25 / Vector / Graph；
   * - Judge 判断是否需要追加检索，不过滤候选；
   * - 最终仍复用 RRF + Cross Encoder，保证排序行为和旧链路一致。
   */
  async retrieve(
    query: string,
    options: AgenticSearchOptions,
  ): Promise<AgenticSearchResult> {
    const vector: RetrievalCandidate[] = [];
    const bm25: RetrievalCandidate[] = [];
    const graph: RetrievalCandidate[] = [];
    const mcpEvidence: AgenticSearchResult['mcpEvidence'] = [];
    const rounds: AgenticSearchResult['rounds'] = [];
    const observations: AgenticToolObservation[] = [];
    const evidenceByObservation = new Map<AgenticToolObservation, RetrievalCandidate[]>();
    const refreshEvidence = async () => {
      const allowed = await this.authorization?.readableDocumentIds(
        [...vector, ...bm25, ...graph].map((item) => item.documentId),
        options.user,
      );
      for (const candidates of [vector, bm25, graph]) {
        const filtered = candidates.filter((item) => allowed?.has(item.documentId));
        candidates.splice(0, candidates.length, ...filtered);
      }
      for (const [observation, candidates] of evidenceByObservation) {
        const filtered = candidates.filter((item) => allowed?.has(item.documentId));
        evidenceByObservation.set(observation, filtered);
        observation.hitCount = filtered.length;
        observation.topDocuments = [...new Set(filtered.map((item) =>
          item.documentTitle ?? item.documentId,
        ))].slice(0, 5);
        observation.topSnippet = filtered.find((item) =>
          item.content.trim(),
        )?.content.trim().slice(0, 200) ?? null;
      }
      return allowed;
    };
    const executedCalls = new Set<string>();
    let toolCallCount = 0;
    let mcpToolCallCount = 0;
    const mcpCallsByAlias = new Map<string, number>();
    const allAvailableMcpTools =
      options.toolScope === 'internal'
        ? []
        : this.mcpAgent
          ? await measureStage('mcp.discovery', () => this.mcpAgent!.listAvailableTools(options.user, query))
          : (options.mcpTools ?? []);
    // Skill 只会进一步收缩已有的服务级工具许可，绝不扩大调用面。
    const availableMcpTools = options.mcpToolBindings
      ? allAvailableMcpTools.filter((tool) =>
          options.mcpToolBindings?.some(
            (allowed) =>
              allowed.serviceId === tool.serviceId &&
              allowed.toolName === tool.name,
          ),
        )
      : allAvailableMcpTools;

    if (options.toolScope === 'mcp' && !availableMcpTools.length) {
      options.abortSignal?.throwIfAborted();
      rounds.push({ round: 1, steps: [], sufficient: false, reason: '没有匹配的可用 MCP 工具' });
      return { vector, bm25, graph, rounds, mcpEvidence };
    }
    const documentPlan = !availableMcpTools.length && options.toolScope !== 'mcp' &&
      options.documentPlan?.entities.every(entity => query.includes(entity))
      ? options.documentPlan : undefined;
    const width = Math.max(1, options.documentCount ?? 1);
    const limit = Math.min(
      options.budget?.maxToolCalls ?? Infinity,
      this.security?.limits.maxToolCalls ?? 6,
    );
    // 编排器传入实时预留。独立调用没有任务清单时仍遵守原有的均分上限。
    const quota =
      !options.allowance && options.toolScope === 'internal' && width > 1
        ? Math.max(1, Math.floor(limit / width))
        : limit;
    const available = () =>
      Math.max(
        0,
        Math.min(
          quota - toolCallCount,
          limit - (options.budget?.toolCalls ?? 0),
          options.allowance?.remaining() ?? Infinity,
        ),
      );
    let deferredStep: AgenticToolStep | undefined;
    let supplementDocuments = new Set<string>();
    for (let round = 1; round <= this.maxRounds; round++) {
      options.abortSignal?.throwIfAborted();
      const mcpTools = availableMcpTools;
      if (!options.sharedRecalls?.size && available() === 0) {
        rounds.push({
          round,
          steps: [],
          sufficient: false,
          reason: '本轮检索预算已用尽或已为其他任务预留',
        });
        break;
      }
      // 仅预热内部查询向量，不提前执行检索或外部工具。
      if (
        round === 1 &&
        process.env.QA_PREFETCH_EMBEDDING === 'true' &&
        options.toolScope !== 'mcp' &&
        !mcpTools.length &&
        available() > 0 &&
        (options.allowance?.initial ?? 2) > 1 &&
        (this.security?.limits.maxToolCalls ?? 6) > 0
      ) {
        void this.executor.warmEmbedding(query).catch(() => undefined);
      }
      const allowedBeforePlan = await refreshEvidence();
      if (deferredStep && [...supplementDocuments].some((id) => !allowedBeforePlan?.has(id))) {
        deferredStep = undefined;
      }
      const planningDocuments = [...(allowedBeforePlan ?? [])];
      const plan = deferredStep
        ? { steps: [deferredStep] }
        : await measureStage('agent.planner', () => this.planner.plan({
        query,
        user: options.user,
        documentPlan,
        documentIntent: options.documentIntent && options.toolScope !== 'mcp',
        previousObservations: observations,
        mcpTools,
      }), round);
      const supplemental = Boolean(deferredStep);
      // 只延后无依赖的内部步骤。简单计划按建议顺序执行，旧的独立文档任务按原顺序执行。
      const staged = documentPlan
        ? documentPlan.complexity === 'simple'
        : width > 1 && options.toolScope === 'internal';
      const firstLimit =
        round === 1 && this.maxRounds > 1
          ? (options.allowance?.initial ?? Infinity)
          : Infinity;
      const delayThird =
        staged &&
        round === 1 &&
        this.maxRounds > 1 &&
        quota >= 3 &&
        plan.steps.length === 3 &&
        !mcpTools.length &&
        ['keyword_search', 'semantic_search', 'graph_search'].every((tool) =>
          plan.steps.some(
            (step) =>
              step.tool === tool &&
              step.query === query &&
              !step.dependsOn?.length,
          ),
        );
      const roundLimit = Math.min(firstLimit, delayThird ? 2 : Infinity);
      const roundObservations: AgenticToolObservation[] = [];
      let newCalls = 0;
      let budgetBlocked = false;
      const shared = options.sharedRecalls;
      const keys = new Map<AgenticToolStep, string>();
      const steps = this.limitSingleMcpStep(plan.steps, mcpTools)
        .filter(
          (step) =>
            options.toolScope !== 'mcp' ||
            mcpTools.some((tool) => tool.alias === step.tool),
        )
        .filter((step) => {
          const mcpTool = mcpTools.find((tool) => tool.alias === step.tool);
          if (options.toolScope === 'mcp' && !mcpTool) return false;
          const key =
            !mcpTool && shared ? this.recallKey(step, options) : undefined;
          const signature = key ?? this.toolCallSignature(step);
          const deduplicate = Boolean(mcpTool || this.security || key);
          if (deduplicate && executedCalls.has(signature)) return false;
          if (key) {
            keys.set(step, key);
            if (shared?.has(key)) {
              executedCalls.add(signature);
              return true;
            }
          }
          // 共享结果先匹配。仅新的实际调用扣费，预算检查和递增之间不能 await。
          if (
            newCalls >= roundLimit ||
            newCalls >= quota - toolCallCount ||
            !available()
          ) {
            budgetBlocked = true;
            if (
              !mcpTool &&
              !mcpTools.length &&
              !supplemental &&
              !deferredStep &&
              !step.dependsOn?.length &&
              round < this.maxRounds &&
              newCalls >= roundLimit
            ) {
              deferredStep = step;
              supplementDocuments = new Set([...vector, ...bm25, ...graph].map((item) => item.documentId));
            }
            return false;
          }
          if (mcpTool && options.budget && options.budget.mcpCalls >= 1)
            return false;
          if (mcpTool) {
            // 一次用户问答只允许一个 MCP 调用；即使后续 Planner 轮次
            // 返回了另一个候选，也不能绕过“单接口”约束继续调用。
            if (mcpToolCallCount >= 1) return false;
            const current = mcpCallsByAlias.get(mcpTool.alias) ?? 0;
            if (current >= mcpTool.maxCallsPerAsk) return false;
            mcpToolCallCount += 1;
            mcpCallsByAlias.set(mcpTool.alias, current + 1);
          }
          if (deduplicate) executedCalls.add(signature);
          newCalls++;
          if (options.budget) {
            options.budget.toolCalls += 1;
            if (mcpTool) options.budget.mcpCalls += 1;
          }
          return true;
        });
      options.allowance?.release();
      if (!steps.length) {
        rounds.push({
          round,
          steps: [],
          sufficient: false,
          reason: budgetBlocked
            ? '本轮检索预算已用尽或已为其他任务预留'
            : 'Planner 仅返回了已经执行过的重复工具调用',
        });
        break;
      }
      const fresh = steps.filter((step) => !shared?.has(keys.get(step) ?? ''));
      toolCallCount += fresh.length;
      // 先同步登记进行中的请求，再等待预算落库，避免并行任务在 await 间隙重复发起检索。
      const ready =
        fresh.length && options.onBudgetChange
          ? options.onBudgetChange()
          : undefined;

      /*
       * 同一轮内的工具没有前后依赖，允许并发执行。
       * executor 自身已经会把单工具失败降级为空结果；这里再用 allSettled 兜住意外异常，
       * 避免一个工具异常影响同轮其它工具的有效召回。
       */
      const execute = async (step: AgenticToolStep, index: number) => {
        if (ready) await ready;
        options.abortSignal?.throwIfAborted();
        const current = await this.authorization?.readableDocumentIds(planningDocuments, options.user);
        if (planningDocuments.some((id) => !current?.has(id))) {
          throw new Error('规划引用的文档已不可用');
        }
        const mcpTool = mcpTools.find((tool) => tool.alias === step.tool);
        const call = mcpTool
          ? {
              id: `${round}-${index}`,
              tool: mcpTool.name,
              service: mcpTool.serviceSlug ?? '',
            }
          : null;
        const emit = (
          status: 'started' | 'completed' | 'failed',
          details: {
            arguments?: Record<string, unknown>;
            output?: string | null;
            error?: string | null;
          } = {},
        ) => {
          if (!call) return;
          try {
            options.onMcpToolCall?.({ ...call, status, ...details });
          } catch (error) {
            this.logger.warn(
              `MCP 调用状态推送失败：${error instanceof Error ? error.message : String(error)}`,
            );
          }
        };
        const finishTool = beginTool(step);
        emit('started', { arguments: step.arguments ?? {} });
        try {
          const result = await measureStage(mcpTool ? 'mcp.call' : step.tool, () => this.executor.execute(step, round, {
            ...options,
            originalQuery: query,
            mcpTools,
          }));
          finishTool?.(result.observation);
          emit(result.observation.error ? 'failed' : 'completed', {
            arguments: result.observation.arguments ?? step.arguments ?? {},
            output: result.observation.output ?? null,
            error: result.observation.error ?? null,
          });
          return result;
        } catch (error) {
          finishTool?.();
          emit('failed', {
            arguments: step.arguments ?? {},
            error: error instanceof Error ? error.message : String(error),
            output: null,
          });
          throw error;
        }
      };
      const toolResults = await Promise.allSettled(
        steps.map(async (step, index) => {
          const key = keys.get(step);
          if (shared && key) {
            const existing = shared.get(key);
            if (existing) {
              const result = structuredClone(await existing);
              Object.assign(result.observation, {
                round, reason: step.reason, subQuestion: step.subQuestion ?? null,
                expectedEvidence: step.expectedEvidence ?? null, dependsOn: step.dependsOn ?? null,
              });
              return result;
            }
            const pending = execute(step, index);
            shared.set(key, pending);
            try {
              const result = await pending;
              if (result.observation.error) shared.delete(key);
              return structuredClone(result);
            } catch (error) {
              shared.delete(key);
              throw error;
            }
          }
          return execute(step, index);
        }),
      );

      if (ready) await ready;
      options.abortSignal?.throwIfAborted();
      for (const [index, settled] of toolResults.entries()) {
        if (settled.status === 'rejected') {
          const step = steps[index];
          const message =
            settled.reason instanceof Error
              ? settled.reason.message
              : String(settled.reason);
          this.logger.warn(
            `Agentic 工具并发执行失败，已跳过：tool=${step.tool}, ${message}`,
          );
          continue;
        }

        const result = settled.value;
        vector.push(...result.vector);
        bm25.push(...result.bm25);
        graph.push(...result.graph);
        mcpEvidence.push(...(result.mcpEvidence ?? []));
        if (result.observation.source !== 'mcp' && !result.observation.error) {
          evidenceByObservation.set(result.observation, [
            ...result.vector, ...result.bm25, ...result.graph,
          ]);
        }
        observations.push(result.observation);
        roundObservations.push(result.observation);
      }

      await refreshEvidence();

      // 缺少 MCP 入参时，表单已经通过回调写入当前流。继续让 Judge 规划下一轮
      // 只会延迟用户看到表单，并可能重复尝试同一工具。
      if (roundObservations.some((item) => item.inputRequestId)) {
        rounds.push({
          round,
          steps: roundObservations,
          sufficient: true,
          reason: 'MCP 工具等待用户补充调用参数',
        });
        break;
      }

      const candidates = this.previewCandidates(query, options.topK, [
        vector,
        bm25,
        graph,
      ]);
      const decision = await measureStage(
        'agent.judge',
        () =>
          this.judge.judge({
            query,
            topK: options.topK,
            candidates,
            observations,
            documentPlan,
            mcpEvidence,
            hasFallback: Boolean(deferredStep),
            terminal: supplemental || round >= this.maxRounds || !available(),
          }),
        round,
      );

      rounds.push({
        round,
        steps: roundObservations,
        sufficient: decision.sufficient,
        reason: decision.reason,
      });

      if (decision.rejectMcpEvidence) {
        mcpEvidence.length = 0;
        // 每次问答仅允许一次外部调用，重复规划无法修复该结果。
        break;
      }
      if (supplemental || decision.sufficient) break;
      // 只改写内部召回文本。未缺失的对象继续复用首轮结果，不复制外部调用。
      if (
        decision.supplement &&
        !mcpTools.length &&
        options.toolScope !== 'mcp' &&
        decision.supplement.length <=
          (this.security?.limits.maxQueryChars ?? Infinity) &&
        round < this.maxRounds &&
        available() > 0 &&
        !steps.some((step) => step.query === decision.supplement)
      ) {
        supplementDocuments = new Set(candidates.map((item) => item.documentId));
        deferredStep = {
          tool: deferredStep?.tool ?? 'keyword_search',
          query: decision.supplement,
          reason: decision.reason,
          kind: 'internal',
        };
      }
      // 当前余额需扣除尚未启动的检索任务，不再为无额度的轮次请求 Planner。
      if (!available() || (options.toolScope === 'mcp' && mcpToolCallCount > 0)) break;
    }

    await refreshEvidence();
    this.logger.log(
      `Agentic 检索完成：rounds=${rounds.length}, vector=${vector.length}, bm25=${bm25.length}, graph=${graph.length}`,
    );

    return { vector, bm25, graph, rounds, mcpEvidence };
  }

  private recallKey(step: AgenticToolStep, options: AgenticSearchOptions) {
    const limits: Record<string, number | undefined> = {
      keyword_search: options.bm25RecallK,
      semantic_search: options.vectorRecallK,
      graph_search: options.graphRecallK,
    };
    if (!Object.hasOwn(limits, step.tool)) return undefined;
    return JSON.stringify([
      step.tool, String(step.query ?? '').normalize('NFKC').trim(),
      limits[step.tool] ?? options.recallK, options.user,
      options.documentIds?.slice().sort(),
    ]);
  }

  private toolCallSignature(step: {
    tool: string;
    query: string;
    arguments?: Record<string, unknown>;
  }) {
    const payload = step.arguments ?? step.query;
    return `${step.tool}:${JSON.stringify(this.canonicalize(payload)).toLowerCase()}`;
  }

  /** 执行前的最后一道防线：一次问答最多只允许一个 MCP step。 */
  private limitSingleMcpStep(
    steps: AgenticToolStep[],
    mcpTools: McpAgentToolDefinition[],
  ) {
    const mcpSteps = steps.filter((step) =>
      mcpTools.some((tool) => tool.alias === step.tool),
    );
    if (mcpSteps.length <= 1) return steps;

    const selected = mcpSteps.reduce((best, current) => {
      const bestTool = mcpTools.find((tool) => tool.alias === best.tool);
      const currentTool = mcpTools.find((tool) => tool.alias === current.tool);
      return Number(currentTool?.selectionScore ?? 0) >
        Number(bestTool?.selectionScore ?? 0)
        ? current
        : best;
    });

    return steps.filter(
      (step) =>
        !mcpTools.some((tool) => tool.alias === step.tool) || step === selected,
    );
  }

  /** 统一对象键顺序和字符串空白，避免等价 JSON 因序列化形态不同绕过去重。 */
  private canonicalize(value: unknown): unknown {
    if (Array.isArray(value))
      return value.map((item) => this.canonicalize(item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>)
          .filter(([, item]) => item !== undefined)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, item]) => [key, this.canonicalize(item)]),
      );
    }
    return typeof value === 'string' ? value.normalize('NFKC').trim() : value;
  }

  private previewCandidates(
    query: string,
    topK: number,
    lists: RetrievalCandidate[][],
  ) {
    const rrfCandidates = this.rrfRanker.rank(lists, {
      query,
      limit: Math.max(topK, 30),
    });

    /*
     * Judge 需要的是“当前候选是否足够”，这里不调用 Cross Encoder，避免每轮判断都产生外部推理成本。
     * 真正返回前的 Cross Encoder 仍由 RetrievalService 统一执行。
     */
    return distinctEvidence(rrfCandidates)
      .map((candidate) => ({
        ...candidate,
        finalScore: candidate.crossEncoderScore ?? candidate.rrfScore ?? 0,
      }))
      .sort((a, b) => (b.finalScore ?? 0) - (a.finalScore ?? 0))
      .slice(0, topK);
  }
}
