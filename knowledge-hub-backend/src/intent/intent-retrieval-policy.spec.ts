import { applyIntentRetrievalPolicy } from './intent-retrieval-policy';
import { isNamedEntityLookup } from '../retrieval/utils/named-entity-lookup';
import type { IntentPlan, IntentTask } from './intent.types';

const task = (id: string, text: string): IntentTask => ({
  id,
  type: 'general_qa',
  sourceText: text,
  instruction: `查询身份：${text}`,
  input: { text },
  dependsOn: [],
  parameters: {},
  includeInFinal: true,
});
const plan = (...tasks: IntentTask[]): IntentPlan => ({
  tasks,
  outputRequirements: {},
  clarification: {
    question: '请明确具体指代的对象',
    relatedTaskIds: tasks.map((task) => task.id),
  },
});

describe('named entity lookup retrieval policy', () => {
  it.each([
    '测试甲是谁？',
    '测试甲是干啥的?',
    '测试乙是哪个公司的？',
    'Alex Chen是谁？',
  ])('recognizes an explicit identity lookup: %s', (query) => {
    expect(isNamedEntityLookup(query)).toBe(true);
  });
  it.each([
    '他是谁？',
    '那个人是谁？',
    '你是谁？',
    '请翻译测试甲是谁？',
    '请记住测试甲是谁？',
  ])('does not override unresolved references or text tasks: %s', (query) => {
    expect(isNamedEntityLookup(query)).toBe(false);
  });
  it('repairs the actual single-person misclassification and removes premature clarification', () => {
    const result = applyIntentRetrievalPolicy(plan(task('t1', '测试甲是谁?')));
    expect(result.tasks[0].type).toBe('knowledge_query');
    expect(result.clarification).toBeUndefined();
  });
  it('routes each independent person lookup to the knowledge base', () => {
    const result = applyIntentRetrievalPolicy(
      plan(task('t1', '测试乙是干啥的?'), task('t2', '测试甲是哪个公司的?')),
    );
    expect(result.tasks.map((task) => task.type)).toEqual([
      'knowledge_query',
      'knowledge_query',
    ]);
    expect(result.clarification).toBeUndefined();
    expect(result.tasks.map((task) => task.input.text)).toEqual([
      '测试乙是干啥的?',
      '测试甲是哪个公司的?',
    ]);
  });
  it('preserves clarification for unresolved pronouns and missing action parameters', () => {
    const p = plan(task('t1', '他是谁？'));
    expect(applyIntentRetrievalPolicy(p).clarification).toEqual(
      p.clarification,
    );
    const memory: IntentTask = {
      ...task('t2', '删除那条记忆'),
      type: 'memory_update',
      parameters: { scope: 'long_term', action: 'delete' },
    };
    expect(
      applyIntentRetrievalPolicy(plan(task('t1', '测试甲是谁？'), memory))
        .clarification,
    ).toBeDefined();
  });
  it('retrieves explicit inputs in the persisted failing plan before asking who the names refer to', () => {
    const t1: IntentTask = {
      ...task('t1', '测试甲是谁?'),
      type: 'knowledge_query',
      input: { text: '测试甲' },
    };
    const t2: IntentTask = {
      ...task('t2', '测试乙在哪家公司干?'),
      type: 'knowledge_query',
      input: { text: '测试乙' },
    };
    expect(
      applyIntentRetrievalPolicy(plan(t1, t2)).clarification,
    ).toBeUndefined();
  });
  it('keeps clarification for empty input and unresolved knowledge references', () => {
    for (const text of ['', '他是谁？', '那个人']) {
      const t: IntentTask = {
        ...task('t1', text || '查询'),
        type: 'knowledge_query',
        input: { text },
      };
      expect(applyIntentRetrievalPolicy(plan(t)).clarification).toBeDefined();
    }
  });
});
