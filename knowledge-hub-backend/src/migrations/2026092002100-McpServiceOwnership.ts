import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpServiceOwnership2026092002100 implements MigrationInterface {
  name = 'McpServiceOwnership2026092002100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS uq_kh_mcp_service_slug`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_mcp_service_owner_slug
      ON kh_mcp_service(COALESCE(created_by, ''), slug)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_mcp_service_owner
      ON kh_mcp_service(created_by, updated_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS uq_kh_mcp_service_owner_slug`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_kh_mcp_service_slug ON kh_mcp_service(slug)`,
    );
  }
}
