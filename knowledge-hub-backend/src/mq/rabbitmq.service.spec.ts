import { ConfigService } from '@nestjs/config';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import { RabbitMqService } from './rabbitmq.service';

function setup() {
  const service = new RabbitMqService({
    get: () => ({
      enabled: false,
      url: '',
      connectTimeoutMs: 1000,
      retryDelayMs: 1000,
      maxRetries: 3,
    }),
  } as unknown as ConfigService);
  const log = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  (service as any).logger = log;
  let callback: (message: ConsumeMessage | null) => void;
  const channel = {
    prefetch: jest.fn(),
    consume: jest.fn(async (_queue, cb) => {
      callback = cb;
    }),
    ack: jest.fn(),
    nack: jest.fn(),
  };
  const message = {
    properties: { headers: {} },
    fields: { routingKey: 'test' },
    content: Buffer.from('{}'),
  } as ConsumeMessage;
  return {
    service,
    channel,
    message,
    log,
    deliver: () => callback(message),
    bind: () =>
      (service as any).bindConsumers(channel as unknown as ConfirmChannel),
  };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('RabbitMQ consumer connection failures', () => {
  it('does not retry a successful handler when ack fails on a closed channel', async () => {
    const { service, channel, log, bind, deliver } = setup();
    const handler = jest.fn().mockResolvedValue(undefined);
    (service as any).handlers.set('test', handler);
    const retry = jest.spyOn(service as any, 'handleConsumerFailure');
    channel.ack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    await bind();
    deliver();
    await flush();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining('broker 重投'),
    );
  });
  it('contains nack failure after retry publishing fails, instead of rejecting the consumer callback', async () => {
    const { service, channel, message, log } = setup();
    jest
      .spyOn(service as any, 'publishToRetryQueue')
      .mockRejectedValue(new Error('Channel closed'));
    channel.nack.mockImplementation(() => {
      throw new Error('Channel closed');
    });
    await expect(
      (service as any).handleConsumerFailure(
        channel,
        'test',
        message,
        'handler failed',
      ),
    ).resolves.toBeUndefined();
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(message, false, true);
    expect(log.warn).toHaveBeenCalled();
  });
  it('retains the normal publish-before-ack retry path', async () => {
    const { service, channel, message } = setup();
    const order: string[] = [];
    jest
      .spyOn(service as any, 'publishToRetryQueue')
      .mockImplementation(async () => {
        order.push('publish');
      });
    channel.ack.mockImplementation(() => {
      order.push('ack');
    });
    await (service as any).handleConsumerFailure(
      channel,
      'test',
      message,
      'handler failed',
    );
    expect(order).toEqual(['publish', 'ack']);
    expect(channel.nack).not.toHaveBeenCalled();
  });
  it('contains unexpected errors in the final async consumer failure handler', async () => {
    const { service, log, bind, deliver } = setup();
    (service as any).handlers.set('test', async () => {
      throw new Error('business failed');
    });
    jest
      .spyOn(service as any, 'handleConsumerFailure')
      .mockRejectedValue(new Error('unexpected retry error'));
    await bind();
    deliver();
    await flush();
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('消费者异常已隔离'),
    );
  });
});
