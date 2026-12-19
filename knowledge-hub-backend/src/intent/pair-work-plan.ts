import { isStandaloneLookup } from '../retrieval/utils/named-entity-lookup';
import { validateIntentPlan } from './intent-plan-validator';
import type { IntentPlan } from './intent.types';

/** 只处理明确点名、同一问题的两人职责查询。两条检索分别绑定各自的人名。 */
export function pairWorkPlan(original: string): IntentPlan | null {
  const match = original
    .trim()
    .match(
      /^(?:请问|我想知道|帮我查一下|查一下)?\s*([\p{Script=Han}]{2,4}?)\s*[和与跟、]\s*([\p{Script=Han}]{2,4}?)\s*(?:分别|各自)?(?:的?(?:工作内容|工作职责|岗位职责)(?:分别|各自)?(?:是啥|是什么|有哪些|有什么)|是(?:干啥|干什么|做啥|做什么)的|做什么工作|负责哪些工作|负责什么)[？?。！!\s]*$/u,
    );
  if (!match) return null;
  const names = match.slice(1);
  if (
    names[0] === names[1] ||
    names.some(
      (name) =>
        /总结|翻译|比较|对比|介绍|讲讲|解释|分析|帮忙|帮我|看看|描述|告诉|分别|各自|以及|岗位|员工|部门|同事|负责人|主管|产品|运营|前端|后端|开发|测试|设计|销售|人事|财务|技术|工作|职责|的|请|查|跟/.test(
          name,
        ) || !isStandaloneLookup(name + '做什么工作'),
    )
  )
    return null;
  return validateIntentPlan({
    tasks: names.map((name, index) => ({
      id: 't' + (index + 1),
      type: 'knowledge_query',
      instruction: name + '的工作内容',
      sourceText: name,
      input: { text: name + '做什么工作' },
      dependsOn: [],
      parameters: { scope: 'document' },
      includeInFinal: true,
    })),
    outputRequirements: { style: 'brief' },
  });
}
