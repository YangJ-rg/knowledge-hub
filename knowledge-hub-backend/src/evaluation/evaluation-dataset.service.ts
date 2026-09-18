import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { LangfuseClient } from '@langfuse/client';
import {
  LANGFUSE_CONFIG_NAMESPACE,
  LangfuseConfig,
} from '../config/langfuse.config';
import { EvaluationCaseEntity } from './entities/evaluation-case.entity';
import { EvaluationDatasetSyncEntity } from './entities/evaluation-sync.entity';
import { EvaluationExperimentEntity } from './entities/evaluation-experiment.entity';

@Injectable()
export class EvaluationDatasetService {
  private readonly logger = new Logger(EvaluationDatasetService.name);

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly configService: ConfigService,
  ) {}

  async executeSync(syncId: string) {
    const sync = await this.em.findOneByOrFail(EvaluationDatasetSyncEntity, {
      id: syncId,
    });
    if (sync.status !== 'queued') return sync;

    const experiment = await this.em.findOneByOrFail(
      EvaluationExperimentEntity,
      { id: sync.experimentId },
    );
    sync.status = 'running';
    sync.startedAt = new Date();
    experiment.syncStatus = 'syncing';
    await this.em.save([sync, experiment]);

    let client: LangfuseClient | undefined;
    try {
      client = this.createClient();
      let dataset;
      try {
        dataset = await client.dataset.get(experiment.datasetName, {
          fetchItemsPageSize: 1,
        });
      } catch {
        dataset = await client.api.datasets.create({
          name: experiment.datasetName,
          description: `Knowledge Hub evaluation experiment: ${experiment.name}`,
          metadata: {
            owner: 'knowledge-hub',
            experimentId: experiment.id,
            schemaVersion: 1,
          },
        });
      }

      const cases = await this.em
        .getRepository(EvaluationCaseEntity)
        .createQueryBuilder('item')
        .withDeleted()
        .where('item.experiment_id = :experimentId', {
          experimentId: experiment.id,
        })
        .getMany();
      const activeCases = cases.filter(
        (item) => item.enabled && !item.deletedAt,
      );
      const removedCases = cases.filter(
        (item) => !item.enabled || item.deletedAt,
      );

      for (const item of activeCases) {
        const stableId = this.stableItemId(experiment.id, item.caseKey);
        await client.dataset.createItem({
          id: stableId,
          datasetName: experiment.datasetName,
          // 内部 case ID 用于从 ExperimentItemResult 无歧义地回写本地运行记录；
          // task 调用真实问答服务前会移除该字段。
          input: { ...item.input, __evaluationCaseId: item.id },
          expectedOutput: item.expectedOutput,
          metadata: { ...item.metadata, sourceId: item.caseKey },
          status: 'ACTIVE',
        });
        const exists = Boolean(item.langfuseItemId);
        item.langfuseItemId = stableId;
        item.contentHash = this.contentHash(item);
        // 远端 Item 已成功写入后才更新该快照；前端以它判断单条用例是否仍待同步。
        item.lastSyncedHash = item.contentHash;
        await this.em.save(item);
        if (exists) sync.updatedCount += 1;
        else sync.createdCount += 1;
      }

      // 禁用或软删除的用例归档到 Langfuse，而不是调用 delete：SDK 的 delete 会同时
      // 删除历史 dataset run item，破坏已完成实验的可追溯性。Langfuse Dataset 的默认
      // 运行服务会显式过滤 ACTIVE Item，因此归档项不会进入后续评估运行。
      for (const item of removedCases) {
        if (!item.langfuseItemId) continue;
        await client.dataset.createItem({
          id: item.langfuseItemId,
          datasetName: experiment.datasetName,
          input: { ...item.input, __evaluationCaseId: item.id },
          expectedOutput: item.expectedOutput,
          metadata: { ...item.metadata, sourceId: item.caseKey },
          status: 'ARCHIVED',
        });
        item.contentHash = this.contentHash(item);
        item.lastSyncedHash = item.contentHash;
        await this.em.save(item);
        sync.deletedCount += 1;
      }

      await client.flush();
      const freshExperiment = await this.em.findOneByOrFail(
        EvaluationExperimentEntity,
        { id: experiment.id },
      );
      freshExperiment.datasetRemoteId = dataset.id;
      // 同步期间被编辑说明远端刚同步的是旧 revision，必须继续显示“待同步”。
      freshExperiment.syncedRevision =
        freshExperiment.revision === sync.revision
          ? sync.revision
          : freshExperiment.syncedRevision;
      freshExperiment.syncStatus =
        freshExperiment.revision === sync.revision ? 'synced' : 'outdated';
      sync.status = 'succeeded';
      sync.finishedAt = new Date();
      await this.em.save([sync, freshExperiment]);
      return sync;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sync.status = 'failed';
      sync.errorMessage = message;
      sync.finishedAt = new Date();
      experiment.syncStatus = 'failed';
      await this.em.save([sync, experiment]);
      this.logger.error(`评估 Dataset 同步失败：syncId=${syncId}，${message}`);
      return sync;
    } finally {
      await client?.shutdown();
    }
  }

  private createClient() {
    const config = this.configService.get<LangfuseConfig>(
      LANGFUSE_CONFIG_NAMESPACE,
    );
    if (!config?.publicKey || !config.secretKey) {
      throw new Error(
        'Langfuse 未配置 LANGFUSE_PUBLIC_KEY 或 LANGFUSE_SECRET_KEY',
      );
    }
    return new LangfuseClient({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      timeout: config.timeoutSeconds,
    });
  }

  private stableItemId(experimentId: string, caseKey: string) {
    return createHash('sha256')
      .update(`${experimentId}:${caseKey}`)
      .digest('hex')
      .slice(0, 32);
  }

  private contentHash(item: EvaluationCaseEntity) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          input: item.input,
          expectedOutput: item.expectedOutput,
          metadata: item.metadata,
          enabled: item.enabled,
        }),
      )
      .digest('hex');
  }
}
