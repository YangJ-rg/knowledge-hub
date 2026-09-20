import { MigrationInterface, QueryRunner } from 'typeorm';
export class McpPendingCall2026091700400 implements MigrationInterface {
  name = 'McpPendingCall2026091700400';
  async up(q: QueryRunner) {
    await q.query(
      `CREATE TABLE IF NOT EXISTS kh_mcp_pending_call (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),session_id VARCHAR,user_id VARCHAR NOT NULL,service_id UUID NOT NULL REFERENCES kh_mcp_service(id) ON DELETE CASCADE,service_slug VARCHAR NOT NULL,tool_name VARCHAR NOT NULL,tool_schema JSONB NOT NULL,schema_fingerprint VARCHAR NOT NULL,bound_arguments JSONB NOT NULL,binding_report JSONB NOT NULL DEFAULT '{}'::jsonb,status VARCHAR(24) NOT NULL DEFAULT 'pending',result_preview TEXT,error_message TEXT,expires_at TIMESTAMP NOT NULL,completed_at TIMESTAMP,created_at TIMESTAMP NOT NULL DEFAULT NOW())`,
    );
    await q.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_mcp_pending_user_status ON kh_mcp_pending_call(user_id,status)`,
    );
  }
  async down(q: QueryRunner) {
    await q.query(`DROP TABLE IF EXISTS kh_mcp_pending_call`);
  }
}
