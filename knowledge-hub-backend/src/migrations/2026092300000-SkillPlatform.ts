import { MigrationInterface, QueryRunner } from 'typeorm';

export class SkillPlatform2026092300000 implements MigrationInterface {
  name = 'SkillPlatform2026092300000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_skill (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        owner_user_id VARCHAR NOT NULL,
        name VARCHAR(120) NOT NULL,
        slug VARCHAR(80) NOT NULL,
        description TEXT,
        instructions TEXT NOT NULL DEFAULT '',
        document_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        mcp_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
        memory_policy JSONB NOT NULL DEFAULT '{"enabled":false,"read":false,"write":false}'::jsonb,
        output_policy JSONB NOT NULL DEFAULT '{"format":"text","citationsRequired":true}'::jsonb,
        status VARCHAR(16) NOT NULL DEFAULT 'draft',
        visibility VARCHAR(16) NOT NULL DEFAULT 'private',
        allowed_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_kh_skill_owner_slug UNIQUE(owner_user_id, slug),
        CHECK (status IN ('draft', 'published', 'paused')),
        CHECK (visibility IN ('private', 'public', 'restricted'))
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_skill_audit_log (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        skill_id UUID NOT NULL REFERENCES kh_skill(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL,
        action VARCHAR(32) NOT NULL,
        query_preview VARCHAR(160),
        detail JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await queryRunner.query('CREATE INDEX IF NOT EXISTS idx_kh_skill_audit_skill_created ON kh_skill_audit_log(skill_id, created_at DESC)');
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS kh_skill_audit_log');
    await queryRunner.query('DROP TABLE IF EXISTS kh_skill');
  }
}
