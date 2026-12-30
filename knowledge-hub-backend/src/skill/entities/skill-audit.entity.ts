import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('kh_skill_audit_log')
@Index('idx_kh_skill_audit_skill_created', ['skillId', 'createdAt'])
export class SkillAuditEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'skill_id', type: 'uuid' }) skillId: string;
  @Column({ name: 'user_id', type: 'varchar' }) userId: string;
  @Column({ length: 32 }) action: string;
  @Column({ name: 'query_preview', type: 'varchar', length: 160, nullable: true }) queryPreview?: string | null;
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) detail: Record<string, unknown>;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
}
