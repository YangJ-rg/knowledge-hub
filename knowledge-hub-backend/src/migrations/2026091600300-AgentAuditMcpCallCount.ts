import { MigrationInterface, QueryRunner } from 'typeorm';

/** 区分 Agent 总工具步骤与其中实际尝试的 MCP 外部工具步骤。 */
export class AgentAuditMcpCallCount2026091600300 implements MigrationInterface {
  name = 'AgentAuditMcpCallCount2026091600300';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_agent_audit_log
      ADD COLUMN IF NOT EXISTS mcp_tool_call_count INT NOT NULL DEFAULT 0
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_agent_audit_log
      DROP COLUMN IF EXISTS mcp_tool_call_count
    `);
  }
}
