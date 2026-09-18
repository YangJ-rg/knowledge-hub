/**
 * RabbitMQ 拓扑常量
 *
 * 交换机：rag.reindex / search.index / kg.extract
 * 队列名带 `kh.` 前缀，避免和本机同时跑的其他项目冲突。
 */

/** RAG 重建索引交换机（topic） */
export const RAG_REINDEX_EXCHANGE = 'rag.reindex.exchange';
/** 文档级搜索索引交换机（topic） */
export const SEARCH_INDEX_EXCHANGE = 'search.index.exchange';
/** 知识图谱抽取 / 同步交换机（topic） */
export const KG_EXTRACT_EXCHANGE = 'kg.extract.exchange';

/** 消费失败后的延迟重试交换机 / 失败交换机 */
export const RAG_REINDEX_RETRY_EXCHANGE = 'rag.reindex.retry.exchange';
export const RAG_REINDEX_FAILED_EXCHANGE = 'rag.reindex.failed.exchange';
export const SEARCH_INDEX_RETRY_EXCHANGE = 'search.index.retry.exchange';
export const SEARCH_INDEX_FAILED_EXCHANGE = 'search.index.failed.exchange';
export const KG_EXTRACT_RETRY_EXCHANGE = 'kg.extract.retry.exchange';
export const KG_EXTRACT_FAILED_EXCHANGE = 'kg.extract.failed.exchange';

/** 本服务消费的队列 */
export const RAG_REINDEX_QUEUE = 'kh.rag.reindex.queue';
export const SEARCH_INDEX_QUEUE = 'kh.search.index.queue';
export const KG_EXTRACT_QUEUE = 'kh.kg.extract.queue';
export const RAG_REINDEX_RETRY_QUEUE = 'kh.rag.reindex.retry.queue';
export const RAG_REINDEX_FAILED_QUEUE = 'kh.rag.reindex.failed.queue';
export const SEARCH_INDEX_RETRY_QUEUE = 'kh.search.index.retry.queue';
export const SEARCH_INDEX_FAILED_QUEUE = 'kh.search.index.failed.queue';
export const KG_EXTRACT_RETRY_QUEUE = 'kh.kg.extract.retry.queue';
export const KG_EXTRACT_FAILED_QUEUE = 'kh.kg.extract.failed.queue';

/** 路由键：按文档 ID 重建 / 删除 */
export const RAG_RK_BY_IDS = 'rag.reindex.by_ids';
export const RAG_RK_DELETE = 'rag.reindex.delete';
export const SEARCH_RK_INDEX = 'search.index.document';
export const SEARCH_RK_DELETE = 'search.index.delete';
export const KG_RK_BY_IDS = 'kg.extract.by_ids';
export const KG_RK_DELETE = 'kg.extract.delete';
