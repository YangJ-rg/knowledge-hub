import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为代码库补充所有权和可见性，支持“我的代码库 / 公共代码库”分栏。 */
export class CodeRepositoryVisibility2026090300000 implements MigrationInterface {
  name = 'CodeRepositoryVisibility2026090300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS created_by VARCHAR(120)',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT FALSE',
    );
    // 旧版本代码库没有归属人，为避免升级后突然对已有用户不可见，按历史行为视为公共代码库。
    await queryRunner.query(
      'UPDATE kh_code_repository SET is_public = TRUE WHERE created_by IS NULL AND is_public = FALSE',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_repository_created_by ON kh_code_repository (created_by)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_repository_public ON kh_code_repository (is_public)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_code_repository_public',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_code_repository_created_by',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS is_public',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS created_by',
    );
  }
}
