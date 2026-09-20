import { MigrationInterface, QueryRunner } from 'typeorm';

export class DefaultUserBuiltinRole2026090305000 implements MigrationInterface {
  name = 'DefaultUserBuiltinRole2026090305000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 将原内置角色改为 default_user，避免普通注册用户继承 system_admin 语义。
    await queryRunner.query(
      `UPDATE kh_role SET code = 'default_user', name = '默认用户', is_system = true WHERE code = 'system_admin'`,
    );
    await queryRunner.query(
      `UPDATE kh_role SET is_system = false WHERE code <> 'default_user'`,
    );

    // 管理员角色只创建权限集合，不自动绑定任何用户名。部署者必须通过
    // rbac:grant-admin 显式选择首位管理员。
    await queryRunner.query(`
      INSERT INTO kh_role(id, code, name, description, enabled, is_system)
      VALUES ('10000000-0000-0000-0000-000000000099', 'platform_admin', '平台管理员', '由部署者显式授予的平台维护角色', true, true)
      ON CONFLICT (code) DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p WHERE r.code = 'platform_admin'
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_role SET code = 'system_admin', name = '默认用户', is_system = true WHERE code = 'default_user'`,
    );
  }
}
