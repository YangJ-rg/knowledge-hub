import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 默认用户可以访问 AI 智能问答页面，同时需要具备实际发起问答请求的权限。
 * chat:module_view 只负责模块可见性，chat:module_use 负责发送问题、创建/维护会话。
 */
export class AddDefaultUserChatUsePermission2026090401000 implements MigrationInterface {
  name = 'AddDefaultUserChatUsePermission2026090401000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // 0302000 重置权限字典时只保留了模块可见权限，历史上遗漏了
    // chat:module_use，因此这里先补齐权限字典，再绑定到默认用户角色。
    await queryRunner.query(`
      INSERT INTO kh_permission(id, code, name, resource, action)
      VALUES ('00000000-0000-0000-0000-000000000111', 'chat:module_use', '使用 AI 智能问答', 'chat', 'module_use')
      ON CONFLICT (code) DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = 'chat:module_use' AND p.enabled = true
      WHERE r.code = 'default_user' AND r.enabled = true
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM kh_role_permission
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
        AND permission_id = (SELECT id FROM kh_permission WHERE code = 'chat:module_use')
    `);
  }
}
