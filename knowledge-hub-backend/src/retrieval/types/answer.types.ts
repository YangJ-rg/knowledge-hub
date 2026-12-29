import type {
  RetrievalMode,
  RetrievalPlan,
  RetrievalSource,
} from './retrieval.types';
import type { AgenticRoundTrace } from '../agentic/agentic.types';
import type { McpToolEvidence } from '../agentic/agentic.types';

/** 交给 LLM 的单条证据，同时也是最终响应里的引用来源。 */
export interface AnswerCitation {
  index: number;
  documentId: string;
  documentTitle?: string | null;
  chunkId?: string | null;
  pageNumber?: number | null;
  pageIndex?: number | null;
  bbox?: number[] | null;
  layoutType?: string | null;
  workbookTableStart?: number | null;
  headingPath?: string | null;
  content: string;
  sourceTypes?: RetrievalSource[];
  finalScore?: number | null;
}

/** 从检索结果整理出的 LLM 上下文。 */
export interface AnswerContext {
  citations: AnswerCitation[];
  contextText: string;
  /** 已经过脱敏、风险过滤和不可信边界包装的外部 MCP 事实。 */
  mcpToolResults?: McpToolEvidence[];
  insufficient: boolean;
  insufficientReason?: string | null;
}

export type AnswerConfidence = 'high' | 'medium' | 'low';

/** 代码问答返回的可定位源码证据；line 范围与同步时的原始文件一致。 */
export interface CodeCitation {
  id: string;
  repositoryId: string;
  relativePath: string;
  language: string;
  symbolKind: string;
  symbolName: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  signature: string;
  content: string;
  score: number;
}

/** 调用链节点只基于静态索引；inferred 代表无法在运行时完全证明的推断边。 */
export interface CodeCallChainNode {
  symbolId: string;
  label: string;
  relativePath: string;
  startLine: number;
  relation: 'entry' | 'calls' | 'event' | 'renders';
  confidence: 'exact' | 'inferred';
  depth: number;
  content?: string;
  signature?: string;
  endLine?: number;
  language?: string;
}

export interface CodeAskResult {
  repositoryId: string;
  repositoryName: string;
  synchronizedAt?: string | null;
  sourceRevision?: number;
  commitSha?: string | null;
  citations: CodeCitation[];
  callChain: CodeCallChainNode[];
  analysisNotice: string;
  validation: {
    valid: boolean;
    citedIndexes: number[];
    invalidIndexes: number[];
  };
  /** 代码检索的可观察摘要，方便确认中文业务词被扩展成哪些源码检索词。 */
  diagnostics?: {
    terms: string[];
    scannedSymbols: number;
    matchedSymbols: number;
    returnedSymbols: number;
    matchedPaths: string[];
    intentAnchors?: string[];
    intentCoverage?: number;
    topCandidates?: Array<{
      path: string;
      symbol: string;
      score: number;
      anchorHits: string[];
    }>;
    repositoryCandidates?: Array<{
      repositoryId: string;
      repositoryName: string;
      score: number;
      intentCoverage: number;
      returnedSymbols: number;
    }>;
    repositoryAmbiguous?: boolean;
    countQuery?: boolean;
    identifiers?: string[];
    exactOccurrenceCount?: number;
    exactFileCount?: number;
    exactSymbolCount?: number;
    exactMatchPaths?: string[];
  };
}

export interface AskDocumentResponse {
  apps?: import('../../mcp/mcp-app').AppCard[];
  multiIntent?: import('../../intent/intent.types').IntentSummary;
  query: string;
  answer: string;
  /** 从收到问题到回答完成的端到端耗时。 */
  durationMs?: number;
  firstTextMs?: number;
  stages?: import('../../observability/stage-timing').StageTiming[];
  citations: AnswerCitation[];
  confidence: AnswerConfidence;
  insufficientEvidence: boolean;
  retrieval: {
    mode: RetrievalMode;
    plan: RetrievalPlan;
    vectorHits: number;
    bm25Hits: number;
    graphHits: number;
    rrfCandidates: number;
    reranked: number;
    returned: number;
    crossEncoderEnabled: boolean;
    rerankApplied?: boolean;
    rerankCacheHit?: boolean;
    rerankLatencyMs?: number;
    rerankFallbackReason?: string | null;
    agent?: {
      rounds: AgenticRoundTrace[];
      mcpEvidence?: McpToolEvidence[];
    };
  };
  llm: {
    enabled: boolean;
    model?: string | null;
    fallback?: boolean;
    fallbackReason?: string;
    finishReason?: string;
    usage?: Record<string, number>;
    prompt?: { name: string; version: number };
  };
  /** 仅当 knowledgeScope=code 时返回；普通文档问答保持原有字段和行为。 */
  code?: CodeAskResult;
  observability?: {
    auditId?: string;
    traceId?: string;
    qaRecordId?: string;
  };
}
