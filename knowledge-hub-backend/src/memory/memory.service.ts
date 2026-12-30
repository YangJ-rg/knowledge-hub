import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { ChatOpenAI } from '@langchain/openai';
import { createHash, randomUUID } from 'crypto';
import { EntityManager } from 'typeorm';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import {
  MEMORY_EXTRACTION_PROMPT,
  MEMORY_EXTRACTION_SCHEMA,
  type MemoryExtractionStructuredOutput,
} from '../prompts/memory.prompt';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import { CreateMemoryDto } from './dto/create-memory.dto';
import { QueryMemoryDto } from './dto/query-memory.dto';
import {
  UserMemoryEntity,
  type UserMemoryType,
} from './entities/user-memory.entity';
import { AgentSecurityService } from '../security/agent-security.service';
import { ModelConfigService } from '../rbac/model-config.service';
import { Mem0Service, type Mem0MemoryResult } from './mem0.service';

export interface MemoryRetrievalItem {
  memory: UserMemoryEntity;
  score: number;
  matchedTerms: string[];
}

export interface MemoryExtractionInput {
  userId?: string | null;
  sessionId?: string | null;
  question: string;
  answer: string;
}

interface ExtractedMemory {
  type: UserMemoryType;
  content: string;
  summary?: string | null;
  keywords: string[];
  importance: number;
  confidence: number;
}

@Injectable()
export class MemoryService {
  private readonly logger = new Logger(MemoryService.name);
  private readonly answerConfig: RetrievalConfig['answer'];
  private llm: ChatOpenAI | null;
  private readonly allowedTypes = new Set<UserMemoryType>([
    'preference',
    'fact',
    'goal',
    'project',
    'event',
  ]);

  /**
   * 初始化用户记忆服务，并根据回答模型配置创建记忆抽取模型。
   * 当回答模型未启用或没有 API Key 时，`llm` 保持为空；后续自动抽取会使用
   * 本地规则作为降级方案，因此模型配置缺失不会阻止服务启动。
   */
  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    configService: ConfigService,
    @Optional() private readonly security?: AgentSecurityService,
    @Optional() private readonly modelConfig?: ModelConfigService,
    @Optional() private readonly mem0?: Mem0Service,
  ) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    this.answerConfig = retrievalConfig?.answer ?? {
      enabled: false,
      apiKey: '',
      baseUrl: undefined,
      model: 'qwen-plus',
      temperature: 0,
      maxCitations: 8,
      contextChunkChars: 1000,
      contextTotalChars: 6000,
    };
    this.llm = this.createLlm(this.answerConfig);
  }

  /**
   * 分页查询未删除的用户记忆。
   * 可按用户、记忆类型和关键词组合过滤；关键词同时匹配正文与摘要，结果按
   * 最近更新时间倒序排列。该方法只负责后台查询，不执行相关性评分或访问时间更新。
   */
  async list(query: QueryMemoryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const qb = this.em
      .createQueryBuilder(UserMemoryEntity, 'memory')
      .where('memory.deleted = false');

    if (query.userId) {
      qb.andWhere('memory.user_id = :userId', { userId: query.userId });
    }

    if (query.type) {
      qb.andWhere('memory.memory_type = :type', { type: query.type });
    }

    if (query.keyword?.trim()) {
      qb.andWhere(
        '(memory.content ILIKE :keyword OR memory.summary ILIKE :keyword)',
        {
          keyword: `%${query.keyword.trim()}%`,
        },
      );
    }

    qb.orderBy('memory.updated_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page, pageSize };
  }

  /**
   * 创建一条人工维护的长期记忆。
   * 正文、摘要、关键词及 0~1 分值都会在写入前标准化；未提供关键词时从正文
   * 自动提取。人工记忆使用 `manual` 来源，不关联会话或消息。
   */
  /** @description 按任务稳定标识生成记忆 ID，重试时复用已存在记录。 */
  async createIdempotent(content: string, userId: string, taskKey: string) {
    const hex = createHash('sha256')
      .update(`${userId}:${taskKey}`)
      .digest('hex');
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const existing = await this.em.findOneBy(UserMemoryEntity, { id, userId });
    if (existing) return existing;
    if (this.security && !this.security.isSafeMemoryContent(content))
      throw new BadRequestException('记忆内容未通过安全校验');
    const memory = this.em.create(UserMemoryEntity, {
      id,
      userId,
      memoryType: 'preference',
      content: content.slice(0, 1000),
      keywords: this.extractTerms(content),
      importance: 0.9,
      confidence: 1,
      source: 'manual',
      sourceMessageIds: [],
      metadata: { intentTaskKey: taskKey },
      deleted: false,
    });
    const saved = await this.em.save(memory);
    await this.syncManualMemoryToMem0(saved);
    return saved;
  }

  async createManual(dto: CreateMemoryDto) {
    if (this.security && !this.security.isSafeMemoryContent(dto.content)) {
      throw new BadRequestException(
        '记忆内容包含敏感凭证或试图覆盖系统规则的指令，已拒绝保存',
      );
    }
    const memory = this.em.create(UserMemoryEntity, {
      id: randomUUID(),
      userId: dto.userId ?? null,
      memoryType: dto.memoryType ?? 'fact',
      content: this.limitText(dto.content, 1000),
      summary: dto.summary ? this.limitText(dto.summary, 500) : null,
      keywords: this.normalizeKeywords(
        dto.keywords ?? this.extractTerms(dto.content),
      ),
      importance: this.clamp(dto.importance ?? 0.7),
      confidence: this.clamp(dto.confidence ?? 0.9),
      source: 'manual',
      sourceMessageIds: [],
      metadata: {},
      deleted: false,
    });

    const saved = await this.em.save(memory);
    await this.syncManualMemoryToMem0(saved);
    return saved;
  }

  /**
   * 软删除指定记忆。
   * 提供 `userId` 时会同时校验记忆归属，避免跨用户删除；目标不存在、已删除或
   * 不属于该用户时统一抛出 `NotFoundException`，不会暴露实际存在状态。
   */
  async remove(id: string, userId?: string) {
    const qb = this.em
      .createQueryBuilder(UserMemoryEntity, 'memory')
      .where('memory.id = :id', { id })
      .andWhere('memory.deleted = false');

    if (userId) qb.andWhere('memory.user_id = :userId', { userId });

    const memory = await qb.getOne();
    if (!memory) {
      throw new NotFoundException(`Memory ${id} not found`);
    }

    memory.deleted = true;
    await this.em.save(memory);
    const mem0Ids = this.extractMem0Ids(memory.metadata);
    for (const mem0Id of mem0Ids) {
      try {
        await this.mem0?.delete(mem0Id);
      } catch (error) {
        this.mem0?.logFailure('delete', error);
      }
    }
    return { id, deleted: true };
  }

  /**
   * 为当前问题召回与指定用户相关的长期记忆。
   * 最多读取该用户最近更新的 300 条候选，再结合显式记忆类型意图、关键词命中、
   * 重要度和置信度进行排序。命中的记忆会批量刷新 `lastAccessedAt`；没有用户 ID
   * 或没有可识别检索条件时直接返回空数组。
   */
  async retrieveForQuery(options: {
    userId?: string | null;
    query: string;
    limit?: number;
    manualOnly?: boolean;
  }): Promise<MemoryRetrievalItem[]> {
    const userId = options.userId?.trim();
    if (!userId) return [];

    let mem0Items: MemoryRetrievalItem[] = [];
    if (!options.manualOnly && this.mem0?.enabled) {
      try {
        const results = await this.mem0.search(
          userId,
          options.query,
          options.limit ?? 5,
        );
        mem0Items = results.map((result) =>
          this.fromMem0Result(result, userId),
        );
      } catch (error) {
        this.mem0.logFailure('search', error);
      }
    }

    const postgresItems = await this.retrieveFromPostgres(options);
    const limit = Math.max(1, options.limit ?? 5);
    if (!mem0Items.length) return postgresItems;
    if (mem0Items.length >= limit) return mem0Items.slice(0, limit);

    const knownContent = new Set(
      mem0Items.map((item) => item.memory.content.trim().toLowerCase()),
    );
    return [
      ...mem0Items,
      ...postgresItems.filter(
        (item) => !knownContent.has(item.memory.content.trim().toLowerCase()),
      ),
    ].slice(0, limit);
  }

  private async retrieveFromPostgres(options: {
    userId?: string | null;
    query: string;
    limit?: number;
    manualOnly?: boolean;
  }): Promise<MemoryRetrievalItem[]> {
    const userId = options.userId?.trim();
    if (!userId) return [];

    const memories = await this.em.find(UserMemoryEntity, {
      where: { userId, deleted: false, ...(options.manualOnly ? { source: 'manual' } : {}) },
      order: { updatedAt: 'DESC' },
      take: 300,
    });

    const requestedTypes = this.detectRequestedMemoryTypes(options.query);
    const terms = this.extractTerms(options.query);
    if (!terms.length && !requestedTypes) return [];

    const scored = this.scoreMemories(memories, {
      terms,
      requestedTypes,
      limit: options.limit ?? 5,
    });

    if (scored.length) {
      await this.em.update(
        UserMemoryEntity,
        scored.map((item) => item.memory.id),
        { lastAccessedAt: new Date() },
      );
    }

    return scored;
  }

  /**
   * 将召回结果转换为可直接注入模型提示词的文本。
   * 输出包含使用边界，明确长期记忆只用于理解用户背景，不能替代知识库证据；
   * 空结果返回空字符串，便于调用方跳过对应 prompt 段落。
   */
  formatForPrompt(items: MemoryRetrievalItem[]) {
    if (!items.length) return '';

    return [
      '用户长期记忆（仅在与当前问题相关时使用，不要替代知识库证据）：',
      ...items.map((item, index) => {
        const memory = item.memory;
        return `${index + 1}. 类型：${memory.memoryType}；内容：${memory.content}`;
      }),
    ].join('\n');
  }

  /**
   * 从一轮已完成的问答中抽取并持久化长期记忆。
   * 仅在用户身份存在且问题具备记忆信号时执行：优先使用结构化 LLM 抽取，模型
   * 不可用时退化为“记住……”规则。每轮最多处理 5 条；重复内容会强化已有记录的
   * 重要度、置信度和关键词，新内容则保留来源会话及抽取方式。
   */
  async extractAndSaveFromQa(input: MemoryExtractionInput) {
    const userId = input.userId?.trim();
    if (!userId || !this.shouldAttemptExtraction(input)) return [];

    await this.refreshRuntimeConfig();
    let extractionSource: 'llm' | 'rules' = 'rules';
    let extracted: ExtractedMemory[] = [];
    if (this.llm) {
      extracted = await this.extractWithLlm(input);
      if (extracted.length) extractionSource = 'llm';
    }
    // LLM 不可用、调用失败或返回空数组时，仍保留明确“记住……”指令的本地兜底。
    if (!extracted.length) {
      extracted = this.extractWithRules(input);
    }
    if (!extracted.length) return [];

    const existing = await this.em.find(UserMemoryEntity, {
      where: { userId, deleted: false },
      order: { updatedAt: 'DESC' },
      take: 300,
    });

    const saved: UserMemoryEntity[] = [];
    for (const item of extracted
      .filter(
        (candidate) =>
          !this.security ||
          this.security.isSafeMemoryContent(candidate.content),
      )
      .slice(0, 5)) {
      const duplicate = this.findDuplicate(existing, item.content);
      if (duplicate) {
        duplicate.importance = Math.max(
          Number(duplicate.importance),
          item.importance,
        );
        duplicate.confidence = Math.max(
          Number(duplicate.confidence),
          item.confidence,
        );
        duplicate.keywords = this.normalizeKeywords([
          ...(duplicate.keywords ?? []),
          ...item.keywords,
        ]);
        duplicate.metadata = {
          ...(duplicate.metadata ?? {}),
          reinforcedAt: new Date().toISOString(),
          source: 'chat',
        };
        saved.push(await this.em.save(duplicate));
        continue;
      }

      const memory = this.em.create(UserMemoryEntity, {
        id: randomUUID(),
        userId,
        memoryType: item.type,
        content: this.limitText(item.content, 1000),
        summary: item.summary ? this.limitText(item.summary, 500) : null,
        keywords: this.normalizeKeywords(item.keywords),
        importance: item.importance,
        confidence: item.confidence,
        source: 'chat',
        sourceSessionId: input.sessionId ?? null,
        sourceMessageIds: [],
        metadata: {
          extractedBy: extractionSource,
          extractedAt: new Date().toISOString(),
        },
        deleted: false,
      });
      const persisted = await this.em.save(memory);
      existing.push(persisted);
      saved.push(persisted);
    }

    if (this.mem0?.enabled && saved.length) {
      try {
        const results = await this.mem0.addConversation({
          userId,
          sessionId: input.sessionId,
          question: input.question,
          answer: input.answer,
          metadata: {
            memoryTypes: saved.map((memory) => memory.memoryType),
            knowledgeHubMemoryIds: saved.map((memory) => memory.id),
          },
        });
        await this.attachMem0Ids(saved, results ?? []);
      } catch (error) {
        this.mem0.logFailure('add', error);
      }
    }

    return saved;
  }

  private async syncManualMemoryToMem0(memory: UserMemoryEntity) {
    if (!this.mem0?.enabled || !memory.userId) return;
    try {
      const results = await this.mem0.addText({
        userId: memory.userId,
        text: memory.content,
        metadata: {
          memoryType: memory.memoryType,
          knowledgeHubMemoryId: memory.id,
          source: memory.source,
        },
      });
      await this.attachMem0Ids([memory], results ?? []);
    } catch (error) {
      this.mem0.logFailure('add manual', error);
    }
  }

  private async attachMem0Ids(
    memories: UserMemoryEntity[],
    results: Mem0MemoryResult[],
  ) {
    const available = results.filter((result) => result.id);
    if (!available.length || !memories.length) return;

    for (const memory of memories) {
      const content = memory.content.toLowerCase();
      const matched = available.filter((result) => {
        const remote = result.memory.toLowerCase();
        return remote.includes(content) || content.includes(remote);
      });
      const ids = (matched.length ? matched : available)
        .map((result) => result.id)
        .filter(Boolean) as string[];
      if (!ids.length) continue;
      memory.metadata = {
        ...(memory.metadata ?? {}),
        mem0Ids: ids.slice(0, 8),
      };
      await this.em.save(memory);
    }
  }

  private extractMem0Ids(metadata?: Record<string, unknown>) {
    const ids = metadata?.mem0Ids;
    if (!Array.isArray(ids)) return [];
    return ids.map((id) => String(id)).filter(Boolean);
  }

  private fromMem0Result(result: Mem0MemoryResult, userId: string) {
    const metadata = result.metadata ?? {};
    const rawType =
      typeof metadata.memoryType === 'string' ? metadata.memoryType : 'fact';
    const memoryType = this.allowedTypes.has(rawType as UserMemoryType)
      ? (rawType as UserMemoryType)
      : 'fact';
    const score = this.clamp(Number(result.score ?? 0.7));
    const now = new Date().toISOString();
    return {
      memory: {
        id:
          result.id ??
          `mem0:${createHash('sha1').update(result.memory).digest('hex')}`,
        userId,
        memoryType,
        content: result.memory,
        summary: null,
        keywords: this.extractTerms(result.memory),
        importance: score,
        confidence: score,
        source: 'chat',
        sourceSessionId: null,
        sourceMessageIds: [],
        metadata: { ...metadata, mem0: true },
        occurredAt: result.createdAt ? new Date(result.createdAt) : null,
        lastAccessedAt: new Date(),
        createdAt: result.createdAt
          ? new Date(result.createdAt)
          : new Date(now),
        updatedAt: result.updatedAt
          ? new Date(result.updatedAt)
          : new Date(now),
        deleted: false,
      } as UserMemoryEntity,
      score,
      matchedTerms: [],
    };
  }

  /**
   * 根据回答模型配置创建专用于记忆抽取的 ChatOpenAI 客户端。
   * 抽取任务固定使用 temperature=0 以提高结构化结果稳定性；配置不完整时返回
   * `null`，由上层选择规则抽取，不在这里抛出配置异常。
   */
  private createLlm(config?: RetrievalConfig['answer']) {
    if (!config?.enabled || !config.apiKey) return null;

    return new ChatOpenAI({
      apiKey: config.apiKey,
      model: config.model,
      temperature: 0,
      configuration: {
        baseURL: config.baseUrl,
      },
    });
  }

  /**
   * 模型配置中心支持运行时修改密钥；每次抽取前重新读取 answer 配置，
   * 避免服务启动时未配置模型导致后续一直停留在旧的禁用状态。
   */
  private async refreshRuntimeConfig() {
    if (!this.modelConfig) return;

    try {
      const runtime = await this.modelConfig.getRuntime('answer');
      if (!runtime) return;
      this.llm = this.createLlm({
        ...this.answerConfig,
        ...runtime,
      });
    } catch (error) {
      this.logger.warn(
        `用户记忆模型配置读取失败，将保留当前配置并按需使用规则兜底：${error instanceof Error ? error.message : String(error)}`,
      );
      // 保留启动时的环境配置，避免模型配置表尚未迁移或密钥解密失败时
      // 把原本可用的模型也意外切换成禁用状态。
    }
  }

  /**
   * 判断当前问答是否值得尝试抽取长期记忆。
   * 空问题、空回答以及明确的证据不足回答会被排除；其余问题必须包含“记住”、
   * 用户自述、偏好、目标或项目归属等信号，避免把普通知识问答写成用户记忆。
   */
  private shouldAttemptExtraction(input: MemoryExtractionInput) {
    const question = input.question.trim();
    const answer = input.answer.trim();
    if (!question || !answer) return false;
    if (/当前知识库证据不足|无法可靠回答|未包含/.test(answer)) return false;

    return [
      /记住/,
      /记下/,
      /以后/,
      /我的/,
      /我是/,
      /我叫/,
      // 允许“我很喜欢 / 我非常希望 / 我不太喜欢”等自然表达，避免
      // 只匹配固定短语导致同义用户陈述无法触发记忆抽取。
      /我[\u4e00-\u9fa5]{0,4}(?:是|叫|喜欢|不喜欢|偏好|希望|需要|想要|正在|目前|现在|负责)/,
      /我们(项目|系统|团队|公司)/,
      /这个项目/,
      /本项目/,
    ].some((pattern) => pattern.test(question));
  }

  /**
   * 调用模型按约定 JSON Schema 抽取候选记忆，并逐条转换为内部结构。
   * 非数组输出和不合法条目会被忽略；模型调用或解析失败时记录 warning 并返回
   * 空数组，保证记忆抽取失败不影响主问答链路。
   */
  private async extractWithLlm(input: MemoryExtractionInput) {
    try {
      const parsed =
        await invokeStructuredPrompt<MemoryExtractionStructuredOutput>(
          this.llm!,
          MEMORY_EXTRACTION_PROMPT,
          MEMORY_EXTRACTION_SCHEMA,
          'memory_extraction',
          {
            question: input.question,
            answer: input.answer,
          },
        );
      const memories = parsed.memories;
      if (!Array.isArray(memories)) return [];

      return memories
        .map((item) => this.normalizeExtractedMemory(item))
        .filter((item): item is ExtractedMemory => Boolean(item));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`用户记忆抽取失败，已跳过：${message}`);
      return [];
    }
  }

  /**
   * 在没有可用模型或模型返回空结果时，从显式“记住……”指令、个人偏好和自述中
   * 抽取一条记忆。内容少于 4 个字符时视为无效；类型和关键词由本地规则推断，
   * 并使用相对保守的默认重要度与置信度，避免规则结果与模型结果具有相同权重。
   */
  private extractWithRules(input: MemoryExtractionInput): ExtractedMemory[] {
    const question = input.question.trim();
    const explicit = question.match(
      /(?:请)?(?:你)?(?:记住|记下|记录|保存)(?:一下)?(?:[:：，,\s]+)?(.+)$/,
    );
    const selfStatement = question.match(
      /^(我[\u4e00-\u9fa5]{0,4}(?:是|叫|喜欢|不喜欢|偏好|希望|需要|想要|正在|目前|现在|负责).+)$/,
    );
    const content = explicit?.[1]?.trim() || selfStatement?.[1]?.trim();
    if (!content) return [];

    if (content.length < 4) return [];

    return [
      {
        type: this.detectMemoryType(content),
        content,
        summary: null,
        keywords: this.extractTerms(content),
        importance: 0.7,
        confidence: 0.65,
      },
    ];
  }

  /**
   * 校验并标准化模型返回的单条候选记忆。
   * 该方法限制正文和摘要长度、校正未知类型、规范关键词，并把重要度与置信度
   * 约束在 0~1；缺少有效正文时返回 `null`，由调用方过滤。
   */
  private normalizeExtractedMemory(item: unknown): ExtractedMemory | null {
    if (!item || typeof item !== 'object') return null;
    const record = item as Record<string, unknown>;
    const rawContent = String(record.content ?? '').trim();
    if (rawContent.length < 4) return null;

    const rawType = String(record.type ?? 'fact');
    const type = this.allowedTypes.has(rawType as UserMemoryType)
      ? (rawType as UserMemoryType)
      : this.detectMemoryType(rawContent);
    const keywords = Array.isArray(record.keywords)
      ? record.keywords.map((keyword) => String(keyword))
      : this.extractTerms(rawContent);

    return {
      type,
      content: this.limitText(rawContent, 1000),
      summary:
        typeof record.summary === 'string'
          ? this.limitText(record.summary, 500)
          : null,
      keywords: this.normalizeKeywords(keywords),
      importance: this.clamp(Number(record.importance ?? 0.6)),
      confidence: this.clamp(Number(record.confidence ?? 0.7)),
    };
  }

  /**
   * 计算一条记忆与查询词的基础相关性。
   * 匹配范围包含正文、摘要和关键词；每个命中词权重为 2，再叠加记忆的重要度与
   * 置信度，同时返回命中词列表供后续过滤和调试使用。
   */
  private scoreMemory(memory: UserMemoryEntity, terms: string[]) {
    const text = `${memory.content} ${memory.summary ?? ''}`.toLowerCase();
    const keywords = (memory.keywords ?? []).map((keyword) =>
      keyword.toLowerCase(),
    );
    const matchedTerms = terms.filter((term) => {
      const normalizedTerm = term.toLowerCase();
      return text.includes(normalizedTerm) || keywords.includes(normalizedTerm);
    });
    const score =
      matchedTerms.length * 2 +
      Number(memory.importance ?? 0.5) +
      Number(memory.confidence ?? 0.5);

    return { memory, score, matchedTerms };
  }

  /**
   * 对候选记忆批量评分、排序并截断到请求数量。
   * 显式询问“我的偏好/目标”等记忆问题时，以类型匹配为主并增加类型权重，即使
   * 没有关键词命中也可召回；普通问题则必须命中关键词且达到最低分数。
   */
  private scoreMemories(
    memories: UserMemoryEntity[],
    options: {
      terms: string[];
      requestedTypes: UserMemoryType[] | null;
      limit: number;
    },
  ) {
    if (options.requestedTypes) {
      const requestedTypeSet = new Set(options.requestedTypes);
      return memories
        .filter((memory) => {
          return (
            requestedTypeSet.size === 0 ||
            requestedTypeSet.has(memory.memoryType)
          );
        })
        .map((memory) => {
          const scored = this.scoreMemory(memory, options.terms);
          const typeBoost = requestedTypeSet.has(memory.memoryType) ? 3 : 1.5;
          return {
            ...scored,
            score:
              scored.score +
              typeBoost +
              Number(memory.importance ?? 0.5) * 2 +
              Number(memory.confidence ?? 0.5),
          };
        })
        .sort((left, right) => right.score - left.score)
        .slice(0, options.limit);
    }

    return memories
      .map((memory) => this.scoreMemory(memory, options.terms))
      .filter((item) => item.matchedTerms.length > 0 && item.score >= 1.5)
      .sort((left, right) => right.score - left.score)
      .slice(0, options.limit);
  }

  /**
   * 识别问题是否在显式召回用户记忆，以及用户关注的记忆类型。
   * 返回 `null` 表示不是记忆召回意图；返回空数组表示确认是召回意图但未限定类型，
   * 此时评分阶段允许所有类型参与排序。
   */
  private detectRequestedMemoryTypes(query: string): UserMemoryType[] | null {
    const normalized = this.normalizeText(query);
    if (!normalized) return null;

    const looksLikeMemoryRecall = [
      /你还?记得/,
      /记住了?什么/,
      /记忆/,
      /我之前(说|提|告诉)过/,
      /我的(偏好|喜好|习惯|风格|目标|计划|项目|信息|资料)/,
      /关于我/,
    ].some((pattern) => pattern.test(normalized));
    if (!looksLikeMemoryRecall) return null;

    const types = new Set<UserMemoryType>();
    if (/偏好|喜好|喜欢|不喜欢|习惯|风格/.test(normalized)) {
      types.add('preference');
    }
    if (/目标|计划|打算|想要|希望|需要/.test(normalized)) {
      types.add('goal');
    }
    if (/项目|系统|模块|产品|需求/.test(normalized)) {
      types.add('project');
    }
    if (/做过|完成|发生|事件|进展|历史/.test(normalized)) {
      types.add('event');
    }
    if (/信息|资料|事实|我是谁|我叫|身份/.test(normalized)) {
      types.add('fact');
    }

    return [...types];
  }

  /**
   * 在已有记忆中查找与新内容重复或互相包含的记录。
   * 比较前会移除常见标点、空白并统一大小写；短文本只接受完全相等，长度达到
   * 8 个字符后允许包含关系，用于合并措辞略有扩展的同一事实。
   */
  private findDuplicate(memories: UserMemoryEntity[], content: string) {
    const normalized = this.normalizeText(content);
    return memories.find((memory) => {
      const current = this.normalizeText(memory.content);
      return (
        current === normalized ||
        (current.length >= 8 && normalized.includes(current)) ||
        (normalized.length >= 8 && current.includes(normalized))
      );
    });
  }

  /**
   * 使用关键词规则推断记忆类型。
   * 按偏好、目标、项目、事件的顺序匹配；未命中任何特征时归类为通用事实。
   * 该优先级也用于修正模型返回的未知类型。
   */
  private detectMemoryType(content: string): UserMemoryType {
    if (/喜欢|不喜欢|偏好|希望|习惯/.test(content)) return 'preference';
    if (/目标|计划|打算|想要|需要/.test(content)) return 'goal';
    if (/项目|系统|模块|产品|需求/.test(content)) return 'project';
    if (/发生|完成|参加|上传|发布/.test(content)) return 'event';
    return 'fact';
  }

  /**
   * 从中英文文本中提取用于轻量召回的关键词。
   * 英文保留长度至少为 2 的词元；中文同时保留较短完整片段和 2~6 字滑动窗口，
   * 排除常见问句停用词，最终最多返回 40 个去重词项。
   */
  private extractTerms(input: string) {
    const normalized = String(input ?? '').trim();
    if (!normalized) return [];

    const terms = new Set<string>();
    for (const token of normalized.match(/[a-zA-Z0-9_-]{2,}/g) ?? []) {
      terms.add(token.toLowerCase());
    }

    const chineseParts = normalized.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
    const stopwords = new Set([
      '什么',
      '怎么',
      '如何',
      '一下',
      '这个',
      '那个',
      '可以',
      '请问',
      '是否',
      '是不是',
      '干什么',
      '为什么',
      '当前',
      '返回',
      '内容',
    ]);

    for (const part of chineseParts) {
      if (part.length <= 12 && !stopwords.has(part)) terms.add(part);
      const maxWindow = Math.min(part.length, 6);
      for (let size = 2; size <= maxWindow; size++) {
        for (let index = 0; index <= part.length - size; index++) {
          const term = part.slice(index, index + size);
          if (!stopwords.has(term)) terms.add(term);
        }
      }
    }

    return [...terms].slice(0, 40);
  }

  /**
   * 清洗并去重待写入的关键词列表。
   * 每项会去除首尾空白并转为小写，过滤长度不足 2 的值，且最多保留前 20 个
   * 候选；Set 负责保持首次出现顺序的同时去重。
   */
  private normalizeKeywords(keywords: string[]) {
    return [
      ...new Set(
        keywords
          .map((keyword) => keyword.trim().toLowerCase())
          .filter((keyword) => keyword.length >= 2)
          .slice(0, 20),
      ),
    ];
  }

  /**
   * 生成用于内容去重和意图识别的标准化文本。
   * 统一为小写并移除中英文常见标点及所有空白，使格式差异不会影响包含关系判断。
   */
  private normalizeText(input: string) {
    return input
      .trim()
      .toLowerCase()
      .replace(/[，。！？!?.,;；：:\s]/g, '');
  }

  /**
   * 对持久化文本执行统一的首尾清理和字符数限制。
   * 这是防御性边界控制，不做语义摘要；超过上限的内容直接保留前缀。
   */
  private limitText(input: string, maxLength: number) {
    return input.trim().slice(0, maxLength);
  }

  /**
   * 将评分值限制在 0~1 区间。
   * 非有限数值使用中性默认值 0.5，正常数值则执行上下界裁剪，保证数据库 numeric
   * 字段和后续排序不会接收到 NaN、Infinity 或越界值。
   */
  private clamp(value: number) {
    if (!Number.isFinite(value)) return 0.5;
    return Math.min(1, Math.max(0, value));
  }
}
