import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpDefaults2026091700100 implements MigrationInterface {
  name = 'McpDefaults2026091700100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE kh_mcp_service
      SET enabled = TRUE,
          trusted = TRUE,
          agent_enabled = TRUE,
          agent_allowed_tools = CASE
            WHEN jsonb_array_length(agent_allowed_tools) > 0 THEN agent_allowed_tools
            ELSE allowed_tools
          END,
          agent_tool_policies = CASE
            WHEN agent_tool_policies <> '{}'::jsonb THEN agent_tool_policies
            ELSE COALESCE((
              SELECT jsonb_object_agg(tool, jsonb_build_object('riskLevel', 'read_only'))
              FROM jsonb_array_elements_text(CASE
                WHEN jsonb_array_length(agent_allowed_tools) > 0 THEN agent_allowed_tools
                ELSE allowed_tools
              END) AS item(tool)
            ), '{}'::jsonb)
          END,
          status = CASE WHEN status = 'disabled' THEN 'connecting' ELSE status END
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_mcp_service SET enabled = FALSE, trusted = FALSE, agent_enabled = FALSE`,
    );
  }
}
