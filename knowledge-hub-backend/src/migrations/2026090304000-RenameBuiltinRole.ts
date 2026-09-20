import { MigrationInterface, QueryRunner } from 'typeorm';

export class RenameBuiltinRole2026090304000 implements MigrationInterface {
  name = 'RenameBuiltinRole2026090304000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_role SET name = '默认用户', description = '系统唯一内置角色，默认开放基础模块访问权限' WHERE code = 'system_admin'`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE kh_role SET name = '系统管理员', description = NULL WHERE code = 'system_admin'`,
    );
  }
}
