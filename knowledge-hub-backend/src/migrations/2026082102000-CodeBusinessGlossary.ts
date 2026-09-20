import { MigrationInterface, QueryRunner } from 'typeorm';

/** 为代码库增加同步时生成的“业务词 → 代码锚点”词典快照。 */
export class CodeBusinessGlossary2026082102000 implements MigrationInterface {
  name = 'CodeBusinessGlossary2026082102000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS business_glossary JSONB NOT NULL DEFAULT '[]'::jsonb",
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository ADD COLUMN IF NOT EXISTS glossary_updated_at TIMESTAMP',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS glossary_updated_at',
    );
    await queryRunner.query(
      'ALTER TABLE kh_code_repository DROP COLUMN IF EXISTS business_glossary',
    );
  }
}
