import { ChatPromptTemplate } from '@langchain/core/prompts';

export type GraphExtractionStructuredOutput = {
  entities: Array<{
    name: string;
    type: string;
    chunkId?: string | null;
    confidence?: number;
  }>;
  relations: Array<{
    source: string;
    target: string;
    type: string;
    evidenceText?: string | null;
    chunkId?: string | null;
    confidence?: number;
  }>;
};

export const GRAPH_EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    entities: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          type: { type: 'string' },
          chunkId: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['name', 'type'],
        additionalProperties: false,
      },
    },
    relations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source: { type: 'string' },
          target: { type: 'string' },
          type: { type: 'string' },
          evidenceText: { type: 'string' },
          chunkId: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['source', 'target', 'type'],
        additionalProperties: false,
      },
    },
  },
  required: ['entities', 'relations'],
  additionalProperties: false,
};

export const GRAPH_EXTRACTION_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是知识图谱抽取器。',
      '只抽取给定 chunk 中能被证据支持的实体和关系。',
      '实体字段：name、type、chunkId、confidence。',
      '关系字段：source、target、type、evidenceText、chunkId、confidence。',
      '不要编造文本中不存在的实体或关系。',
    ].join('\n'),
  ],
  ['human', '{payload}'],
]);
