import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type EvaluationRunStatus =
  'queued' | 'running' | 'succeeded' | 'gate_failed' | 'failed';

@Entity('kh_evaluation_run')
@Index('idx_kh_evaluation_run_experiment_created', [
  'experimentId',
  'createdAt',
])
export class EvaluationRunEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'experiment_id', type: 'uuid' })
  experimentId: string;

  @Column({ name: 'source_revision', type: 'int' })
  sourceRevision: number;

  @Column({ type: 'varchar', default: 'queued' })
  status: EvaluationRunStatus;

  @Column({ name: 'release_name', type: 'varchar', nullable: true })
  releaseName?: string | null;

  @Column({ name: 'langfuse_run_name', type: 'varchar', nullable: true })
  langfuseRunName?: string | null;

  @Column({ name: 'langfuse_run_id', type: 'varchar', nullable: true })
  langfuseRunId?: string | null;

  @Column({ name: 'langfuse_run_url', type: 'text', nullable: true })
  langfuseRunUrl?: string | null;

  @Column({ name: 'judge_model', type: 'varchar', nullable: true })
  judgeModel?: string | null;

  @Column({
    name: 'threshold_snapshot',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  thresholdSnapshot: Record<string, number>;

  @Column({
    name: 'summary_scores',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  summaryScores: Record<string, number | import('../evaluation-summary').Coverage | import('../judge-resilience').JudgeStats>;

  @Column({
    name: 'gate_failures',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  gateFailures: string[];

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
