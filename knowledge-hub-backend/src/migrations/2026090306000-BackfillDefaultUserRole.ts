import { MigrationInterface, QueryRunner } from 'typeorm';

export class BackfillDefaultUserRole2026090306000 implements MigrationInterface {
  name = 'BackfillDefaultUserRole2026090306000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 为历史上尚未分配任何有效全局角色的账号补齐默认用户角色；已有管理员/自定义角色的账号不覆盖。
    await queryRunner.query(`
      INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
      SELECT md5(u.id || ':default_user')::uuid, u.id, r.id, 'global'
      FROM kh_user u CROSS JOIN kh_role r
      WHERE r.code = 'default_user' AND r.enabled = true
        AND NOT EXISTS (
          SELECT 1 FROM kh_user_role ur
          JOIN kh_role existing_role ON existing_role.id = ur.role_id AND existing_role.enabled = true
          WHERE ur.user_id = u.id AND ur.scope_type = 'global'
            AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
        )
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM kh_user_role
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
        AND id = md5(user_id || ':default_user')::uuid
    `);
  }
}
