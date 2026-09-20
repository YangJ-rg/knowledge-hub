import { ChatPromptTemplate } from '@langchain/core/prompts';

export type ShortTermMemoryExtractionStructuredOutput = {
  operations: Array<{
    action: 'upsert' | 'delete';
    type: 'entity' | 'constraint' | 'decision' | 'task' | 'correction' | 'fact';
    key: string;
    content: string;
    keywords: string[];
    importance: number;
    confidence: number;
  }>;
};

/**
 * 短时记忆 LLM 抽取结果的 JSON Schema。
 *
 * 该 Schema 会传给 LangChain `withStructuredOutput()`，用于约束模型返回可以被
 * `ShortTermMemoryService` 直接解析的结构化对象。它只定义输出的数据形状，不负责
 * 判断哪些内容值得保存；抽取范围和取舍规则由系统提示词决定，服务层还会对结果做
 * key 标准化、文本截断、分数裁剪和非法操作过滤。
 *
 * 顶层对象只有 `operations`：每个元素表示对当前会话 Redis Hash 中一条短时记忆
 * 执行新增/覆盖或删除。没有需要变更的记忆时，模型应返回 `{ operations: [] }`。
 */
export const SHORT_TERM_MEMORY_EXTRACTION_SCHEMA: Record<string, unknown> = {
  // 模型输出的根节点必须是 JSON 对象，不能直接返回数组或自然语言。
  type: 'object',
  properties: {
    // 本轮问答识别出的记忆变更列表；数组顺序不表达执行优先级。
    operations: {
      type: 'array',
      items: {
        // 每个数组元素描述针对一个稳定记忆 key 的单次变更。
        type: 'object',
        properties: {
          // upsert：key 不存在时新增，已存在时用新内容覆盖；delete：删除该 key。
          action: { type: 'string', enum: ['upsert', 'delete'] },
          // 记忆的业务分类，用于召回排序、提示词展示和后续管理。
          type: {
            type: 'string',
            enum: [
              // 当前会话正在讨论、后续可能被代词指代的对象，如文件、项目或模块。
              'entity',
              // 仅在当前会话生效的要求或限制，如回答语言、格式、范围和禁止项。
              'constraint',
              // 当前会话已经确认的方案、技术选型或处理方式。
              'decision',
              // 后续仍需完成、跟进或继续处理的事项。
              'task',
              // 用户对先前说法的纠正；后续上下文应优先采用纠正后的内容。
              'correction',
              // 后续几轮需要引用、但不应升级为跨会话长期记忆的会话内事实。
              'fact',
            ],
          },
          // Redis Hash field 的逻辑标识。应稳定、简短，并使用小写英文和点号分层。
          // 同一概念更新时应复用原 key，例如 constraint.answer_language。
          key: { type: 'string' },
          // 记忆正文。upsert 时描述需要保留的信息；服务层最终限制为 1000 字符。
          // delete 也按统一输出结构要求提供该字段，但删除操作实际按 key 定位。
          content: { type: 'string' },
          // 从正文提炼的轻量召回词，后续用于计算当前问题与该记忆的相关性。
          keywords: { type: 'array', items: { type: 'string' } },
          // 0..1 的保留价值：越高表示该信息越值得保留并优先召回。
          // Schema 只要求 number，服务层会把超出范围的值裁剪到 0..1。
          importance: { type: 'number' },
          // 0..1 的抽取可信度：越高表示该记忆越接近用户的明确陈述，而非推测。
          // Schema 只要求 number，服务层会把超出范围的值裁剪到 0..1。
          confidence: { type: 'number' },
        },
        // 统一要求所有字段存在，使模型输出形状稳定，避免消费方处理缺失字段。
        required: [
          'action',
          'type',
          'key',
          'content',
          'keywords',
          'importance',
          'confidence',
        ],
        // 禁止模型在单条操作中添加 Schema 未声明的解释性或临时字段。
        additionalProperties: false,
      },
    },
  },
  // 顶层必须显式返回 operations；无操作时返回空数组而不是省略该字段。
  required: ['operations'],
  // 顶层只接受 operations，避免模型混入 summary、reasoning 等额外内容。
  additionalProperties: false,
};

export const SHORT_TERM_MEMORY_EXTRACTION_PROMPT =
  ChatPromptTemplate.fromMessages([
    [
      'system',
      [
        '你是当前会话的短时工作记忆抽取器。',
        '只保存后续几轮仍可能用到的实体指代、临时约束、已确认决定、待办、用户纠正和会话内事实。',
        '不要复制完整问答，不要保存知识库证据或助手自行推断的企业事实，不要保存跨会话的长期用户偏好。',
        'key 必须稳定、简短，使用小写英文和点号，例如 constraint.answer_language、entity.current_document。',
        '如果新信息修正已有记忆，使用相同 key 执行 upsert；如果用户要求忘记某项，使用 delete。',
        '没有值得保存或删除的信息时返回空 operations。',
      ].join('\n'),
    ],
    [
      'human',
      '当前短时记忆：\n{existingMemories}\n\n用户问题：{question}\n\n助手回答：{answer}',
    ],
  ]);
