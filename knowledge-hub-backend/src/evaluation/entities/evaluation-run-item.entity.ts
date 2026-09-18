import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

@Entity('kh_evaluation_run_item')
@Index('idx_kh_evaluation_run_item_run', ['runId', 'createdAt'])
export class EvaluationRunItemEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Column({ name: 'case_id', type: 'uuid', nullable: true })
  caseId?: string | null;

  @Column({ name: 'case_snapshot', type: 'jsonb' })
  caseSnapshot: Record<string, unknown>;

  @Column({ name: 'actual_output', type: 'jsonb', nullable: true })
  actualOutput?: Record<string, unknown> | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  scores: Array<Record<string, unknown>>;

  @Column({ name: 'langfuse_trace_id', type: 'varchar', nullable: true })
  langfuseTraceId?: string | null;

  @Column({ name: 'langfuse_trace_url', type: 'text', nullable: true })
  langfuseTraceUrl?: string | null;

  @Column({ type: 'varchar', default: 'succeeded' })
  status: 'succeeded' | 'failed';

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
