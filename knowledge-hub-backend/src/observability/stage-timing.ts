import { AsyncLocalStorage } from 'node:async_hooks';

export type StageTiming = {
  name: string;
  offsetMs: number;
  durationMs: number;
  round?: number;
  intentCoverage?: Record<string, number | boolean | null>;
  status?: 'completed' | 'failed';
};
import type {
  AgenticToolObservation,
  AgenticToolStep,
} from '../retrieval/agentic/agentic.types';
export type ToolRun = {
  step: AgenticToolStep;
  offsetMs: number;
  durationMs?: number;
  result?: AgenticToolObservation;
  failed?: boolean;
};
export function beginTool(step: AgenticToolStep) {
  const active = scope.getStore();
  if (!active?.tools || active.tools.length >= 120) return;
  const start = Date.now();
  const run: ToolRun = { step, offsetMs: start - active.start };
  active.tools.push(run);
  return (result?: AgenticToolObservation) => {
    run.durationMs = Math.max(0, Date.now() - start);
    run.result = result;
    run.failed = !result || !!result.error;
  };
}
const scope = new AsyncLocalStorage<{
  start: number;
  tools?: ToolRun[];
  stages: StageTiming[];
}>();

export function timedTurn<T>(
  start: number,
  stages: StageTiming[],
  fn: () => T,
  tools?: ToolRun[],
) {
  return scope.run({ start, stages, tools }, fn);
}

export function measureStage<T>(name: string, fn: () => T, round?: number): T {
  const current = scope.getStore();
  if (!current || current.stages.length >= 120) return fn();
  const started = Date.now();
  const stage: StageTiming = {
    name,
    round,
    offsetMs: started - current.start,
    durationMs: 0,
  };
  current.stages.push(stage);
  const finish = (status: 'completed' | 'failed') => {
    stage.status = status;
    stage.durationMs = Math.max(0, Date.now() - started);
  };
  try {
    const result = fn();
    if (result instanceof Promise)
      return result.then(
        (value) => {
          finish('completed');
          return value;
        },
        (error) => {
          finish('failed');
          throw error;
        },
      ) as T;
    finish('completed');
    return result;
  } catch (error) {
    finish('failed');
    throw error;
  }
}

export function startFirstToken() {
  const current = scope.getStore();
  const start = Date.now();
  let recorded = false;
  return () => {
    if (recorded || !current || current.stages.length >= 120) return;
    recorded = true;
    current.stages.push({
      name: 'model.firstToken',
      offsetMs: start - current.start,
      durationMs: Date.now() - start,
    });
  };
}

export function recordIntentCoverage(
  metrics: NonNullable<StageTiming['intentCoverage']>,
) {
  const stage = scope
    .getStore()
    ?.stages.findLast((s) => s.name === 'intent.parse');
  if (stage) stage.intentCoverage = metrics;
}
