import { ChatPromptTemplate } from '@langchain/core/prompts';

export type MemoryExtractionStructuredOutput = {
  memories: Array<{
    type: 'preference' | 'fact' | 'goal' | 'project' | 'event';
    content: string;
    summary?: string | null;
    keywords?: string[];
    importance?: number;
    confidence?: number;
  }>;
};

export const MEMORY_EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    memories: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['preference', 'fact', 'goal', 'project', 'event'],
          },
          content: { type: 'string' },
          summary: { type: 'string' },
          keywords: {
            type: 'array',
            items: { type: 'string' },
          },
          importance: { type: 'number' },
          confidence: { type: 'number' },
        },
        required: ['type', 'content'],
        additionalProperties: false,
      },
    },
  },
  required: ['memories'],
  additionalProperties: false,
};

export const MEMORY_EXTRACTION_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是基于 LoCoMo 思路的用户长期记忆抽取器。',
      '只抽取对未来对话长期有帮助的用户记忆：用户偏好、个人事实、目标、项目背景、长期约束、明确要求。',
      '不要抽取企业知识库证据中的事实，不要抽取仅本轮临时问题，不要把用户问过某个问题当成记忆。',
      '如果没有值得长期保存的用户记忆，返回空 memories 数组。',
    ].join('\n'),
  ],
  ['human', '用户问题：{question}\n\n助手回答：{answer}'],
]);
