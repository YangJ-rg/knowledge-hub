import { MigrationInterface, QueryRunner } from 'typeorm';

export class DefaultUserBuiltinRole2026090305000 implements MigrationInterface {
  name = 'DefaultUserBuiltinRole2026090305000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 将唯一内置角色改为 default_user，避免普通注册用户继承 system_admin 语义。
    await queryRunner.query(
      `UPDATE kh_role SET code = 'default_user', name = '默认用户', is_system = true WHERE code = 'system_admin'`,
    );
    await queryRunner.query(
      `UPDATE kh_role SET is_system = false WHERE code <> 'default_user'`,
    );

    // 原系统管理员权限迁移到仅供 yangjia 使用的自定义管理员角色。
    await queryRunner.query(`
      INSERT INTO kh_role(id, code, name, description, enabled, is_system)
      VALUES ('10000000-0000-0000-0000-000000000099', 'yangjia_admin', '平台管理员', '平台维护权限中心使用的自定义管理员角色', true, false)
      ON CONFLICT (code) DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p WHERE r.code = 'yangjia_admin'
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
      SELECT md5(u.id || ':yangjia_admin')::uuid, u.id, r.id, 'global'
      FROM kh_user u CROSS JOIN kh_role r
      WHERE u.username = 'yangjia' AND r.code = 'yangjia_admin'
      AND NOT EXISTS (SELECT 1 FROM kh_user_role ur WHERE ur.user_id = u.id AND ur.role_id = r.id AND ur.scope_type = 'global')
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      DELETE FROM kh_user_role
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
        AND user_id = (SELECT id FROM kh_user WHERE username = 'yangjia')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_role SET code = 'system_admin', name = '默认用户', is_system = true WHERE code = 'default_user'`,
    );
  }
}
