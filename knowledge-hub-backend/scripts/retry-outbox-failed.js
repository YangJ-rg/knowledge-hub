#!/usr/bin/env node
const { Client } = require('pg');
const { postgres } = require('./env');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const [key, inlineValue] = arg.slice(2).split('=');
  const value = inlineValue ?? process.argv[i + 1];
  args.set(key, value === undefined || value.startsWith?.('--') ? true : value);
  if (inlineValue === undefined && value && !value.startsWith?.('--')) i += 1;
}

const id = args.get('id');
const limit = Math.max(Number(args.get('limit') ?? 50), 1);
const dryRun = Boolean(args.get('dry-run'));

const client = new Client(postgres);

(async () => {
  await client.connect();

  const selectParams = [];
  const where = ['status = 2'];
  if (id) {
    selectParams.push(id);
    where.push(`id = $${selectParams.length}`);
  }
  selectParams.push(limit);

  const select = await client.query(
    `
    SELECT id, exchange, routing_key, context, attempts, last_error, created_at
    FROM kh_mq_outbox
    WHERE ${where.join(' AND ')}
    ORDER BY created_at ASC
    LIMIT $${selectParams.length}
    `,
    selectParams,
  );

  if (!select.rows.length) {
    console.log('no failed outbox rows found');
    return;
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        count: select.rows.length,
        rows: select.rows,
      },
      null,
      2,
    ),
  );

  if (dryRun) return;

  const ids = select.rows.map((row) => row.id);
  const update = await client.query(
    `
    UPDATE kh_mq_outbox
    SET status = 0,
        attempts = 0,
        next_retry_at = NOW(),
        last_error = NULL,
        sent_at = NULL,
        updated_at = NOW()
    WHERE id = ANY($1::uuid[])
    `,
    [ids],
  );

  console.log(`reset failed outbox rows: ${update.rowCount}`);
})()
  .catch((error) => {
    console.error(error?.stack || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await client.end().catch(() => undefined);
  });
