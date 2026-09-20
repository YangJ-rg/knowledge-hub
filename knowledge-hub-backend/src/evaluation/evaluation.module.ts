import { Module } from '@nestjs/common';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { EvaluationController } from './evaluation.controller';
import { EvaluationDatasetService } from './evaluation-dataset.service';
import { EvaluationJobService } from './evaluation-job.service';
import { EvaluationJudgeService } from './evaluation-judge.service';
import { EvaluationMetricsService } from './evaluation-metrics.service';
import { EvaluationRunnerService } from './evaluation-runner.service';
import { EvaluationService } from './evaluation.service';

@Module({
  imports: [RetrievalModule],
  controllers: [EvaluationController],
  providers: [
    EvaluationService,
    EvaluationDatasetService,
    EvaluationRunnerService,
    EvaluationMetricsService,
    EvaluationJudgeService,
    EvaluationJobService,
  ],
  exports: [EvaluationService, EvaluationRunnerService],
})
export class EvaluationModule {}
