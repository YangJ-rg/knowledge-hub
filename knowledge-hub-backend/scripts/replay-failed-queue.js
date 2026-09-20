#!/usr/bin/env node
const amqp = require('amqplib');
const { rabbitmqUrl } = require('./env');

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg.startsWith('--')) {
    const [key, inlineValue] = arg.slice(2).split('=');
    const value = inlineValue ?? process.argv[i + 1];
    args.set(
      key,
      value === undefined || value.startsWith?.('--') ? true : value,
    );
    if (inlineValue === undefined && value && !value.startsWith?.('--')) i += 1;
  }
}

const queue = args.get('queue');
const limit = Number(args.get('limit') ?? 10);
const ack = Boolean(args.get('ack'));

if (!queue || typeof queue !== 'string') {
  console.error(
    'Usage: pnpm run mq:replay-failed -- --queue <failedQueue> [--limit 10] [--ack]',
  );
  process.exit(1);
}

function parseFailedPayload(message) {
  const raw = message.content.toString('utf8');
  const wrapper = JSON.parse(raw);
  const payload =
    typeof wrapper.payload === 'string'
      ? Buffer.from(wrapper.payload, 'utf8')
      : Buffer.from(JSON.stringify(wrapper.payload ?? {}));

  if (!wrapper.originalExchange || !wrapper.originalRoutingKey) {
    throw new Error('failed payload 缺少 originalExchange/originalRoutingKey');
  }

  return {
    wrapper,
    payload,
  };
}

(async () => {
  const connection = await amqp.connect(rabbitmqUrl);
  const channel = await connection.createConfirmChannel();
  let replayed = 0;

  try {
    await channel.assertQueue(queue, { durable: true });

    while (replayed < limit) {
      const message = await channel.get(queue, { noAck: false });
      if (!message) break;

      const { wrapper, payload } = parseFailedPayload(message);
      console.log(
        `[replay] queue=${queue}, originalExchange=${wrapper.originalExchange}, rk=${wrapper.originalRoutingKey}, failedAt=${wrapper.failedAt ?? '-'}, error=${wrapper.error ?? '-'}`,
      );

      channel.publish(
        wrapper.originalExchange,
        wrapper.originalRoutingKey,
        payload,
        {
          contentType: 'application/json',
          persistent: true,
          headers: {
            ...(wrapper.headers ?? {}),
            'x-kh-replayed-from': queue,
            'x-kh-replayed-at': new Date().toISOString(),
          },
        },
      );
      await channel.waitForConfirms();

      if (ack) {
        channel.ack(message);
      } else {
        channel.nack(message, false, true);
        console.log(
          '[dry-run] replay publish confirmed, message requeued. Add --ack to remove it from failed queue.',
        );
        break;
      }

      replayed += 1;
    }

    console.log(`done: replayed=${replayed}, ack=${ack}`);
  } finally {
    await channel.close();
    await connection.close();
  }
})().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
