import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  Post,
  Query,
  Patch,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ImportGitRepositoryDto } from './dto/import-git-repository.dto';
import { UpdateCodeRepositoryVisibilityDto } from './dto/update-code-repository-visibility.dto';
import { ListGitBranchesDto } from './dto/list-git-branches.dto';
import { CodeRepositoryService } from './code-repository.service';
import { CodeSyncService } from './code-sync.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { resolveRequestUserId } from '../common/security/request-user';
import { CreateCodeAnalysisTaskDto } from './dto/create-code-analysis-task.dto';
import { CodeAnalysisWorkerService } from './code-analysis-worker.service';

/** 代码库管理 API：路径由服务端配置，接口只暴露受控默认库与同步动作。 */
@Controller('code/repositories')
export class CodeController {
  private readonly logger = new Logger(CodeController.name);

  constructor(
    private readonly repositories: CodeRepositoryService,
    private readonly sync: CodeSyncService,
    private readonly analysisWorker: CodeAnalysisWorkerService,
  ) {}

  @Get()
  @RequirePermission(RBAC_PERMISSIONS.CODE_READ)
  list(
    @Query('scope') scope: 'mine' | 'public' | 'visible' = 'visible',
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const normalizedScope = ['mine', 'public', 'visible'].includes(scope)
      ? scope
      : 'visible';
    return this.repositories.list(
      resolveRequestUserId(user, undefined),
      normalizedScope,
      false,
    );
  }

  @Post('default')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  ensureDefault() {
    return this.repositories.ensureDefaultRepository();
  }

  @Post('git-branches')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  listGitBranches(@Body() dto: ListGitBranchesDto) {
    return this.repositories.listRemoteBranches(dto);
  }

  /**
   * 只创建导入任务并立即返回 202；克隆和索引在后台执行。
   * 这样前端可关闭弹窗，直接在代码库列表看到持续更新的进度条。
   */
  @Post('import-git')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  @HttpCode(HttpStatus.ACCEPTED)
  async importGitRepository(
    @Body() dto: ImportGitRepositoryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    try {
      const repository = await this.repositories.startImportFromGit(
        dto,
        resolveRequestUserId(user, undefined),
      );
      // SSH 私钥和密码短语仅存在于这条异步调用的内存中，克隆结束后即由服务清理。
      // 不 await：HTTP 响应不能被耗时的网络克隆和代码解析阻塞。
      void this.completeGitImport(
        repository.id,
        dto.sshPrivateKey?.trim(),
        dto.sshPassphrase,
      );
      return repository;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (
        /kh_code_|relation .* does not exist|column .* does not exist/i.test(
          message,
        )
      ) {
        throw new ServiceUnavailableException(
          '代码库数据表或字段尚未初始化，请在后端执行 pnpm migration:run 后重启服务',
        );
      }
      throw new BadRequestException(`代码库导入失败：${message}`);
    }
  }

  private async completeGitImport(
    repositoryId: string,
    sshPrivateKey?: string,
    sshPassphrase?: string,
  ) {
    try {
      const repository = await this.repositories.cloneImportedRepository(
        repositoryId,
        sshPrivateKey,
        sshPassphrase,
      );
      await this.sync.start(repository);
    } catch (error) {
      // cloneImportedRepository 已会落库失败状态；这里覆盖同步启动阶段的极少数异常。
      await this.repositories
        .markImportFailed(repositoryId, error)
        .catch(() => undefined);
      this.logger.error(
        `Git 代码库后台导入失败：id=${repositoryId}, error=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  @Post(':id/sync')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  @HttpCode(HttpStatus.ACCEPTED)
  async syncRepository(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    try {
      return await this.sync.start(
        await this.repositories.getManageable(
          id,
          resolveRequestUserId(user, undefined),
          this.isSystemAdmin(user),
        ),
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (
        /kh_code_|relation .* does not exist|column .* does not exist/i.test(
          message,
        )
      ) {
        throw new ServiceUnavailableException(
          '代码库数据表或字段尚未初始化，请在后端执行 pnpm migration:run 后重启服务',
        );
      }
      throw new BadRequestException(`代码库同步失败：${message}`);
    }
  }

  /** 审核工作台：查询代码库审核队列。 */
  @Get('review-workbench')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  reviewWorkbench() {
    return this.repositories.listReviewRepositories();
  }

  /** 返回 Worker 运行参数和队列概况，便于部署健康检查和排障。 */
  @Get('analysis/worker-status')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  workerStatus() {
    return this.analysisWorker.getStatus();
  }

  /** 提交全仓库只读分析任务；结果由常驻 Worker 异步生成。 */
  @Post(':id/analysis')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  @HttpCode(HttpStatus.ACCEPTED)
  async analyzeRepository(
    @Param('id') id: string,
    @Body() dto?: CreateCodeAnalysisTaskDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const repository = await this.repositories.getReadable(
      id,
      resolveRequestUserId(user, undefined),
      false,
    );
    return this.analysisWorker.enqueue(
      repository.id,
      resolveRequestUserId(user, undefined),
      dto?.instruction,
    );
  }

  /** 查询指定代码库最近一次全仓库分析任务。 */
  @Get(':id/analysis')
  @RequirePermission(RBAC_PERMISSIONS.CODE_READ)
  async latestAnalysis(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const repository = await this.repositories.getReadable(
      id,
      resolveRequestUserId(user, undefined),
      false,
    );
    return this.analysisWorker.latest(repository.id);
  }

  /** 审核代码库并记录审核人及意见。 */
  @Patch(':id/review')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  review(
    @Param('id') id: string,
    @Body() body: { status?: 'approved' | 'rejected'; comment?: string },
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (body.status !== 'approved' && body.status !== 'rejected') {
      throw new BadRequestException('审核状态只能是 approved 或 rejected');
    }
    if (body.status === 'rejected' && (typeof body.comment !== 'string' || !body.comment.trim())) {
      throw new BadRequestException('请填写驳回原因');
    }
    return this.repositories.reviewRepository(
      id,
      body.status,
      body.comment,
      resolveRequestUserId(user, undefined, { required: true })!,
    );
  }

  /** 提交人修改代码库或重新同步后重新提交审核。 */
  @Post(':id/resubmit-review')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  async resubmitReview(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const repository = await this.repositories.resubmitRepository(
      id,
      resolveRequestUserId(user, undefined),
      this.isSystemAdmin(user),
    );
    return this.sync.start(repository);
  }

  @Delete(':id')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  removeRepository(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.repositories.remove(
      id,
      resolveRequestUserId(user, undefined),
      this.isSystemAdmin(user),
    );
  }

  @Patch(':id/visibility')
  @RequirePermission(RBAC_PERMISSIONS.CODE_MANAGE)
  updateVisibility(
    @Param('id') id: string,
    @Body() dto: UpdateCodeRepositoryVisibilityDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.repositories.updateVisibility(
      id,
      dto.isPublic,
      resolveRequestUserId(user, undefined),
      this.isSystemAdmin(user),
    );
  }

  @Get(':id/symbols')
  @RequirePermission(RBAC_PERMISSIONS.CODE_READ)
  listSymbols(
    @Param('id') id: string,
    @Query('query') query?: string,
    @Query('limit') limit?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.repositories.listSymbols(
      id,
      query,
      Number(limit ?? 50),
      resolveRequestUserId(user, undefined),
      false,
    );
  }

  @Get(':id/glossary')
  @RequirePermission(RBAC_PERMISSIONS.CODE_READ)
  glossary(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    return this.repositories.glossary(
      id,
      resolveRequestUserId(user, undefined),
      false,
    );
  }

  private isSystemAdmin(user?: AuthenticatedUser) {
    return Boolean(user?.isSystemAdmin);
  }
}
