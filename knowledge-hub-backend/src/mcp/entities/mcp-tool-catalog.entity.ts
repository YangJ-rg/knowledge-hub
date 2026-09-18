import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

/**
 * MCP 服务公开的工具目录快照。
 *
 * 原始 Schema 和自动生成的语义档案分开保存：前者是调用时唯一可信的
 * 参数契约，后者只用于工具召回与向管理员解释系统为什么选择某个工具。
 */
@Entity('kh_mcp_tool_catalog')
@Unique('uq_kh_mcp_tool_catalog_service_tool', ['serviceId', 'toolName'])
@Index('idx_kh_mcp_tool_catalog_service_seen', ['serviceId', 'lastSeenAt'])
export class McpToolCatalogEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'service_id', type: 'uuid' })
  serviceId: string;

  @Column({ name: 'service_slug', length: 80 })
  serviceSlug: string;

  @Column({ name: 'tool_name', length: 160 })
  toolName: string;

  @Column({ type: 'text', nullable: true })
  description?: string | null;

  @Column({ name: 'input_schema', type: 'jsonb', default: () => "'{}'::jsonb" })
  inputSchema: Record<string, unknown>;

  @Column({ default: true })
  active: boolean;

  @Column({ name: 'schema_valid', default: true })
  schemaValid: boolean;

  @Column({
    name: 'schema_errors',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  schemaErrors: string[];

  @Column({ name: 'capability_text', type: 'text' })
  capabilityText: string;

  @Column({
    name: 'semantic_profile',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  semanticProfile: Record<string, unknown>;

  @Column({ length: 64 })
  fingerprint: string;

  @Column({ name: 'last_seen_at', type: 'timestamp' })
  lastSeenAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}
