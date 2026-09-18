import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  DocumentContent,
  DocumentContentSchema,
} from '../document/schemas/document-content.schema';
import { ChunkingService } from './chunking.service';
import { DocumentBuildStatusService } from './document-build-status.service';
import { DocumentBuildService } from './document-build.service';
import { EmbeddingService } from './embedding.service';
import { PipelineOrchestrator } from './pipeline.orchestrator';
import { PipelineSearchController } from './pipeline-search.controller';
import { PipelineSearchService } from './pipeline-search.service';
import { SearchIndexService } from './search-index.service';
import { VectorIndexService } from './vector-index.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: DocumentContent.name, schema: DocumentContentSchema },
    ]),
  ],
  controllers: [PipelineSearchController],
  providers: [
    ChunkingService,
    DocumentBuildStatusService,
    DocumentBuildService,
    EmbeddingService,
    VectorIndexService,
    SearchIndexService,
    PipelineSearchService,
    PipelineOrchestrator,
  ],
  exports: [
    ChunkingService,
    DocumentBuildStatusService,
    DocumentBuildService,
    EmbeddingService,
    PipelineOrchestrator,
    VectorIndexService,
    SearchIndexService,
    PipelineSearchService,
  ],
})
export class PipelineModule {}
