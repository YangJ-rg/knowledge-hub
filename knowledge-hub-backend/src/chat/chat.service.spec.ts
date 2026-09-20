import { ChatService } from './chat.service';
import { ForbiddenException } from '@nestjs/common';

describe('ChatService evaluation feedback', () => {
  const createService = (recordOverrides: Record<string, unknown> = {}) => {
    const record = {
      id: 'qa-1',
      sessionId: 'session-1',
      langfuseTraceId: 'trace-1',
      feedbackRating: null,
      feedbackComment: null,
      feedbackCreatedAt: null,
      reviewStatus: 'not_required',
      reviewComment: null,
      reviewedAt: null,
      ...recordOverrides,
    };
    const em = {
      findOne: jest.fn().mockResolvedValue(record),
      find: jest.fn().mockResolvedValue([]),
      save: jest.fn((value: unknown) => Promise.resolve(value)),
      query: jest.fn().mockResolvedValue([]),
      createQueryBuilder: jest.fn(),
    };
    const langfuse = {
      scoreTrace: jest.fn().mockReturnValue(true),
      span: jest.fn((_name, _attributes, operation) => operation()),
    };
    const service = new ChatService(
      em as never,
      {} as never,
      langfuse as never,
      { compactIfNeeded: jest.fn().mockResolvedValue(false) } as never,
      {
        clearSession: jest.fn(),
        listSession: jest.fn(),
        remove: jest.fn(),
      } as never,
    );
    return { service, em, langfuse, record };
  };

  it('persists negative feedback, queues review and scores its trace', async () => {
    const { service, em, langfuse, record } = createService();
    em.findOne
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce({ id: 'session-1', userId: 'user-1' });
    const result = await service.submitQaFeedback(
      'qa-1',
      {
        rating: -1,
        comment: '第二段没有证据支持',
      },
      'user-1',
    );

    expect(record).toEqual(
      expect.objectContaining({
        feedbackRating: -1,
        feedbackComment: '第二段没有证据支持',
        reviewStatus: 'queued',
      }),
    );
    expect(em.query).toHaveBeenCalled();
    expect(langfuse.scoreTrace).toHaveBeenCalledWith('trace-1', [
      expect.objectContaining({ name: 'user.feedback', value: 'negative' }),
    ]);
    expect(result.reviewStatus).toBe('queued');
  });

  it('clears persisted feedback when rating is cancelled', async () => {
    const { service, em, langfuse, record } = createService({
      feedbackRating: 1,
      feedbackComment: '回答有帮助',
      feedbackCreatedAt: new Date(),
    });
    em.findOne
      .mockResolvedValueOnce(record)
      .mockResolvedValueOnce({ id: 'session-1', userId: 'user-1' });

    const result = await service.submitQaFeedback(
      'qa-1',
      { rating: 0 },
      'user-1',
    );

    expect(record).toEqual(
      expect.objectContaining({
        feedbackRating: null,
        feedbackComment: null,
        feedbackCreatedAt: null,
        reviewStatus: 'not_required',
      }),
    );
    expect(em.query).toHaveBeenCalled();
    expect(langfuse.scoreTrace).toHaveBeenCalledWith('trace-1', [
      expect.objectContaining({ name: 'user.feedback', value: 'cancelled' }),
    ]);
    expect(result.feedbackRating).toBeNull();
  });

  it('marks a pending question as cancelled so it cannot auto-resume', async () => {
    const pendingMessage = {
      id: 'pending-1',
      sessionId: 'session-1',
      role: 'user',
      metadata: { pending: true },
    };
    const { service, em } = createService();
    em.findOne
      .mockResolvedValueOnce({ id: 'session-1', userId: 'user-1' })
      .mockResolvedValueOnce(pendingMessage);

    const result = await service.cancelPendingQuestion(
      'session-1',
      'pending-1',
      'user-1',
    );

    expect(result).toEqual({ messageId: 'pending-1', cancelled: true });
    expect(pendingMessage.metadata).toMatchObject({
      pending: false,
      cancelled: true,
    });
    expect(em.save).toHaveBeenCalledWith(pendingMessage);
  });

  it('cancels every active pending question in a session', async () => {
    const pendingMessage = {
      id: 'pending-1',
      sessionId: 'session-1',
      role: 'user',
      metadata: { pending: true },
    };
    const { service, em } = createService();
    em.findOne.mockResolvedValueOnce({ id: 'session-1', userId: 'user-1' });
    em.find.mockResolvedValueOnce([
      pendingMessage,
      { id: 'complete-1', metadata: { pending: false } },
    ]);

    const result = await service.cancelActivePendingQuestions(
      'session-1',
      'user-1',
    );

    expect(result).toEqual({ cancelled: 1, messageIds: ['pending-1'] });
    expect(pendingMessage.metadata).toMatchObject({
      pending: false,
      cancelled: true,
    });
    expect(em.save).toHaveBeenCalledWith(pendingMessage);
  });

  it('records human review as a Langfuse score', async () => {
    const { service, langfuse } = createService({ reviewStatus: 'queued' });
    const result = await service.reviewQaRecord('qa-1', {
      status: 'approved',
      comment: '引用可支持回答',
    });

    expect(result.reviewStatus).toBe('approved');
    expect(langfuse.scoreTrace).toHaveBeenCalledWith('trace-1', [
      expect.objectContaining({
        name: 'quality.manual_review',
        value: 'approved',
      }),
    ]);
  });

  it('orders the paginated QA list by the entity property path', async () => {
    const { service, em } = createService();
    const qb = {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    em.createQueryBuilder = jest.fn().mockReturnValue(qb);

    await service.listQaRecords({ page: 1, pageSize: 20 });

    expect(qb.orderBy).toHaveBeenCalledWith('record.createdAt', 'DESC');
  });

  it('rejects a session owned by a different user', async () => {
    const { service, em } = createService({ userId: 'user-a' });
    em.findOne.mockResolvedValueOnce({
      id: 'session-1',
      userId: 'user-a',
      deleted: false,
    });

    await expect(
      service.ensureSession({ sessionId: 'session-1', userId: 'user-b' }),
    ).rejects.toThrow('Chat session session-1 not found');
  });

  it('assigns stable message sequences and schedules context compaction', async () => {
    const session = {
      id: 'session-1',
      userId: 'user-a',
      deleted: false,
    };
    const manager = {
      findOne: jest.fn().mockResolvedValue(session),
      query: jest.fn().mockResolvedValue([{ max_sequence: 6 }]),
      create: jest.fn((_entity, value) => value),
      save: jest.fn((value) => Promise.resolve(value)),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const em = {
      findOne: jest.fn().mockResolvedValue(session),
      transaction: jest.fn((fn) => fn(manager)),
    };
    const memoryService = {
      extractAndSaveFromQa: jest.fn().mockResolvedValue([]),
    };
    const onContextCompressionStatus = jest.fn();
    const context = {
      compactIfNeeded: jest.fn(
        async (
          _sessionId: string,
          lifecycle?: {
            onCompressionStatus?: (status: {
              phase: string;
              reason: string;
            }) => void;
          },
        ) => {
          lifecycle?.onCompressionStatus?.({
            phase: 'started',
            reason: 'soft_threshold',
          });
          return true;
        },
      ),
    };
    const shortTermMemory = {
      extractAndSaveFromQa: jest.fn().mockResolvedValue([]),
      clearSession: jest.fn().mockResolvedValue(true),
    };
    const service = new ChatService(
      em as never,
      memoryService as never,
      {
        scoreTrace: jest.fn(),
        span: jest.fn((_name, _attributes, operation) => operation()),
      } as never,
      context as never,
      shortTermMemory as never,
    );

    await service.persistAskResult({
      sessionId: 'session-1',
      question: '那深圳呢？',
      response: {
        query: '那深圳呢？',
        answer: '深圳标准如下。[1]',
        citations: [],
        confidence: 'medium',
        insufficientEvidence: false,
        retrieval: {
          mode: 'auto',
          plan: 'hybridOnly',
          vectorHits: 1,
          bm25Hits: 1,
          graphHits: 0,
          rrfCandidates: 1,
          reranked: 1,
          returned: 1,
          crossEncoderEnabled: false,
        },
        llm: { enabled: true },
      },
      onContextCompressionStatus,
    });

    const messageCreates = manager.create.mock.calls
      .map((call) => call[1] as Record<string, unknown>)
      .filter((value) => value.role === 'user' || value.role === 'assistant');
    expect(messageCreates.map((value) => value.sequenceNo)).toEqual([7, 8]);
    expect(messageCreates[0].turnId).toBe(messageCreates[1].turnId);
    expect(context.compactIfNeeded).toHaveBeenCalledWith('session-1', {
      onCompressionStatus: onContextCompressionStatus,
    });
    expect(onContextCompressionStatus).toHaveBeenCalledWith({
      phase: 'started',
      reason: 'soft_threshold',
    });
    expect(shortTermMemory.extractAndSaveFromQa).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-1',
        question: '那深圳呢？',
        sourceSequence: 8,
        sourceMessageIds: expect.any(Array),
      }),
    );
  });
});
