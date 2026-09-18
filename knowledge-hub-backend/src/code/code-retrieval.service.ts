import { Injectable } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { CodeSymbolEntity } from './entities/code-symbol.entity';
import type {
  CodeQueryPlan,
  CodeSearchDiagnostics,
  CodeSearchResult,
  ScoredCodeSymbol,
} from './code-query.types';

/** 代码符号召回；证据列表采用全量覆盖，评分只用于诊断展示。 */
@Injectable()
export class CodeRetrievalService {
  constructor(@InjectEntityManager() private readonly em: EntityManager) {}

  async searchSymbols(
    repositoryId: string,
    plan: CodeQueryPlan,
  ): Promise<CodeSearchResult> {
    const candidates = await this.em.find(CodeSymbolEntity, {
      where: { repositoryId },
    });
    const scored = candidates.map((symbol) => this.scoreDetails(symbol, plan));
    const evidence = scored
      .filter((item) => this.isEvidenceMatch(item, plan))
      .sort(
        (left, right) =>
          left.symbol.relativePath.localeCompare(right.symbol.relativePath) ||
          left.symbol.startLine - right.symbol.startLine ||
          left.symbol.endLine - right.symbol.endLine ||
          left.symbol.qualifiedName.localeCompare(right.symbol.qualifiedName),
      );
    const matches = plan.countQuery
      ? this.selectCountEvidence(evidence, plan)
      : evidence;
    const top = scored
      .filter((item) => item.score > 0)
      .sort((left, right) => right.score - left.score)[0];
    const coveredAnchors = new Set(evidence.flatMap((item) => item.anchorHits));
    const exactStats = this.exactIdentifierStats(candidates, plan.identifiers);
    const diagnostics: CodeSearchDiagnostics = {
      terms: plan.terms,
      scannedSymbols: candidates.length,
      matchedSymbols: evidence.length,
      returnedSymbols: matches.length,
      matchedPaths: [
        ...new Set(matches.map((item) => item.symbol.relativePath)),
      ],
      intentAnchors: plan.anchors.map((anchor) => anchor.label),
      // 覆盖率按整个证据集合计算，而不是只看最高分的单个符号。
      intentCoverage: coveredAnchors.size / Math.max(plan.anchors.length, 1),
      topCandidates: scored
        .filter((item) => item.score > 0)
        .sort((left, right) => right.score - left.score)
        .slice(0, 5)
        .map((item) => ({
          path: item.symbol.relativePath,
          symbol: item.symbol.qualifiedName,
          score: item.score,
          anchorHits: item.anchorHits,
        })),
      repositoryCandidates: [],
      repositoryAmbiguous: false,
      countQuery: plan.countQuery,
      identifiers: plan.identifiers,
      exactOccurrenceCount: exactStats.occurrences,
      exactFileCount: exactStats.files.length,
      exactSymbolCount: exactStats.symbols,
      exactMatchPaths: exactStats.files,
    };
    return {
      symbols: matches.map((item) => item.symbol),
      diagnostics,
      topScore: top?.score ?? 0,
      queryPlan: plan,
    };
  }

  score(symbol: CodeSymbolEntity, plan: CodeQueryPlan) {
    return this.scoreDetails(symbol, plan).score;
  }

  isBetterSearch(candidate: CodeSearchResult, current: CodeSearchResult) {
    return (
      candidate.symbols.length > current.symbols.length ||
      (candidate.symbols.length === current.symbols.length &&
        candidate.diagnostics.intentCoverage >
          current.diagnostics.intentCoverage)
    );
  }

  /**
   * 证据是否命中只由源码事实决定，不由 score 阈值决定。
   * 带页面/对象/动作意图的问题优先要求命中语义锚点，避免“订单”这种宽泛词
   * 把无关支付代码带入；一旦命中锚点，该项目下的所有相关符号都保留。
   */
  private isEvidenceMatch(item: ScoredCodeSymbol, plan: CodeQueryPlan) {
    if (
      plan.identifiers.some((identifier) =>
        this.symbolContainsIdentifier(item.symbol, identifier),
      )
    ) {
      return true;
    }
    if (plan.requiresIntent) {
      return (
        item.anchorHits.length > 0 ||
        plan.phraseTerms.some((phrase) =>
          item.symbol.content.toLowerCase().includes(phrase),
        )
      );
    }
    const identity =
      `${item.symbol.name} ${item.symbol.qualifiedName}`.toLowerCase();
    const searchable = `${identity} ${item.symbol.relativePath.toLowerCase()} ${item.symbol.signature.toLowerCase()} ${item.symbol.content.toLowerCase()}`;
    const meaningfulTerms = plan.terms.filter((term) =>
      /[a-z0-9_$-]/i.test(term),
    );
    const anchorCodeTerms = plan.anchors.flatMap((anchor) => anchor.codeTerms);
    return (
      meaningfulTerms.some((term) => searchable.includes(term)) ||
      anchorCodeTerms.some((term) => searchable.includes(term)) ||
      plan.phraseTerms.some((phrase) =>
        item.symbol.content.toLowerCase().includes(phrase),
      )
    );
  }

  private scoreDetails(
    symbol: CodeSymbolEntity,
    plan: CodeQueryPlan,
  ): ScoredCodeSymbol {
    const identity = `${symbol.name} ${symbol.qualifiedName}`.toLowerCase();
    const path = symbol.relativePath.toLowerCase();
    const signature = symbol.signature.toLowerCase();
    const content = symbol.content.toLowerCase();
    let score = plan.terms.reduce((total, term) => {
      if (identity.includes(term)) return total + 12;
      if (path.includes(term)) return total + 8;
      if (signature.includes(term)) return total + 5;
      if (content.includes(term)) return total + 2;
      return total;
    }, 0);
    const anchorHits = plan.anchors
      .filter((anchor) =>
        anchor.codeTerms.some(
          (term) =>
            identity.includes(term) ||
            path.includes(term) ||
            signature.includes(term) ||
            content.includes(term),
        ),
      )
      .map((anchor) => anchor.label);
    score += anchorHits.length * 8;
    score +=
      plan.phraseTerms.filter((phrase) => content.includes(phrase)).length * 6;
    if (
      plan.customerServiceIntent &&
      /payment|checkout|paymentskip/.test(`${identity} ${path}`) &&
      !anchorHits.some((hit) => /客服|按钮|点击/.test(hit))
    ) {
      score -= 24;
    }
    if (plan.requiresIntent && anchorHits.length === 0) score -= 18;
    if (
      plan.customerServiceIntent &&
      !anchorHits.some((hit) => /客服|按钮|点击/.test(hit))
    ) {
      score -= 12;
    }
    return { symbol, score, anchorHits };
  }

  private selectCountEvidence(scored: ScoredCodeSymbol[], plan: CodeQueryPlan) {
    if (!plan.identifiers.length) return scored;
    return scored.filter((item) =>
      plan.identifiers.some((identifier) =>
        this.symbolContainsIdentifier(item.symbol, identifier),
      ),
    );
  }

  private symbolContainsIdentifier(
    symbol: CodeSymbolEntity,
    identifier: string,
  ) {
    const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(
      `${symbol.name} ${symbol.qualifiedName} ${symbol.content}`,
    );
  }

  private exactIdentifierStats(
    candidates: CodeSymbolEntity[],
    identifiers: string[],
  ) {
    const positions = new Set<string>();
    const files = new Set<string>();
    const symbols = new Set<string>();
    for (const symbol of candidates) {
      if (
        !identifiers.some((identifier) =>
          this.symbolContainsIdentifier(symbol, identifier),
        )
      )
        continue;
      symbols.add(symbol.id);
      files.add(symbol.relativePath);
      symbol.content.split(/\r?\n/).forEach((line, offset) => {
        for (const identifier of identifiers) {
          const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const expression = new RegExp(`\\b${escaped}\\b`, 'gi');
          let match: RegExpExecArray | null;
          while ((match = expression.exec(line))) {
            positions.add(
              `${symbol.relativePath}:${symbol.startLine + offset}:${match.index}`,
            );
          }
        }
      });
    }
    return {
      occurrences: positions.size,
      files: [...files].sort(),
      symbols: symbols.size,
    };
  }
}
