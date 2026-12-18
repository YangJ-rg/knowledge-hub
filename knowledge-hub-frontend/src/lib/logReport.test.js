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
  const row = {id:'r',queryPreview:'问题?',createdAt:'2026-12-18T00:00:00Z',latencyMs:1200};
  const messages = [{role:'user',turnId:'t',content:'问题？'}, {role:'assistant',turnId:'t',createdAt:'2026-12-18T00:00:01Z'}];
  expect(findTurn(row,messages).answer).toBe(messages[1]);
  expect(timingSummary([{tool:'search'}],{firstTextMs:900}).gap).toBeNull();
});
