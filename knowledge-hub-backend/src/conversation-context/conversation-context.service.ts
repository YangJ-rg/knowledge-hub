import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ChatOpenAI } from '@langchain/openai';
import { randomUUID } from 'node:crypto';
import { EntityManager, In } from 'typeorm';
import { isUUID } from 'class-validator';
import { AuthorizationService } from '../rbac/authorization.service';
import { evidenceDependencies } from '../chat/qa-sources.service';
import { QaRecordEntity } from '../chat/entities/qa-record.entity';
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
import {
  PromptTokenBudget,
  registerPromptBudget,
} from '../prompts/token-budget';

export interface PreparedConversationContext {
  text: string;
  standaloneQuery: string;
  checkDocumentEvidence?: () => Promise<boolean>;
  stats: {
    enabled: boolean;
    budgetChecked?: boolean;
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

export type ConversationContextCompressionReason = 'prompt_budget';

export interface ConversationContextCompressionStatus {
  phase: 'started' | 'completed' | 'failed';
  reason: ConversationContextCompressionReason;
}

export interface ConversationContextLifecycleOptions {
  onCompressionStatus?: (status: ConversationContextCompressionStatus) => void;
  additionalQueryContext?: string;
  skipRewrite?: boolean;
  signal?: AbortSignal;
  user?: { userId?: string | null; teamIds?: string[] };
}

interface ContextState {
  snapshot: ChatContextSnapshotEntity | null;
  messages: ChatMessageEntity[];
  estimatedTokens: number;
  documentIds: string[];
}

@Injectable()
export class ConversationContextService {
  private readonly logger = new Logger(ConversationContextService.name);
  private readonly config: ConversationContextConfig;
  private readonly llm: ChatOpenAI | null;
  private readonly budget: PromptTokenBudget;

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    configService: ConfigService,
    private readonly langfuse: LangfuseService,
    @Optional() private readonly authorization?: AuthorizationService,
  ) {
    const contextConfig = configService.get<ConversationContextConfig>(
      CONVERSATION_CONTEXT_CONFIG_NAMESPACE,
    );
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!contextConfig) throw new Error('会话上下文配置未加载');

    this.config = this.normalizeConfig(contextConfig);
    this.budget = new PromptTokenBudget(this.config);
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

    const state = await this.langfuse.span(
      'conversation.context.load',
      { input: { sessionId, query: normalizedQuery } },
      () => this.loadState(sessionId, lifecycle.user),
      'retriever',
    );
    const checkDocumentEvidence = () => this.canUseHistory(state.documentIds, lifecycle.user);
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
      () =>
        (lifecycle.skipRewrite
          ? Promise.resolve({ query: normalizedQuery, changed: false })
          : checkDocumentEvidence().then((allowed) =>
              allowed ? this.rewriteQuery(normalizedQuery, rewriteContext)
                : { query: normalizedQuery, changed: false })),

      'chain',
    );

    return {
      text: assembled.text,
      checkDocumentEvidence,
      standaloneQuery: rewritten.query,
      stats: {
        enabled: true,
        budgetChecked: false,
        snapshotVersion: state.snapshot?.version ?? 0,
        coveredThroughSequence: state.snapshot?.coveredThroughSequence ?? 0,
        recentMessageCount: assembled.messageCount,
        estimatedTokens: assembled.estimatedTokens,
        budgetTokens: this.conversationBudget,
        compacted: false,
        truncated: assembled.truncated,
        queryRewritten: rewritten.changed,
      },
    };
  }

  /** Called only after the actual final prompt exceeds its input allowance. */
  async compactForPrompt(
    sessionId: string,
    maxHistoryTokens: number,
    lifecycle: ConversationContextLifecycleOptions = {},
  ): Promise<string> {
    if (!this.config.enabled) return '';
    let state = await this.loadState(sessionId, lifecycle.user);
    if (this.llm && state.messages.length > this.recentMessageLimit) {
      this.notifyCompression(lifecycle, {
        phase: 'started',
        reason: 'prompt_budget',
      });
      const compacted = await this.langfuse.span(
        'conversation.context.compact',
        {
          input: { sessionId, reason: 'prompt_budget', maxHistoryTokens },
        },
        () =>
          this.compactState(
            sessionId,
            state,
            maxHistoryTokens,
            lifecycle.signal,
            () => this.canUseHistory(state.documentIds, lifecycle.user),
          ),
        'chain',
      );
      this.notifyCompression(lifecycle, {
        phase: compacted ? 'completed' : 'failed',
        reason: 'prompt_budget',
      });
      if (compacted) state = await this.loadState(sessionId, lifecycle.user);
    }
    return this.assembleContext(state, '', maxHistoryTokens).text;
  }

  private async canUseHistory(ids: string[], user?: ConversationContextLifecycleOptions['user']) {
    if (!ids.length) return true;
    const allowed = await this.authorization?.readableDocumentIds(ids, user, 'read');
    return ids.every((id) => allowed?.has(id));
  }

  private async loadState(
    sessionId: string, user?: ConversationContextLifecycleOptions['user'],
  ): Promise<ContextState> {
    if (!user?.userId) return { snapshot: null, messages: [], estimatedTokens: 0, documentIds: [] };
    const session = { id: sessionId, userId: user.userId, deleted: false };
    const snapshot = await this.em.findOne(ChatContextSnapshotEntity, {
      where: { sessionId, session },
      order: { version: 'DESC' },
    });
    const messages = await this.em.find(ChatMessageEntity, {
      where: { sessionId, session },
      order: { sequenceNo: 'ASC' },
    });
    const safeHistory = () => ({
      snapshot: null, messages: messages.filter((message) => message.role === ChatMessageRole.User),
      estimatedTokens: 0, documentIds: [],
    });
    try {
      const assistants = messages.filter((message) => message.role === ChatMessageRole.Assistant);
      const documents = assistants.flatMap((message) => evidenceDependencies(message).documents);
      const refs = assistants.flatMap((message) =>
        typeof message.metadata?.qaRecordId === 'string' ? [message.metadata.qaRecordId] : [],
      );
      if (refs.some((id) => !isUUID(id))) return safeHistory();
      if (refs.length) {
        const records = await this.em.find(QaRecordEntity, {
          where: { id: In([...new Set(refs)]), sessionId },
          select: { id: true, citations: true },
        });
        if (records.length !== new Set(refs).size) return safeHistory();
        documents.push(...records.flatMap((record) => (record.citations ?? []).map((citation) => citation.documentId)));
      }
      const ids = [...new Set(documents)];
      // A summary and later replies can paraphrase earlier evidence without copying its citations.
      if (!(await this.canUseHistory(ids, user))) return safeHistory();
      return {
        snapshot,
        messages: messages.filter((message) => message.sequenceNo > (snapshot?.coveredThroughSequence ?? 0)),
        estimatedTokens: 0, documentIds: ids,
      };
    } catch {
      return safeHistory();
    }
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

  private async compactState(
    sessionId: string,
    state: ContextState,
    targetTokens: number,
    signal?: AbortSignal,
    checkDocumentEvidence?: () => Promise<boolean>,
  ) {
    if (!this.llm) return false;
    const compactable = state.messages.slice(0, -this.recentMessageLimit);
    const lastMessage = compactable.at(-1);
    if (!lastMessage) return false;

    try {
      let previousContext =
        this.formatSnapshot(state.snapshot) || '（无已有摘要）';
      const messages = this.formatMessages(compactable);
      let pending = messages;
      let normalized:
        ReturnType<ConversationContextService['normalizeSummary']> | undefined;
      // Long old histories are summarized in bounded chunks; never submit an oversized summarizer request.
      for (let batch = 0; pending && batch < 32; batch++) {
        previousContext = this.budget.truncate(
          previousContext,
          Math.floor(this.budget.inputLimit / 4),
        );
        const overhead = this.budget.countMessages(
          await CONVERSATION_SUMMARY_PROMPT.formatMessages({
            previousContext,
            messages: '',
          }),
          CONVERSATION_SUMMARY_SCHEMA,
        );
        const chunk = this.budget.truncate(
          pending,
          this.budget.inputLimit - overhead - 128,
        );
        if (!chunk) return false;
        if (checkDocumentEvidence && !(await checkDocumentEvidence())) return false;
        const parsed =
          await invokeStructuredPrompt<ConversationSummaryStructuredOutput>(
            this.llm,
            CONVERSATION_SUMMARY_PROMPT,
            CONVERSATION_SUMMARY_SCHEMA,
            'conversation_context_summary',
            { previousContext, messages: chunk },
            { signal },
          );
        normalized = this.normalizeSummary(parsed, targetTokens);
        previousContext = this.formatSummary(
          normalized.summaryText,
          normalized.structuredContext,
        );
        pending = pending.slice(chunk.length);
      }
      if (pending || !normalized) return false;
      if (!normalized.summaryText) return false;

      signal?.throwIfAborted();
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

  private assembleContext(
    state: ContextState,
    _query: string,
    maxTokens?: number,
  ) {
    if (maxTokens === undefined) {
      const text = [
        state.snapshot
          ? `会话滚动摘要：\n${this.formatSnapshot(state.snapshot)}`
          : '',
        state.messages.length
          ? `最近对话原文：\n${this.formatMessages(state.messages)}`
          : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      return {
        text,
        messageCount: state.messages.length,
        estimatedTokens: 0,
        truncated: false,
      };
    }
    const availableTokens = Math.max(0, maxTokens - 32);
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
      text: this.budget.truncate(text, maxTokens ?? availableTokens),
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
      const overhead = this.budget.countMessages(
        await CONVERSATION_QUERY_REWRITE_PROMPT.formatMessages({
          conversationContext: '',
          query,
        }),
        CONVERSATION_QUERY_REWRITE_SCHEMA,
      );
      const boundedContext = this.budget.truncate(
        conversationContext,
        this.budget.inputLimit - overhead - 128,
        true,
      );
      const parsed =
        await invokeStructuredPrompt<ConversationQueryRewriteStructuredOutput>(
          this.llm,
          CONVERSATION_QUERY_REWRITE_PROMPT,
          CONVERSATION_QUERY_REWRITE_SCHEMA,
          'conversation_query_rewrite',
          { conversationContext: boundedContext, query },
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

  private normalizeSummary(
    parsed: ConversationSummaryStructuredOutput,
    targetTokens: number,
  ) {
    const maxSummaryTokens = Math.max(
      Math.floor(Math.min(targetTokens, this.budget.outputTokens) * 0.4),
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
    return this.budget.count(value);
  }

  private truncateToTokens(value: string, maxTokens: number) {
    return this.budget.truncate(value, maxTokens);
  }

  private limitText(value: unknown, maxLength: number) {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
  }

  private createLlm(config?: RetrievalConfig['answer']) {
    if (!config?.enabled || !config.apiKey) return null;
    return registerPromptBudget(
      new ChatOpenAI({
        apiKey: config.apiKey,
        model: config.model,
        temperature: 0,
        maxTokens: this.budget.outputTokens,
        configuration: { baseURL: config.baseUrl },
      }),
      this.budget,
    );
  }

  private normalizeConfig(
    config: ConversationContextConfig,
  ): ConversationContextConfig {
    return {
      ...config,
      recentTurns: Math.min(Math.max(config.recentTurns, 1), 20),
    };
  }

  private get conversationBudget() {
    return this.budget.inputLimit;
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
