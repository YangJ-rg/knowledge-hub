import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** A deliberately narrow, read-only projection of an owner-controlled MCP tool. */
@Entity('kh_published_mcp_tool')
@Index('uq_kh_published_mcp_tool_public_name', ['appId', 'publicToolName'], { unique: true })
@Index('uq_kh_published_mcp_tool_source', ['appId', 'sourceServiceId', 'sourceToolName'], { unique: true })
export class PublishedMcpToolEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'app_id', type: 'uuid' }) appId: string;
  @Column({ name: 'source_service_id', type: 'uuid' }) sourceServiceId: string;
  @Column({ name: 'source_tool_name', length: 120 }) sourceToolName: string;
  @Column({ name: 'public_tool_name', length: 120 }) publicToolName: string;
  @Column({ type: 'text', nullable: true }) description?: string | null;
  @Column({ type: 'jsonb', name: 'input_schema', default: () => "'{}'::jsonb" }) inputSchema: Record<string, unknown>;
  @Column({ default: true }) enabled: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' }) updatedAt: Date;
}
