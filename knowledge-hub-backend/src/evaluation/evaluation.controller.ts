import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CreateEvaluationExperimentDto } from './dto/create-evaluation-experiment.dto';
import { CreateEvaluationRunDto } from './dto/create-evaluation-run.dto';
import { QueryEvaluationExperimentDto } from './dto/query-evaluation-experiment.dto';
import { UpdateEvaluationExperimentDto } from './dto/update-evaluation-experiment.dto';
import { UpsertEvaluationCaseDto } from './dto/upsert-evaluation-case.dto';
import { EvaluationService } from './evaluation.service';
import type { UploadedFile as MultipartFile } from '../document/types/uploaded-file';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { resolveRequestUserId } from '../common/security/request-user';

@Controller('evaluations')
export class EvaluationController {
  constructor(private readonly service: EvaluationService) {}

  @Get('chat-latency')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  chatLatency(@CurrentUser() user?: AuthenticatedUser) {
    return this.service.chatLatency(this.access(user).userId);
  }

  @Get('experiments')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listExperiments(
    @Query() query: QueryEvaluationExperimentDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.listExperiments(query, this.access(user));
  }

  @Post('experiments')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  createExperiment(
    @Body() dto: CreateEvaluationExperimentDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.createExperiment(dto, this.access(user));
  }

  @Get('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  getExperiment(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.getExperiment(experimentId, this.access(user));
  }

  @Patch('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  updateExperiment(
    @Param('experimentId') experimentId: string,
    @Body() dto: UpdateEvaluationExperimentDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.updateExperiment(experimentId, dto, this.access(user));
  }

  @Delete('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  archiveExperiment(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.archiveExperiment(experimentId, this.access(user));
  }

  @Delete('experiments/:experimentId/permanent')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  deleteExperiment(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.deleteExperiment(experimentId, this.access(user));
  }

  @Post('experiments/:experimentId/clone')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  cloneExperiment(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.cloneExperiment(experimentId, this.access(user));
  }

  @Get('experiments/:experimentId/cases')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listCases(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.listCases(experimentId, this.access(user));
  }

  @Post('experiments/:experimentId/cases')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  createCase(
    @Param('experimentId') experimentId: string,
    @Body() dto: UpsertEvaluationCaseDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.createCase(experimentId, dto, this.access(user));
  }

  @Patch('experiments/:experimentId/cases/:caseId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  updateCase(
    @Param('experimentId') experimentId: string,
    @Param('caseId') caseId: string,
    @Body() dto: UpsertEvaluationCaseDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.updateCase(
      experimentId,
      caseId,
      dto,
      this.access(user),
    );
  }

  @Delete('experiments/:experimentId/cases/:caseId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  removeCase(
    @Param('experimentId') experimentId: string,
    @Param('caseId') caseId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.removeCase(experimentId, caseId, this.access(user));
  }

  @Get('cases/import-template')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  async downloadImportTemplate(@Res() response: Response) {
    const buffer = await this.service.createExcelTemplate();
    response.setHeader(
      'content-type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'content-disposition',
      'attachment; filename="evaluation-cases-template.xlsx"',
    );
    response.send(buffer);
  }

  @Post('experiments/:experimentId/cases/import')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  importCases(
    @Param('experimentId') experimentId: string,
    @UploadedFile() file: MultipartFile,
    @Query('dryRun') dryRun?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!file)
      throw new BadRequestException('请上传 Excel 文件（字段名 file）');
    if (!/\.xlsx$/i.test(file.originalname || '')) {
      throw new BadRequestException('批量导入仅支持 .xlsx 文件');
    }
    return this.service.importExcel(
      experimentId,
      file.buffer,
      dryRun !== 'false',
      this.access(user),
    );
  }

  @Post('experiments/:experimentId/dataset-syncs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_RUN)
  requestDatasetSync(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.requestDatasetSync(experimentId, this.access(user));
  }

  @Get('experiments/:experimentId/dataset-syncs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listDatasetSyncs(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.listSyncs(experimentId, this.access(user));
  }

  @Post('experiments/:experimentId/runs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_RUN)
  requestRun(
    @Param('experimentId') experimentId: string,
    @Body() dto: CreateEvaluationRunDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.requestRun(experimentId, dto, this.access(user));
  }

  @Get('experiments/:experimentId/runs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listRuns(
    @Param('experimentId') experimentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.listRuns(experimentId, this.access(user));
  }

  @Get('runs/:runId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  getRun(
    @Param('runId') runId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.service.getRun(runId, this.access(user));
  }

  private access(user?: AuthenticatedUser) {
    return {
      userId: resolveRequestUserId(user, undefined, { required: true })!,
      isSystemAdmin: Boolean(user?.isSystemAdmin),
    };
  }
}
