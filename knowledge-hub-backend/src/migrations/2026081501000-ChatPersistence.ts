import { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatPersistence2026081501000 implements MigrationInterface {
  name = 'ChatPersistence2026081501000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_chat_session (
        id BIGINT PRIMARY KEY,
        title VARCHAR NOT NULL,
        user_id VARCHAR,
        last_message TEXT,
        message_count INT NOT NULL DEFAULT 0,
        qa_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        deleted BOOLEAN NOT NULL DEFAULT false
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_chat_session_updated
      ON kh_chat_session (deleted, updated_at DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_chat_message (
        id UUID PRIMARY KEY,
        session_id BIGINT NOT NULL REFERENCES kh_chat_session(id) ON DELETE CASCADE,
        role VARCHAR NOT NULL,
        content TEXT NOT NULL,
        citations JSONB,
        retrieval JSONB,
        metadata JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_chat_message_session_created
      ON kh_chat_message (session_id, created_at ASC)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_qa_record (
        id UUID PRIMARY KEY,
        session_id BIGINT NOT NULL REFERENCES kh_chat_session(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        citations JSONB,
        confidence VARCHAR,
        insufficient_evidence BOOLEAN NOT NULL DEFAULT false,
        retrieval JSONB,
        llm JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_qa_record_session_created
      ON kh_qa_record (session_id, created_at DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_qa_record_created
      ON kh_qa_record (created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_qa_record');
    await queryRunner.query('DROP TABLE IF EXISTS kh_chat_message');
    await queryRunner.query('DROP TABLE IF EXISTS kh_chat_session');
  }
}
