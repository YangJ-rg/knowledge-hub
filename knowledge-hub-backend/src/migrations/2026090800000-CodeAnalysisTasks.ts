import { MigrationInterface, QueryRunner } from 'typeorm';

/** 持久化常驻 Codex Worker 的全仓库分析任务和结构化结果。 */
export class CodeAnalysisTasks2026090800000 implements MigrationInterface {
  name = 'CodeAnalysisTasks2026090800000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_code_analysis_task (
        id UUID PRIMARY KEY,
        repository_id UUID NOT NULL REFERENCES kh_code_repository(id) ON DELETE CASCADE,
        requested_by VARCHAR(120),
        instruction VARCHAR(200),
        status VARCHAR(24) NOT NULL DEFAULT 'pending',
        progress INT NOT NULL DEFAULT 0,
        stage VARCHAR(120),
        result JSONB,
        error TEXT,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT kh_code_analysis_task_status_check
          CHECK (status IN ('pending', 'running', 'succeeded', 'failed'))
      )
    `);
    await queryRunner.query(
      'ALTER TABLE kh_code_analysis_task ADD COLUMN IF NOT EXISTS instruction VARCHAR(200)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_analysis_task_repository_created ON kh_code_analysis_task(repository_id, created_at DESC)',
    );
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS idx_kh_code_analysis_task_status_created ON kh_code_analysis_task(status, created_at ASC)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_code_analysis_task_status_created',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_kh_code_analysis_task_repository_created',
    );
    await queryRunner.query('DROP TABLE IF EXISTS kh_code_analysis_task');
  }
}
