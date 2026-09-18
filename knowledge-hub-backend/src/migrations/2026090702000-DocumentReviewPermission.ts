import { MigrationInterface, QueryRunner } from 'typeorm';

/** 将文档审核从发布权限中拆分，支持按角色独立授权审核工作台。 */
export class DocumentReviewPermission2026090702000 implements MigrationInterface {
  name = 'DocumentReviewPermission2026090702000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
      INSERT INTO kh_permission(id, code, name, resource, action)
      VALUES ('00000000-0000-0000-0000-000000000112', 'document:review', '审核文档', 'document', 'review')
      ON CONFLICT (code) DO NOTHING
      `,
    );

    // 知识库管理员是历史上负责内容治理的角色，升级后继续保留审核能力；
    // 其他角色可在权限配置中心按需勾选该权限。
    await queryRunner.query(
      `
      INSERT INTO kh_role_permission(role_id, permission_id)
      SELECT r.id, p.id
      FROM kh_role r
      JOIN kh_permission p ON p.code = 'document:review' AND p.enabled = true
      WHERE r.code = 'knowledge_admin'
      ON CONFLICT DO NOTHING
      `,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `
      DELETE FROM kh_role_permission
      WHERE permission_id = (SELECT id FROM kh_permission WHERE code = 'document:review')
      `,
    );
    await queryRunner.query(
      `DELETE FROM kh_permission WHERE code = 'document:review'`,
    );
  }
}
