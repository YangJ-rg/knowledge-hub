import { MigrationInterface, QueryRunner } from 'typeorm';

export class ExtendDefaultUserPermissions2026090308000 implements MigrationInterface {
  name = 'ExtendDefaultUserPermissions2026090308000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = ANY($1::varchar[])
      WHERE r.code = 'default_user'
      ON CONFLICT DO NOTHING
    `,
      [['document:module_view', 'docs:view', 'search:module_view']],
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
      DELETE FROM kh_role_permission
      WHERE role_id = (SELECT id FROM kh_role WHERE code = 'default_user')
        AND permission_id IN (SELECT id FROM kh_permission WHERE code = ANY($1::varchar[]))
    `,
      [['document:module_view', 'docs:view', 'search:module_view']],
    );
  }
}
