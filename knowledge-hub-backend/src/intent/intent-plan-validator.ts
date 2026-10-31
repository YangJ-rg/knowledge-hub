import { BadRequestException } from '@nestjs/common';
import { planSchema, type IntentPlan } from './intent.types';

/** @description 校验模型任务计划；模型不能提供身份、工具名或可执行脚本。 */
export function validateIntentPlan(value: unknown): IntentPlan {
  const parsed = planSchema.safeParse(value);
  if (!parsed.success) throw new BadRequestException('多意图计划结构不合法');
  const plan = parsed.data;
  const byId = new Map(plan.tasks.map((task) => [task.id, task]));
  if (byId.size !== plan.tasks.length)
    throw new BadRequestException('任务 ID 重复');
  const visiting = new Set<string>();
  const depths = new Map<string, number>();
  const depth = (id: string): number => {
    if (depths.has(id)) return depths.get(id)!;
    if (visiting.has(id)) throw new BadRequestException('任务依赖存在环');
    const task = byId.get(id);
    if (!task) throw new BadRequestException('任务依赖不存在');
    visiting.add(id);
    if (task.input.text && task.input.fromTaskIds?.length)
      throw new BadRequestException('任务输入不能同时包含文本和前置结果引用');
    if (
      (task.input.fromTaskIds ?? []).some(
        (ref) => !task.dependsOn.includes(ref),
      )
    )
      throw new BadRequestException('任务输入必须引用自身依赖');
    if (new Set(task.dependsOn).size !== task.dependsOn.length)
      throw new BadRequestException('任务依赖重复');
    const result = 1 + Math.max(0, ...task.dependsOn.map(depth));
    if (result > 3) throw new BadRequestException('任务依赖深度超过 3');
    visiting.delete(id);
    depths.set(id, result);
    return result;
  };
  plan.tasks.forEach((task) => depth(task.id));
  if (plan.clarification?.relatedTaskIds.some((id) => !byId.has(id)))
    throw new BadRequestException('澄清任务不存在');
  if (
    !plan.tasks.some((task) => task.includeInFinal) &&
    !plan.tasks.every((task) => task.type === 'memory_update')
  )
    throw new BadRequestException('计划缺少最终输出任务');
  // 第一版维持整个用户请求最多一次 MCP 调用，不能在子任务间绕过。
  if (
    plan.tasks.filter((task) => task.type === 'business_query').length > 1 &&
    !plan.clarification
  ) {
    plan.clarification = {
      question:
        '本次包含多个业务查询，请先选择一个查询；完成后可以继续下一项。',
      relatedTaskIds: plan.tasks
        .filter((task) => task.type === 'business_query')
        .map((task) => task.id),
    };
  }
  return plan;
}
