import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

@Entity('kh_mcp_pending_call')
@Index('idx_kh_mcp_pending_user_status', ['userId', 'status'])
export class McpPendingCallEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'session_id', type: 'varchar', nullable: true }) sessionId?:
    string | null;
  @Column({ name: 'user_id', type: 'varchar' }) userId: string;
  @Column({ name: 'service_id', type: 'uuid' }) serviceId: string;
  @Column({ name: 'service_slug', type: 'varchar' }) serviceSlug: string;
  @Column({ name: 'tool_name', type: 'varchar' }) toolName: string;
  @Column({ name: 'original_query', type: 'text', default: '' })
  originalQuery: string;
  @Column({ name: 'tool_schema', type: 'jsonb' }) toolSchema: Record<
    string,
    unknown
  >;
  @Column({ name: 'schema_fingerprint', type: 'varchar' })
  schemaFingerprint: string;
  @Column({ name: 'bound_arguments', type: 'jsonb' }) boundArguments: Record<
    string,
    unknown
  >;
  @Column({
    name: 'binding_report',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  bindingReport: Record<string, unknown>;
  @Column({ length: 24, default: 'pending' }) status:
    'pending' | 'executing' | 'completed' | 'failed' | 'cancelled' | 'expired';
  @Column({ name: 'result_preview', type: 'text', nullable: true })
  resultPreview?: string | null;
  @Column({ name: 'answer_preview', type: 'text', nullable: true })
  answerPreview?: string | null;
  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage?: string | null;
  @Column({ name: 'expires_at', type: 'timestamp' }) expiresAt: Date;
  @Column({ name: 'completed_at', type: 'timestamp', nullable: true })
  completedAt?: Date | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;
}
