import { measureStage } from './stage-timing';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { LangfuseClient } from '@langfuse/client';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import {
  getActiveTraceId,
  propagateAttributes,
  startActiveObservation,
  updateActiveObservation,
  type LangfuseObservationType,
} from '@langfuse/tracing';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  LANGFUSE_CONFIG_NAMESPACE,
  type LangfuseConfig,
} from '../config/langfuse.config';

type ObservationInput = {
  input?: unknown;
  metadata?: Record<string, unknown>;
  output?: unknown;
  level?: 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR';
  statusMessage?: string;
  completionStartTime?: Date;
  model?: string;
  modelParameters?: Record<string, string | number>;
  usageDetails?: Record<string, number>;
  costDetails?: Record<string, number>;
  version?: string;
  captureOutput?: boolean;
};

export interface LangfuseTraceContext {
  userId?: string;
  sessionId?: string;
  tags?: string[];
  metadata?: Record<string, string>;
}

export type LangfuseScoreValue = number | string;

export interface LangfuseScore {
  name: string;
  value: LangfuseScoreValue;
  comment?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class LangfuseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LangfuseService.name);
  private sdk?: NodeSDK;
  private client?: LangfuseClient;
  private config: LangfuseConfig;

  constructor(private readonly configService: ConfigService) {
    this.config = this.configService.get<LangfuseConfig>(
      LANGFUSE_CONFIG_NAMESPACE,
    ) ?? {
      enabled: false,
      baseUrl: 'https://cloud.langfuse.com',
      environment: 'development',
      release: 'local',
      flushAt: 20,
      flushIntervalSeconds: 5,
      timeoutSeconds: 5,
      maskInputs: true,
      contentCapture: 'redacted',
      hashUserIds: true,
      mediaUploadEnabled: false,
    };
  }

  async traceLink(id: string) {
    if (!this.client || !/^[a-f0-9]{32}$/i.test(id)) return null;
    return this.client.getTraceUrl(id).catch(() => null);
  }

  get isEnabled() {
    return Boolean(
      this.config.enabled && this.config.publicKey && this.config.secretKey,
    );
  }

  onModuleInit() {
    if (!this.isEnabled) {
      if (this.config.enabled) {
        this.logger.warn(
          'Langfuse 已开启，但缺少 LANGFUSE_PUBLIC_KEY 或 LANGFUSE_SECRET_KEY，已跳过初始化',
        );
      }
      return;
    }

    this.client = new LangfuseClient({
      publicKey: this.config.publicKey,
      secretKey: this.config.secretKey,
      baseUrl: this.config.baseUrl,
      timeout: this.config.timeoutSeconds,
    });
    this.sdk = new NodeSDK({
      spanProcessors: [
        new LangfuseSpanProcessor({
          publicKey: this.config.publicKey,
          secretKey: this.config.secretKey,
          baseUrl: this.config.baseUrl,
          flushAt: this.config.flushAt,
          flushInterval: this.config.flushIntervalSeconds,
          timeout: this.config.timeoutSeconds,
          environment: this.config.environment,
          release: this.config.release,
          mediaUploadEnabled: this.config.mediaUploadEnabled,
          mask: ({ data }) => this.maskExportedData(data),
        }),
      ],
    });
    this.sdk.start();
    this.logger.log(
      `Langfuse 已初始化：baseUrl=${this.config.baseUrl}, environment=${this.config.environment}, release=${this.config.release}`,
    );
  }

  async onModuleDestroy() {
    await this.flush();
    await this.sdk?.shutdown();
    await this.client?.shutdown();
  }

  trace<T>(
    name: string,
    attributes: ObservationInput,
    fn: () => T,
    context?: LangfuseTraceContext,
  ): T {
    return this.observe(name, 'chain', attributes, fn, context);
  }

  span<T>(
    name: string,
    attributes: ObservationInput,
    fn: () => T,
    type: LangfuseObservationType = 'span',
  ): T {
    return measureStage(name, () => this.observe(name, type, attributes, fn));
  }

  update(attributes: ObservationInput) {
    if (!this.isEnabled) return;
    updateActiveObservation(attributes);
  }

  /** 向本机 Langfuse 的活动 Generation 写入送给模型的提示词。 */
  recordLocalModelPrompt(prompt: { system: string; user: string }) {
    if (!this.isEnabled || this.config.contentCapture !== 'redacted') return;
    const endpoint = URL.parse(this.config.baseUrl);
    if (
      !endpoint ||
      !['http:', 'https:'].includes(endpoint.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
    )
      return;

    this.update({ input: { modelPrompt: prompt } });
  }

  get activeTraceId() {
    return this.isEnabled ? getActiveTraceId() : undefined;
  }

  toTraceUserId(userId?: string | null) {
    const normalized = userId?.trim();
    if (!normalized) return undefined;
    if (!this.config.hashUserIds) return normalized.slice(0, 200);
    return `user_${createHash('sha256').update(normalized).digest('hex').slice(0, 24)}`;
  }

  scoreActiveTrace(scores: LangfuseScore[]) {
    if (!this.isEnabled || !this.client || !getActiveTraceId()) return;

    for (const score of scores) {
      this.client.score.activeTrace({
        name: score.name,
        value: score.value,
        comment: score.comment,
        metadata: score.metadata,
      });
    }
  }

  scoreTrace(traceId: string | undefined, scores: LangfuseScore[]) {
    if (!this.isEnabled || !this.client || !traceId) return false;
    for (const score of scores) {
      this.client.score.create({
        traceId,
        name: score.name,
        value: score.value,
        comment: score.comment,
        metadata: score.metadata,
      });
    }
    return true;
  }

  async flush() {
    if (!this.client) return;
    try {
      await this.client.flush();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Langfuse flush 失败：${message}`);
    }
  }

  private observe<T>(
    name: string,
    type: LangfuseObservationType,
    attributes: ObservationInput,
    fn: () => T,
    context?: LangfuseTraceContext,
  ): T {
    if (!this.isEnabled) return fn();

    const startObservation = startActiveObservation as unknown as (
      observationName: string,
      callback: (observation: {
        update: (attributes: ObservationInput) => void;
      }) => T,
      options: ObservationInput & { asType: LangfuseObservationType },
    ) => T;

    return startObservation(
      name,
      (observation) => {
        const execute = () => {
          try {
            const result = fn();
            if (this.isPromiseLike(result)) {
              return result
                .then((output) => {
                  if (attributes.captureOutput !== false) {
                    observation.update({
                      output: this.summarizeOutput(output),
                    });
                  }
                  return output;
                })
                .catch((error) => {
                  observation.update({
                    level: 'ERROR',
                    statusMessage:
                      error instanceof Error ? error.message : String(error),
                  });
                  throw error;
                }) as T;
            }

            if (attributes.captureOutput !== false) {
              observation.update({ output: this.summarizeOutput(result) });
            }
            return result;
          } catch (error) {
            observation.update({
              level: 'ERROR',
              statusMessage:
                error instanceof Error ? error.message : String(error),
            });
            throw error;
          }
        };

        return context
          ? propagateAttributes(
              {
                userId: context.userId,
                sessionId: context.sessionId,
                tags: context.tags,
                metadata: context.metadata,
              },
              execute,
            )
          : execute();
      },
      {
        asType: type,
        input: attributes.input,
        metadata: attributes.metadata,
        output: attributes.output,
        level: attributes.level,
        statusMessage: attributes.statusMessage,
        completionStartTime: attributes.completionStartTime,
        model: attributes.model,
        modelParameters: attributes.modelParameters,
        usageDetails: attributes.usageDetails,
        costDetails: attributes.costDetails,
        version: attributes.version,
      },
    );
  }

  private isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
    return Boolean(value && typeof (value as Promise<T>).then === 'function');
  }

  private summarizeOutput(value: unknown): unknown {
    if (typeof value === 'string') {
      return value.length > 1000 ? `${value.slice(0, 1000)}...` : value;
    }
    if (Array.isArray(value)) {
      return { type: 'array', length: value.length };
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      return {
        keys: Object.keys(record).slice(0, 20),
        ...(typeof record.query === 'string' ? { query: record.query } : {}),
        ...(typeof record.answer === 'string'
          ? { answer: this.summarizeOutput(record.answer) }
          : {}),
      };
    }

    return value;
  }

  /** Langfuse 导出 Input 时传入 JSON 字符串，提示词逐字段脱敏并保留 JSON 结构。 */
  private maskExportedData(data: unknown): unknown {
    if (typeof data === 'string' && data.startsWith('{"modelPrompt":{')) {
      try {
        return JSON.stringify(this.maskSensitiveData(JSON.parse(data)));
      } catch {
        // 无法解析时走现有文本脱敏规则。
      }
    }
    return this.maskSensitiveData(data);
  }

  private maskSensitiveData(data: unknown, depth = 0): unknown {
    if (depth > 6) return '[Truncated]';
    if (typeof data === 'string') {
      if (this.config.contentCapture === 'none') return '[Content omitted]';
      const limited = data.length > 2000 ? `${data.slice(0, 2000)}...` : data;
      return this.config.contentCapture === 'redacted'
        ? this.redactSensitiveText(limited)
        : limited;
    }
    if (!data || typeof data !== 'object') return data;
    if (Array.isArray(data)) {
      return data
        .slice(0, 50)
        .map((item) => this.maskSensitiveData(item, depth + 1));
    }

    const masked: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (/api[-_]?key|secret|token|password|authorization/i.test(key)) {
        masked[key] = '[Masked]';
        continue;
      }
      if (
        this.config.contentCapture !== 'full' &&
        /memory(Context)?|userMemory|memorySection|conversation(Context|Section)?|summary/i.test(
          key,
        )
      ) {
        masked[key] = '[Sensitive context omitted]';
        continue;
      }
      masked[key] = this.maskSensitiveData(value, depth + 1);
    }

    return masked;
  }

  private redactSensitiveText(value: string) {
    return value
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [Masked]')
      .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[Masked email]')
      .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[Masked phone]')
      .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '[Masked id]')
      .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{12,}\b/g, '[Masked credential]');
  }
}
