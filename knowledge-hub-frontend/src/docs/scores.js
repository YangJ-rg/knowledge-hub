import contentMessages from '../i18n/messages/content.js';

export const scoreReferences = [
  score('vector-score', ['vectorScore', '向量相关度分数', '向量检索分数']),
  score('bm25-score', ['bm25Score', 'BM25 原始分数', 'BM25 相关度分数']),
  score('graph-score', ['graphScore', '图谱相关度分数']),
  score('rrf-score', ['rrfScore', 'RRF 融合分数']),
  score('cross-encoder-score', [
    'crossEncoderScore',
    'Cross Encoder 精排分数',
  ]),
  score('final-score', ['finalScore', '最终相关度分数', '检索最终分']),
  score('answer-confidence', ['回答置信度', '回答置信等级']),
  score('graph-confidence', ['图谱抽取置信度', '实体关系置信度']),
  score('memory-signals', ['记忆重要度', '记忆置信度']),
  score('short-memory-retrieval-score', ['短时记忆召回分数']),
  score('short-memory-eviction-score', ['短时记忆淘汰分数']),
  score('long-memory-retrieval-score', ['长期记忆召回分数']),
  score('document-classification-confidence', ['文档分类置信度']),
  score('image-analysis-confidence', ['图片识别置信度', '图片分析置信度']),
  score('docs-search-score', ['说明文档搜索分数']),
  score('online-trace-scores', [
    'ops.latency_ms',
    'ops.used_retrieval',
    'ops.retrieval_result_count',
    'behavior.evidence_state',
    'quality.citation_presence',
    'quality.citation_index_validity',
  ]),
  score('human-feedback-scores', [
    'user.feedback',
    'quality.manual_review',
    '点赞点踩评分',
    '人工复核评分',
  ]),
  score('answer-term-recall', ['answer_term_recall']),
  score('retrieval-document-recall', ['retrieval_document_recall']),
  score('refusal-accuracy', ['refusal_accuracy']),
  score('citation-index-validity', ['citation_index_validity']),
  score('answer-correctness', ['answer_correctness']),
  score('context-relevance', ['context_relevance']),
  score('groundedness', ['groundedness']),
  score('citation-correctness', ['citation_correctness']),
];

function score(sectionId, aliases) {
  return { sectionId, aliases };
}

// Keep display names separate from the tokens used to recognize references.
const metricKeys = new Map([
  ['ops.latency_ms', 'latency'],
  ['ops.used_retrieval', 'usedRetrieval'],
  ['ops.retrieval_result_count', 'resultCount'],
  ['behavior.evidence_state', 'evidenceState'],
  ['quality.citation_presence', 'citationPresence'],
  ['quality.citation_index_validity', 'citation-index-validity'],
  ['user.feedback', 'userFeedback'],
  ['quality.manual_review', 'manualReview'],
  ['点赞点踩评分', 'userFeedback'],
  ['人工复核评分', 'manualReview'],
  ['记忆重要度', 'memoryImportance'],
  ['记忆置信度', 'memoryConfidence'],
  ['bm25 原始分数', 'rawBm25'],
]);

export function scoreName(sectionId, displayToken, t = (key) => contentMessages[key].zh) {
  const specific = metricKeys.get(displayToken.trim().toLocaleLowerCase('en-US'));
  if (specific) return t(`content.score.${specific}`);
  const metricKey = `content.score.${sectionId}`;
  if (contentMessages[metricKey]) return t(metricKey);
  const headingKey = `content.section.scoring-system.${sectionId}`;
  return contentMessages[headingKey] ? t(headingKey) : displayToken;
}
