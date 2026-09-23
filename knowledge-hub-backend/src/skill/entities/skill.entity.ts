import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type SkillStatus = 'draft' | 'published' | 'paused';
export type SkillVisibility = 'private' | 'public' | 'restricted';

@Entity('kh_skill')
@Index('uq_kh_skill_owner_slug', ['ownerUserId', 'slug'], { unique: true })
export class SkillEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'owner_user_id', type: 'varchar' }) ownerUserId: string;
  @Column({ length: 120 }) name: string;
  @Column({ length: 80 }) slug: string;
  @Column({ type: 'text', nullable: true }) description?: string | null;
  @Column({ type: 'text', default: '' }) instructions: string;
  @Column({ type: 'jsonb', name: 'document_ids', default: () => "'[]'::jsonb" }) documentIds: string[];
  @Column({ type: 'jsonb', name: 'mcp_tools', default: () => "'[]'::jsonb" }) mcpTools: { serviceId: string; toolName: string }[];
  @Column({ type: 'jsonb', name: 'memory_policy', default: () => "'{\"enabled\":false,\"read\":false,\"write\":false}'::jsonb" }) memoryPolicy: Record<string, boolean>;
  @Column({ type: 'jsonb', name: 'output_policy', default: () => "'{\"format\":\"text\",\"citationsRequired\":true}'::jsonb" }) outputPolicy: Record<string, unknown>;
  @Column({ length: 16, default: 'draft' }) status: SkillStatus;
  @Column({ length: 16, default: 'private' }) visibility: SkillVisibility;
  @Column({ type: 'jsonb', name: 'allowed_user_ids', default: () => "'[]'::jsonb" }) allowedUserIds: string[];
  @Column({ type: 'int', default: 1 }) version: number;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' }) updatedAt: Date;
}
