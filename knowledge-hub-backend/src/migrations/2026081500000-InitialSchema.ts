import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema2026081500000 implements MigrationInterface {
  name = 'InitialSchema2026081500000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_document (
        id BIGINT PRIMARY KEY,
        title VARCHAR NOT NULL,
        content_id VARCHAR NOT NULL UNIQUE,
        summary VARCHAR,
        category_id BIGINT,
        team_id BIGINT,
        author_id BIGINT,
        cover_image VARCHAR,
        tags VARCHAR,
        status SMALLINT NOT NULL DEFAULT 0,
        remark VARCHAR,
        view_count INT NOT NULL DEFAULT 0,
        like_count INT NOT NULL DEFAULT 0,
        comment_count INT NOT NULL DEFAULT 0,
        favourite_count INT NOT NULL DEFAULT 0,
        word_count INT NOT NULL DEFAULT 0,
        publish_time TIMESTAMP,
        is_public BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        create_by BIGINT,
        update_by BIGINT,
        deleted BOOLEAN NOT NULL DEFAULT false
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_mq_outbox (
        id UUID PRIMARY KEY,
        exchange VARCHAR NOT NULL,
        routing_key VARCHAR NOT NULL,
        payload JSONB NOT NULL,
        context VARCHAR,
        status SMALLINT NOT NULL DEFAULT 0,
        attempts INT NOT NULL DEFAULT 0,
        next_retry_at TIMESTAMP,
        last_error TEXT,
        sent_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_mq_outbox_due
      ON kh_mq_outbox (status, next_retry_at, created_at)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_document_build_status (
        id UUID PRIMARY KEY,
        document_id VARCHAR NOT NULL,
        target VARCHAR NOT NULL,
        action VARCHAR NOT NULL DEFAULT 'index',
        pipeline_run_id UUID,
        build_id UUID NOT NULL,
        content_version INT,
        build_fingerprint VARCHAR,
        status VARCHAR NOT NULL,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        duration_ms INT,
        chunk_count INT,
        block_count INT,
        retry_count INT,
        error_message TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_doc_target
      ON kh_document_build_status (document_id, target, action, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_fingerprint
      ON kh_document_build_status (document_id, target, action, build_fingerprint, status)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_run
      ON kh_document_build_status (pipeline_run_id, target)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_document_build_status');
    await queryRunner.query('DROP TABLE IF EXISTS kh_mq_outbox');
    await queryRunner.query('DROP TABLE IF EXISTS kh_document');
  }
}
