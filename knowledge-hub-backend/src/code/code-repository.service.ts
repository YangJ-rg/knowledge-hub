import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { existsSync, promises as fs } from 'fs';
import { spawn } from 'child_process';
import { basename, isAbsolute, join, relative, resolve } from 'path';
import { tmpdir } from 'os';
import { EntityManager } from 'typeorm';
import { ImportGitRepositoryDto } from './dto/import-git-repository.dto';
import { ListGitBranchesDto } from './dto/list-git-branches.dto';
import {
  CodeRepositoryEntity,
  type CodeRepositoryReviewStatus,
} from './entities/code-repository.entity';
import { CodeSymbolEntity } from './entities/code-symbol.entity';
import { CodeGraphSyncService } from '../graph/code-graph-sync.service';

@Injectable()
export class CodeRepositoryService {
  private readonly logger = new Logger(CodeRepositoryService.name);
  /**
   * 同步任务是进程内后台任务；如果进程在任务完成前被杀掉，数据库里的
   * syncing 状态不会自动变化。列表接口会把超过该时长的遗留任务恢复为
   * failed，避免管理页永久显示“同步中”且无法再次同步。
   */
  private static readonly STALE_SYNC_MS = 30 * 60 * 1000;

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly codeGraphSync: CodeGraphSyncService,
  ) {}

  /** 返回当前服务唯一允许自动接入的本地代码库。 */
  async ensureDefaultRepository() {
    const rootPath = this.defaultRootPath();
    let repository = await this.em.findOne(CodeRepositoryEntity, {
      where: { name: 'default-local-repository' },
    });
    if (repository) return repository;

    repository = this.em.create(CodeRepositoryEntity, {
      id: randomUUID(),
      name: 'default-local-repository',
      rootPath,
      createdBy: null,
      isPublic: true,
      status: 'ready',
      reviewStatus: 'approved',
      symbolCount: 0,
      lastSyncedAt: null,
      lastError: null,
    });
    this.logger.log(`已注册默认代码库：${rootPath}`);
    return this.em.save(repository);
  }

  async list(
    userId?: string | null,
    scope: 'mine' | 'public' | 'visible' = 'visible',
    _isSystemAdmin = false,
  ) {
    const normalizedUserId = String(userId ?? '').trim() || null;
    const where = this.em
      .createQueryBuilder(CodeRepositoryEntity, 'repository')
      .orderBy('repository.updated_at', 'DESC');
    if (scope === 'mine') {
      if (!normalizedUserId) where.where('1 = 0');
      else {
        where.where('repository.created_by = :userId', {
          userId: normalizedUserId,
        });
      }
    } else if (scope === 'public') {
      where.where(
        "repository.is_public = TRUE AND repository.review_status = 'approved'",
      );
    } else {
      if (!normalizedUserId) {
        where.where(
          "repository.is_public = TRUE AND repository.review_status = 'approved'",
        );
      } else {
        where.where(
          "((repository.is_public = TRUE AND repository.review_status = 'approved') OR repository.created_by = :userId)",
          { userId: normalizedUserId },
        );
      }
    }
    const repositories = await where.getMany();
    const now = Date.now();
    const stale = repositories.filter((repository) => {
      if (repository.status !== 'syncing') return false;
      const startedAt = repository.syncStartedAt?.getTime();
      return (
        startedAt == null ||
        now - startedAt > CodeRepositoryService.STALE_SYNC_MS
      );
    });
    if (!stale.length) return repositories;

    const staleIds = stale.map((repository) => repository.id);
    await this.em
      .createQueryBuilder()
      .update(CodeRepositoryEntity)
      .set({
        status: 'failed',
        syncStartedAt: null,
        syncStage: '同步任务已超时',
        lastError: '同步任务超过 30 分钟未完成，已自动标记为失败，请重新同步',
      })
      .whereInIds(staleIds)
      .execute();

    this.logger.warn(`已恢复 ${stale.length} 个遗留代码库同步任务`);
    return repositories.map((repository) =>
      staleIds.includes(repository.id)
        ? {
            ...repository,
            status: 'failed' as const,
            syncStartedAt: null,
            syncStage: '同步任务已超时',
            lastError:
              '同步任务超过 30 分钟未完成，已自动标记为失败，请重新同步',
          }
        : repository,
    );
  }

  async get(id: string) {
    return this.em.findOneOrFail(CodeRepositoryEntity, { where: { id } });
  }

  async listReviewRepositories() {
    return this.em.find(CodeRepositoryEntity, {
      order: { updatedAt: 'DESC' },
      take: 200,
    });
  }

  async reviewRepository(
    id: string,
    status: Extract<CodeRepositoryReviewStatus, 'approved' | 'rejected'>,
    comment: string | undefined,
    reviewerId: string,
  ) {
    const repository = await this.get(id);
    repository.reviewStatus = status;
    repository.reviewComment = comment?.trim() || null;
    repository.reviewedBy = reviewerId;
    repository.reviewedAt = new Date();
    const saved = await this.em.save(repository);
    await this.syncGraphAccess(saved);
    return saved;
  }

  /** 提交人修改代码库配置或同步内容后重新提交审核。 */
  async resubmitRepository(
    id: string,
    userId?: string | null,
    isSystemAdmin = false,
  ) {
    const repository = await this.getManageable(id, userId, isSystemAdmin);
    if (repository.reviewStatus !== 'rejected') {
      throw new BadRequestException('只有已驳回代码库可以重新提交审核');
    }
    repository.reviewStatus = 'pending';
    repository.reviewComment = null;
    repository.reviewedBy = null;
    repository.reviewedAt = null;
    const saved = await this.em.save(repository);
    await this.syncGraphAccess(saved);
    return saved;
  }

  async getReadable(
    id: string,
    userId?: string | null,
    _isSystemAdmin = false,
  ) {
    const repository = await this.get(id);
    const normalizedUserId = String(userId ?? '').trim() || null;
    if (Boolean(normalizedUserId) && repository.createdBy === normalizedUserId) {
      return repository;
    }
    if (repository.isPublic && repository.reviewStatus === 'approved') {
      return repository;
    }
    throw new NotFoundException('代码库不存在');
  }

  async getManageable(
    id: string,
    userId?: string | null,
    isSystemAdmin = false,
  ) {
    const repository = await this.get(id);
    const normalizedUserId = String(userId ?? '').trim() || null;
    if (
      isSystemAdmin ||
      (Boolean(normalizedUserId) && repository.createdBy === normalizedUserId)
    ) {
      return repository;
    }
    throw new NotFoundException('代码库不存在');
  }

  async updateVisibility(
    id: string,
    isPublic: boolean,
    userId?: string | null,
    isSystemAdmin = false,
  ) {
    const repository = await this.get(id);
    const normalizedUserId = String(userId ?? '').trim() || null;
    if (!isSystemAdmin && repository.createdBy !== normalizedUserId) {
      throw new NotFoundException('代码库不存在');
    }
    repository.isPublic = isPublic;
    const saved = await this.em.save(repository);
    try {
      await this.codeGraphSync.updateRepositoryVisibility(
        saved.id,
        saved.isPublic,
        saved.createdBy,
        saved.reviewStatus,
      );
    } catch (error) {
      this.logger.warn(
        `代码库可见性已写入 PostgreSQL，但 Neo4j 更新失败：id=${saved.id}, error=${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return saved;
  }

  private async syncGraphAccess(repository: CodeRepositoryEntity) {
    try {
      await this.codeGraphSync.updateRepositoryVisibility(
        repository.id,
        repository.isPublic,
        repository.createdBy,
        repository.reviewStatus,
      );
    } catch (error) {
      this.logger.warn(
        `代码库访问范围已写入 PostgreSQL，但 Neo4j 更新失败：id=${repository.id}, error=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 删除代码库记录及其静态索引；仅删除本服务管理的 Git 克隆目录。 */
  async remove(id: string, userId?: string | null, isSystemAdmin = false) {
    let repository: CodeRepositoryEntity;
    try {
      repository = await this.getManageable(id, userId, isSystemAdmin);
    } catch {
      throw new NotFoundException('代码库不存在');
    }
    if (repository.status === 'syncing') {
      throw new ConflictException('代码库正在同步，请稍后再删除');
    }

    try {
      await this.codeGraphSync.deleteRepositoryGraph(repository.id);
    } catch (graphError) {
      this.logger.warn(
        `代码库图谱清理失败，继续删除代码索引：id=${repository.id}, error=${graphError instanceof Error ? graphError.message : String(graphError)}`,
      );
    }
    await this.em.delete(CodeRepositoryEntity, repository.id);
    if (repository.remoteUrl && this.isManagedClonePath(repository.rootPath)) {
      await fs.rm(repository.rootPath, { recursive: true, force: true });
    }
    this.logger.log(
      `已删除代码库：name=${repository.name}, id=${repository.id}`,
    );
    return { id: repository.id, deleted: true };
  }

  async listSymbols(
    id: string,
    query?: string,
    limit = 50,
    userId?: string | null,
    isSystemAdmin = false,
  ) {
    const repository = await this.getReadable(id, userId, isSystemAdmin);
    const normalizedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const builder = this.em
      .createQueryBuilder(CodeSymbolEntity, 'symbol')
      .where('symbol.repository_id = :repositoryId', {
        repositoryId: repository.id,
      })
      .orderBy('symbol.start_line', 'ASC')
      .take(normalizedLimit);
    if (query?.trim()) {
      const value = `%${query.trim()}%`;
      builder.andWhere(
        '(symbol.name ILIKE :value OR symbol.qualified_name ILIKE :value OR symbol.relative_path ILIKE :value)',
        { value },
      );
    }
    return builder.getMany();
  }

  /** 供管理页或问题排查查看同步时自动生成的“业务词 → 代码锚点”映射。 */
  async glossary(id: string, userId?: string | null, isSystemAdmin = false) {
    const repository = await this.getReadable(id, userId, isSystemAdmin);
    return {
      repositoryId: repository.id,
      repositoryName: repository.name,
      updatedAt: repository.glossaryUpdatedAt ?? null,
      entries: repository.businessGlossary ?? [],
    };
  }

  /**
   * 创建一条“正在导入”的记录并立即返回。
   *
   * 克隆远端仓库可能耗时很久，不能把它放在 HTTP 请求中，否则前端弹窗会一直等待。
   * 因此先持久化进度为 1% 的代码库记录，再由控制器调度后续后台任务；页面拿到
   * 这条记录后即可关闭弹窗、展示进度卡片并轮询状态。
   *
   * 安全边界：不接受本地路径/文件协议，不接受 HTTPS 内嵌凭据；克隆目录由 UUID 生成，
   * git 使用参数数组启动且设置 GIT_TERMINAL_PROMPT=0，用户输入绝不会经过 shell 解释。
   */
  async startImportFromGit(
    dto: ImportGitRepositoryDto,
    createdBy?: string | null,
  ) {
    if (
      dto.sshPrivateKey?.trim() &&
      !/^(git@|ssh:\/\/)/i.test(dto.gitUrl.trim())
    ) {
      throw new BadRequestException(
        'SSH 私钥只适用于 SSH Git 地址，请改用 git@主机:组织/项目.git 或 ssh:// 主机地址',
      );
    }
    const remote = this.validateGitUrl(dto.gitUrl);
    const cloneRoot = await this.cloneRootPath();
    const id = randomUUID();
    const targetPath = join(cloneRoot, id);
    const displayName = await this.uniqueName(
      dto.name?.trim() || remote.repositoryName,
    );
    const repository = this.em.create(CodeRepositoryEntity, {
      id,
      name: displayName,
      createdBy: String(createdBy ?? '').trim() || null,
      isPublic: dto.isPublic ?? false,
      rootPath: targetPath,
      remoteUrl: remote.normalizedUrl,
      branchName: dto.branch.trim(),
      status: 'syncing',
      reviewStatus: 'pending',
      sourceRevision: 0,
      symbolCount: 0,
      fileCount: 0,
      lastSyncedAt: null,
      lastError: null,
      syncStartedAt: new Date(),
      syncStage: '正在克隆远端仓库',
      syncProgress: 1,
      syncTotalFiles: 0,
      syncProcessedFiles: 0,
    });
    this.logger.log(
      `已提交 Git 代码库导入：name=${displayName}, host=${remote.host}`,
    );
    return this.em.save(repository);
  }

  /**
   * 在后台完成 Git 克隆。成功后将记录暂时切回 ready，供 CodeSyncService 接手建立索引；
   * 失败则保留记录和失败原因，用户可以在列表中直接看到原因并重新同步/重新导入。
   */
  async cloneImportedRepository(
    id: string,
    sshPrivateKey?: string,
    sshPassphrase?: string,
  ) {
    const repository = await this.get(id);
    if (!repository.remoteUrl) {
      throw new BadRequestException('该代码库没有远端 Git 地址，无法克隆');
    }
    try {
      await this.em.update(CodeRepositoryEntity, repository.id, {
        status: 'syncing',
        syncStage: '正在克隆远端仓库',
        syncProgress: 2,
        lastError: null,
      });
      await this.runGitClone(
        repository.remoteUrl,
        repository.rootPath,
        repository.branchName ?? undefined,
        sshPrivateKey,
        sshPassphrase,
      );
      // CodeSyncService.start 会将状态重新标记为 syncing 并接管后续进度。
      // 这里短暂设为 ready 是为了通过其“不可并发同步”的保护检查。
      await this.em.update(CodeRepositoryEntity, repository.id, {
        status: 'ready',
        syncStage: '克隆完成，准备建立索引',
        syncProgress: 4,
        syncStartedAt: null,
      });
      return this.get(repository.id);
    } catch (error) {
      await this.markImportFailed(repository.id, error);
      throw error;
    }
  }

  /** 写入可见的失败状态；克隆目录仅限由本服务生成时才会清理。 */
  async markImportFailed(id: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const repository = await this.em.findOne(CodeRepositoryEntity, {
      where: { id },
    });
    if (!repository) return;
    await this.em.update(CodeRepositoryEntity, id, {
      status: 'failed',
      syncStartedAt: null,
      syncStage: '导入失败',
      lastError: message,
    });
    if (repository.remoteUrl && this.isManagedClonePath(repository.rootPath)) {
      await fs
        .rm(repository.rootPath, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  /**
   * 默认目录只能由部署者设置，不能通过 HTTP 参数覆盖。
   * 开发环境从 backend 目录启动时，父目录通常就是同时包含前后端的项目根目录。
   */
  private defaultRootPath() {
    const rootPath = resolve(
      process.env.CODE_REPOSITORY_DEFAULT_PATH ?? resolve(process.cwd(), '..'),
    );
    if (!existsSync(rootPath)) {
      throw new Error(`默认代码库目录不存在：${rootPath}`);
    }
    if (
      rootPath === resolve('/') ||
      rootPath === resolve(process.env.HOME ?? '/')
    ) {
      throw new Error('代码库目录过于宽泛，不能使用根目录或用户主目录');
    }
    return rootPath;
  }

  private async cloneRootPath() {
    const configured = process.env.CODE_REPOSITORY_CLONE_ROOT;
    const cloneRoot = resolve(
      configured ?? join(process.cwd(), 'data', 'code-repositories'),
    );
    if (
      cloneRoot === resolve('/') ||
      cloneRoot === resolve(process.env.HOME ?? '/')
    ) {
      throw new Error('代码克隆目录过于宽泛，不能使用根目录或用户主目录');
    }
    await fs.mkdir(cloneRoot, { recursive: true });
    return await fs.realpath(cloneRoot);
  }

  private isManagedClonePath(input: string) {
    const cloneRoot = resolve(
      process.env.CODE_REPOSITORY_CLONE_ROOT ??
        join(process.cwd(), 'data', 'code-repositories'),
    );
    const target = resolve(input);
    const remainder = relative(cloneRoot, target);
    return (
      Boolean(remainder) &&
      !isAbsolute(remainder) &&
      !remainder.startsWith('..')
    );
  }

  /** 读取远端 heads，不克隆仓库；SSH 凭据只在本次命令期间使用。 */
  async listRemoteBranches(dto: ListGitBranchesDto) {
    if (
      dto.sshPrivateKey?.trim() &&
      !/^(git@|ssh:\/\/)/i.test(dto.gitUrl.trim())
    ) {
      throw new BadRequestException(
        'SSH 私钥只适用于 SSH Git 地址，请改用 git@主机:组织/项目.git 或 ssh:// 主机地址',
      );
    }
    const remote = this.validateGitUrl(dto.gitUrl);
    const credential = dto.sshPrivateKey?.trim()
      ? await this.prepareSshCredential(
          dto.sshPrivateKey.trim(),
          dto.sshPassphrase,
        )
      : null;
    try {
      const result = await this.runProcess(
        'git',
        ['ls-remote', '--heads', '--quiet', '--', remote.normalizedUrl],
        {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          ...(credential?.env ?? {}),
        },
        30_000,
      );
      const branches = result.stdout
        .split(/\r?\n/)
        .map((line) => line.match(/^\S+\s+refs\/heads\/(.+)$/)?.[1])
        .filter((branch): branch is string => Boolean(branch));
      if (!branches.length) {
        throw new BadRequestException('远端仓库没有可用分支');
      }
      return [...new Set(branches)].sort((left, right) =>
        left.localeCompare(right),
      );
    } finally {
      await credential?.cleanup();
    }
  }

  private validateGitUrl(input: string) {
    const value = input.trim();
    let host = '';
    let normalizedUrl = value;
    if (/^git@/i.test(value)) {
      const match = value.match(/^git@([A-Za-z0-9.-]+):([^\s]+)$/);
      if (!match) throw new BadRequestException('SSH Git 地址格式无效');
      host = match[1].toLowerCase();
    } else {
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        throw new BadRequestException('Git 地址格式无效');
      }
      if (!['https:', 'http:', 'ssh:'].includes(parsed.protocol)) {
        throw new BadRequestException('只允许 HTTPS、HTTP 或 SSH Git 地址');
      }
      if (parsed.username || parsed.password) {
        throw new BadRequestException(
          'Git 地址不能包含用户名、密码或 Token；请使用部署环境中的 SSH 凭据',
        );
      }
      host = parsed.hostname.toLowerCase();
      normalizedUrl = parsed.toString().replace(/\/$/, '');
    }
    const allowedHosts = (
      process.env.CODE_REPOSITORY_GIT_ALLOWED_HOSTS ??
      'github.com,gitlab.com,gitee.com'
    )
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (!allowedHosts.includes(host)) {
      throw new BadRequestException(`Git 地址主机不在允许列表中：${host}`);
    }
    const pathPart = /^git@/i.test(value)
      ? value.split(':').slice(1).join(':')
      : new URL(normalizedUrl).pathname;
    const repositoryName =
      basename(pathPart).replace(/\.git$/i, '') || 'git-repository';
    return { host, normalizedUrl, repositoryName };
  }

  private async uniqueName(base: string) {
    const normalized = base.slice(0, 100) || 'git-repository';
    const existing = await this.em.findOne(CodeRepositoryEntity, {
      where: { name: normalized },
    });
    return existing ? `${normalized}-${Date.now().toString(36)}` : normalized;
  }

  private async runGitClone(
    gitUrl: string,
    targetPath: string,
    branch?: string,
    sshPrivateKey?: string,
    sshPassphrase?: string,
  ) {
    if (sshPassphrase && !sshPrivateKey) {
      throw new BadRequestException('填写 SSH 密码短语时必须同时提供 SSH 私钥');
    }
    const args = ['clone', '--depth', '1', '--single-branch', '--no-tags'];
    if (branch) args.push('--branch', branch);
    args.push('--', gitUrl, targetPath);
    const credential = sshPrivateKey
      ? await this.prepareSshCredential(sshPrivateKey, sshPassphrase)
      : null;
    try {
      const env = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ...(credential?.env ?? {}),
      };
      await this.runProcess('git', args, env, 120_000);
    } finally {
      await credential?.cleanup();
    }
  }

  /** 将用户提交的私钥写入临时目录；导入完成后由 cleanup 删除，不进入数据库。 */
  private async prepareSshCredential(privateKey: string, passphrase?: string) {
    const directory = await fs.mkdtemp(join(tmpdir(), 'knowledge-hub-ssh-'));
    const keyPath = join(directory, 'id_import');
    const askpassPath = join(directory, 'askpass.sh');
    await fs.writeFile(keyPath, `${privateKey.trim()}\n`, { mode: 0o600 });
    const cleanupFiles = async () => {
      await fs.rm(directory, { recursive: true, force: true });
    };

    if (!passphrase) {
      return {
        env: {
          GIT_SSH_COMMAND: `ssh -i ${keyPath} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new`,
        },
        cleanup: cleanupFiles,
      };
    }

    await fs.writeFile(
      askpassPath,
      '#!/bin/sh\nprintf \'%s\' "$SSH_KEY_PASSPHRASE"\n',
      { mode: 0o700 },
    );
    const agent = await this.runProcess(
      'ssh-agent',
      ['-s'],
      process.env,
      10_000,
    );
    const socket = agent.stdout.match(/SSH_AUTH_SOCK=([^;]+);/)?.[1];
    const pid = agent.stdout.match(/SSH_AGENT_PID=([0-9]+);/)?.[1];
    if (!socket || !pid) {
      await cleanupFiles();
      throw new BadRequestException('无法启动临时 SSH Agent');
    }
    const agentEnv = {
      ...process.env,
      SSH_AUTH_SOCK: socket,
      SSH_AGENT_PID: pid,
      SSH_ASKPASS: askpassPath,
      SSH_ASKPASS_REQUIRE: 'force',
      SSH_KEY_PASSPHRASE: passphrase,
      DISPLAY: ':0',
    };
    try {
      await this.runProcess('ssh-add', [keyPath], agentEnv, 10_000);
    } catch (error) {
      await this.runProcess('ssh-agent', ['-k'], agentEnv, 5_000).catch(
        () => undefined,
      );
      await cleanupFiles();
      throw new BadRequestException(
        `SSH 私钥或密码短语无效：${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return {
      env: {
        SSH_AUTH_SOCK: socket,
        SSH_AGENT_PID: pid,
        GIT_SSH_COMMAND:
          'ssh -o IdentitiesOnly=no -o StrictHostKeyChecking=accept-new',
      },
      cleanup: async () => {
        await this.runProcess('ssh-agent', ['-k'], agentEnv, 5_000).catch(
          () => undefined,
        );
        await cleanupFiles();
      },
    };
  }

  private runProcess(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    timeoutMs: number,
  ) {
    return new Promise<{ stdout: string; stderr: string }>(
      (resolveProcess, rejectProcess) => {
        const child = spawn(command, args, {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout = `${stdout}${chunk.toString()}`.slice(-5000);
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr = `${stderr}${chunk.toString()}`.slice(-5000);
        });
        const timeout = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
        child.once('error', (error) => {
          clearTimeout(timeout);
          rejectProcess(
            new BadRequestException(`无法启动 ${command}：${error.message}`),
          );
        });
        child.once('close', (code) => {
          clearTimeout(timeout);
          if (code === 0) {
            resolveProcess({ stdout, stderr });
            return;
          }
          rejectProcess(
            new BadRequestException(
              `${command} 执行失败：${stderr.trim() || `退出码 ${code ?? 'unknown'}`}`,
            ),
          );
        });
      },
    );
  }
}
