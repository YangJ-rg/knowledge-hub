import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LangfuseService } from '../observability/langfuse.service';
import { SearchDocumentDto } from './dto/search-document.dto';
import { AgenticRetrievalService } from './agentic/agentic-retrieval.service';
import { CrossEncoderRerankerService } from './cross-encoder-reranker.service';
import { GraphRetrieverService } from './graph-retriever.service';
import { HybridRetrieverService } from './hybrid-retriever.service';
import { RetrievalRouterService } from './retrieval-router.service';
import { RrfRankerService } from './rrf-ranker.service';
import {
  RetrievalCandidate,
  RetrievalResponse,
  RetrievalUserContext,
} from './types/retrieval.types';
import type {
  AgenticRoundTrace,
  AgenticSearchOptions,
  McpToolCallEvent,
} from './agentic/agentic.types';
import { AuthorizationService } from '../rbac/authorization.service';
import { presentAgent } from './answer-presentation';
import { VectorIndexService } from '../pipeline/vector-index.service';

@Injectable()
export class RetrievalService {
  private readonly logger = new Logger(RetrievalService.name);

  constructor(
    private readonly router: RetrievalRouterService,
    private readonly hybridRetriever: HybridRetrieverService,
    private readonly graphRetriever: GraphRetrieverService,
    private readonly rrfRanker: RrfRankerService,
    private readonly crossEncoder: CrossEncoderRerankerService,
    private readonly agenticRetrieval: AgenticRetrievalService,
    private readonly langfuse: LangfuseService,
    @Optional() private readonly authorizationService?: AuthorizationService,
    @Optional() private readonly vectorIndexService?: VectorIndexService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /**
   * 文档检索总入口。
   *
   * 当前链路刻意拆成“路由 -> 多路召回 -> RRF 融合 -> Cross Encoder 精排”：
   * - 路由只决定召回策略，不直接决定最终排序；
   * - Hybrid 和 Graph 召回都统一转换为 RetrievalCandidate，后续排序模块无需关心来源；
   * - RRF 先把不同召回列表合成一个候选池，降低单一路召回失败或排序偏差的影响；
   * - Cross Encoder 只处理 RRF 后的小候选集，控制推理成本。
   */
  async search(
    dto: SearchDocumentDto,
    hooks: {
      onApp?: AgenticSearchOptions['onApp'];
      onMcpToolCall?: (event: McpToolCallEvent) => void;
      onMcpInputRequired?: AgenticSearchOptions['onMcpInputRequired'];
      sharedRecalls?: AgenticSearchOptions['sharedRecalls'];
      budget?: AgenticSearchOptions['budget'];
      onBudgetChange?: () => Promise<void>;
      documentPlan?: AgenticSearchOptions['documentPlan'];
      documentCount?: number;
      allowance?: AgenticSearchOptions['allowance'];
      documentIntent?: boolean;
      toolScope?: AgenticSearchOptions['toolScope'];
      abortSignal?: AbortSignal;
    } = {},
  ): Promise<RetrievalResponse> {
    const startedAt = Date.now();
    const query = String(dto.query ?? '').trim();
    if (!query) {
      throw new BadRequestException('检索 query 不能为空');
    }
    const mode = dto.mode ?? 'auto';
    hooks.abortSignal?.throwIfAborted();
    const topK = this.normalizeTopK(dto.topK);
    const user = await this.toUserContext(dto);
    const plan = this.router.route(query, mode, user);
    /*
     * 三路召回按能力设置独立候选规模：向量/BM25 各至少 40 条保障覆盖率，
     * 图谱至少 20 条控制关系扩散；最终只让 RRF 后的前 30 条进入语义精排。
     */
    const vectorRecallK = Math.max(topK * 4, 40);
    const bm25RecallK = Math.max(topK * 4, 40);
    const graphRecallK = Math.max(topK * 2, 20);
    const recallK = Math.max(vectorRecallK, bm25RecallK, graphRecallK);
    let vector: RetrievalCandidate[] = [];
    let bm25: RetrievalCandidate[] = [];
    let graph: RetrievalCandidate[] = [];
    let agentRounds: AgenticRoundTrace[] | undefined;
    let agentMcpEvidence:
      import('./agentic/agentic.types').McpToolEvidence[] | undefined;

    let cost = plan === 'hybridThenGraph' ? 3 : plan === 'graphOnly' ? 1 : 2;
    if (plan !== 'agentic' && hooks.budget) {
      if (hooks.allowance) cost = Math.min(cost, hooks.allowance.remaining());
      if (!cost || hooks.budget.toolCalls + cost > hooks.budget.maxToolCalls)
        throw new BadRequestException('本轮检索预算已用尽');
      hooks.budget.toolCalls += cost;
      hooks.allowance?.release();
      await hooks.onBudgetChange?.();
    }
    if (plan === 'agentic') {
      const agentic = await this.langfuse.span(
        'retrieval.agentic',
        {
          input: { query, topK, recallK, userId: user.userId ?? null },
          metadata: { plan },
        },
        () =>
          this.agenticRetrieval.retrieve(query, {
            topK,
            recallK,
            vectorRecallK,
            bm25RecallK,
            graphRecallK,
            user,
            documentIds: dto.documentIds,
            mcpToolBindings: dto.mcpToolBindings,
            sharedRecalls: hooks.sharedRecalls,
            budget: hooks.budget,
            allowance: hooks.allowance,
            onBudgetChange: hooks.onBudgetChange,
            documentPlan: hooks.documentPlan,
            documentCount: hooks.documentCount,
            documentIntent: hooks.documentIntent,
            toolScope: hooks.toolScope,
            abortSignal: hooks.abortSignal,
            onApp: hooks.onApp,
            onMcpToolCall: hooks.onMcpToolCall,
            onMcpInputRequired: hooks.onMcpInputRequired,
          }),
        'retriever',
      );
      vector = agentic.vector;
      bm25 = agentic.bm25;
      graph = agentic.graph;
      agentRounds = agentic.rounds;
      agentMcpEvidence = agentic.mcpEvidence;
    } else if (
      cost === 1 &&
      (plan === 'hybridOnly' || plan === 'hybridThenGraph')
    ) {
      // 仅余一路时保留实体关键词，明确指定语义优先的任务使用向量召回。
      const options = { topK: recallK, user, documentIds: dto.documentIds };
      if (hooks.documentPlan?.strategies[0] === 'semantic') {
        vector = await this.langfuse.span(
          'semantic_search',
          { metadata: { plan } },
          () => this.hybridRetriever.retrieveSemantic(query, options),
          'retriever',
        );
      } else {
        bm25 = await this.langfuse.span(
          'keyword_search',
          { metadata: { plan } },
          () => this.hybridRetriever.retrieveKeyword(query, options),
          'retriever',
        );
      }
    } else if (plan === 'hybridOnly' || plan === 'hybridThenGraph') {
      const hybrid = await this.langfuse.span(
        'retrieval.hybrid',
        {
          input: { query, topK: recallK, userId: user.userId ?? null },
          metadata: { plan },
        },
        () =>
          this.hybridRetriever.retrieve(query, {
            topK: recallK,
            vectorTopK: vectorRecallK,
            bm25TopK: bm25RecallK,
            user,
            documentIds: dto.documentIds,
          }),
        'retriever',
      );
      vector = hybrid.vector;
      bm25 = hybrid.bm25;
    }

    if (plan === 'graphOnly' || (plan === 'hybridThenGraph' && cost === 3)) {
      graph = await this.langfuse.span(
        'retrieval.graph',
        {
          input: { query, topK: recallK, userId: user.userId ?? null },
          metadata: { plan },
        },
        () =>
          this.graphRetriever.retrieve(query, {
            topK: graphRecallK,
            user,
            documentIds: dto.documentIds,
          }),
        'retriever',
      );
    }

    /*
     * RRF 输入是多个“已按各自相关性排好序”的列表。
     * 输出会按 chunkId/contentHash 去重，并把同一片段来自 vector/bm25/graph 的证据合并到 sourceTypes。
     */
    const allowed = await this.authorizationService?.readableDocumentIds(
      [...vector, ...bm25, ...graph].map((item) => item.documentId), user,
    );
    vector = vector.filter((item) => allowed?.has(item.documentId));
    bm25 = bm25.filter((item) => allowed?.has(item.documentId));
    graph = graph.filter((item) => allowed?.has(item.documentId));
    const rrfCandidates = this.langfuse.span(
      'retrieval.rrf_rank',
      {
        input: {
          vectorHits: vector.length,
          bm25Hits: bm25.length,
          graphHits: graph.length,
          limit: Math.max(topK, 30),
        },
      },
      () =>
        this.rrfRanker.rank([vector, bm25, graph], {
          query,
          limit: Math.max(topK, 30),
        }),
      'retriever',
    );
    /*
     * Cross Encoder 是可选外部服务。
     * 未配置、超时或调用失败时，CrossEncoderRerankerService 会原样返回 RRF 结果。
     */
    const rerankResult = await this.langfuse.span(
      'retrieval.cross_encoder',
      {
        input: {
          query,
          candidateCount: rrfCandidates.length,
        },
      },
      () => this.crossEncoder.rerankWithMetadata(query, rrfCandidates),
      'retriever',
    );
    const reranked = rerankResult.candidates;
    const ranked = reranked
      .map((candidate) => ({
        ...candidate,
        finalScore: this.finalScore(candidate),
      }))
      .sort((a, b) => (b.finalScore ?? 0) - (a.finalScore ?? 0))
      .slice(0, topK);
    await this.attachParentContext(ranked);
    const results = await this.authorizationService?.filterReadableDocumentEvidence(ranked, user) ?? [];

    this.logger.log(
      `检索完成：plan=${plan}, mode=${mode}, vector=${vector.length}, bm25=${bm25.length}, graph=${graph.length}, rrf=${rrfCandidates.length}, reranked=${rerankResult.rerankedCount}, returned=${results.length}, crossEncoder=${rerankResult.enabled}, rerankApplied=${rerankResult.applied}, rerankCacheHit=${rerankResult.cacheHit}, rerankElapsed=${rerankResult.latencyMs}ms, elapsed=${Date.now() - startedAt}ms`,
    );

    return {
      query,
      mode,
      plan,
      pipeline: {
        vectorHits: vector.length,
        bm25Hits: bm25.length,
        graphHits: graph.length,
        rrfCandidates: rrfCandidates.length,
        reranked: rerankResult.rerankedCount,
        returned: results.length,
        crossEncoderEnabled: rerankResult.enabled,
        rerankApplied: rerankResult.applied,
        rerankCacheHit: rerankResult.cacheHit,
        rerankLatencyMs: rerankResult.latencyMs,
        rerankFallbackReason: rerankResult.fallbackReason ?? null,
      },
      ...(agentRounds
        ? {
            agent: {
              ...presentAgent({ rounds: agentRounds })!,
              ...(agentMcpEvidence?.length ? { mcpEvidence: agentMcpEvidence } : {}),
            },
          }
        : {}),
      results,
    };
  }

  async filterCurrentEvidence<T extends { documentId: string }>(
    evidence: readonly T[], user: Pick<SearchDocumentDto, 'userId' | 'teamIds'>,
  ) {
    return await this.authorizationService?.filterReadableDocumentEvidence(evidence, user, 'read') ?? [];
  }

  async mayUseEvidence(
    evidence: readonly { documentId: string }[],
    user: Pick<SearchDocumentDto, 'userId' | 'teamIds'>,
  ) {
    return (await this.filterCurrentEvidence(evidence, user)).length === evidence.length;
  }

  private normalizeTopK(topK?: number) {
    const value = Number(topK ?? 8);

    // 控制单次请求返回规模，避免 Cross Encoder 和响应体被异常 topK 放大。
    return Math.min(Math.max(Number.isFinite(value) ? value : 8, 1), 50);
  }

  /** 将接口层用户字段收口为检索上下文，后续可在这里扩展权限、角色、偏好等信息。 */
  private async toUserContext(
    dto: SearchDocumentDto,
  ): Promise<RetrievalUserContext> {
    if (this.authorizationService) {
      return this.authorizationService.resolveRetrievalContext(
        dto.userId ?? null,
        dto.teamIds ?? [],
        true,
      );
    }
    return {
      userId: dto.userId ?? null,
      teamIds: dto.teamIds ?? [],
      role: dto.role ?? null,
      roleCodes: [],
      roleGrants: [],
      permissionCodes: [],
      isSystemAdmin: false,
      permissionVersion: 1,
    };
  }

  private finalScore(candidate: RetrievalCandidate) {
    return candidate.crossEncoderScore ?? candidate.rrfScore ?? 0;
  }

  private async attachParentContext(results: RetrievalCandidate[]) {
    const pipelineConfig = this.configService?.get<any>('pipeline');
    if (pipelineConfig?.chunking?.parentContextEnabled === false) return;
    if (!this.vectorIndexService || !results.length) return;
    const parentIds = results
      .map((item) => item.parentChunkId)
      .filter((id): id is string => Boolean(id));
    const parents =
      await this.vectorIndexService.getParentChunksByIds(parentIds);
    for (const result of results) {
      const parent = result.parentChunkId
        ? parents.get(result.parentChunkId)
        : undefined;
      if (parent?.documentId === result.documentId) {
        result.parentContent = parent.content;
        result.parentHeadingPath = parent.headingPath;
      }
    }
  }
}
