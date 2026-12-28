import contentMessages from '../i18n/messages/content.js';

export const enumerationGroups = [
  group(
    'retrieval-mode',
    '检索模式',
    'mode',
    '控制一次问答请求希望采用哪一种检索入口。显式模式优先于自动路由规则。',
    'knowledge-hub-backend/src/retrieval/types/retrieval.types.ts',
    [
      value('auto', '自动选择',
        '不强制指定检索工具，由系统配置和问题特征决定最终计划。',
        '默认开启 Agentic RAG 时选择智能体检索；否则根据关系信号和用户上下文在混合检索与图谱检索之间路由。', true, 20),
      value('hybrid', '混合检索',
        '强制使用向量语义召回与 BM25 关键词召回。',
        '适合制度、条款、描述性知识等以文本内容匹配为主的问题，不主动加入图谱召回。', true, 20),
      value('graph', '图谱检索',
        '强制从 Neo4j 知识图谱召回实体和关系证据。',
        '适合负责人、归属、上下游、因果关系和实体连接问题。', true, 20),
      value('agentic', '智能体检索',
        '让 Planner 按问题选择 semantic、keyword、graph 等工具并判断证据是否充分。',
        '适合复杂问题或需要多轮、组合式检索的问题，执行成本通常高于固定检索计划。', true, 30),
    ],
  ),
  group(
    'retrieval-plan',
    '检索执行计划',
    'plan',
    '系统完成路由后实际执行的内部检索计划。mode 是调用方偏好，plan 是系统最终决策。',
    'knowledge-hub-backend/src/retrieval/retrieval-router.service.ts',
    [
      value('direct', '直接回答',
        '判定当前问题不需要查询知识库。',
        '用于问候、致谢、文本改写、用户记忆问题等场景，检索统计和 citations 为空。', false, 10),
      value('hybridOnly', '仅混合检索',
        '执行向量召回和 BM25 关键词召回，然后进行融合与精排。',
        '由 mode=hybrid 直接产生，也可能由 auto 在没有图谱关系信号时产生。'),
      value('graphOnly', '仅图谱检索',
        '只执行 Neo4j 图谱召回。',
        '由 mode=graph 直接产生，也可能由 auto 在存在关系信号但没有用户上下文时产生。'),
      value('hybridThenGraph', '混合检索后补充图谱',
        '先执行文本混合召回，再加入图谱关系证据。',
        '未指定更具体检索模式时，由服务端根据问题和用户上下文自动选择。'),
      value('agentic', '智能体计划',
        '由 Planner 多轮选择并调用检索工具。',
        '由 mode=agentic 或启用了智能体默认路由的 auto 模式产生。', false, 10),
    ],
  ),
  group(
    'answer-confidence',
    '回答置信等级',
    'confidence',
    '表示当前回答获得的证据支持程度，不等同于模型对事实正确率的数学概率。完整计算规则参见[回答置信等级评分](./scoring-system.md#answer-confidence)。',
    'knowledge-hub-backend/src/retrieval/types/answer.types.ts',
    [
      value('high', '高', '回答拥有较充分的知识库证据。', '当前规则中至少存在 2 条有效 citations 时返回。'),
      value('medium', '中', '回答有一定支持，但证据数量有限或未进入知识库检索。', '只有 1 条有效引用，或者走 direct 分支时返回。'),
      value('low', '低', '当前回答缺少足够证据。', '证据不足、没有有效引用或系统进入拒答状态时返回。'),
    ],
  ),
  group(
    'fallback-reason',
    '回答降级原因',
    'fallbackReason',
    '说明为什么没有走正常的大模型证据回答流程。没有降级时该字段为空。',
    'knowledge-hub-backend/src/retrieval/answer-generation.service.ts',
    [
      value('insufficient_evidence', '知识库证据不足', '检索结果无法可靠支持用户问题。', '不调用回答模型，直接输出证据不足提示。'),
      value('llm_disabled', '回答模型未启用', '模型能力被配置关闭或缺少必要凭据。', '使用已有证据生成本地抽取式摘要。'),
      value('provider_error', '模型服务异常', '模型供应方调用失败、超时或返回异常。', '记录错误并降级为抽取式摘要，尽量保持 SSE 正常结束。'),
    ],
  ),
  group(
    'sse-stage',
    'SSE 状态阶段',
    'stage',
    'data-status 事件携带的瞬时阶段，用于前端展示当前处理状态。',
    'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
    [
      value('start', '请求开始', 'SSE 流已建立并开始处理本轮问题。', '前端可以进入回答准备状态。'),
      value('context_compressing', '正在压缩上下文', '会话历史达到阈值，正在生成或更新滚动摘要。', '前端在最新助手消息下展示“正在压缩上下文”。'),
      value('context_ready', '上下文已就绪', '上下文压缩已经完成，或者失败后已切换到降级上下文。', '前端移除压缩提示；该状态不代表压缩一定成功。'),
    ],
  ),
  group(
    'compression-phase',
    '上下文压缩执行结果',
    'compression.phase',
    '进一步描述一次上下文压缩任务的生命周期结果。',
    'knowledge-hub-backend/src/conversation-context/conversation-context.service.ts',
    [
      value('started', '已开始', '压缩任务已经进入执行阶段。', '与 stage=context_compressing 一起发送。'),
      value('completed', '已完成', '新摘要已经生成并成功保存。', '随后发送 stage=context_ready。'),
      value('failed', '执行失败', '压缩过程发生异常并启用保留最近消息的降级策略。', '不会阻断本轮回答，随后仍发送 stage=context_ready。'),
    ],
  ),
  group(
    'compression-reason',
    '上下文压缩触发原因',
    'compression.reason',
    '说明本次压缩由完整模型输入预算超限触发。',
    'knowledge-hub-backend/src/conversation-context/conversation-context.service.ts',
    [
      value('prompt_budget', '实际输入超限', '检索和工具执行后，完整模型输入超过预算。', '压缩历史并重新检查预算后再回答。'),
    ],
  ),
  group(
    'short-memory-type',
    '短时记忆类型',
    'memory.type',
    '区分当前会话中需要短期保留的不同工作状态。',
    'knowledge-hub-backend/src/memory/short-term-memory.types.ts',
    [
      value('entity', '当前对象', '本轮对话正在讨论的人、组织、文档或业务对象。', '帮助后续“它”“该部门”等指代表达恢复上下文。'),
      value('constraint', '临时约束', '用户在当前会话要求持续遵守的限制。', '例如回答语言、格式、范围或不要执行的操作。'),
      value('decision', '已做决定', '会话中已经确认的选择或方案。', '避免后续轮次重复讨论或采用相互冲突的决定。'),
      value('task', '待办任务', '当前会话尚未完成的下一步事项。', '用于维持跨轮任务连续性。'),
      value('correction', '用户纠正', '用户对前文事实、称呼或要求作出的修正。', '召回排序时具有额外权重，防止继续沿用已被否定的信息。'),
      value('fact', '会话事实', '仅在当前会话需要使用的背景事实。', '不会自动升级为跨会话长期记忆。'),
    ],
  ),
  group(
    'upload-task-status',
    '文档上传任务状态',
    'uploadTask.status',
    '表示从客户端上传文件到文档创建完成的当前处理阶段。',
    'knowledge-hub-backend/src/document/entities/document-upload-task.entity.ts',
    [
      value('uploading', '正在上传', '任务已创建，客户端正在发送文件。', '默认进度为 15%，属于活动任务。'),
      value('parsing', '正在解析', '服务端已经收到文件并提取正文、表格和图片。', '默认进度为 45%，属于活动任务。'),
      value('saving', '正在保存', '解析完成，正在保存原文件和草稿文档。', '默认进度为 80%，属于活动任务。'),
      value('success', '上传成功', '文件已经解析并创建文档。', '进度为 100%，包含 documentId，前端随后从任务模块移除。'),
      value('failed', '上传失败', '上传、解析或保存阶段发生异常。', '进度为 100%，包含 errorMessage，允许重新上传或删除记录。', false, 10),
    ],
  ),
  group(
    'document-status',
    '文档状态',
    'document.status',
    '控制文档是否仍在编辑、可以进入知识检索，或者已经归档。接口中使用数字值。',
    'knowledge-hub-backend/src/document/entities/document.entity.ts',
    [
      value('0', '草稿 Draft', '文档已创建但尚未发布。', '不会进入正式的知识检索索引。', false, 0, ['Draft']),
      value('1', '已发布 Published', '文档已发布并可作为知识来源。', '发布或内容变化时会触发检索 Pipeline 构建。', false, 0, ['Published']),
      value('2', '已归档 Archived', '文档已经退出使用。', '不会作为知识被检索。', false, 0, ['Archived']),
    ],
  ),
];

export const enumerationEntries = enumerationGroups.flatMap((item) =>
  item.values.map((candidate) => ({
    ...candidate,
    groupId: item.id,
    groupTitle: item.title,
    field: item.field,
    sectionId: sectionId(item.field, candidate.value),
  })),
);

export const enumerationMarkdown = buildEnumerationMarkdown();

function group(id, title, field, description, source, values) {
  return { id, title, field, description, source, values };
}

function value(
  valueText,
  chinese,
  meaning,
  behavior,
  linkInText = false,
  autoLinkPriority = 0,
  aliases = [],
) {
  return {
    value: valueText,
    chinese,
    meaning,
    behavior,
    linkInText,
    autoLinkPriority,
    aliases,
  };
}

export function enumerationLabel(item, t) {
  return t(`content.enum.${item.groupId}.${item.value}.label`);
}

export function buildEnumerationMarkdown(t = (key) => contentMessages[key].zh) {
  const lines = [
    `# ${t('content.guide.enums')}`,
    '',
    t('content.enum.intro'),
    '',
  ];

  for (const item of enumerationGroups) {
    lines.push(
      `## ${t(`content.enum.${item.id}.title`)}`,
      '',
      `**${t('content.docs.field')}** \`${item.field}\``,
      '',
      t(`content.enum.${item.id}.description`),
      '',
      `**${t('content.docs.source')}** \`${item.source}\``,
      '',
    );
    for (const candidate of item.values) {
      const key = `content.enum.${item.id}.${candidate.value}`;
      lines.push(
        `### ${item.field}: ${candidate.value}`,
        '',
        `**${t('content.enum.label')}** ${t(`${key}.label`)}`,
        '',
        `**${t('content.docs.value')}** ${t(`${key}.meaning`)}`,
        '',
        `**${t('content.docs.behavior')}** ${t(`${key}.behavior`)}`,
        '',
      );
      if (candidate.aliases.length) {
        lines.push(`**${t('content.docs.variants')}** ${candidate.aliases.map((alias) => `\`${alias}\``).join(t('content.docs.separator'))}`, '');
      }
    }
  }
  return lines.join('\n');
}

function sectionId(field, valueText) {
  return `${field}: ${valueText}`
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}
