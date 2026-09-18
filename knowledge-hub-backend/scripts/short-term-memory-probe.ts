import { ShortTermMemoryService } from '../src/memory/short-term-memory.service';
import { RedisService } from '../src/redis/redis.service';

async function main() {
  const shortTermConfig = {
    enabled: true,
    redisUrl:
      process.env.SHORT_TERM_MEMORY_REDIS_URL ??
      'redis://:memory_redis_123456@localhost:6379/0',
    keyPrefix: 'kh:stm:probe:v1',
    ttlSeconds: 120,
    maxItems: 4,
    retrievalLimit: 4,
    maxChars: 1000,
    extractionTimeoutMs: 1000,
    connectTimeoutMs: 1500,
    failOpen: false,
    llmExtractionEnabled: false,
    managementApiEnabled: true,
  };
  const configService = {
    get: (namespace: string) => {
      if (namespace === 'shortTermMemory') return shortTermConfig;
      if (namespace === 'retrieval') {
        return { answer: { enabled: false, apiKey: '', model: 'disabled' } };
      }
      return undefined;
    },
  };
  const langfuse = {
    span: <T>(_name: string, _attributes: unknown, operation: () => T): T =>
      operation(),
  };
  const redis = new RedisService(configService as never);
  await redis.onModuleInit();
  const health = await redis.health();
  if (!health.available) throw new Error('memory-redis health check failed');

  const service = new ShortTermMemoryService(
    configService as never,
    redis,
    langfuse as never,
  );
  const sessionId = `probe-${Date.now()}`;
  try {
    await service.extractAndSaveFromQa({
      sessionId,
      question: '接下来回答统一使用中文，不要使用英文',
      answer: '好的。',
      turnId: 'probe-turn',
      sourceMessageIds: ['probe-user', 'probe-assistant'],
      sourceSequence: 2,
    });
    const memories = await service.listSession(sessionId);
    const retrieved = await service.retrieveForQuery({
      sessionId,
      query: '后续回答用什么语言？',
    });
    if (memories.length !== 1) {
      throw new Error(`expected one memory, received ${memories.length}`);
    }
    if (memories[0].key !== 'constraint.answer_language') {
      throw new Error(`unexpected memory key: ${memories[0].key}`);
    }
    if (
      !retrieved.length ||
      !service.formatForPrompt(retrieved).includes('中文')
    ) {
      throw new Error('memory retrieval did not return the stored constraint');
    }
    console.log(
      JSON.stringify({
        health,
        stored: memories.length,
        retrieved: retrieved.length,
        expiresAt: memories[0].expiresAt,
      }),
    );
  } finally {
    await service.clearSession(sessionId);
    await redis.onModuleDestroy();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
