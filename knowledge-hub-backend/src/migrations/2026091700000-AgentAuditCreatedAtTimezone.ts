import { MigrationInterface, QueryRunner } from 'typeorm';

/** 旧列由 UTC 数据库的 NOW() 写入 UTC 墙上时间，却以无时区 timestamp 读取。 */
export class AgentAuditCreatedAtTimezone2026091700000 implements MigrationInterface {
  name = 'AgentAuditCreatedAtTimezone2026091700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_agent_audit_log
      ALTER COLUMN created_at TYPE TIMESTAMPTZ
      USING created_at AT TIME ZONE 'UTC'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_agent_audit_log
      ALTER COLUMN created_at TYPE TIMESTAMP
      USING created_at AT TIME ZONE 'UTC'
    `);
  }
}
