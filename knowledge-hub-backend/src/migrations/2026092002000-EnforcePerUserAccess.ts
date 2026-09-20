import { MigrationInterface, QueryRunner } from 'typeorm';

/** Restore least-privilege defaults after the temporary all-users-admin policy. */
export class EnforcePerUserAccess2026092002000 implements MigrationInterface {
  name = 'EnforcePerUserAccess2026092002000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE kh_role
      SET name = '默认用户',
          description = '可使用基础功能，并仅管理本人或明确授权的资源',
          is_system = true
      WHERE code = 'default_user'
    `);
    await queryRunner.query(`
      DELETE FROM kh_role_permission
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
    `);
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = ANY($1::varchar[])
      WHERE r.code = 'default_user' AND p.enabled = true
      ON CONFLICT DO NOTHING
    `,
      [
        [
          'dashboard:view',
          'chat:module_view',
          'chat:module_use',
          'chat:read',
          'chat:write',
          'search:module_view',
          'graph:global_view',
          'graph:node_view',
          'graph:read',
          'document:module_view',
          'document:read',
          'document:search',
          'document:create',
          'document:update',
          'document:delete',
          'document:publish',
          'document:unpublish',
          'document:manage_acl',
          'memory:module_view',
          'memory:read',
          'memory:write',
          'memory:delete',
          'evaluation:module_view',
          'evaluation:read',
          'docs:view',
          'system:module_view',
          'code:read',
          'code:manage',
          'mcp:service_read',
          'mcp:service_manage',
          'mcp:service_test',
          'mcp:service_use',
          'mcp:tool_manage',
        ],
      ],
    );
    await queryRunner.query(`
      UPDATE kh_document d
      SET allowed_user_ids = COALESCE((
            SELECT jsonb_agg(DISTINCT a.principal_id)
            FROM kh_document_acl a
            WHERE a.document_id = d.id::text AND a.enabled = true
              AND a.effect = 'allow' AND a.permission_code = 'read'
              AND a.principal_type = 'user'
              AND (a.expires_at IS NULL OR a.expires_at > NOW())
          ), '[]'::jsonb),
          allowed_role_codes = COALESCE((
            SELECT jsonb_agg(DISTINCT a.principal_id)
            FROM kh_document_acl a
            WHERE a.document_id = d.id::text AND a.enabled = true
              AND a.effect = 'allow' AND a.permission_code = 'read'
              AND a.principal_type = 'role'
              AND (a.expires_at IS NULL OR a.expires_at > NOW())
          ), '[]'::jsonb),
          allowed_team_ids = COALESCE((
            SELECT jsonb_agg(DISTINCT a.principal_id)
            FROM kh_document_acl a
            WHERE a.document_id = d.id::text AND a.enabled = true
              AND a.effect = 'allow' AND a.permission_code = 'read'
              AND a.principal_type = 'team'
              AND (a.expires_at IS NULL OR a.expires_at > NOW())
          ), '[]'::jsonb),
          permission_version = permission_version + 1
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p
      WHERE r.code = 'default_user' AND p.enabled = true
      ON CONFLICT DO NOTHING
    `);
  }
}
