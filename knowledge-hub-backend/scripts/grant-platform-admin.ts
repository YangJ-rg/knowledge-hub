import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import dataSource from '../src/config/typeorm-data-source';

class GrantError extends Error {}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const username = args[0];
  if (
    args.length !== 1 ||
    !/^[a-zA-Z0-9_\u4e00-\u9fa5-]{3,64}$/.test(username)
  ) {
    throw new GrantError(
      'Usage: node dist/scripts/grant-platform-admin.js <registered-username>',
    );
  }

  await dataSource.initialize();
  try {
    const granted = await dataSource.transaction(async (manager) => {
      // Lock before checking status so a concurrent disable cannot race the grant.
      const users: Array<{ id: string; status: string }> = await manager.query(
        'SELECT id, status FROM kh_user WHERE username = $1::varchar LIMIT 2 FOR UPDATE',
        [username],
      );
      if (users.length !== 1 || !users[0].id || users[0].status !== 'active') {
        throw new GrantError('Expected exactly one active registered user');
      }

      const roles: Array<{ id: string; enabled: boolean }> =
        await manager.query(
          "SELECT id, enabled FROM kh_role WHERE code = 'platform_admin' LIMIT 2 FOR SHARE",
        );
      if (roles.length !== 1 || !roles[0].id || !roles[0].enabled) {
        throw new GrantError(
          'Expected one enabled platform_admin role. Check migrations.',
        );
      }

      // Match uq_kh_user_role_scope. Keep an existing valid grant (and its
      // expiry) intact. An expired grant is reactivated and audited once.
      const assignments: Array<{ id: string }> = await manager.query(
        `INSERT INTO kh_user_role(id, user_id, role_id, scope_type)
         VALUES ($1::uuid, $2::varchar, $3::uuid, 'global')
         ON CONFLICT (user_id, role_id, scope_type, COALESCE(scope_id::text, ''))
         DO UPDATE SET expires_at = NULL
         WHERE kh_user_role.expires_at <= NOW()
         RETURNING id`,
        [randomUUID(), users[0].id, roles[0].id],
      );
      if (!assignments.length) return false;

      await manager.query(
        `INSERT INTO kh_rbac_audit_log(
           id, operator_id, action, target_type, target_id, after_data
         ) VALUES (
           $1::uuid, $2::varchar, 'bootstrap_platform_admin', 'user', $2::varchar,
           jsonb_build_object('roleCode', 'platform_admin', 'scopeType', 'global')
         )`,
        [randomUUID(), users[0].id],
      );
      return true;
    });
    console.log(
      granted
        ? 'Platform administrator granted.'
        : 'Platform administrator already granted.',
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof GrantError
      ? error.message
      : 'Grant failed. Check PostgreSQL connectivity, schema and migrations.',
  );
  process.exitCode = 1;
});
