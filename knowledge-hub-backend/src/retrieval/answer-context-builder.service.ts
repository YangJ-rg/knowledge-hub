import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import type {
  RetrievalCandidate,
  RetrievalResponse,
} from './types/retrieval.types';
import type { AnswerCitation, AnswerContext } from './types/answer.types';

@Injectable()
export class AnswerContextBuilderService {
  private readonly config: RetrievalConfig['answer'];

  constructor(configService: ConfigService) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }

    this.config = retrievalConfig.answer;
  }

  /**
   * 将 RetrievalResponse 压缩为适合 LLM 的证据上下文。
   *
   * 这里不把检索结果原样塞给模型，原因是：
   * - 大模型上下文窗口有限，需要先控制单片段和总字符数；
   * - 引用编号必须稳定，方便回答中用 [1]、[2] 对齐证据来源。
   */
  build(
    retrieval: RetrievalResponse,
    options: { maxCitations?: number } = {},
  ): AnswerContext {
    const mcpToolResults = retrieval.agent?.mcpEvidence ?? [];
    const maxCitations = this.normalizeLimit(
      options.maxCitations ?? this.config.maxCitations,
    );
    const wantsImages =
      /图片|截图|图示|插图|配图|图像|照片|原图|image\b/iu.test(retrieval.query);
    const wantsLink =
      !wantsImages && /网址|链接|入口|官网|网站|URL\b/iu.test(retrieval.query);
    const nonEmptyCandidates = retrieval.results
      .map((candidate) => ({
        ...candidate,
        content: this.evidenceWindow(candidate, wantsImages, wantsLink),
      }))
      .filter((candidate) => candidate.content.length > 0);
    const candidates = this.filterRelevantCandidates(
      retrieval.query,
      nonEmptyCandidates,
    );

    if (!candidates.length) {
      return {
        citations: [],
        contextText: '',
        mcpToolResults,
        insufficient: !mcpToolResults.length,
        insufficientReason: mcpToolResults.length
          ? null
          : nonEmptyCandidates.length
            ? '当前检索结果没有命中与问题关键词相关的证据片段'
            : '当前检索结果没有可用于回答的非空片段',
      };
    }

    const citations: AnswerCitation[] = [];
    let totalChars = 0;

    for (const candidate of candidates) {
      if (citations.length >= maxCitations) break;

      const { content } = candidate;
      if (
        citations.some(
          (c) => c.documentId === candidate.documentId && c.content === content &&
            (c.workbookTableStart ?? null) === (candidate.workbookTableStart ?? null),
        )
      )
        continue;
      if (
        totalChars + content.length > this.config.contextTotalChars &&
        citations.length
      ) {
        break;
      }

      citations.push(this.toCitation(candidate, citations.length + 1, content));
      totalChars += content.length;
    }

    if (!citations.length) {
      return {
        citations: [],
        contextText: '',
        mcpToolResults,
        insufficient: !mcpToolResults.length,
        insufficientReason: mcpToolResults.length
          ? null
          : '候选片段内容为空或超过上下文限制',
      };
    }

    const unsupportedReason = this.findUnsupportedIntentReason(
      retrieval.query,
      citations,
    );
    if (unsupportedReason) {
      return {
        citations: [],
        contextText: '',
        mcpToolResults,
        insufficient: !mcpToolResults.length,
        insufficientReason: mcpToolResults.length ? null : unsupportedReason,
      };
    }

    return {
      citations,
      contextText: citations
        .map((citation) => this.formatCitation(citation))
        .join('\n\n'),
      insufficient: false,
      insufficientReason: null,
      mcpToolResults,
    };
  }

  private normalizeLimit(value: number) {
    return Math.min(Math.max(Number.isFinite(value) ? value : 8, 1), 20);
  }

  /** 先保留命中正文，再用剩余字符容纳父块上下文。原始文档与索引不做修改。 */
  private evidenceWindow(
    candidate: RetrievalCandidate,
    wantsImages: boolean,
    wantsLink: boolean,
  ) {
    const limit = Math.max(this.config.contextChunkChars || 1000, 200);
    const clean = (value: string) => {
      // DOCX 图片的对象存储路径不是正文链接，保留图片描述及普通 Markdown 超链接。
      const text = wantsImages
        ? value
        : value.replace(/!\[([^\]\n]*)\]\([^()\n]*\)/gu, ' $1 ');
      return text.trim().replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');
    };
    const child = clean(candidate.content);
    // Workbook references must describe the retrieved table, not an adjacent
    // table included by parent expansion.
    const parent = candidate.workbookTableStart == null ? clean(candidate.parentContent ?? '') : '';
    const position = parent.indexOf(child);
    let text = parent && position >= 0 ? parent : child;
    let start = Math.max(0, position);
    let length = child.length;
    if (parent && position < 0 && child.length < limit) {
      text = child + '\n\n[父块上下文]\n' + parent;
    }
    if (text.length <= limit) return text;
    if (wantsLink) {
      const pattern = /https?:\/\/[^\s<>\])]+/iu;
      const link = pattern.exec(child) ?? pattern.exec(text);
      if (link) {
        start = (link.input === child ? start : 0) + link.index;
        length = link[0].length;
      }
    }
    const padding = Math.max(0, Math.floor((limit - length) / 2));
    const offset = Math.min(Math.max(0, start - padding), text.length - limit);
    return text.slice(offset, offset + limit).trim();
  }

  private filterRelevantCandidates(
    query: string,
    candidates: RetrievalCandidate[],
  ) {
    const terms = this.extractQueryTerms(query);
    if (!terms.length) return candidates;

    const relevant = candidates.filter((candidate) =>
      this.matchesAnyTerm(candidate, terms),
    );

    return relevant;
  }

  private findUnsupportedIntentReason(
    query: string,
    citations: AnswerCitation[],
  ) {
    if (!this.isAgeQuestion(query)) return null;

    const supportingCitations = citations.filter((citation) =>
      this.hasAgeEvidence(citation),
    );

    if (supportingCitations.length) return null;

    return '当前检索结果包含相关人物或文档，但没有命中年龄、出生日期或出生年份等可回答该问题的证据';
  }

  private isAgeQuestion(query: string) {
    return /多大|几岁|年龄|岁数|出生|生日|出生年/.test(query);
  }

  private hasAgeEvidence(citation: AnswerCitation) {
    const text = [
      citation.documentTitle,
      citation.headingPath,
      citation.content,
    ]
      .filter(Boolean)
      .join('\n');

    return /(?:\d{1,3}\s*岁|年龄|出生日期|出生年份|出生|生日|生于)/.test(text);
  }

  private extractQueryTerms(query: string) {
    const stopTerms = new Set([
      '什么',
      '怎么',
      '如何',
      '哪些',
      '是否',
      '的是',
      '是什',
      '干什',
      '么的',
      '一下',
      '这个',
      '那个',
      '一个',
      '先生',
      '女士',
      '小姐',
      '老师',
      '工作',
      '职责',
      '身份',
    ]);
    const terms = new Set<string>();
    const normalized = this.normalizeQuery(query);
    const coreSubject = this.extractCoreSubject(normalized);

    if (coreSubject) {
      this.addSegmentTerms(coreSubject, terms, stopTerms);
      return [...terms];
    }

    for (const term of normalized.match(/[a-z0-9]{2,}/g) ?? []) {
      if (!stopTerms.has(term)) terms.add(term);
    }

    for (const segment of normalized.match(/[\u4e00-\u9fa5]+/g) ?? []) {
      this.addChineseTerms(segment, terms, stopTerms);
    }

    return [...terms];
  }

  private normalizeQuery(query: string) {
    return String(query ?? '')
      .trim()
      .toLowerCase()
      .replace(/[，。！？!?.,;；：:\s]/g, '');
  }

  private extractCoreSubject(normalizedQuery: string) {
    const patterns = [
      /^(.+?)(?:是干什么的|是做什么的|是干啥的|干什么的|做什么的|是什么|是谁)$/,
      /^(.+?)(?:多大了|几岁了|几岁|年龄|的年龄|出生日期|出生年份|生日)$/,
    ];

    for (const pattern of patterns) {
      const matched = normalizedQuery.match(pattern);
      const subject = matched?.[1]?.trim();
      if (subject && subject.length >= 2) return subject;
    }

    return null;
  }

  private addSegmentTerms(
    segment: string,
    terms: Set<string>,
    stopTerms: Set<string>,
  ) {
    for (const term of segment.match(/[a-z0-9]{2,}/g) ?? []) {
      if (!stopTerms.has(term)) terms.add(term);
    }

    for (const chinese of segment.match(/[\u4e00-\u9fa5]+/g) ?? []) {
      this.addChineseTerms(chinese, terms, stopTerms);
    }
  }

  private addChineseTerms(
    segment: string,
    terms: Set<string>,
    stopTerms: Set<string>,
  ) {
    if (segment.length <= 2) {
      if (!stopTerms.has(segment)) terms.add(segment);
      return;
    }

    if (!stopTerms.has(segment)) terms.add(segment);

    for (let index = 0; index <= segment.length - 2; index += 1) {
      const term = segment.slice(index, index + 2);
      if (!stopTerms.has(term)) terms.add(term);
    }
  }

  private matchesAnyTerm(candidate: RetrievalCandidate, terms: string[]) {
    const haystack = [
      candidate.documentTitle,
      candidate.headingPath,
      candidate.entityName,
      candidate.content,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();

    return terms.some((term) => haystack.includes(term));
  }

  private toCitation(
    candidate: RetrievalCandidate,
    index: number,
    content: string,
  ): AnswerCitation {
    return {
      index,
      documentId: candidate.documentId,
      documentTitle: candidate.documentTitle,
      chunkId: candidate.chunkId,
      pageNumber: candidate.pageNumber,
      pageIndex: candidate.pageIndex,
      bbox: candidate.bbox,
      layoutType: candidate.layoutType,
      workbookTableStart: candidate.workbookTableStart,
      headingPath: candidate.headingPath,
      content,
      sourceTypes: candidate.sourceTypes ?? [candidate.source],
      finalScore: candidate.finalScore ?? null,
    };
  }

  private formatCitation(citation: AnswerCitation) {
    return formatAnswerCitation(citation);
  }
}

export function formatAnswerCitation(citation: AnswerCitation) {
  const meta = [
    `文档：${citation.documentTitle ?? citation.documentId}`,
    citation.headingPath ? `标题路径：${citation.headingPath}` : null,
    citation.pageNumber != null ? `页码：${citation.pageNumber}` : null,
    citation.layoutType ? `版面类型：${citation.layoutType}` : null,
    citation.sourceTypes?.length
      ? `来源：${citation.sourceTypes.join(',')}`
      : null,
  ]
    .filter(Boolean)
    .join('\n');

  return `[${citation.index}]\n${meta}\n证据：${citation.content}`;
}
