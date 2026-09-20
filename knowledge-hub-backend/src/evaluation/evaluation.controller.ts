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

@Controller('evaluations')
export class EvaluationController {
  constructor(private readonly service: EvaluationService) {}

  @Get('experiments')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listExperiments(@Query() query: QueryEvaluationExperimentDto) {
    return this.service.listExperiments(query);
  }

  @Post('experiments')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  createExperiment(@Body() dto: CreateEvaluationExperimentDto) {
    return this.service.createExperiment(dto);
  }

  @Get('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  getExperiment(@Param('experimentId') experimentId: string) {
    return this.service.getExperiment(experimentId);
  }

  @Patch('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  updateExperiment(
    @Param('experimentId') experimentId: string,
    @Body() dto: UpdateEvaluationExperimentDto,
  ) {
    return this.service.updateExperiment(experimentId, dto);
  }

  @Delete('experiments/:experimentId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  archiveExperiment(@Param('experimentId') experimentId: string) {
    return this.service.archiveExperiment(experimentId);
  }

  @Delete('experiments/:experimentId/permanent')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  deleteExperiment(@Param('experimentId') experimentId: string) {
    return this.service.deleteExperiment(experimentId);
  }

  @Post('experiments/:experimentId/clone')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  cloneExperiment(
    @Param('experimentId') experimentId: string,
    @Body('createdBy') createdBy?: string,
  ) {
    return this.service.cloneExperiment(experimentId, createdBy);
  }

  @Get('experiments/:experimentId/cases')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listCases(@Param('experimentId') experimentId: string) {
    return this.service.listCases(experimentId);
  }

  @Post('experiments/:experimentId/cases')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  createCase(
    @Param('experimentId') experimentId: string,
    @Body() dto: UpsertEvaluationCaseDto,
  ) {
    return this.service.createCase(experimentId, dto);
  }

  @Patch('experiments/:experimentId/cases/:caseId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  updateCase(
    @Param('experimentId') experimentId: string,
    @Param('caseId') caseId: string,
    @Body() dto: UpsertEvaluationCaseDto,
  ) {
    return this.service.updateCase(experimentId, caseId, dto);
  }

  @Delete('experiments/:experimentId/cases/:caseId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_WRITE)
  removeCase(
    @Param('experimentId') experimentId: string,
    @Param('caseId') caseId: string,
  ) {
    return this.service.removeCase(experimentId, caseId);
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
    );
  }

  @Post('experiments/:experimentId/dataset-syncs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_RUN)
  requestDatasetSync(@Param('experimentId') experimentId: string) {
    return this.service.requestDatasetSync(experimentId);
  }

  @Get('experiments/:experimentId/dataset-syncs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listDatasetSyncs(@Param('experimentId') experimentId: string) {
    return this.service.listSyncs(experimentId);
  }

  @Post('experiments/:experimentId/runs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_RUN)
  requestRun(
    @Param('experimentId') experimentId: string,
    @Body() dto: CreateEvaluationRunDto,
  ) {
    return this.service.requestRun(experimentId, dto);
  }

  @Get('experiments/:experimentId/runs')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  listRuns(@Param('experimentId') experimentId: string) {
    return this.service.listRuns(experimentId);
  }

  @Get('runs/:runId')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_READ)
  getRun(@Param('runId') runId: string) {
    return this.service.getRun(runId);
  }
}
