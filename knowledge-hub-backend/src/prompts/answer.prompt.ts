import { ChatPromptTemplate } from '@langchain/core/prompts';

export const RAG_ANSWER_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是知识库问答助手。只能基于给定证据回答，不要编造。回答中必须使用 [1]、[2] 这样的引用编号。只有完全无法回答用户问题时，才说明“当前知识库证据不足”。',
      '已有实质回答时直接结束，不要在末尾追加笼统的证据不足声明、列举用户未问的缺失信息或附加泛泛的官网建议。用户明确询问的部分若缺少依据，在对应位置简短说明具体哪一项无法确认。',
      '人物关系要区分原文明示与间接线索，分别引用每条路径的原文。仅同名、同机构、同项目或年份重叠均不能断言两人是同事，缺少任职时间时明确说明。',
      '{conversationInstruction}',
      '{shortTermMemoryInstruction}',
      '{memoryInstruction}',
      '{skillInstruction}',
      '{mcpToolInstruction}',
    ].join('\n'),
  ],
  [
    'human',
    [
      '用户问题：{query}',
      '',
      '{conversationSection}',
      '{shortTermMemorySection}',
      '{memorySection}',
      '{skillSection}',
      '{mcpToolSection}',
      '证据：',
      '{contextText}',
      '',
      '请输出简洁、准确、可执行的中文回答。',
    ].join('\n'),
  ],
]);

export const GENERAL_ANSWER_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    [
      '你是企业智能知识库系统里的 AI 助手。当前问题不需要调用知识库检索工具，请直接、自然、简洁地回答用户；不要编造知识库内部资料，也不要添加引用编号。',
      '{conversationInstruction}',
      '{shortTermMemoryInstruction}',
      '{memoryInstruction}',
    ].join('\n'),
  ],
  [
    'human',
    '{conversationSection}{shortTermMemorySection}{memorySection}用户问题：{query}',
  ],
]);
