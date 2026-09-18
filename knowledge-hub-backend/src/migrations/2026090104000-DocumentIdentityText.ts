import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 统一文档身份字段类型。
 *
 * 注册用户使用 UUID 作为用户主键，而历史文档表使用 BIGINT 保存作者/操作人。
 * 两种类型混用会导致列表查询将 UUID 绑定到 BIGINT 条件时触发 PostgreSQL 500。
 * 迁移为 VARCHAR 后可同时兼容历史雪花 ID 和新注册用户 UUID。
 */
export class DocumentIdentityText2026090104000 implements MigrationInterface {
  name = 'DocumentIdentityText2026090104000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['author_id', 'create_by', 'update_by']) {
      await queryRunner.query(`
        ALTER TABLE kh_document
        ALTER COLUMN ${column} TYPE VARCHAR(64)
        USING ${column}::text
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of ['author_id', 'create_by', 'update_by']) {
      await queryRunner.query(`
        ALTER TABLE kh_document
        ALTER COLUMN ${column} TYPE BIGINT
        USING NULLIF(${column}, '')::bigint
      `);
    }
  }
}
