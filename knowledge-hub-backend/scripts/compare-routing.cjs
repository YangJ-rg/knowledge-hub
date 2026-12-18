// Only synthetic questions; do not log provider responses or credentials.
const cases = [
  ['查询假期制度', 'knowledge_query'],
  ['查询假期制度并翻译成英语', 'knowledge_query,translate'],
  ['把“天气很好”翻译成英文', 'translate'],
  ['分别查询蓝星项目、金星项目的负责人', 'knowledge_query,knowledge_query'],
  ['请记住我喜欢简洁的回答', 'memory_update'],
  ['查询订单 A001 的发货状态', 'business_query'],
];
async function test(model, [query, expected]) {
  const start = performance.now();
  const response = await fetch(
    process.env.ANSWER_LLM_BASE_URL.replace(/\/$/, '') + '/chat/completions',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: 'Bearer ' + process.env.ANSWER_LLM_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 60,
        messages: [
          {
            role: 'system',
            content:
              '按顺序拆解所有意图，只输出英文逗号分隔的类型。制度和项目查文档 knowledge_query，订单查业务 business_query，翻译 translate，记忆 memory_update。分别查询每个对象各输出一个类型。',
          },
          { role: 'user', content: query },
        ],
      }),
    },
  );
  if (!response.ok) throw Error('HTTP ' + response.status);
  const value = (await response.json()).choices[0].message.content
    .trim()
    .replace(/\s/g, '');
  return {
    ms: Math.round(performance.now() - start),
    correct: value === expected,
  };
}
(async () => {
  const models = [
    ...new Set([
      process.env.ANSWER_LLM_MODEL,
      process.env.QA_FAST_MODEL || 'qwen-flash',
    ]),
  ];
  for (const model of models) {
    const results = [];
    for (const sample of cases) results.push(await test(model, sample));
    console.log(model, results);
  }
})().catch((error) => {
  console.error(error.cause?.code || error.message);
  process.exitCode = 1;
});
