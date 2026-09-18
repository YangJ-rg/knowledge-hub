import { MigrationInterface, QueryRunner } from 'typeorm';

export class ResetRbacToModulePermissions2026090302000 implements MigrationInterface {
  name = 'ResetRbacToModulePermissions2026090302000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DELETE FROM kh_role_permission');
    await queryRunner.query('DELETE FROM kh_permission');

    const permissions: Array<[string, string, string, string, string]> = [
      [
        '00000000-0000-0000-0000-000000000101',
        'dashboard:view',
        '首页大盘',
        'dashboard',
        'view',
      ],
      [
        '00000000-0000-0000-0000-000000000102',
        'chat:module_view',
        'AI智能问答',
        'chat',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000103',
        'search:module_view',
        '智能搜索',
        'search',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000104',
        'graph:global_view',
        '知识图谱-全局图谱',
        'graph',
        'global_view',
      ],
      [
        '00000000-0000-0000-0000-000000000105',
        'graph:node_view',
        '知识图谱-节点管理',
        'graph',
        'node_view',
      ],
      [
        '00000000-0000-0000-0000-000000000106',
        'document:module_view',
        '知识管理',
        'document',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000107',
        'memory:module_view',
        '用户记忆',
        'memory',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000108',
        'evaluation:module_view',
        '质量评估',
        'evaluation',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000109',
        'docs:view',
        '说明文档',
        'docs',
        'view',
      ],
      [
        '00000000-0000-0000-0000-000000000110',
        'system:module_view',
        '权限管理',
        'system',
        'module_view',
      ],
    ];
    for (const permission of permissions) {
      await queryRunner.query(
        'INSERT INTO kh_permission(id, code, name, resource, action) VALUES ($1,$2,$3,$4,$5)',
        permission,
      );
    }

    const viewCodes = permissions.slice(0, 9).map((item) => item[1]);
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r JOIN kh_permission p ON p.code = ANY($1::varchar[])
      WHERE r.code IN ('system_admin','knowledge_admin','editor','publisher','viewer')
    `,
      [viewCodes],
    );
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p
      WHERE r.code = 'system_admin'
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DELETE FROM kh_role_permission');
    await queryRunner.query('DELETE FROM kh_permission');
  }
}
