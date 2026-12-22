import type { AskDocumentDto } from '../retrieval/dto/ask-document.dto';
import type { IntentBudget, IntentResult, IntentTask } from './intent.types';

/** 每批由持久化计数重建。预留只限制其他任务，实际扣减仍由调用方在工具启动前同步完成。 */
export function retrievalBudgets(
  tasks: IntentTask[],
  results: Record<string, IntentResult>,
  budget: IntentBudget,
  request: Pick<AskDocumentDto, 'mode' | 'knowledgeScope'>,
) {
  const pending = tasks.filter(
    (t) =>
      !results[t.id] &&
      (t.type === 'knowledge_query' ||
        (t.type === 'business_query' && budget.mcpCalls === 0)),
  );
  const documents = pending.filter(
    (t) =>
      t.type === 'knowledge_query' &&
      t.parameters.scope !== 'code' &&
      request.knowledgeScope !== 'code',
  );
  const free = Math.max(0, budget.maxToolCalls - budget.toolCalls);
  const holds = new Map<string, number>();
  // 额度紧张时先保证可执行的前置任务，同等条件按计划顺序。
  const blocked = (task: IntentTask) =>
    task.dependsOn.some((id) => results[id]?.status !== 'succeeded');
  pending.sort((a, b) => Number(blocked(a)) - Number(blocked(b)));
  for (const task of pending.slice(0, free)) holds.set(task.id, 1);
  let extra = free - holds.size;
  const ranked = documents
    .slice()
    .sort((a, b) => Number(complex(b)) - Number(complex(a)));
  function complex(t: IntentTask) {
    return (
      t.type === 'knowledge_query' && t.retrievalPlan?.complexity === 'complex'
    );
  }
  // 足够时保留双路召回。额度紧张时，简单问题共享余量，复杂问题优先获得第二路。
  if (request.mode !== 'graph') {
    const all = extra >= documents.length;
    for (const task of ranked) {
      if (!extra) break;
      if (!all && !complex(task) && request.mode !== 'hybrid') continue;
      holds.set(task.id, 2);
      extra--;
    }
  }
  return (task: IntentTask): RetrievalAllowance => {
    const initial = holds.get(task.id) ?? 0;
    const remaining = () => {
      let available = budget.maxToolCalls - budget.toolCalls;
      for (const [id, count] of holds) if (id !== task.id) available -= count;
      return Math.max(0, available);
    };
    return {
      initial:
        documents.length > 1 && documents.some((doc) => doc.id === task.id)
          ? initial
          : remaining(),
      remaining,
      release: () => {
        holds.delete(task.id);
      },
    };
  };
}

export interface RetrievalAllowance {
  initial: number;
  remaining: () => number;
  release: () => void;
}
