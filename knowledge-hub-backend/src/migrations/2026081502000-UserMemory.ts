import { MigrationInterface, QueryRunner } from 'typeorm';

export class UserMemory2026081502000 implements MigrationInterface {
  name = 'UserMemory2026081502000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_user_memory (
        id UUID PRIMARY KEY,
        user_id VARCHAR,
        memory_type VARCHAR NOT NULL DEFAULT 'fact',
        content TEXT NOT NULL,
        summary VARCHAR(500),
        keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
        importance NUMERIC(4, 3) NOT NULL DEFAULT 0.5,
        confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.5,
        source VARCHAR NOT NULL DEFAULT 'chat',
        source_session_id VARCHAR,
        source_message_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        occurred_at TIMESTAMP,
        last_accessed_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        deleted BOOLEAN NOT NULL DEFAULT false
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_user_memory_user_updated
      ON kh_user_memory (user_id, deleted, updated_at DESC)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_user_memory_user_type
      ON kh_user_memory (user_id, memory_type, deleted)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_user_memory');
  }
}
