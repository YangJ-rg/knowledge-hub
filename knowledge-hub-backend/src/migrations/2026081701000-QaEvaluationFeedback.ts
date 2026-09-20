import { MigrationInterface, QueryRunner } from 'typeorm';

export class QaEvaluationFeedback2026081701000 implements MigrationInterface {
  name = 'QaEvaluationFeedback2026081701000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_qa_record
        ADD COLUMN IF NOT EXISTS langfuse_trace_id VARCHAR,
        ADD COLUMN IF NOT EXISTS feedback_rating SMALLINT,
        ADD COLUMN IF NOT EXISTS feedback_comment TEXT,
        ADD COLUMN IF NOT EXISTS feedback_created_at TIMESTAMP,
        ADD COLUMN IF NOT EXISTS review_status VARCHAR NOT NULL DEFAULT 'not_required',
        ADD COLUMN IF NOT EXISTS review_comment TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_qa_record_trace
      ON kh_qa_record (langfuse_trace_id)
      WHERE langfuse_trace_id IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_qa_record_review
      ON kh_qa_record (review_status, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS idx_kh_qa_record_review');
    await queryRunner.query('DROP INDEX IF EXISTS idx_kh_qa_record_trace');
    await queryRunner.query(`
      ALTER TABLE kh_qa_record
        DROP COLUMN IF EXISTS reviewed_at,
        DROP COLUMN IF EXISTS review_comment,
        DROP COLUMN IF EXISTS review_status,
        DROP COLUMN IF EXISTS feedback_created_at,
        DROP COLUMN IF EXISTS feedback_comment,
        DROP COLUMN IF EXISTS feedback_rating,
        DROP COLUMN IF EXISTS langfuse_trace_id
    `);
  }
}
