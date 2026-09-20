import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveLegacyViewerRole2026090307000 implements MigrationInterface {
  name = 'RemoveLegacyViewerRole2026090307000';

  async up(queryRunner: QueryRunner): Promise<void> {
    // viewer 已被 default_user 替代，不再保留旧角色或旧授权关联。
    await queryRunner.query(`
      DELETE FROM kh_user_role
      WHERE role_id IN (SELECT id FROM kh_role WHERE code = 'viewer')
    `);
    await queryRunner.query(`DELETE FROM kh_role WHERE code = 'viewer'`);
  }

  async down(): Promise<void> {
    // 不恢复已废弃的 viewer 角色，避免重新引入旧兼容语义。
  }
}
