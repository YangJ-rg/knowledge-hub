import { MigrationInterface, QueryRunner } from 'typeorm';

/** Public builds only. Already migrated databases skip this name unchanged. */
export class GenericPlatformAdmin2026092000000 implements MigrationInterface {
  name = 'GenericPlatformAdmin2026092000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // TypeORM runs pending migrations in one transaction. The initial SQL only
    // creates document/outbox tables. Require new RBAC composite types as well
    // as new history rows: an old schema can have an empty migrations table.
    const [state] = await queryRunner.query(`
      SELECT
        NOT EXISTS (SELECT 1 FROM migrations WHERE xmin <> pg_current_xact_id()::xid)
        AND EXISTS (SELECT 1 FROM migrations WHERE name = 'RbacSchema2026090100000')
        AND (
          SELECT count(*) = 5 FROM pg_catalog.pg_type
          WHERE typrelid IN (
            'kh_role'::regclass, 'kh_user'::regclass, 'kh_permission'::regclass,
            'kh_role_permission'::regclass, 'kh_user_role'::regclass
          ) AND xmin = pg_current_xact_id()::xid
        )
        AND NOT EXISTS (SELECT 1 FROM kh_user)
        AND NOT EXISTS (SELECT 1 FROM kh_user_role)
        AND NOT EXISTS (SELECT 1 FROM kh_document)
        AND NOT EXISTS (SELECT 1 FROM kh_mq_outbox)
        AND NOT EXISTS (SELECT 1 FROM kh_document_build_status)
        AND EXISTS (
          SELECT 1 FROM kh_role
          WHERE code = 'platform_admin' AND enabled AND is_system
            AND id = '10000000-0000-0000-0000-000000000099'::uuid
        ) AS fresh
    `);
    if (!queryRunner.isTransactionActive || state?.fresh !== true) {
      throw new Error(
        'Cannot verify a fresh installation. Complete migrations with the trusted original release before using the public image.',
      );
    }

    await queryRunner.query(`
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id FROM kh_role r CROSS JOIN kh_permission p
      WHERE r.code = 'platform_admin'
      ON CONFLICT DO NOTHING
    `);
  }

  async down(): Promise<void> {
    // The original migration is irreversible.
  }
}
