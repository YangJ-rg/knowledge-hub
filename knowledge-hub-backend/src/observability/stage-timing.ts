import { AsyncLocalStorage } from 'node:async_hooks';

export type StageTiming = {
  name: string;
  offsetMs: number;
  durationMs: number;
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

export function measureStage<T>(name: string, fn: () => T): T {
  const current = scope.getStore();
  if (!current || current.stages.length >= 120) return fn();
  const started = Date.now();
  const stage = { name, offsetMs: started - current.start, durationMs: 0 };
  current.stages.push(stage);
  const finish = () => {
    stage.durationMs = Math.max(0, Date.now() - started);
  };
  try {
    const result = fn();
    if (result instanceof Promise) return result.finally(finish) as T;
    finish();
    return result;
  } catch (error) {
    finish();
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
