import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import dataSource from '../src/config/typeorm-data-source';

async function main() {
  const username = process.argv[2]?.trim();
  if (!username || username.length > 64) {
    throw new Error(
      'Usage: pnpm run rbac:grant-admin -- <registered-username>',
    );
  }

  await dataSource.initialize();
  try {
    await dataSource.transaction(async (manager) => {
      const users: Array<{ id: string }> = await manager.query(
        'SELECT id FROM kh_user WHERE username = $1 AND status = $2 LIMIT 1',
        [username, 'active'],
      );
      if (!users[0]?.id) throw new Error('Active registered user not found');

      const roles: Array<{ id: string }> = await manager.query(
        "SELECT id FROM kh_role WHERE code = 'platform_admin' AND enabled = true LIMIT 1",
      );
      if (!roles[0]?.id) {
        throw new Error('platform_admin role not found; run migrations first');
      }

      const assignments: Array<{ id: string }> = await manager.query(
        `INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
         SELECT $1::uuid, $2, $3::uuid, 'global'
         WHERE NOT EXISTS (
           SELECT 1 FROM kh_user_role
           WHERE user_id = $2 AND role_id = $3::uuid
             AND scope_type = 'global' AND scope_id IS NULL
         )
         RETURNING id`,
        [randomUUID(), users[0].id, roles[0].id],
      );
      if (assignments[0]?.id) {
        await manager.query(
          `INSERT INTO kh_rbac_audit_log(
             id, operator_id, action, target_type, target_id, after_data
           ) VALUES (
             $1::uuid, $2, 'bootstrap_platform_admin', 'user', $2,
             jsonb_build_object('roleCode', 'platform_admin', 'scopeType', 'global')
           )`,
          [randomUUID(), users[0].id],
        );
      }
    });
    console.log(
      `Platform administrator granted to registered user: ${username}`,
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    `Grant platform administrator failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
