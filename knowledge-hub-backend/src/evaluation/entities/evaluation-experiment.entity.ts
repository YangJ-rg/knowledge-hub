import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/** 本地“评估实验”的生命周期；它对应一套长期维护的测试集，而不是某次运行。 */
export type EvaluationExperimentStatus = 'draft' | 'active' | 'archived';

/** Langfuse Dataset 与本地测试集的同步状态。 */
export type EvaluationDatasetSyncStatus =
  'not_synced' | 'syncing' | 'synced' | 'outdated' | 'failed';

@Entity('kh_evaluation_experiment')
@Index('idx_kh_evaluation_experiment_status_updated', ['status', 'updatedAt'])
export class EvaluationExperimentEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ type: 'varchar', length: 200 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description?: string | null;

  @Column({ type: 'varchar', default: 'draft' })
  status: EvaluationExperimentStatus;

  /** 远端 Dataset 名保持稳定，用户重命名实验也不改变它。 */
  @Column({ name: 'dataset_name', type: 'varchar', unique: true })
  datasetName: string;

  @Column({ name: 'dataset_remote_id', type: 'varchar', nullable: true })
  datasetRemoteId?: string | null;

  /** 任一启用用例的新增、编辑、删除都会递增，运行记录引用这个快照版本。 */
  @Column({ type: 'int', default: 1 })
  revision: number;

  /** 最近成功上传到 Langfuse 的本地 revision；为空表示尚未同步。 */
  @Column({ name: 'synced_revision', type: 'int', nullable: true })
  syncedRevision?: number | null;

  @Column({ name: 'sync_status', type: 'varchar', default: 'not_synced' })
  syncStatus: EvaluationDatasetSyncStatus;

  @Column({ name: 'default_mode', type: 'varchar', default: 'auto' })
  defaultMode: string;

  @Column({ name: 'default_top_k', type: 'int', default: 5 })
  defaultTopK: number;

  @Column({ name: 'created_by', type: 'varchar', nullable: true })
  createdBy?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
