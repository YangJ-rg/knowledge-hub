import { MigrationInterface, QueryRunner } from 'typeorm';

/** 让已执行过代码问答首版迁移的环境也能安全升级到 Git 导入能力。 */
export class GitRepositoryImport2026082102000 implements MigrationInterface {
  name = 'GitRepositoryImport2026082102000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS remote_url TEXT',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS remote_url',
    );
  }
}
