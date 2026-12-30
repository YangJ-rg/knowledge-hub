import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOpenAI } from '@langchain/openai';
import { createHash } from 'node:crypto';
import {
  SHORT_TERM_MEMORY_CONFIG_NAMESPACE,
  type ShortTermMemoryConfig,
} from '../config/short-term-memory.config';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import {
  SHORT_TERM_MEMORY_EXTRACTION_PROMPT,
  SHORT_TERM_MEMORY_EXTRACTION_SCHEMA,
  type ShortTermMemoryExtractionStructuredOutput,
} from '../prompts/short-term-memory.prompt';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import { RedisService } from '../redis/redis.service';
import { LangfuseService } from '../observability/langfuse.service';
import type {
  ShortTermMemoryExtractionInput,
  ShortTermMemoryItem,
  ShortTermMemoryOperation,
  ShortTermMemoryRetrievalItem,
  ShortTermMemoryType,
  StoredShortTermMemoryItem,
} from './short-term-memory.types';
import { AgentSecurityService } from '../security/agent-security.service';

const MUTATE_SCRIPT = `
local key = KEYS[1]
local ttl = tonumber(ARGV[1])
local maxItems = tonumber(ARGV[2])
local nowMs = tonumber(ARGV[3])
local operations = cjson.decode(ARGV[4])
local expiresAt = ARGV[5]
local existingRows = redis.call('HGETALL', key)
local current = {}

for index = 1, #existingRows, 2 do
  local field = existingRows[index]
  local ok, item = pcall(cjson.decode, existingRows[index + 1])
  if not ok or not item.expiresAtMs or tonumber(item.expiresAtMs) <= nowMs then
    redis.call('HDEL', key, field)
  else
    item.expiresAtMs = nowMs + ttl * 1000
    item.expiresAt = expiresAt
    redis.call('HSET', key, field, cjson.encode(item))
    current[field] = item
  end
end

for _, operation in ipairs(operations) do
  if operation.action == 'clear' then
    redis.call('DEL', key)
    return 0
  end

  local field = operation.key
  local old = current[field]
  local oldSequence = old and tonumber(old.sourceSequence or 0) or 0
  local newSequence = tonumber(operation.sourceSequence or 0)
  if not old or newSequence >= oldSequence then
    if operation.action == 'delete' then
      redis.call('HDEL', key, field)
      current[field] = nil
    else
      if old and old.createdAt then
        operation.value.createdAt = old.createdAt
      end
      redis.call('HSET', key, field, cjson.encode(operation.value))
      current[field] = operation.value
    end
  end
end

local ranked = {}
for field, item in pairs(current) do
  local ageRatio = math.max(0, math.min(1, (nowMs - tonumber(item.updatedAtMs or nowMs)) / (ttl * 1000)))
  local score = tonumber(item.importance or 0.5) * 0.45 + tonumber(item.confidence or 0.5) * 0.25 + (1 - ageRatio) * 0.30
  table.insert(ranked, { field = field, score = score })
end

table.sort(ranked, function(left, right) return left.score < right.score end)
for index = 1, math.max(0, #ranked - maxItems) do
  redis.call('HDEL', key, ranked[index].field)
end

if redis.call('HLEN', key) > 0 then redis.call('EXPIRE', key, ttl) end
return redis.call('HLEN', key)
`;

const READ_SCRIPT = `
local key = KEYS[1]
local ttl = tonumber(ARGV[1])
local nowMs = tonumber(ARGV[2])
local expiresAt = ARGV[3]
local rows = redis.call('HGETALL', key)
local result = {}
for index = 1, #rows, 2 do
  local field = rows[index]
  local value = rows[index + 1]
  local ok, item = pcall(cjson.decode, value)
  if not ok or not item.expiresAtMs or tonumber(item.expiresAtMs) <= nowMs then
    redis.call('HDEL', key, field)
  else
    item.expiresAtMs = nowMs + ttl * 1000
    item.expiresAt = expiresAt
    local refreshed = cjson.encode(item)
    redis.call('HSET', key, field, refreshed)
    table.insert(result, refreshed)
  end
end
if #result > 0 then redis.call('EXPIRE', key, ttl) end
return result
`;

@Injectable()
export class ShortTermMemoryService {
  private readonly logger = new Logger(ShortTermMemoryService.name);
  private readonly config: ShortTermMemoryConfig;
  private readonly llm: ChatOpenAI | null;
  private readonly allowedTypes = new Set<ShortTermMemoryType>([
    'entity',
    'constraint',
    'decision',
    'task',
    'correction',
    'fact',
  ]);

  constructor(
    configService: ConfigService,
    private readonly redis: RedisService,
    private readonly langfuse: LangfuseService,
    @Optional() private readonly security?: AgentSecurityService,
  ) {
    const config = configService.get<ShortTermMemoryConfig>(
      SHORT_TERM_MEMORY_CONFIG_NAMESPACE,
    );
    if (!config) throw new Error('短时记忆配置未加载');
    this.config = config;
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    this.llm = this.createLlm(retrievalConfig?.answer);
  }

  get managementApiEnabled() {
    return this.config.managementApiEnabled;
  }

  /** 返回指定会话仍有效的全部短时记忆，并刷新会话滑动 TTL。 */
  async listSession(sessionId: string): Promise<ShortTermMemoryItem[]> {
    if (!this.config.enabled || !sessionId.trim()) return [];
    const now = Date.now();
    const expiresAt = new Date(
      now + this.config.ttlSeconds * 1000,
    ).toISOString();
    const values = await this.redis.run(
      async (client) =>
        (await client.eval(
          READ_SCRIPT,
          1,
          this.sessionKey(sessionId),
          this.config.ttlSeconds,
          now,
          expiresAt,
        )) as string[],
      [] as string[],
    );

    return values
      .map((value) => this.parseStored(value))
      .filter((item): item is StoredShortTermMemoryItem => Boolean(item))
      .sort((left, right) => right.updatedAtMs - left.updatedAtMs)
      .map((item) => this.publicItem(item));
  }

  /**
   * 从当前会话召回工作记忆。排序同时考虑关键词、类型优先级、重要度、置信度和时效；
   * 即使追问没有明显关键词，也会保留最近的高优先级约束与纠正。
   */
  async retrieveForQuery(options: {
    sessionId?: string | null;
    query: string;
    limit?: number;
  }): Promise<ShortTermMemoryRetrievalItem[]> {
    const sessionId = options.sessionId?.trim();
    if (!sessionId || !this.config.enabled) return [];
    const memories = await this.listSession(sessionId);
    const terms = this.extractTerms(options.query);
    const now = Date.now();
    const limit = Math.min(
      options.limit ?? this.config.retrievalLimit,
      this.config.retrievalLimit,
    );

    const results = memories
      .map((memory) => {
        const searchable =
          `${memory.content} ${memory.keywords.join(' ')}`.toLowerCase();
        const matchedTerms = terms.filter((term) =>
          searchable.includes(term.toLowerCase()),
        );
        const relevance = terms.length
          ? matchedTerms.length / Math.min(terms.length, 8)
          : 0;
        const ageMs = Math.max(0, now - Date.parse(memory.updatedAt));
        const recency = Math.max(
          0,
          1 - ageMs / (this.config.ttlSeconds * 1000),
        );
        const typeBoost =
          memory.type === 'correction'
            ? 0.18
            : memory.type === 'constraint'
              ? 0.12
              : 0;
        return {
          memory,
          matchedTerms,
          score:
            relevance * 0.35 +
            memory.importance * 0.25 +
            memory.confidence * 0.2 +
            recency * 0.2 +
            typeBoost,
        };
      })
      .sort((left, right) => right.score - left.score)
      .slice(0, Math.max(1, limit));

    if (results.length) {
      await this.touch(
        sessionId,
        results.map((item) => item.memory.key),
      );
    }
    return results;
  }

  /** 将召回结果格式化为受字符预算约束的独立提示词片段。 */
  formatForPrompt(items: ShortTermMemoryRetrievalItem[]): string {
    if (!items.length) return '';
    const lines: string[] = [];
    for (const [index, item] of items.entries()) {
      const line = `${index + 1}. [${item.memory.type}] ${item.memory.content}`;
      if (`${lines.join('\n')}\n${line}`.length > this.config.maxChars) break;
      lines.push(line);
    }
    return lines.join('\n');
  }

  /**
   * 从完成的一轮问答中抽取短时记忆并写入 Redis。
   * 处理顺序与长期记忆保持一致：先通过信号规则判断是否值得抽取，命中后优先
   * 使用 LLM 结构化抽取，LLM 不可用、超时、失败或返回空结果时再使用本地规则兜底。
   * 但短时记忆仍保留自己的 clear/delete 操作，并最终由 Redis 原子脚本合并。
   */
  async extractAndSaveFromQa(input: ShortTermMemoryExtractionInput) {
    if (!this.config.enabled || !input.sessionId.trim()) return [];

    // 与长期记忆一样，普通问答不进入抽取链路，避免无意义的规则处理和模型调用。
    if (!this.shouldAttemptExtraction(input)) return [];

    let llmOperations: ShortTermMemoryOperation[] = [];
    if (this.llm && this.config.llmExtractionEnabled) {
      llmOperations = await this.extractWithLlm(input);
    }
    // LLM 失败/未配置/返回空数组时使用规则兜底；clear 是短时记忆的高优先级操作，
    // 即使 LLM 返回了其他结果也必须保留本地清除语义。
    const ruleOperations =
      !llmOperations.length || this.isClearRequest(input.question)
        ? this.extractWithRules(input.question)
        : [];
    const operations = this.mergeOperations(
      ruleOperations,
      llmOperations,
    ).filter(
      (operation) =>
        operation.action === 'delete' ||
        !this.security ||
        this.security.isSafeMemoryContent(operation.content ?? ''),
    );
    if (!operations.length) return [];

    await this.langfuse.span(
      'memory.short_term.persist',
      {
        input: {
          sessionId: input.sessionId,
          operationCount: operations.length,
          operationTypes: operations.map((operation) => operation.action),
        },
        captureOutput: false,
      },
      () => this.applyOperations(input, operations),
    );
    return operations;
  }

  /** @description 显式记忆任务使用稳定 key 写入，并回读确认，避免 Redis fail-open 时误报成功。 */
  async applyExplicitOperation(
    sessionId: string,
    task: import('../intent/intent.types').IntentTask & {
      type: 'memory_update';
    },
    content: string,
  ) {
    if (!this.config.enabled) throw new Error('短时记忆未开启');
    if (this.security && !this.security.isSafeMemoryContent(content))
      throw new Error('记忆内容未通过安全校验');
    const existing = await this.listSession(sessionId);
    const key = this.normalizeKey(
      task.parameters.key ?? this.ruleKey('constraint', content),
      'constraint',
      content,
    );
    const action = task.parameters.action;
    if (action === 'clear') {
      const cleared = await this.redis.run(async (client) => {
        await client.del(this.sessionKey(sessionId));
        return true;
      }, false);
      if (!cleared) throw new Error('Redis 不可用，清除记忆失败');
      if ((await this.listSession(sessionId)).length)
        throw new Error('清除记忆失败');
      return;
    }
    await this.applyOperations(
      {
        sessionId,
        question: content,
        answer: '明确记忆操作',
        explicit: true,
        sourceSequence:
          Math.max(0, ...existing.map((item) => item.sourceSequence)) + 1,
      },
      [
        {
          action,
          key,
          type: 'constraint',
          content,
          keywords: this.extractTerms(content),
          importance: 0.9,
          confidence: 1,
        },
      ],
    );
    const reachable = await this.redis.run(
      async (client) => (await client.ping()) === 'PONG',
      false,
    );
    if (!reachable) throw new Error('Redis 不可用，记忆操作未确认');
    const saved = await this.listSession(sessionId);
    if (
      action === 'upsert' &&
      !saved.some(
        (item) => item.key === key && item.content === content.slice(0, 1000),
      )
    )
      throw new Error('短时记忆未成功写入');
    if (action === 'delete' && saved.some((item) => item.key === key))
      throw new Error('短时记忆未成功删除');
  }

  /** 删除一个会话的全部短时记忆；Redis 不可用时按 fail-open 配置降级。 */
  async clearSession(sessionId: string) {
    if (!sessionId.trim()) return false;
    return this.redis.run(
      async (client) => (await client.del(this.sessionKey(sessionId))) > 0,
      false,
    );
  }

  /** 删除指定稳定 key 对应的短时记忆。 */
  async remove(sessionId: string, memoryKey: string) {
    const normalizedKey = this.normalizeKey(memoryKey, 'fact', memoryKey);
    if (!sessionId.trim() || !normalizedKey) return false;
    return this.redis.run(
      async (client) =>
        (await client.hdel(this.sessionKey(sessionId), normalizedKey)) > 0,
      false,
    );
  }

  private createLlm(config?: RetrievalConfig['answer']) {
    if (
      !this.config.llmExtractionEnabled ||
      !config?.enabled ||
      !config.apiKey
    ) {
      return null;
    }
    return new ChatOpenAI({
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0,
      configuration: { baseURL: config.baseUrl },
    });
  }

  private shouldAttemptExtraction(input: ShortTermMemoryExtractionInput) {
    const question = input.question.trim();
    if (!question || input.answer.trim() === '') return false;
    return /接下来|后续|本会话|记住|不要|必须|改成|改为|纠正|刚才|决定|采用|选择|待办|下一步|这个(文件|文档|项目|模块)|忘掉|清除/.test(
      question,
    );
  }

  private isClearRequest(question: string) {
    const content = question.trim();
    return (
      /清除|删除/.test(content) &&
      /本会话|短时/.test(content) &&
      /记忆/.test(content)
    );
  }

  private async extractWithLlm(
    input: ShortTermMemoryExtractionInput,
  ): Promise<ShortTermMemoryOperation[]> {
    try {
      const existing = await this.listSession(input.sessionId);
      const extraction =
        invokeStructuredPrompt<ShortTermMemoryExtractionStructuredOutput>(
          this.llm!,
          SHORT_TERM_MEMORY_EXTRACTION_PROMPT,
          SHORT_TERM_MEMORY_EXTRACTION_SCHEMA,
          'short_term_memory_extraction',
          {
            existingMemories: existing.length
              ? JSON.stringify(
                  existing.map((item) => ({
                    key: item.key,
                    type: item.type,
                    content: item.content,
                  })),
                )
              : '[]',
            question: this.limitText(input.question, 2000),
            answer: this.limitText(input.answer, 3000),
          },
        );
      const parsed = await this.withTimeout(
        extraction,
        this.config.extractionTimeoutMs,
      );
      return Array.isArray(parsed.operations)
        ? parsed.operations
            .map((operation) => this.normalizeOperation(operation))
            .filter((operation): operation is ShortTermMemoryOperation =>
              Boolean(operation),
            )
        : [];
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`短时记忆模型抽取失败，保留规则结果：${message}`);
      return [];
    }
  }

  private extractWithRules(question: string): ShortTermMemoryOperation[] {
    const content = this.limitText(question.trim(), 600);
    if (content.length < 4) return [];
    if (this.isClearRequest(content)) {
      return [{ action: 'clear' }];
    }

    const matched: Array<{ type: ShortTermMemoryType; pattern: RegExp }> = [
      {
        type: 'correction',
        pattern: /纠正|刚才.*(?:错|不对)|不是.+而是|改成|改为/,
      },
      {
        type: 'constraint',
        pattern: /接下来|后续|本会话|必须|不要|禁止|只要|统一使用/,
      },
      { type: 'decision', pattern: /决定|采用|选择|就按|确定用/ },
      { type: 'task', pattern: /下一步|待办|稍后|之后再|先.+再/ },
      {
        type: 'entity',
        pattern: /这个(?:文件|文档|项目|模块).*(?:叫|名称|是)/,
      },
    ];
    const operations: ShortTermMemoryOperation[] = [];
    for (const candidate of matched) {
      if (!candidate.pattern.test(content)) continue;
      operations.push({
        action: 'upsert',
        type: candidate.type,
        key: this.ruleKey(candidate.type, content),
        content,
        keywords: this.extractTerms(content).slice(0, 12),
        importance:
          candidate.type === 'correction' || candidate.type === 'constraint'
            ? 0.9
            : 0.75,
        confidence: 0.72,
      });
    }
    return operations;
  }

  private async applyOperations(
    input: ShortTermMemoryExtractionInput,
    operations: ShortTermMemoryOperation[],
  ) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.ttlSeconds * 1000);
    const sourceSequence = Math.max(0, input.sourceSequence ?? 0);
    const payload = operations.map((operation) => {
      if (operation.action === 'clear') return { action: 'clear' };
      const type = operation.type ?? 'fact';
      const key = this.normalizeKey(
        operation.key,
        type,
        operation.content ?? '',
      );
      if (operation.action === 'delete') {
        return { action: 'delete', key, sourceSequence };
      }
      const value: StoredShortTermMemoryItem = {
        key,
        type,
        content: this.limitText(operation.content ?? '', 1000),
        keywords: this.normalizeKeywords(operation.keywords ?? []),
        importance: this.clamp(operation.importance ?? 0.6),
        confidence: this.clamp(operation.confidence ?? 0.7),
        sourceTurnId: input.turnId,
        explicit: input.explicit === true,
        sourceMessageIds: (input.sourceMessageIds ?? []).slice(0, 4),
        sourceSequence,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt: expiresAt.toISOString(),
        expiresAtMs: expiresAt.getTime(),
        updatedAtMs: now.getTime(),
      };
      return { action: 'upsert', key, sourceSequence, value };
    });

    await this.redis.run(
      async (client) =>
        client.eval(
          MUTATE_SCRIPT,
          1,
          this.sessionKey(input.sessionId),
          this.config.ttlSeconds,
          this.config.maxItems,
          now.getTime(),
          JSON.stringify(payload),
          expiresAt.toISOString(),
        ),
      0,
    );
  }

  private async touch(sessionId: string, memoryKeys: string[]) {
    if (!memoryKeys.length) return;
    const now = new Date();
    await this.redis.run(async (client) => {
      const pipeline = client.pipeline();
      for (const memoryKey of memoryKeys) {
        const raw = await client.hget(this.sessionKey(sessionId), memoryKey);
        const item = raw ? this.parseStored(raw) : null;
        if (!item) continue;
        item.lastAccessedAt = now.toISOString();
        item.lastAccessedAtMs = now.getTime();
        pipeline.hset(
          this.sessionKey(sessionId),
          memoryKey,
          JSON.stringify(item),
        );
      }
      pipeline.expire(this.sessionKey(sessionId), this.config.ttlSeconds);
      await pipeline.exec();
      return true;
    }, false);
  }

  private normalizeOperation(value: unknown): ShortTermMemoryOperation | null {
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    const action = this.stringValue(record.action);
    if (action !== 'upsert' && action !== 'delete') return null;
    const rawType = this.stringValue(
      record.type,
      'fact',
    ) as ShortTermMemoryType;
    const type = this.allowedTypes.has(rawType) ? rawType : 'fact';
    const content = this.limitText(this.stringValue(record.content), 1000);
    const key = this.normalizeKey(this.stringValue(record.key), type, content);
    if (!key || (action === 'upsert' && content.length < 3)) return null;
    return {
      action,
      type,
      key,
      content,
      keywords: Array.isArray(record.keywords)
        ? record.keywords.map(String)
        : this.extractTerms(content),
      importance: this.clamp(Number(record.importance ?? 0.6)),
      confidence: this.clamp(Number(record.confidence ?? 0.7)),
    };
  }

  private mergeOperations(
    ruleOperations: ShortTermMemoryOperation[],
    llmOperations: ShortTermMemoryOperation[],
  ) {
    if (llmOperations.some((operation) => operation.action === 'clear')) {
      return [{ action: 'clear' as const }];
    }
    const llmContents = new Set(
      llmOperations
        .filter((operation) => operation.action === 'upsert')
        .map((operation) => this.normalizeText(operation.content ?? '')),
    );
    const merged = new Map<string, ShortTermMemoryOperation>();
    for (const operation of ruleOperations) {
      if (llmContents.has(this.normalizeText(operation.content ?? '')))
        continue;
      merged.set(operation.key ?? `rule-${merged.size}`, operation);
    }
    for (const operation of llmOperations) {
      merged.set(operation.key ?? `llm-${merged.size}`, operation);
    }
    return [...merged.values()].slice(0, 8);
  }

  private ruleKey(type: ShortTermMemoryType, content: string) {
    if (type === 'correction') return 'correction.latest';
    if (type === 'constraint' && /中文|英文|语言/.test(content)) {
      return 'constraint.answer_language';
    }
    if (type === 'constraint' && /格式|json|markdown|表格/i.test(content)) {
      return 'constraint.answer_format';
    }
    return `${type}.${createHash('sha256').update(this.normalizeText(content)).digest('hex').slice(0, 16)}`;
  }

  private normalizeKey(
    key: string | undefined,
    type: ShortTermMemoryType,
    content: string,
  ) {
    const normalized = String(key ?? '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._:-]+/g, '_')
      .replace(/^[_:.-]+|[_:.-]+$/g, '')
      .slice(0, 120);
    return normalized || this.ruleKey(type, content || 'memory');
  }

  private sessionKey(sessionId: string) {
    const digest = createHash('sha256')
      .update(sessionId.trim())
      .digest('hex')
      .slice(0, 32);
    return `${this.config.keyPrefix}:{${digest}}:items`;
  }

  private parseStored(value: string): StoredShortTermMemoryItem | null {
    try {
      const parsed = JSON.parse(value) as StoredShortTermMemoryItem;
      if (
        !parsed.key ||
        !parsed.content ||
        !this.allowedTypes.has(parsed.type)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  private publicItem(item: StoredShortTermMemoryItem): ShortTermMemoryItem {
    const {
      expiresAtMs: _expiresAtMs,
      updatedAtMs: _updatedAtMs,
      lastAccessedAtMs: _lastAccessedAtMs,
      ...memory
    } = item;
    return memory;
  }

  private extractTerms(input: string) {
    const normalized = String(input ?? '').trim();
    if (!normalized) return [];
    const terms = new Set<string>();
    for (const token of normalized.match(/[a-zA-Z0-9_-]{2,}/g) ?? []) {
      terms.add(token.toLowerCase());
    }
    for (const part of normalized.match(/[\u4e00-\u9fa5]{2,}/g) ?? []) {
      if (part.length <= 12) terms.add(part);
      for (let size = 2; size <= Math.min(6, part.length); size++) {
        for (let index = 0; index <= part.length - size; index++) {
          terms.add(part.slice(index, index + size));
        }
      }
    }
    return [...terms].slice(0, 40);
  }

  private normalizeKeywords(keywords: string[]) {
    return [...new Set(keywords.map((item) => item.trim().toLowerCase()))]
      .filter((item) => item.length >= 2)
      .slice(0, 20);
  }

  private normalizeText(value: string) {
    return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  }

  private clamp(value: number) {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5;
  }

  private limitText(value: string, maxLength: number) {
    return String(value ?? '')
      .trim()
      .slice(0, maxLength);
  }

  private stringValue(value: unknown, fallback = '') {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value).trim();
    }
    return fallback;
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`抽取超时（${timeoutMs}ms）`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
