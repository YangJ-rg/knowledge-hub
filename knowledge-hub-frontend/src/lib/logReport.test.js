import { expect, it } from 'vitest';
import { timingSummary, findTurn } from './logReport';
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
  const t = timingSummary(calls, { firstTextMs: 22778, lastTextMs: 26946 }, 26999);
  expect(t.steps.map((s) => s.ms)).toEqual([11622, 131, 232, 7439, 187, 0]);
  expect(t.wait).toBe(621);
  expect(t.outputMs).toBe(7388);
  expect(t.steps.reduce((sum, s) => sum + s.ms, t.outputMs)).toBe(26999);
});
it('keeps missing timings unknown and handles parallel output and no tools', () => {
  expect(timingSummary([], { firstTextMs: 3, lastTextMs: 6 }, 10).outputMs).toBe(10);
  expect(timingSummary([], { firstTextMs: 3 }, 10, 1).outputMs).toBeNull();
  const t = timingSummary([{ offsetMs: 2, durationMs: 3 }], { firstTextMs: 4, lastTextMs: 9 }, 10);
  expect(t.steps[0].ms).toBe(5);
  expect(t.outputMs).toBe(5);
});
