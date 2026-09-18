import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthUsers2026090102000 implements MigrationInterface {
  name = 'AuthUsers2026090102000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS kh_user (
        id VARCHAR(64) PRIMARY KEY,
        username VARCHAR(64) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        display_name VARCHAR(100) NOT NULL,
        email VARCHAR(255),
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        token_version INT NOT NULL DEFAULT 1,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CHECK (status IN ('active', 'disabled'))
      )
    `);
    await queryRunner.query(
      `ALTER TABLE kh_user ADD COLUMN IF NOT EXISTS email VARCHAR(255)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_kh_user_email ON kh_user(email) WHERE email IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_kh_user_status ON kh_user(status)`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS kh_user`);
  }
}
