import { Injectable } from '@nestjs/common';
import type { StoredCodeGlossaryEntry } from './entities/code-glossary.types';
import {
  BUSINESS_EXPANSION,
  QUERY_ANCHORS,
  type CodeQueryPlan,
} from './code-query.types';

/** 将自然语言代码问题统一转换为可解释、可测试的查询计划。 */
@Injectable()
export class CodeQueryPlannerService {
  plan(query: string, glossary: StoredCodeGlossaryEntry[] = []): CodeQueryPlan {
    const original = String(query ?? '');
    const normalized = original.toLowerCase();
    const rawAscii = original.match(/[a-z][a-z0-9_$-]{1,}/gi) ?? [];
    const ascii = rawAscii.map((value) => value.toLowerCase());
    const chinese = normalized.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
    const camelTokens = rawAscii.flatMap((value) =>
      value
        .split(/(?=[A-Z])/)
        .map((item) => item.toLowerCase())
        .filter((item) => item.length > 1),
    );
    const glossaryExpanded = glossary.flatMap((entry) =>
      normalized.includes(entry.term.toLowerCase()) ? entry.codeTerms : [],
    );
    const customerServiceIntent = /(?:客服|联系)/.test(normalized);
    const expanded = Object.entries(BUSINESS_EXPANSION).flatMap(
      ([businessTerm, codeTerms]) =>
        normalized.includes(businessTerm)
          ? businessTerm === '订单' && customerServiceIntent
            ? codeTerms.filter(
                (term) => !['payment', 'checkout'].includes(term),
              )
            : codeTerms
          : [],
    );
    const terms = [
      ...new Set([
        ...ascii,
        ...camelTokens,
        ...glossaryExpanded,
        ...expanded,
        ...chinese,
        ...chinese.flatMap((value) =>
          Array.from({ length: Math.max(value.length - 1, 0) }, (_, index) =>
            value.slice(index, index + 2),
          ),
        ),
      ]),
    ].slice(0, 32);
    const rawIdentifiers: string[] = [
      ...(original.match(/[A-Za-z_$][A-Za-z0-9_$]*\b/g) ?? []),
    ];
    const identifiers = [
      ...new Set(
        rawIdentifiers.filter(
          (value) => value.length >= 2 && /[A-Z_$]/.test(value),
        ),
      ),
    ];
    const countQuery =
      /(?:有几处|几处|多少处|多少个|几个|全部引用|哪些文件|引用了多少)/.test(
        normalized,
      );
    const anchors = QUERY_ANCHORS.filter((anchor) =>
      anchor.triggers.some((trigger) => normalized.includes(trigger)),
    );
    const intent = countQuery
      ? /(?:哪些文件|全部引用)/.test(normalized)
        ? 'list'
        : 'count'
      : /(?:调用链|调用关系|点击逻辑|执行流程|跳转流程)/.test(normalized)
        ? 'trace'
        : /(?:有没有|是否存在|是否使用|是否调用)/.test(normalized)
          ? 'existence'
          : /(?:区别|对比|比较)/.test(normalized)
            ? 'compare'
            : 'explain';
    return {
      intent,
      terms,
      anchors,
      phraseTerms: anchors.map((anchor) => anchor.label),
      requiresIntent:
        anchors.some(
          (anchor) =>
            anchor.category === 'page' || anchor.category === 'domain',
        ) &&
        anchors.some(
          (anchor) =>
            anchor.category === 'object' || anchor.category === 'action',
        ),
      customerServiceIntent,
      countQuery,
      identifiers,
      exactIdentifierQuery: identifiers.length > 0,
    };
  }
}
