import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('kh_published_mcp_audit_log')
@Index('idx_kh_published_mcp_audit_app_created', ['appId', 'createdAt'])
export class PublishedMcpAuditLogEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'app_id', type: 'uuid' }) appId: string;
  @Column({ name: 'credential_id', type: 'uuid', nullable: true }) credentialId?: string | null;
  @Column({ name: 'tool_name', type: 'varchar', length: 80 }) toolName: string;
  @Column({ type: 'varchar', length: 16 }) status: 'success' | 'failed' | 'blocked';
  @Column({ name: 'input_hash', type: 'varchar', length: 64, nullable: true }) inputHash?: string | null;
  @Column({ name: 'output_preview', type: 'text', nullable: true }) outputPreview?: string | null;
  @Column({ name: 'error_message', type: 'text', nullable: true }) errorMessage?: string | null;
  @Column({ name: 'duration_ms', type: 'int', nullable: true }) durationMs?: number | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
}
