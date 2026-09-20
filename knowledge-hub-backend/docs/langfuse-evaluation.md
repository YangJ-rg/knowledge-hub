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
