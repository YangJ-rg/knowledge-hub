import { Global, Module } from '@nestjs/common';
import { GraphModule } from '../graph/graph.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { DocumentPipelineConsumer } from './document-pipeline.consumer';
import { DocumentPipelinePublisher } from './document-pipeline.publisher';
import { MqOutboxService } from './mq-outbox.service';
import { RabbitMqService } from './rabbitmq.service';

@Global()
@Module({
  imports: [PipelineModule, GraphModule],
  providers: [
    RabbitMqService,
    MqOutboxService,
    DocumentPipelinePublisher,
    DocumentPipelineConsumer,
  ],
  exports: [RabbitMqService, DocumentPipelinePublisher],
})
export class MqModule {}
