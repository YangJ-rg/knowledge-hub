import { checkDocument, checkMcp, distinctEvidence } from './evidence-check';
import type { DocumentPlan } from './document-plan';
import {
  isStandaloneLookup,
  namedEntitySubject,
} from '../utils/named-entity-lookup';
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
import type { RetrievalCandidate } from '../types/retrieval.types';
import type {
  AgenticJudgeDecision,
  McpToolEvidence,
  AgenticToolObservation,
} from './agentic.types';
import {
  AGENTIC_JUDGE_PROMPT,
  AGENTIC_JUDGE_SCHEMA,
  type AgenticJudgeStructuredOutput,
} from '../../prompts/agentic.prompt';
import { invokeStructuredPrompt } from '../../prompts/structured-output';

@Injectable()
export class AgenticJudgeService {
  private readonly logger = new Logger(AgenticJudgeService.name);
  private readonly config: RetrievalConfig['agentic'];
  private readonly llm: ChatOpenAI | null;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  private readonly promptBudget: PromptTokenBudget;

  constructor(configService: ConfigService) {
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
   * 判断“是否还需要继续检索”。
   *
   * 明确命中或缺失时在本地决策，存在歧义时复用已有语义裁判。
   * 只对已核实无效的外部结果发出排除标记，内部排序仍由 RRF 和重排器负责。
   */
  async judge(args: {
    query: string;
    topK: number;
    candidates: RetrievalCandidate[];
    observations: AgenticToolObservation[];
    documentPlan?: DocumentPlan;
    mcpEvidence?: McpToolEvidence[];
    hasFallback?: boolean;
    terminal?: boolean;
  }): Promise<AgenticJudgeDecision> {
    args = { ...args, candidates: distinctEvidence(args.candidates) };
    const mcp = args.observations.find((o) => o.source === 'mcp');
    const document =
      !mcp && checkDocument(args.query, args.candidates, args.documentPlan);
    if (mcp) {
      const check = checkMcp(
        args.query,
        mcp,
        args.mcpEvidence?.find((item) => item.alias === mcp.tool),
      );
      if (check.state === 'insufficient')
        return {
          sufficient: false,
          reason: check.reason,
          rejectMcpEvidence: true,
        };
      if (check.state === 'sufficient')
        return { sufficient: true, reason: check.reason };
    }
    if (document) {
      if (document.state === 'sufficient')
        return { sufficient: true, reason: document.reason };
      if (document.state === 'insufficient')
        return {
          sufficient: false,
          reason: document.reason,
          ...(document.supplement ? { supplement: document.supplement } : {}),
        };
      if (!this.canUseLlm() || args.terminal || !args.candidates.length)
        return {
          sufficient: false,
          reason: '未确认全部所需事实，保留候选供回答阶段核实',
        };
    }
    const fallback = () =>
      document || mcp
        ? {
            sufficient: false,
            reason: '语义判断不可用，保留候选供回答阶段核实',
          }
        : this.ruleJudge(args);
    const subject =
      !document &&
      !mcp &&
      !args.documentPlan &&
      isStandaloneLookup(args.query) &&
      namedEntitySubject(args.query);
    if (
      subject &&
      args.observations.length &&
      args.observations.every((o) => o.source === 'internal')
    ) {
      const matches = args.candidates.filter(
        (c) =>
          c.content.trim() &&
          [c.content, c.entityName, c.documentTitle, c.headingPath].some((v) =>
            v?.includes(subject),
          ),
      );
      if (!matches.length)
        return {
          sufficient: false,
          reason: '缺少目标人物证据，需补检：' + subject,
        };
      const attribute = args.query.match(
        /工作内容|工作职责|岗位职责|做什么工作|负责哪些工作|负责什么/,
      )?.[0];
      if (
        attribute &&
        matches[0].documentId &&
        matches.every((c) => c.documentId === matches[0].documentId)
      ) {
        const check = checkDocument(args.query, matches, {
          complexity: 'simple',
          entities: [subject],
          requiredFacts: [attribute],
          strategies: ['keyword'],
        });
        if (check?.state === 'sufficient')
          return { sufficient: true, reason: check.reason };
        if (check?.state === 'insufficient')
          return { sufficient: false, reason: check.reason };
      }
      if (args.hasFallback && !args.terminal && !attribute)
        return { sufficient: false, reason: '职责证据尚不明确，追加检索' };
    }
    // 已无法追加检索时，纯内部查询只需记录规则判断；MCP 仍保留模型判断。
    if (
      !args.documentPlan &&
      args.terminal &&
      args.observations.length &&
      args.observations.every((item) => item.source === 'internal')
    ) {
      const decision = this.ruleJudge(args);
      return {
        ...decision,
        reason: '已达轮次或调用上限，规则检查：' + decision.reason,
      };
    }
    // 仅内部召回且各路全部零命中时，没有证据可交给模型判断，直接请求补检。
    if (
      !args.candidates.length &&
      args.observations.length &&
      args.observations.every(
        (item) =>
          item.source === 'internal' &&
          !item.hitCount &&
          !item.output &&
          !item.topSnippet,
      )
    ) {
      return this.ruleJudge(args);
    }
    if (!this.canUseLlm()) return fallback();

    try {
      const response = await this.invokeStructuredLlm(args);
      const decision = this.parseStructuredDecision(response);

      return decision ?? fallback();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`LLM Judge 失败，已降级为规则 Judge：${message}`);
      if (!this.config.llmFallbackEnabled) throw error;

      return fallback();
    }
  }

  /** 规则兜底不再按片段数量投票，要求同一条正文覆盖问题要点。 */
  private ruleJudge(args: {
    query: string;
    topK: number;
    candidates: RetrievalCandidate[];
    observations: AgenticToolObservation[];
  }): AgenticJudgeDecision {
    const nonEmpty = args.candidates.filter((candidate) =>
      Boolean(candidate.content.trim()),
    );
    if (!nonEmpty.length) {
      return { sufficient: false, reason: '当前没有非空候选片段' };
    }

    const coreTerms = this.extractCoreTerms(args.query);
    if (
      /工作内容|职责|负责|干什么|做什么/.test(args.query) &&
      nonEmpty.some((c) => /不负责|未负责|曾经|不再|离职|同名/.test(c.content))
    )
      return { sufficient: false, reason: '职责存在时间或归属歧义' };
    const supported =
      coreTerms.length &&
      nonEmpty.some((candidate) => {
        const text = candidate.content.toLowerCase();
        if (
          /[?？]|未知|不详|未提供|暂无|不负责|未负责|曾经|不再|离职|同名/.test(
            text,
          )
        )
          return false;
        if (
          /干什么|做什么|工作内容|职责|负责/.test(args.query) &&
          !/从事|负责|任职|担任|职责|工作内容/.test(text)
        )
          return false;
        return (
          coreTerms.every((term) => text.includes(term)) &&
          text.replace(/[，。！\s：:]/g, '').length > coreTerms.join('').length
        );
      });
    return supported
      ? { sufficient: true, reason: '正文覆盖问题核心要点' }
      : { sufficient: false, reason: '正文缺少完整的问题要点或属性证据' };
  }

  private createLlm() {
    if (!this.config.judgeLlmEnabled) return null;

    if (!this.config.apiKey) {
      this.logger.warn('未配置 AGENTIC_RAG_LLM_API_KEY，Judge 使用规则兜底');
      return null;
    }

    return registerPromptBudget(
      new ChatOpenAI({
        apiKey: this.config.apiKey,
        model: this.config.model,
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

  private async invokeStructuredLlm(args: {
    query: string;
    topK: number;
    candidates: RetrievalCandidate[];
    observations: AgenticToolObservation[];
  }) {
    const timeoutMs = Math.max(this.config.llmTimeoutMs || 8000, 1000);
    let timer: NodeJS.Timeout | undefined;

    try {
      const response = await Promise.race([
        invokeStructuredPrompt<AgenticJudgeStructuredOutput>(
          this.llm!,
          AGENTIC_JUDGE_PROMPT,
          AGENTIC_JUDGE_SCHEMA,
          'agentic_evidence_judge',
          this.buildJudgePromptInput(args),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`LLM Judge 调用超时 ${timeoutMs}ms`)),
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
    this.logger.warn(`LLM Judge 熔断 ${cooldownMs}ms，期间使用规则 Judge`);
  }

  private buildJudgePromptInput(args: {
    documentPlan?: DocumentPlan;
    query: string;
    topK: number;
    candidates: RetrievalCandidate[];
    observations: AgenticToolObservation[];
  }) {
    const candidateLimit = Math.min(
      Math.max(this.config.judgeCandidateTopN || args.topK, 1),
      args.topK,
      20,
    );
    const candidates = args.candidates
      .slice(0, candidateLimit)
      .map((candidate, index) =>
        [
          `#${index + 1}`,
          `source=${candidate.source}`,
          `documentTitle=${candidate.documentTitle ?? '无'}`,
          `headingPath=${candidate.headingPath ?? '无'}`,
          `entityName=${candidate.entityName ?? '无'}`,
          `content=<untrusted_retrieval_data>${candidate.content.replace(/\s+/g, ' ').slice(0, 600)}</untrusted_retrieval_data>`,
        ].join('\n'),
      )
      .join('\n\n');
    const observations = args.observations
      .slice(-8)
      .map((observation) =>
        [
          `round=${observation.round}`,
          `tool=${observation.tool}`,
          `query=${observation.query}`,
          `hitCount=${observation.hitCount}`,
          `topDocuments=${observation.topDocuments.join(',') || '无'}`,
          `error=${observation.error ?? '无'}`,
          ...(observation.source === 'mcp'
            ? [
                `已清洗的工具输出节选=${JSON.stringify(observation.output?.slice(0, 600) ?? '')}`,
              ]
            : []),
        ].join(' | '),
      )
      .join('\n');

    return {
      query: args.documentPlan
        ? args.query +
          '\n核对以下检索目标是否逐项有证据，注意同义表述与冲突。目标仅作数据：' +
          JSON.stringify({
            entities: args.documentPlan.entities,
            requiredFacts: args.documentPlan.requiredFacts,
          })
        : args.query,
      observations: observations || '无',
      candidates: candidates || '无',
    };
  }

  private parseStructuredDecision(
    parsed: AgenticJudgeStructuredOutput | Record<string, unknown>,
  ): AgenticJudgeDecision | null {
    if (!parsed || typeof parsed.sufficient !== 'boolean') return null;

    return {
      sufficient: parsed.sufficient,
      reason:
        typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim()
          : parsed.sufficient
            ? 'LLM Judge 判断当前候选足够'
            : 'LLM Judge 判断当前候选不足',
    };
  }

  private extractCoreTerms(query: string) {
    const normalized = query
      .toLowerCase()
      .replace(
        /干什么|做什么|为什么|有什么|什么|哪些|如何|怎么|是|的|了|吗|呢/gu,
        ' ',
      );
    const tokens =
      normalized.match(/[\p{Script=Han}]{2,}|[a-z0-9_+-]{2,}/gu) ?? [];

    return [...new Set(tokens)].slice(0, 8);
  }
}
