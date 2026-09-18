import { MigrationInterface, QueryRunner } from 'typeorm';
export class ModelConfig2026090400000 implements MigrationInterface {
  name = 'ModelConfig2026090400000';
  async up(q: QueryRunner) {
    await q.query(
      `CREATE TABLE IF NOT EXISTS kh_model_config (purpose VARCHAR PRIMARY KEY, provider VARCHAR NOT NULL DEFAULT 'openai-compatible', api_key_cipher TEXT, base_url TEXT, model VARCHAR NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE, updated_at TIMESTAMP NOT NULL DEFAULT NOW())`,
    );
  }
  async down(q: QueryRunner) {
    await q.query('DROP TABLE IF EXISTS kh_model_config');
  }
}
