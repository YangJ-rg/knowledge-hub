import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In } from 'typeorm';
import { AnswerGenerationService } from '../retrieval/answer-generation.service';
import type { GeneratedAnswer } from '../retrieval/answer-generation.service';
import type {
  AskDocumentResponse,
  CodeCallChainNode,
  CodeCitation,
} from '../retrieval/types/answer.types';
import { CodeRepositoryService } from './code-repository.service';
import { CodeSyncService } from './code-sync.service';
import { CodeQueryPlannerService } from './code-query-planner.service';
import { CodeEvidenceOperatorService } from './code-evidence-operator.service';
import { CodeRetrievalService } from './code-retrieval.service';
import { CodeRelationEntity } from './entities/code-relation.entity';
import { CodeSymbolEntity } from './entities/code-symbol.entity';
import type { StoredCodeGlossaryEntry } from './entities/code-glossary.types';
import type {
  CodeQueryPlan,
  CodeSearchDiagnostics,
  CodeSearchResult,
} from './code-query.types';
import {
  CodeDirectAnswerService,
  type DirectCodeAnswer,
  type DirectCodeHint,
} from './code-direct-answer.service';

/**
 * 代码业务问答编排器。
 *
 * 先确定受控代码库；若启用直接模式，则由 Codex 在项目目录中只读分析并回答，
 * 否则回退到静态索引、调用链和证据生成链路。它不复用文档 RAG 的向量结果。
 */
@Injectable()
export class CodeAskService {
  private readonly logger = new Logger(CodeAskService.name);

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly repositories: CodeRepositoryService,
    private readonly sync: CodeSyncService,
    private readonly answerGeneration: AnswerGenerationService,
    @Optional()
    private readonly queryPlanner: CodeQueryPlannerService = new CodeQueryPlannerService(),
    @Optional()
    private readonly evidenceOperator: CodeEvidenceOperatorService = new CodeEvidenceOperatorService(),
    @Optional()
    private readonly retrieval?: CodeRetrievalService,
    @Optional()
    private readonly directAnswer?: CodeDirectAnswerService,
  ) {}

  /** 自动路由只识别明确的代码实现诉求，普通业务事实问题仍优先走文档知识库。 */
  isCodeQuestion(query: string) {
    return /(?:代码|源码|调用链|类名|方法名|函数|接口实现|堆栈|报错|异常|git|repository|controller|service|endpoint|api|typescript|javascript|java|vue|react|node)/i.test(
      query,
    );
  }

  async ask(
    query: string,
    repositoryId?: string,
    userId?: string | null,
  ): Promise<AskDocumentResponse> {
    let context = this.directAnswer?.isEnabled
      ? await this.prepareDirect(query, repositoryId, userId)
      : await this.prepare(query, repositoryId, userId);
    if (this.directAnswer?.isEnabled) {
      try {
        const direct = await this.directAnswer.answer(
          query,
          context.repository,
          undefined,
          this.directHints(context),
        );
        return this.toDirectResponse(context, direct);
      } catch (error) {
        this.logger.warn(
          `直接 Codex 问答失败，回退代码索引问答：${error instanceof Error ? error.message : String(error)}`,
        );
        context = await this.prepare(query, repositoryId, userId);
      }
    }
    const generated = await this.answerGeneration.generateCodeDetailed(query, {
      evidenceText: this.evidenceText(context.citations),
      callChainText: this.callChainText(context.callChain),
      fallbackText: context.fallbackText,
      deterministicAnswer: context.diagnostics.countQuery
        ? context.fallbackText
        : undefined,
    });
    return this.toResponse(context, generated);
  }

  get usesDirectAnswer() {
    return Boolean(this.directAnswer?.isEnabled);
  }

  async answerDirect(
    query: string,
    context: CodeAskContext,
    abortSignal?: AbortSignal,
  ) {
    if (!this.directAnswer?.isEnabled) return null;
    if (context.diagnostics.repositoryAmbiguous) {
      throw new Error(
        '多个代码库均可能是目标项目，不能直接选择 Codex 工作目录',
      );
    }
    const answer = await this.directAnswer.answer(
      query,
      context.repository,
      abortSignal,
      this.directHints(context),
    );
    return this.toDirectResponse(context, answer);
  }

  private toDirectResponse(
    context: CodeAskContext,
    generated: DirectCodeAnswer,
  ): AskDocumentResponse {
    const insufficient = this.answerIndicatesInsufficient(generated.answer);
    return {
      query: context.query,
      answer: generated.answer,
      citations: [],
      confidence: insufficient ? 'low' : 'high',
      insufficientEvidence: insufficient,
      retrieval: {
        mode: 'auto',
        plan: 'direct',
        vectorHits: 0,
        bm25Hits: 0,
        graphHits: 0,
        rrfCandidates: 0,
        reranked: 0,
        returned: 0,
        crossEncoderEnabled: false,
      },
      llm: {
        enabled: true,
        model: generated.model,
        fallback: false,
      },
      code: {
        repositoryId: context.repository.id,
        repositoryName: context.repository.name,
        synchronizedAt: context.repository.lastSyncedAt?.toISOString() ?? null,
        sourceRevision: context.repository.sourceRevision,
        commitSha: context.repository.commitSha ?? null,
        citations: [],
        callChain: [],
        analysisNotice: '回答由 Codex 在已导入代码库的只读目录中直接分析生成。',
        validation: {
          valid: true,
          citedIndexes: [],
          invalidIndexes: [],
        },
        diagnostics: context.diagnostics,
      },
    };
  }

  /** SSE 入口和普通 JSON 入口共用同一份证据快照，避免两条路径检索结果不一致。 */
  async prepare(
    query: string,
    repositoryId?: string,
    userId?: string | null,
  ): Promise<CodeAskContext> {
    // 问答页不再让用户选择代码库：没有明确 repositoryId 时，在所有已同步代码库
    // 中分别检索，选择命中最多的库。这样从“知识管理”导入的新仓库会自然参与问答。
    const repositories = repositoryId
      ? [await this.repositories.getReadable(repositoryId, userId)]
      : await this.repositories.list(userId, 'visible');
    if (!repositories.length) {
      repositories.push(await this.repositories.ensureDefaultRepository());
    }

    let bestRepository = repositories[0];
    let bestSymbols: CodeSymbolEntity[] = [];
    let bestSearch = this.emptySearchResult(query);
    let searchedRepository = false;
    const repositoryEvaluations: Array<{
      repositoryId: string;
      repositoryName: string;
      score: number;
      intentCoverage: number;
      returnedSymbols: number;
    }> = [];
    for (let repository of repositories) {
      if (repository.status === 'syncing') continue;
      if (repository.status === 'failed' && !repository.symbolCount) continue;
      // 首次使用自动建立索引；之后仅通过“同步代码库”按钮或 API 更新。
      if (!repository.symbolCount) {
        await this.sync.sync(repository);
        repository = await this.repositories.get(repository.id);
      }
      const search = await this.searchSymbols(
        repository.id,
        query,
        repository.businessGlossary ?? [],
      );
      repositoryEvaluations.push({
        repositoryId: repository.id,
        repositoryName: repository.name,
        score: search.topScore,
        intentCoverage: search.diagnostics.intentCoverage,
        returnedSymbols: search.symbols.length,
      });
      // 仓库选择按证据覆盖范围进行，评分只保留在诊断信息中，不参与证据裁剪。
      const betterSearch = this.retrieval
        ? this.retrieval.isBetterSearch(search, bestSearch)
        : this.isBetterSearch(search, bestSearch);
      if (!searchedRepository || betterSearch) {
        bestRepository = repository;
        bestSymbols = search.symbols;
        bestSearch = search;
      }
      searchedRepository = true;
    }
    const rankedRepositories = repositoryEvaluations.sort(
      (left, right) =>
        right.returnedSymbols - left.returnedSymbols ||
        right.intentCoverage - left.intentCoverage ||
        left.repositoryName.localeCompare(right.repositoryName),
    );
    bestSearch.diagnostics.repositoryCandidates = rankedRepositories.slice(
      0,
      5,
    );
    if (!repositoryId && rankedRepositories.length > 1) {
      const first = rankedRepositories[0];
      const second = rankedRepositories[1];
      bestSearch.diagnostics.repositoryAmbiguous =
        Boolean(first && second) &&
        first.returnedSymbols === second.returnedSymbols &&
        Math.abs(first.intentCoverage - second.intentCoverage) < 0.1;
    }
    const repository = bestRepository;
    if (!bestSymbols.length && repository.status === 'failed') {
      throw new Error(
        `代码库索引不可用：${repository.lastError ?? '请先重新同步代码库'}`,
      );
    }
    const symbols = bestSymbols;
    const citations = symbols.map((symbol) =>
      this.toCitation(symbol, query, bestSearch.queryPlan),
    );
    const callChain = await this.buildCallChain(repository.id, symbols);
    return {
      query,
      repository,
      citations,
      callChain,
      diagnostics: bestSearch.diagnostics,
      fallbackText: this.evidenceOperator.deterministicAnswer(
        query,
        citations,
        bestSearch.diagnostics,
      ),
    };
  }

  /** 直接 Codex 模式只需要受控项目目录，不因 symbolCount=0 强制先建静态索引。 */
  async prepareDirect(
    query: string,
    repositoryId?: string,
    userId?: string | null,
  ): Promise<CodeAskContext> {
    const repositories = repositoryId
      ? [await this.repositories.getReadable(repositoryId, userId)]
      : (await this.repositories.list(userId, 'visible')).filter(
          (repository) => repository.status === 'ready',
        );
    if (repositories.length !== 1) {
      // 多仓库仍复用原有覆盖度选择；如果无法确定，answerDirect 会拒绝猜测。
      return this.prepare(query, repositoryId, userId);
    }
    const repository = repositories[0];
    if (!repository) return this.prepare(query, repositoryId, userId);
    // 即使最终由 Codex 作答，也先用静态索引做一次轻量预筛选，
    // 把高相关文件和符号传给 Codex，减少它从整个仓库冷启动扫描的时间。
    const search = await this.searchSymbols(
      repository.id,
      query,
      repository.businessGlossary ?? [],
    );
    const citations = search.symbols.map((symbol) =>
      this.toCitation(symbol, query, search.queryPlan),
    );
    return {
      query,
      repository,
      citations,
      callChain: [],
      diagnostics: search.diagnostics,
      fallbackText: this.evidenceOperator.deterministicAnswer(
        query,
        citations,
        search.diagnostics,
      ),
    };
  }

  private directHints(context: CodeAskContext): DirectCodeHint[] {
    const byQualifiedName = new Map(
      context.citations.map((citation) => [
        `${citation.relativePath}:${citation.qualifiedName}`,
        citation,
      ]),
    );
    const prioritized = context.diagnostics.topCandidates
      .map((candidate) =>
        byQualifiedName.get(`${candidate.path}:${candidate.symbol}`),
      )
      .filter((citation): citation is CodeCitation => Boolean(citation));
    const candidates = [
      ...prioritized,
      ...context.citations.filter(
        (citation) => !prioritized.includes(citation),
      ),
    ];
    return candidates.slice(0, 12).map((citation) => ({
      relativePath: citation.relativePath,
      startLine: citation.startLine,
      endLine: citation.endLine,
      qualifiedName: citation.qualifiedName,
      content: citation.content,
    }));
  }

  toResponse(
    context: CodeAskContext,
    generated: GeneratedAnswer,
  ): AskDocumentResponse {
    const { repository, citations, callChain, diagnostics } = context;
    // “有候选源码”不等于“可以回答”，因此结论仍然可以是证据不足；
    // 但证据列表不随结论置信度隐藏，用户需要看到全部命中位置进行核验。
    const insufficient =
      citations.length === 0 ||
      (diagnostics.intentAnchors.length >= 2 &&
        diagnostics.intentCoverage < 0.5) ||
      diagnostics.repositoryAmbiguous ||
      this.answerIndicatesInsufficient(generated.text);
    const answer = diagnostics.repositoryAmbiguous
      ? '当前问题在多个已同步代码库中都有相近候选，无法安全确定目标代码库；请明确选择代码库后重试。'
      : diagnostics.intentAnchors.length >= 2 &&
          diagnostics.intentCoverage < 0.5
        ? '当前已同步代码中虽然存在相关片段，但未同时覆盖问题中的页面、对象和动作，暂不能给出可验证结论。'
        : generated.text;
    const sourceEvidence = citations.length + callChain.length;
    const citedIndexes = [...generated.text.matchAll(/\[C(\d+)\]/g)].map(
      (match) => Number(match[1]),
    );
    const invalidIndexes = citedIndexes.filter(
      (index) => index < 1 || index > citations.length,
    );
    return {
      query: context.query,
      answer,
      citations: [],
      confidence: insufficient
        ? 'low'
        : sourceEvidence >= 3
          ? 'high'
          : 'medium',
      insufficientEvidence: insufficient,
      retrieval: {
        mode: 'auto',
        plan: 'direct',
        vectorHits: 0,
        bm25Hits: 0,
        graphHits: 0,
        rrfCandidates: citations.length,
        reranked: citations.length,
        returned: citations.length,
        crossEncoderEnabled: false,
      },
      llm: {
        enabled: this.answerGeneration.isEnabled,
        model: generated.telemetry.model,
        fallback: generated.telemetry.fallback,
        ...(generated.telemetry.fallbackReason
          ? { fallbackReason: generated.telemetry.fallbackReason }
          : {}),
        ...(generated.telemetry.finishReason
          ? { finishReason: generated.telemetry.finishReason }
          : {}),
        ...(generated.telemetry.usageDetails
          ? { usage: generated.telemetry.usageDetails }
          : {}),
      },
      // 证据列表独立于答案置信度：即使模型无法形成完整结论，也要把项目中
      // 全部命中的源码位置返回给用户，方便人工核验。
      ...(citations.length
        ? {
            code: {
              repositoryId: repository.id,
              repositoryName: repository.name,
              synchronizedAt: repository.lastSyncedAt?.toISOString() ?? null,
              sourceRevision: repository.sourceRevision,
              commitSha: repository.commitSha ?? null,
              citations,
              callChain,
              analysisNotice:
                '代码证据来自只读静态分析；点击列表可查看对应源码片段。',
              validation: {
                valid: invalidIndexes.length === 0,
                citedIndexes,
                invalidIndexes,
              },
              diagnostics,
            },
          }
        : {}),
    };
  }

  private answerIndicatesInsufficient(answer: string) {
    return /证据不足|无法可靠回答|未找到可验证|无法(?:确认|验证|判断)|不能根据.{0,24}(?:代码|证据)|没有.{0,24}(?:实现|代码证据|可验证证据)/.test(
      String(answer ?? ''),
    );
  }

  evidenceText(citations: CodeCitation[], maxChars = 120_000) {
    const blocks: string[] = [];
    let usedChars = 0;
    for (const [index, citation] of citations.entries()) {
      const block =
        `[C${index + 1}] ${citation.relativePath}:${citation.startLine}-${citation.endLine}\n` +
        citation.content.slice(0, 2200);
      if (usedChars + block.length > maxChars) {
        blocks.push(
          `[后续 ${citations.length - index} 条证据未放入模型上下文，但仍完整返回前端证据列表]`,
        );
        break;
      }
      blocks.push(block);
      usedChars += block.length + 2;
    }
    return blocks.join('\n\n');
  }

  callChainText(chain: CodeCallChainNode[]) {
    return chain
      .map(
        (node, index) =>
          `${index + 1}. ${node.label} (${node.relativePath}:${node.startLine}, depth=${node.depth}, ${node.relation}, ${node.confidence})`,
      )
      .join('\n');
  }

  private async searchSymbols(
    repositoryId: string,
    query: string,
    glossary: StoredCodeGlossaryEntry[] = [],
  ): Promise<CodeSearchResult> {
    const queryPlan = this.buildQueryPlan(query, glossary);
    return (this.retrieval ?? new CodeRetrievalService(this.em)).searchSymbols(
      repositoryId,
      queryPlan,
    );
  }

  private buildQueryPlan(
    query: string,
    glossary: StoredCodeGlossaryEntry[] = [],
  ): CodeQueryPlan {
    return this.queryPlanner.plan(query, glossary);
  }

  private emptySearchResult(query: string): CodeSearchResult {
    const plan = this.buildQueryPlan(query);
    return {
      symbols: [],
      diagnostics: {
        terms: plan.terms,
        scannedSymbols: 0,
        matchedSymbols: 0,
        returnedSymbols: 0,
        matchedPaths: [],
        intentAnchors: [],
        intentCoverage: 0,
        topCandidates: [],
        repositoryCandidates: [],
        repositoryAmbiguous: false,
        countQuery: false,
        identifiers: [],
        exactOccurrenceCount: 0,
        exactFileCount: 0,
        exactSymbolCount: 0,
        exactMatchPaths: [],
      },
      topScore: 0,
      queryPlan: plan,
    };
  }

  private isBetterSearch(
    candidate: CodeSearchResult,
    current: CodeSearchResult,
  ) {
    return (
      candidate.symbols.length > current.symbols.length ||
      (candidate.symbols.length === current.symbols.length &&
        candidate.diagnostics.intentCoverage >
          current.diagnostics.intentCoverage)
    );
  }

  private async buildCallChain(
    repositoryId: string,
    symbols: CodeSymbolEntity[],
  ) {
    if (!symbols.length) return [];
    const maxDepth = 3;
    const seed = symbols[0];
    const visited = new Set([seed.id]);
    const queue: Array<{ symbol: CodeSymbolEntity; depth: number }> = [
      { symbol: seed, depth: 0 },
    ];
    const nodes: CodeCallChainNode[] = [
      this.callNode(seed, 0, 'entry', 'exact'),
    ];
    while (queue.length && nodes.length < 20) {
      const current = queue.shift();
      if (!current || current.depth >= maxDepth) continue;
      const relations = await this.em.find(CodeRelationEntity, {
        where: { repositoryId, fromSymbolId: current.symbol.id },
        take: 20,
      });
      const targets = relations.length
        ? await this.em.find(CodeSymbolEntity, {
            where: { id: In(relations.map((item) => item.toSymbolId)) },
          })
        : [];
      for (const relation of relations) {
        const target = targets.find((item) => item.id === relation.toSymbolId);
        if (!target || visited.has(target.id)) continue;
        visited.add(target.id);
        const depth = current.depth + 1;
        nodes.push(
          this.callNode(
            target,
            depth,
            relation.relationType === 'event'
              ? 'event'
              : relation.relationType === 'renders'
                ? 'renders'
                : 'calls',
            relation.confidence,
          ),
        );
        queue.push({ symbol: target, depth });
        if (nodes.length >= 20) break;
      }
    }
    return nodes;
  }

  private callNode(
    symbol: CodeSymbolEntity,
    depth: number,
    relation: CodeCallChainNode['relation'],
    confidence: CodeCallChainNode['confidence'],
  ): CodeCallChainNode {
    return {
      symbolId: symbol.id,
      label: symbol.qualifiedName,
      relativePath: symbol.relativePath,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      language: symbol.language,
      signature: symbol.signature,
      content: symbol.content,
      relation,
      confidence,
      depth,
    };
  }

  private toCitation(
    symbol: CodeSymbolEntity,
    query: string,
    plan = this.buildQueryPlan(query),
  ): CodeCitation {
    return {
      id: symbol.id,
      repositoryId: symbol.repositoryId,
      relativePath: symbol.relativePath,
      language: symbol.language,
      symbolKind: symbol.symbolKind,
      symbolName: symbol.name,
      qualifiedName: symbol.qualifiedName,
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      signature: symbol.signature,
      content: symbol.content,
      score: (this.retrieval ?? new CodeRetrievalService(this.em)).score(
        symbol,
        plan,
      ),
    };
  }
}

export interface CodeAskContext {
  query: string;
  repository: import('./entities/code-repository.entity').CodeRepositoryEntity;
  citations: CodeCitation[];
  callChain: CodeCallChainNode[];
  diagnostics: CodeSearchDiagnostics;
  fallbackText: string;
}
