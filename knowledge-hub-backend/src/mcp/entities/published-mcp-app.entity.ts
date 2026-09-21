import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

export type PublishedMcpAppStatus = 'draft' | 'published' | 'paused' | 'revoked';

@Entity('kh_published_mcp_app')
@Index('uq_kh_published_mcp_app_slug', ['slug'], { unique: true })
export class PublishedMcpAppEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'owner_user_id', type: 'varchar' }) ownerUserId: string;
  @Column({ length: 120 }) name: string;
  @Column({ length: 80 }) slug: string;
  @Column({ type: 'text', nullable: true }) description?: string | null;
  @Column({ length: 16, default: 'draft' }) status: PublishedMcpAppStatus;
  @Column({ name: 'rate_limit_per_minute', type: 'int', default: 30 }) rateLimitPerMinute: number;
  @Column({ name: 'max_result_chars', type: 'int', default: 12000 }) maxResultChars: number;
  @Column({ name: 'expires_at', type: 'timestamp', nullable: true }) expiresAt?: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' }) updatedAt: Date;
}
