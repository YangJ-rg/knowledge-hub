import { Injectable } from '@nestjs/common';
import type { CodeCitation } from '../retrieval/types/answer.types';
import type { CodeSearchDiagnostics } from './code-query.types';

/** 处理可以由索引精确计算的代码问题，避免把数量和清单交给模型猜测。 */
@Injectable()
export class CodeEvidenceOperatorService {
  deterministicAnswer(
    query: string,
    citations: CodeCitation[],
    diagnostics: CodeSearchDiagnostics,
  ) {
    if (
      diagnostics.countQuery &&
      diagnostics.identifiers.length &&
      diagnostics.exactOccurrenceCount !== undefined
    ) {
      const identifier = diagnostics.identifiers.join('、');
      const paths = diagnostics.exactMatchPaths.length
        ? `涉及文件：${diagnostics.exactMatchPaths.join('、')}。`
        : '';
      return `${identifier} 在已同步代码中共涉及 ${diagnostics.exactOccurrenceCount} 处，分布于 ${diagnostics.exactFileCount} 个文件、${diagnostics.exactSymbolCount} 个索引符号。${paths}`;
    }
    if (diagnostics.countQuery && citations.length) {
      const paths = diagnostics.matchedPaths.length
        ? `涉及文件：${diagnostics.matchedPaths.join('、')}。`
        : '';
      return `已同步代码中共定位到 ${citations.length} 个相关索引符号，分布于 ${diagnostics.matchedPaths.length} 个文件；具体接入位置如下。${paths}`;
    }
    if (!citations.length) {
      return `当前已同步代码中没有足以回答“${query}”的可验证证据。`;
    }
    return `结论：已同步源码中可定位到与“${query}”相关的实现 ${citations[0].qualifiedName}。`;
  }
}
