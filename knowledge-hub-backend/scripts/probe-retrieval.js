#!/usr/bin/env node

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const [key, inlineValue] = arg.slice(2).split('=');
  const value = inlineValue ?? process.argv[i + 1];
  args.set(key, value === undefined || value.startsWith?.('--') ? true : value);
  if (inlineValue === undefined && value && !value.startsWith?.('--')) i += 1;
}

const { apiBaseUrl } = require('./env');

async function main() {
  const query = String(args.get('query') ?? '').trim();
  if (!query) {
    throw new Error(
      'Usage: pnpm run retrieval:probe -- --query <text> [--mode auto|hybrid|graph|agentic] [--topK 10]',
    );
  }

  const body = {
    query,
    mode: args.get('mode') ?? 'auto',
    topK: Number(args.get('topK') ?? 10),
    userId: args.get('userId') || undefined,
    teamIds: args.get('teamIds')
      ? String(args.get('teamIds'))
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined,
  };
  const response = await fetch(`${apiBaseUrl}/documents/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(
      `search failed: ${response.status} ${await response.text()}`,
    );
  }

  const result = await response.json();
  const checks = {
    hasPipeline: Boolean(result.pipeline),
    hasResultsArray: Array.isArray(result.results),
    hasAnyRecall:
      Number(result.pipeline?.vectorHits ?? 0) +
        Number(result.pipeline?.bm25Hits ?? 0) +
        Number(result.pipeline?.graphHits ?? 0) >
      0,
    resultsWithinTopK:
      Array.isArray(result.results) && result.results.length <= body.topK,
    resultsHaveRankingFields:
      !result.results?.length ||
      result.results.every(
        (item) =>
          typeof item.content === 'string' &&
          'finalScore' in item &&
          Array.isArray(item.sourceTypes),
      ),
  };

  console.log(JSON.stringify({ request: body, result, checks }, null, 2));

  if (!Object.values(checks).every(Boolean)) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
