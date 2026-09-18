import { MigrationInterface, QueryRunner } from 'typeorm';

/** MCP 服务升级后保持 fail-closed：任何既有服务均不会自动进入 AI 工具池。 */
export class McpAgentToolPolicy2026091600200 implements MigrationInterface {
  name = 'McpAgentToolPolicy2026091600200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_enabled boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_allowed_tools jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE kh_mcp_service ADD COLUMN IF NOT EXISTS agent_tool_policies jsonb NOT NULL DEFAULT '{}'::jsonb`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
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
}
