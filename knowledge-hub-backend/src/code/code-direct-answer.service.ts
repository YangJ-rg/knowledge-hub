import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { CodeRepositoryEntity } from './entities/code-repository.entity';

export interface DirectCodeAnswer {
  answer: string;
  model: string;
  provider: 'codex-cli';
}

/** 静态索引给 Codex 的导航提示；它只用于缩小首轮搜索范围，不替代源码核验。 */
export interface DirectCodeHint {
  relativePath: string;
  startLine: number;
  endLine: number;
  qualifiedName: string;
  content: string;
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { answer: { type: 'string' } },
  required: ['answer'],
};

/**
 * 直接项目问答适配器。
 *
 * Codex CLI 在受控项目目录中只读查看源码，并按照用户问题给出答案；它不是索引器，
 * 也不会修改仓库。服务端没有安装或登录 Codex 时由上层回退到已有索引问答链路。
 */
@Injectable()
export class CodeDirectAnswerService {
  private readonly logger = new Logger(CodeDirectAnswerService.name);
  private readonly enabled: boolean;
  private readonly executable: string;
  private readonly model: string;
  private readonly baseUrl?: string;
  private readonly requiresOpenAiAuth: boolean;
  private readonly timeoutMs: number;
  private readonly maxAnswerChars: number;
  private readonly cacheTtlMs: number;
  private readonly cacheMaxEntries: number;
  private readonly answerCache = new Map<
    string,
    { answer: DirectCodeAnswer; expiresAt: number }
  >();

  constructor(config: ConfigService) {
    this.enabled = this.parseBoolean(
      config.get<string>('CODE_DIRECT_ANSWER_ENABLED'),
      false,
    );
    this.executable = config.get<string>('CODEX_EXECUTABLE')?.trim() || 'codex';
    this.model = config.get<string>('CODEX_MODEL')?.trim() || 'gpt-5.6-sol';
    this.baseUrl = config.get<string>('CODEX_BASE_URL')?.trim() || undefined;
    this.requiresOpenAiAuth = this.parseBoolean(
      config.get<string>('CODEX_REQUIRES_OPENAI_AUTH'),
      true,
    );
    this.timeoutMs = Math.max(
      Number(config.get<string>('CODEX_TIMEOUT_MS') ?? 90000),
      5000,
    );
    this.maxAnswerChars = Math.max(
      Number(config.get<string>('CODEX_MAX_ANSWER_CHARS') ?? 30000),
      1000,
    );
    this.cacheTtlMs = Math.max(
      Number(config.get<string>('CODEX_CACHE_TTL_MS') ?? 300000),
      0,
    );
    this.cacheMaxEntries = Math.max(
      Number(config.get<string>('CODEX_CACHE_MAX_ENTRIES') ?? 100),
      1,
    );
  }

  get isEnabled() {
    return this.enabled;
  }

  async answer(
    query: string,
    repository: CodeRepositoryEntity,
    abortSignal?: AbortSignal,
    hints: DirectCodeHint[] = [],
  ): Promise<DirectCodeAnswer> {
    if (!this.enabled) throw new Error('直接 Codex 项目问答未启用');
    if (repository.status !== 'ready') {
      throw new Error(
        `代码库当前状态为 ${repository.status}，不能开始直接问答`,
      );
    }
    if (abortSignal?.aborted) throw new Error('请求已取消');

    const cacheKey = this.cacheKey(query, repository);
    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    const workDir = await fs.mkdtemp(join(tmpdir(), 'knowledge-hub-codex-'));
    const schemaPath = join(workDir, 'answer.schema.json');
    const outputPath = join(workDir, 'answer.json');
    await fs.writeFile(schemaPath, JSON.stringify(OUTPUT_SCHEMA), 'utf8');

    try {
      const prompt = this.buildPrompt(query, repository, hints);
      const args = [
        'exec',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--sandbox',
        'read-only',
        '--skip-git-repo-check',
        '--json',
        '--output-schema',
        schemaPath,
        '--output-last-message',
        outputPath,
        '--cd',
        repository.rootPath,
        '--model',
        this.model,
        '-',
      ];
      if (this.baseUrl) {
        args.splice(
          1,
          0,
          '-c',
          'model_provider="knowledge_hub"',
          '-c',
          'model_providers.knowledge_hub.name="Knowledge Hub Codex"',
          '-c',
          `model_providers.knowledge_hub.base_url=${JSON.stringify(this.baseUrl)}`,
          '-c',
          'model_providers.knowledge_hub.wire_api="responses"',
          '-c',
          `model_providers.knowledge_hub.requires_openai_auth=${this.requiresOpenAiAuth}`,
        );
      }
      const result = await this.run(args, prompt, abortSignal);
      const answer = await this.readAnswer(outputPath, result.stdout);
      if (!answer) throw new Error('Codex 返回了空回答');
      const generated = {
        answer: answer.slice(0, this.maxAnswerChars),
        model: this.model,
        provider: 'codex-cli',
      } satisfies DirectCodeAnswer;
      this.setCached(cacheKey, generated);
      return generated;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`直接 Codex 项目问答失败：${message}`);
      throw error;
    } finally {
      await fs
        .rm(workDir, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  private buildPrompt(
    query: string,
    repository: CodeRepositoryEntity,
    hints: DirectCodeHint[] = [],
  ) {
    const hintText = hints.length
      ? `\n静态索引预筛选出的候选位置（仅作为导航提示，必须重新打开源码核验；必要时继续用 rg 搜索全项目）：\n${hints
          .slice(0, 12)
          .map(
            (hint) =>
              `- ${hint.relativePath}:${hint.startLine}-${hint.endLine} ${hint.qualifiedName}\n  ${hint.content.slice(0, 1200)}`,
          )
          .join('\n')}`
      : '\n静态索引没有给出候选位置，请直接使用只读搜索工具定位源码。';
    return `你正在只读分析一个已授权的代码库项目。
项目名称：${repository.name}
用户问题：${query}
${hintText}

请直接检查当前项目源码，搜索与问题相关的页面、组件、接口、函数、配置和调用链，然后用中文回答。
要求：
1. 只依据当前项目中实际存在的源码，不要凭常识补写实现。
2. 回答中尽量标出相对文件路径和行号，例如 src/pages/Order.vue:42。
3. 如果问题要求统计次数，请遍历项目后给出明确数量和每处位置。
4. 可以读取文件和使用只读搜索工具，但禁止修改文件、安装依赖、启动项目或执行会改变项目状态的命令。
5. 如果项目中没有足够证据，明确说明缺失原因，不要编造答案。

现在开始分析并回答用户问题。`;
  }

  private run(args: string[], input: string, signal?: AbortSignal) {
    return new Promise<{ stdout: string }>((resolve, reject) => {
      const child = spawn(this.executable, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        // 不把数据库、对象存储、Git 等后端密钥传给 Codex。CLI 只需要
        // 系统路径、用户目录（读取已保存认证）和可选的网络/CA 配置。
        env: this.codexEnvironment(),
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const state: { timer?: NodeJS.Timeout } = {};

      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        if (state.timer) clearTimeout(state.timer);
        signal?.removeEventListener('abort', onAbort);
        callback();
      };
      const onAbort = () => {
        child.kill('SIGTERM');
        finish(() => reject(new Error('请求已取消')));
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.once('error', (error) =>
        finish(() => reject(new Error(`无法启动 Codex：${error.message}`))),
      );
      child.once('close', (code) => {
        finish(() => {
          if (code !== 0) {
            reject(new Error(stderr.trim() || `Codex 进程退出码 ${code}`));
          } else {
            resolve({ stdout });
          }
        });
      });
      state.timer = setTimeout(() => {
        child.kill('SIGTERM');
        finish(() =>
          reject(new Error(`Codex 项目问答超时 ${this.timeoutMs}ms`)),
        );
      }, this.timeoutMs);
      if (signal?.aborted) onAbort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.end(input);
    });
  }

  private async readAnswer(outputPath: string, stdout: string) {
    const output = await fs.readFile(outputPath, 'utf8').catch(() => '');
    if (output.trim()) {
      try {
        const parsed = JSON.parse(output) as { answer?: unknown };
        if (typeof parsed.answer === 'string') return parsed.answer.trim();
      } catch {
        return output.trim();
      }
    }
    // 兼容不同 Codex CLI 版本的 JSONL 事件格式，取最后一个 answer/text 字段。
    const values = stdout
      .split(/\r?\n/)
      .flatMap((line) => {
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          return [this.findText(parsed)];
        } catch {
          return [];
        }
      })
      .filter((value): value is string => Boolean(value?.trim()));
    return values.at(-1)?.trim() ?? '';
  }

  private findText(value: unknown): string {
    if (!value || typeof value !== 'object') return '';
    const record = value as Record<string, unknown>;
    for (const key of ['answer', 'last_message', 'text', 'content']) {
      if (typeof record[key] === 'string' && record[key].trim()) {
        return record[key].trim();
      }
    }
    for (const child of Object.values(record)) {
      const nested = this.findText(child);
      if (nested) return nested;
    }
    return '';
  }

  private cacheKey(query: string, repository: CodeRepositoryEntity) {
    const revision = repository.sourceRevision ?? 0;
    const commit = repository.commitSha ?? '';
    return `${repository.id}:${revision}:${commit}:${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  }

  private getCached(key: string) {
    if (!this.cacheTtlMs) return undefined;
    const item = this.answerCache.get(key);
    if (!item) return undefined;
    if (item.expiresAt <= Date.now()) {
      this.answerCache.delete(key);
      return undefined;
    }
    // LRU：命中的答案移动到 Map 尾部。
    this.answerCache.delete(key);
    this.answerCache.set(key, item);
    return item.answer;
  }

  private setCached(key: string, answer: DirectCodeAnswer) {
    if (!this.cacheTtlMs) return;
    this.answerCache.delete(key);
    this.answerCache.set(key, {
      answer,
      expiresAt: Date.now() + this.cacheTtlMs,
    });
    while (this.answerCache.size > this.cacheMaxEntries) {
      const oldest = this.answerCache.keys().next().value as string | undefined;
      if (!oldest) break;
      this.answerCache.delete(oldest);
    }
  }

  private parseBoolean(value: string | undefined, fallback: boolean) {
    if (!value) return fallback;
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
  }

  private codexEnvironment(): NodeJS.ProcessEnv {
    const allowed = [
      'HOME',
      'USER',
      'LOGNAME',
      'PATH',
      'SHELL',
      'TMPDIR',
      'LANG',
      'LC_ALL',
      'CODEX_HOME',
      'CODEX_CA_CERTIFICATE',
      'SSL_CERT_FILE',
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'NO_PROXY',
      'http_proxy',
      'https_proxy',
      'no_proxy',
    ];
    return Object.fromEntries(
      allowed.flatMap((key) =>
        process.env[key] == null ? [] : [[key, process.env[key]]],
      ),
    );
  }
}
