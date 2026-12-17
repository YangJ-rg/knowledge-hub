import { routeIntentPlan } from './multi-intent-parser.service';

const question = '唐帅的同事是不是杨家？';
const task = {
  id: 't1',
  type: 'knowledge_query',
  instruction: '核实同事关系',
  sourceText: '唐帅和杨家是同事吗？',
  input: { text: '唐帅与杨家的关系' },
  parameters: {},
  dependsOn: [],
  includeInFinal: true,
};
const summary = {
  ...task,
  id: 't2',
  type: 'summarize',
  sourceText: '总结结果',
};
const plan = (...tasks: unknown[]) => ({ tasks, outputRequirements: {} });

describe('intent source routing', () => {
  it.each(['knowledge_query', 'general_qa'])(
    'discards paraphrased single %s and uses the normal pipeline',
    (type) => {
      expect(routeIntentPlan(question, plan({ ...task, type }))).toBeNull();
    },
  );
  it('preserves real quotes when only terminal punctuation differs', () => {
    const result = routeIntentPlan(
      '查制度，再总结结果',
      plan({ ...task, sourceText: '查制度？' }, summary),
    );
    expect(result?.tasks[0].sourceText).toBe('查制度');
    expect(result?.clarification).toBeUndefined();
  });
  it('blocks the entire composite plan when a task is invented', () => {
    expect(
      routeIntentPlan(
        question,
        plan({ ...task, sourceText: question }, summary),
      )?.clarification?.relatedTaskIds,
    ).toEqual(['t2']);
  });
  it.each(['business_query', 'memory_update'])(
    'does not relax %s authorization',
    (type) => {
      const parameters =
        type === 'memory_update' ? { scope: 'session', action: 'upsert' } : {};
      expect(
        routeIntentPlan(
          '记住偏好',
          plan({ ...task, type, parameters, sourceText: '记住偏好！' }),
        )?.clarification,
      ).toBeDefined();
      expect(
        routeIntentPlan(
          '记住偏好',
          plan({ ...task, type, parameters, sourceText: '记住偏好' }),
        )?.clarification,
      ).toBeUndefined();
    },
  );
  it('still validates dependency graphs', () => {
    expect(() =>
      routeIntentPlan(question, plan({ ...task, dependsOn: ['t1'] })),
    ).toThrow('任务依赖存在环');
  });
});
