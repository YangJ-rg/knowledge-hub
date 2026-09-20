import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { CodeGraphSyncService } from './code-graph-sync.service';
import { GraphController } from './graph.controller';
import { GraphSyncService } from './graph-sync.service';
import { GraphViewService } from './graph-view.service';
import { Neo4jService } from './neo4j.service';

@Module({
  imports: [PipelineModule],
  controllers: [GraphController],
  providers: [
    Neo4jService,
    GraphSyncService,
    CodeGraphSyncService,
    GraphViewService,
  ],
  exports: [
    GraphSyncService,
    CodeGraphSyncService,
    GraphViewService,
    Neo4jService,
  ],
})
export class GraphModule {}
