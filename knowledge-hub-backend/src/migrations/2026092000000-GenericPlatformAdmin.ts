import { MigrationInterface, QueryRunner } from 'typeorm';

/** Preserve existing administrator grants while removing legacy personalized role names. */
export class GenericPlatformAdmin2026092000000 implements MigrationInterface {
  name = 'GenericPlatformAdmin2026092000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE
        legacy_role_id uuid;
        platform_role_id uuid;
      BEGIN
        SELECT id INTO legacy_role_id FROM kh_role WHERE code = 'yangjia_admin';
        SELECT id INTO platform_role_id FROM kh_role WHERE code = 'platform_admin';

        IF legacy_role_id IS NOT NULL AND platform_role_id IS NULL THEN
          UPDATE kh_role
          SET code = 'platform_admin',
              name = '平台管理员',
              description = '由部署者显式授予的平台维护角色',
              is_system = true
          WHERE id = legacy_role_id;
          platform_role_id := legacy_role_id;
        ELSIF legacy_role_id IS NOT NULL AND platform_role_id IS NOT NULL THEN
          INSERT INTO kh_role_permission(role_id, permission_id)
          SELECT platform_role_id, permission_id
          FROM kh_role_permission
          WHERE role_id = legacy_role_id
          ON CONFLICT DO NOTHING;

          INSERT INTO kh_user_role(id, user_id, role_id, scope_type, scope_id, expires_at)
          SELECT md5(user_id::text || ':platform_admin:' || COALESCE(scope_type, 'global') || ':' || COALESCE(scope_id, ''))::uuid,
                 user_id, platform_role_id, scope_type, scope_id, expires_at
          FROM kh_user_role
          WHERE role_id = legacy_role_id
          ON CONFLICT DO NOTHING;

          DELETE FROM kh_user_role WHERE role_id = legacy_role_id;
          DELETE FROM kh_role_permission WHERE role_id = legacy_role_id;
          DELETE FROM kh_role WHERE id = legacy_role_id;
        END IF;

        UPDATE kh_role
        SET name = '平台管理员',
            description = '由部署者显式授予的平台维护角色',
            is_system = true
        WHERE code = 'platform_admin';

        INSERT INTO kh_role_permission(role_id, permission_id)
        SELECT r.id, p.id
        FROM kh_role r
        CROSS JOIN kh_permission p
        WHERE r.code = 'platform_admin'
        ON CONFLICT DO NOTHING;
      END $$;
    `);
  }

  async down(): Promise<void> {
    // Deliberately irreversible: personalized administrator identifiers must not return.
  }
}
