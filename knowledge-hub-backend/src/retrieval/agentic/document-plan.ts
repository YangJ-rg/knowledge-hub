import { z } from 'zod';
import type { RetrievalCandidate } from '../types/retrieval.types';

const term = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\r\n]+$/);
export const documentPlanSchema = z
  .object({
    complexity: z.enum(['simple', 'complex']),
    entities: z.array(term).min(1).max(5),
    requiredFacts: z.array(term).min(1).max(5),
    strategies: z
      .array(z.enum(['keyword', 'semantic', 'graph']))
      .min(1)
      .max(3),
  })
  .strict();
export type DocumentPlan = z.infer<typeof documentPlanSchema>;

// 模型只能建议内部召回顺序。检索文本沿用任务输入，不允许提示覆盖用户或文档范围。
export function groundedPlan(
  plan: DocumentPlan | undefined,
  original: string,
  query: string,
) {
  if (
    !plan ||
    !plan.entities.every((e) => original.includes(e) && query.includes(e)) ||
    !plan.requiredFacts.every(
      (f) => original.includes(f) && query.includes(f),
    ) ||
    new Set(plan.strategies).size !== plan.strategies.length
  )
    return undefined;
  return plan;
}

export function initialTools(plan: DocumentPlan) {
  const order = [
    ...new Set([...plan.strategies, 'keyword', 'semantic', 'graph']),
  ];
  return order.map((s) => s + '_search');
}

// 仅接受可核对的单值字段，排除跨主体拼接、矛盾和问句。自由文本仍由 Judge 判定。
export function coverage(plan: DocumentPlan, candidates: RetrievalCandidate[]) {
  const rows = candidates.flatMap((c) =>
    c.content
      .split(/[。；;\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const missing = plan.entities.filter(
    (e) =>
      !candidates.some(
        (c) =>
          c.content.trim() &&
          [c.content, c.documentTitle, c.entityName, c.headingPath].some((v) =>
            v?.includes(e),
          ),
      ),
  );
  if (missing.length) return { missing, direct: false };
  const [entity] = plan.entities;
  const [fact] = plan.requiredFacts;
  const values = new Set<string>();
  if (
    plan.entities.length !== 1 ||
    plan.requiredFacts.length !== 1 ||
    entity === fact
  )
    return { missing, direct: false };
  for (const line of rows) {
    if (!line.includes(entity) || !line.includes(fact)) continue;
    const prefix = line.split(/[：:]/, 1)[0];
    const value = line.slice(prefix.length + 1).trim();
    if (
      ![entity + fact, entity + '的' + fact].includes(prefix.trim()) ||
      !value ||
      /[?？]|暂无|未知|待定|不详|未提供|已失效|原为|曾经|不适用|^[-—/]+$/.test(
        value,
      )
    )
      return { missing, direct: false };
    values.add(value);
  }
  return { missing, direct: values.size === 1 };
}
