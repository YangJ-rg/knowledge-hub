import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpToolCatalog2026091700200 implements MigrationInterface {
  name = 'McpToolCatalog2026091700200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_mcp_tool_catalog (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        service_id UUID NOT NULL REFERENCES kh_mcp_service(id) ON DELETE CASCADE,
        service_slug VARCHAR(80) NOT NULL,
        tool_name VARCHAR(160) NOT NULL,
        description TEXT,
        input_schema JSONB NOT NULL DEFAULT '{}'::jsonb,
        capability_text TEXT NOT NULL,
        semantic_profile JSONB NOT NULL DEFAULT '{}'::jsonb,
        fingerprint VARCHAR(64) NOT NULL,
        last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_kh_mcp_tool_catalog_service_tool UNIQUE(service_id, tool_name)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_mcp_tool_catalog_service_seen ON kh_mcp_tool_catalog(service_id, last_seen_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_mcp_tool_catalog');
  }
}
