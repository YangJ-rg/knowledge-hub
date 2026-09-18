import { Injectable } from '@nestjs/common';
import { EvaluationScore } from './evaluation-metrics.service';

export type SemanticJudge = (args: {
  input: any;
  output: any;
  expectedOutput: any;
}) => Promise<EvaluationScore[]>;

@Injectable()
export class EvaluationJudgeService {
  /**
   * 返回可选 Judge。与 CLI 脚本相同：优先 EVAL_JUDGE_*，否则回退 ANSWER_LLM_*。
   * 没有完整连接信息时返回 null，调用方仍可执行确定性指标。
   */
  createJudge(): { evaluator: SemanticJudge; model: string } | null {
    const apiKey =
      process.env.EVAL_JUDGE_API_KEY || process.env.ANSWER_LLM_API_KEY;
    const baseUrl =
      process.env.EVAL_JUDGE_BASE_URL || process.env.ANSWER_LLM_BASE_URL;
    const model = process.env.EVAL_JUDGE_MODEL || process.env.ANSWER_LLM_MODEL;
    if (!apiKey || !baseUrl || !model) return null;

    return {
      model,
      evaluator: async ({ input, output, expectedOutput }) => {
        const evidence = (output?.citations ?? []).map((item: any) => ({
          index: item.index,
          title: item.documentTitle,
          content: String(item.content ?? '').slice(0, 1200),
        }));
        const response = await fetch(
          `${baseUrl.replace(/\/$/, '')}/chat/completions`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${apiKey}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model,
              temperature: 0,
              messages: [
                {
                  role: 'system',
                  content:
                    'You evaluate enterprise RAG answers. Return only JSON with numeric fields answer_correctness, context_relevance, groundedness, citation_correctness, each from 0 to 1, plus a short reason. Groundedness must be based only on supplied evidence.',
                },
                {
                  role: 'user',
                  content: JSON.stringify({
                    question: input?.query,
                    reference: expectedOutput?.referenceAnswer,
                    expectedRefusal: expectedOutput?.refusal,
                    answer: output?.answer,
                    refused: output?.insufficientEvidence,
                    evidence,
                  }),
                },
              ],
            }),
          },
        );
        if (!response.ok) {
          throw new Error(
            `Judge returned ${response.status}: ${await response.text()}`,
          );
        }
        const payload = await response.json();
        const content = payload.choices?.[0]?.message?.content ?? '';
        const parsed = JSON.parse(
          String(content).replace(/^```json\s*|\s*```$/g, ''),
        );
        return [
          'answer_correctness',
          'context_relevance',
          'groundedness',
          'citation_correctness',
        ].map((name) => ({
          name,
          value: this.clampScore(parsed[name]),
          comment:
            typeof parsed.reason === 'string' ? parsed.reason : undefined,
        }));
      },
    };
  }

  private clampScore(value: unknown) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : 0;
  }
}
