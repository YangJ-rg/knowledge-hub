export function latencySummary(samples: number[]) {
  const sorted = samples
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  const count = sorted.length;
  return {
    count,
    p95Ms: sorted[Math.ceil(count * 0.95) - 1] ?? null,
    within10s: count ? sorted.filter((v) => v <= 10000).length / count : null,
  };
}
