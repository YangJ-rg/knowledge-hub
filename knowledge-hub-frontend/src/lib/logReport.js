import { t, formatNumber } from '../i18n';
import { stageNames } from './stageNames';

const valid = (n) => Number.isFinite(n) && n >= 0;
const timed = (c) => valid(c.offsetMs) && valid(c.durationMs);
const byStart = (a, b) => a.offsetMs - b.offsetMs;
const finish = (s) => s.offsetMs + s.durationMs;
const aggregates = new Set([
  'retrieval.search',
  'retrieval.agentic',
  'intent.task',
  'document.ask.stream',
  'document.ask',
]);
const generation = (name) => name === 'answer.generate_stream' || name === 'answer.generate';

export function timingSummary(calls, metadata, total, expected = calls.length) {
  const spans = calls.filter(timed).sort(byStart);
  const complete = spans.length === calls.length && spans.length >= expected;
  let end = 0,
    wait = 0;
  for (const call of spans) {
    wait += Math.max(0, finish(call) - Math.max(end, call.offsetMs));
    end = Math.max(end, finish(call));
  }
  const first = metadata.firstTextMs,
    last = metadata.lastTextMs;
  return {
    before: complete ? spans[0]?.offsetMs : null,
    wait: complete && spans.length ? wait : null,
    text: valid(first) && valid(last) && last >= first ? last - first : null,
    gap: complete && valid(first) && first >= end ? first - end : null,
    steps: executionSteps(calls, metadata, total),
  };
}

function executionSteps(calls, meta, total) {
  const stages = (meta.stages ?? []).filter(timed).sort(byStart);
  const pending = new Set(calls);
  const rounds = { 'agent.planner': 0, 'agent.judge': 0 };
  const events = [];
  const toolRow = (call, clock) => ({ ...clock, call, label: stageNames[call.tool] || call.tool });
  for (const stage of stages) {
    const { name } = stage;
    // 父级流程、检索内部计时和首字标记仍可在时间线中查看。
    if (
      aggregates.has(name) &&
      stages.some(
        (s) =>
          s !== stage &&
          !aggregates.has(s.name) &&
          s.offsetMs >= stage.offsetMs &&
          finish(s) <= finish(stage),
      )
    )
      continue;
    if (name === 'model.firstToken' || name === 'embedding' || name.startsWith('es.')) continue;
    const call = [...pending].find(
      (c) =>
        (name === c.tool || (name === 'mcp.call' && c.tool?.startsWith('mcp.'))) &&
        (!timed(c) || (stage.offsetMs <= finish(c) + 1 && finish(stage) >= c.offsetMs - 1)),
    );
    if (call) {
      pending.delete(call);
      events.push(toolRow(call, timed(call) ? call : stage));
      continue;
    }
    let label = stageNames[name] || name;
    if (Object.hasOwn(rounds, name)) {
      const kind = name === 'agent.planner' ? 'Planner' : 'Judge';
      const sequence = ++rounds[name];
      const count = formatNumber(stage.round ?? sequence);
      label += stage.round
        ? t('admin.stage.round', { kind, count })
        : t('admin.stage.attempt', { kind, count });
    }
    events.push({ ...stage, label });
  }
  for (const call of pending) if (timed(call)) events.push(toolRow(call, call));
  events.sort(byStart);
  const output = events.filter((e) => generation(e.name)).at(-1);
  if (output && events.filter((e) => generation(e.name)).length === 1) output.final = true;
  else if (valid(meta.firstTextMs) && valid(meta.lastTextMs) && meta.lastTextMs >= meta.firstTextMs) {
    events.push({
      label: t('admin.log.final'),
      final: true,
      offsetMs: meta.firstTextMs,
      durationMs: meta.lastTextMs - meta.firstTextMs,
    });
    events.sort(byStart);
  }
  const steps = [];
  let cursor = 0;
  const gap = (until, label, unrecorded = false) => {
    if (until > cursor) steps.push({ label, ms: until - cursor, offsetMs: cursor, gap: true, unrecorded });
  };
  // 节点按启动顺序计入已覆盖区间之外的新增时间，等待独立列出。
  const consistent = valid(total) && events.every((e) => finish(e) <= total);
  for (const event of events) {
    if (consistent) gap(event.offsetMs, t('admin.log.gap'), true);
    const ms = Math.max(0, finish(event) - Math.max(cursor, event.offsetMs));
    steps.push({ ...event, ms: consistent ? ms : null, overlap: event.durationMs - ms });
    cursor = Math.max(cursor, finish(event));
  }
  if (consistent && events.length) gap(total, t('admin.stage.finish'));
  for (const call of pending)
    if (!timed(call)) steps.push({ call, label: stageNames[call.tool] || call.tool });
  if (!steps.some((s) => s.final)) steps.push({ label: t('admin.log.final'), final: true });
  return steps;
}

export function latencyClass(ms) {
  return ms > 5000 ? 'very-slow' : ms > 2000 ? 'slow' : '';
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

// 多意图用量是各子任务合计，不能用它推算单次模型的生成速度。
export function outputMetrics(meta, textMs) {
  const firstTokens = (meta.stages ?? []).filter(s => s.name === 'model.firstToken');
  const single = !meta.multiIntent && firstTokens.length <= 1;
  const { input, output } = meta.usage ?? {};
  const chars = meta.outputChars ?? (typeof meta.finalOutput === 'string' ? Array.from(meta.finalOutput).length : null);
  const duration = ms => valid(ms) ? t('admin.duration', { value: formatNumber(ms / 1000, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) }) : '—';
  return {
    [t('admin.stage.characters')]: chars ?? '—',
    [t('admin.stage.inputTokens')]: valid(input) ? input : '—',
    [t('admin.stage.outputTokens')]: valid(output) ? output : '—',
    [t('admin.stage.firstLatency')]: single ? duration(firstTokens[0]?.durationMs) : '—',
    [t('admin.stage.streamDuration')]: duration(textMs),
    [t('admin.stage.speed')]: single && valid(output) && valid(textMs) && textMs > 0
      ? formatNumber(output * 1000 / textMs, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' Tokens/s' : '—',
  };
}
