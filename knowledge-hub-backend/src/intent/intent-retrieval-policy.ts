import { isNamedEntityLookup } from '../retrieval/utils/named-entity-lookup';
import type { IntentPlan } from './intent.types';

/** 模型没有检索证据时，不能仅因不知道明确对象是谁就阻断只读查询。 */
export function applyIntentRetrievalPolicy(plan: IntentPlan): IntentPlan {
  const tasks = plan.tasks.map((task) => {
    if (
      task.type !== 'general_qa' ||
      task.input.fromTaskIds?.length ||
      !(
        isNamedEntityLookup(task.sourceText) ||
        isNamedEntityLookup(task.input.text ?? '')
      )
    )
      return task;
    return {
      ...task,
      type: 'knowledge_query' as const,
      parameters: { scope: 'document' as const },
    };
  });
  const clarification = plan.clarification;
  const lookupOnly =
    clarification?.relatedTaskIds.length &&
    clarification.relatedTaskIds.every((id) => {
      const task = tasks.find((task) => task.id === id);
      return (
        task?.type === 'knowledge_query' &&
        !task.input.fromTaskIds?.length &&
        Boolean(task.input.text?.trim()) &&
        !/(?:^|[\s，,。！？?!])(?:他|她|它|他们|她们|它们|这个人|那个人|该人|此人|对方|上述人物)(?:$|[\s的是谁在哪做负责担任，,。！？?!])/.test(
          task.input.text!.trim(),
        )
      );
    });
  const { clarification: _clarification, ...rest } = plan;
  return {
    ...rest,
    tasks,
    ...(!lookupOnly && clarification ? { clarification } : {}),
  };
}
