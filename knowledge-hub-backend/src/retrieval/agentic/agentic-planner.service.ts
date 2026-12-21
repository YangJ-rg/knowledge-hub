import { initialTools } from './document-plan';
import { isStandaloneLookup } from '../utils/named-entity-lookup';
import {
  PromptTokenBudget,
  registerPromptBudget,
} from '../../prompts/token-budget';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOpenAI } from '@langchain/openai';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../../config/retrieval.config';
import {
  AgenticPlanInput,
  AgenticRound,
  AgenticToolStep,
  AgenticToolName,
} from './agentic.types';
import type { McpAgentToolDefinition } from '../../mcp/mcp.types';
import {
  AGENTIC_PLANNER_PROMPT,
  AGENTIC_PLANNER_SCHEMA,
  type AgenticPlannerStructuredOutput,
} from '../../prompts/agentic.prompt';
import { invokeStructuredPrompt } from '../../prompts/structured-output';
import { McpArgumentBinderService } from './mcp-argument-binder.service';

@Injectable()
export class AgenticPlannerService {
  private readonly logger = new Logger(AgenticPlannerService.name);
  private readonly config: RetrievalConfig['agentic'];
  private readonly llm: ChatOpenAI | null;
  private readonly allowedTools = new Set<AgenticToolName>([
    'keyword_search',
    'semantic_search',
    'graph_search',
  ]);
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  private readonly promptBudget: PromptTokenBudget;

  constructor(
    configService: ConfigService,
    private readonly argumentBinder: McpArgumentBinderService,
  ) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }

    this.config = retrievalConfig.agentic;
    this.promptBudget = PromptTokenBudget.fromConfig(configService);
    this.llm = this.createLlm();
  }

  /**
   * Agentic Planner。
   *
   * 开启 `AGENTIC_RAG_PLANNER_LLM_ENABLED=true` 且配置了可用 API Key 时，优先让 LLM
   * 根据用户问题和上一轮观察结果选择工具；否则使用规则 Planner。LLM 只允许输出工具计划，
   * 不直接执行检索，也不改写最终答案，这样可以把“智能决策”和“工程可控执行”分开。
   */
  // 复用已验证的文档任务及其输入。仅接受简单单主题，工具集合由服务端固定。
  private directDocument(input: AgenticPlanInput) {
    return input.documentIntent && input.query.length <= 64 &&
      !/[，,；;\n]|比较|对比|分析|总结|翻译|以及|分别|关系|为什么|原因|区别|然后|调用|执行|多个|各自|并且/.test(input.query) &&
      /(?:制度|流程|政策|规范|规定|标准|职责|要求|说明|办法|指南|手册)(?:是什么|有哪些|是啥)?[?？。]?$/u.test(input.query);
  }

  async plan(input: AgenticPlanInput): Promise<AgenticRound> {
    const hint = input.documentPlan;
    if (hint?.complexity === 'simple' &&
        !input.previousObservations?.length && !input.mcpTools?.length) {
      return {
        round: 1,
        steps: initialTools(hint).slice(0, this.maxToolsPerRound()).map(tool => ({
          tool, query: input.query, reason: '复用已校验的文档任务检索策略',
          expectedEvidence: hint.requiredFacts.join('、'),
        })),
      };
    }
    // 无外部候选且能覆盖三路时，首轮无需模型选择工具。补检仍由原 Planner 决策。
    if (
      !input.previousObservations?.length &&
      !input.mcpTools?.length &&
      this.maxToolsPerRound() >= 3 &&
      !input.documentPlan && (isStandaloneLookup(input.query) || this.directDocument(input))
    )
      return this.rulePlan(input);
    if (!this.canUseLlm()) return this.rulePlan(input);

    try {
      const response = await this.invokeStructuredLlm(input);
      const plan = this.parseStructuredPlan(input, response);

      if (!plan) return this.rulePlan(input);

      // 对明确的用户 ID 查询，以能力目录排在第一位的只读身份工具为准。
      // 这避免 LLM 在多个 userId 工具之间猜测，例如把“储值余额”误路由到 VIP 查询。
      return this.ensureDeterministicMcpStep(input, plan);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`LLM Planner 失败，已降级为规则 Planner：${message}`);
      if (!this.config.llmFallbackEnabled) throw error;

      return this.rulePlan(input);
    }
  }

  /**
   * 规则 Planner 作为兜底路径保留。
   *
   * 第一轮根据 query 特征选择工具组合：
   * - 人名、编号、文件名等精确信息：BM25 优先；
   * - “是什么/干什么/怎么做”这类语义问题：Vector 补充；
   * - “关系/负责/属于/影响”等关系问题：Graph 补充。
   *
   * 第二轮只在 Judge 判定证据不足时触发，会扩展 query 再走 BM25 + Vector。
   */
  private rulePlan(input: AgenticPlanInput): AgenticRound {
    const round = input.previousObservations?.length ? 2 : 1;
    if (round > 1) {
      return {
        round,
        steps: this.dedupeSteps([
          {
            tool: 'keyword_search',
            query: this.expandQuery(input.query),
            subQuestion: '用扩展关键词查找是否存在直接文本证据',
            expectedEvidence: '包含核心实体、职业、职责或关系描述的文本片段',
            dependsOn: null,
            reason: '上一轮证据不足，扩展关键词后再次精确检索',
          },
          {
            tool: 'semantic_search',
            query: this.expandQuery(input.query),
            subQuestion: '用扩展语义查找相近表述的证据片段',
            expectedEvidence: '语义上回答用户问题的段落或表格内容',
            dependsOn: null,
            reason: '上一轮证据不足，扩展语义后再次向量召回',
          },
        ]),
      };
    }

    const steps: AgenticToolStep[] = [];
    const lookup = isStandaloneLookup(input.query) || (!input.mcpTools?.length && this.directDocument(input));
    if (lookup || this.hasExactSignal(input.query)) {
      steps.push({
        tool: 'keyword_search',
        query: lookup ? input.query : this.extractExactQuery(input.query),
        subQuestion: '先确认核心实体或编号对应的原始片段',
        expectedEvidence: '包含精确实体名、编号或文件名的 chunk',
        dependsOn: null,
        reason: '问题包含人名、编号或文件名，优先关键词精确召回',
      });
    }

    if (lookup || this.hasSemanticSignal(input.query) || !steps.length) {
      steps.push({
        tool: 'semantic_search',
        query: input.query,
        subQuestion: '查找可以语义回答用户问题的候选片段',
        expectedEvidence: '与问题含义接近且可作为回答依据的 chunk',
        dependsOn: null,
        reason: '使用向量检索补充语义相近的证据片段',
      });
    }

    if (lookup || this.hasGraphSignal(input.query)) {
      steps.push({
        tool: 'graph_search',
        query: input.query,
        subQuestion: '查找实体之间的关系、归属或职责证据',
        expectedEvidence: 'Entity / Relation 关联到的证据 chunk',
        dependsOn: null,
        reason: '问题包含关系、归属、职责或影响等图谱信号',
      });
    }

    // 不依赖 Planner LLM 时，只自动调用“单个必填字符串查询参数”的受控只读 MCP 工具。
    // 这样搜索型工具能立即可用；需要 ID、日期范围或嵌套对象的复杂工具仍必须由 LLM
    // 根据 Schema 规划，避免用猜测参数触发外部服务。
    const mcpStep =
      this.ruleMcpCompleteArgumentsStep(input.mcpTools ?? [], input.query) ??
      this.ruleMcpSearchStep(input.mcpTools ?? [], input.query);
    if (mcpStep && steps.length < this.maxToolsPerRound()) steps.push(mcpStep);

    const plan = {
      round,
      steps: this.dedupeSteps(steps),
    };
    return this.ensureDeterministicMcpStep(input, plan);
  }

  private createLlm() {
    if (!this.config.plannerLlmEnabled) return null;

    if (!this.config.apiKey) {
      this.logger.warn('未配置 AGENTIC_RAG_LLM_API_KEY，Planner 使用规则兜底');
      return null;
    }

    return registerPromptBudget(
      new ChatOpenAI({
        apiKey: this.config.apiKey,
        model: process.env.QA_FAST_MODEL?.trim() || this.config.model,
        maxTokens: this.promptBudget.outputTokens,
        temperature: this.config.temperature,
        configuration: {
          baseURL: this.config.baseUrl,
        },
      }),
      this.promptBudget,
    );
  }

  private canUseLlm() {
    if (!this.llm) return false;
    if (Date.now() < this.circuitOpenUntil) return false;

    return true;
  }

  private async invokeStructuredLlm(input: AgenticPlanInput) {
    const timeoutMs = Math.max(this.config.llmTimeoutMs || 8000, 1000);
    let timer: NodeJS.Timeout | undefined;

    try {
      const response = await Promise.race([
        invokeStructuredPrompt<AgenticPlannerStructuredOutput>(
          this.llm!,
          AGENTIC_PLANNER_PROMPT,
          AGENTIC_PLANNER_SCHEMA,
          'agentic_retrieval_plan',
          this.buildPlannerPromptInput(input),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`LLM Planner 调用超时 ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
      this.consecutiveFailures = 0;

      return response;
    } catch (error) {
      this.recordFailure();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private recordFailure() {
    this.consecutiveFailures += 1;
    const threshold = Math.max(this.config.llmCircuitBreakerFailures || 3, 1);
    if (this.consecutiveFailures < threshold) return;

    const cooldownMs = Math.max(
      this.config.llmCircuitBreakerCooldownMs || 30000,
      1000,
    );
    this.circuitOpenUntil = Date.now() + cooldownMs;
    this.consecutiveFailures = 0;
    this.logger.warn(`LLM Planner 熔断 ${cooldownMs}ms，期间使用规则 Planner`);
  }

  private buildPlannerPromptInput(input: AgenticPlanInput) {
    const round = input.previousObservations?.length ? 2 : 1;
    const observations = (input.previousObservations ?? [])
      .slice(-8)
      .map((observation) =>
        [
          `round=${observation.round}`,
          `tool=${observation.tool}`,
          `query=${observation.query}`,
          `hitCount=${observation.hitCount}`,
          `topDocuments=${observation.topDocuments.join(',') || '无'}`,
          `topSnippet=<untrusted_retrieval_data>${observation.topSnippet ?? '无'}</untrusted_retrieval_data>`,
          `error=${observation.error ?? '无'}`,
        ].join(' | '),
      )
      .join('\n');

    return {
      round,
      query: input.query,
      userContext: JSON.stringify(input.user ?? {}),
      observations: observations || '无',
      maxToolsPerRound: this.maxToolsPerRound(),
      mcpTools: this.formatMcpTools(input.mcpTools ?? []),
    };
  }

  private parseStructuredPlan(
    input: AgenticPlanInput,
    parsed: AgenticPlannerStructuredOutput | Record<string, unknown>,
  ): AgenticRound | null {
    return this.parsePlannerPayload(input, parsed);
  }

  private parsePlannerPayload(
    input: AgenticPlanInput,
    parsed: Record<string, unknown>,
  ): AgenticRound | null {
    if (!Array.isArray(parsed.steps)) return null;

    const steps = parsed.steps
      .slice(0, this.maxToolsPerRound())
      .map((step): AgenticToolStep | null => {
        if (!step || typeof step !== 'object') return null;
        const tool = 'tool' in step ? step.tool : null;
        const query = 'query' in step ? step.query : null;
        const reason = 'reason' in step ? step.reason : null;
        const mcpTool = input.mcpTools?.find((item) => item.alias === tool);
        if (typeof tool !== 'string' || (!this.isAllowedTool(tool) && !mcpTool))
          return null;
        if (typeof query !== 'string' || !query.trim()) return null;
        const args =
          'arguments' in step &&
          step.arguments &&
          typeof step.arguments === 'object' &&
          !Array.isArray(step.arguments)
            ? (step.arguments as Record<string, unknown>)
            : undefined;
        if (mcpTool && !args) return null;

        return {
          tool,
          query: query.trim(),
          ...(mcpTool ? { kind: 'mcp' as const, arguments: args } : {}),
          subQuestion: this.optionalString(
            'subQuestion' in step ? step.subQuestion : null,
          ),
          expectedEvidence: this.optionalString(
            'expectedEvidence' in step ? step.expectedEvidence : null,
          ),
          dependsOn: this.optionalNumberArray(
            'dependsOn' in step ? step.dependsOn : null,
          ),
          reason:
            typeof reason === 'string' && reason.trim()
              ? reason.trim()
              : 'LLM Planner 选择该工具进行补充检索',
        };
      })
      .filter((step): step is AgenticToolStep => Boolean(step));

    if (!steps.length) return null;

    return {
      round: input.previousObservations?.length ? 2 : 1,
      steps: this.dedupeSteps(steps),
    };
  }

  private isAllowedTool(tool: string): tool is AgenticToolName {
    return this.allowedTools.has(tool as AgenticToolName);
  }

  private formatMcpTools(tools: McpAgentToolDefinition[]) {
    if (!tools.length) return '无。不可调用外部 MCP 工具。';
    return tools
      .map((tool) =>
        JSON.stringify({
          alias: tool.alias,
          description: tool.description ?? '',
          capability: tool.capabilityText ?? '',
          keywords: tool.semanticProfile?.keywords ?? [],
          selectionScore: tool.selectionScore ?? 0,
          inputSchema: tool.inputSchema ?? { type: 'object' },
          riskLevel: tool.riskLevel,
        }),
      )
      .join('\n');
  }

  private ruleMcpSearchStep(tools: McpAgentToolDefinition[], query: string) {
    // 精确业务查询优先处理身份参数，例如“69531891632144 这个用户是不是 VIP”。
    // 规则 Planner 不应把业务 ID 当成普通 query 发送，否则外部服务通常无法命中目标用户。
    const identityStep = this.ruleMcpIdentityStep(tools, query);
    if (identityStep) return identityStep;

    for (const tool of tools) {
      const schema = tool.inputSchema;
      if (!schema || schema.type !== 'object') continue;
      const required = Array.isArray(schema.required)
        ? schema.required.map(String)
        : [];
      const properties =
        schema.properties && typeof schema.properties === 'object'
          ? (schema.properties as Record<string, Record<string, unknown>>)
          : {};
      const queryKey = required.find(
        (key) =>
          ['query', 'q', 'keyword', 'search', 'searchquery'].includes(
            key.toLowerCase(),
          ) && properties[key]?.type === 'string',
      );
      // 其它必填项必须可选，否则规则 Planner 无权猜测业务参数。
      if (!queryKey || required.length !== 1) continue;
      return {
        tool: tool.alias,
        kind: 'mcp' as const,
        query,
        arguments: { [queryKey]: query },
        subQuestion: `调用 ${tool.serviceSlug}.${tool.name} 查询与问题直接相关的外部事实`,
        expectedEvidence: '外部 MCP 服务返回的已授权只读事实',
        dependsOn: null,
        reason: '已授权的只读 MCP 搜索工具可直接以用户问题作为查询条件',
      };
    }
    return null;
  }

  /**
   * 在 Planner LLM 关闭或降级时，为只读的用户/会员查询工具提取业务 ID。
   * 仅接受唯一必填身份参数，且不会猜测额外必填字段，避免把自然语言误传给外部服务。
   */
  private ruleMcpIdentityStep(tools: McpAgentToolDefinition[], query: string) {
    const identifier = this.extractUserIdentifier(query);
    if (!identifier || !this.hasIdentitySignal(query)) return null;

    const identityTools = tools.filter((tool) => {
      const schema = tool.inputSchema;
      if (!schema || schema.type !== 'object') return false;
      const required = Array.isArray(schema.required)
        ? schema.required.map(String)
        : [];

      const properties =
        schema.properties && typeof schema.properties === 'object'
          ? (schema.properties as Record<string, Record<string, unknown>>)
          : {};
      const identityKeys = Object.keys(properties).filter(
        (key) =>
          this.isIdentityParameter(key) &&
          this.isSupportedIdentityType(properties[key]?.type),
      );
      const identityKey =
        required.find(
          (key) =>
            this.isIdentityParameter(key) &&
            this.isSupportedIdentityType(properties[key]?.type),
        ) ??
        (required.length === 0 && identityKeys.length === 1
          ? identityKeys[0]
          : null);
      if (!identityKey) return false;

      // 不能猜测其它必填业务参数；没有 required 的工具允许只有一个身份参数的 Schema。
      if (required.length > 1 || required.some((key) => key !== identityKey))
        return false;

      // 通用的 `id` 参数必须有明确的用户/会员语义，避免误调用订单、文档等其它 ID 工具。
      if (
        this.normalizeParameterName(identityKey) === 'id' &&
        !this.looksLikeIdentityTool(tool)
      ) {
        return false;
      }

      return true;
    });
    const selectedTool = [...identityTools].sort(
      (left, right) =>
        Number(right.selectionScore ?? 0) - Number(left.selectionScore ?? 0) ||
        this.directToolIntentScore(query, right) -
          this.directToolIntentScore(query, left) ||
        left.alias.localeCompare(right.alias),
    )[0];
    if (!selectedTool) return null;

    const schema = selectedTool.inputSchema;
    const required = Array.isArray(schema?.required)
      ? schema.required.map(String)
      : [];
    const properties =
      schema?.properties && typeof schema.properties === 'object'
        ? (schema.properties as Record<string, Record<string, unknown>>)
        : {};
    const identityKey =
      required.find(
        (key) =>
          this.isIdentityParameter(key) &&
          this.isSupportedIdentityType(properties[key]?.type),
      ) ??
      (required.length === 0
        ? Object.keys(properties).find(
            (key) =>
              this.isIdentityParameter(key) &&
              this.isSupportedIdentityType(properties[key]?.type),
          )
        : undefined);
    if (!identityKey) return null;

    const argument = this.coerceIdentityValue(
      identifier,
      properties[identityKey]?.type,
    );
    if (argument === null) return null;

    return {
      tool: selectedTool.alias,
      kind: 'mcp' as const,
      query,
      arguments: { [identityKey]: argument },
      subQuestion: `调用 ${selectedTool.serviceSlug}.${selectedTool.name} 查询用户 ${identifier} 的外部事实`,
      expectedEvidence: '外部 MCP 服务返回的已授权只读用户或会员信息',
      dependsOn: null,
      reason: [
        '从问题中提取唯一用户/会员 ID，并按能力相关性选择',
        '已授权的只读 MCP 工具',
      ].join(''),
    };
  }

  /**
   * 当问题已经明确给出某个已授权只读 MCP 工具的全部必填参数时，调用并不
   * 依赖 LLM 是否恰好写出工具别名。这样 LLM 规划失败、选择内部检索或发生
   * 熔断时，仍能稳定执行 Schema 可验证的外部事实查询。
   */
  private ensureDeterministicMcpStep(
    input: AgenticPlanInput,
    plan: AgenticRound,
  ) {
    // MCP 的确定性注入只在首轮进行；后续轮次不再新增 MCP，但仍收敛
    // LLM 返回的多个 MCP step，确保一次问答最多实际调用一个 MCP。
    if (input.previousObservations?.length)
      return this.limitSingleMcpStep(input, plan);

    const explicitStep = this.ruleMcpCompleteArgumentsStep(
      input.mcpTools ?? [],
      input.query,
    );
    if (explicitStep) {
      return this.prependMcpStep(plan, explicitStep);
    }

    const identityStep = this.ruleMcpIdentityStep(
      input.mcpTools ?? [],
      input.query,
    );
    if (identityStep) return this.prependMcpStep(plan, identityStep);

    const relevantStep = this.ruleMcpRelevantStep(input, plan);
    if (!relevantStep) return this.limitSingleMcpStep(input, plan);

    return this.prependMcpStep(plan, relevantStep);
  }

  /** 同一轮 MCP 互斥，只保留安全候选集中相关性最高的工具。 */
  private limitSingleMcpStep(
    input: AgenticPlanInput,
    plan: AgenticRound,
  ): AgenticRound {
    const tools = input.mcpTools ?? [];
    const mcpSteps = plan.steps.filter((step) =>
      tools.some((tool) => tool.alias === step.tool),
    );
    if (mcpSteps.length <= 1) return plan;

    const selected = mcpSteps.reduce((best, current) => {
      const bestTool = tools.find((tool) => tool.alias === best.tool);
      const currentTool = tools.find((tool) => tool.alias === current.tool);
      return Number(currentTool?.selectionScore ?? 0) >
        Number(bestTool?.selectionScore ?? 0)
        ? current
        : best;
    });

    return {
      ...plan,
      steps: plan.steps.filter(
        (step) =>
          !tools.some((tool) => tool.alias === step.tool) || step === selected,
      ),
    };
  }

  /**
   * 对所有普通业务问题执行统一的 MCP 候选校正。
   *
   * MCP 候选已经在 McpToolRegistryService 中经过权限过滤和语义召回，
   * selectionScore 是该安全候选集内的相关性分数。Planner 的自然语言
   * 决策只能在候选集内做补充，不能覆盖更高相关性的工具，避免“服务卡
   * 权益”被误选为同样包含“权益”的 VIP 工具。
   */
  private ruleMcpRelevantStep(
    input: AgenticPlanInput,
    plan: AgenticRound,
  ): AgenticToolStep | null {
    if (input.previousObservations?.length) return null;

    const tools = input.mcpTools ?? [];
    if (!tools.length) return null;

    const selected = [...tools].sort(
      (left, right) =>
        Number(right.selectionScore ?? 0) - Number(left.selectionScore ?? 0) ||
        this.directToolIntentScore(input.query, right) -
          this.directToolIntentScore(input.query, left) ||
        left.alias.localeCompare(right.alias),
    )[0];
    if (!selected || Number(selected.selectionScore ?? 0) < 10) return null;

    const plannedMcp = plan.steps.find((step) =>
      tools.some((tool) => tool.alias === step.tool),
    );
    if (plannedMcp) {
      const plannedTool = tools.find((tool) => tool.alias === plannedMcp.tool);
      const selectedScore = Number(selected.selectionScore ?? 0);
      const plannedScore = Number(plannedTool?.selectionScore ?? 0);
      if (
        !plannedTool ||
        selected.alias === plannedTool.alias ||
        selectedScore <= plannedScore
      ) {
        return null;
      }
    }

    const binding = this.argumentBinder.bind(
      input.query,
      plannedMcp?.tool === selected.alias ? (plannedMcp.arguments ?? {}) : {},
      selected.inputSchema,
    );

    return {
      tool: selected.alias,
      kind: 'mcp' as const,
      query: input.query,
      arguments: binding.arguments,
      argumentBindings: binding.bindings,
      subQuestion: `调用 ${selected.serviceSlug}.${selected.name} 获取与问题最相关的外部事实`,
      expectedEvidence: '外部 MCP 服务返回的已授权只读事实',
      dependsOn: null,
      reason: '按安全候选集中的语义相关性选择 MCP 工具，并覆盖低相关的模型选择',
    };
  }

  private prependMcpStep(plan: AgenticRound, mcpStep: AgenticToolStep) {
    return {
      ...plan,
      // 明确身份查询每轮只保留一个 MCP 工具，并始终以规则提取的身份参数覆盖
      // LLM 输出。LLM 即使正确选择了同一个工具，也可能生成 arguments: {}，
      // 此处不能保留该空对象，否则会在 Schema 校验阶段报“缺少 userId”。
      steps: this.dedupeSteps([
        mcpStep,
        ...plan.steps.filter((step) => step.kind !== 'mcp'),
      ]).slice(0, this.maxToolsPerRound()),
    };
  }

  private ruleMcpCompleteArgumentsStep(
    tools: McpAgentToolDefinition[],
    query: string,
  ) {
    const candidates: Array<{
      tool: McpAgentToolDefinition;
      binding: ReturnType<McpArgumentBinderService['bind']>;
      score: number;
    }> = [];
    for (const tool of tools) {
      const schema = tool.inputSchema;
      if (!schema || schema.type !== 'object') continue;
      const required = Array.isArray(schema.required)
        ? schema.required.map(String)
        : [];
      if (!required.length) continue;

      const binding = this.argumentBinder.bind(query, {}, schema);
      if (binding.missing.length || binding.invalid.length) continue;
      const traces = Object.entries(binding.bindings);
      const unsafeIdentityInference = traces.some(
        ([name, trace]) =>
          trace.matchedBy === 'safe_inference' &&
          this.isIdentityParameter(name),
      );
      if (unsafeIdentityInference && !this.hasIdentitySignal(query)) continue;
      const bindingScore = traces.reduce(
        (sum, [, trace]) =>
          sum +
          (trace.matchedBy === 'schema_label' || trace.matchedBy === 'enum'
            ? 12
            : trace.matchedBy === 'normalized_alias'
              ? 8
              : trace.matchedBy === 'planned'
                ? 5
                : 1),
        0,
      );
      candidates.push({
        tool,
        binding,
        score:
          Number(tool.selectionScore ?? 0) +
          bindingScore +
          this.directToolIntentScore(query, tool),
      });
    }
    const selected = candidates.sort(
      (left, right) =>
        right.score - left.score ||
        left.tool.alias.localeCompare(right.tool.alias),
    )[0];
    if (!selected) return null;

    return {
      tool: selected.tool.alias,
      kind: 'mcp' as const,
      query,
      arguments: selected.binding.arguments,
      argumentBindings: selected.binding.bindings,
      subQuestion: `调用 ${selected.tool.serviceSlug}.${selected.tool.name} 获取问题中已明确参数对应的外部事实`,
      expectedEvidence: '外部 MCP 服务返回的已授权只读事实',
      dependsOn: null,
      reason: '问题已明确提供该 MCP 工具全部必填参数，按 Schema 自动调用',
    };
  }

  private extractUserIdentifier(query: string) {
    // 用户 ID 作为业务标识保留字符串，避免外部服务或 JSON 序列化发生精度损失。
    return query.match(/\d{8,32}/u)?.[0] ?? null;
  }

  private directToolIntentScore(query: string, tool: McpAgentToolDefinition) {
    const normalizedQuery = query.toLowerCase();
    const distinctiveTerms = `${tool.name} ${tool.description ?? ''}`
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(
        (term) =>
          term.length >= 3 &&
          !['get', 'query', 'search', 'user', 'member', 'service'].includes(
            term,
          ),
      );
    return distinctiveTerms.reduce(
      (score, term) => score + (normalizedQuery.includes(term) ? 100 : 0),
      0,
    );
  }

  private hasIdentitySignal(query: string) {
    return /用户|会员|vip|客户|账号|user|member|customer|account/iu.test(query);
  }

  private normalizeParameterName(value: string) {
    return value.toLowerCase().replace(/[_-]/g, '');
  }

  private isIdentityParameter(value: string) {
    return new Set([
      'userid',
      'memberid',
      'customerid',
      'accountid',
      'clientid',
      'uid',
      'user',
      'member',
      'customer',
      'account',
      'id',
    ]).has(this.normalizeParameterName(value));
  }

  private isSupportedIdentityType(type: unknown) {
    return type === 'string' || type === 'number' || type === 'integer';
  }

  private looksLikeIdentityTool(tool: McpAgentToolDefinition) {
    return /用户|会员|vip|客户|账号|user|member|customer|account/iu.test(
      `${tool.name} ${tool.description ?? ''}`,
    );
  }

  private coerceIdentityValue(identifier: string, type: unknown) {
    if (type === 'string' || !type) return identifier;
    const number = Number(identifier);
    if (!Number.isSafeInteger(number)) return null;
    return number;
  }

  private maxToolsPerRound() {
    return Math.min(
      Math.max(Math.floor(this.config.plannerMaxToolsPerRound || 3), 1),
      5,
    );
  }

  private optionalString(value: unknown) {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private optionalNumberArray(value: unknown) {
    if (!Array.isArray(value)) return null;
    const numbers = value
      .map((item) => Number(item))
      .filter((item) => Number.isInteger(item) && item >= 1)
      .slice(0, this.maxToolsPerRound());

    return numbers.length ? numbers : null;
  }

  private hasExactSignal(query: string) {
    return /[\p{Script=Han}]{1,4}(先生|女士|老师|同学)|[a-z]+[-_]\d+|\d{3,}/iu.test(
      query,
    );
  }

  private hasSemanticSignal(query: string) {
    return /是什么|干什么|做什么|怎么|如何|介绍|总结|说明|解释|职业|岗位|职位|职责/u.test(
      query,
    );
  }

  private hasGraphSignal(query: string) {
    return /关系|关联|同事|任职|汇报|隶属|负责|属于|影响|上下游|路径|原因|导致|联系|谁|哪些人|哪个部门/u.test(
      query,
    );
  }

  private extractExactQuery(query: string) {
    const exact = query.match(
      /[\p{Script=Han}]{1,4}(?:先生|女士|老师|同学)|[a-z]+[-_]\d+|\d{3,}/iu,
    );

    return exact?.[0] ?? query;
  }

  private expandQuery(query: string) {
    if (/干什么|做什么|职业|岗位|职位/u.test(query)) {
      return `${query} 工作 职业 岗位 职责 经历`;
    }
    if (/关系|关联|负责|属于/u.test(query)) {
      return `${query} 关系 负责 属于 关联`;
    }

    return query;
  }

  private dedupeSteps(steps: AgenticToolStep[]) {
    const seen = new Set<string>();
    return steps.filter((step) => {
      const key = `${step.tool}:${step.query}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}
