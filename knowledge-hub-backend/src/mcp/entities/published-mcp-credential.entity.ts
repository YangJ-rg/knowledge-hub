import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('kh_published_mcp_credential')
@Index('idx_kh_published_mcp_credential_prefix', ['keyPrefix'])
export class PublishedMcpCredentialEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'app_id', type: 'uuid' }) appId: string;
  @Column({ name: 'key_prefix', length: 16 }) keyPrefix: string;
  @Column({ name: 'key_hash', length: 64, unique: true }) keyHash: string;
  @Column({ name: 'expires_at', type: 'timestamp', nullable: true }) expiresAt?: Date | null;
  @Column({ name: 'revoked_at', type: 'timestamp', nullable: true }) revokedAt?: Date | null;
  @Column({ name: 'last_used_at', type: 'timestamp', nullable: true }) lastUsedAt?: Date | null;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
}
