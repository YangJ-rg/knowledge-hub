export function timingSummary(calls, metadata) {
  const spans = calls
    .filter((c) => Number.isFinite(c.offsetMs) && Number.isFinite(c.durationMs))
    .sort((a, b) => a.offsetMs - b.offsetMs);
  let end = 0,
    wait = 0;
  for (const { offsetMs, durationMs } of spans) {
    const next = offsetMs + durationMs;
    wait += Math.max(0, next - Math.max(end, offsetMs));
    end = Math.max(next, end);
  }
  const first = metadata.firstTextMs;
  const last = metadata.lastTextMs;
  return {
    before: spans[0]?.offsetMs,
    wait: spans.length ? wait : null,
    end,
    text: first != null && last >= first && last != null ? last - first : null,
    gap: spans.length === calls.length && first != null && first >= end ? first - end : null,
  };
}

export function findTurn(row, messages) {
  const answers = messages.filter((m) => m.role === 'assistant');
  let answer = answers.find((m) => m.metadata?.auditId === row.id);
  if (!answer && row.metadata?.traceId)
    answer = answers.find((m) => m.metadata?.langfuseTraceId === row.metadata.traceId);
  if (!answer && row.queryPreview && row.latencyMs != null) {
    const turns = new Set(
      messages
        .filter((m) => m.role === 'user' && m.turnId && m.content.normalize('NFKC').trim().startsWith(row.queryPreview.normalize('NFKC')))
        .map((m) => m.turnId),
    );
    const candidates = answers.filter(
      (m) =>
        !m.metadata?.auditId &&
        turns.has(m.turnId) &&
        Math.abs(Date.parse(m.createdAt) - Date.parse(row.createdAt) - row.latencyMs) < 3000,
    );
    if (candidates.length === 1) answer = candidates[0];
  }
  const question = answer?.turnId && messages.find((m) => m.role === 'user' && m.turnId === answer.turnId);
  return { answer, question };
}
