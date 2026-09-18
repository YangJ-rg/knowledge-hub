import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为指定的本地演示账号授予全局最高权限；账号不存在时不做任何操作。 */
export class YangjiaSystemAdmin2026090200000 implements MigrationInterface {
  name = 'YangjiaSystemAdmin2026090200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
      SELECT md5(u.id || ':system_admin')::uuid, u.id, r.id, 'global'
      FROM kh_user u
      CROSS JOIN kh_role r
      WHERE u.username = 'yangjia'
        AND r.code = 'system_admin'
        AND r.enabled = TRUE
        AND NOT EXISTS (
          SELECT 1 FROM kh_user_role ur
          WHERE ur.user_id = u.id
            AND ur.role_id = r.id
            AND ur.scope_type = 'global'
            AND ur.scope_id IS NULL
        )
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM kh_user_role
      WHERE user_id = (SELECT id FROM kh_user WHERE username = 'yangjia')
        AND role_id = (SELECT id FROM kh_role WHERE code = 'system_admin')
        AND scope_type = 'global'
        AND scope_id IS NULL
    `);
  }
}
