const { Client } = require('pg');
const { postgres } = require('./env');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');

async function main() {
  const db = new Client(postgres);
  const file = process.argv[2];
  const days = Number(process.env.AUDIT_ARCHIVE_DAYS || 90);
  if (!Number.isSafeInteger(days) || days < 1) throw Error('归档天数无效');
  await db.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const cutoff = new Date(Date.now() - days * 86400000);
    if (file) {
      if (!file.endsWith('.jsonl.gz')) throw Error('请指定新的 .jsonl.gz 文件');
      await db.query(
        "DECLARE audit_rows NO SCROLL CURSOR FOR SELECT * FROM kh_agent_audit_log WHERE created_at < $1 AND status <> 'started' ORDER BY created_at,id",
        [cutoff],
      );
      async function* rows() {
        for (;;) {
          const page = await db.query('FETCH 100 FROM audit_rows');
          if (!page.rowCount) break;
          for (const row of page.rows) yield JSON.stringify(row) + '\n';
        }
      }
      await pipeline(
        rows(),
        createGzip(),
        createWriteStream(file, { flags: 'wx', mode: 0o600 }),
      );
    } else {
      const rates = JSON.parse(process.env.QA_PRICES_PER_MILLION || '{}');
      const { rows } = await db.query(
        `
        WITH sample AS (
          SELECT model_name,latency_ms,(metadata->>'firstTextMs')::numeric AS first_ms,
            (metadata#>>'{usage,input}')::bigint AS input_tokens,
            (metadata#>>'{usage,output}')::bigint AS output_tokens
          FROM kh_agent_audit_log WHERE request_type='sse_ask' AND status='completed'
            AND created_at >= $1
          ORDER BY created_at DESC LIMIT 10000)
        SELECT model_name,count(*) AS requests,count(first_ms) AS timed,
          percentile_disc(array[0.50,0.95,0.99]) WITHIN GROUP (ORDER BY latency_ms) AS total_ms,
          percentile_disc(array[0.50,0.95,0.99]) WITHIN GROUP (ORDER BY first_ms) AS first_ms,
          count(input_tokens+output_tokens) AS priced_samples,
          sum(input_tokens) FILTER (WHERE output_tokens IS NOT NULL) AS input,
          sum(output_tokens) FILTER (WHERE input_tokens IS NOT NULL) AS output
        FROM sample GROUP BY model_name`,
        [new Date(process.env.QA_REPORT_SINCE || cutoff)],
      );
      for (const row of rows) {
        const rate = rates[row.model_name];
        row.estimatedAnswerCost =
          row.input !== null &&
          Array.isArray(rate) &&
          rate.length === 2 &&
          rate.every((n) => Number.isFinite(n) && n >= 0)
            ? (row.input * rate[0] + row.output * rate[1]) / 1e6
            : null;
      }
      console.log(JSON.stringify(rows, null, 2));
    }
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
