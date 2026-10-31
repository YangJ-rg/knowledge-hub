import { parentPort, workerData } from 'node:worker_threads';
import { ConfigService } from '@nestjs/config';
import { PIPELINE_CONFIG_NAMESPACE } from '../config/pipeline.config';
import { ChunkingService } from './chunking.service';

// 仅运行纯计算，不启动 Nest 应用、数据库连接或 MQ 消费者。
if (parentPort) {
  const service = new ChunkingService(
    new ConfigService({
      [PIPELINE_CONFIG_NAMESPACE]: workerData.config,
    }),
  );
  void service.chunkParentChild(workerData.params).then(
    (result) => parentPort!.postMessage(result),
    (error) => {
      throw error;
    },
  );
}
