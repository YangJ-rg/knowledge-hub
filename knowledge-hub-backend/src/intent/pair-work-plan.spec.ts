import { pairWorkPlan } from './pair-work-plan';
import { isStandaloneLookup } from '../retrieval/utils/named-entity-lookup';
import { MultiIntentParserService } from './multi-intent-parser.service';

describe('双人工作查询', () => {
  it.each([
    '唐帅和杨家的工作内容是啥？',
    '唐帅和杨家是干啥的？',
    '请问唐帅与杨家分别负责什么',
    '唐帅、杨家的岗位职责分别是什么',
  ])('%s', (query) => {
    const plan = pairWorkPlan(query)!;
    expect(plan.tasks.map((t) => t.sourceText)).toEqual(['唐帅', '杨家']);
    expect(plan.tasks.map((t) => t.input.text)).toEqual([
      '唐帅做什么工作',
      '杨家做什么工作',
    ]);
    for (const task of plan.tasks) {
      expect(task.dependsOn).toEqual([]);
      expect(task.parameters).toEqual({ scope: 'document' });
      expect(isStandaloneLookup(task.input.text!)).toBe(true);
    }
  });

  it.each([
    '唐帅和他的工作内容是啥？',
    '唐帅和杨家的工作内容是啥？再翻译',
    '产品和运营分别负责什么',
    '唐帅和唐帅分别负责什么',
    '张三和李四和王五负责什么',
    '对比唐帅和杨家的工作职责有哪些',
    '唐帅和杨家是同事吗',
  ])('保留原流程 %s', (query) => {
    expect(pairWorkPlan(query)).toBeNull();
  });

  it('respects disabled multi-intent parsing', () => {
    const parser = new MultiIntentParserService({
      get: () => 'false',
    } as never);
    expect(parser.directPlan('唐帅和杨家的工作内容是啥？')).toBeNull();
  });
});

it('accelerates explicit single-person questions only', () => {
  expect(isStandaloneLookup('张三就职于哪个公司？')).toBe(true);
  expect(isStandaloneLookup('张三的工作内容是什么？')).toBe(true);
  expect(isStandaloneLookup('他就职于哪个公司？')).toBe(false);
  expect(isStandaloneLookup('张三就职于哪个公司？再翻译成英文')).toBe(false);
});
