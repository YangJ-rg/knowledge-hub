import { mapCitationMarkers } from '../retrieval/citation-markers';
import { createHash } from 'node:crypto';
import type {
  AnswerCitation,
  AskDocumentResponse,
} from '../retrieval/types/answer.types';
import type { IntentRunEntity } from './entities/intent-run.entity';

/** @description 使用稳定证据身份重编引用；先整体匹配再替换，避免编号替换相互污染。 */
export function composeIntentResponse(
  run: Pick<
    IntentRunEntity,
    'id' | 'status' | 'plan' | 'results' | 'request' | 'budget'
  >,
): AskDocumentResponse {
  const citations: AnswerCitation[] = [];
  const seen = new Map<string, number>();
  const sections: string[] = [];
  const rules = run.plan.outputRequirements;
  const json = rules.format === 'json';
  const all = run.plan.tasks
    .map((task) => run.results[task.id])
    .filter(Boolean);
  for (const task of run.plan.tasks) {
    const result = run.results[task.id];
    if (!result) continue;
    if (result.status !== 'succeeded') {
      const message = `${task.instruction}：${result.failureReason === 'context_budget_exceeded' ? '必要内容超过模型上下文预算，请缩短问题或拆分任务后重试。' : result.status === 'waiting_input' ? '请补充并确认工具参数后继续。' : result.status === 'insufficient_evidence' ? '证据不足，无法可靠完成。' : result.status === 'skipped' ? '前置任务未成功，已跳过。' : '执行失败，请重试。'}`;
      sections.push(json ? JSON.stringify({ error: message }) : message);
      continue;
    }
    if (!task.includeInFinal) continue;
    const indexes = new Map<number, number>();
    for (const citation of result.citations) {
      const identity = `${citation.documentId}:${citation.chunkId ?? ''}:${createHash('sha256').update(citation.content).digest('hex')}`;
      let index = seen.get(identity);
      if (!index) {
        index = citations.length + 1;
        seen.set(identity, index);
        citations.push({ ...citation, index });
      }
      indexes.set(citation.index, index);
    }
    const sourceText =
      result.code && !result.citations.length
        ? mapCitationMarkers(result.text, (value) => {
            const c =
              result.code?.citations[Number(value.replace(/^C/, '')) - 1];
            return c ? `（${c.relativePath}:${c.startLine}）` : '';
          })
        : result.text;
    const remap = (text: string) =>
      mapCitationMarkers(text, (number) =>
        indexes.has(Number(number)) ? `[${indexes.get(Number(number))}]` : '',
      );
    if (json) {
      // 只重排 JSON 字符串里的引用，不能把 [1] 这类数组当引用删掉。
      try {
        const value: unknown = JSON.parse(
          result.text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''),
          (_, v: unknown) =>
            typeof v === 'string' && indexes.size ? remap(v) : v,
        );
        sections.push(JSON.stringify(value));
      } catch {
        sections.push(JSON.stringify(result.text));
      }
      continue;
    }
    const text = remap(sourceText);
    sections.push(
      !rules.language &&
        !rules.format &&
        !rules.maxLength &&
        run.plan.tasks.filter((item) => item.includeInFinal).length > 1
        ? `${task.instruction}\n${text}`
        : text,
    );
  }
  const source = all.find((item) => item.response)?.response;
  const retrieval = {
    ...(source?.retrieval ?? {
      mode: 'auto' as const,
      plan: 'direct' as const,
      vectorHits: 0,
      bm25Hits: 0,
      graphHits: 0,
      rrfCandidates: 0,
      reranked: 0,
      returned: 0,
      crossEncoderEnabled: false,
    }),
  };
  for (const key of [
    'vectorHits',
    'bm25Hits',
    'graphHits',
    'rrfCandidates',
    'reranked',
    'returned',
  ] as const) {
    retrieval[key] = all.reduce(
      (sum, item) => sum + (item.response?.retrieval[key] ?? 0),
      0,
    );
  }
  const usage: Record<string, number> = {};
  for (const result of all)
    for (const [key, value] of Object.entries(
      result.response?.llm?.usage ?? {},
    ))
      usage[key] = (usage[key] ?? 0) + value;
  return {
    query: run.request.query,
    answer:
      run.plan.clarification?.question ??
      (json && sections.length !== 1
        ? '[' + sections.join(',') + ']'
        : sections.join('\n\n') || '已完成明确请求的记忆操作。'),
    citations,
    confidence: all.some((item) => item.status !== 'succeeded')
      ? 'low'
      : citations.length
        ? 'high'
        : 'medium',
    insufficientEvidence: all.some(
      (item) => item.status === 'insufficient_evidence',
    ),
    retrieval,
    llm: {
      ...(source?.llm ?? { enabled: true }),
      ...(Object.keys(usage).length ? { usage } : {}),
    },
    multiIntent: {
      runId: run.id,
      status: run.status,
      plan: run.plan,
      budget: run.budget,
      results: all.map(
        ({ response: _response, error: _error, ...result }) => result,
      ),
    },
  };
}
