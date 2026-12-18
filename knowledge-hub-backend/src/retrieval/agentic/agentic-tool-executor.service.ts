import { Injectable, Logger, Optional } from '@nestjs/common';
import { GraphRetrieverService } from '../graph-retriever.service';
import { HybridRetrieverService } from '../hybrid-retriever.service';
import type { RetrievalCandidate } from '../types/retrieval.types';
import { AgentSecurityService } from '../../security/agent-security.service';
import {
  AgenticSearchOptions,
  AgenticToolObservation,
  AgenticToolStep,
  McpToolEvidence,
} from './agentic.types';
import { McpAgentService } from '../../mcp/mcp-agent.service';
import { McpArgumentBinderService } from './mcp-argument-binder.service';
import type { McpArgumentBindingResult } from './mcp-argument-binder.service';

class McpInputRequiredError extends Error {
  constructor(readonly binding: McpArgumentBindingResult) {
    const missing = binding.missing.map((item) => item.name).join('、');
    const ambiguous = binding.ambiguous
      .map((item) => item.names.join('/'))
      .join('、');
    super(
      missing
        ? `调用 MCP 工具前需要补充参数：${missing}`
        : `调用 MCP 工具前需要确认参数：${ambiguous}`,
    );
  }
}

@Injectable()
export class AgenticToolExecutorService {
  private readonly logger = new Logger(AgenticToolExecutorService.name);

  constructor(
    private readonly hybridRetriever: HybridRetrieverService,
    private readonly graphRetriever: GraphRetrieverService,
    private readonly argumentBinder: McpArgumentBinderService,
    @Optional() private readonly mcpAgent?: McpAgentService,
    @Optional() private readonly security?: AgentSecurityService,
  ) {}

  async warmEmbedding(query: string) {
    const normalized = query.normalize('NFKC').trim();
    if (!normalized || (this.security && normalized.length > this.security.limits.maxQueryChars)) return;
    await this.hybridRetriever.warmEmbedding(normalized);
  }

  async execute(
    step: AgenticToolStep,
    round: number,
    options: AgenticSearchOptions,
  ): Promise<{
    vector: RetrievalCandidate[];
    bm25: RetrievalCandidate[];
    graph: RetrievalCandidate[];
    mcpEvidence: McpToolEvidence[];
    observation: AgenticToolObservation;
  }> {
    try {
      const validated = this.validateStep(step, options);
      const sent = Date.now();
      const operation = this.runTool(validated, options);
      const result = this.security
        ? await this.security.withTimeout(
            operation,
            this.security.limits.toolTimeoutMs,
            `Agent 检索工具 ${step.tool}`,
          )
        : await operation;
      const receiptMs = Math.max(0, Date.now()-sent);
      const candidates = [...result.vector, ...result.bm25, ...result.graph];

      return {
        ...result,
        observation: {receiptMs, ...this.observe(
          validated,
          round,
          candidates,
          result.mcpEvidence,
        )},
      };
    } catch (error) {
      let inputRequestId: string | undefined;
      // MCP 调用失败后统一回到补参表单：即使错误来自连接、服务端业务校验
      // 或输出安全策略，用户仍需要一个可编辑的参数快照来修正并重试。
      const inputBinding = error instanceof McpInputRequiredError
        ? error.binding
        : this.bindingForMcpFailure(error, step, options);
      const tool = options.mcpTools?.find((item) => item.alias === step.tool);
      if (
        inputBinding &&
        tool?.serviceId &&
        tool.serviceSlug &&
        options.onMcpInputRequired
      ) {
        const request = await options.onMcpInputRequired({
          originalQuery: options.originalQuery ?? step.query,
          serviceId: tool.serviceId,
          serviceSlug: tool.serviceSlug,
          toolName: tool.name,
          schema: tool.inputSchema ?? {},
          arguments: inputBinding.arguments,
          bindings: inputBinding.bindings,
          missing: inputBinding.missing,
          ambiguous: inputBinding.ambiguous,
        });
        inputRequestId = request?.requestId;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Agentic 工具执行失败，已降级为空结果：tool=${step.tool}, ${message}`,
      );

      return {
        vector: [],
        bm25: [],
        graph: [],
        mcpEvidence: [],
        observation: {
          round,
          tool: step.tool,
          query: step.query,
          reason: step.reason,
          subQuestion: step.subQuestion ?? null,
          expectedEvidence: step.expectedEvidence ?? null,
          dependsOn: step.dependsOn ?? null,
          hitCount: 0,
          topDocuments: [],
          topSnippet: null,
          error: message,
          source: step.kind ?? 'internal',
          inputRequestId,
          ...(step.kind === 'mcp' ? { arguments: step.arguments ?? {} } : {}),
          output: null,
        },
      };
    }
  }

  private validateStep(
    step: AgenticToolStep,
    options: AgenticSearchOptions,
  ): AgenticToolStep {
    const isInternal = [
      'graph_search',
      'semantic_search',
      'keyword_search',
    ].includes(step.tool);
    const mcpTool = options.mcpTools?.find((tool) => tool.alias === step.tool);
    if (!isInternal && !mcpTool)
      throw new Error(`未授权的 Agent 工具：${String(step.tool)}`);
    const query = String(step.query ?? '')
      .normalize('NFKC')
      .trim();
    if (!query) throw new Error('Agent 工具 query 不能为空');
    if (this.security && query.length > this.security.limits.maxQueryChars) {
      throw new Error('Agent 工具 query 超过安全长度限制');
    }
    if (
      mcpTool &&
      (!step.arguments ||
        typeof step.arguments !== 'object' ||
        Array.isArray(step.arguments))
    ) {
      throw new Error('MCP 工具 arguments 必须是对象');
    }
    return {
      ...step,
      query,
      kind: mcpTool ? 'mcp' : 'internal',
      ...(mcpTool
        ? {
            ...this.bindArguments(
              step.arguments ?? {},
              options.originalQuery ?? query,
              mcpTool.inputSchema,
            ),
          }
        : {}),
    };
  }

  private bindArguments(
    argumentsValue: Record<string, unknown>,
    query: string,
    schema?: Record<string, unknown>,
  ) {
    const binding = this.argumentBinder.bind(query, argumentsValue, schema);
    if (binding.invalid.length) {
      throw new Error(
        `MCP 工具参数类型不匹配：${binding.invalid
          .map((item) => `${item.name} 应为 ${item.expected}`)
          .join('；')}`,
      );
    }
    if (binding.ambiguous.length) {
      throw new McpInputRequiredError(binding);
    }
    if (binding.missing.length) {
      throw new McpInputRequiredError(binding);
    }
    return {
      arguments: binding.arguments,
      argumentBindings: binding.bindings,
    };
  }

  private bindingForMcpParameterFailure(
    error: unknown,
    step: AgenticToolStep,
    options: AgenticSearchOptions,
  ): McpArgumentBindingResult | null {
    const tool = options.mcpTools?.find((item) => item.alias === step.tool);
    const message = error instanceof Error ? error.message : String(error);
    if (
      !tool ||
      !/(?:参数异常|参数.*(?:缺失|格式|非法|无效|不正确|必须))/u.test(message)
    ) {
      return null;
    }

    const binding = this.argumentBinder.bind(
      options.originalQuery ?? step.query,
      step.arguments ?? {},
      tool.inputSchema,
    );
    const properties = (
      tool.inputSchema?.properties ?? {}
    ) as Record<string, { description?: string; title?: string }>;
    const normalizedMessage = message.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const failedFields = Object.keys(properties)
      .filter((name) => normalizedMessage.includes(name.toLowerCase()))
      .map((name) => ({
        name,
        description: properties[name].description ?? properties[name].title,
      }));
    const missing = new Map(binding.missing.map((item) => [item.name, item]));
    failedFields.forEach((item) => missing.set(item.name, item));

    return {
      ...binding,
      missing: [...missing.values()],
    };
  }

  private bindingForMcpFailure(
    error: unknown,
    step: AgenticToolStep,
    options: AgenticSearchOptions,
  ): McpArgumentBindingResult | null {
    const tool = options.mcpTools?.find((item) => item.alias === step.tool);
    if (!tool) return null;

    const parameterBinding = this.bindingForMcpParameterFailure(
      error,
      step,
      options,
    );
    if (parameterBinding) return parameterBinding;

    return this.argumentBinder.bind(
      options.originalQuery ?? step.query,
      step.arguments ?? {},
      tool.inputSchema,
    );
  }

  private async runTool(step: AgenticToolStep, options: AgenticSearchOptions) {
    const mcpTool = options.mcpTools?.find((tool) => tool.alias === step.tool);
    if (mcpTool) {
      if (!this.mcpAgent) throw new Error('MCP Agent 未加载');
      const safe = await this.mcpAgent.call(
        mcpTool,
        step.arguments ?? {},
        options.user,
      );
      // 部分 MCP 服务将入参校验失败编码为正常工具输出，而不是 HTTP/调用异常。
      // 将这类结果提升为错误，才能复用补参逻辑并让用户修正对应字段。
      if (this.isMcpParameterFailure(safe.content)) {
        throw new Error(safe.content);
      }
      if (safe.discarded)
        throw new Error(
          `MCP 工具输出风险过高，已隔离：${safe.inspection.signals.join(', ')}`,
        );
      if (safe.app && !options.abortSignal?.aborted) options.onApp?.(safe.app);
      return {
        vector: [],
        bm25: [],
        graph: [],
        mcpEvidence: safe.content
          ? [
              {
                alias: mcpTool.alias,
                service: mcpTool.serviceSlug ?? '',
                tool: mcpTool.name,
                content: safe.content,
                displayOutput: safe.displayContent,
                truncated: safe.truncated,
              },
            ]
          : [],
      };
    }
    if (step.tool === 'graph_search') {
      const graph = await this.graphRetriever.retrieve(step.query, {
        topK: options.graphRecallK ?? options.recallK,
        user: options.user,
        documentIds: options.documentIds,
      });

      return { vector: [], bm25: [], graph, mcpEvidence: [] };
    }

    if (step.tool === 'semantic_search') {
      const vector = await this.hybridRetriever.retrieveSemantic(step.query, {
        topK: options.vectorRecallK ?? options.recallK,
        user: options.user,
        documentIds: options.documentIds,
      });

      return { vector, bm25: [], graph: [], mcpEvidence: [] };
    }

    const bm25 = await this.hybridRetriever.retrieveKeyword(step.query, {
      topK: options.bm25RecallK ?? options.recallK,
      user: options.user,
      documentIds: options.documentIds,
    });

    return { vector: [], bm25, graph: [], mcpEvidence: [] };
  }

  private isMcpParameterFailure(content: string | null | undefined) {
    return (
      typeof content === 'string' &&
      /(?:参数异常|参数.*(?:缺失|格式|非法|无效|不正确|必须))/u.test(content)
    );
  }

  private observe(
    step: AgenticToolStep,
    round: number,
    candidates: RetrievalCandidate[],
    mcpEvidence: McpToolEvidence[],
  ): AgenticToolObservation {
    const topDocuments = [
      ...new Set(
        candidates
          .map((candidate) => candidate.documentTitle ?? candidate.documentId)
          .filter(Boolean),
      ),
    ].slice(0, 5);
    const topSnippet =
      mcpEvidence[0]?.content.slice(0, 200) ??
      candidates
        .find((candidate) => candidate.content.trim())
        ?.content.trim()
        .slice(0, 200) ??
      null;

    return {
      round,
      tool: step.tool,
      query: step.query,
      reason: step.reason,
      subQuestion: step.subQuestion ?? null,
      expectedEvidence: step.expectedEvidence ?? null,
      dependsOn: step.dependsOn ?? null,
      hitCount: candidates.length,
      topDocuments,
      topSnippet,
      error: null,
      source: step.kind ?? 'internal',
      mcpService: mcpEvidence[0]?.service ?? null,
      truncated: mcpEvidence[0]?.truncated ?? false,
      argumentBindings: step.argumentBindings,
      ...(step.kind === 'mcp' ? { arguments: step.arguments ?? {} } : {}),
      output: mcpEvidence[0]?.displayOutput ?? null,
    };
  }
}
