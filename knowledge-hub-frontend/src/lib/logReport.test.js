import { expect, it } from 'vitest';
import { outputMetrics, latencyClass, timingSummary, findTurn } from './logReport';
it('counts overlapping calls once and separates text output from waiting', () => {
  expect(
    timingSummary(
      [
        { offsetMs: 200, durationMs: 300 },
        { offsetMs: 100, durationMs: 200 },
      ],
      { firstTextMs: 600, lastTextMs: 800 },
    ),
  ).toMatchObject({ before: 100, wait: 400, text: 200, gap: 100 });
  expect(timingSummary([], {}).wait).toBeNull();
});
it('uses the audit ID even when two turns have identical questions', () => {
  const messages = [
    { role: 'assistant', turnId: '1', metadata: { auditId: 'a' } },
    { role: 'assistant', turnId: '2', metadata: { auditId: 'b' } },
  ];
  expect(findTurn({ id: 'b' }, messages).answer.turnId).toBe('2');
});
it('matches normalized historical questions without inventing missing tool timings', () => {
  const row = { id: 'r', queryPreview: '问题?', createdAt: '2026-12-18T00:00:00Z', latencyMs: 1200 };
  const messages = [
    { role: 'user', turnId: 't', content: '问题？' },
    { role: 'assistant', turnId: 't', createdAt: '2026-12-18T00:00:01Z' },
  ];
  expect(findTurn(row, messages).answer).toBe(messages[1]);
  expect(timingSummary([{ tool: 'search' }], { firstTextMs: 900 }).gap).toBeNull();
});

it('reconciles two parallel batches, planning, output and finalization to the request clock', () => {
  const calls = [
    [11578, 44],
    [11579, 174],
    [11580, 405],
    [19397, 27],
    [19398, 213],
    [19398, 14],
  ].map(([offsetMs, durationMs]) => ({ offsetMs, durationMs }));
  const stages = [
    ['memory.short_term.retrieve', 8, 3],
    ['conversation.context.load', 12, 6],
    ['conversation.query_rewrite', 18, 1114],
    ['memory.retrieve', 1132, 7],
    ['intent.parse', 1134, 6407],
    ['query.intent', 7541, 4],
    ['retrieval.search', 7545, 14162],
    ['retrieval.agentic', 7549, 14136],
    ['mcp.discovery', 7549, 2],
    ['agent.planner', 7551, 4027],
    ['es.keyword', 11579, 43],
    ['agent.judge', 11987, 2543],
    ['agent.planner', 14530, 4867],
    ['agent.judge', 19611, 2073],
    ['retrieval.rrf_rank', 21685, 1],
    ['retrieval.cross_encoder', 21686, 2],
    ['answer.context_build', 21708, 2],
    ['answer.generate_stream', 21710, 5249],
    ['model.firstToken', 21770, 1008],
  ].map(([name, offsetMs, durationMs]) => ({ name, offsetMs, durationMs }));
  calls.forEach((c, i) => {
    c.tool = ['keyword_search', 'semantic_search', 'graph_search'][i % 3];
    stages.push({ ...c, name: c.tool });
  });
  const t = timingSummary(calls, { stages, firstTextMs: 22778, lastTextMs: 26946 }, 26999);
  expect(t.steps.filter((s) => s.call).map((s) => s.ms)).toEqual([44, 131, 232, 27, 187, 0]);
  expect(t.steps.filter((s) => s.label.includes('Planner')).map((s) => s.durationMs)).toEqual([4027, 4867]);
  expect(t.steps.find((s) => s.final).durationMs).toBe(5249);
  expect(t.wait).toBe(621);
  expect(t.steps.reduce((sum, s) => sum + s.ms, 0)).toBe(26999);
});
it('keeps missing timings unknown and counts overlap once', () => {
  expect(timingSummary([{}], {}, 10).steps[0].ms).toBeUndefined();
  const t = timingSummary([{ offsetMs: 2, durationMs: 3 }], { firstTextMs: 4, lastTextMs: 9 }, 10);
  expect(t.steps.map((s) => s.ms)).toEqual([2, 3, 4, 1]);
  expect([2000, 2001, 5000, 5001].map(latencyClass)).toEqual(['', 'slow', 'slow', 'very-slow']);
});

it('reads actual usage and separates first-token latency from end-to-end latency', () => {
  const meta = {
    finalOutput: '回答🌏', usage: { input: 500, output: 200 },
    firstTextMs: 22778, stages: [{ name: 'model.firstToken', durationMs: 1008 }],
  };
  expect(outputMetrics(meta, 4168)).toEqual({
    输出字符数: 3, '输入 Token': 500, '输出 Token': 200,
    '首 Token 耗时': '1.008 秒', 持续输出耗时: '4.168 秒', 模型生成速度: '47.98 Tokens/s',
  });
  expect(outputMetrics(meta, 0).模型生成速度).toBe('—');
  expect(outputMetrics({ ...meta, multiIntent: true }, 4168).模型生成速度).toBe('—');
  expect(outputMetrics({}, null)['输入 Token']).toBe('—');
});
