import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { EvaluationDatasetSyncEntity } from './entities/evaluation-sync.entity';
import { EvaluationRunEntity } from './entities/evaluation-run.entity';
import { EvaluationDatasetService } from './evaluation-dataset.service';
import { EvaluationRunnerService } from './evaluation-runner.service';

/**
 * 评估任务是异步的：HTTP 请求只创建 queued 记录，后台执行 Langfuse/LLM 调用。
 *
 * 当前实现使用持久化状态 + 应用内 worker，避免用户点击后等待长连接；服务启动时会
 * 恢复尚未开始的 queued 任务。后续横向扩容时可把这两个 enqueue 方法替换为 MQ
 * publisher，而不会影响 Controller、前端和领域服务的接口。
 */
@Injectable()
export class EvaluationJobService implements OnModuleInit {
  private readonly active = new Set<string>();

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly datasetService: EvaluationDatasetService,
    private readonly runnerService: EvaluationRunnerService,
  ) {}

  async onModuleInit() {
    const [syncs, runs] = await Promise.all([
      this.em.find(EvaluationDatasetSyncEntity, {
        where: { status: 'queued' },
        order: { createdAt: 'ASC' },
        take: 20,
      }),
      this.em.find(EvaluationRunEntity, {
        where: { status: 'queued' },
        order: { createdAt: 'ASC' },
        take: 20,
      }),
    ]);
    syncs.forEach((sync) => this.enqueueSync(sync.id));
    runs.forEach((run) => this.enqueueRun(run.id));
  }

  enqueueSync(syncId: string) {
    this.spawn(`sync:${syncId}`, () => this.datasetService.executeSync(syncId));
  }

  enqueueRun(runId: string) {
    this.spawn(`run:${runId}`, () => this.runnerService.executeRun(runId));
  }

  private spawn(key: string, work: () => Promise<unknown>) {
    if (this.active.has(key)) return;
    this.active.add(key);
    queueMicrotask(() => {
      void work().finally(() => this.active.delete(key));
    });
  }
}
