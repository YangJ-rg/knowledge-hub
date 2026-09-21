import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveMcpAgentToolPolicy2026092200000
  implements MigrationInterface
{
  name = 'RemoveMcpAgentToolPolicy2026092200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service DROP COLUMN IF EXISTS agent_tool_policies`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service DROP COLUMN IF EXISTS agent_allowed_tools`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service DROP COLUMN IF EXISTS agent_enabled`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_enabled boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_allowed_tools jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_tool_policies jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }
}
