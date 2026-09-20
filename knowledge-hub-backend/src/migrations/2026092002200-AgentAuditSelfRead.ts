import { MigrationInterface, QueryRunner } from 'typeorm';

/** Allow registered users to inspect only their own agent audit trail. */
export class AgentAuditSelfRead2026092002200 implements MigrationInterface {
  name = 'AgentAuditSelfRead2026092002200';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO kh_permission(id, code, name, resource, action, enabled)
      VALUES ('00000000-0000-0000-0000-000000000033', 'agent:audit_read', '查看本人 Agent 审计', 'agent', 'audit_read', true)
      ON CONFLICT (code) DO UPDATE
      SET name = EXCLUDED.name, resource = EXCLUDED.resource,
          action = EXCLUDED.action, enabled = true
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = 'agent:audit_read'
      WHERE r.code = 'default_user' AND p.enabled = true
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM kh_role_permission
      WHERE permission_id = (SELECT id FROM kh_permission WHERE code = 'agent:audit_read')
    `);
    await queryRunner.query(
      `DELETE FROM kh_permission WHERE code = 'agent:audit_read'`,
    );
  }
}
