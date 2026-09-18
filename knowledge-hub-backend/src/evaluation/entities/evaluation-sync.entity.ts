import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type EvaluationTaskStatus =
  'queued' | 'running' | 'succeeded' | 'failed';

@Entity('kh_evaluation_dataset_sync')
@Index('idx_kh_evaluation_dataset_sync_experiment_created', [
  'experimentId',
  'createdAt',
])
export class EvaluationDatasetSyncEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'experiment_id', type: 'uuid' })
  experimentId: string;

  @Column({ type: 'int' })
  revision: number;

  @Column({ type: 'varchar', default: 'queued' })
  status: EvaluationTaskStatus;

  @Column({ name: 'created_count', type: 'int', default: 0 })
  createdCount: number;

  @Column({ name: 'updated_count', type: 'int', default: 0 })
  updatedCount: number;

  @Column({ name: 'deleted_count', type: 'int', default: 0 })
  deletedCount: number;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage?: string | null;

  @Column({ name: 'started_at', type: 'timestamp', nullable: true })
  startedAt?: Date | null;

  @Column({ name: 'finished_at', type: 'timestamp', nullable: true })
  finishedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
