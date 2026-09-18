import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ChatOpenAI } from '@langchain/openai';
import { randomUUID } from 'node:crypto';
import { getEncoding, type Tiktoken } from 'js-tiktoken';
import { EntityManager, MoreThan } from 'typeorm';
import {
  CONVERSATION_CONTEXT_CONFIG_NAMESPACE,
  type ConversationContextConfig,
} from '../config/conversation-context.config';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import {
  ChatContextSnapshotEntity,
  type ChatStructuredContext,
} from '../chat/entities/chat-context-snapshot.entity';
import {
  ChatMessageEntity,
  ChatMessageRole,
} from '../chat/entities/chat-message.entity';
import { LangfuseService } from '../observability/langfuse.service';
import {
  CONVERSATION_QUERY_REWRITE_PROMPT,
  CONVERSATION_QUERY_REWRITE_SCHEMA,
  CONVERSATION_SUMMARY_PROMPT,
  CONVERSATION_SUMMARY_SCHEMA,
  type ConversationQueryRewriteStructuredOutput,
  type ConversationSummaryStructuredOutput,
} from '../prompts/conversation-context.prompt';
import { invokeStructuredPrompt } from '../prompts/structured-output';

export interface PreparedConversationContext {
  text: string;
  standaloneQuery: string;
  stats: {
    enabled: boolean;
    snapshotVersion: number;
    coveredThroughSequence: number;
    recentMessageCount: number;
    estimatedTokens: number;
    budgetTokens: number;
    compacted: boolean;
    truncated: boolean;
    queryRewritten: boolean;
  };
}

export type ConversationContextCompressionReason =
  'hard_threshold' | 'soft_threshold';

export interface ConversationContextCompressionStatus {
  phase: 'started' | 'completed' | 'failed';
  reason: ConversationContextCompressionReason;
}

export interface ConversationContextLifecycleOptions {
  onCompressionStatus?: (status: ConversationContextCompressionStatus) => void;
  additionalQueryContext?: string;
}

interface ContextState {
  snapshot: ChatContextSnapshotEntity | null;
  messages: ChatMessageEntity[];
  estimatedTokens: number;
}

@Injectable()
export class ConversationContextService {
  private readonly logger = new Logger(ConversationContextService.name);
  private readonly config: ConversationContextConfig;
  private readonly llm: ChatOpenAI | null;
  private readonly encoding: Tiktoken = getEncoding('cl100k_base');

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    configService: ConfigService,
    private readonly langfuse: LangfuseService,
  ) {
    const contextConfig = configService.get<ConversationContextConfig>(
      CONVERSATION_CONTEXT_CONFIG_NAMESPACE,
    );
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!contextConfig) throw new Error('会话上下文配置未加载');

    this.config = this.normalizeConfig(contextConfig);
    this.llm = this.createLlm(retrievalConfig?.answer);
  }

  async prepareForTurn(
    sessionId: string | undefined,
    query: string,
    lifecycle: ConversationContextLifecycleOptions = {},
  ): Promise<PreparedConversationContext> {
    const normalizedQuery = String(query ?? '').trim();
    if (!this.config.enabled || !sessionId) {
      return this.emptyPreparedContext(normalizedQuery);
    }

    let state = await this.langfuse.span(
      'conversation.context.load',
      { input: { sessionId, query: normalizedQuery } },
      () => this.loadState(sessionId),
      'retriever',
    );
    let compacted = false;
    if (this.shouldCompact(state, this.config.hardThresholdRatio)) {
      this.notifyCompression(lifecycle, {
        phase: 'started',
        reason: 'hard_threshold',
      });
      compacted = await this.langfuse.span(
        'conversation.context.compact',
        {
          input: {
            sessionId,
            reason: 'hard_threshold',
            estimatedTokens: state.estimatedTokens,
            budgetTokens: this.conversationBudget,
          },
        },
        () => this.compactState(sessionId, state),
        'chain',
      );
      this.notifyCompression(lifecycle, {
        phase: compacted ? 'completed' : 'failed',
        reason: 'hard_threshold',
      });
      if (compacted) state = await this.loadState(sessionId);
    }

    const assembled = this.assembleContext(state, normalizedQuery);
    const rewriteContext = [
      assembled.text,
      lifecycle.additionalQueryContext
        ? `当前会话短时记忆：\n${lifecycle.additionalQueryContext}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const rewritten = await this.langfuse.span(
      'conversation.query_rewrite',
      {
        input: {
          query: normalizedQuery,
          hasConversationContext: Boolean(assembled.text),
          hasShortTermMemory: Boolean(lifecycle.additionalQueryContext),
          contextTokens: assembled.estimatedTokens,
        },
      },
      () => this.rewriteQuery(normalizedQuery, rewriteContext),
      'chain',
    );

    return {
      text: assembled.text,
      standaloneQuery: rewritten.query,
      stats: {
        enabled: true,
        snapshotVersion: state.snapshot?.version ?? 0,
        coveredThroughSequence: state.snapshot?.coveredThroughSequence ?? 0,
        recentMessageCount: assembled.messageCount,
        estimatedTokens: assembled.estimatedTokens,
        budgetTokens: this.conversationBudget,
        compacted,
        truncated: assembled.truncated,
        queryRewritten: rewritten.changed,
      },
    };
  }

  async compactIfNeeded(
    sessionId: string,
    lifecycle: ConversationContextLifecycleOptions = {},
  ): Promise<boolean> {
    if (!this.config.enabled) return false;

    let compressionStarted = false;
    try {
      const state = await this.loadState(sessionId);
      if (!this.shouldCompact(state, this.config.softThresholdRatio)) {
        return false;
      }

      this.notifyCompression(lifecycle, {
        phase: 'started',
        reason: 'soft_threshold',
      });
      compressionStarted = true;
      const compacted = await this.langfuse.span(
        'conversation.context.compact',
        {
          input: {
            sessionId,
            reason: 'soft_threshold',
            estimatedTokens: state.estimatedTokens,
            budgetTokens: this.conversationBudget,
          },
        },
        () => this.compactState(sessionId, state),
        'chain',
      );
      this.notifyCompression(lifecycle, {
        phase: compacted ? 'completed' : 'failed',
        reason: 'soft_threshold',
      });
      return compacted;
    } catch (error) {
      if (compressionStarted) {
        this.notifyCompression(lifecycle, {
          phase: 'failed',
          reason: 'soft_threshold',
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`会话上下文回答后压缩失败，已跳过：${message}`);
      return false;
    }
  }

  private async loadState(sessionId: string): Promise<ContextState> {
    const snapshot = await this.em.findOne(ChatContextSnapshotEntity, {
      where: { sessionId },
      order: { version: 'DESC' },
    });
    const coveredThroughSequence = snapshot?.coveredThroughSequence ?? 0;
    const messages = await this.em.find(ChatMessageEntity, {
      where: {
        sessionId,
        sequenceNo: MoreThan(coveredThroughSequence),
      },
      order: { sequenceNo: 'ASC' },
    });
    const estimatedTokens = this.countTokens(
      [this.formatSnapshot(snapshot), this.formatMessages(messages)]
        .filter(Boolean)
        .join('\n\n'),
    );

    return { snapshot, messages, estimatedTokens };
  }

  private notifyCompression(
    lifecycle: ConversationContextLifecycleOptions,
    status: ConversationContextCompressionStatus,
  ) {
    try {
      lifecycle.onCompressionStatus?.(status);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`会话上下文压缩状态通知失败，已跳过：${message}`);
    }
  }

  private shouldCompact(state: ContextState, ratio: number) {
    return (
      Boolean(this.llm) &&
      state.messages.length > this.recentMessageLimit &&
      state.estimatedTokens >= Math.floor(this.conversationBudget * ratio)
    );
  }

  private async compactState(sessionId: string, state: ContextState) {
    if (!this.llm) return false;
    const compactable = state.messages.slice(0, -this.recentMessageLimit);
    const lastMessage = compactable.at(-1);
    if (!lastMessage) return false;

    try {
      const previousContext =
        this.formatSnapshot(state.snapshot) || '（无已有摘要）';
      const messages = this.formatMessages(compactable);
      const parsed =
        await invokeStructuredPrompt<ConversationSummaryStructuredOutput>(
          this.llm,
          CONVERSATION_SUMMARY_PROMPT,
          CONVERSATION_SUMMARY_SCHEMA,
          'conversation_context_summary',
          { previousContext, messages },
        );
      const normalized = this.normalizeSummary(parsed);
      if (!normalized.summaryText) return false;

      const snapshot = this.em.create(ChatContextSnapshotEntity, {
        id: randomUUID(),
        sessionId,
        version: (state.snapshot?.version ?? 0) + 1,
        summaryText: normalized.summaryText,
        structuredContext: normalized.structuredContext,
        coveredThroughSequence: lastMessage.sequenceNo,
        sourceMessageCount:
          (state.snapshot?.sourceMessageCount ?? 0) + compactable.length,
        sourceTokenCount:
          (state.snapshot?.sourceTokenCount ?? 0) + this.countTokens(messages),
        summaryTokenCount: this.countTokens(
          this.formatSummary(
            normalized.summaryText,
            normalized.structuredContext,
          ),
        ),
        model: this.llm.model,
        promptVersion: 1,
      });
      await this.em.save(snapshot);
      this.logger.log(
        `会话上下文已压缩：sessionId=${sessionId}, version=${snapshot.version}, coveredThrough=${snapshot.coveredThroughSequence}`,
      );
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`会话上下文压缩失败，保留最近原文：${message}`);
      return false;
    }
  }

  private assembleContext(state: ContextState, query: string) {
    const queryTokens = this.countTokens(query);
    const availableTokens = Math.max(
      this.conversationBudget - queryTokens - 128,
      512,
    );
    let summary = this.formatSnapshot(state.snapshot);
    let truncated = false;
    if (this.countTokens(summary) > Math.floor(availableTokens * 0.6)) {
      summary = this.truncateToTokens(
        summary,
        Math.floor(availableTokens * 0.6),
      );
      truncated = true;
    }

    let usedTokens = this.countTokens(summary);
    const selected: ChatMessageEntity[] = [];
    for (const message of [...state.messages].reverse()) {
      const formatted = this.formatMessage(message);
      const messageTokens = this.countTokens(formatted);
      if (usedTokens + messageTokens > availableTokens) {
        truncated = true;
        if (!selected.length) {
          const remaining = Math.max(availableTokens - usedTokens, 64);
          selected.unshift({
            ...message,
            content: this.truncateToTokens(message.content, remaining),
          });
        }
        break;
      }
      selected.unshift(message);
      usedTokens += messageTokens;
    }

    const recent = this.formatMessages(selected);
    const text = [
      summary ? `会话滚动摘要：\n${summary}` : '',
      recent ? `最近对话原文：\n${recent}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      text,
      messageCount: selected.length,
      estimatedTokens: this.countTokens(text),
      truncated,
    };
  }

  private async rewriteQuery(query: string, conversationContext: string) {
    if (!query || !conversationContext || !this.llm) {
      return { query, changed: false };
    }

    try {
      const parsed =
        await invokeStructuredPrompt<ConversationQueryRewriteStructuredOutput>(
          this.llm,
          CONVERSATION_QUERY_REWRITE_PROMPT,
          CONVERSATION_QUERY_REWRITE_SCHEMA,
          'conversation_query_rewrite',
          { conversationContext, query },
        );
      const standaloneQuery = this.limitText(parsed.standaloneQuery, 2000);
      if (!standaloneQuery) return { query, changed: false };
      return {
        query: standaloneQuery,
        changed: Boolean(parsed.changed && standaloneQuery !== query),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`多轮问题改写失败，使用原问题：${message}`);
      return { query, changed: false };
    }
  }

  private normalizeSummary(parsed: ConversationSummaryStructuredOutput) {
    const maxSummaryTokens = Math.max(
      Math.floor(this.conversationBudget * this.config.targetRatio * 0.5),
      256,
    );
    const summaryText = this.truncateToTokens(
      this.limitText(parsed.summary, 12000),
      maxSummaryTokens,
    );
    const structuredContext: ChatStructuredContext = {
      conversationGoal: parsed.conversationGoal
        ? this.limitText(parsed.conversationGoal, 500)
        : null,
      confirmedFacts: this.normalizeItems(parsed.confirmedFacts),
      decisions: this.normalizeItems(parsed.decisions),
      constraints: this.normalizeItems(parsed.constraints),
      userCorrections: this.normalizeItems(parsed.userCorrections),
      assistantCommitments: this.normalizeItems(parsed.assistantCommitments),
      openQuestions: this.normalizeItems(parsed.openQuestions),
      referencedEntities: this.normalizeItems(parsed.referencedEntities),
    };
    return { summaryText, structuredContext };
  }

  private formatSnapshot(snapshot: ChatContextSnapshotEntity | null) {
    if (!snapshot) return '';
    return this.formatSummary(snapshot.summaryText, snapshot.structuredContext);
  }

  private formatSummary(summary: string, context: ChatStructuredContext) {
    const sections = [
      summary ? `摘要：${summary}` : '',
      context.conversationGoal ? `当前目标：${context.conversationGoal}` : '',
      this.formatItems('已确认事实', context.confirmedFacts),
      this.formatItems('已做决定', context.decisions),
      this.formatItems('约束条件', context.constraints),
      this.formatItems('用户纠正', context.userCorrections),
      this.formatItems('助手承诺', context.assistantCommitments),
      this.formatItems('未解决问题', context.openQuestions),
      this.formatItems('涉及对象', context.referencedEntities),
    ];
    return sections.filter(Boolean).join('\n');
  }

  private formatItems(label: string, items: string[] | undefined) {
    return items?.length ? `${label}：${items.join('；')}` : '';
  }

  private formatMessages(messages: ChatMessageEntity[]) {
    return messages.map((message) => this.formatMessage(message)).join('\n');
  }

  private formatMessage(message: ChatMessageEntity) {
    const role = message.role === ChatMessageRole.User ? '用户' : '助手';
    return `${role}：${message.content.trim()}`;
  }

  private normalizeItems(items?: string[]) {
    if (!Array.isArray(items)) return [];
    return items
      .map((item) => this.limitText(item, 240))
      .filter(Boolean)
      .slice(0, 8);
  }

  private countTokens(value: string) {
    return value ? this.encoding.encode(value).length : 0;
  }

  private truncateToTokens(value: string, maxTokens: number) {
    if (!value || this.countTokens(value) <= maxTokens) return value;
    let low = 0;
    let high = value.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.countTokens(value.slice(0, middle)) <= maxTokens) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return `${value.slice(0, low).trimEnd()}...`;
  }

  private limitText(value: unknown, maxLength: number) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
  }

  private createLlm(config?: RetrievalConfig['answer']) {
    if (!config?.enabled || !config.apiKey) return null;
    return new ChatOpenAI({
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0,
      configuration: { baseURL: config.baseUrl },
    });
  }

  private normalizeConfig(
    config: ConversationContextConfig,
  ): ConversationContextConfig {
    const targetRatio = Math.min(Math.max(config.targetRatio, 0.1), 0.6);
    const softThresholdRatio = Math.min(
      Math.max(config.softThresholdRatio, targetRatio + 0.05),
      0.85,
    );
    const hardThresholdRatio = Math.min(
      Math.max(config.hardThresholdRatio, softThresholdRatio + 0.05),
      0.98,
    );
    return {
      ...config,
      modelWindowTokens: Math.max(config.modelWindowTokens, 4096),
      outputReserveTokens: Math.max(config.outputReserveTokens, 0),
      systemReserveTokens: Math.max(config.systemReserveTokens, 0),
      ragReserveTokens: Math.max(config.ragReserveTokens, 0),
      safetyMarginTokens: Math.max(config.safetyMarginTokens, 0),
      recentTurns: Math.min(Math.max(config.recentTurns, 1), 20),
      targetRatio,
      softThresholdRatio,
      hardThresholdRatio,
    };
  }

  private get conversationBudget() {
    return Math.max(
      this.config.modelWindowTokens -
        this.config.outputReserveTokens -
        this.config.systemReserveTokens -
        this.config.ragReserveTokens -
        this.config.safetyMarginTokens,
      1024,
    );
  }

  private get recentMessageLimit() {
    return this.config.recentTurns * 2;
  }

  private emptyPreparedContext(query: string): PreparedConversationContext {
    return {
      text: '',
      standaloneQuery: query,
      stats: {
        enabled: false,
        snapshotVersion: 0,
        coveredThroughSequence: 0,
        recentMessageCount: 0,
        estimatedTokens: 0,
        budgetTokens: this.conversationBudget,
        compacted: false,
        truncated: false,
        queryRewritten: false,
      },
    };
  }
}
