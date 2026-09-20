import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MEM0_CONFIG_NAMESPACE, type Mem0Config } from '../config/mem0.config';

export interface Mem0MemoryResult {
  id?: string;
  memory: string;
  score?: number;
  userId?: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface Mem0Response {
  results?: unknown;
  id?: string;
  memory?: string;
  message?: string;
  status?: string;
  event_id?: string;
}

@Injectable()
export class Mem0Service {
  private readonly logger = new Logger(Mem0Service.name);
  private readonly config: Mem0Config;

  constructor(configService: ConfigService) {
    const config = configService.get<Mem0Config>(MEM0_CONFIG_NAMESPACE);
    if (!config) throw new Error('Mem0 配置未加载');
    this.config = config;
  }

  get enabled() {
    return this.config.enabled && Boolean(this.config.apiKey);
  }

  /**
   * 写入一轮用户问答。自托管 REST Server 使用 `/memories`，而不是 Platform
   * 的 `/v1/memories`；请求失败由上层决定是否回退到 PostgreSQL。
   */
  async addConversation(input: {
    userId: string;
    sessionId?: string | null;
    question: string;
    answer: string;
    metadata?: Record<string, unknown>;
  }) {
    if (!this.enabled) return null;

    const payload = await this.request('/memories', {
      method: 'POST',
      body: JSON.stringify({
        messages: [
          { role: 'user', content: input.question },
          { role: 'assistant', content: input.answer },
        ],
        user_id: input.userId,
        metadata: {
          source: 'knowledge-hub',
          ...(input.sessionId ? { sourceSessionId: input.sessionId } : {}),
          ...(input.metadata ?? {}),
        },
      }),
    });
    return this.extractResults(payload);
  }

  /** 写入人工维护的单条记忆，供管理页面双写使用。 */
  async addText(input: {
    userId: string;
    text: string;
    metadata?: Record<string, unknown>;
  }) {
    if (!this.enabled) return null;

    const payload = await this.request('/memories', {
      method: 'POST',
      body: JSON.stringify({
        messages: [{ role: 'user', content: input.text }],
        user_id: input.userId,
        metadata: { source: 'knowledge-hub', ...(input.metadata ?? {}) },
      }),
    });
    return this.extractResults(payload);
  }

  /** 按用户执行语义搜索；结果为空时返回空数组，不抛出异常。 */
  async search(userId: string, query: string, topK = this.config.topK) {
    if (!this.enabled || !userId.trim() || !query.trim()) return [];

    const payload = await this.request('/search', {
      method: 'POST',
      body: JSON.stringify({
        query: query.trim(),
        user_id: userId.trim(),
        limit: Math.max(1, Math.min(topK, 50)),
      }),
    });
    return this.normalizeResults(payload);
  }

  async delete(memoryId: string) {
    if (!this.enabled || !memoryId.trim()) return false;
    await this.request(`/memories/${encodeURIComponent(memoryId)}`, {
      method: 'DELETE',
    });
    return true;
  }

  private async request(
    path: string,
    init: RequestInit,
  ): Promise<Mem0Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await fetch(`${this.config.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.config.apiKey,
          ...(init.headers ?? {}),
        },
      });
      const text = await response.text();
      let body: Mem0Response = {};
      if (text) {
        try {
          body = JSON.parse(text) as Mem0Response;
        } catch {
          body = { message: text };
        }
      }
      if (!response.ok) {
        throw new Error(
          `Mem0 ${init.method ?? 'GET'} ${path} failed (${response.status}): ${body.message ?? text}`,
        );
      }
      return body;
    } finally {
      clearTimeout(timeout);
    }
  }

  private extractResults(payload: Mem0Response) {
    return this.normalizeResults(payload);
  }

  private normalizeResults(payload: Mem0Response): Mem0MemoryResult[] {
    const rawResults = Array.isArray(payload.results)
      ? payload.results
      : payload.memory
        ? [payload]
        : [];

    const normalized: Mem0MemoryResult[] = [];
    for (const raw of rawResults) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const rawMemory = item.memory ?? item.text;
      const memory = typeof rawMemory === 'string' ? rawMemory.trim() : '';
      if (!memory) continue;
      normalized.push({
        id:
          typeof item.id === 'string' || typeof item.id === 'number'
            ? String(item.id)
            : undefined,
        memory,
        score: Number.isFinite(Number(item.score))
          ? Number(item.score)
          : undefined,
        userId:
          typeof item.user_id === 'string' || typeof item.user_id === 'number'
            ? String(item.user_id)
            : undefined,
        metadata:
          item.metadata && typeof item.metadata === 'object'
            ? (item.metadata as Record<string, unknown>)
            : undefined,
        createdAt:
          typeof item.created_at === 'string' ? item.created_at : undefined,
        updatedAt:
          typeof item.updated_at === 'string' ? item.updated_at : undefined,
      });
    }
    return normalized;
  }

  logFailure(operation: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    if (this.config.failOpen) {
      this.logger.warn(
        `Mem0 ${operation} 失败，已回退现有记忆链路：${message}`,
      );
      return;
    }
    throw error;
  }
}
