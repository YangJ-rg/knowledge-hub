import { MultiIntentService } from '../intent/multi-intent.service';
import { MultiIntentParserService } from '../intent/multi-intent-parser.service';
import { IntentOrchestratorService } from '../intent/intent-orchestrator.service';
import { Module } from '@nestjs/common';
import { GraphModule } from '../graph/graph.module';
import { MemoryModule } from '../memory/memory.module';
import { ConversationContextModule } from '../conversation-context/conversation-context.module';
import { CodeModule } from '../code/code.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { AgenticJudgeService } from './agentic/agentic-judge.service';
import { AgenticPlannerService } from './agentic/agentic-planner.service';
import { AgenticRetrievalService } from './agentic/agentic-retrieval.service';
import { AgenticToolExecutorService } from './agentic/agentic-tool-executor.service';
import { McpArgumentBinderService } from './agentic/mcp-argument-binder.service';
import { AnswerContextBuilderService } from './answer-context-builder.service';
import { AnswerGenerationService } from './answer-generation.service';
import { CrossEncoderRerankerService } from './cross-encoder-reranker.service';
import { CodeAskService } from '../code/code-ask.service';
import { DocumentAskService } from './document-ask.service';
import { GraphRetrieverService } from './graph-retriever.service';
import { HybridRetrieverService } from './hybrid-retriever.service';
import { QueryIntentService } from './query-intent.service';
import { RetrievalRouterService } from './retrieval-router.service';
import { RetrievalService } from './retrieval.service';
import { RrfRankerService } from './rrf-ranker.service';

@Module({
  /*
   * RetrievalModule 不直接连接 ES/Neo4j，而是复用 PipelineModule / GraphModule 导出的服务。
   * 这样检索模块只负责编排召回和排序，底层索引连接仍由各自模块维护。
   */
  imports: [
    PipelineModule,
    GraphModule,
    MemoryModule,
    ConversationContextModule,
    CodeModule,
  ],
  providers: [
    RetrievalService,
    DocumentAskService,
    MultiIntentService,
    MultiIntentParserService,
    IntentOrchestratorService,
    QueryIntentService,
    RetrievalRouterService,
    HybridRetrieverService,
    GraphRetrieverService,
    RrfRankerService,
    CrossEncoderRerankerService,
    AgenticRetrievalService,
    AgenticPlannerService,
    AgenticToolExecutorService,
    McpArgumentBinderService,
    AgenticJudgeService,
    AnswerContextBuilderService,
    AnswerGenerationService,
    CodeAskService,
  ],
  exports: [
    MultiIntentService,
    RetrievalService,
    DocumentAskService,
    HybridRetrieverService,
    GraphRetrieverService,
    AnswerGenerationService,
  ],
})
export class RetrievalModule {}
