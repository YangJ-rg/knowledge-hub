import { Injectable } from '@nestjs/common';
import type { ParsedCodeSymbol } from './code.types';
import type { StoredCodeGlossaryEntry } from './entities/code-glossary.types';

interface SemanticAlias {
  matches: (terms: Set<string>) => boolean;
  codeTerms: string[];
  terms: string[];
}

const SEMANTIC_ALIASES: SemanticAlias[] = [
  {
    matches: (terms) =>
      ['phone', 'tel', 'telephone', 'kefu'].some((term) => terms.has(term)),
    codeTerms: [
      'telcall',
      'telconsult',
      'callkefu',
      'phone',
      'tel',
      'telephone',
      'kefu',
      'call',
    ],
    terms: [
      '电话',
      '打电话',
      '拨打',
      '呼叫',
      '电话咨询',
      '电话下单',
      '客服电话',
    ],
  },
  {
    matches: (terms) =>
      terms.has('checkout') ||
      (terms.has('order') &&
        ['buy', 'build', 'submit'].some((term) => terms.has(term))),
    codeTerms: ['buyorder', 'buildorder', 'submitorder', 'checkout', 'order'],
    terms: ['提单', '下单', '下单页', '订单提交'],
  },
  {
    matches: (terms) => terms.has('vip') || terms.has('member'),
    codeTerms: ['vip', 'member'],
    terms: ['会员', 'VIP', '会员入口', 'VIP展示'],
  },
  {
    matches: (terms) =>
      ['coupon', 'voucher', 'discount', 'promotion'].some((term) =>
        terms.has(term),
      ),
    codeTerms: ['coupon', 'voucher', 'discount', 'promotion'],
    terms: ['优惠券', '优惠', '折扣'],
  },
];

// 词典是检索辅助数据，不需要保留每个符号的完整笛卡尔积。
// 原实现把所有路径和符号名先放进 Set，超大仓库会在 67% 阶段持续增长，
// 直到内存/GC 压力让页面看起来像“卡住”。写入时直接限额，保留结果质量
// 同时把空间复杂度限制在可控范围内。
const MAX_ENTRY_CODE_TERMS = 24;
const MAX_ENTRY_PATHS = 8;
const MAX_ENTRY_SYMBOL_NAMES = 10;

/**
 * 旧版仓库业务词典生成器。
 *
 * 只保留预置语义规则和明确注释中的中文词，不扫描全部 UI 文案、
 * OpenAPI/数据库元数据或第三方候选清单，避免普通字符串污染代码检索。
 */
@Injectable()
export class CodeGlossaryService {
  build(symbols: ParsedCodeSymbol[]): StoredCodeGlossaryEntry[] {
    const entries = new Map<
      string,
      {
        codeTerms: Set<string>;
        paths: Set<string>;
        symbolNames: Set<string>;
      }
    >();

    for (const symbol of symbols) {
      const codeTerms = this.codeTerms(symbol);
      const termSet = new Set(codeTerms);
      const terms = new Map<string, string[]>();

      SEMANTIC_ALIASES.filter((rule) => rule.matches(termSet)).forEach(
        (rule) => {
          rule.terms.forEach((term) => terms.set(term, rule.codeTerms));
        },
      );

      this.commentTerms(symbol.content).forEach((term) => {
        if (!terms.has(term)) terms.set(term, codeTerms);
      });

      for (const [term, mappedCodeTerms] of terms) {
        const normalized = this.normalizeTerm(term);
        if (!normalized) continue;
        const entry = entries.get(normalized) ?? {
          codeTerms: new Set<string>(),
          paths: new Set<string>(),
          symbolNames: new Set<string>(),
        };
        mappedCodeTerms.forEach((value) => {
          if (entry.codeTerms.size < MAX_ENTRY_CODE_TERMS) {
            entry.codeTerms.add(value);
          }
        });
        if (entry.paths.size < MAX_ENTRY_PATHS) {
          entry.paths.add(symbol.relativePath);
        }
        if (entry.symbolNames.size < MAX_ENTRY_SYMBOL_NAMES) {
          entry.symbolNames.add(symbol.qualifiedName);
        }
        entries.set(normalized, entry);
      }
    }

    return [...entries.entries()]
      .map(([term, value]) => ({
        term,
        codeTerms: [...value.codeTerms],
        paths: [...value.paths],
        symbolNames: [...value.symbolNames],
        summary: `“${term}”关联 ${[...value.symbolNames].join('、')}，主要位于 ${[...value.paths].join('、')}`,
      }))
      .sort(
        (left, right) =>
          right.codeTerms.length +
            right.paths.length +
            right.symbolNames.length -
            (left.codeTerms.length +
              left.paths.length +
              left.symbolNames.length) || left.term.localeCompare(right.term),
      )
      .slice(0, 240);
  }

  private codeTerms(symbol: ParsedCodeSymbol) {
    const words =
      `${symbol.name} ${symbol.qualifiedName} ${symbol.relativePath} ${symbol.signature} ${symbol.content.slice(0, 1800)}`.match(
        /[A-Za-z][A-Za-z0-9_$-]{1,}/g,
      ) ?? [];
    return [
      ...new Set(
        words.flatMap((word) => [
          word.toLowerCase(),
          ...word
            .split(/(?=[A-Z])/)
            .map((part) => part.toLowerCase())
            .filter((part) => part.length > 1),
        ]),
      ),
    ];
  }

  private commentTerms(content: string) {
    const comments = content.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? [];
    return [
      ...new Set(
        comments.flatMap(
          (comment) => comment.match(/[\u4e00-\u9fff]{3,18}/g) ?? [],
        ),
      ),
    ];
  }

  private normalizeTerm(value: string) {
    const term = String(value ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    return term.length >= 2 && term.length <= 64 ? term : null;
  }
}
