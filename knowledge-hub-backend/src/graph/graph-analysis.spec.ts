import { analyze, period, type Fact } from './graph-analysis';
import { profileFacts } from './profile-facts';
const first = {
  leftKey: 'a',
  left: '张三',
  right: '示例公司',
  rightKey: 'org',
  doc: '1',
  start: 2020,
  end: 2023,
} as Fact;
const second = {
  ...first,
  leftKey: 'b',
  left: '李四',
  doc: '2',
  start: 2022,
  end: 2024,
};
describe('graph analysis', () => {
  it('joins two documents through a shared entity and checks both endpoints', () => {
    const result = analyze([first, second], '张三和李四有何关系');
    expect(result.paths[0]).toMatchObject({
      via: '示例公司',
      time: '年份重叠',
      edges: [first, second],
    });
    expect(result.communities[0]).toHaveLength(3);
    expect(analyze([first, second], '张三和王五').paths).toHaveLength(0);
  });
  it('keeps disambiguated endpoints separate and excludes rejected edges', () => {
    expect(
      analyze([first, { ...second, rightKey: 'other' }]).communities,
    ).toHaveLength(2);
    expect(
      analyze([first, { ...second, status: 'rejected' }]).paths,
    ).toHaveLength(0);
  });
  it('separates missing and nonoverlapping years', () => {
    expect(analyze([first, { ...second, start: 2024 }]).paths[0].time).toBe(
      '年份不重叠',
    );
    expect(analyze([first, { ...second, start: null }]).paths[0].time).toBe(
      '时间未知',
    );
    expect(period('2023年至今')).toEqual({ start: 2023, end: null });
    expect(period('2024-2020')).toEqual({});
    expect(
      profileFacts('2020年至2023年，张三任职于示例公司。')[0],
    ).toMatchObject({ left: '张三', right: '示例公司' });
  });
});
