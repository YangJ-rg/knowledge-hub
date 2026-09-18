import type { CodeSymbolEntity } from './entities/code-symbol.entity';

export interface CodeQueryAnchor {
  label: string;
  category: 'domain' | 'page' | 'object' | 'action';
  triggers: string[];
  codeTerms: string[];
}

export interface CodeQueryPlan {
  intent: 'explain' | 'count' | 'list' | 'trace' | 'existence' | 'compare';
  terms: string[];
  anchors: CodeQueryAnchor[];
  phraseTerms: string[];
  requiresIntent: boolean;
  customerServiceIntent: boolean;
  countQuery: boolean;
  identifiers: string[];
  exactIdentifierQuery: boolean;
}

export interface ScoredCodeSymbol {
  symbol: CodeSymbolEntity;
  score: number;
  anchorHits: string[];
}

export interface CodeSearchDiagnostics {
  terms: string[];
  scannedSymbols: number;
  matchedSymbols: number;
  returnedSymbols: number;
  matchedPaths: string[];
  intentAnchors: string[];
  intentCoverage: number;
  topCandidates: Array<{
    path: string;
    symbol: string;
    score: number;
    anchorHits: string[];
  }>;
  repositoryCandidates: Array<{
    repositoryId: string;
    repositoryName: string;
    score: number;
    intentCoverage: number;
    returnedSymbols: number;
  }>;
  repositoryAmbiguous: boolean;
  countQuery: boolean;
  identifiers: string[];
  exactOccurrenceCount: number;
  exactFileCount: number;
  exactSymbolCount: number;
  exactMatchPaths: string[];
}

export interface CodeSearchResult {
  symbols: CodeSymbolEntity[];
  diagnostics: CodeSearchDiagnostics;
  topScore: number;
  queryPlan: CodeQueryPlan;
}

export const QUERY_ANCHORS: CodeQueryAnchor[] = [
  {
    label: '精选/C端',
    category: 'domain',
    triggers: ['精选', 'c端'],
    codeTerms: ['jingxuan', 'mpversion', 'weapp', 'osisinweapp', 'osisin58app'],
  },
  {
    label: '订单详情',
    category: 'page',
    triggers: ['订单详情', '订单详情页', '订单页', '提单页', '下单页'],
    codeTerms: [
      'orderdetail',
      'order-detail',
      'buyorder',
      'buildorder',
      'submitorder',
      'detail',
    ],
  },
  {
    label: '联系客服',
    category: 'object',
    triggers: ['联系客服', '客服', '客户服务'],
    codeTerms: [
      'customerservice',
      'kefu',
      'callkefu',
      'tousu',
      'orderbtntousu',
    ],
  },
  {
    label: '按钮',
    category: 'object',
    triggers: ['按钮', '入口'],
    codeTerms: ['button', 'btn', 'entry', 'orderbtn'],
  },
  {
    label: '点击',
    category: 'action',
    triggers: ['点击', '单击', '点击逻辑'],
    codeTerms: ['click', 'onclick', 'handleclick', 'tousuclick'],
  },
  {
    label: '展示',
    category: 'action',
    triggers: ['展示', '显示', '可见'],
    codeTerms: ['show', 'display', 'visible', 'isshow'],
  },
  {
    label: '失败处理',
    category: 'action',
    triggers: ['失败', '异常', '报错'],
    codeTerms: ['fail', 'failed', 'error', 'exception', 'invalid', 'reject'],
  },
  {
    label: '电话/拨号',
    category: 'action',
    triggers: ['打电话', '拨号', '客服电话'],
    codeTerms: ['tel', 'phone', 'call', 'callkefu', 'telephone'],
  },
];

export const BUSINESS_EXPANSION: Record<string, string[]> = {
  优惠券: [
    'coupon',
    'voucher',
    'promotion',
    'discount',
    'redeem',
    'eligibility',
    'expired',
    'used',
    'limit',
  ],
  不能用: [
    'invalid',
    'disabled',
    'expired',
    'used',
    'noteligible',
    'ineligible',
    'limit',
    'forbidden',
  ],
  失败: ['fail', 'failed', 'error', 'exception', 'invalid', 'reject'],
  退款: ['refund', 'return', 'rollback', 'reverse'],
  库存: ['stock', 'inventory', 'available', 'reserved'],
  登录: ['login', 'signin', 'authenticate', 'authorization', 'token'],
  权限: ['permission', 'authorize', 'role', 'access', 'forbidden'],
  订单: ['order', 'trade', 'payment', 'checkout'],
  客服: ['customerservice', 'kefu', 'callkefu', 'tousu', 'orderbtntousu'],
  联系客服: ['customerservice', 'kefu', 'callkefu', 'tousu', 'orderbtntousu'],
  按钮: ['button', 'btn', 'orderbtn'],
  点击: ['click', 'onclick', 'handleclick', 'tousuclick'],
  订单详情: ['orderdetail', 'order-detail', 'detail'],
  提单: ['buyorder', 'buildorder', 'submitorder', 'checkout'],
  下单: ['buyorder', 'buildorder', 'submitorder', 'checkout'],
  精选: ['jingxuan', 'mpversion', 'weapp', 'osisinweapp'],
  c端: ['weapp', 'mpversion', 'osisinweapp', 'osisin58app'],
  vip: ['vipentry', 'bottomvipbtn', 'vipsalebar', 'isvipuser'],
  展示: ['show', 'display', 'visible', 'entry', 'isshow'],
  入口: ['entry', 'vipentry', 'bottomvipbtn'],
  提示条: ['bar', 'slogan', 'bottomvipbtn', 'vipsalebar', 'vipentry'],
  提示: ['bar', 'slogan', 'bottomvipbtn', 'vipsalebar', 'vipentry'],
};
