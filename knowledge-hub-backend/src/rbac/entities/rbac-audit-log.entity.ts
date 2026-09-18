import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity('kh_rbac_audit_log')
export class RbacAuditLogEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'operator_id', type: 'varchar' })
  operatorId: string;

  @Column({ name: 'action', type: 'varchar' })
  action: string;

  @Column({ name: 'target_type', type: 'varchar' })
  targetType: string;

  @Column({ name: 'target_id', type: 'varchar' })
  targetId: string;

  @Column({ name: 'before_data', type: 'jsonb', nullable: true })
  beforeData?: Record<string, unknown> | null;

  @Column({ name: 'after_data', type: 'jsonb', nullable: true })
  afterData?: Record<string, unknown> | null;

  @Column({ name: 'request_id', type: 'varchar', nullable: true })
  requestId?: string | null;

  @Column({ name: 'ip_address', type: 'varchar', nullable: true })
  ipAddress?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
