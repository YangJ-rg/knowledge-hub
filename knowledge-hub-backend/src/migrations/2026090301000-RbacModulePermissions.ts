import { MigrationInterface, QueryRunner } from 'typeorm';

export class RbacModulePermissions2026090301000 implements MigrationInterface {
  name = 'RbacModulePermissions2026090301000';

  async up(queryRunner: QueryRunner): Promise<void> {
    const permissions: Array<[string, string, string, string, string]> = [
      [
        '00000000-0000-0000-0000-000000000027',
        'dashboard:view',
        '查看首页大盘',
        'dashboard',
        'view',
      ],
      [
        '00000000-0000-0000-0000-000000000028',
        'chat:module_view',
        '访问AI智能问答',
        'chat',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000029',
        'chat:module_use',
        '使用AI智能问答',
        'chat',
        'module_use',
      ],
      [
        '00000000-0000-0000-0000-000000000030',
        'search:module_view',
        '访问智能搜索',
        'search',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000031',
        'graph:global_view',
        '查看全局知识图谱',
        'graph',
        'global_view',
      ],
      [
        '00000000-0000-0000-0000-000000000032',
        'graph:node_view',
        '查看图谱节点管理',
        'graph',
        'node_view',
      ],
      [
        '00000000-0000-0000-0000-000000000033',
        'graph:node_manage',
        '维护图谱节点',
        'graph',
        'node_manage',
      ],
      [
        '00000000-0000-0000-0000-000000000034',
        'document:module_view',
        '访问知识管理',
        'document',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000035',
        'memory:module_view',
        '访问用户记忆',
        'memory',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000036',
        'evaluation:module_view',
        '访问质量评估',
        'evaluation',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000037',
        'docs:view',
        '查看说明文档',
        'docs',
        'view',
      ],
      [
        '00000000-0000-0000-0000-000000000038',
        'system:module_view',
        '访问权限管理',
        'system',
        'module_view',
      ],
      [
        '00000000-0000-0000-0000-000000000039',
        'system:permission_manage',
        '配置模块权限',
        'system',
        'permission_manage',
      ],
    ];
    for (const permission of permissions) {
      await queryRunner.query(
        `INSERT INTO kh_permission(id, code, name, resource, action) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING`,
        permission,
      );
    }
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p
      WHERE r.code = 'system_admin' AND p.code = ANY($1::varchar[])
      ON CONFLICT DO NOTHING
    `,
      [permissions.map((item) => item[1])],
    );
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r JOIN kh_permission p
      ON p.code IN ('dashboard:view','chat:module_view','search:module_view','graph:global_view','graph:node_view','document:module_view','memory:module_view','evaluation:module_view','docs:view')
      WHERE r.code = 'viewer' ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r JOIN kh_permission p
      ON p.code IN ('dashboard:view','chat:module_view','search:module_view','graph:global_view','graph:node_view','document:module_view','memory:module_view','evaluation:module_view','docs:view','document:module_view')
      WHERE r.code IN ('editor','publisher','knowledge_admin') ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM kh_role_permission WHERE permission_id IN (SELECT id FROM kh_permission WHERE code LIKE '%:module_view' OR code IN ('dashboard:view','graph:global_view','graph:node_view','graph:node_manage','docs:view','system:permission_manage'))`,
    );
    await queryRunner.query(
      `DELETE FROM kh_permission WHERE code LIKE '%:module_view' OR code IN ('dashboard:view','graph:global_view','graph:node_view','graph:node_manage','docs:view','system:permission_manage','chat:module_use')`,
    );
  }
}
