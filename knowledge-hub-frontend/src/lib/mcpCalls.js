export function mergeMcpCallEvents(...eventGroups) {
  const calls = new Map();
  for (const event of eventGroups.flat()) {
    if (!event?.id) continue;
    calls.set(event.id, { ...(calls.get(event.id) ?? {}), ...event });
  }
  return [...calls.values()];
}

export function getLatestFinishedMcpCall(events = []) {
  const finished = mergeMcpCallEvents(events).filter(
    (event) => event.status === 'completed' || event.status === 'failed',
  );
  return finished.at(-1) ?? null;
}
