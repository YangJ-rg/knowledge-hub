import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import { ModelConfigService } from '../rbac/model-config.service';
import { AgentSecurityService } from '../security/agent-security.service';
import { RetrievalCandidate } from './types/retrieval.types';

export interface RerankExecutionResult {
  candidates: RetrievalCandidate[];
  enabled: boolean;
  applied: boolean;
  cacheHit: boolean;
  rerankedCount: number;
  latencyMs: number;
  fallbackReason?: 'disabled' | 'circuit_open' | 'request_failed';
}

type RerankProtocol = 'tei' | 'openai-compatible';

interface RuntimeRerankConfig {
  enabled: boolean;
  protocol: RerankProtocol;
  endpoint?: string;
  apiKey?: string;
  model?: string;
  timeoutMs: number;
  topN: number;
  batchSize: number;
  maxChars: number;
  retryCount: number;
}

interface RerankCacheEntry {
  expiresAt: number;
  scores: Array<[number, number]>;
}

@Injectable()
export class CrossEncoderRerankerService {
  private readonly logger = new Logger(CrossEncoderRerankerService.name);
  private readonly config: RetrievalConfig['crossEncoder'];
  private readonly cache = new Map<string, RerankCacheEntry>();
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(
    configService: ConfigService,
    @Optional() private readonly modelConfig?: ModelConfigService,
    @Optional() private readonly security?: AgentSecurityService,
  ) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }
    this.config = retrievalConfig.crossEncoder;
  }

  /** 仅表示环境变量兜底是否启用；数据库中的可视化配置在请求时动态读取。 */
  get isEnabled() {
    return this.config.enabled && Boolean(this.config.apiUrl);
  }

  /** 保留原有调用形式，便于工具或测试直接获取排序后的候选列表。 */
  async rerank(
    query: string,
    candidates: RetrievalCandidate[],
  ): Promise<RetrievalCandidate[]> {
    return (await this.rerankWithMetadata(query, candidates)).candidates;
  }

  /**
   * 对已经完成权限过滤和 RRF 融合的候选子块进行语义精排。
   *
   * 优先读取“模型配置 -> 重排模型”；没有数据库配置时才使用 CROSS_ENCODER_* 环境变量。
   * 托管模型使用 OpenAI-compatible `/reranks` 协议，本地兼容服务仍可使用 TEI `/rerank` 协议。
   * 任何远程失败都会原样返回 RRF 顺序，不让可选精排拖垮主检索链路。
   */
  async rerankWithMetadata(
    query: string,
    candidates: RetrievalCandidate[],
  ): Promise<RerankExecutionResult> {
    const startedAt = Date.now();
    const runtime = await this.resolveRuntimeConfig();
    if (!runtime.enabled || !runtime.endpoint || !candidates.length) {
      return this.fallback(candidates, startedAt, 'disabled', runtime.enabled);
    }
    if (Date.now() < this.circuitOpenUntil) {
      return this.fallback(candidates, startedAt, 'circuit_open', true);
    }

    const rerankLimit = Math.min(candidates.length, Math.max(runtime.topN, 1));
    const rerankCandidates = candidates.slice(0, rerankLimit);
    const tailCandidates = candidates.slice(rerankLimit);
    const cacheKey = this.buildCacheKey(query, rerankCandidates, runtime);
    const cachedScores = this.getCachedScores(cacheKey);
    if (cachedScores) {
      return {
        candidates: [
          ...this.applyScores(rerankCandidates, cachedScores),
          ...tailCandidates,
        ],
        enabled: true,
        applied: cachedScores.size > 0,
        cacheHit: true,
        rerankedCount: cachedScores.size,
        latencyMs: Date.now() - startedAt,
      };
    }

    try {
      const scoreByIndex = new Map<number, number>();
      const batchSize = Math.max(runtime.batchSize, 1);
      for (let start = 0; start < rerankCandidates.length; start += batchSize) {
        const batch = rerankCandidates.slice(start, start + batchSize);
        const batchScores = await this.rerankBatch(query, batch, runtime);
        for (const [batchIndex, score] of batchScores.entries()) {
          scoreByIndex.set(start + batchIndex, score);
        }
      }
      if (!scoreByIndex.size) throw new Error('重排服务未返回有效分数');

      this.recordSuccess();
      this.setCachedScores(cacheKey, scoreByIndex);
      return {
        candidates: [
          ...this.applyScores(rerankCandidates, scoreByIndex),
          ...tailCandidates,
        ],
        enabled: true,
        applied: true,
        cacheHit: false,
        rerankedCount: scoreByIndex.size,
        latencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      this.recordFailure();
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`语义精排失败，已回退 RRF 排序：${message}`);
      return this.fallback(candidates, startedAt, 'request_failed', true);
    }
  }

  private async resolveRuntimeConfig(): Promise<RuntimeRerankConfig> {
    if (this.modelConfig) {
      try {
        const saved = await this.modelConfig.getRuntime('rerank');
        if (saved) {
          const protocol = this.resolveProtocol(saved.provider);
          const endpoint = saved.baseUrl
            ? this.resolveEndpoint(saved.baseUrl, protocol)
            : undefined;
          const requiresApiKey = protocol === 'openai-compatible';
          const enabled =
            saved.enabled &&
            Boolean(endpoint) &&
            Boolean(saved.model?.trim()) &&
            (!requiresApiKey || Boolean(saved.apiKey));
          return {
            enabled,
            protocol,
            endpoint,
            apiKey: saved.apiKey,
            model: saved.model?.trim(),
            ...this.runtimeLimits(),
          };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `读取重排模型配置失败，将使用环境变量兜底：${message}`,
        );
      }
    }

    return {
      enabled: this.isEnabled,
      protocol: 'tei',
      endpoint: this.config.apiUrl,
      ...this.runtimeLimits(),
    };
  }

  private runtimeLimits() {
    return {
      timeoutMs: Math.max(this.config.timeoutMs || 2000, 100),
      topN: Math.max(this.config.topN || 30, 1),
      batchSize: Math.max(this.config.batchSize || 30, 1),
      maxChars: Math.max(this.config.maxChars || 1200, 100),
      retryCount: Math.max(this.config.retryCount || 0, 0),
    };
  }

  private resolveProtocol(provider?: string): RerankProtocol {
    const normalized = String(provider ?? '')
      .trim()
      .toLowerCase();
    return normalized === 'tei' || normalized === 'huggingface-tei'
      ? 'tei'
      : 'openai-compatible';
  }

  private resolveEndpoint(baseUrl: string, protocol: RerankProtocol) {
    const normalized = baseUrl.trim().replace(/\/+$/u, '');
    if (protocol === 'tei') {
      return normalized.endsWith('/rerank')
        ? normalized
        : `${normalized}/rerank`;
    }
    return normalized.endsWith('/reranks')
      ? normalized
      : `${normalized}/reranks`;
  }

  private async rerankBatch(
    query: string,
    candidates: RetrievalCandidate[],
    runtime: RuntimeRerankConfig,
  ): Promise<Map<number, number>> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= runtime.retryCount; attempt++) {
      try {
        return await this.requestScores(query, candidates, runtime);
      } catch (error) {
        lastError = error;
        if (attempt >= runtime.retryCount || !this.isRetryable(error)) break;
        await this.delay(100 * 2 ** attempt + Math.floor(Math.random() * 80));
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError ?? '未知重排错误'));
  }

  private async requestScores(
    query: string,
    candidates: RetrievalCandidate[],
    runtime: RuntimeRerankConfig,
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), runtime.timeoutMs);
    const texts = candidates.map((candidate) =>
      this.buildCandidateText(candidate, runtime.maxChars),
    );
    const safeQuery = this.security?.redactSecrets(query) ?? query;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (runtime.apiKey) headers.authorization = `Bearer ${runtime.apiKey}`;

    try {
      const response = await fetch(runtime.endpoint!, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify(
          runtime.protocol === 'tei'
            ? {
                query: safeQuery,
                texts,
                raw_scores: false,
                return_text: false,
                truncate: true,
              }
            : {
                model: runtime.model,
                query: safeQuery,
                documents: texts,
                top_n: texts.length,
                return_documents: false,
              },
        ),
      });
      if (!response.ok) {
        throw new RerankRequestError(
          `重排 API 返回 HTTP ${response.status}`,
          response.status === 429 || response.status >= 500,
        );
      }
      return this.parseScores(
        (await response.json()) as RerankPayload,
        candidates,
      );
    } catch (error) {
      if (error instanceof RerankRequestError) throw error;
      const name = error instanceof Error ? error.name : '';
      throw new RerankRequestError(
        name === 'AbortError'
          ? `重排 API 超时 ${runtime.timeoutMs}ms`
          : `重排 API 请求失败：${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** 标题和章节路径能帮助模型理解短子块；父块正文仍在最终 TopK 确定后再回填。 */
  private buildCandidateText(candidate: RetrievalCandidate, maxChars: number) {
    const parts = [
      candidate.documentTitle ? `文档标题：${candidate.documentTitle}` : '',
      candidate.headingPath ? `章节路径：${candidate.headingPath}` : '',
      `内容：${candidate.content}`,
    ].filter(Boolean);
    const text = parts.join('\n');
    return (this.security?.redactSecrets(text) ?? text).slice(0, maxChars);
  }

  private applyScores(
    candidates: RetrievalCandidate[],
    scoreByIndex: Map<number, number>,
  ) {
    return candidates
      .map((candidate, index) => ({
        ...candidate,
        crossEncoderScore: scoreByIndex.get(index) ?? null,
      }))
      .sort(
        (a, b) =>
          (b.crossEncoderScore ?? b.rrfScore ?? 0) -
          (a.crossEncoderScore ?? a.rrfScore ?? 0),
      );
  }

  private parseScores(
    payload: RerankPayload,
    candidates: RetrievalCandidate[],
  ) {
    const scoreByIndex = new Map<number, number>();
    const normalizedPayload = Array.isArray(payload)
      ? { ranks: payload }
      : payload;
    if (Array.isArray(normalizedPayload.scores)) {
      normalizedPayload.scores.forEach((score, index) => {
        if (Number.isFinite(score)) scoreByIndex.set(index, score);
      });
    }
    for (const rank of normalizedPayload.ranks ?? []) {
      const score = rank.score ?? rank.relevance_score;
      if (typeof rank.index === 'number' && Number.isFinite(score)) {
        scoreByIndex.set(rank.index, score as number);
      }
    }
    if (Array.isArray(normalizedPayload.results)) {
      const indexById = new Map(
        candidates.map((candidate, index) => [candidate.id, index]),
      );
      for (const result of normalizedPayload.results) {
        const index =
          typeof result.index === 'number'
            ? result.index
            : result.id
              ? indexById.get(result.id)
              : undefined;
        const score = result.score ?? result.relevance_score;
        if (index != null && Number.isFinite(score)) {
          scoreByIndex.set(index, score as number);
        }
      }
    }
    return scoreByIndex;
  }

  private buildCacheKey(
    query: string,
    candidates: RetrievalCandidate[],
    runtime: RuntimeRerankConfig,
  ) {
    const versions = candidates.map((candidate) => ({
      id: candidate.chunkId ?? candidate.id,
      version: candidate.buildFingerprint ?? candidate.contentHash ?? '',
    }));
    return createHash('sha256')
      .update(
        JSON.stringify({
          query: query
            .normalize('NFKC')
            .toLowerCase()
            .replace(/\s+/gu, ' ')
            .trim(),
          endpoint: runtime.endpoint,
          model: runtime.model,
          versions,
        }),
      )
      .digest('hex');
  }

  private getCachedScores(key: string) {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return null;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    return new Map(entry.scores);
  }

  private setCachedScores(key: string, scores: Map<number, number>) {
    while (this.cache.size >= Math.max(this.config.cacheMaxEntries || 500, 1)) {
      const oldestKey = this.cache.keys().next().value as string | undefined;
      if (!oldestKey) break;
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, {
      expiresAt: Date.now() + Math.max(this.config.cacheTtlMs || 600000, 1),
      scores: [...scores.entries()],
    });
  }

  private recordSuccess() {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
  }

  private recordFailure() {
    this.consecutiveFailures += 1;
    if (
      this.consecutiveFailures >=
      Math.max(this.config.circuitBreakerFailures || 3, 1)
    ) {
      this.circuitOpenUntil =
        Date.now() + Math.max(this.config.circuitBreakerCooldownMs || 30000, 1);
      this.consecutiveFailures = 0;
    }
  }

  private fallback(
    candidates: RetrievalCandidate[],
    startedAt: number,
    fallbackReason: RerankExecutionResult['fallbackReason'],
    enabled: boolean,
  ): RerankExecutionResult {
    return {
      candidates,
      enabled,
      applied: false,
      cacheHit: false,
      rerankedCount: 0,
      latencyMs: Date.now() - startedAt,
      fallbackReason,
    };
  }

  private isRetryable(error: unknown) {
    return error instanceof RerankRequestError && error.retryable;
  }

  private delay(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}

class RerankRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

type RerankPayload =
  | RerankRank[]
  | {
      scores?: number[];
      ranks?: RerankRank[];
      results?: Array<{
        id?: string;
        index?: number;
        score?: number;
        relevance_score?: number;
      }>;
    };

interface RerankRank {
  index?: number;
  score?: number;
  relevance_score?: number;
}
