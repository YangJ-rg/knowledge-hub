import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

@Entity('kh_mcp_audit_log')
@Index('idx_kh_mcp_audit_created', ['createdAt'])
export class McpAuditLogEntity {
  @PrimaryColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'varchar', nullable: true })
  userId?: string | null;

  @Column({ name: 'service_id', type: 'uuid', nullable: true })
  serviceId?: string | null;

  @Column({ name: 'tool_name', type: 'varchar', nullable: true })
  toolName?: string | null;

  @Column({ length: 32 })
  operation: string;

  @Column({ length: 32 })
  status: 'success' | 'failed' | 'blocked';

  @Column({ name: 'input_hash', type: 'varchar', nullable: true })
  inputHash?: string | null;

  @Column({ name: 'output_preview', type: 'text', nullable: true })
  outputPreview?: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage?: string | null;

  @Column({ name: 'duration_ms', type: 'int', nullable: true })
  durationMs?: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
