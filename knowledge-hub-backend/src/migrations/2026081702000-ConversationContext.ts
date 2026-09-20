import { MigrationInterface, QueryRunner } from 'typeorm';

export class ConversationContext2026081702000 implements MigrationInterface {
  name = 'ConversationContext2026081702000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_chat_message
      ADD COLUMN IF NOT EXISTS sequence_no INT,
      ADD COLUMN IF NOT EXISTS turn_id UUID
    `);
    await queryRunner.query(`
      WITH ranked AS (
        SELECT
          id,
          ROW_NUMBER() OVER (
            PARTITION BY session_id
            ORDER BY
              created_at ASC,
              CASE role WHEN 'user' THEN 0 ELSE 1 END,
              id ASC
          ) AS sequence_no
        FROM kh_chat_message
      )
      UPDATE kh_chat_message AS message
      SET sequence_no = ranked.sequence_no
      FROM ranked
      WHERE message.id = ranked.id
        AND message.sequence_no IS NULL
    `);
    await queryRunner.query(`
      ALTER TABLE kh_chat_message
      ALTER COLUMN sequence_no SET NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_chat_message_session_sequence
      ON kh_chat_message (session_id, sequence_no)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_chat_context_snapshot (
        id UUID PRIMARY KEY,
        session_id BIGINT NOT NULL REFERENCES kh_chat_session(id) ON DELETE CASCADE,
        version INT NOT NULL,
        summary_text TEXT NOT NULL,
        structured_context JSONB NOT NULL,
        covered_through_sequence INT NOT NULL,
        source_message_count INT NOT NULL,
        source_token_count INT NOT NULL,
        summary_token_count INT NOT NULL,
        model VARCHAR,
        prompt_version INT NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_kh_chat_context_snapshot_session_version
          UNIQUE (session_id, version)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_chat_context_snapshot_session_created
      ON kh_chat_context_snapshot (session_id, created_at DESC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_chat_context_snapshot');
    await queryRunner.query(
      'DROP INDEX IF EXISTS uq_kh_chat_message_session_sequence',
    );
    await queryRunner.query(`
      ALTER TABLE kh_chat_message
      DROP COLUMN IF EXISTS turn_id,
      DROP COLUMN IF EXISTS sequence_no
    `);
  }
}
