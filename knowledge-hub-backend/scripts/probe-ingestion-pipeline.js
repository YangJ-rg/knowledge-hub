#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const amqp = require('amqplib');
const neo4j = require('neo4j-driver');
const { Client: PgClient } = require('pg');
const {
  apiBaseUrl,
  elasticsearchNode: esNode,
  neo4j: neo4jConfig,
  rabbitmqUrl,
  postgres,
} = require('./env');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const [key, inlineValue] = arg.slice(2).split('=');
  const value = inlineValue ?? process.argv[i + 1];
  args.set(key, value === undefined || value.startsWith?.('--') ? true : value);
  if (inlineValue === undefined && value && !value.startsWith?.('--')) i += 1;
}

const failedQueues = [
  'kh.rag.reindex.failed.queue',
  'kh.search.index.failed.queue',
  'kh.kg.extract.failed.queue',
];
const pg = new PgClient(postgres);

async function uploadAndPublish(filePath) {
  const buffer = fs.readFileSync(filePath);
  const form = new FormData();
  form.append(
    'file',
    new Blob([new Uint8Array(buffer)]),
    path.basename(filePath),
  );

  const uploadResponse = await fetch(`${apiBaseUrl}/documents/upload/parse`, {
    method: 'POST',
    body: form,
  });
  if (!uploadResponse.ok) {
    throw new Error(
      `upload failed: ${uploadResponse.status} ${await uploadResponse.text()}`,
    );
  }

  const upload = await uploadResponse.json();
  const documentId = upload.documentId;
  const publishResponse = await fetch(
    `${apiBaseUrl}/documents/${documentId}/publish`,
    {
      method: 'PUT',
    },
  );
  if (!publishResponse.ok) {
    throw new Error(
      `publish failed: ${publishResponse.status} ${await publishResponse.text()}`,
    );
  }

  const published = await publishResponse.json().catch(() => ({}));

  return {
    documentId,
    pipelineRunId: published.pipelineRunId ?? null,
  };
}

async function esCount(index, body) {
  const response = await fetch(`${esNode}/${index}/_count`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) return { ok: false, error: await response.text() };

  return { ok: true, ...(await response.json()) };
}

async function esSearch(index, body) {
  const response = await fetch(`${esNode}/${index}/_search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) return { ok: false, error: await response.text() };

  return { ok: true, ...(await response.json()) };
}

async function latestBuildStatuses(documentId, pipelineRunId) {
  const params = [documentId];
  const runFilter = pipelineRunId
    ? `AND pipeline_run_id = $${params.push(pipelineRunId)}`
    : '';
  const result = await pg.query(
    `
    SELECT DISTINCT ON (target)
           target,
           action,
           status,
           build_id,
           build_fingerprint,
           content_version,
           chunk_count,
           block_count,
           error_message,
           started_at,
           finished_at
    FROM kh_document_build_status
    WHERE document_id = $1
      AND action = 'index'
      AND target IN ('search', 'rag', 'kg')
      ${runFilter}
    ORDER BY target, created_at DESC
    `,
    params,
  );

  return Object.fromEntries(result.rows.map((row) => [row.target, row]));
}

async function waitForBuildStatuses(
  documentId,
  pipelineRunId,
  timeoutMs,
  intervalMs,
) {
  const deadline = Date.now() + timeoutMs;
  const terminal = new Set(['success', 'failed', 'skipped']);
  let latest = {};

  while (Date.now() <= deadline) {
    latest = await latestBuildStatuses(documentId, pipelineRunId);
    const statuses = ['search', 'rag', 'kg'].map(
      (target) => latest[target]?.status,
    );
    if (statuses.every((status) => terminal.has(status))) return latest;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  return latest;
}

async function rabbitFailedQueueCounts() {
  let connection;
  let channel;
  try {
    connection = await amqp.connect(rabbitmqUrl);
    channel = await connection.createChannel();
    const entries = [];
    for (const queue of failedQueues) {
      const status = await channel.checkQueue(queue);
      entries.push([queue, status.messageCount]);
    }
    return Object.fromEntries(entries);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    await channel?.close().catch(() => undefined);
    await connection?.close().catch(() => undefined);
  }
}

async function neo4jCounts(documentId) {
  const driver = neo4j.driver(
    neo4jConfig.uri,
    neo4j.auth.basic(neo4jConfig.user, neo4jConfig.password),
  );
  const session = driver.session({ database: neo4jConfig.database });
  try {
    const result = await session.run(
      `
      MATCH (d:Document {id: $documentId})
      OPTIONAL MATCH (p:Page {documentId: $documentId})
      OPTIONAL MATCH (b:Block {documentId: $documentId})
      OPTIONAL MATCH (a:Asset {documentId: $documentId})
      OPTIONAL MATCH (c:Chunk {documentId: $documentId})
      OPTIONAL MATCH (e:Entity {documentId: $documentId})
      OPTIONAL MATCH (r:Relation {documentId: $documentId})
      RETURN count(DISTINCT d) AS documents,
             count(DISTINCT p) AS pages,
             count(DISTINCT b) AS blocks,
             count(DISTINCT a) AS assets,
             count(DISTINCT c) AS chunks,
             count(DISTINCT e) AS entities,
             count(DISTINCT r) AS relations,
             collect(DISTINCT d.buildFingerprint) AS buildFingerprints
      `,
      { documentId },
    );
    const row = result.records[0];

    const counts = Object.fromEntries(
      [
        'documents',
        'pages',
        'blocks',
        'assets',
        'chunks',
        'entities',
        'relations',
      ].map((key) => [key, row.get(key).toNumber()]),
    );

    return {
      ...counts,
      buildFingerprints: row.get('buildFingerprints').filter(Boolean),
    };
  } finally {
    await session.close();
    await driver.close();
  }
}

(async () => {
  const file = args.get('file');
  let documentId = args.get('documentId');
  let pipelineRunId = args.get('pipelineRunId');
  const waitMs = Number(args.get('waitMs') ?? 5000);
  const timeoutMs = Number(args.get('timeoutMs') ?? 60000);
  const intervalMs = Number(args.get('intervalMs') ?? 2000);
  const strictFailedQueues = Boolean(args.get('strictFailedQueues'));

  await pg.connect();

  if (file) {
    const published = await uploadAndPublish(file);
    documentId = published.documentId;
    pipelineRunId = published.pipelineRunId ?? pipelineRunId;
    console.log(
      `[probe] uploaded and published documentId=${documentId}, pipelineRunId=${pipelineRunId ?? '-'}`,
    );
  }

  if (!documentId) {
    throw new Error(
      'Usage: pnpm run ingestion:probe -- --documentId <id> OR --file <path>',
    );
  }

  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  const buildStatuses = await waitForBuildStatuses(
    documentId,
    pipelineRunId,
    timeoutMs,
    intervalMs,
  );
  const [
    searchDoc,
    searchDocHit,
    ragChunks,
    ragChunkHit,
    graph,
    failedQueueCounts,
  ] = await Promise.all([
    esCount('kh_document', { query: { term: { id: documentId } } }),
    esSearch('kh_document', {
      size: 1,
      query: { term: { id: documentId } },
      _source: ['buildFingerprint', 'buildId', 'contentVersion'],
    }),
    esCount('kh_chunk', { query: { term: { document_id: documentId } } }),
    esSearch('kh_chunk', {
      size: 1,
      query: { term: { document_id: documentId } },
      _source: ['build_fingerprint', 'build_id', 'content_version'],
    }),
    neo4jCounts(documentId),
    rabbitFailedQueueCounts(),
  ]);

  const searchFingerprint = searchDocHit.ok
    ? (searchDocHit.hits?.hits?.[0]?._source?.buildFingerprint ?? null)
    : null;
  const ragFingerprint = ragChunkHit.ok
    ? (ragChunkHit.hits?.hits?.[0]?._source?.build_fingerprint ?? null)
    : null;

  const expected = {
    search: buildStatuses.search?.build_fingerprint ?? null,
    rag: buildStatuses.rag?.build_fingerprint ?? null,
    kg: buildStatuses.kg?.build_fingerprint ?? null,
  };
  const expectedCounts = {
    ragChunks: Number(buildStatuses.rag?.chunk_count ?? 0),
    kgChunks: Number(buildStatuses.kg?.chunk_count ?? 0),
    kgBlocks: Number(buildStatuses.kg?.block_count ?? 0),
  };
  const checks = {
    statusesTerminal: ['search', 'rag', 'kg'].every((target) =>
      ['success', 'failed', 'skipped'].includes(buildStatuses[target]?.status),
    ),
    noFailedStatuses: ['search', 'rag', 'kg'].every(
      (target) => buildStatuses[target]?.status !== 'failed',
    ),
    searchFingerprintMatches:
      buildStatuses.search?.status === 'skipped' ||
      !expected.search ||
      expected.search === searchFingerprint,
    ragFingerprintMatches:
      buildStatuses.rag?.status === 'skipped' ||
      !expected.rag ||
      expected.rag === ragFingerprint,
    ragChunkCountMatches:
      buildStatuses.rag?.status !== 'success' ||
      expectedCounts.ragChunks <= 0 ||
      (ragChunks.ok && ragChunks.count >= expectedCounts.ragChunks),
    kgFingerprintMatches:
      buildStatuses.kg?.status === 'skipped' ||
      !expected.kg ||
      graph.buildFingerprints.includes(expected.kg),
    kgChunkCountMatches:
      buildStatuses.kg?.status !== 'success' ||
      expectedCounts.kgChunks <= 0 ||
      graph.chunks >= expectedCounts.kgChunks,
    kgBlockCountMatches:
      buildStatuses.kg?.status !== 'success' ||
      expectedCounts.kgBlocks <= 0 ||
      graph.blocks >= expectedCounts.kgBlocks,
    failedQueuesEmpty:
      !strictFailedQueues ||
      (!failedQueueCounts.error &&
        Object.values(failedQueueCounts).every((count) => count === 0)),
  };

  console.log(
    JSON.stringify(
      {
        documentId,
        pipelineRunId,
        buildStatuses,
        searchDoc,
        searchFingerprint,
        ragChunks,
        ragFingerprint,
        graph,
        failedQueueCounts,
        strictFailedQueues,
        checks,
      },
      null,
      2,
    ),
  );

  if (!Object.values(checks).every(Boolean)) {
    process.exitCode = 1;
  }
})()
  .catch((error) => {
    console.error(error?.stack || error);
    process.exit(1);
  })
  .finally(async () => {
    await pg.end().catch(() => undefined);
  });
