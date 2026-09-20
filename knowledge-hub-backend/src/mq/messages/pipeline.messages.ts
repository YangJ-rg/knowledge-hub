/**
 * RAG 重建 / 删除索引消息。
 *
 * 这里刻意只传 `documentIds`，不把正文塞进 MQ：
 * - RAG 消费者本来就要回源拿完整正文做分块、embedding 和 chunk 元数据组装；
 * - 让消息只携带 ID，可以减小消息体、降低队列压力，也避免把一份超长正文复制多次；
 * - 重新消费时直接按 ID 回读数据库，拿到的是最新已发布源数据，更适合“重建索引”这个语义。
 *
 * 字段约定：
 * - `taskId`：一次重建任务的幂等标识，便于日志串联和排障；
 * - `type`：区分“按文档重建”还是“按文档删除”；
 * - `documentIds`：需要重建或删除索引的文档主键列表。
 */
export type ReindexType = 'BY_DOC_IDS' | 'DELETE_BY_DOC_IDS';

/**
 * RAG 消息体。
 *
 * 这个结构只保留“索引重建所必需的最小信息”：
 * - 生产者不需要把全文复制进消息；
 * - 消费者回源后能拿到更完整、更新一致的元数据；
 * - 删除场景也能复用同一套消息结构，只是 `type` 不同。
 */
export interface ReindexMessage {
  taskId: string;
  pipelineRunId?: string;
  type: ReindexType;
  documentIds?: string[];
}

/**
 * ES 搜索索引消息。
 *
 * Search 与 RAG/KG 一样走“按 documentId 回源构建”策略：
 * - 消息体保持轻量，不携带完整正文；
 * - 消费者读取 Postgres + Mongo，写入完整解析正文；
 * - 索引产物会带 contentVersion/buildId，便于判断是否过期。
 */
export type SearchIndexType = 'INDEX' | 'DELETE';

/**
 * Search 消息体。
 *
 * `INDEX` 时：
 * - `documentId` 用作 ES 文档主键；
 * - 消费者按 documentId 回源加载完整正文。
 *
 * `DELETE` 时：
 * - 只需要 `documentId` 即可，不必附带快照。
 */
export interface SearchIndexMessage {
  taskId: string;
  pipelineRunId?: string;
  type: SearchIndexType;
  documentId: string;
}

/**
 * KG 同步消息。
 *
 * 第一版知识图谱和 RAG 一样按 documentId 回源：
 * - 消费端重新读取 Postgres / Mongo，保证图谱基于当前源数据；
 * - 删除场景只需要 documentId；
 * - 后续接实体关系抽取时仍可复用该消息形态。
 */
export type KgExtractType = 'BY_DOC_IDS' | 'DELETE_BY_DOC_IDS';

export interface KgExtractMessage {
  taskId: string;
  pipelineRunId?: string;
  type: KgExtractType;
  documentIds?: string[];
}
