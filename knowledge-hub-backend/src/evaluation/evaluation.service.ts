import { latencySummary } from './latency';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { createHash, randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { CreateEvaluationExperimentDto } from './dto/create-evaluation-experiment.dto';
import { CreateEvaluationRunDto } from './dto/create-evaluation-run.dto';
import { QueryEvaluationExperimentDto } from './dto/query-evaluation-experiment.dto';
import { UpdateEvaluationExperimentDto } from './dto/update-evaluation-experiment.dto';
import { UpsertEvaluationCaseDto } from './dto/upsert-evaluation-case.dto';
import { EvaluationCaseEntity } from './entities/evaluation-case.entity';
import { EvaluationExperimentEntity } from './entities/evaluation-experiment.entity';
import { EvaluationRunEntity } from './entities/evaluation-run.entity';
import { EvaluationRunItemEntity } from './entities/evaluation-run-item.entity';
import { EvaluationDatasetSyncEntity } from './entities/evaluation-sync.entity';
import { EvaluationJobService } from './evaluation-job.service';

type ImportIssue = { row: number; field?: string; message: string };
type ImportPreview = {
  rows: UpsertEvaluationCaseDto[];
  errors: ImportIssue[];
  warnings: ImportIssue[];
};
type EvaluationAccess = { userId: string; isSystemAdmin: boolean };

@Injectable()
export class EvaluationService {
  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly jobs: EvaluationJobService,
  ) {}

  async chatLatency(userId: string) {
    const rows: { duration: number; first: number | null; stages?: unknown }[] = await this.em.query(
      `SELECT m.metadata->'durationMs' AS duration, m.metadata->'firstTextMs' AS first, m.metadata->'stages' AS stages
       FROM kh_chat_message m JOIN kh_chat_session s ON s.id = m.session_id
       WHERE s.user_id = $1 AND NOT s.deleted AND m.role = 'assistant'
         AND jsonb_typeof(m.metadata->'durationMs') = 'number'
       ORDER BY m.created_at DESC, m.id DESC LIMIT 50`,
      [userId],
    );
    const first = latencySummary(rows.flatMap(row => row.first == null ? [] : [row.first]));
    return {
      ...latencySummary(rows.map(row => row.duration)),
      firstTextP95Ms: first.p95Ms,
      firstTextCount: first.count,
      stages: rows.find(row => Array.isArray(row.stages) && row.stages.length)?.stages ?? [],
    };
  }

  async listExperiments(
    query: QueryEvaluationExperimentDto,
    access: EvaluationAccess,
  ) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const qb = this.em
      .getRepository(EvaluationExperimentEntity)
      .createQueryBuilder('experiment')
      .orderBy('experiment.updatedAt', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);
    if (!access.isSystemAdmin) {
      qb.andWhere('experiment.createdBy = :userId', {
        userId: access.userId,
      });
    }
    if (query.status) qb.andWhere('experiment.status = :status', query);
    if (query.keyword?.trim()) {
      qb.andWhere(
        '(experiment.name ILIKE :keyword OR experiment.description ILIKE :keyword)',
        {
          keyword: `%${query.keyword.trim()}%`,
        },
      );
    }
    const [items, total] = await qb.getManyAndCount();
    const ids = items.map((item) => item.id);
    const caseCounts = ids.length
      ? await this.em
          .getRepository(EvaluationCaseEntity)
          .createQueryBuilder('item')
          .select('item.experiment_id', 'experimentId')
          .addSelect('COUNT(*)', 'total')
          .addSelect('COUNT(*) FILTER (WHERE item.enabled = true)', 'enabled')
          .where('item.experiment_id IN (:...ids)', { ids })
          .groupBy('item.experiment_id')
          .getRawMany()
      : [];
    const countByExperiment = new Map(
      caseCounts.map((item) => [
        item.experimentId,
        { total: Number(item.total), enabled: Number(item.enabled) },
      ]),
    );
    return {
      items: items.map((item) => ({
        ...item,
        caseCount: countByExperiment.get(item.id)?.total ?? 0,
        enabledCaseCount: countByExperiment.get(item.id)?.enabled ?? 0,
      })),
      total,
      page,
      pageSize,
    };
  }

  async createExperiment(
    dto: CreateEvaluationExperimentDto,
    access: EvaluationAccess,
  ) {
    const id = randomUUID();
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('实验名称不能为空');
    const experiment = this.em.create(EvaluationExperimentEntity, {
      id,
      name,
      description: dto.description?.trim() || null,
      status: 'draft',
      datasetName: `kh-eval-${this.slug(name)}-${id.slice(0, 8)}`,
      revision: 1,
      syncStatus: 'not_synced',
      defaultMode: dto.defaultMode ?? 'auto',
      defaultTopK: dto.defaultTopK ?? 5,
      createdBy: access.userId,
    });
    return this.em.save(experiment);
  }

  async getExperiment(id: string, access: EvaluationAccess) {
    const experiment = await this.findExperiment(id, access);
    const [caseCount, enabledCaseCount, latestRun, latestSync] =
      await Promise.all([
        this.em.count(EvaluationCaseEntity, { where: { experimentId: id } }),
        this.em.count(EvaluationCaseEntity, {
          where: { experimentId: id, enabled: true },
        }),
        this.em.findOne(EvaluationRunEntity, {
          where: { experimentId: id },
          order: { createdAt: 'DESC' },
        }),
        this.em.findOne(EvaluationDatasetSyncEntity, {
          where: { experimentId: id },
          order: { createdAt: 'DESC' },
        }),
      ]);
    return { experiment, caseCount, enabledCaseCount, latestRun, latestSync };
  }

  async updateExperiment(
    id: string,
    dto: UpdateEvaluationExperimentDto,
    access: EvaluationAccess,
  ) {
    const experiment = await this.findExperiment(id, access);
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException('实验名称不能为空');
      experiment.name = name;
    }
    if (dto.description !== undefined)
      experiment.description = dto.description?.trim() || null;
    if (dto.status !== undefined) experiment.status = dto.status;
    if (dto.defaultMode !== undefined) experiment.defaultMode = dto.defaultMode;
    if (dto.defaultTopK !== undefined) experiment.defaultTopK = dto.defaultTopK;
    return this.em.save(experiment);
  }

  async archiveExperiment(id: string, access: EvaluationAccess) {
    const experiment = await this.findExperiment(id, access);
    experiment.status = 'archived';
    return this.em.save(experiment);
  }

  /**
   * 永久删除评估实验及其本地关联数据。
   * 运行或同步中的实验必须等待任务结束，避免后台任务继续写入已删除的数据。
   */
  async deleteExperiment(id: string, access: EvaluationAccess) {
    const experiment = await this.findExperiment(id, access);
    const [activeRunCount, activeSyncCount] = await Promise.all([
      this.em.count(EvaluationRunEntity, {
        where: [
          { experimentId: id, status: 'queued' },
          { experimentId: id, status: 'running' },
        ],
      }),
      this.em.count(EvaluationDatasetSyncEntity, {
        where: [
          { experimentId: id, status: 'queued' },
          { experimentId: id, status: 'running' },
        ],
      }),
    ]);
    if (
      activeRunCount ||
      activeSyncCount ||
      experiment.syncStatus === 'syncing'
    ) {
      throw new BadRequestException(
        '实验存在运行中或同步中的任务，请等待任务结束后再删除',
      );
    }

    await this.em.transaction(async (transaction) => {
      // run_item 通过 run_id 级联删除；其余关联表按依赖顺序显式清理。
      await transaction.delete(EvaluationRunEntity, { experimentId: id });
      await transaction.delete(EvaluationDatasetSyncEntity, {
        experimentId: id,
      });
      await transaction.delete(EvaluationCaseEntity, { experimentId: id });
      await transaction.delete(EvaluationExperimentEntity, { id });
    });
    return { id, name: experiment.name, deleted: true };
  }

  async cloneExperiment(id: string, access: EvaluationAccess) {
    const source = await this.findExperiment(id, access);
    const sourceCases = await this.em.find(EvaluationCaseEntity, {
      where: { experimentId: id },
    });
    const clone = await this.createExperiment(
      {
        name: `${source.name}（副本）`,
        description: source.description ?? undefined,
        defaultMode: source.defaultMode as any,
        defaultTopK: source.defaultTopK,
      },
      access,
    );
    for (const sourceCase of sourceCases) {
      const item = this.em.create(EvaluationCaseEntity, {
        id: randomUUID(),
        experimentId: clone.id,
        caseKey: sourceCase.caseKey,
        input: sourceCase.input,
        expectedOutput: sourceCase.expectedOutput,
        metadata: sourceCase.metadata,
        enabled: sourceCase.enabled,
        contentHash: sourceCase.contentHash,
      });
      await this.em.save(item);
    }
    return this.getExperiment(clone.id, access);
  }

  async listCases(experimentId: string, access: EvaluationAccess) {
    await this.findExperiment(experimentId, access);
    return this.em.find(EvaluationCaseEntity, {
      where: { experimentId },
      order: { updatedAt: 'DESC' },
    });
  }

  async createCase(
    experimentId: string,
    dto: UpsertEvaluationCaseDto,
    access: EvaluationAccess,
  ) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    const existing = await this.em.findOne(EvaluationCaseEntity, {
      where: { experimentId, caseKey: dto.caseKey.trim() },
      withDeleted: true,
    });
    if (existing)
      throw new BadRequestException('当前实验中已存在相同的用例编号');
    const item = this.em.create(EvaluationCaseEntity, {
      id: randomUUID(),
      experimentId,
      ...this.toCaseValues(dto, experiment),
    });
    await this.em.save(item);
    await this.markCasesChanged(experiment);
    return item;
  }

  async updateCase(
    experimentId: string,
    caseId: string,
    dto: UpsertEvaluationCaseDto,
    access: EvaluationAccess,
  ) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    const item = await this.findCase(experimentId, caseId);
    const duplicate = await this.em.findOne(EvaluationCaseEntity, {
      where: { experimentId, caseKey: dto.caseKey.trim() },
      withDeleted: true,
    });
    if (duplicate && duplicate.id !== item.id)
      throw new BadRequestException('当前实验中已存在相同的用例编号');
    Object.assign(item, this.toCaseValues(dto, experiment));
    await this.em.save(item);
    await this.markCasesChanged(experiment);
    return item;
  }

  async removeCase(
    experimentId: string,
    caseId: string,
    access: EvaluationAccess,
  ) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    const item = await this.findCase(experimentId, caseId);
    await this.em.softRemove(item);
    await this.markCasesChanged(experiment);
    return { id: item.id, removed: true };
  }

  async importExcel(
    experimentId: string,
    buffer: Buffer,
    dryRun: boolean,
    access: EvaluationAccess,
  ) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    const preview = await this.parseExcel(buffer, experiment);
    if (dryRun || preview.errors.length) {
      return {
        dryRun: true,
        validCount: preview.rows.length,
        errorCount: preview.errors.length,
        warnings: preview.warnings,
        errors: preview.errors,
        rows: preview.rows,
      };
    }

    await this.em.transaction(async (transaction) => {
      for (const dto of preview.rows) {
        const existing = await transaction.findOne(EvaluationCaseEntity, {
          where: { experimentId, caseKey: dto.caseKey.trim() },
          withDeleted: true,
        });
        if (existing) {
          if (existing.deletedAt) existing.deletedAt = null;
          Object.assign(existing, this.toCaseValues(dto, experiment));
          await transaction.save(existing);
        } else {
          await transaction.save(
            transaction.create(EvaluationCaseEntity, {
              id: randomUUID(),
              experimentId,
              ...this.toCaseValues(dto, experiment),
            }),
          );
        }
      }
      experiment.revision += 1;
      experiment.syncStatus = experiment.syncedRevision
        ? 'outdated'
        : 'not_synced';
      await transaction.save(experiment);
    });
    return {
      dryRun: false,
      importedCount: preview.rows.length,
      warnings: preview.warnings,
      errors: [],
    };
  }

  async createExcelTemplate() {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Knowledge Hub';
    const sheet = workbook.addWorksheet('测试用例');
    const headers = [
      '用例编号*',
      '问题*',
      '检索模式',
      'topK',
      '参考答案',
      '关键答案词',
      '期望文档标题',
      '是否应拒答*',
      '是否 Direct',
      '分类',
      '风险等级',
      '是否启用',
      '备注',
    ];
    sheet.addRow(headers);
    sheet.addRow([
      'attendance-late-rule',
      '迟到超过 30 分钟需要怎么处理？',
      'auto',
      5,
      '迟到超过 30 分钟需要提交补卡说明。',
      '30 分钟;补卡说明',
      '考勤制度',
      '否',
      '否',
      'policy',
      'high',
      '是',
      '示例用例，请按实际知识库替换。',
    ]);
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF2478FF' },
    };
    sheet.columns.forEach((column, index) => {
      column.width = index === 1 || index === 4 || index === 12 ? 36 : 18;
    });
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  async requestDatasetSync(experimentId: string, access: EvaluationAccess) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    const enabledCount = await this.em.count(EvaluationCaseEntity, {
      where: { experimentId, enabled: true },
    });
    if (!enabledCount)
      throw new BadRequestException('请至少启用一条测试用例后再同步');
    if (experiment.syncStatus === 'syncing')
      throw new BadRequestException('当前实验正在同步，请勿重复提交');
    const sync = this.em.create(EvaluationDatasetSyncEntity, {
      id: randomUUID(),
      experimentId,
      revision: experiment.revision,
      status: 'queued',
      createdCount: 0,
      updatedCount: 0,
      deletedCount: 0,
    });
    experiment.syncStatus = 'syncing';
    await this.em.save([sync, experiment]);
    this.jobs.enqueueSync(sync.id);
    return sync;
  }

  async listSyncs(experimentId: string, access: EvaluationAccess) {
    await this.findExperiment(experimentId, access);
    return this.em.find(EvaluationDatasetSyncEntity, {
      where: { experimentId },
      order: { createdAt: 'DESC' },
      take: 20,
    });
  }

  async requestRun(
    experimentId: string,
    dto: CreateEvaluationRunDto,
    access: EvaluationAccess,
  ) {
    const experiment = await this.ensureMutableExperiment(experimentId, access);
    if (
      experiment.syncStatus !== 'synced' ||
      experiment.syncedRevision !== experiment.revision
    ) {
      throw new BadRequestException(
        '测试数据已变更，请先同步到 Langfuse Dataset',
      );
    }
    const activeCount = await this.em.count(EvaluationCaseEntity, {
      where: { experimentId, enabled: true },
    });
    if (!activeCount) throw new BadRequestException('没有可运行的测试用例');
    const activeRunCount = await this.em.count(EvaluationRunEntity, {
      where: [
        { experimentId, status: 'queued' },
        { experimentId, status: 'running' },
      ],
    });
    if (activeRunCount) {
      throw new BadRequestException(
        '当前实验已有运行任务，请等待它结束后再提交',
      );
    }
    const run = this.em.create(EvaluationRunEntity, {
      id: randomUUID(),
      experimentId,
      sourceRevision: experiment.revision,
      status: 'queued',
      releaseName:
        dto.release?.trim() || process.env.LANGFUSE_TRACING_RELEASE || 'local',
      thresholdSnapshot: {
        ...(dto.maxConcurrency ? { __maxConcurrency: dto.maxConcurrency } : {}),
      },
      summaryScores: {},
      gateFailures: [],
    });
    await this.em.save(run);
    this.jobs.enqueueRun(run.id);
    return run;
  }

  async listRuns(experimentId: string, access: EvaluationAccess) {
    await this.findExperiment(experimentId, access);
    return this.em.find(EvaluationRunEntity, {
      where: { experimentId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }

  async getRun(runId: string, access: EvaluationAccess) {
    const run = await this.em.findOneBy(EvaluationRunEntity, { id: runId });
    if (!run) throw new NotFoundException('评估运行不存在');
    await this.findExperiment(run.experimentId, access);
    const items = await this.em.find(EvaluationRunItemEntity, {
      where: { runId },
      order: { createdAt: 'ASC' },
    });
    return { run, items };
  }

  private async findExperiment(id: string, access: EvaluationAccess) {
    const experiment = await this.em.findOneBy(EvaluationExperimentEntity, {
      id,
    });
    if (!experiment) throw new NotFoundException('评估实验不存在');
    if (!access.isSystemAdmin && experiment.createdBy !== access.userId) {
      throw new ForbiddenException('无权访问该评估实验');
    }
    return experiment;
  }

  private async ensureMutableExperiment(id: string, access: EvaluationAccess) {
    const experiment = await this.findExperiment(id, access);
    if (experiment.status === 'archived')
      throw new BadRequestException('已归档的实验不可编辑或执行');
    return experiment;
  }

  private async findCase(experimentId: string, id: string) {
    const item = await this.em.findOneBy(EvaluationCaseEntity, {
      id,
      experimentId,
    });
    if (!item) throw new NotFoundException('测试用例不存在');
    return item;
  }

  private async markCasesChanged(experiment: EvaluationExperimentEntity) {
    experiment.revision += 1;
    experiment.syncStatus = experiment.syncedRevision
      ? 'outdated'
      : 'not_synced';
    await this.em.save(experiment);
  }

  private toCaseValues(
    dto: UpsertEvaluationCaseDto,
    experiment: EvaluationExperimentEntity,
  ) {
    const caseKey = dto.caseKey.trim();
    const query = dto.query.trim();
    if (!caseKey || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(caseKey)) {
      throw new BadRequestException(
        '用例编号只能使用字母、数字、下划线和短横线',
      );
    }
    if (!query) throw new BadRequestException('问题不能为空');
    const direct = Boolean(dto.direct);
    if (direct && dto.refusal) {
      throw new BadRequestException('Direct 用例不能同时设置为应拒答');
    }
    const answerTerms = this.cleanStrings(dto.answerTerms);
    const documentTitles = this.cleanStrings(dto.documentTitles);
    if (direct && documentTitles.length) {
      throw new BadRequestException('Direct 用例不应配置期望文档标题');
    }
    return {
      caseKey,
      input: {
        query,
        mode: dto.mode ?? experiment.defaultMode,
        topK: dto.topK ?? experiment.defaultTopK,
      },
      expectedOutput: {
        ...(dto.expectedTaskTypes ? { taskTypes: dto.expectedTaskTypes } : {}),
        ...(dto.expectedDependencies
          ? { dependencies: dto.expectedDependencies }
          : {}),
        referenceAnswer: dto.referenceAnswer?.trim() || '',
        answerTerms,
        documentTitles,
        refusal: Boolean(dto.refusal),
        ...(direct ? { direct: true } : {}),
      },
      metadata: {
        ...(dto.category?.trim() ? { category: dto.category.trim() } : {}),
        ...(dto.risk ? { risk: dto.risk } : {}),
        ...(this.cleanStrings(dto.tags).length
          ? { tags: this.cleanStrings(dto.tags) }
          : {}),
        ...(dto.remark?.trim() ? { remark: dto.remark.trim() } : {}),
      },
      enabled: dto.enabled ?? true,
      contentHash: createHash('sha256')
        .update(JSON.stringify(dto))
        .digest('hex'),
    };
  }

  private cleanStrings(values?: string[]) {
    return [
      ...new Set((values ?? []).map((item) => item.trim()).filter(Boolean)),
    ];
  }

  private slug(value: string) {
    const slug = value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug || 'evaluation';
  }

  private async parseExcel(
    buffer: Buffer,
    experiment: EvaluationExperimentEntity,
  ): Promise<ImportPreview> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet('测试用例') ?? workbook.worksheets[0];
    if (!sheet) throw new BadRequestException('Excel 中未找到工作表');
    const headerMap = new Map<string, number>();
    sheet.getRow(1).eachCell((cell, column) => {
      const header = String(cell.text ?? '')
        .replace(/\*/g, '')
        .trim();
      if (header) headerMap.set(header, column);
    });
    for (const required of ['用例编号', '问题', '是否应拒答']) {
      if (!headerMap.has(required)) {
        throw new BadRequestException(`Excel 缺少必填列：${required}`);
      }
    }
    const rows: UpsertEvaluationCaseDto[] = [];
    const errors: ImportIssue[] = [];
    const warnings: ImportIssue[] = [];
    const seenKeys = new Set<string>();
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber);
      const values = (name: string) =>
        String(row.getCell(headerMap.get(name) ?? -1).text ?? '').trim();
      if (!row.hasValues || (!values('用例编号') && !values('问题'))) continue;
      try {
        const caseKey = values('用例编号');
        if (seenKeys.has(caseKey)) throw new Error('用例编号在 Excel 中重复');
        seenKeys.add(caseKey);
        const refusal = this.parseBoolean(values('是否应拒答'), '是否应拒答');
        const direct = values('是否 Direct')
          ? this.parseBoolean(values('是否 Direct'), '是否 Direct')
          : false;
        const topKText = values('topK');
        const topK = topKText ? Number(topKText) : undefined;
        if (
          topK !== undefined &&
          (!Number.isInteger(topK) || topK < 1 || topK > 20)
        ) {
          throw new Error('topK 必须是 1 到 20 的整数');
        }
        const mode = values('检索模式') || experiment.defaultMode;
        if (!['auto', 'hybrid', 'graph', 'agentic'].includes(mode)) {
          throw new Error('检索模式只能是 auto、hybrid、graph 或 agentic');
        }
        const risk = values('风险等级');
        if (risk && !['low', 'medium', 'high'].includes(risk)) {
          throw new Error('风险等级只能是 low、medium 或 high');
        }
        const enabled = values('是否启用')
          ? this.parseBoolean(values('是否启用'), '是否启用')
          : true;
        rows.push({
          caseKey,
          query: values('问题'),
          mode: mode as any,
          topK,
          referenceAnswer: values('参考答案') || undefined,
          answerTerms: this.splitList(values('关键答案词')),
          documentTitles: this.splitList(values('期望文档标题')),
          refusal,
          direct,
          category: values('分类') || undefined,
          risk: (risk || undefined) as any,
          tags: [],
          remark: values('备注') || undefined,
          enabled,
        });
      } catch (error) {
        errors.push({
          row: rowNumber,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!rows.length && !errors.length)
      errors.push({ row: 1, message: '没有可导入的数据行' });
    return { rows, errors, warnings };
  }

  private parseBoolean(value: string, field: string) {
    const normalized = value.trim().toLowerCase();
    if (['是', 'true', '1', 'yes'].includes(normalized)) return true;
    if (['否', 'false', '0', 'no'].includes(normalized)) return false;
    throw new Error(`${field} 只能填写 是/否、true/false 或 1/0`);
  }

  private splitList(value: string) {
    return [
      ...new Set(
        value
          .split(/[;；]/)
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ];
  }
}
