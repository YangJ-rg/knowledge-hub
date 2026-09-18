import { MigrationInterface, QueryRunner } from 'typeorm';

export class DocumentUploadTask2026081703000 implements MigrationInterface {
  name = 'DocumentUploadTask2026081703000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_document_upload_task (
        id UUID PRIMARY KEY,
        user_id VARCHAR NOT NULL,
        file_name VARCHAR(500) NOT NULL,
        file_size INT NOT NULL,
        content_type VARCHAR,
        status VARCHAR NOT NULL,
        progress SMALLINT NOT NULL DEFAULT 0,
        document_id BIGINT,
        error_message TEXT,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_upload_task_user_created
      ON kh_document_upload_task (user_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_upload_task_status_updated
      ON kh_document_upload_task (status, updated_at)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_document_upload_task');
  }
}
