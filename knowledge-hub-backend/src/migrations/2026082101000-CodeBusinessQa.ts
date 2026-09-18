import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为只读代码索引建立仓库、符号和静态调用边三张表。 */
export class CodeBusinessQa2026082101000 implements MigrationInterface {
  name = 'CodeBusinessQa2026082101000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_code_repository (
        id UUID PRIMARY KEY,
        name VARCHAR(160) NOT NULL UNIQUE,
        root_path TEXT NOT NULL,
        remote_url TEXT,
        status VARCHAR NOT NULL DEFAULT 'ready',
        source_revision INT NOT NULL DEFAULT 0,
        commit_sha VARCHAR(64),
        branch_name VARCHAR(160),
        last_synced_at TIMESTAMP,
        sync_started_at TIMESTAMP,
        last_error TEXT,
        symbol_count INT NOT NULL DEFAULT 0,
        file_count INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS remote_url TEXT',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS source_revision INT NOT NULL DEFAULT 0',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS commit_sha VARCHAR(64)',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS branch_name VARCHAR(160)',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS sync_started_at TIMESTAMP',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS file_count INT NOT NULL DEFAULT 0',
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_code_symbol (
        id UUID PRIMARY KEY,
        repository_id UUID NOT NULL REFERENCES kh_code_repository(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        language VARCHAR(20) NOT NULL,
        symbol_kind VARCHAR(40) NOT NULL,
        name VARCHAR(240) NOT NULL,
        qualified_name VARCHAR(400) NOT NULL,
        start_line INT NOT NULL,
        end_line INT NOT NULL,
        signature TEXT NOT NULL,
        content TEXT NOT NULL,
        imports JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_code_relation (
        id UUID PRIMARY KEY,
        repository_id UUID NOT NULL REFERENCES kh_code_repository(id) ON DELETE CASCADE,
        from_symbol_id UUID NOT NULL REFERENCES kh_code_symbol(id) ON DELETE CASCADE,
        to_symbol_id UUID NOT NULL REFERENCES kh_code_symbol(id) ON DELETE CASCADE,
        relation_type VARCHAR NOT NULL DEFAULT 'calls',
        confidence VARCHAR NOT NULL DEFAULT 'inferred'
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_symbol_repository_path ON kh_code_symbol (repository_id, relative_path)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_symbol_repository_name ON kh_code_symbol (repository_id, name)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_relation_from ON kh_code_relation (repository_id, from_symbol_id)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_relation_to ON kh_code_relation (repository_id, to_symbol_id)',
    );
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_code_evidence (
        id UUID PRIMARY KEY,
        qa_record_id UUID NOT NULL REFERENCES kh_qa_record(id) ON DELETE CASCADE,
        repository_id UUID NOT NULL REFERENCES kh_code_repository(id) ON DELETE CASCADE,
        source_revision INT NOT NULL DEFAULT 0,
        commit_sha VARCHAR(64),
        relative_path TEXT NOT NULL,
        language VARCHAR(20) NOT NULL,
        symbol_kind VARCHAR(40) NOT NULL,
        qualified_name VARCHAR(400) NOT NULL,
        start_line INT NOT NULL,
        end_line INT NOT NULL,
        signature TEXT NOT NULL,
        content TEXT NOT NULL,
        score DOUBLE PRECISION NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_evidence_qa ON kh_code_evidence (qa_record_id)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_code_evidence');
    await queryRunner.query('DROP TABLE IF EXISTS kh_code_relation');
    await queryRunner.query('DROP TABLE IF EXISTS kh_code_symbol');
    await queryRunner.query('DROP TABLE IF EXISTS kh_code_repository');
  }
}
