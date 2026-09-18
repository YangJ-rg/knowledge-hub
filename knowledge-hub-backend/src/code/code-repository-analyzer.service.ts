import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { ChatOpenAI } from '@langchain/openai';
import {
  CODE_ANALYZER_CONFIG_NAMESPACE,
  type CodeAnalyzerConfig,
} from '../config/code-analyzer.config';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import { CodeStaticParserService } from './code-static-parser.service';
import type { CodeLanguage, ParsedCodeSymbol } from './code.types';
import { ModelConfigService } from '../rbac/model-config.service';

interface CodexParseOutput extends Record<string, unknown> {
  symbols?: Array<Partial<ParsedCodeSymbol>>;
}

const CODEX_PARSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    symbols: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          language: {
            type: 'string',
            enum: ['java', 'typescript', 'javascript', 'vue', 'react'],
          },
          symbolKind: {
            type: 'string',
            enum: ['class', 'function', 'method', 'component', 'endpoint'],
          },
          name: { type: 'string' },
          qualifiedName: { type: 'string' },
          startLine: { type: 'integer', minimum: 1 },
          endLine: { type: 'integer', minimum: 1 },
          signature: { type: 'string' },
          content: { type: 'string' },
          imports: { type: 'array', items: { type: 'string' } },
        },
        required: [
          'language',
          'symbolKind',
          'name',
          'qualifiedName',
          'startLine',
          'endLine',
          'signature',
          'content',
          'imports',
        ],
      },
    },
  },
  required: ['symbols'],
} as Record<string, unknown>;

const CODEX_PARSE_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    `你是代码索引解析器。只分析用户提供的源码文本，不执行代码、不读取文件系统、不猜测不存在的符号。
输出严格符合 JSON Schema：symbols 数组中的每项必须是一个可定位的代码符号。
提取 class、function、method、component、endpoint；endpoint 既可以是 Java 注解接口，也可以是明确的 HTTP 路由函数。
Vue 组件应保留 template 与 script 中能解释按钮、事件和组件渲染的有限源码片段。
imports 只填写源码中实际出现的 import/require 文本。没有符号时返回空数组。
startLine/endLine 从 1 开始，必须落在文件总行数内；content 只能来自输入源码，禁止补写。`,
  ],
  ['human', '文件路径：{relativePath}\n源码：\n```text\n{content}\n```'],
]);

/**
 * 代码库解析适配层。
 *
 * 解析策略由 CODE_ANALYZER_PROVIDER 控制：
 * - static：本地规则解析，完全离线；
 * - codex：服务端通过 OpenAI-compatible API 调用 Codex 模型，以结构化 JSON 返回符号。
 *
 * Codex 失败时默认回退到本地解析器，保证外部模型不可用不会让整个代码库索引失败。
 */
@Injectable()
export class CodeRepositoryAnalyzerService {
  private readonly logger = new Logger(CodeRepositoryAnalyzerService.name);
  private config: CodeAnalyzerConfig;
  private llm: ChatOpenAI | null;
  private runtimeConfigLoadedAt = 0;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(
    configService: ConfigService,
    private readonly staticParser: CodeStaticParserService,
    private readonly modelConfig?: ModelConfigService,
  ) {
    const config = configService.get<CodeAnalyzerConfig>(
      CODE_ANALYZER_CONFIG_NAMESPACE,
    );
    if (!config) throw new Error('代码解析器配置未加载');
    this.config = config;
    this.llm = this.createLlm();
  }

  get usesCodex() {
    return this.config.provider === 'codex' && this.llm != null;
  }

  get concurrency() {
    return this.usesCodex
      ? Math.max(1, Math.min(this.config.maxConcurrency, 32))
      : 40;
  }

  async parse(
    relativePath: string,
    content: string,
  ): Promise<ParsedCodeSymbol[]> {
    // 每隔几秒从可视化配置中心刷新一次代码分析模型配置，避免重启服务
    // 才能生效，同时通过节流避免代码库批量索引时频繁访问数据库。
    await this.refreshRuntimeConfig();
    if (!this.usesCodex || content.length > this.config.maxFileChars) {
      return this.staticParser.parse(relativePath, content);
    }
    if (Date.now() < this.circuitOpenUntil) {
      return this.staticParser.parse(relativePath, content);
    }

    try {
      const result = await this.invokeCodex(relativePath, content);
      this.consecutiveFailures = 0;
      const normalized = this.normalize(relativePath, content, result);
      // 空结果可能是合法的纯配置/声明文件，也可能是模型漏解析；只在本地解析器
      // 能找到符号时采用兜底，避免把可检索代码静默丢掉。
      if (!normalized.length) {
        const fallback = this.staticParser.parse(relativePath, content);
        return fallback.length ? fallback : normalized;
      }
      return normalized;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.recordFailure();
      if (!this.config.fallbackEnabled) throw error;
      this.logger.warn(
        `Codex 解析 ${relativePath} 失败，回退静态解析：${message}`,
      );
      return this.staticParser.parse(relativePath, content);
    }
  }

  private recordFailure() {
    this.consecutiveFailures += 1;
    if (
      this.consecutiveFailures < Math.max(this.config.circuitBreakerFailures, 1)
    ) {
      return;
    }
    this.circuitOpenUntil =
      Date.now() + Math.max(this.config.circuitBreakerCooldownMs, 1000);
    this.consecutiveFailures = 0;
    this.logger.warn(
      `Codex 解析连续失败，已熔断 ${this.config.circuitBreakerCooldownMs}ms，期间使用静态解析`,
    );
  }

  private createLlm() {
    if (this.config.provider !== 'codex') return null;
    if (!this.config.apiKey) {
      this.logger.warn(
        'CODE_ANALYZER_PROVIDER=codex 但未配置 CODE_ANALYZER_API_KEY，回退静态解析',
      );
      return null;
    }
    return new ChatOpenAI({
      apiKey: this.config.apiKey,
      model: this.config.model,
      temperature: this.config.temperature,
      configuration: { baseURL: this.config.baseUrl },
    });
  }

  private async refreshRuntimeConfig() {
    if (!this.modelConfig) return;
    const now = Date.now();
    if (now - this.runtimeConfigLoadedAt < 5000) return;
    this.runtimeConfigLoadedAt = now;

    try {
      const runtime = await this.modelConfig.getRuntime('code');
      if (!runtime) return;

      // 数据库存储的是通用 provider（例如 openai-compatible），代码分析器
      // 只需判断是否启用且有 Key 即可决定走模型解析还是静态解析。
      const apiKey = runtime.apiKey || this.config.apiKey;
      const nextConfig: CodeAnalyzerConfig = {
        ...this.config,
        provider: runtime.enabled !== false && apiKey ? 'codex' : 'static',
        apiKey,
        baseUrl: runtime.baseUrl || this.config.baseUrl,
        model: runtime.model || this.config.model,
      };
      const changed =
        nextConfig.provider !== this.config.provider ||
        nextConfig.apiKey !== this.config.apiKey ||
        nextConfig.baseUrl !== this.config.baseUrl ||
        nextConfig.model !== this.config.model;
      this.config = nextConfig;
      if (changed) {
        this.llm = this.createLlm();
        this.consecutiveFailures = 0;
        this.circuitOpenUntil = 0;
        this.logger.log(
          `代码分析模型配置已更新：${this.config.provider}/${this.config.model}`,
        );
      }
    } catch (error) {
      // 配置表尚未迁移或数据库暂不可用时，继续使用环境变量配置，
      // 不影响代码库的静态解析能力。
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `读取代码分析模型配置失败，继续使用环境变量配置：${message}`,
      );
    }
  }

  private async invokeCodex(relativePath: string, content: string) {
    const timeoutMs = Math.max(this.config.timeoutMs, 1000);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        invokeStructuredPrompt<CodexParseOutput>(
          this.llm!,
          CODEX_PARSE_PROMPT,
          CODEX_PARSE_SCHEMA,
          'code_repository_symbols',
          { relativePath, content },
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Codex 解析超时 ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private normalize(
    relativePath: string,
    source: string,
    output: CodexParseOutput,
  ): ParsedCodeSymbol[] {
    const lineCount = source.split(/\r?\n/).length;
    const symbols = Array.isArray(output?.symbols) ? output.symbols : [];
    return symbols.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const language = item.language as CodeLanguage;
      const symbolKind = item.symbolKind as ParsedCodeSymbol['symbolKind'];
      const name = this.text(item.name);
      const qualifiedName = this.text(item.qualifiedName) || name;
      const startLine = this.integer(item.startLine);
      const endLine = this.integer(item.endLine);
      const content = this.text(item.content);
      if (
        !['java', 'typescript', 'javascript', 'vue', 'react'].includes(
          language,
        ) ||
        !['class', 'function', 'method', 'component', 'endpoint'].includes(
          symbolKind,
        ) ||
        !name ||
        !startLine ||
        !endLine ||
        startLine > endLine ||
        endLine > lineCount ||
        !content
      ) {
        return [];
      }
      return [
        {
          relativePath,
          language,
          symbolKind,
          name: name.slice(0, 240),
          qualifiedName: qualifiedName.slice(0, 400),
          startLine,
          endLine,
          signature: this.text(item.signature).slice(0, 4000),
          content: content.slice(0, 12000),
          imports: Array.isArray(item.imports)
            ? item.imports
                .filter((value): value is string => typeof value === 'string')
                .slice(0, 100)
            : [],
        },
      ];
    });
  }

  private text(value: unknown) {
    return typeof value === 'string' ? value.trim() : '';
  }

  private integer(value: unknown) {
    return typeof value === 'number' && Number.isInteger(value) ? value : 0;
  }
}
