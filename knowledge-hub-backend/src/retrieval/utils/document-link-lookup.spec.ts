import { documentLinkLookup } from './document-link-lookup';

it.each([
  '证券从业的官网报名入口是什么？',
  '请问教师资格考试报名网址在哪？',
  '某大学官方网站',
  '计算机等级考试的报名链接',
])('recognizes a static document URL: %s', (query) => {
  expect(documentLinkLookup({ query })?.strategies[0]).toBe('keyword');
});
it.each([
  '帮我生成服务推荐链接',
  '调用 jx_get_link 查询报名入口',
  '它的报名链接是什么？',
  '报名入口在哪？',
  '查一下报名入口',
  '查询订单支付链接',
  '请总结报名步骤和报名网址',
  '帮我查考试报名入口，然后记住它',
  '证券从业的报名流程是什么？',
  '查看最新报名入口',
  '请翻译考试报名网址',
])('does not shortcut other tasks: %s', (query) => {
  expect(documentLinkLookup({ query })).toBeUndefined();
});
it('keeps explicit skill and code routes', () => {
  const query = '某考试报名入口在哪';
  expect(documentLinkLookup({ query, skillId: 'skill' })).toBeUndefined();
  expect(documentLinkLookup({ query, knowledgeScope: 'code' })).toBeUndefined();
});
