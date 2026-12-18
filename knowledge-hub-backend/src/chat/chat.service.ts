import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { EntityManager, LessThan } from 'typeorm';
import { nextSnowflakeId } from '../common/snowflake-id';
import { MemoryService } from '../memory/memory.service';
import { ShortTermMemoryService } from '../memory/short-term-memory.service';
import { LangfuseService } from '../observability/langfuse.service';
import {
  ConversationContextService,
  type ConversationContextCompressionStatus,
} from '../conversation-context/conversation-context.service';
import type { AskDocumentResponse } from '../retrieval/types/answer.types';
import { CodeEvidenceEntity } from '../code/entities/code-evidence.entity';
import { CreateChatSessionDto } from './dto/create-chat-session.dto';
import { QueryChatSessionDto } from './dto/query-chat-session.dto';
import { QueryQaRecordDto } from './dto/query-qa-record.dto';
import { ReviewQaRecordDto } from './dto/review-qa-record.dto';
import { SubmitQaFeedbackDto } from './dto/submit-qa-feedback.dto';
import {
  ChatMessageEntity,
  ChatMessageRole,
} from './entities/chat-message.entity';
import { ChatSessionEntity } from './entities/chat-session.entity';
import {
  QaRecordEntity,
  type QaReviewStatus,
} from './entities/qa-record.entity';

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    private readonly memoryService: MemoryService,
    private readonly langfuse: LangfuseService,
    private readonly conversationContext: ConversationContextService,
    private readonly shortTermMemory: ShortTermMemoryService,
  ) {}

  async createSession(dto: CreateChatSessionDto) {
    const session = this.em.create(ChatSessionEntity, {
      id: nextSnowflakeId(),
      title: this.normalizeTitle(dto.title),
      userId: dto.userId ?? null,
      lastMessage: null,
      messageCount: 0,
      qaCount: 0,
      deleted: false,
    });

    return this.em.save(session);
  }

  async listSessions(query: QueryChatSessionDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const qb = this.em
      .createQueryBuilder(ChatSessionEntity, 'session')
      .where('session.deleted = false');

    if (query.userId) {
      qb.andWhere('session.user_id = :userId', { userId: query.userId });
    }

    if (query.keyword?.trim()) {
      qb.andWhere(
        '(session.title ILIKE :keyword OR session.last_message ILIKE :keyword)',
        { keyword: `%${query.keyword.trim()}%` },
      );
    }

    qb.orderBy('session.updated_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page, pageSize };
  }

  async getSession(id: string, userId?: string, allowUnowned = false) {
    const session = await this.em.findOne(ChatSessionEntity, {
      where: { id, deleted: false },
    });

    if (!session) {
      throw new NotFoundException(`Chat session ${id} not found`);
    }

    if (!allowUnowned && userId !== undefined && session.userId !== userId) {
      throw new NotFoundException(`Chat session ${id} not found`);
    }

    return session;
  }

  async listMessages(sessionId: string, userId?: string, limit?: string, before?: string) {
    await this.getSession(sessionId, userId);
    if (limit === undefined && before === undefined) {
      return this.em.find(ChatMessageEntity, { where: { sessionId }, order: { sequenceNo: 'ASC' } });
    }
    const take = Number(limit ?? 30);
    if (!Number.isInteger(take) || take < 1 || take > 100 ||
      (before !== undefined && (!Number.isInteger(+before) || +before < 1 || +before > 2147483647)))
      throw new BadRequestException('无效的消息分页参数');
    const rows = await this.em.find(ChatMessageEntity, {
      where: { sessionId, ...(before ? { sequenceNo: LessThan(+before) } : {}) },
      order: { sequenceNo: 'DESC' }, take,
    });
    return rows.reverse();
  }

  async turn(sessionId: string, questionId: string, userId?: string) {
    await this.getSession(sessionId, userId);
    const question = await this.em.findOne(ChatMessageEntity, {
      where: { id: questionId, sessionId, role: ChatMessageRole.User },
      select: { id: true, turnId: true },
    });
    if (!question?.turnId) throw new NotFoundException('未找到本轮问题');
    const answer = await this.em.findOne(ChatMessageEntity, {
      where: { sessionId, turnId: question.turnId, role: ChatMessageRole.Assistant },
      order: { sequenceNo: 'DESC' },
    });
    return { answer };
  }

  async removeSession(id: string, userId?: string) {
    const session = await this.getSession(id, userId);
    session.deleted = true;
    await this.em.save(session);
    await this.shortTermMemory.clearSession(id);

    return { id, deleted: true };
  }

  async listShortTermMemories(id: string, userId?: string) {
    this.assertShortTermMemoryManagementEnabled();
    await this.assertSessionOwnership(id, userId);
    return { items: await this.shortTermMemory.listSession(id) };
  }

  async clearShortTermMemories(id: string, userId?: string) {
    this.assertShortTermMemoryManagementEnabled();
    await this.assertSessionOwnership(id, userId);
    await this.shortTermMemory.clearSession(id);
    return { sessionId: id, cleared: true };
  }

  async removeShortTermMemory(id: string, key: string, userId?: string) {
    this.assertShortTermMemoryManagementEnabled();
    await this.assertSessionOwnership(id, userId);
    const deleted = await this.shortTermMemory.remove(id, key);
    return { sessionId: id, key, deleted };
  }

  async listQaRecords(query: QueryQaRecordDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const qb = this.em
      .createQueryBuilder(QaRecordEntity, 'record')
      .innerJoinAndSelect(
        'record.session',
        'session',
        'session.deleted = false',
      );

    if (query.sessionId) {
      qb.andWhere('record.session_id = :sessionId', {
        sessionId: query.sessionId,
      });
    }

    if (query.userId) {
      qb.andWhere('session.user_id = :userId', { userId: query.userId });
    }

    if (query.reviewStatus) {
      qb.andWhere('record.review_status = :reviewStatus', {
        reviewStatus: query.reviewStatus,
      });
    }

    if (query.keyword?.trim()) {
      qb.andWhere(
        '(record.question ILIKE :keyword OR record.answer ILIKE :keyword)',
        { keyword: `%${query.keyword.trim()}%` },
      );
    }

    qb.orderBy('record.createdAt', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page, pageSize };
  }

  async ensureSession(options: {
    sessionId?: string;
    title?: string;
    userId?: string;
  }) {
    if (options.sessionId) {
      return this.getSession(options.sessionId, options.userId);
    }

    return this.createSession({ title: options.title, userId: options.userId });
  }

  /**
   * 在问答流开始前保存用户问题。回答生成可能持续较长时间，不能把用户
   * 消息和助手消息绑在同一个“回答完成”时机，否则刷新/断网时整轮对话都会丢失。
   */
  async getPendingQuestion(
    sessionId: string,
    messageId: string,
    userId?: string,
  ) {
    await this.getSession(sessionId, userId);
    const message = await this.em.findOne(ChatMessageEntity, {
      where: {
        id: messageId,
        sessionId,
        role: ChatMessageRole.User,
      },
    });

    if (!message || message.metadata?.pending !== true) {
      throw new NotFoundException('待恢复的问题不存在或已完成');
    }

    return {
      messageId: message.id,
      turnId: message.turnId ?? undefined,
      question: message.content,
      knowledgeScope:
        typeof message.metadata?.knowledgeScope === 'string'
          ? message.metadata.knowledgeScope
          : undefined,
    };
  }

  async cancelPendingQuestion(
    sessionId: string,
    messageId: string,
    userId?: string,
  ) {
    await this.getSession(sessionId, userId);
    const message = await this.em.findOne(ChatMessageEntity, {
      where: {
        id: messageId,
        sessionId,
        role: ChatMessageRole.User,
      },
    });
    if (!message) {
      throw new NotFoundException('待处理的问题不存在');
    }
    if (message.metadata?.pending !== true) {
      return { messageId, cancelled: false };
    }

    message.metadata = {
      ...(message.metadata ?? {}),
      pending: false,
      cancelled: true,
      cancelledAt: new Date().toISOString(),
    };
    await this.em.save(message);
    return { messageId, cancelled: true };
  }

  async cancelActivePendingQuestions(sessionId: string, userId?: string) {
    await this.getSession(sessionId, userId);
    const messages = await this.em.find(ChatMessageEntity, {
      where: { sessionId, role: ChatMessageRole.User },
      order: { createdAt: 'DESC' },
    });
    const pendingMessages = messages.filter(
      (message) => message.metadata?.pending === true,
    );

    for (const message of pendingMessages) {
      message.metadata = {
        ...(message.metadata ?? {}),
        pending: false,
        cancelled: true,
        cancelledAt: new Date().toISOString(),
      };
      await this.em.save(message);
    }

    return {
      cancelled: pendingMessages.length,
      messageIds: pendingMessages.map((message) => message.id),
    };
  }

  async persistPendingQuestion(args: {
    sessionId: string;
    question: string;
    knowledgeScope?: string;
  }) {
    const persistedAt = new Date();
    const messageId = randomUUID();
    const turnId = randomUUID();

    await this.em.transaction(async (manager) => {
      const lockedSession = await manager.findOne(ChatSessionEntity, {
        where: { id: args.sessionId, deleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedSession) {
        throw new NotFoundException(`Chat session ${args.sessionId} not found`);
      }

      const sequenceRows: unknown = await manager.query(
        `SELECT COALESCE(MAX(sequence_no), 0) AS max_sequence
         FROM kh_chat_message
         WHERE session_id = $1`,
        [args.sessionId],
      );
      const sequenceNo = this.readMaxSequence(sequenceRows) + 1;

      await manager.save(
        manager.create(ChatMessageEntity, {
          id: messageId,
          sessionId: args.sessionId,
          role: ChatMessageRole.User,
          sequenceNo,
          turnId,
          content: args.question,
          metadata: {
            source: 'ask-sse',
            pending: true,
            knowledgeScope: args.knowledgeScope ?? 'knowledge',
          },
          createdAt: persistedAt,
        }),
      );

      await manager.update(ChatSessionEntity, args.sessionId, {
        title: this.normalizeTitle(args.question),
        lastMessage: args.question.slice(0, 500),
        messageCount: () => 'message_count + 1',
        updatedAt: persistedAt,
      });
    });

    return { messageId, turnId };
  }

  async persistAskResult(args: {
    sessionId: string;
    question: string;
    response: AskDocumentResponse;
    pendingQuestionId?: string;
    pendingTurnId?: string;
    onContextCompressionStatus?: (
      status: ConversationContextCompressionStatus,
    ) => void;
  }) {
    const persistedAt = new Date();
    const session = await this.getSession(args.sessionId);
    const qaRecordId = randomUUID();
    const turnId = randomUUID();
    const userMessageId = randomUUID();
    const assistantMessageId = randomUUID();
    let assistantSequence = 0;
    let persistedUserMessageId: string = userMessageId;
    let persistedTurnId: string = turnId;
    let alreadyFinalized = false;
    const reviewStatus = this.initialReviewStatus(args.response);

    await this.em.transaction(async (manager) => {
      const lockedSession = await manager.findOne(ChatSessionEntity, {
        where: { id: args.sessionId, deleted: false },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedSession) {
        throw new NotFoundException(`Chat session ${args.sessionId} not found`);
      }
      const pendingQuestion = args.pendingQuestionId
        ? await manager.findOne(ChatMessageEntity, {
            where: {
              id: args.pendingQuestionId,
              sessionId: args.sessionId,
              role: ChatMessageRole.User,
            },
            lock: { mode: 'pessimistic_write' },
          })
        : null;
      // 刷新恢复与旧请求可能同时完成；前一个事务已将 pending 标记为 false
      // 时，后一个请求直接幂等返回，不能再次创建助手消息。
      if (pendingQuestion && pendingQuestion.metadata?.pending !== true) {
        alreadyFinalized = true;
        return;
      }

      const sequenceRows: unknown = await manager.query(
        `SELECT COALESCE(MAX(sequence_no), 0) AS max_sequence
         FROM kh_chat_message
         WHERE session_id = $1`,
        [args.sessionId],
      );
      const maxSequence = this.readMaxSequence(sequenceRows);
      const firstSequence = pendingQuestion
        ? pendingQuestion.sequenceNo
        : maxSequence + 1;
      // 待处理问题后可能已经存在其他消息（例如恢复请求与新问题并发），
      // 助手消息使用当前会话的下一个可用序号，避免唯一索引冲突。
      const nextAssistantSequence = pendingQuestion
        ? Math.max(maxSequence + 1, firstSequence + 1)
        : firstSequence + 1;
      const actualUserMessageId = pendingQuestion?.id ?? userMessageId;
      const actualTurnId =
        pendingQuestion?.turnId ?? args.pendingTurnId ?? turnId;
      persistedUserMessageId = actualUserMessageId;
      persistedTurnId = actualTurnId;

      if (pendingQuestion) {
        pendingQuestion.metadata = {
          ...(pendingQuestion.metadata ?? {}),
          source: 'ask-sse',
          pending: false,
        };
        await manager.save(pendingQuestion);
      } else {
        await manager.save(
          manager.create(ChatMessageEntity, {
            id: actualUserMessageId,
            sessionId: args.sessionId,
            role: ChatMessageRole.User,
            sequenceNo: firstSequence,
            turnId: actualTurnId,
            content: args.question,
            metadata: { source: 'ask-sse', pending: false },
            createdAt: persistedAt,
          }),
        );
      }

      await manager.save(
        manager.create(ChatMessageEntity, {
          id: assistantMessageId,
          sessionId: args.sessionId,
          role: ChatMessageRole.Assistant,
          sequenceNo: nextAssistantSequence,
          turnId: actualTurnId,
          content: args.response.answer,
          citations: args.response.citations,
          retrieval: args.response.retrieval,
          metadata: {
            confidence: args.response.confidence,
            insufficientEvidence: args.response.insufficientEvidence,
            llm: args.response.llm,
            durationMs: args.response.durationMs ?? null,
            firstTextMs: args.response.firstTextMs ?? null,
            auditId: args.response.observability?.auditId,
            stages: args.response.stages,
            apps: args.response.apps,
            // 代码问答的证据与调用链保存在消息元数据中，历史会话重新打开时可恢复代码面板。
            code: args.response.code ?? null,
            multiIntent: args.response.multiIntent ?? null,
            qaRecordId,
            langfuseTraceId: args.response.observability?.traceId ?? null,
            feedbackRating: null,
            reviewStatus,
          },
          createdAt: persistedAt,
        }),
      );
      assistantSequence = nextAssistantSequence;

      await manager.save(
        manager.create(QaRecordEntity, {
          id: qaRecordId,
          sessionId: args.sessionId,
          question: args.question,
          answer: args.response.answer,
          citations: args.response.citations,
          confidence: args.response.confidence,
          insufficientEvidence: args.response.insufficientEvidence,
          retrieval: args.response.retrieval,
          llm: args.response.llm,
          // QaRecord 不新增列，沿用 JSONB retrieval 保存对本次代码分析的概要；完整源码片段仍在消息元数据里。
          langfuseTraceId: args.response.observability?.traceId ?? null,
          feedbackRating: null,
          feedbackComment: null,
          feedbackCreatedAt: null,
          reviewStatus,
          reviewComment: null,
          reviewedAt: null,
          createdAt: persistedAt,
        }),
      );

      if (args.response.code?.citations.length) {
        await manager.save(
          args.response.code.citations.map((citation) =>
            manager.create(CodeEvidenceEntity, {
              id: randomUUID(),
              qaRecordId,
              repositoryId: citation.repositoryId,
              sourceRevision: args.response.code?.sourceRevision ?? 0,
              commitSha: args.response.code?.commitSha ?? null,
              relativePath: citation.relativePath,
              language: citation.language,
              symbolKind: citation.symbolKind,
              qualifiedName: citation.qualifiedName,
              startLine: citation.startLine,
              endLine: citation.endLine,
              signature: citation.signature,
              content: citation.content,
              score: citation.score,
            }),
          ),
        );
      }

      await manager.update(ChatSessionEntity, args.sessionId, {
        title: this.normalizeTitle(args.question),
        lastMessage: args.response.answer.slice(0, 500),
        // 用户问题已在流开始前写入；旧调用（没有 pendingQuestionId）仍需一次性增加两条。
        messageCount: () =>
          pendingQuestion ? 'message_count + 1' : 'message_count + 2',
        qaCount: () => 'qa_count + 1',
        updatedAt: persistedAt,
      });
    });

    if (alreadyFinalized) {
      return { qaRecordId: '' };
    }

    // 补参提示只是当前问答的暂停点，不是可沉淀的业务结论。跳过记忆抽取和
    // 上下文压缩，避免这些后台模型调用延迟 SSE 结束，令表单长时间显示“检索中”。
    const awaitingMcpInput = args.response.retrieval.agent?.rounds.some(
      (round) => round.steps.some((step) => Boolean(step.inputRequestId)),
    );
    if (
      awaitingMcpInput ||
      ['waiting_input', 'clarification'].includes(
        args.response.multiIntent?.status ?? '',
      )
    ) {
      return { qaRecordId };
    }

    const memoryQuestion = (args.response.multiIntent?.plan.tasks ?? [])
      .filter((task) => task.type === 'memory_update')
      .reduce(
        (question, task) => question.replace(task.sourceText, ''),
        args.question,
      );
    void this.memoryService
      .extractAndSaveFromQa({
        userId: session.userId,
        sessionId: args.sessionId,
        question: memoryQuestion,
        answer: args.response.answer,
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`用户记忆保存失败，已跳过：${message}`);
      });

    try {
      await this.langfuse.span(
        'memory.short_term.extract',
        {
          input: {
            sessionId: args.sessionId,
            turnId: persistedTurnId,
            sourceSequence: assistantSequence,
          },
          captureOutput: false,
        },
        () =>
          this.shortTermMemory.extractAndSaveFromQa({
            sessionId: args.sessionId,
            userId: session.userId,
            question: memoryQuestion,
            answer: args.response.answer,
            turnId: persistedTurnId,
            sourceMessageIds: [persistedUserMessageId, assistantMessageId],
            sourceSequence: assistantSequence,
          }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`短时记忆保存失败，已跳过：${message}`);
    }

    return { qaRecordId };
  }

  async listCodeEvidence(id: string, userId?: string) {
    const record = await this.getQaRecord(id);
    await this.assertSessionOwnership(record.sessionId, userId);
    return this.em.find(CodeEvidenceEntity, {
      where: { qaRecordId: id },
      order: { startLine: 'ASC' },
    });
  }

  /** @description 多意图补参完成后更新原助手消息，不新增重复问答；重复确认同样幂等。 */
  async persistIntentContinuation(
    sessionId: string,
    userId: string,
    response: AskDocumentResponse,
  ) {
    await this.assertSessionOwnership(sessionId, userId);
    await this.em.transaction(async (manager) => {
      await manager.query(
        'SELECT id FROM kh_chat_session WHERE id = $1 FOR UPDATE',
        [sessionId],
      );
      const rows: Array<{ id: string; metadata: Record<string, any> }> =
        await manager.query(
          `SELECT id, metadata FROM kh_chat_message WHERE session_id = $1 AND metadata->'multiIntent'->>'runId' = $2 LIMIT 1`,
          [sessionId, response.multiIntent?.runId],
        );
      const message = rows[0];
      if (!message) throw new NotFoundException('多意图原始回答不存在');
      const original = await manager.findOneByOrFail(ChatMessageEntity, {
        id: message.id,
      });
      Object.assign(original, {
        content: response.answer,
        citations: response.citations,
        retrieval: response.retrieval,
        metadata: {
          ...message.metadata,
          apps: response.apps ?? message.metadata.apps,
          multiIntent: response.multiIntent,
          confidence: response.confidence,
          insufficientEvidence: response.insufficientEvidence,
        },
      });
      await manager.save(original);
      if (message.metadata?.qaRecordId) {
        const record = await manager.findOneByOrFail(QaRecordEntity, {
          id: String(message.metadata.qaRecordId),
        });
        Object.assign(record, {
          answer: response.answer,
          citations: response.citations,
          retrieval: response.retrieval,
          confidence: response.confidence,
          insufficientEvidence: response.insufficientEvidence,
        });
        await manager.save(record);
      }
      await manager.update(ChatSessionEntity, sessionId, {
        lastMessage: response.answer.slice(0, 500),
        updatedAt: new Date(),
      });
    });
  }

  async ensureMcpContinuation(args: {
    sessionId: string;
    userId: string;
    requestId: string;
    app?: import('../mcp/mcp-app').AppCard;
    answer: string;
  }) {
    await this.assertSessionOwnership(args.sessionId, args.userId);
    return this.em.transaction(async (manager) => {
      await manager.query(
        `SELECT id FROM kh_chat_session WHERE id = $1 FOR UPDATE`,
        [args.sessionId],
      );
      const existing: unknown = await manager.query(
        `SELECT id FROM kh_chat_message
         WHERE session_id = $1
           AND metadata ->> 'mcpInputRequestId' = $2
         LIMIT 1`,
        [args.sessionId, args.requestId],
      );
      if (Array.isArray(existing) && existing.length) {
        return { messageId: String((existing[0] as { id: unknown }).id) };
      }
      const sequenceRows: unknown = await manager.query(
        `SELECT COALESCE(MAX(sequence_no), 0) AS max_sequence
         FROM kh_chat_message WHERE session_id = $1`,
        [args.sessionId],
      );
      const messageId = randomUUID();
      await manager.save(
        manager.create(ChatMessageEntity, {
          id: messageId,
          sessionId: args.sessionId,
          role: ChatMessageRole.Assistant,
          sequenceNo: this.readMaxSequence(sequenceRows) + 1,
          content: args.answer,
          metadata: {
            source: 'mcp-input-continuation',
            mcpInputRequestId: args.requestId,
            apps: args.app ? [args.app] : undefined,
          },
          createdAt: new Date(),
        }),
      );
      await manager.update(ChatSessionEntity, args.sessionId, {
        lastMessage: args.answer.slice(0, 500),
        messageCount: () => 'message_count + 1',
        updatedAt: new Date(),
      });
      return { messageId };
    });
  }

  private async assertSessionOwnership(id: string, userId?: string) {
    const session = await this.getSession(id);
    if (!userId || session.userId !== userId) {
      throw new ForbiddenException('Chat session does not belong to user');
    }
    return session;
  }

  private assertShortTermMemoryManagementEnabled() {
    if (!this.shortTermMemory.managementApiEnabled) {
      throw new NotFoundException('Short-term memory management is disabled');
    }
  }

  async submitQaFeedback(
    id: string,
    dto: SubmitQaFeedbackDto,
    userId?: string,
  ) {
    const record = await this.getQaRecord(id);
    await this.assertSessionOwnership(record.sessionId, userId);
    const cancelled = dto.rating === 0;
    record.feedbackRating = cancelled ? null : dto.rating;
    record.feedbackComment = cancelled ? null : dto.comment?.trim() || null;
    record.feedbackCreatedAt = cancelled ? null : new Date();
    record.reviewStatus = dto.rating < 0 ? 'queued' : 'not_required';
    record.reviewComment = null;
    record.reviewedAt = null;
    await this.em.save(record);

    await this.updateAssistantEvaluationMetadata(record);
    this.langfuse.scoreTrace(record.langfuseTraceId ?? undefined, [
      {
        name: 'user.feedback',
        value:
          dto.rating === 0
            ? 'cancelled'
            : dto.rating > 0
              ? 'positive'
              : 'negative',
        comment: record.feedbackComment ?? undefined,
        metadata: { qaRecordId: record.id },
      },
    ]);

    return this.evaluationState(record);
  }

  async reviewQaRecord(id: string, dto: ReviewQaRecordDto, _userId?: string) {
    const record = await this.getQaRecord(id);
    record.reviewStatus = dto.status;
    record.reviewComment = dto.comment?.trim() || null;
    record.reviewedAt = new Date();
    await this.em.save(record);

    await this.updateAssistantEvaluationMetadata(record);
    this.langfuse.scoreTrace(record.langfuseTraceId ?? undefined, [
      {
        name: 'quality.manual_review',
        value: dto.status,
        comment: record.reviewComment ?? undefined,
        metadata: { qaRecordId: record.id },
      },
    ]);

    return this.evaluationState(record);
  }

  private async getQaRecord(id: string) {
    const record = await this.em.findOne(QaRecordEntity, { where: { id } });
    if (!record) throw new NotFoundException(`QA record ${id} not found`);
    return record;
  }

  private initialReviewStatus(response: AskDocumentResponse): QaReviewStatus {
    if (
      response.confidence === 'low' ||
      response.insufficientEvidence ||
      response.llm.fallbackReason === 'provider_error'
    ) {
      return 'queued';
    }
    return 'not_required';
  }

  private evaluationState(record: QaRecordEntity) {
    return {
      qaRecordId: record.id,
      feedbackRating: record.feedbackRating ?? null,
      feedbackComment: record.feedbackComment ?? null,
      feedbackCreatedAt: record.feedbackCreatedAt ?? null,
      reviewStatus: record.reviewStatus,
      reviewComment: record.reviewComment ?? null,
      reviewedAt: record.reviewedAt ?? null,
    };
  }

  private async updateAssistantEvaluationMetadata(record: QaRecordEntity) {
    const metadata = JSON.stringify({
      feedbackRating: record.feedbackRating ?? null,
      feedbackComment: record.feedbackComment ?? null,
      reviewStatus: record.reviewStatus,
      reviewComment: record.reviewComment ?? null,
    });
    await this.em.query(
      `UPDATE kh_chat_message
       SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb
       WHERE session_id = $2 AND metadata->>'qaRecordId' = $3`,
      [metadata, record.sessionId, record.id],
    );
  }

  private readMaxSequence(rows: unknown) {
    if (!Array.isArray(rows)) return 0;
    const firstRow: unknown = rows[0];
    if (
      typeof firstRow !== 'object' ||
      firstRow === null ||
      !('max_sequence' in firstRow)
    ) {
      return 0;
    }
    const value = firstRow.max_sequence;
    if (typeof value !== 'string' && typeof value !== 'number') return 0;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  private normalizeTitle(title?: string) {
    const normalized = title?.trim();
    if (!normalized) return '新的知识问答';
    return normalized.slice(0, 120);
  }
}
