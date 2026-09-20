import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Restore document action permissions removed by the earlier module-only RBAC
 * migration. Object-level checks still restrict these actions to the owner or
 * an explicitly scoped grant.
 */
export class RestoreDefaultUserDocumentActions2026092002300 implements MigrationInterface {
  name = 'RestoreDefaultUserDocumentActions2026092002300';

  async up(queryRunner: QueryRunner): Promise<void> {
    const permissions = [
      [
        '00000000-0000-0000-0000-000000000001',
        'document:read',
        '查看文档',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000002',
        'document:search',
        '检索文档',
        'search',
      ],
      [
        '00000000-0000-0000-0000-000000000003',
        'document:create',
        '创建文档',
        'create',
      ],
      [
        '00000000-0000-0000-0000-000000000004',
        'document:update',
        '编辑文档',
        'update',
      ],
      [
        '00000000-0000-0000-0000-000000000005',
        'document:delete',
        '删除文档',
        'delete',
      ],
      [
        '00000000-0000-0000-0000-000000000006',
        'document:publish',
        '发布文档',
        'publish',
      ],
      [
        '00000000-0000-0000-0000-000000000007',
        'document:unpublish',
        '下架文档',
        'unpublish',
      ],
      [
        '00000000-0000-0000-0000-000000000008',
        'document:manage_acl',
        '管理文档授权',
        'manage_acl',
      ],
    ];
    for (const [id, code, name, action] of permissions) {
      await queryRunner.query(
        `INSERT INTO kh_permission(id, code, name, resource, action, enabled)
         VALUES ($1, $2, $3, 'document', $4, true)
         ON CONFLICT (code) DO UPDATE
         SET name = EXCLUDED.name, resource = EXCLUDED.resource,
             action = EXCLUDED.action, enabled = true`,
        [id, code, name, action],
      );
    }
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = ANY($1::varchar[])
      WHERE r.code = 'default_user' AND p.enabled = true
      ON CONFLICT DO NOTHING
    `,
      [permissions.map(([, code]) => code)],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
      DELETE FROM kh_role_permission
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
        AND permission_id IN (
          SELECT id FROM kh_permission WHERE code = ANY($1::varchar[])
        )
    `,
      [
        [
          'document:read',
          'document:search',
          'document:create',
          'document:update',
          'document:delete',
          'document:publish',
          'document:unpublish',
          'document:manage_acl',
        ],
      ],
    );
  }
}
