import type {
  AgenticRoundTrace,
  McpToolEvidence,
} from '../agentic/agentic.types';
import type { RbacRoleGrant } from '../../rbac/rbac.types';

export type RetrievalMode = 'auto' | 'hybrid' | 'graph' | 'agentic';
/** 检索执行计划：由 Router 根据 query/mode/user context 选择。 */
export type RetrievalPlan =
  'hybridOnly' | 'graphOnly' | 'hybridThenGraph' | 'agentic' | 'direct';
/** 候选来源。RRF 会把同一候选的多个来源合并到 sourceTypes。 */
export type RetrievalSource = 'vector' | 'bm25' | 'graph';

/** 由认证/RBAC 服务解析后的用户上下文，供所有检索源复用。 */
export interface RetrievalUserContext {
  userId?: string | null;
  teamIds?: string[];
  role?: string | null;
  roleCodes?: string[];
  roleGrants?: RbacRoleGrant[];
  permissionCodes?: string[];
  isSystemAdmin?: boolean;
  permissionVersion?: number;
}

export interface RetrievalCandidate {
  /** 统一候选 ID；优先使用 chunkId，缺失时由 RRF 用内容特征生成。 */
  id: string;
  /** ES/Neo4j 中的 chunk id，是最稳定的候选去重键。 */
  chunkId?: string | null;
  documentId: string;
  documentTitle?: string | null;
  /** 参与 Cross Encoder 精排和问答上下文构造的证据文本。 */
  content: string;
  /** 当前候选最初来自哪一路召回。 */
  source: RetrievalSource;
  /** 原始召回分数，仅用于观测，不跨召回源直接比较。 */
  score?: number | null;
  /** 当前候选在该召回源内部的排名，RRF 主要依赖这个字段。 */
  rank: number;
  pageNumber?: number | null;
  pageIndex?: number | null;
  bbox?: number[] | null;
  layoutType?: string | null;
  workbookTableStart?: number | null;
  headingPath?: string | null;
  buildFingerprint?: string | null;
  contentHash?: string | null;
  entityName?: string | null;
  relationType?: string | null;
  /** RRF 合并后的来源集合，例如 ['vector', 'bm25']。 */
  sourceTypes?: RetrievalSource[];
  /** RRF 融合分，越大越靠前。 */
  rrfScore?: number;
  /** Cross Encoder 精排分，启用 reranker 后写入。 */
  crossEncoderScore?: number | null;
  /** 综合 Cross Encoder/RRF 后的最终排序分。 */
  finalScore?: number;
  /** 父块上下文（命中子块后由 kh_parent_chunk 回填）。 */
  parentChunkId?: string | null;
  parentContent?: string | null;
  parentHeadingPath?: string | null;
}

export interface RetrievalResponse {
  query: string;
  mode: RetrievalMode;
  plan: RetrievalPlan;
  pipeline: {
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
  };
  agent?: {
    rounds: AgenticRoundTrace[];
    mcpEvidence?: McpToolEvidence[];
  };
  results: RetrievalCandidate[];
}
