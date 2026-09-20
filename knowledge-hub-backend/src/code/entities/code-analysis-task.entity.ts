import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type CodeAnalysisTaskStatus =
  'pending' | 'running' | 'succeeded' | 'failed';

export interface CodeAnalysisResult {
  summary: string;
  architecture: string;
  entryPoints: string[];
  dependencies: string[];
  risks: string[];
}

/**
 * 常驻 Codex Worker 的任务记录。
 *
 * 任务状态落在 PostgreSQL 而不是只保存在内存中，这样服务重启后可以恢复
 * pending 任务，前端也可以通过接口稳定地查看进度和失败原因。
 */
@Entity('kh_code_analysis_task')
export class CodeAnalysisTaskEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'repository_id', type: 'uuid' })
  repositoryId: string;

  @Column({
    name: 'requested_by',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  requestedBy?: string | null;

  @Column({ type: 'varchar', length: 200, nullable: true })
  instruction?: string | null;

  @Column({ type: 'varchar', length: 24, default: 'pending' })
  status: CodeAnalysisTaskStatus;

  @Column({ type: 'int', default: 0 })
  progress: number;

  @Column({ type: 'varchar', length: 120, nullable: true })
  stage?: string | null;

  @Column({ type: 'jsonb', nullable: true })
  result?: CodeAnalysisResult | null;

  @Column({ type: 'text', nullable: true })
  error?: string | null;

  @Column({ name: 'started_at', type: 'timestamp', nullable: true })
  startedAt?: Date | null;

  @Column({ name: 'finished_at', type: 'timestamp', nullable: true })
  finishedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
