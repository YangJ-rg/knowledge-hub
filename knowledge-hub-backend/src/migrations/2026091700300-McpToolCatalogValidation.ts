import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpToolCatalogValidation2026091700300 implements MigrationInterface {
  name = 'McpToolCatalogValidation2026091700300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog ADD COLUMN IF NOT EXISTS schema_valid boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog ADD COLUMN IF NOT EXISTS schema_errors jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog DROP COLUMN IF EXISTS schema_errors`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog DROP COLUMN IF EXISTS schema_valid`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_tool_catalog DROP COLUMN IF EXISTS active`,
    );
  }
}
