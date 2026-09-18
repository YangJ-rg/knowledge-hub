import { randomUUID } from 'node:crypto';
import { MigrationInterface, QueryRunner } from 'typeorm';

/** 将早期 RBAC 草案安全升级到可空 scope_id、ACL allow 模型和审计日志。 */
export class RbacHardening2026090101000 implements MigrationInterface {
  name = 'RbacHardening2026090101000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const userRoleTable = await queryRunner.query(
      `SELECT 1 FROM information_schema.tables WHERE table_name = 'kh_user_role'`,
    );
    if (userRoleTable.length) {
      await queryRunner.query(
        `ALTER TABLE kh_user_role ADD COLUMN IF NOT EXISTS id UUID`,
      );
      const rows = await queryRunner.query(
        `SELECT user_id, role_id, scope_type, scope_id FROM kh_user_role WHERE id IS NULL`,
      );
      for (const row of rows) {
        await queryRunner.query(
          `UPDATE kh_user_role SET id = $1 WHERE user_id = $2 AND role_id = $3 AND scope_type = $4 AND scope_id IS NOT DISTINCT FROM $5`,
          [
            randomUUID(),
            row.user_id,
            row.role_id,
            row.scope_type,
            row.scope_id,
          ],
        );
      }
      const constraints = await queryRunner.query(
        `SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE t.relname = 'kh_user_role' AND c.contype = 'p'`,
      );
      for (const constraint of constraints) {
        await queryRunner.query(
          `ALTER TABLE kh_user_role DROP CONSTRAINT IF EXISTS "${constraint.conname}"`,
        );
      }
      await queryRunner.query(
        `ALTER TABLE kh_user_role ALTER COLUMN id SET NOT NULL`,
      );
      await queryRunner.query(`ALTER TABLE kh_user_role ADD PRIMARY KEY (id)`);
      await queryRunner.query(
        `ALTER TABLE kh_user_role ALTER COLUMN scope_id DROP NOT NULL`,
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_user_role_scope ON kh_user_role(user_id, role_id, scope_type, COALESCE(scope_id::text, ''))`,
      );
    }

    const aclTable = await queryRunner.query(
      `SELECT 1 FROM information_schema.tables WHERE table_name = 'kh_document_acl'`,
    );
    if (aclTable.length) {
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ADD COLUMN IF NOT EXISTS role_id UUID`,
      );
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ADD COLUMN IF NOT EXISTS permission_code VARCHAR NOT NULL DEFAULT 'read'`,
      );
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ADD COLUMN IF NOT EXISTS effect VARCHAR NOT NULL DEFAULT 'allow'`,
      );
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP`,
      );
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ADD COLUMN IF NOT EXISTS created_by VARCHAR`,
      );
      await queryRunner.query(
        `ALTER TABLE kh_document_acl ALTER COLUMN role_id DROP NOT NULL`,
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_document_acl_permission ON kh_document_acl(document_id, principal_type, principal_id, permission_code)`,
      );
    }

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_rbac_audit_log (
        id UUID PRIMARY KEY, operator_id VARCHAR NOT NULL, action VARCHAR NOT NULL,
        target_type VARCHAR NOT NULL, target_id VARCHAR NOT NULL, before_data JSONB,
        after_data JSONB, request_id VARCHAR, ip_address VARCHAR,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_rbac_audit_target ON kh_rbac_audit_log(target_type, target_id, created_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS kh_rbac_audit_log`);
  }
}
