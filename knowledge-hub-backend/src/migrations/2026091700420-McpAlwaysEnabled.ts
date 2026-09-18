import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpAlwaysEnabled2026091700420 implements MigrationInterface {
  name = 'McpAlwaysEnabled2026091700420';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_mcp_service ALTER COLUMN enabled SET DEFAULT TRUE;
      ALTER TABLE kh_mcp_service ALTER COLUMN trusted SET DEFAULT TRUE;
      ALTER TABLE kh_mcp_service ALTER COLUMN agent_enabled SET DEFAULT TRUE;
      UPDATE kh_mcp_service
      SET enabled = TRUE, trusted = TRUE, agent_enabled = TRUE
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_mcp_service ALTER COLUMN enabled SET DEFAULT FALSE;
      ALTER TABLE kh_mcp_service ALTER COLUMN trusted SET DEFAULT FALSE;
      ALTER TABLE kh_mcp_service ALTER COLUMN agent_enabled SET DEFAULT FALSE
    `);
  }
}
