import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

@Entity('kh_user_role')
export class UserRoleEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'varchar' })
  userId: string;

  @Column({ name: 'role_id', type: 'uuid' })
  roleId: string;

  @Column({ name: 'scope_type', type: 'varchar', default: 'global' })
  scopeType: 'global' | 'team' | 'knowledge_base' | 'document';

  @Column({ name: 'scope_id', type: 'varchar', nullable: true })
  scopeId?: string | null;

  @Column({ name: 'expires_at', type: 'timestamp', nullable: true })
  expiresAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}
