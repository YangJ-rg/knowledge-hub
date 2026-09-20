import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 让现有及后续注册用户的数据模型与“登录后拥有全部权限”的产品策略保持一致。
 * 运行时仍会从启用的权限字典动态生成权限，因此未来新增权限也会立即生效。
 */
export class AllRegisteredUsersFullAccess2026092001000 implements MigrationInterface {
  name = 'AllRegisteredUsersFullAccess2026092001000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE kh_role
      SET name = '默认全权限用户',
          description = '所有状态正常的注册用户自动拥有全部已启用权限和全局资源访问能力',
          enabled = true,
          is_system = true
      WHERE code = 'default_user'
    `);

    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      CROSS JOIN kh_permission p
      WHERE r.code = 'default_user'
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
      SELECT md5(u.id || ':all_registered_full_access')::uuid,
             u.id,
             r.id,
             'global'
      FROM kh_user u
      CROSS JOIN kh_role r
      WHERE r.code = 'default_user'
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
    await queryRunner.query(`
      DELETE FROM kh_user_role
      WHERE id = md5(user_id || ':all_registered_full_access')::uuid
    `);
    await queryRunner.query(`
      DELETE FROM kh_role_permission rp
      USING kh_role r, kh_permission p
      WHERE rp.role_id = r.id
        AND rp.permission_id = p.id
        AND r.code = 'default_user'
        AND p.code NOT IN (
          'dashboard:view',
          'chat:module_view',
          'chat:module_use',
          'search:module_view',
          'graph:global_view',
          'graph:node_view',
          'document:module_view',
          'memory:module_view',
          'evaluation:module_view',
          'docs:view'
        )
    `);
    await queryRunner.query(`
      UPDATE kh_role
      SET name = '默认用户',
          description = '系统唯一内置角色，默认开放基础模块访问权限'
      WHERE code = 'default_user'
    `);
  }
}
