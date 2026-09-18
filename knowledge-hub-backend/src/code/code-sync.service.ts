import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Dirent, promises as fs } from 'fs';
import { join, relative, resolve } from 'path';
import { EntityManager } from 'typeorm';
import { CodeRepositoryAnalyzerService } from './code-repository-analyzer.service';
import { CodeGlossaryService } from './code-glossary.service';
import type { ParsedCodeSymbol } from './code.types';
import { CodeGraphSyncService } from '../graph/code-graph-sync.service';
import { CodeRelationEntity } from './entities/code-relation.entity';
import { CodeRepositoryEntity } from './entities/code-repository.entity';
import { CodeSymbolEntity } from './entities/code-symbol.entity';

const SUPPORTED_EXTENSIONS = new Set([
  '.java',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.vue',
]);
const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'target',
  'out',
  '.next',
  '.nuxt',
  '.idea',
]);
const MAX_FILES = 12_000;
const MAX_FILE_BYTES = 900_000;
const SENSITIVE_FILE_NAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  'id_rsa',
  'credentials.json',
]);

@Injectable()
export class CodeSyncService implements OnModuleInit {
  private readonly logger = new Logger(CodeSyncService.name);
  private static readonly running = new Set<string>();

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly analyzer: CodeRepositoryAnalyzerService,
    private readonly glossary: CodeGlossaryService,
    private readonly codeGraphSync: CodeGraphSyncService,
  ) {}

  /**
   * 同步任务是进程内后台任务，服务重启后不会自动恢复。
   * 因此启动时清理遗留的 syncing 状态，避免管理页永久轮询一个已经不存在的任务。
   */
  async onModuleInit() {
    try {
      const result = await this.em.update(
        CodeRepositoryEntity,
        { status: 'syncing' },
        {
          status: 'failed',
          syncStartedAt: null,
          syncStage: '同步任务已中断',
          lastError: '服务在同步完成前重启，当前索引可能不完整，请重新同步',
        },
      );
      if (result.affected) {
        this.logger.warn(
          `已将 ${result.affected} 个中断的代码库同步任务标记为失败`,
        );
      }
    } catch (error) {
      // 迁移尚未执行时不阻塞服务启动；真正访问接口时会返回明确的迁移提示。
      this.logger.warn(
        `清理中断同步状态失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * 全量重建一份代码库的代码符号索引。
   *
   * 同步时只读取源码并调用受控解析适配层；不会执行仓库脚本、不会安装依赖、更不会启动 Java/Node 子进程。
   */
  async sync(repository: CodeRepositoryEntity) {
    await this.beginSync(repository);
    return this.runSync(repository);
  }

  /** 启动后台同步：接口立即返回，进度由 kh_code_repository 持久化并供页面轮询。 */
  async start(repository: CodeRepositoryEntity) {
    await this.beginSync(repository);
    void this.runSync(repository).catch((error) => {
      this.logger.error(
        `代码库后台同步失败：id=${repository.id}, error=${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return repository;
  }

  private async beginSync(repository: CodeRepositoryEntity) {
    if (
      CodeSyncService.running.has(repository.id) ||
      repository.status === 'syncing'
    ) {
      throw new ConflictException('代码库正在同步，请稍后再试');
    }
    CodeSyncService.running.add(repository.id);
    repository.status = 'syncing';
    repository.lastError = null;
    repository.syncStartedAt = new Date();
    repository.syncStage = '准备同步';
    repository.syncProgress = 1;
    repository.syncTotalFiles = 0;
    repository.syncProcessedFiles = 0;
    await this.em.save(repository);
  }

  private async runSync(repository: CodeRepositoryEntity) {
    let rootPath = '';
    try {
      rootPath = await this.safeRootPath(repository.rootPath);
      await this.updateProgress(repository.id, '扫描代码文件', 5);
      const paths = await this.collectSourceFiles(rootPath);
      await this.updateProgress(
        repository.id,
        '解析代码符号',
        12,
        paths.length,
        0,
      );
      const parsed: ParsedCodeSymbol[] = [];
      // Codex 解析受模型并发和限流约束；本地规则解析仍保持较高吞吐。
      const batchSize = this.analyzer.concurrency;
      for (let index = 0; index < paths.length; index += batchSize) {
        const batch = paths.slice(index, index + batchSize);
        const result = await Promise.all(
          batch.map(async (filePath) => {
            const content = this.maskSecrets(
              await fs.readFile(filePath, 'utf8'),
            );
            return this.analyzer.parse(
              relative(rootPath, filePath).replaceAll('\\', '/'),
              content,
            );
          }),
        );
        parsed.push(...result.flat());
        const processed = Math.min(index + batch.length, paths.length);
        const progress = paths.length
          ? 12 + Math.floor((processed / paths.length) * 53)
          : 65;
        await this.updateProgress(
          repository.id,
          '解析代码符号',
          progress,
          paths.length,
          processed,
        );
      }

      await this.updateProgress(
        repository.id,
        '构建业务词典',
        67,
        paths.length,
        paths.length,
      );
      const businessGlossary = this.glossary.build(parsed);
      // 67% 是同步中最容易被误判为卡死的阶段：词典构建是内存计算，
      // 结束后立即落一个进度点，让前端能明确看到已经进入数据库写入。
      await this.updateProgress(
        repository.id,
        '保存业务词典并清理旧索引',
        68,
        paths.length,
        paths.length,
      );
      let symbols: CodeSymbolEntity[] = [];
      await this.em.transaction(async (manager) => {
        await manager.delete(CodeRelationEntity, {
          repositoryId: repository.id,
        });
        await manager.delete(CodeSymbolEntity, { repositoryId: repository.id });
        symbols = parsed.map((symbol) =>
          manager.create(CodeSymbolEntity, {
            id: randomUUID(),
            repositoryId: repository.id,
            ...symbol,
          }),
        );
        // 不使用一次性 save：大型前端项目可能产生上千个符号，TypeORM 的
        // save 状态检查会构造超大的参数绑定；分批 insert 可避免 PostgreSQL
        // 出现“parameter formats but 0 parameters”协议错误。
        await this.insertSymbolsInChunks(
          manager,
          symbols,
          repository.id,
          paths.length,
        );
      });

      // 不要在长事务中更新 kh_code_repository：PostgreSQL 会持有该行锁，
      // 前端轮询 SELECT 将被锁住，只能持续看到事务开始前的 67%。
      await this.updateProgress(
        repository.id,
        '代码符号写入完成，准备构建调用关系',
        80,
        paths.length,
        paths.length,
      );
      await this.updateProgress(
        repository.id,
        '构建调用关系',
        88,
        paths.length,
        paths.length,
      );
      await this.em.transaction(async (manager) => {
        await this.saveInferredRelations(manager, repository.id, symbols);
        const nextRevision = (repository.sourceRevision ?? 0) + 1;
        const git = await this.readGitSnapshot(rootPath);
        await manager.update(CodeRepositoryEntity, repository.id, {
          status: 'ready',
          symbolCount: symbols.length,
          fileCount: paths.length,
          sourceRevision: nextRevision,
          commitSha: git.commitSha,
          branchName: git.branchName,
          lastSyncedAt: new Date(),
          syncStartedAt: null,
          syncStage: '同步完成',
          syncProgress: 100,
          syncTotalFiles: paths.length,
          syncProcessedFiles: paths.length,
          lastError: null,
          businessGlossary,
          glossaryUpdatedAt: new Date(),
        });
      });
      this.logger.log(
        `代码库 ${repository.name} 同步完成：${parsed.length} 个代码符号，${businessGlossary.length} 条业务词典`,
      );
      // 图谱是代码问答索引的派生视图；Neo4j 写入失败不能回滚已经成功的代码索引。
      try {
        await this.codeGraphSync.syncRepository(repository.id);
      } catch (graphError) {
        this.logger.warn(
          `代码图谱同步失败，代码索引仍可用：repositoryId=${repository.id}, error=${graphError instanceof Error ? graphError.message : String(graphError)}`,
        );
      }
      return {
        repositoryId: repository.id,
        files: paths.length,
        symbols: parsed.length,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.em.update(CodeRepositoryEntity, repository.id, {
        status: 'failed',
        syncStartedAt: null,
        syncStage: '同步失败',
        lastError: message,
      });
      throw error;
    } finally {
      CodeSyncService.running.delete(repository.id);
    }
  }

  private async updateProgress(
    repositoryId: string,
    stage: string,
    progress: number,
    totalFiles?: number,
    processedFiles?: number,
    manager: EntityManager = this.em,
  ) {
    await manager.update(CodeRepositoryEntity, repositoryId, {
      syncStage: stage,
      syncProgress: Math.max(0, Math.min(100, progress)),
      ...(totalFiles !== undefined ? { syncTotalFiles: totalFiles } : {}),
      ...(processedFiles !== undefined
        ? { syncProcessedFiles: processedFiles }
        : {}),
    });
  }

  private async safeRootPath(input: string) {
    const rootPath = await fs.realpath(resolve(input));
    if (
      rootPath === resolve('/') ||
      rootPath === resolve(process.env.HOME ?? '/')
    ) {
      throw new Error('代码库目录过于宽泛，不能使用根目录或用户主目录');
    }
    return rootPath;
  }

  private async collectSourceFiles(rootPath: string) {
    const results: string[] = [];
    const visit = async (directory: string): Promise<void> => {
      if (results.length >= MAX_FILES) return;
      const entries: Dirent[] = await fs.readdir(directory, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (results.length >= MAX_FILES) return;
        if (entry.name.startsWith('.') || SENSITIVE_FILE_NAMES.has(entry.name))
          continue;
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.isSymbolicLink()) continue;
          if (!IGNORED_DIRECTORIES.has(entry.name)) await visit(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        const extension = entry.name
          .slice(entry.name.lastIndexOf('.'))
          .toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(extension)) continue;
        const stat = await fs.stat(fullPath);
        if (stat.size <= MAX_FILE_BYTES) results.push(fullPath);
      }
    };
    await visit(rootPath);
    return results;
  }

  /** 基于有限源码范围的函数调用文本建立边，防止 O(n²) 无界扫描。 */
  private async saveInferredRelations(
    manager: EntityManager,
    repositoryId: string,
    symbols: CodeSymbolEntity[],
  ) {
    const byName = new Map<string, CodeSymbolEntity[]>();
    symbols.forEach((symbol) => {
      const values = byName.get(symbol.name) ?? [];
      values.push(symbol);
      byName.set(symbol.name, values);
    });
    const relations: CodeRelationEntity[] = [];
    for (const from of symbols) {
      const candidates = [...byName.entries()]
        .filter(
          ([name]) =>
            name !== from.name &&
            new RegExp(`\\b${this.escapeRegExp(name)}\\s*\\(`).test(
              from.content,
            ),
        )
        .slice(0, 20);
      for (const [, targets] of candidates) {
        const target =
          targets.find((item) => item.relativePath === from.relativePath) ??
          targets[0];
        if (!target) continue;
        relations.push(
          manager.create(CodeRelationEntity, {
            id: randomUUID(),
            repositoryId,
            fromSymbolId: from.id,
            toSymbolId: target.id,
            relationType: 'calls',
            confidence:
              from.relativePath === target.relativePath ? 'exact' : 'inferred',
          }),
        );
      }

      // Vue 模板事件是“按钮点击逻辑”的关键入口。组件符号在解析时保留了
      // template+script 片段，因此可以建立 @click="handleClick" 到同文件
      // handleClick 方法的显式事件边；这比仅扫描 `foo()` 调用更接近真实
      // 的前端执行链路。
      if (from.language === 'vue' && from.symbolKind === 'component') {
        const renderedComponents = new Set<string>();
        const componentPattern = /<([A-Z][A-Za-z0-9_$-]*)(?:\s|\/?>)/g;
        for (const match of from.content.matchAll(componentPattern)) {
          if (match[1]) renderedComponents.add(match[1]);
        }
        for (const componentName of renderedComponents) {
          const target = (byName.get(componentName) ?? []).find(
            (item) =>
              item.relativePath !== from.relativePath &&
              item.symbolKind === 'component',
          );
          if (!target) continue;
          relations.push(
            manager.create(CodeRelationEntity, {
              id: randomUUID(),
              repositoryId,
              fromSymbolId: from.id,
              toSymbolId: target.id,
              relationType: 'renders',
              confidence: 'inferred',
            }),
          );
        }

        const handlers = new Set<string>();
        const eventPattern =
          /(?:@|v-on:)[\w:-]+(?:\.[\w-]+)*\s*=\s*["']([^"']+)["']/g;
        for (const match of from.content.matchAll(eventPattern)) {
          for (const handler of match[1]?.matchAll(/\b([A-Za-z_$][\w$]*)\b/g) ??
            []) {
            if (handler[1]) handlers.add(handler[1]);
          }
        }
        for (const handler of handlers) {
          const targets = byName.get(handler) ?? [];
          const target = targets.find(
            (item) => item.relativePath === from.relativePath,
          );
          if (!target || target.id === from.id) continue;
          relations.push(
            manager.create(CodeRelationEntity, {
              id: randomUUID(),
              repositoryId,
              fromSymbolId: from.id,
              toSymbolId: target.id,
              relationType: 'event',
              confidence: 'exact',
            }),
          );
        }
      }
    }
    await this.insertRelationsInChunks(manager, relations);
  }

  private async insertSymbolsInChunks(
    manager: EntityManager,
    symbols: CodeSymbolEntity[],
    repositoryId: string,
    totalFiles: number,
  ) {
    const chunkSize = 100;
    for (let index = 0; index < symbols.length; index += chunkSize) {
      const chunk = symbols.slice(index, index + chunkSize);
      if (chunk.length) await manager.insert(CodeSymbolEntity, chunk);
      const progress = symbols.length
        ? 72 + Math.floor(((index + chunk.length) / symbols.length) * 14)
        : 86;
      await this.updateProgress(
        repositoryId,
        '写入代码符号',
        progress,
        totalFiles,
        totalFiles,
      );
    }
  }

  private async insertRelationsInChunks(
    manager: EntityManager,
    relations: CodeRelationEntity[],
  ) {
    const chunkSize = 200;
    for (let index = 0; index < relations.length; index += chunkSize) {
      const chunk = relations.slice(index, index + chunkSize);
      if (chunk.length) await manager.insert(CodeRelationEntity, chunk);
    }
  }

  private escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /** 代码会进入数据库和模型上下文，先遮蔽常见密钥而不是依赖部署者记得删文件。 */
  private maskSecrets(source: string) {
    return source
      .replace(
        /(api[_-]?key|secret|password|token|access[_-]?key)\s*[:=]\s*['"`]([^'"`\n]+)['"`]/gi,
        '$1: "[REDACTED]"',
      )
      .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{12,})\b/g, '[REDACTED]');
  }

  private async readGitSnapshot(rootPath: string) {
    try {
      const head = (
        await fs.readFile(join(rootPath, '.git', 'HEAD'), 'utf8')
      ).trim();
      if (head.startsWith('ref: ')) {
        const branchRef = head.slice(5);
        const branchName = branchRef.replace(/^refs\/heads\//i, '');
        const commitSha = (
          await fs.readFile(join(rootPath, '.git', branchRef), 'utf8')
        ).trim();
        return { branchName, commitSha: commitSha || null };
      }
      return { branchName: null, commitSha: head || null };
    } catch {
      return { branchName: null, commitSha: null };
    }
  }
}
