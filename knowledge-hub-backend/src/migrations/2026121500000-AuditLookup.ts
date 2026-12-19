import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditLookup2026121500000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_audit_session_time ON kh_agent_audit_log(session_id, created_at DESC, id DESC) WHERE session_id IS NOT NULL',
    );
    await runner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_audit_time ON kh_agent_audit_log(created_at DESC, id DESC)',
    );
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX IF EXISTS idx_kh_audit_session_time');
    await runner.query('DROP INDEX IF EXISTS idx_kh_audit_time');
  }
}
