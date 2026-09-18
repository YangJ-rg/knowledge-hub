import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity('kh_document_acl')
export class DocumentAclEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'document_id', type: 'varchar' })
  documentId: string;

  @Column({ name: 'principal_type', type: 'varchar' })
  principalType: 'user' | 'role' | 'team';

  @Column({ name: 'principal_id', type: 'varchar' })
  principalId: string;

  @Column({ name: 'role_id', type: 'uuid', nullable: true })
  roleId?: string | null;

  @Column({ name: 'permission_code', type: 'varchar', default: 'read' })
  permissionCode: string;

  @Column({ type: 'varchar', default: 'allow' })
  effect: 'allow' | 'deny';

  @Column({ name: 'expires_at', type: 'timestamp', nullable: true })
  expiresAt?: Date | null;

  @Column({ name: 'created_by', type: 'varchar', nullable: true })
  createdBy?: string | null;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
