import { MigrationInterface, QueryRunner } from 'typeorm';

export class SingleBuiltinRole2026090303000 implements MigrationInterface {
  name = 'SingleBuiltinRole2026090303000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 仅保留 system_admin 为系统内置角色，其余角色转为可编辑的自定义角色。
    await queryRunner.query(
      `UPDATE kh_role SET is_system = false WHERE code <> 'system_admin'`,
    );

    // 系统管理员只保留用户指定的五项模块权限。
    await queryRunner.query(`
      DELETE FROM kh_role_permission
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'system_admin')
    `);
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = ANY($1::varchar[])
      WHERE r.code = 'system_admin'
      ON CONFLICT DO NOTHING
    `,
      [
        [
          'dashboard:view',
          'chat:module_view',
          'graph:global_view',
          'graph:node_view',
          'memory:module_view',
        ],
      ],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_role SET is_system = true WHERE code IN ('knowledge_admin','editor','publisher','viewer')`,
    );
  }
}
