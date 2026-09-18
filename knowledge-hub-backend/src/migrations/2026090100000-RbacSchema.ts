import { MigrationInterface, QueryRunner } from 'typeorm';

export class RbacSchema2026090100000 implements MigrationInterface {
  name = 'RbacSchema2026090100000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_role (
        id UUID PRIMARY KEY,
        code VARCHAR NOT NULL UNIQUE,
        name VARCHAR NOT NULL,
        description TEXT,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_permission (
        id UUID PRIMARY KEY,
        code VARCHAR NOT NULL UNIQUE,
        name VARCHAR NOT NULL,
        resource VARCHAR NOT NULL,
        action VARCHAR NOT NULL,
        description TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      `ALTER TABLE kh_permission ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`,
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_role_permission (
        role_id UUID NOT NULL REFERENCES kh_role(id) ON DELETE CASCADE,
        permission_id UUID NOT NULL REFERENCES kh_permission(id) ON DELETE CASCADE,
        PRIMARY KEY (role_id, permission_id)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_user_role (
        id UUID PRIMARY KEY,
        user_id VARCHAR NOT NULL,
        role_id UUID NOT NULL REFERENCES kh_role(id) ON DELETE CASCADE,
        scope_type VARCHAR NOT NULL DEFAULT 'global',
        scope_id VARCHAR,
        expires_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (scope_type IN ('global', 'team', 'knowledge_base', 'document')),
        CHECK ((scope_type = 'global' AND scope_id IS NULL) OR (scope_type <> 'global' AND scope_id IS NOT NULL))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_document_acl (
        id UUID PRIMARY KEY,
        document_id VARCHAR NOT NULL,
        principal_type VARCHAR NOT NULL,
        principal_id VARCHAR NOT NULL,
        role_id UUID REFERENCES kh_role(id) ON DELETE CASCADE,
        permission_code VARCHAR NOT NULL DEFAULT 'read',
        effect VARCHAR NOT NULL DEFAULT 'allow',
        expires_at TIMESTAMP,
        created_by VARCHAR,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (principal_type IN ('user', 'role', 'team')),
        CHECK (effect IN ('allow', 'deny')),
        UNIQUE (document_id, principal_type, principal_id, permission_code)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_rbac_audit_log (
        id UUID PRIMARY KEY,
        operator_id VARCHAR NOT NULL,
        action VARCHAR NOT NULL,
        target_type VARCHAR NOT NULL,
        target_id VARCHAR NOT NULL,
        before_data JSONB,
        after_data JSONB,
        request_id VARCHAR,
        ip_address VARCHAR,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_user_role_user ON kh_user_role(user_id, expires_at)`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_user_role_scope
      ON kh_user_role(user_id, role_id, scope_type, COALESCE(scope_id::text, ''))
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_document_acl_document ON kh_document_acl(document_id, enabled)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_document_acl_principal ON kh_document_acl(principal_type, principal_id, enabled, expires_at)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_rbac_audit_target ON kh_rbac_audit_log(target_type, target_id, created_at DESC)`,
    );
    await queryRunner.query(`
      ALTER TABLE kh_document
        ADD COLUMN IF NOT EXISTS visibility VARCHAR NOT NULL DEFAULT 'private',
        ADD COLUMN IF NOT EXISTS allowed_role_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS allowed_team_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN IF NOT EXISTS permission_version INT NOT NULL DEFAULT 1
    `);
    await queryRunner.query(`
      UPDATE kh_document
      SET visibility = CASE WHEN is_public = TRUE THEN 'public' ELSE 'private' END,
          allowed_user_ids = CASE
            WHEN author_id IS NULL THEN '[]'::jsonb
            ELSE jsonb_build_array(author_id::text)
          END
      WHERE visibility IS NULL OR visibility = 'private'
    `);

    const permissions = [
      [
        '00000000-0000-0000-0000-000000000001',
        'document:read',
        '查看文档',
        'document',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000002',
        'document:search',
        '检索文档',
        'document',
        'search',
      ],
      [
        '00000000-0000-0000-0000-000000000003',
        'document:create',
        '创建文档',
        'document',
        'create',
      ],
      [
        '00000000-0000-0000-0000-000000000004',
        'document:update',
        '编辑文档',
        'document',
        'update',
      ],
      [
        '00000000-0000-0000-0000-000000000005',
        'document:delete',
        '删除文档',
        'document',
        'delete',
      ],
      [
        '00000000-0000-0000-0000-000000000006',
        'document:publish',
        '发布文档',
        'document',
        'publish',
      ],
      [
        '00000000-0000-0000-0000-000000000007',
        'document:unpublish',
        '下架文档',
        'document',
        'unpublish',
      ],
      [
        '00000000-0000-0000-0000-000000000008',
        'document:manage_acl',
        '管理文档授权',
        'document',
        'manage_acl',
      ],
      [
        '00000000-0000-0000-0000-000000000009',
        'document:read_all',
        '查看全部文档',
        'document',
        'read_all',
      ],
      [
        '00000000-0000-0000-0000-000000000010',
        'index:rebuild',
        '重建索引',
        'index',
        'rebuild',
      ],
      [
        '00000000-0000-0000-0000-000000000011',
        'pipeline:retry',
        '重试管线任务',
        'pipeline',
        'retry',
      ],
      [
        '00000000-0000-0000-0000-000000000012',
        'system:role_manage',
        '管理角色权限',
        'system',
        'role_manage',
      ],
      [
        '00000000-0000-0000-0000-000000000013',
        'system:user_role_manage',
        '分配用户角色',
        'system',
        'user_role_manage',
      ],
      [
        '00000000-0000-0000-0000-000000000014',
        'graph:read',
        '查看知识图谱',
        'graph',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000015',
        'graph:manage',
        '管理知识图谱',
        'graph',
        'manage',
      ],
      [
        '00000000-0000-0000-0000-000000000016',
        'chat:read',
        '查看会话',
        'chat',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000017',
        'chat:write',
        '使用会话问答',
        'chat',
        'write',
      ],
      [
        '00000000-0000-0000-0000-000000000018',
        'memory:read',
        '查看用户记忆',
        'memory',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000019',
        'memory:write',
        '创建用户记忆',
        'memory',
        'write',
      ],
      [
        '00000000-0000-0000-0000-000000000020',
        'memory:delete',
        '删除用户记忆',
        'memory',
        'delete',
      ],
      [
        '00000000-0000-0000-0000-000000000021',
        'evaluation:read',
        '查看评测',
        'evaluation',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000022',
        'evaluation:write',
        '维护评测',
        'evaluation',
        'write',
      ],
      [
        '00000000-0000-0000-0000-000000000023',
        'evaluation:run',
        '运行评测',
        'evaluation',
        'run',
      ],
      [
        '00000000-0000-0000-0000-000000000024',
        'evaluation:review',
        '审核评测',
        'evaluation',
        'review',
      ],
      [
        '00000000-0000-0000-0000-000000000025',
        'code:read',
        '查看代码知识',
        'code',
        'read',
      ],
      [
        '00000000-0000-0000-0000-000000000026',
        'code:manage',
        '管理代码知识',
        'code',
        'manage',
      ],
    ];
    for (const [id, code, name, resource, action] of permissions) {
      await queryRunner.query(
        `INSERT INTO kh_permission(id, code, name, resource, action) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (code) DO NOTHING`,
        [id, code, name, resource, action],
      );
    }

    const roles = [
      [
        '10000000-0000-0000-0000-000000000001',
        'system_admin',
        '系统管理员',
        true,
      ],
      [
        '10000000-0000-0000-0000-000000000002',
        'knowledge_admin',
        '知识库管理员',
        true,
      ],
      ['10000000-0000-0000-0000-000000000003', 'editor', '内容编辑', true],
      ['10000000-0000-0000-0000-000000000004', 'publisher', '内容发布者', true],
      ['10000000-0000-0000-0000-000000000005', 'viewer', '普通查看者', true],
    ];
    for (const [id, code, name, isSystem] of roles) {
      await queryRunner.query(
        `INSERT INTO kh_role(id, code, name, is_system) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING`,
        [id, code, name, isSystem],
      );
    }
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      CROSS JOIN kh_permission p
      WHERE r.code = 'system_admin'
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code IN ('document:read', 'document:search', 'graph:read', 'chat:read', 'chat:write', 'memory:read', 'code:read', 'evaluation:read')
      WHERE r.code = 'viewer'
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code IN ('document:read', 'document:search', 'document:create', 'document:update')
      WHERE r.code = 'editor'
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code IN ('document:read', 'document:search', 'document:create', 'document:update', 'document:publish', 'document:unpublish')
      WHERE r.code = 'publisher'
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code IN ('document:read', 'document:search', 'document:create', 'document:update', 'document:publish', 'document:unpublish', 'document:delete', 'document:manage_acl', 'index:rebuild', 'pipeline:retry', 'graph:read', 'graph:manage', 'code:read', 'code:manage', 'evaluation:read', 'evaluation:write', 'evaluation:run', 'evaluation:review')
      WHERE r.code = 'knowledge_admin'
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE kh_document DROP COLUMN IF EXISTS permission_version, DROP COLUMN IF EXISTS allowed_team_ids, DROP COLUMN IF EXISTS allowed_user_ids, DROP COLUMN IF EXISTS allowed_role_codes, DROP COLUMN IF EXISTS visibility`,
    );
    await queryRunner.query('DROP TABLE IF EXISTS kh_document_acl');
    await queryRunner.query('DROP TABLE IF EXISTS kh_rbac_audit_log');
    await queryRunner.query('DROP TABLE IF EXISTS kh_user_role');
    await queryRunner.query('DROP TABLE IF EXISTS kh_role_permission');
    await queryRunner.query('DROP TABLE IF EXISTS kh_permission');
    await queryRunner.query('DROP TABLE IF EXISTS kh_role');
  }
}
