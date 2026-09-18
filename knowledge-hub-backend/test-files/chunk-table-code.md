# RabbitMQ 消费兜底逻辑

RabbitMQ 消费者在处理消息时，需要保证消息不会因为单次异常而直接丢失。
本项目通过 ack、nack、重试队列、死信队列等机制完成兜底。

## 消息确认策略

| 场景 | 操作 | 说明 |
| --- | --- | --- |
| 处理成功 | ack | 确认消息已消费，RabbitMQ 可以删除消息 |
| 临时失败 | nack + retry | 拒绝当前消息，并进入延迟重试流程 |
| 超过重试次数 | send failed queue | 写入失败队列，等待人工排查 |
| 参数非法 | ack + log | 不再重试，避免无效消息反复消费 |

## 消费者示例代码

```ts
async function consumeMessage(msg: ConsumeMessage) {
  try {
    const payload = JSON.parse(msg.content.toString());

    await reindexDocument(payload.documentId);

    channel.ack(msg);
  } catch (error) {
    const retryCount = Number(msg.properties.headers?.['x-retry-count'] ?? 0);

    if (retryCount >= 3) {
      await publishToFailedQueue(msg, error);
      channel.ack(msg);
      return;
    }

    await publishToRetryQueue(msg, retryCount + 1);
    channel.ack(msg);
  }
}