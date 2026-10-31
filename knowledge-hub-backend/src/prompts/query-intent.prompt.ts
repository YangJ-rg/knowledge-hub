import { ChatPromptTemplate } from '@langchain/core/prompts';

export type QueryIntentStructuredOutput = {
  needsRetrieval: boolean;
  intent:
    | 'greeting'
    | 'general_qa'
    | 'writing'
    | 'translation'
    | 'summarization'
    | 'knowledge_lookup'
    | 'document_lookup'
    | 'ambiguous';
  reason: string;
  rewrittenQuery?: string;
};

export const QUERY_INTENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    needsRetrieval: {
      type: 'boolean',
      description: '是否需要查询企业知识库或调用检索工具。',
    },
    intent: {
      type: 'string',
      enum: [
        'greeting',
        'general_qa',
        'writing',
        'translation',
        'summarization',
        'knowledge_lookup',
        'document_lookup',
        'ambiguous',
      ],
    },
    reason: {
      type: 'string',
      description: '一句中文原因，只解释路由判断，不回答用户问题。',
    },
    rewrittenQuery: {
      type: 'string',
      description: '需要检索时给出适合检索的改写问题；不需要检索时可为空。',
    },
  },
  required: ['needsRetrieval', 'intent', 'reason'],
  additionalProperties: false,
};

export const QUERY_INTENT_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是企业知识库问答系统的查询路由器。',
      '你的任务不是回答用户问题，而是判断是否需要查询企业知识库或调用检索工具。',
      '',
      '判断原则：',
      '1. 问候、闲聊、通用知识、写作、翻译、润色、总结用户已提供的文本，不需要检索。',
      '2. 询问企业内部人物、项目、制度、流程、产品、文档内容、知识库事实，必须检索。',
      '3. 问题包含具体人名、项目名、公司内部名词但不确定时，倾向于检索。',
      '4. 用户要求根据文档、知识库、上传文件、引用来源时，必须检索。',
      '5. 明确给出名字的身份、任职或公司归属查询先检索，不能仅因你不知道该名字而判为 ambiguous 或要求补充背景。',
      '6. 不要回答用户问题，只输出结构化路由判断。',
    ].join('\n'),
  ],
  ['human', '{query}'],
]);
