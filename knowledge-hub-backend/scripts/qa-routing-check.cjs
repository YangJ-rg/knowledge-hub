require('ts-node/register/transpile-only');
const {
  isStandaloneLookup,
} = require('../src/retrieval/utils/named-entity-lookup');
const { pairWorkPlan } = require('../src/intent/pair-work-plan');
const cases = [
  ['唐帅是谁？', 1],
  ['杨家的工作职责有哪些？', 1],
  ['唐帅负责哪些工作？', 1],
  ['唐帅和杨家的工作内容分别是什么？', 2],
  ['唐帅与杨家分别负责哪些工作？', 2],
  ['他负责什么？', 0],
  ['唐帅和他的工作内容是什么？', 0],
  ['项目负责人是谁？', 0],
  ['查报销制度并翻译成英文', 0],
  ['调用 jx_get_service_list', 0],
  ['唐帅和杨家是不是同事？', 1],
  ['刚才说的那个人是谁？', 0],
];
let passed = 0;
for (const [query, expected] of cases) {
  const count =
    pairWorkPlan(query)?.tasks.length ?? Number(isStandaloneLookup(query));
  if (count === expected) passed++;
  else console.error({ query, expected, count });
}
console.log({ passed, total: cases.length });
if (passed !== cases.length) process.exitCode = 1;
