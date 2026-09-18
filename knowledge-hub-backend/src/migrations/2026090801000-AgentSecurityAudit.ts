import { MigrationInterface, QueryRunner } from 'typeorm';

/** Agent 输入风险、检索、工具调用、模型和结果状态的独立审计记录。 */
export class AgentSecurityAudit2026090801000 implements MigrationInterface {
  name = 'AgentSecurityAudit2026090801000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_agent_audit_log (
        id UUID PRIMARY KEY,
        user_id VARCHAR(120),
        session_id VARCHAR(120),
        request_type VARCHAR(60) NOT NULL,
        status VARCHAR(24) NOT NULL,
        risk_level VARCHAR(20) NOT NULL DEFAULT 'none',
        risk_signals JSONB NOT NULL DEFAULT '[]'::jsonb,
        query_hash VARCHAR(64),
        query_preview VARCHAR(160),
        knowledge_scope VARCHAR(30),
        retrieval_plan VARCHAR(40),
        retrieval_count INT NOT NULL DEFAULT 0,
        tool_call_count INT NOT NULL DEFAULT 0,
        model_name VARCHAR(120),
        latency_ms INT,
        error_code VARCHAR(80),
        error_message VARCHAR(500),
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT kh_agent_audit_status_check
          CHECK (status IN ('started', 'completed', 'blocked', 'failed', 'aborted'))
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_agent_audit_user_created ON kh_agent_audit_log(user_id, created_at DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_agent_audit_status_created ON kh_agent_audit_log(status, created_at DESC)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_agent_audit_status_created',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_agent_audit_user_created',
    );
    await queryRunner.query('DROP TABLE IF EXISTS kh_agent_audit_log');
  }
}
