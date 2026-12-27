import type { AskDocumentResponse } from './types/answer.types';
import type { IntentSummary } from '../intent/intent.types';

type Agent = AskDocumentResponse['retrieval']['agent'];

/** 客户端只使用 MCP 调用详情。检索轨迹中的标题和命中片段不能随历史消息下发。 */
export function presentAgent(agent: Agent) {
  if (!agent) return undefined;
  return {
    rounds: (agent.rounds ?? []).map((round) => ({
      round: round.round,
      sufficient: round.sufficient,
      reason: '',
      steps: (round.steps ?? [])
        .filter((step) => step.source === 'mcp')
        .map((step) => ({ ...step, topDocuments: [], topSnippet: null })),
    })),
  };
}

/** 任务进度只需要状态，内部子任务可能嵌有完整的回答和检索上下文。 */
export function presentIntent(summary?: IntentSummary) {
  if (!summary) return undefined;
  return {
    ...summary,
    results: (summary.results ?? []).map(({ taskId, status }) => ({
      taskId,
      status,
      text: '',
      citations: [],
    })),
  };
}

/** 入库和内部评测保留原始证据。浏览器通过问答记录 ID 单独获取当前仍有权访问的来源。 */
export function presentAnswer(response: AskDocumentResponse) {
  const { code, citations, retrieval, multiIntent, ...answer } = response;
  return {
    ...answer,
    hasSources: Boolean(citations?.length || code?.citations?.length),
    citations: [],
    multiIntent: presentIntent(multiIntent),
    retrieval: { ...retrieval, agent: presentAgent(retrieval.agent) },
  };
}
