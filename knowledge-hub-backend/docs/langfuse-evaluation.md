# LangFuse evaluation workflow

## Online signals

Each document answer creates one root trace with user/session attribution and child observations for memory, intent, retrieval, context construction, and generation. Generation observations include model, token usage, first-token timestamp when available, finish reason, and fallback state.

Automatic trace scores use separate namespaces:

- `ops.*` contains latency and pipeline volume metrics.
- `behavior.*` describes routing and evidence state without treating it as quality.
- `quality.*` contains only applicable citation checks. Non-retrieval and refusal cases use `not_applicable` instead of a passing score.
- `user.feedback` and `quality.manual_review` come from people rather than heuristics.

Content capture is controlled by `LANGFUSE_CONTENT_CAPTURE=full|redacted|none`. `redacted` is the default. User IDs are pseudonymized by default; set `LANGFUSE_HASH_USER_IDS=false` only when the deployment's privacy policy allows raw IDs.

## Feedback and review

The chat response carries `observability.traceId` and `observability.qaRecordId`. User feedback is persisted and written to the matching LangFuse trace. Negative feedback, insufficient evidence, low confidence, and provider-error fallbacks enter the `queued` review state.

Review queue API:

```text
GET /chat/qa-records?reviewStatus=queued
PATCH /chat/qa-records/:id/review
```

The review body is `{ "status": "approved" | "rejected", "comment": "..." }`.

## Golden dataset and release gate

Edit `evals/rag-golden.jsonl` with stable cases and expected answers/documents, then run:

```bash
pnpm eval:sync
pnpm eval:run
```

`eval:sync` upserts the local JSONL cases into the `knowledge-hub-rag-golden` LangFuse dataset. `eval:run` starts a Nest application context without an HTTP listener, invokes `DocumentAskService.ask()` directly through LangFuse Experiments, and exits non-zero if any configured threshold fails. RabbitMQ is disabled for the evaluation process.

When `EVAL_JUDGE_*` or `ANSWER_LLM_*` credentials are available, the run also scores answer correctness, context relevance, groundedness, and citation correctness. Use a judge model different from the answer model in production release checks.

Important configuration:

```text
LANGFUSE_EVAL_DATASET=knowledge-hub-rag-golden
EVAL_JUDGE_API_KEY=...
EVAL_JUDGE_BASE_URL=...
EVAL_JUDGE_MODEL=...
RAG_EVAL_MIN_GROUNDEDNESS=0.75
RAG_EVAL_MIN_ANSWER_CORRECTNESS=0.70
```

## Judge reliability

The UI runner and CLI use the same Judge. This policy applies only to quality experiments. It does not control the Agentic RAG retrieval loop.

| Environment variable | Default | Valid range |
| --- | ---: | ---: |
| EVAL_JUDGE_CONCURRENCY | 2 | 1–10 per backend process |
| EVAL_JUDGE_TIMEOUT_MS | 30000 | 100–120000 per HTTP attempt |
| EVAL_JUDGE_CASE_BUDGET_MS | 45000 | 100–180000 per evaluated answer |
| EVAL_JUDGE_MAX_RETRIES | 1 | 0–2 additional attempts |
| EVAL_JUDGE_FAILURE_LIMIT | 3 | 1–20 consecutive transient request failures |
| EVAL_JUDGE_COOLDOWN_MS | 15000 | 100–120000 |

Invalid values use the defaults. The case budget starts after the answer is ready and includes queueing, backoff and response reading. Retries use exponential backoff with jitter. HTTP 429 and 503 respect Retry-After within a run. If the wait exceeds the remaining case budget, scoring stops for that case.

HTTP 401 and 403 block further requests within the experiment. Consecutive transient failures open a temporary circuit. After cooldown one subsequent request probes the service. Cases blocked during an outage are recorded as incomplete and are not silently replayed. Rerun the experiment after recovery to collect missing scores. Other client errors are not retried. Missing or malformed scores are retried only for pending metrics, preserving valid zeros and previous partial scores.

Run details and CLI reports include judgeStats. The cases, recovered and incomplete counters count cases reaching semantic evaluation. Requests, retries, rate limits and invalid responses count attempts. Timeouts include queue expiry. The coverage table also accounts for questions that failed before reaching the Judge. Any missing applicable metric still fails the quality gate. Historical results do not receive synthetic counters.
