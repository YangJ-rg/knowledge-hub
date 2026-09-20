import projectOverview from './content/project-overview.md?raw';
import knowledgeBaseIngestion from './content/knowledge-base-ingestion.md?raw';
import knowledgeBaseRetrieval from './content/knowledge-base-retrieval.md?raw';
import codeRepositoryIngestion from './content/code-repository-ingestion.md?raw';
import codeRepositoryRetrieval from './content/code-repository-retrieval.md?raw';
import askSseFlow from './content/ask-sse-flow.md?raw';
import askSseNodes from './content/ask-sse-nodes.md?raw';
import askContextMemory from './content/ask-context-memory.md?raw';
import conversationContextCompression from './content/conversation-context-compression.md?raw';
import shortTermMemory from './content/short-term-memory.md?raw';
import documentUploadTasks from './content/document-upload-tasks.md?raw';
import uploadParseFlow from './content/upload-parse-flow.md?raw';
import documentPublishFlow from './content/document-publish-flow.md?raw';
import parserMarkdownConversion from './content/parser-markdown-conversion.md?raw';
import mineruIntegrationPlan from './content/mineru-integration-plan.md?raw';
import neo4jKgIntegration from './content/neo4j-kg-integration.md?raw';
import semanticVectorRetrieval from './content/semantic-vector-retrieval.md?raw';
import langfuseEvaluation from './content/langfuse-evaluation.md?raw';
import ragEvaluationTutorial from './content/rag-evaluation-tutorial.md?raw';
import scoringSystem from './content/scoring-system.md?raw';
import codeBusinessQa from './content/code-business-qa.md?raw';
import agentSecurity from './content/agent-security.md?raw';
import { glossaryMarkdown } from './glossary';
import { enumerationMarkdown } from './enumerations';

const reviewedAt = '2026-08-17';

export const documentationCategories = [
  { key: 'overview', label: '项目导览' },
  { key: 'ai-qa', label: '智能问答' },
  { key: 'memory', label: '上下文与记忆' },
  { key: 'documents', label: '文档处理' },
  { key: 'graph', label: '知识图谱' },
  { key: 'observability', label: '可观测性' },
];

export const documentationItems = [
  {
    slug: 'project-overview',
    title: '项目流程图总览',
    category: 'overview',
    summary: '用一张总流程图了解知识库、代码库和问答链路，并通过叶子节点跳转到相关专题菜单。',
    tags: ['流程图', '架构', '入门'],
    relatedCode: ['knowledge-hub-frontend/src', 'knowledge-hub-backend/src'],
    lastReviewed: reviewedAt,
    content: projectOverview,
  },
  {
    slug: 'knowledge-base-ingestion',
    title: '知识库入库构建流程',
    category: 'overview',
    summary: '从文档上传、解析、切片到向量、关键词和图谱索引构建。',
    tags: ['知识库', '入库', '解析', '索引', '流程图'],
    relatedCode: ['knowledge-hub-backend/src/document', 'knowledge-hub-backend/src/pipeline'],
    lastReviewed: reviewedAt,
    content: knowledgeBaseIngestion,
  },
  {
    slug: 'knowledge-base-retrieval',
    title: '知识库检索流程',
    category: 'overview',
    summary: '从问题改写、混合检索和权限过滤到引用证据与流式回答。',
    tags: ['知识库', '检索', 'RAG', '混合检索', '流程图'],
    relatedCode: ['knowledge-hub-backend/src/retrieval', 'knowledge-hub-backend/src/pipeline'],
    lastReviewed: reviewedAt,
    content: knowledgeBaseRetrieval,
  },
  {
    slug: 'code-repository-ingestion',
    title: '代码库入库构建流程',
    category: 'overview',
    summary: '从 Git 同步、静态解析到符号、关系和多来源业务词索引。',
    tags: ['代码库', '同步', '静态解析', '业务词', '流程图'],
    relatedCode: ['knowledge-hub-backend/src/code', 'knowledge-hub-backend/src/code/code-sync.service.ts'],
    lastReviewed: reviewedAt,
    content: codeRepositoryIngestion,
  },
  {
    slug: 'code-repository-retrieval',
    title: '代码库检索流程',
    category: 'overview',
    summary: '从仓库选择、符号评分到静态调用链和源码证据回答。',
    tags: ['代码库', '符号检索', '评分', '调用链', '流程图'],
    relatedCode: ['knowledge-hub-backend/src/code', 'knowledge-hub-backend/src/retrieval/document-ask.service.ts'],
    lastReviewed: reviewedAt,
    content: codeRepositoryRetrieval,
  },
  {
    slug: 'glossary',
    title: '英文术语字典',
    category: 'overview',
    summary: '集中解释文档中的英文缩写、技术术语及其在当前项目中的用途。',
    tags: ['术语', '字典', '英文缩写', '入门'],
    relatedCode: ['knowledge-hub-frontend/src/docs/glossary.js'],
    lastReviewed: reviewedAt,
    content: glossaryMarkdown,
  },
  {
    slug: 'enumerations',
    title: '枚举值字典',
    category: 'overview',
    summary: '按字段解释接口参数、检索计划、状态和错误原因等固定取值。',
    tags: ['枚举', '参数', '状态', 'mode', 'auto', 'hybrid', 'graph', 'agentic'],
    relatedCode: ['knowledge-hub-frontend/src/docs/enumerations.js'],
    lastReviewed: reviewedAt,
    content: enumerationMarkdown,
  },
  {
    slug: 'ask-sse-flow',
    title: '智能问答 SSE 完整链路',
    category: 'ai-qa',
    summary: '从 GET /chat/ask/sse 到检索、生成、持久化和记忆更新的完整流程。',
    tags: ['SSE', 'RAG', '检索', '流式回答'],
    relatedCode: [
      'knowledge-hub-backend/src/chat/chat.controller.ts',
      'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
    ],
    lastReviewed: reviewedAt,
    content: askSseFlow,
  },
  {
    slug: 'agent-security',
    title: 'Agent 安全与可靠性',
    category: 'ai-qa',
    summary: '身份权限、Prompt Injection、防越权检索、工具预算、输出脱敏、代码库隔离和审计链路。',
    tags: ['Agent', '安全', 'Prompt Injection', 'RBAC', '审计'],
    relatedCode: [
      'knowledge-hub-backend/src/security',
      'knowledge-hub-backend/src/retrieval/agentic',
      'knowledge-hub-backend/src/common/security',
    ],
    lastReviewed: '2026-09-08',
    content: agentSecurity,
  },
  {
    slug: 'ask-sse-nodes',
    title: '智能问答流程节点详解',
    category: 'ai-qa',
    summary: '逐节点说明 SSE 问答链路的职责、输入输出、异常边界和代码位置。',
    tags: ['SSE', '流程节点', 'RAG', '检索', '源码定位'],
    relatedCode: [
      'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
      'knowledge-hub-backend/src/chat/chat.service.ts',
    ],
    lastReviewed: reviewedAt,
    content: askSseNodes,
  },
  {
    slug: 'code-business-qa',
    title: '代码业务问答',
    category: 'ai-qa',
    summary: '用代码证据回答业务问题，并展示可点击的静态调用链和源码片段。',
    tags: ['代码问答', '调用链', 'Java', 'Vue', 'React', 'TypeScript', 'Node'],
    relatedCode: [
      'knowledge-hub-backend/src/code',
      'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
      'knowledge-hub-frontend/src/views/AiQaPage.vue',
    ],
    lastReviewed: '2026-08-21',
    content: codeBusinessQa,
  },
  {
    slug: 'ask-context-memory',
    title: '智能问答中的上下文与记忆',
    category: 'memory',
    summary: '集中查看问答前加载、提示词注入、回答后更新和全部记忆模型实现。',
    tags: ['智能问答', '上下文', '短时记忆', '长期记忆', '提示词'],
    relatedCode: [
      'knowledge-hub-backend/src/conversation-context',
      'knowledge-hub-backend/src/memory',
    ],
    lastReviewed: reviewedAt,
    content: askContextMemory,
  },
  {
    slug: 'conversation-context-compression',
    title: '多轮会话上下文压缩',
    category: 'memory',
    summary: '滚动摘要、Token 预算、问题改写和前端压缩状态的工作方式。',
    tags: ['上下文压缩', 'Token', '滚动摘要'],
    relatedCode: ['knowledge-hub-backend/src/conversation-context'],
    lastReviewed: reviewedAt,
    content: conversationContextCompression,
  },
  {
    slug: 'short-term-memory',
    title: '会话短时记忆',
    category: 'memory',
    summary: 'Redis 短时记忆的数据结构、召回、写入、过期和降级策略。',
    tags: ['Redis', '短时记忆', '会话'],
    relatedCode: ['knowledge-hub-backend/src/short-term-memory'],
    lastReviewed: reviewedAt,
    content: shortTermMemory,
  },
  {
    slug: 'document-upload-tasks',
    title: '文档上传任务',
    category: 'documents',
    summary: '上传任务的生命周期、刷新恢复、失败重试和记录清理。',
    tags: ['上传任务', '重试', '状态'],
    relatedCode: ['knowledge-hub-backend/src/document'],
    lastReviewed: reviewedAt,
    content: documentUploadTasks,
  },
  {
    slug: 'upload-parse-flow',
    title: '上传与解析全链路',
    category: 'documents',
    summary: '文件校验、对象存储、正文解析和文档数据落库流程。',
    tags: ['文件上传', '解析', 'RustFS'],
    relatedCode: ['knowledge-hub-backend/src/document/document.service.ts'],
    lastReviewed: reviewedAt,
    content: uploadParseFlow,
  },
  {
    slug: 'document-publish-flow',
    title: '文档发布与索引构建',
    category: 'documents',
    summary: '从发布状态更新、消息投递到 RAG、全文检索和知识图谱索引构建。',
    tags: ['文档发布', '索引构建', 'RabbitMQ', 'RAG', '知识图谱', '流程图'],
    relatedCode: [
      'knowledge-hub-backend/src/document/document.service.ts',
      'knowledge-hub-backend/src/mq',
      'knowledge-hub-frontend/src/views/DocumentManagementPage.vue',
    ],
    lastReviewed: reviewedAt,
    content: documentPublishFlow,
  },
  {
    slug: 'parser-markdown-conversion',
    title: '解析器 Markdown 转换',
    category: 'documents',
    summary: '不同文件类型如何转换成统一 Markdown，并处理图片与表格。',
    tags: ['Markdown', '解析器', '图片'],
    relatedCode: ['knowledge-hub-backend/src/parser'],
    lastReviewed: reviewedAt,
    content: parserMarkdownConversion,
  },
  {
    slug: 'mineru-integration-plan',
    title: 'MinerU 解析集成',
    category: 'documents',
    summary: 'MinerU 文档解析服务的调用边界、部署方式和降级方案。',
    tags: ['MinerU', 'PDF', '文档解析'],
    relatedCode: ['knowledge-hub-backend/src/parser'],
    lastReviewed: reviewedAt,
    content: mineruIntegrationPlan,
  },
  {
    slug: 'neo4j-kg-integration',
    title: 'Neo4j 知识图谱集成',
    category: 'graph',
    summary: '知识图谱的实体关系、写入流程、查询和检索融合方式。',
    tags: ['Neo4j', '知识图谱', 'Graph RAG'],
    relatedCode: ['knowledge-hub-backend/src/graph'],
    lastReviewed: reviewedAt,
    content: neo4jKgIntegration,
  },
  {
    slug: 'semantic-vector-retrieval',
    title: '语义检索与关键词检索',
    category: 'ai-qa',
    summary: '解释语义检索与 BM25 关键词检索的区别、ES 查询实现、权限过滤、融合排序和降级策略。',
    tags: ['语义检索', '关键词检索', 'BM25', 'Embedding', 'Elasticsearch', 'RAG'],
    relatedCode: [
      'knowledge-hub-backend/src/pipeline/embedding.service.ts',
      'knowledge-hub-backend/src/pipeline/vector-index.service.ts',
      'knowledge-hub-backend/src/retrieval/hybrid-retriever.service.ts',
    ],
    lastReviewed: reviewedAt,
    content: semanticVectorRetrieval,
  },
  {
    slug: 'scoring-system',
    title: '项目评分体系详解',
    category: 'observability',
    summary: '集中解释检索、回答、记忆、文档识别和 RAG 评估中的全部分数与计算边界。',
    tags: ['评分', '相关度', '置信度', 'RRF', '记忆', 'LangFuse', '评估'],
    relatedCode: [
      'knowledge-hub-backend/src/retrieval',
      'knowledge-hub-backend/src/memory',
      'knowledge-hub-backend/scripts/run-rag-evaluation.js',
    ],
    lastReviewed: reviewedAt,
    content: scoringSystem,
  },
  {
    slug: 'langfuse-evaluation',
    title: 'LangFuse 观测与评估',
    category: 'observability',
    summary: '问答 Trace、Span、自动评分与人工反馈闭环。',
    tags: ['LangFuse', '评估', '可观测性'],
    relatedCode: ['knowledge-hub-backend/src/observability'],
    lastReviewed: reviewedAt,
    content: langfuseEvaluation,
  },
  {
    slug: 'rag-evaluation-tutorial',
    title: 'RAG 评估手把手教程',
    category: 'observability',
    summary: '从黄金用例、Langfuse 实验到发布门禁、线上反馈回流的可执行评估指南。',
    tags: ['RAG', '评估', '黄金集', 'Langfuse', 'LLM Judge', '发布门禁'],
    relatedCode: [
      'knowledge-hub-backend/evals/rag-golden.jsonl',
      'knowledge-hub-backend/scripts/run-rag-evaluation.js',
      'knowledge-hub-backend/scripts/sync-langfuse-eval-dataset.js',
    ],
    lastReviewed: reviewedAt,
    content: ragEvaluationTutorial,
  },
];

export const documentationBySlug = new Map(
  documentationItems.map((item) => [item.slug, item]),
);

const slugByMarkdownFilename = new Map(
  documentationItems.map((item) => [`${item.slug}.md`, item.slug]),
);

export function resolveDocumentationLink(href) {
  const rawHref = String(href ?? '');
  const [pathAndQuery, fragment = ''] = rawHref.split('#');
  const cleanHref = pathAndQuery.split('?')[0];
  const filename = cleanHref.split('/').pop();
  const slug = slugByMarkdownFilename.get(filename);
  if (!slug) return null;
  const section = fragment.trim();
  return section
    ? `#/docs/${slug}?section=${encodeURIComponent(section)}`
    : `#/docs/${slug}`;
}

export function searchDocumentation(query) {
  const keywords = String(query ?? '')
    .trim()
    .toLocaleLowerCase('zh-CN')
    .split(/\s+/)
    .filter(Boolean);
  if (!keywords.length) return documentationItems;

  return documentationItems
    .map((item) => {
      const title = item.title.toLocaleLowerCase('zh-CN');
      const tags = item.tags.join(' ').toLocaleLowerCase('zh-CN');
      const body = item.content.toLocaleLowerCase('zh-CN');
      const matches = keywords.filter(
        (keyword) => title.includes(keyword) || tags.includes(keyword) || body.includes(keyword),
      );
      if (matches.length !== keywords.length) return null;
      const score = matches.reduce(
        (total, keyword) => total + (title.includes(keyword) ? 8 : 0) + (tags.includes(keyword) ? 4 : 1),
        0,
      );
      return { item, score };
    })
    .filter(Boolean)
    .sort((left, right) => right.score - left.score)
    .map(({ item }) => item);
}
