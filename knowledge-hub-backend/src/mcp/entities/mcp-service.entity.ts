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

  /** 保存后的服务默认允许其低风险白名单工具进入 AI 问答候选池。 */
  @Column({ name: 'agent_enabled', default: true })
  agentEnabled: boolean;

  /** AI 问答专用工具白名单，不能用服务级 allowedTools 替代。 */
  @Column({
    name: 'agent_allowed_tools',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  agentAllowedTools: string[];

  /** 以工具名为 key 的执行策略，例如 { search: { riskLevel: 'read_only' } }。 */
  @Column({
    name: 'agent_tool_policies',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  agentToolPolicies: Record<string, McpAgentToolPolicy>;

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

export type McpAgentToolRiskLevel =
  'read_only' | 'confirm_required' | 'forbidden';

export interface McpAgentToolPolicy {
  riskLevel: McpAgentToolRiskLevel;
  maxOutputChars?: number;
  timeoutMs?: number;
  maxCallsPerAsk?: number;
}
