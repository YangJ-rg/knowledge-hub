import { CodeQueryPlannerService } from './code-query-planner.service';

describe('CodeQueryPlannerService', () => {
  const planner = new CodeQueryPlannerService();

  it('将代码标识计数问题识别为 count 并提取驼峰标识', () => {
    const plan = planner.plan('精选C端页面中有几处涉及outAppPhone？');

    expect(plan.intent).toBe('count');
    expect(plan.countQuery).toBe(true);
    expect(plan.identifiers).toEqual(['outAppPhone']);
    expect(plan.exactIdentifierQuery).toBe(true);
  });

  it('将联系客服点击问题识别为 trace 并生成页面、对象、动作锚点', () => {
    const plan = planner.plan(
      '精选C端页面中的订单详情页的联系客服按钮的点击逻辑是什么？',
    );

    expect(plan.intent).toBe('trace');
    expect(plan.anchors.map((anchor) => anchor.label)).toEqual(
      expect.arrayContaining(['精选/C端', '订单详情', '联系客服', '点击']),
    );
    expect(plan.terms).toEqual(
      expect.arrayContaining(['orderbtntousu', 'handleclick']),
    );
  });
});
