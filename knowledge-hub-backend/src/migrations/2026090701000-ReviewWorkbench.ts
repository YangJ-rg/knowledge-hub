import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为文档和代码库增加统一审核状态及审核留痕。 */
export class ReviewWorkbench2026090701000 implements MigrationInterface {
  name = 'ReviewWorkbench2026090701000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_document
        ADD COLUMN IF NOT EXISTS review_status VARCHAR(20) NOT NULL DEFAULT 'approved',
        ADD COLUMN IF NOT EXISTS review_comment TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64),
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP
    `);
    await queryRunner.query(`
      ALTER TABLE kh_code_repository
        ADD COLUMN IF NOT EXISTS review_status VARCHAR(20) NOT NULL DEFAULT 'approved',
        ADD COLUMN IF NOT EXISTS review_comment TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64),
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_document_review_status ON kh_document (review_status, updated_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_code_repository_review_status ON kh_code_repository (review_status, updated_at DESC)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_document_review_status',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_code_repository_review_status',
    );
    await queryRunner.query(
      'ALTER TABLE kh_document DROP COLUMN IF EXISTS reviewed_at, DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS review_comment, DROP COLUMN IF EXISTS review_status',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS reviewed_at, DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS review_comment, DROP COLUMN IF EXISTS review_status',
    );
  }
}
