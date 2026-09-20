import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpPendingCallContinuation2026091700410 implements MigrationInterface {
  name = 'McpPendingCallContinuation2026091700410';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_pending_call ADD COLUMN IF NOT EXISTS original_query TEXT NOT NULL DEFAULT ''`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_pending_call ADD COLUMN IF NOT EXISTS answer_preview TEXT`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_mcp_pending_session_created ON kh_mcp_pending_call(session_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_kh_mcp_pending_session_created`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_pending_call DROP COLUMN IF EXISTS answer_preview`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_pending_call DROP COLUMN IF EXISTS original_query`,
    );
  }
}
