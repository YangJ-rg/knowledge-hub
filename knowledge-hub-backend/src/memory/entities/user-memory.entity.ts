import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

export type UserMemoryType =
  'preference' | 'fact' | 'goal' | 'project' | 'event';

export type UserMemorySource = 'chat' | 'manual' | 'import';

@Entity('kh_user_memory')
@Index('idx_kh_user_memory_user_updated', ['userId', 'deleted', 'updatedAt'])
@Index('idx_kh_user_memory_user_type', ['userId', 'memoryType', 'deleted'])
export class UserMemoryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'varchar', nullable: true })
  userId?: string | null;

  @Column({ name: 'memory_type', type: 'varchar', default: 'fact' })
  memoryType: UserMemoryType;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'varchar', length: 500, nullable: true })
  summary?: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  keywords: string[];

  @Column({ type: 'numeric', precision: 4, scale: 3, default: 0.5 })
  importance: number;

  @Column({ type: 'numeric', precision: 4, scale: 3, default: 0.5 })
  confidence: number;

  @Column({ type: 'varchar', default: 'chat' })
  source: UserMemorySource;

  @Column({ name: 'source_session_id', type: 'varchar', nullable: true })
  sourceSessionId?: string | null;

  @Column({
    name: 'source_message_ids',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  sourceMessageIds: string[];

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata: Record<string, unknown>;

  @Column({ name: 'occurred_at', type: 'timestamp', nullable: true })
  occurredAt?: Date | null;

  @Column({ name: 'last_accessed_at', type: 'timestamp', nullable: true })
  lastAccessedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;

  @Column({ type: 'boolean', default: false })
  deleted: boolean;
}
