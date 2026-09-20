import { MigrationInterface, QueryRunner } from 'typeorm';

export class McpRbacGrant2026091600100 implements MigrationInterface {
  name = 'McpRbacGrant2026091600100';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      CROSS JOIN kh_permission p
      WHERE r.code IN ('system_admin', 'platform_admin')
        AND p.code LIKE 'mcp:%'
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM kh_role_permission rp
      USING kh_role r, kh_permission p
      WHERE rp.role_id = r.id
        AND rp.permission_id = p.id
        AND r.code IN ('system_admin', 'platform_admin')
        AND p.code LIKE 'mcp:%'
    `);
  }
}
