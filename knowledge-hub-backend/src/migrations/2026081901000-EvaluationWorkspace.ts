import { MigrationInterface, QueryRunner } from 'typeorm';

export class EvaluationWorkspace2026081901000 implements MigrationInterface {
  name = 'EvaluationWorkspace2026081901000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_evaluation_experiment (
        id UUID PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        description TEXT,
        status VARCHAR NOT NULL DEFAULT 'draft',
        dataset_name VARCHAR NOT NULL UNIQUE,
        dataset_remote_id VARCHAR,
        revision INT NOT NULL DEFAULT 1,
        synced_revision INT,
        sync_status VARCHAR NOT NULL DEFAULT 'not_synced',
        default_mode VARCHAR NOT NULL DEFAULT 'auto',
        default_top_k INT NOT NULL DEFAULT 5,
        created_by VARCHAR,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_evaluation_case (
        id UUID PRIMARY KEY,
        experiment_id UUID NOT NULL REFERENCES kh_evaluation_experiment(id),
        case_key VARCHAR(160) NOT NULL,
        input JSONB NOT NULL,
        expected_output JSONB NOT NULL,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        langfuse_item_id VARCHAR,
        content_hash VARCHAR(64),
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMP,
        CONSTRAINT uq_kh_evaluation_case_experiment_key UNIQUE (experiment_id, case_key)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_evaluation_dataset_sync (
        id UUID PRIMARY KEY,
        experiment_id UUID NOT NULL REFERENCES kh_evaluation_experiment(id),
        revision INT NOT NULL,
        status VARCHAR NOT NULL DEFAULT 'queued',
        created_count INT NOT NULL DEFAULT 0,
        updated_count INT NOT NULL DEFAULT 0,
        deleted_count INT NOT NULL DEFAULT 0,
        error_message TEXT,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_evaluation_run (
        id UUID PRIMARY KEY,
        experiment_id UUID NOT NULL REFERENCES kh_evaluation_experiment(id),
        source_revision INT NOT NULL,
        status VARCHAR NOT NULL DEFAULT 'queued',
        release_name VARCHAR,
        langfuse_run_name VARCHAR,
        langfuse_run_id VARCHAR,
        langfuse_run_url TEXT,
        judge_model VARCHAR,
        threshold_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
        summary_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
        gate_failures JSONB NOT NULL DEFAULT '[]'::jsonb,
        error_message TEXT,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_evaluation_run_item (
        id UUID PRIMARY KEY,
        run_id UUID NOT NULL REFERENCES kh_evaluation_run(id) ON DELETE CASCADE,
        case_id UUID,
        case_snapshot JSONB NOT NULL,
        actual_output JSONB,
        scores JSONB NOT NULL DEFAULT '[]'::jsonb,
        langfuse_trace_id VARCHAR,
        langfuse_trace_url TEXT,
        status VARCHAR NOT NULL DEFAULT 'succeeded',
        error_message TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_evaluation_experiment_status_updated
      ON kh_evaluation_experiment (status, updated_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_evaluation_case_experiment_enabled
      ON kh_evaluation_case (experiment_id, enabled) WHERE deleted_at IS NULL
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_evaluation_dataset_sync_experiment_created
      ON kh_evaluation_dataset_sync (experiment_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_evaluation_run_experiment_created
      ON kh_evaluation_run (experiment_id, created_at DESC)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_evaluation_run_item_run
      ON kh_evaluation_run_item (run_id, created_at ASC)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_evaluation_run_item');
    await queryRunner.query('DROP TABLE IF EXISTS kh_evaluation_run');
    await queryRunner.query('DROP TABLE IF EXISTS kh_evaluation_dataset_sync');
    await queryRunner.query('DROP TABLE IF EXISTS kh_evaluation_case');
    await queryRunner.query('DROP TABLE IF EXISTS kh_evaluation_experiment');
  }
}
