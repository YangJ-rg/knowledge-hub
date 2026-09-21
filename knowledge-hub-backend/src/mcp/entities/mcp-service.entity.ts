import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { McpTransport } from '../../config/mcp.config';

@Entity('kh_mcp_service')
@Index('uq_kh_mcp_service_owner_slug', ['createdBy', 'slug'], { unique: true })
export class McpServiceEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ length: 120 })
  name: string;

  @Column({ length: 80 })
  slug: string;

  @Column({ type: 'text', nullable: true })
  description?: string | null;

  @Column({ length: 32 })
  transport: McpTransport;

  @Column({ type: 'text', nullable: true })
  endpoint?: string | null;

  @Column({ type: 'text', nullable: true })
  command?: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  args: string[];

  @Column({ type: 'text', nullable: true })
  cwd?: string | null;

  @Column({ name: 'secret_cipher', type: 'text', nullable: true })
  secretCipher?: string | null;

  @Column({ name: 'auth_type', length: 32, default: 'none' })
  authType: 'none' | 'api_key' | 'bearer';

  @Column({ default: true })
  enabled: boolean;

  @Column({ default: true })
  trusted: boolean;

  @Column({ name: 'timeout_ms', type: 'int', default: 15000 })
  timeoutMs: number;

  @Column({ name: 'max_concurrency', type: 'int', default: 2 })
  maxConcurrency: number;

  @Column({
    name: 'allowed_tools',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  allowedTools: string[];

  @Column({
    name: 'blocked_tools',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  blockedTools: string[];

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  capabilities: Record<string, unknown>;

  @Column({ length: 32, default: 'disabled' })
  status: 'disabled' | 'connecting' | 'ready' | 'error';

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError?: string | null;

  @Column({ name: 'last_connected_at', type: 'timestamp', nullable: true })
  lastConnectedAt?: Date | null;

  @Column({ name: 'created_by', type: 'varchar', nullable: true })
  createdBy?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
