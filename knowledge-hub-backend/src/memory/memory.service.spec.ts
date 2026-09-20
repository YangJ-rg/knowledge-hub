import { MemoryService } from './memory.service';

describe('MemoryService', () => {
  const createService = () => {
    const em = {
      find: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
      create: jest.fn((_: unknown, entity: unknown) => entity),
      save: jest.fn(async (entity: unknown) => entity),
      createQueryBuilder: jest.fn(),
    };
    const configService = {
      get: jest.fn(() => ({
        answer: {
          enabled: false,
          apiKey: '',
          model: 'qwen-plus',
          temperature: 0,
        },
      })),
    };

    const service = new MemoryService(em as never, configService as never);
    return { service, em };
  };

  it('retrieves only memories matched by query terms', async () => {
    const { service, em } = createService();
    em.find.mockResolvedValueOnce([
      {
        id: 'memory-1',
        userId: 'u1',
        memoryType: 'preference',
        content: '用户希望回答尽量简洁。',
        keywords: ['简洁', '回答'],
        importance: 0.8,
        confidence: 0.9,
      },
      {
        id: 'memory-2',
        userId: 'u1',
        memoryType: 'project',
        content: '用户正在开发文档管理模块。',
        keywords: ['文档管理'],
        importance: 0.8,
        confidence: 0.8,
      },
    ]);

    const results = await service.retrieveForQuery({
      userId: 'u1',
      query: '我的回答偏好是什么，要简洁吗？',
    });

    expect(results).toHaveLength(1);
    expect(results[0].memory.id).toBe('memory-1');
    expect(em.update).toHaveBeenCalledWith(
      expect.any(Function),
      ['memory-1'],
      expect.objectContaining({ lastAccessedAt: expect.any(Date) }),
    );
  });

  it('retrieves preference memories for generic preference recall questions', async () => {
    const { service, em } = createService();
    em.find.mockResolvedValueOnce([
      {
        id: 'memory-1',
        userId: 'u1',
        memoryType: 'preference',
        content: '用户希望回答尽量简洁。',
        keywords: ['简洁', '回答'],
        importance: 0.8,
        confidence: 0.9,
      },
      {
        id: 'memory-2',
        userId: 'u1',
        memoryType: 'project',
        content: '用户正在开发文档管理模块。',
        keywords: ['文档管理'],
        importance: 0.9,
        confidence: 0.9,
      },
    ]);

    const results = await service.retrieveForQuery({
      userId: 'u1',
      query: '你还记得我的偏好吗？',
    });

    expect(results).toHaveLength(1);
    expect(results[0].memory.id).toBe('memory-1');
    expect(em.update).toHaveBeenCalledWith(
      expect.any(Function),
      ['memory-1'],
      expect.objectContaining({ lastAccessedAt: expect.any(Date) }),
    );
  });

  it('extracts explicit memory with local rules when LLM is disabled', async () => {
    const { service, em } = createService();
    em.find.mockResolvedValueOnce([]);

    const results = await service.extractAndSaveFromQa({
      userId: 'u1',
      sessionId: 's1',
      question: '记住：我喜欢简洁直接的回答',
      answer: '好的，我会记住。',
    });

    expect(results).toHaveLength(1);
    expect(em.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        memoryType: 'preference',
        content: '我喜欢简洁直接的回答',
        source: 'chat',
        sourceSessionId: 's1',
      }),
    );
  });

  it.each([
    '我很喜欢简洁直接的回答',
    '我非常喜欢简洁直接的回答',
    '我不太喜欢冗长的回答',
  ])('extracts natural preference statement: %s', async (question) => {
    const { service, em } = createService();
    em.find.mockResolvedValueOnce([]);

    const results = await service.extractAndSaveFromQa({
      userId: 'u1',
      sessionId: 's1',
      question,
      answer: '好的，我会记住。',
    });

    expect(results).toHaveLength(1);
    expect(em.save).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        memoryType: 'preference',
        content: question,
      }),
    );
  });
});
