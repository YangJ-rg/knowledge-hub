// 按请求时钟切分区间。父子阶段与并行工具的独立计时不能直接相加。
export function timingSummary(calls, metadata, total, expected = calls.length) {
  const valid = (n) => Number.isFinite(n) && n >= 0;
  const spans = calls
    .filter((c) => valid(c.offsetMs) && valid(c.durationMs))
    .sort((a, b) => a.offsetMs - b.offsetMs);
  const complete = spans.length === calls.length && spans.length >= expected;
  const first = metadata.firstTextMs;
  const last = metadata.lastTextMs;
  const text = valid(first) && valid(last) && last >= first ? last - first : null;
  let end = 0;
  let wait = 0;
  // 保持发起顺序，已计入前面步骤的并行时间不再重复计时。
  const steps = (complete ? spans : calls).map((call) => {
    if (!complete) return { call, ms: null };
    const before = Math.max(0, call.offsetMs - end);
    const next = Math.max(end, call.offsetMs + call.durationMs);
    const ms = next - end;
    const overlap = call.durationMs - (ms - before);
    wait += ms - before;
    end = next;
    return { call, ms, before, overlap };
  });
  const consistent = complete && valid(total) && end <= total;
  return {
    before: complete ? spans[0]?.offsetMs : null,
    wait: complete && spans.length ? wait : null,
    steps,
    text,
    outputMs: consistent ? total - end : null,
    gap: complete && valid(first) && first >= end ? first - end : null,
    tail: consistent && valid(last) && last >= end && last <= total ? total - last : null,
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
        .filter(
          (m) =>
            m.role === 'user' &&
            m.turnId &&
            m.content.normalize('NFKC').trim().startsWith(row.queryPreview.normalize('NFKC')),
        )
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
