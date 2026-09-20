import { Module } from '@nestjs/common';
import { GraphModule } from '../graph/graph.module';
import { CodeController } from './code.controller';
import { CodeRepositoryService } from './code-repository.service';
import { CodeGlossaryService } from './code-glossary.service';
import { CodeStaticParserService } from './code-static-parser.service';
import { CodeRepositoryAnalyzerService } from './code-repository-analyzer.service';
import { CodeSyncService } from './code-sync.service';
import { CodeQueryPlannerService } from './code-query-planner.service';
import { CodeEvidenceOperatorService } from './code-evidence-operator.service';
import { CodeRetrievalService } from './code-retrieval.service';
import { CodeDirectAnswerService } from './code-direct-answer.service';
import { RbacModule } from '../rbac/rbac.module';
import { CodeAnalysisWorkerService } from './code-analysis-worker.service';

@Module({
  imports: [GraphModule, RbacModule],
  controllers: [CodeController],
  providers: [
    CodeRepositoryService,
    CodeSyncService,
    CodeStaticParserService,
    CodeRepositoryAnalyzerService,
    CodeGlossaryService,
    CodeQueryPlannerService,
    CodeEvidenceOperatorService,
    CodeRetrievalService,
    CodeDirectAnswerService,
    CodeAnalysisWorkerService,
  ],
  exports: [
    CodeRepositoryService,
    CodeSyncService,
    CodeStaticParserService,
    CodeRepositoryAnalyzerService,
    CodeGlossaryService,
    CodeQueryPlannerService,
    CodeEvidenceOperatorService,
    CodeRetrievalService,
    CodeDirectAnswerService,
    CodeAnalysisWorkerService,
  ],
})
export class CodeModule {}
