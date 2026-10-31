import { MigrationInterface, QueryRunner } from 'typeorm';

export class MultiIntentRuns2026103001000 implements MigrationInterface {
  name = 'MultiIntentRuns2026103001000';
  /** @description 保存任务计划、归属及恢复索引；LangGraph 检查点由官方 saver 管理。 */
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE kh_intent_run (
      id UUID PRIMARY KEY, user_id VARCHAR NOT NULL, session_id VARCHAR,
      pending_question_id VARCHAR, status VARCHAR NOT NULL, plan JSONB NOT NULL,
      request JSONB NOT NULL, results JSONB NOT NULL DEFAULT '{}', budget JSONB NOT NULL DEFAULT '{}', waiting_request_id VARCHAR,
      error TEXT, created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`);
    await runner.query(
      'CREATE INDEX kh_intent_run_waiting ON kh_intent_run(user_id, waiting_request_id)',
    );
    await runner.query(
      'CREATE UNIQUE INDEX kh_intent_run_question ON kh_intent_run(user_id, session_id, pending_question_id) WHERE pending_question_id IS NOT NULL',
    );
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE kh_intent_run');
  }
}
