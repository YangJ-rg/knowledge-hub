import { Injectable } from '@nestjs/common';
import { RetrievalCandidate, RetrievalSource } from './types/retrieval.types';

@Injectable()
export class RrfRankerService {
  /**
   * Reciprocal Rank Fusion 融合排序。
   *
   * RRF 不直接比较各召回源的原始分数，因为 vector、BM25、graph 的 score 含义不同。
   * 它只使用“每个候选在各自列表里的名次”：
   *
   *   rrfScore = sum(1 / (k + rank))
   *
   * 同一个 chunk 如果在多个召回源里都排名靠前，分数会累加，自然排到前面。
   */
  rank(
    lists: RetrievalCandidate[][],
    options: { k?: number; limit?: number } = {},
  ): RetrievalCandidate[] {
    const k = options.k ?? 60;
    const byKey = new Map<
      string,
      RetrievalCandidate & { sourceTypes: RetrievalSource[]; rrfScore: number }
    >();

    for (const list of lists) {
      for (const [index, candidate] of list.entries()) {
        const key = this.candidateKey(candidate);
        const rank = candidate.rank || index + 1;
        const contribution = 1 / (k + rank);
        const existing = byKey.get(key);

        if (existing) {
          // 同一候选被多路召回命中时累加 RRF 分数，并记录来源集合，便于前端/日志解释。
          existing.rrfScore += contribution;
          if (!existing.sourceTypes.includes(candidate.source)) {
            existing.sourceTypes.push(candidate.source);
          }
          /*
           * 如果某一路返回的内容略完整一些，则保留更长文本。
           * 上限控制在 2 倍内，避免某个异常长片段覆盖掉更精确的 chunk 摘要。
           */
          if (
            candidate.content.length > existing.content.length &&
            candidate.content.length < existing.content.length * 2
          ) {
            existing.content = candidate.content;
          }
          continue;
        }

        byKey.set(key, {
          ...candidate,
          id: key,
          sourceTypes: [candidate.source],
          rrfScore: contribution,
        });
      }
    }

    return [...byKey.values()]
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, options.limit);
  }

  private candidateKey(candidate: RetrievalCandidate) {
    // chunkId 是最稳定的去重键；Graph/BM25/vector 命中同一 chunk 时会合并。
    if (candidate.chunkId) return candidate.chunkId;
    if (candidate.contentHash) {
      return `${candidate.documentId}:${candidate.contentHash}`;
    }

    // 对没有 chunkId 的图谱候选做保守降级，尽量避免完全相同证据重复出现。
    return [
      candidate.documentId,
      candidate.pageNumber ?? 'none',
      candidate.headingPath ?? 'none',
      candidate.content.slice(0, 120),
    ].join(':');
  }
}
