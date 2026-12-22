import type { DocumentPlan } from './document-plan';
import type {
  RetrievalCandidate,
  RetrievalUserContext,
} from '../types/retrieval.types';
import type { McpAgentToolDefinition } from '../../mcp/mcp.types';
import type { McpArgumentBindingTrace } from './mcp-argument-binder.service';

export type AgenticToolName =
  'semantic_search' | 'keyword_search' | 'graph_search';

export interface AgenticToolStep {
  tool: string;
  query: string;
  reason: string;
  kind?: 'internal' | 'mcp';
  arguments?: Record<string, unknown>;
  argumentBindings?: Record<string, McpArgumentBindingTrace>;
  subQuestion?: string | null;
  expectedEvidence?: string | null;
  dependsOn?: number[] | null;
}

export interface AgenticRound {
  round: number;
  steps: AgenticToolStep[];
}

export interface AgenticToolObservation {
  receiptMs?: number;
  round: number;
  tool: string;
  query: string;
  reason: string;
  subQuestion?: string | null;
  expectedEvidence?: string | null;
  dependsOn?: number[] | null;
  hitCount: number;
  topDocuments: string[];
  topSnippet?: string | null;
  error?: string | null;
  source?: 'internal' | 'mcp';
  mcpService?: string | null;
  riskLevel?: 'none' | 'medium' | 'high' | null;
  truncated?: boolean;
  argumentBindings?: Record<string, McpArgumentBindingTrace>;
  inputRequestId?: string;
  /** MCP 调用实际使用的入参；仅用于当前用户的调用详情与审计展示。 */
  arguments?: Record<string, unknown>;
  /** 已经过安全清洗、脱敏和长度限制的 MCP 可展示输出。 */
  output?: string | null;
}

export interface McpToolEvidence {
  alias: string;
  service: string;
  tool: string;
  content: string;
  displayOutput?: string;
  truncated: boolean;
}

export interface AgenticRoundTrace {
  round: number;
  steps: AgenticToolObservation[];
  sufficient: boolean;
  reason: string;
}

export type SharedRecalls = Map<
  string,
  ReturnType<import('./agentic-tool-executor.service').AgenticToolExecutorService['execute']>
>;

export interface AgenticSearchOptions {
  sharedRecalls?: SharedRecalls;
  allowance?: import('../../intent/retrieval-budget').RetrievalAllowance;
  /** 服务端多意图请求共享预算；不接受客户端传入。 */
  budget?: import('../../intent/intent.types').IntentBudget;
  documentCount?: number;
  documentPlan?: DocumentPlan;
  documentIntent?: boolean;
  toolScope?: 'internal' | 'mcp';
  onBudgetChange?: () => Promise<void>;
  abortSignal?: AbortSignal;
  /** 原始用户问题；用于在执行前安全绑定明确的实体参数，不能被 Planner 子问题覆盖。 */
  originalQuery?: string;
  topK: number;
  recallK: number;
  vectorRecallK?: number;
  bm25RecallK?: number;
  graphRecallK?: number;
  user?: RetrievalUserContext;
  mcpTools?: McpAgentToolDefinition[];
  mcpToolBindings?: Array<{ serviceId: string; toolName: string }>;
  /** Skill 运行时写入的文档白名单，所有内部检索必须同时满足。 */
  documentIds?: string[];
  onApp?: (app: import('../../mcp/mcp-app').AppCard) => void;
  onMcpToolCall?: (event: McpToolCallEvent) => void;
  onMcpInputRequired?: (
    request: McpInputRequiredEvent,
  ) => Promise<{ requestId: string } | void> | { requestId: string } | void;
}

export interface McpInputRequiredEvent {
  originalQuery: string;
  serviceId: string;
  serviceSlug: string;
  toolName: string;
  schema: Record<string, unknown>;
  arguments: Record<string, unknown>;
  bindings: Record<string, McpArgumentBindingTrace>;
  missing: Array<{ name: string; description?: string }>;
  ambiguous: Array<{ names: string[]; label: string; value: unknown }>;
}

export interface McpToolCallEvent {
  id: string;
  tool: string;
  service: string;
  status: 'started' | 'completed' | 'failed';
  arguments?: Record<string, unknown>;
  output?: string | null;
  error?: string | null;
}

export interface AgenticPlanInput {
  documentPlan?: DocumentPlan;
  documentIntent?: boolean;
  query: string;
  user?: RetrievalUserContext;
  previousObservations?: AgenticToolObservation[];
  mcpTools?: McpAgentToolDefinition[];
}

export interface AgenticJudgeDecision {
  supplement?: string;
  rejectMcpEvidence?: boolean;
  sufficient: boolean;
  reason: string;
}

export interface AgenticSearchResult {
  vector: RetrievalCandidate[];
  bm25: RetrievalCandidate[];
  graph: RetrievalCandidate[];
  rounds: AgenticRoundTrace[];
  mcpEvidence: McpToolEvidence[];
}
