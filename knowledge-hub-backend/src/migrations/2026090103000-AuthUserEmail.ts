import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthUserEmail2026090103000 implements MigrationInterface {
  name = 'AuthUserEmail2026090103000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_user ADD COLUMN IF NOT EXISTS email VARCHAR(255)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_user_email ON kh_user(email) WHERE email IS NOT NULL`,
    );
    await queryRunner.query(`
      INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
      SELECT md5(u.id || ':viewer')::uuid, u.id, r.id, 'global'
      FROM kh_user u
      CROSS JOIN kh_role r
      WHERE r.code = 'viewer'
        AND r.enabled = TRUE
        AND NOT EXISTS (
          SELECT 1
          FROM kh_user_role ur
          WHERE ur.user_id = u.id
            AND ur.role_id = r.id
            AND ur.scope_type = 'global'
            AND ur.scope_id IS NULL
        )
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS uq_kh_user_email`);
    await queryRunner.query(`ALTER TABLE kh_user DROP COLUMN IF EXISTS email`);
  }
}
