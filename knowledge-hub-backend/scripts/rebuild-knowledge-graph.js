#!/usr/bin/env node

const { randomUUID } = require('node:crypto');
const amqp = require('amqplib');
const { Client } = require('pg');
const { postgres, rabbitmqUrl } = require('./env');

const KG_EXTRACT_EXCHANGE = 'kg.extract.exchange';
const KG_RK_BY_IDS = 'kg.extract.by_ids';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (!argument.startsWith('--')) continue;

  const [key, inlineValue] = argument.slice(2).split('=');
  const nextValue = process.argv[index + 1];
  const value =
    inlineValue ??
    (nextValue && !nextValue.startsWith('--') ? nextValue : true);
  args.set(key, value);
  if (inlineValue === undefined && value !== true) index += 1;
}

function usage() {
  console.error(
    'Usage: pnpm run kg:rebuild -- --document-id <id>[,<id>...] | --all-published',
  );
}

function documentIdsFromArgs() {
  const documentId = args.get('document-id');
  const allPublished = args.get('all-published') === true;
  if (Boolean(documentId) === allPublished) {
    usage();
    process.exit(1);
  }

  if (!allPublished) {
    const ids = String(documentId)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (!ids.length || ids.some((id) => !/^\d+$/.test(id))) {
      throw new Error('document-id 必须是一个或多个逗号分隔的数字文档 ID');
    }
    return Promise.resolve(ids);
  }

  const client = new Client(postgres);
  return client
    .connect()
    .then(async () => {
      const result = await client.query(
        'SELECT id FROM kh_document WHERE deleted = false AND status = 1 ORDER BY updated_at DESC',
      );
      return result.rows.map((row) => String(row.id));
    })
    .finally(() => client.end());
}

(async () => {
  const documentIds = await documentIdsFromArgs();
  if (!documentIds.length) {
    console.log('没有已发布文档，无需重建图谱。');
    return;
  }

  const taskId = randomUUID();
  const pipelineRunId = randomUUID();
  const message = {
    taskId,
    pipelineRunId,
    type: 'BY_DOC_IDS',
    documentIds,
  };

  const connection = await amqp.connect(rabbitmqUrl);
  const channel = await connection.createConfirmChannel();
  try {
    await channel.assertExchange(KG_EXTRACT_EXCHANGE, 'topic', {
      durable: true,
    });
    channel.publish(
      KG_EXTRACT_EXCHANGE,
      KG_RK_BY_IDS,
      Buffer.from(JSON.stringify(message)),
      { contentType: 'application/json', persistent: true },
    );
    await channel.waitForConfirms();
    console.log(
      `KG 重建任务已投递：documents=${documentIds.length}, taskId=${taskId}, pipelineRunId=${pipelineRunId}`,
    );
  } finally {
    await channel.close();
    await connection.close();
  }
})().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
