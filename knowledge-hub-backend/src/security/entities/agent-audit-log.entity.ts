import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type AgentAuditStatus =
  'started' | 'completed' | 'blocked' | 'failed' | 'aborted';

@Entity('kh_agent_audit_log')
export class AgentAuditLogEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'varchar', nullable: true })
  userId?: string | null;

  @Column({ name: 'session_id', type: 'varchar', nullable: true })
  sessionId?: string | null;

  @Column({ name: 'request_type', type: 'varchar' })
  requestType: string;

  @Column({ type: 'varchar' })
  status: AgentAuditStatus;

  @Column({ name: 'risk_level', type: 'varchar', default: 'none' })
  riskLevel: string;

  @Column({ name: 'risk_signals', type: 'jsonb', default: () => "'[]'::jsonb" })
  riskSignals: string[];

  @Column({ name: 'query_hash', type: 'varchar', nullable: true })
  queryHash?: string | null;

  @Column({ name: 'query_preview', type: 'varchar', nullable: true })
  queryPreview?: string | null;

  @Column({ name: 'knowledge_scope', type: 'varchar', nullable: true })
  knowledgeScope?: string | null;

  @Column({ name: 'retrieval_plan', type: 'varchar', nullable: true })
  retrievalPlan?: string | null;

  @Column({ name: 'retrieval_count', type: 'integer', default: 0 })
  retrievalCount: number;

  @Column({ name: 'tool_call_count', type: 'integer', default: 0 })
  toolCallCount: number;

  /** Agent 总工具步骤中的 MCP 外部工具步骤数量，包含失败或超时的尝试。 */
  @Column({ name: 'mcp_tool_call_count', type: 'integer', default: 0 })
  mcpToolCallCount: number;

  @Column({ name: 'model_name', type: 'varchar', nullable: true })
  modelName?: string | null;

  @Column({ name: 'latency_ms', type: 'integer', nullable: true })
  latencyMs?: number | null;

  @Column({ name: 'error_code', type: 'varchar', nullable: true })
  errorCode?: string | null;

  @Column({ name: 'error_message', type: 'varchar', nullable: true })
  errorMessage?: string | null;

  @Column({ name: 'metadata', type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'updated_at', type: 'timestamp', default: () => 'NOW()' })
  updatedAt: Date;
}
