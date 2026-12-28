import { t } from '../i18n';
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
import { buildGlossaryMarkdown, glossaryMarkdown } from './glossary';
import { buildEnumerationMarkdown, enumerationMarkdown } from './enumerations';

const reviewedAt = '2026-08-17';

export const documentationCategories = [
  { key: 'overview', get label() { return t('content.guide.overview'); } },
  { key: 'ai-qa', get label() { return t('content.guide.qa'); } },
  { key: 'memory', get label() { return t('content.guide.contextMemory'); } },
  { key: 'documents', get label() { return t('content.guide.processing'); } },
  { key: 'graph', get label() { return t('content.guide.graph'); } },
  { key: 'observability', get label() { return t('content.guide.observability'); } },
];

export const documentationItems = [
  {
    slug: 'project-overview',
    get title() { return t('content.guide.overviewTitle'); },
    category: 'overview',
    get summary() { return t('content.guide.overviewSummary'); },
    get tags() { return [t('content.guide.diagram'), t('content.guide.architecture'), t('content.guide.intro')]; },
    relatedCode: ['knowledge-hub-frontend/src', 'knowledge-hub-backend/src'],
    lastReviewed: reviewedAt,
    content: projectOverview,
  },
  {
    slug: 'knowledge-base-ingestion',
    get title() { return t('content.guide.ingestionTitle'); },
    category: 'overview',
    get summary() { return t('content.guide.ingestionSummary'); },
    get tags() { return [t('content.guide.knowledge'), t('content.guide.ingestion'), t('content.guide.parsing'), t('content.guide.index'), t('content.guide.diagram')]; },
    relatedCode: ['knowledge-hub-backend/src/document', 'knowledge-hub-backend/src/pipeline'],
    lastReviewed: reviewedAt,
    content: knowledgeBaseIngestion,
  },
  {
    slug: 'knowledge-base-retrieval',
    get title() { return t('content.guide.retrievalTitle'); },
    category: 'overview',
    get summary() { return t('content.guide.retrievalSummary'); },
    get tags() { return [t('content.guide.knowledge'), t('content.guide.retrieval'), 'RAG', t('content.guide.hybrid'), t('content.guide.diagram')]; },
    relatedCode: ['knowledge-hub-backend/src/retrieval', 'knowledge-hub-backend/src/pipeline'],
    lastReviewed: reviewedAt,
    content: knowledgeBaseRetrieval,
  },
  {
    slug: 'code-repository-ingestion',
    get title() { return t('content.guide.codeIngestionTitle'); },
    category: 'overview',
    get summary() { return t('content.guide.codeIngestionSummary'); },
    get tags() { return [t('content.guide.repository'), t('content.guide.sync'), t('content.guide.static'), t('content.guide.terms'), t('content.guide.diagram')]; },
    relatedCode: ['knowledge-hub-backend/src/code', 'knowledge-hub-backend/src/code/code-sync.service.ts'],
    lastReviewed: reviewedAt,
    content: codeRepositoryIngestion,
  },
  {
    slug: 'code-repository-retrieval',
    get title() { return t('content.guide.codeRetrievalTitle'); },
    category: 'overview',
    get summary() { return t('content.guide.codeRetrievalSummary'); },
    get tags() { return [t('content.guide.repository'), t('content.guide.symbol'), t('content.guide.scores'), t('content.guide.chain'), t('content.guide.diagram')]; },
    relatedCode: ['knowledge-hub-backend/src/code', 'knowledge-hub-backend/src/retrieval/document-ask.service.ts'],
    lastReviewed: reviewedAt,
    content: codeRepositoryRetrieval,
  },
  {
    slug: 'glossary',
    get title() { return t('content.guide.glossary'); },
    category: 'overview',
    get summary() { return t('content.guide.glossarySummary'); },
    get tags() { return [t('content.guide.term'), t('content.guide.dictionary'), t('content.guide.abbreviation'), t('content.guide.intro')]; },
    relatedCode: ['knowledge-hub-frontend/src/docs/glossary.js'],
    lastReviewed: reviewedAt,
    get content() { return buildGlossaryMarkdown(t); },
  },
  {
    slug: 'enumerations',
    get title() { return t('content.guide.enums'); },
    category: 'overview',
    get summary() { return t('content.guide.enumSummary'); },
    get tags() { return [t('content.guide.enum'), t('content.guide.parameters'), t('content.guide.status'), 'mode', 'auto', 'hybrid', 'graph', 'agentic']; },
    relatedCode: ['knowledge-hub-frontend/src/docs/enumerations.js'],
    lastReviewed: reviewedAt,
    get content() { return buildEnumerationMarkdown(t); },
  },
  {
    slug: 'ask-sse-flow',
    get title() { return t('content.guide.sseTitle'); },
    category: 'ai-qa',
    get summary() { return t('content.guide.sseSummary'); },
    get tags() { return ['SSE', 'RAG', t('content.guide.retrieval'), t('content.guide.stream')]; },
    relatedCode: [
      'knowledge-hub-backend/src/chat/chat.controller.ts',
      'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
    ],
    lastReviewed: reviewedAt,
    content: askSseFlow,
  },
  {
    slug: 'agent-security',
    get title() { return t('content.guide.securityTitle'); },
    category: 'ai-qa',
    get summary() { return t('content.guide.securitySummary'); },
    get tags() { return ['Agent', t('content.guide.security'), 'Prompt Injection', 'RBAC', t('content.guide.audit')]; },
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
    get title() { return t('content.guide.nodeTitle'); },
    category: 'ai-qa',
    get summary() { return t('content.guide.nodeSummary'); },
    get tags() { return ['SSE', t('content.guide.node'), 'RAG', t('content.guide.retrieval'), t('content.guide.source')]; },
    relatedCode: [
      'knowledge-hub-backend/src/retrieval/document-ask.service.ts',
      'knowledge-hub-backend/src/chat/chat.service.ts',
    ],
    lastReviewed: reviewedAt,
    content: askSseNodes,
  },
  {
    slug: 'code-business-qa',
    get title() { return t('content.guide.businessTitle'); },
    category: 'ai-qa',
    get summary() { return t('content.guide.businessSummary'); },
    get tags() { return [t('content.guide.codeQa'), t('content.guide.chain'), 'Java', 'Vue', 'React', 'TypeScript', 'Node']; },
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
    get title() { return t('content.guide.memoryTitle'); },
    category: 'memory',
    get summary() { return t('content.guide.memorySummary'); },
    get tags() { return [t('content.guide.qa'), t('content.guide.context'), t('content.guide.short'), t('content.guide.long'), t('content.guide.prompt')]; },
    relatedCode: [
      'knowledge-hub-backend/src/conversation-context',
      'knowledge-hub-backend/src/memory',
    ],
    lastReviewed: reviewedAt,
    content: askContextMemory,
  },
  {
    slug: 'conversation-context-compression',
    get title() { return t('content.guide.compressionTitle'); },
    category: 'memory',
    get summary() { return t('content.guide.compressionSummary'); },
    get tags() { return [t('content.guide.compression'), 'Token', t('content.guide.rolling')]; },
    relatedCode: ['knowledge-hub-backend/src/conversation-context'],
    lastReviewed: reviewedAt,
    content: conversationContextCompression,
  },
  {
    slug: 'short-term-memory',
    get title() { return t('content.guide.shortTitle'); },
    category: 'memory',
    get summary() { return t('content.guide.shortSummary'); },
    get tags() { return ['Redis', t('content.guide.short'), t('content.guide.session')]; },
    relatedCode: ['knowledge-hub-backend/src/short-term-memory'],
    lastReviewed: reviewedAt,
    content: shortTermMemory,
  },
  {
    slug: 'document-upload-tasks',
    get title() { return t('content.guide.tasksTitle'); },
    category: 'documents',
    get summary() { return t('content.guide.tasksSummary'); },
    get tags() { return [t('content.guide.uploads'), t('content.guide.retry'), t('content.guide.status')]; },
    relatedCode: ['knowledge-hub-backend/src/document'],
    lastReviewed: reviewedAt,
    content: documentUploadTasks,
  },
  {
    slug: 'upload-parse-flow',
    get title() { return t('content.guide.uploadTitle'); },
    category: 'documents',
    get summary() { return t('content.guide.uploadSummary'); },
    get tags() { return [t('content.guide.upload'), t('content.guide.parsing'), 'RustFS']; },
    relatedCode: ['knowledge-hub-backend/src/document/document.service.ts'],
    lastReviewed: reviewedAt,
    content: uploadParseFlow,
  },
  {
    slug: 'document-publish-flow',
    get title() { return t('content.guide.publishTitle'); },
    category: 'documents',
    get summary() { return t('content.guide.publishSummary'); },
    get tags() { return [t('content.guide.publish'), t('content.guide.indexing'), 'RabbitMQ', 'RAG', t('content.guide.graph'), t('content.guide.diagram')]; },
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
    get title() { return t('content.guide.markdownTitle'); },
    category: 'documents',
    get summary() { return t('content.guide.markdownSummary'); },
    get tags() { return ['Markdown', t('content.guide.parser'), t('content.guide.image')]; },
    relatedCode: ['knowledge-hub-backend/src/parser'],
    lastReviewed: reviewedAt,
    content: parserMarkdownConversion,
  },
  {
    slug: 'mineru-integration-plan',
    get title() { return t('content.guide.minerTitle'); },
    category: 'documents',
    get summary() { return t('content.guide.minerSummary'); },
    get tags() { return ['MinerU', 'PDF', t('content.guide.documentParsing')]; },
    relatedCode: ['knowledge-hub-backend/src/parser'],
    lastReviewed: reviewedAt,
    content: mineruIntegrationPlan,
  },
  {
    slug: 'neo4j-kg-integration',
    get title() { return t('content.guide.neoTitle'); },
    category: 'graph',
    get summary() { return t('content.guide.neoSummary'); },
    get tags() { return ['Neo4j', t('content.guide.graph'), 'Graph RAG']; },
    relatedCode: ['knowledge-hub-backend/src/graph'],
    lastReviewed: reviewedAt,
    content: neo4jKgIntegration,
  },
  {
    slug: 'semantic-vector-retrieval',
    get title() { return t('content.guide.semanticTitle'); },
    category: 'ai-qa',
    get summary() { return t('content.guide.semanticSummary'); },
    get tags() { return [t('content.guide.semantic'), t('content.guide.keywords'), 'BM25', 'Embedding', 'Elasticsearch', 'RAG']; },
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
    get title() { return t('content.guide.scoresTitle'); },
    category: 'observability',
    get summary() { return t('content.guide.scoresSummary'); },
    get tags() { return [t('content.guide.scores'), t('content.guide.relevance'), t('content.guide.confidence'), 'RRF', t('content.guide.memory'), 'LangFuse', t('content.guide.evaluation')]; },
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
    get title() { return t('content.guide.langfuseTitle'); },
    category: 'observability',
    get summary() { return t('content.guide.langfuseSummary'); },
    get tags() { return ['LangFuse', t('content.guide.evaluation'), t('content.guide.observability')]; },
    relatedCode: ['knowledge-hub-backend/src/observability'],
    lastReviewed: reviewedAt,
    content: langfuseEvaluation,
  },
  {
    slug: 'rag-evaluation-tutorial',
    get title() { return t('content.guide.ragTitle'); },
    category: 'observability',
    get summary() { return t('content.guide.ragSummary'); },
    get tags() { return ['RAG', t('content.guide.evaluation'), t('content.guide.golden'), 'Langfuse', 'LLM Judge', t('content.guide.gate')]; },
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
      // Keep the original reference text searchable when the UI switches languages.
      const original = item.slug === 'glossary' ? glossaryMarkdown
        : item.slug === 'enumerations' ? enumerationMarkdown : '';
      const content = item.content;
      const body = (original && original !== content ? `${content}\n${original}` : content)
        .toLocaleLowerCase('zh-CN');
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
