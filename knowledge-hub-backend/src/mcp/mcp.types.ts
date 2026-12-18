export interface McpToolDefinition {
  name: string;
  appOrigin?: string;
  _meta?: { ui?: { resourceUri?: string }; 'ui/resourceUri'?: string };
  description?: string;
  inputSchema?: Record<string, unknown>;
  serviceId?: string;
  serviceSlug?: string;
}

export interface McpCallContext {
  userId?: string | null;
  serviceId?: string | null;
  toolName?: string;
}

export interface McpAgentToolDefinition extends McpToolDefinition {
  alias: string;
  riskLevel: 'read_only';
  maxOutputChars: number;
  timeoutMs: number;
  maxCallsPerAsk: number;
  /** 自动从 MCP 工具描述和 Schema 建立的能力档案，仅用于选择，不参与执行授权。 */
  capabilityText?: string;
  semanticProfile?: { keywords: string[]; parameterNames: string[] };
  selectionScore?: number;
}
