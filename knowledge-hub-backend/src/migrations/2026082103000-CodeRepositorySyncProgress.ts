import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为代码库后台同步提供可恢复展示的阶段和进度字段。 */
export class CodeRepositorySyncProgress2026082103000 implements MigrationInterface {
  name = 'CodeRepositorySyncProgress2026082103000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS sync_stage VARCHAR(120)',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS sync_progress INT NOT NULL DEFAULT 0',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS sync_total_files INT NOT NULL DEFAULT 0',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS sync_processed_files INT NOT NULL DEFAULT 0',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS sync_processed_files',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS sync_total_files',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS sync_progress',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS sync_stage',
    );
  }
}
