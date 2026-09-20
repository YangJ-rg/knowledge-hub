import { SHORT_TERM_MEMORY_CONFIG_NAMESPACE } from '../config/short-term-memory.config';
import { RETRIEVAL_CONFIG_NAMESPACE } from '../config/retrieval.config';
import { ShortTermMemoryService } from './short-term-memory.service';

describe('ShortTermMemoryService', () => {
  const createService = (readValues: string[] = []) => {
    const client = {
      eval: jest.fn().mockResolvedValue(readValues),
      hget: jest.fn().mockResolvedValue(null),
      hdel: jest.fn().mockResolvedValue(1),
      del: jest.fn().mockResolvedValue(1),
      pipeline: jest.fn(() => ({
        hset: jest.fn().mockReturnThis(),
        expire: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      })),
    };
    const redis = {
      run: jest.fn((operation: (value: unknown) => unknown) =>
        operation(client),
      ),
    };
    const config = {
      get: jest.fn((namespace: string) => {
        if (namespace === SHORT_TERM_MEMORY_CONFIG_NAMESPACE) {
          return {
            enabled: true,
            redisUrl: 'redis://localhost:6379/0',
            keyPrefix: 'kh:stm:test',
            ttlSeconds: 3600,
            maxItems: 32,
            retrievalLimit: 8,
            maxChars: 3000,
            extractionTimeoutMs: 1000,
            connectTimeoutMs: 500,
            failOpen: true,
            llmExtractionEnabled: false,
            managementApiEnabled: true,
          };
        }
        if (namespace === RETRIEVAL_CONFIG_NAMESPACE) {
          return { answer: { enabled: false, apiKey: '', model: 'test' } };
        }
        return undefined;
      }),
    };
    const langfuse = {
      span: jest.fn((_name, _attributes, operation) => operation()),
    };
    const service = new ShortTermMemoryService(
      config as never,
      redis as never,
      langfuse as never,
    );
    return { service, client, redis, langfuse };
  };

  const stored = (overrides: Record<string, unknown> = {}) => {
    const now = Date.now();
    return JSON.stringify({
      key: 'constraint.answer_language',
      type: 'constraint',
      content: '后续回答统一使用中文',
      keywords: ['中文', '回答'],
      importance: 0.9,
      confidence: 0.9,
      sourceMessageIds: [],
      sourceSequence: 2,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 3600_000).toISOString(),
      expiresAtMs: now + 3600_000,
      updatedAtMs: now,
      ...overrides,
    });
  };

  it('extracts an explicit session constraint and persists its sequence', async () => {
    const { service, client } = createService();

    const operations = await service.extractAndSaveFromQa({
      sessionId: 'session-1',
      question: '接下来回答统一使用中文，不要使用英文',
      answer: '好的。',
      turnId: 'turn-1',
      sourceMessageIds: ['m1', 'm2'],
      sourceSequence: 8,
    });

    expect(operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'upsert',
          type: 'constraint',
          key: 'constraint.answer_language',
        }),
      ]),
    );
    const payload = JSON.parse(String(client.eval.mock.calls[0][6]));
    expect(payload[0]).toEqual(
      expect.objectContaining({
        sourceSequence: 8,
        value: expect.objectContaining({
          sourceTurnId: 'turn-1',
          sourceMessageIds: ['m1', 'm2'],
        }),
      }),
    );
  });

  it('ranks recent corrections and formats a bounded prompt', async () => {
    const { service } = createService([
      stored(),
      stored({
        key: 'correction.latest',
        type: 'correction',
        content: '刚才说错了，当前文件是员工手册',
        keywords: ['当前文件', '员工手册'],
        importance: 0.95,
      }),
    ]);

    const results = await service.retrieveForQuery({
      sessionId: 'session-1',
      query: '当前文件是什么？',
    });

    expect(results[0].memory.key).toBe('correction.latest');
    expect(service.formatForPrompt(results)).toContain('员工手册');
  });

  it('supports clearing the whole session and deleting one memory key', async () => {
    const { service, client } = createService();

    await expect(service.clearSession('session-1')).resolves.toBe(true);
    await expect(
      service.remove('session-1', 'constraint.answer_language'),
    ).resolves.toBe(true);

    expect(client.del).toHaveBeenCalledWith(
      expect.stringContaining('kh:stm:test:'),
    );
    expect(client.hdel).toHaveBeenCalledWith(
      expect.any(String),
      'constraint.answer_language',
    );
  });

  it('skips extraction for ordinary questions without a short-term memory signal', async () => {
    const { service, client } = createService();

    await expect(
      service.extractAndSaveFromQa({
        sessionId: 'session-1',
        question: '知识图谱索引如何构建？',
        answer: '系统会先解析文档，再写入索引。',
      }),
    ).resolves.toEqual([]);

    expect(client.eval).not.toHaveBeenCalled();
  });

  it('keeps the local clear fallback when the LLM is unavailable', async () => {
    const { service, client } = createService();

    await service.extractAndSaveFromQa({
      sessionId: 'session-1',
      question: '请清除本会话的短时记忆',
      answer: '好的，已处理。',
    });

    const payload = JSON.parse(String(client.eval.mock.calls[0][6]));
    expect(payload).toEqual([{ action: 'clear' }]);
  });
});
