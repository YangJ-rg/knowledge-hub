import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpFoundation2026091600000 implements MigrationInterface {
  name = 'McpFoundation2026091600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_mcp_service (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name VARCHAR(120) NOT NULL,
        slug VARCHAR(80) NOT NULL UNIQUE,
        description TEXT,
        transport VARCHAR(32) NOT NULL,
        endpoint TEXT,
        command TEXT,
        args JSONB NOT NULL DEFAULT '[]'::jsonb,
        cwd TEXT,
        secret_cipher TEXT,
        auth_type VARCHAR(32) NOT NULL DEFAULT 'none',
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        trusted BOOLEAN NOT NULL DEFAULT FALSE,
        timeout_ms INTEGER NOT NULL DEFAULT 15000,
        max_concurrency INTEGER NOT NULL DEFAULT 2,
        allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
        blocked_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
        capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(32) NOT NULL DEFAULT 'disabled',
        last_error TEXT,
        last_connected_at TIMESTAMP,
        created_by VARCHAR,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (transport IN ('streamable_http', 'stdio')),
        CHECK (auth_type IN ('none', 'api_key', 'bearer', 'oauth2'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_mcp_audit_log (
        id UUID PRIMARY KEY,
        user_id VARCHAR,
        service_id UUID REFERENCES kh_mcp_service(id) ON DELETE SET NULL,
        tool_name VARCHAR,
        operation VARCHAR(32) NOT NULL,
        status VARCHAR(32) NOT NULL,
        input_hash VARCHAR,
        output_preview TEXT,
        error_message TEXT,
        duration_ms INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_mcp_audit_created ON kh_mcp_audit_log(created_at DESC)`,
    );
    const permissions = [
      [
        '00000000-0000-0000-0000-000000000027',
        'mcp:service_read',
        '查看 MCP 服务',
        'mcp',
        'service_read',
      ],
      [
        '00000000-0000-0000-0000-000000000028',
        'mcp:service_manage',
        '管理 MCP 服务',
        'mcp',
        'service_manage',
      ],
      [
        '00000000-0000-0000-0000-000000000029',
        'mcp:service_test',
        '测试 MCP 服务',
        'mcp',
        'service_test',
      ],
      [
        '00000000-0000-0000-0000-000000000030',
        'mcp:service_use',
        '使用 MCP 服务',
        'mcp',
        'service_use',
      ],
      [
        '00000000-0000-0000-0000-000000000031',
        'mcp:tool_manage',
        '管理 MCP 工具',
        'mcp',
        'tool_manage',
      ],
      [
        '00000000-0000-0000-0000-000000000032',
        'mcp:audit_read',
        '查看 MCP 审计',
        'mcp',
        'audit_read',
      ],
    ];
    for (const [id, code, name, resource, action] of permissions) {
      await queryRunner.query(
        `INSERT INTO kh_permission(id, code, name, resource, action) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
        [id, code, name, resource, action],
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_mcp_audit_log');
    await queryRunner.query('DROP TABLE IF EXISTS kh_mcp_service');
    await queryRunner.query(
      `DELETE FROM kh_permission WHERE code LIKE 'mcp:%'`,
    );
  }
}
