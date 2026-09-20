import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为每条评估用例记录最近成功同步的内容版本，供前端显示精确同步状态。 */
export class EvaluationCaseSyncState2026081902000 implements MigrationInterface {
  name = 'EvaluationCaseSyncState2026081902000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_evaluation_case
      ADD COLUMN IF NOT EXISTS last_synced_hash VARCHAR(64)
    `);

    // 兼容已存在且整个实验已同步完成的用例：它们的当前内容即可视为远端快照。
    await queryRunner.query(`
      UPDATE kh_evaluation_case AS item
      SET last_synced_hash = item.content_hash
      FROM kh_evaluation_experiment AS experiment
      WHERE item.experiment_id = experiment.id
        AND item.langfuse_item_id IS NOT NULL
        AND experiment.sync_status = 'synced'
        AND experiment.synced_revision = experiment.revision
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE kh_evaluation_case
      DROP COLUMN IF EXISTS last_synced_hash
    `);
  }
}
