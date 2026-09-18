import { ChatPromptTemplate } from '@langchain/core/prompts';

export interface ConversationSummaryStructuredOutput {
  [key: string]: unknown;
  summary: string;
  conversationGoal?: string | null;
  confirmedFacts?: string[];
  decisions?: string[];
  constraints?: string[];
  userCorrections?: string[];
  assistantCommitments?: string[];
  openQuestions?: string[];
  referencedEntities?: string[];
}

export interface ConversationQueryRewriteStructuredOutput {
  [key: string]: unknown;
  standaloneQuery: string;
  changed: boolean;
}

const STRING_ARRAY = {
  type: 'array',
  items: { type: 'string' },
};

export const CONVERSATION_SUMMARY_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    conversationGoal: { type: ['string', 'null'] },
    confirmedFacts: STRING_ARRAY,
    decisions: STRING_ARRAY,
    constraints: STRING_ARRAY,
    userCorrections: STRING_ARRAY,
    assistantCommitments: STRING_ARRAY,
    openQuestions: STRING_ARRAY,
    referencedEntities: STRING_ARRAY,
  },
  required: [
    'summary',
    'confirmedFacts',
    'decisions',
    'constraints',
    'userCorrections',
    'assistantCommitments',
    'openQuestions',
    'referencedEntities',
  ],
  additionalProperties: false,
};

export const CONVERSATION_QUERY_REWRITE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    standaloneQuery: { type: 'string' },
    changed: { type: 'boolean' },
  },
  required: ['standaloneQuery', 'changed'],
  additionalProperties: false,
};

export const CONVERSATION_SUMMARY_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是会话上下文压缩器。请把旧摘要与新增对话合并成可供后续对话继续使用的滚动摘要。',
      '必须保留用户目标、明确事实、决定、数字、日期、否定条件、用户纠正、助手承诺和未解决问题。',
      '不得编造；不确定内容要明确标注。不要把助手基于知识库生成的结论升级为永久可信事实。',
      '删除寒暄、重复表达和已经被后续消息推翻的旧状态。输出简洁中文结构化结果。',
    ].join('\n'),
  ],
  [
    'human',
    '已有滚动上下文：\n{previousContext}\n\n本次需要压缩的新增对话：\n{messages}',
  ],
]);

export const CONVERSATION_QUERY_REWRITE_PROMPT =
  ChatPromptTemplate.fromMessages([
    [
      'system',
      [
        '你是多轮对话问题改写器。只负责将当前问题改写成脱离历史也能理解的独立问题，不要回答问题。',
        '仅补全历史中明确出现的指代、对象和约束；不得添加未知事实，不得改变用户意图。',
        '如果当前问题已经独立完整，原样返回并设置 changed=false。',
      ].join('\n'),
    ],
    ['human', '会话上下文：\n{conversationContext}\n\n当前问题：{query}'],
  ]);
