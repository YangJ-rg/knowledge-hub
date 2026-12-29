import type { WorkbookTable } from '../../document/parser/types/parse-result';

/**
 * 管线共用类型定义
 *
 * 这些结构在 MQ 消息体、分块结果之间流转。
 */

/**
 * 一篇文档切出来的一块文本。
 * RAG：附 embedding 写入 ES `kh_chunk`（dense_vector）。
 */
export interface DocumentChunk {
  /** 稳定 ID：sha256(documentId:index) 前 64 位，重建时可覆盖 */
  chunkId: string;
  documentId: string;
  documentTitle: string;
  /** 实际送去嵌入 / 抽取的文本（通常含章节标题路径前缀） */
  content: string;
  /** 当前块最近的 Markdown 标题；无标题章节为 null */
  heading?: string | null;
  /** 完整 Markdown 标题路径，例如 `一级 > 二级 > 三级` */
  headingPath?: string | null;
  /** 当前块内容 hash，用于排查、引用和后续增量索引 */
  contentHash: string;
  /** Mongo 正文版本号，帮助判断 chunk 是否来自当前内容版本 */
  contentVersion?: number | null;
  /** 本次索引构建 ID，用于串联 MQ 任务、日志和下游索引产物 */
  buildId?: string | null;
  /** 文档构建指纹，用于判断状态表和目标索引是否对应同一份源内容 */
  buildFingerprint?: string | null;
  /** 当前块在原始正文中的起始字符偏移 */
  sourceStartOffset: number;
  /** 当前块在原始正文中的结束字符偏移 */
  sourceEndOffset: number;
  /** 估算 token 数，用于分块质量观测 */
  tokenCount: number;
  /** 块类型：普通文本 / Markdown 表格 / fenced code block */
  blockType?: 'text' | 'table' | 'code';
  /** MinerU 原始版面类型，例如 text / table / image / header / footer。 */
  layoutType?: string | null;
  workbookTableStart?: number | null;
  /** Markdown 标题层级，来自 MinerU text_level。 */
  textLevel?: number | null;
  /** 业务页码，从 MinerU page_idx + 1 得到。 */
  pageNumber?: number | null;
  /** MinerU 原始页索引，从 0 开始。 */
  pageIndex?: number | null;
  /** MinerU bbox，通常为 [x1, y1, x2, y2]。 */
  bbox?: number[] | null;
  /** 文档解析来源：builtin / mineru */
  parserProvider?: string | null;
  /** 解析元信息快照，用于观测和排查解析质量 */
  parserMeta?: Record<string, unknown> | null;
  /** 从 0 开始的块序号 */
  chunkIndex: number;
  /** 该文档总块数（切完后回填） */
  totalChunks: number;
  /** 父子分块层级：父块仅用于上下文，子块用于向量化与召回。 */
  chunkLevel?: 'parent' | 'child';
  /** 子块所属父块 ID。父块自身为空。 */
  parentChunkId?: string | null;
  /** 父块序号。 */
  parentIndex?: number | null;
  /** 父块内子块序号。 */
  childIndex?: number | null;
  categoryId?: string | null;
  authorId?: string | null;
  teamId?: string | null;
  docStatus?: number | null;
  /** 是否公开；检索权限过滤会优先允许公开文档。 */
  isPublic?: boolean | null;
  /** RBAC 可见性：public / private。 */
  visibility?: string | null;
  /** 文档级允许访问角色编码。 */
  allowedRoleCodes?: string[];
  /** 文档级允许访问用户 ID。 */
  allowedUserIds?: string[];
  /** 文档级允许访问团队 ID。 */
  allowedTeamIds?: string[];
  /** 权限配置版本。 */
  permissionVersion?: number | null;
  publishTime?: string | null;
  /** 向量；分块阶段为空，EmbeddingService 填充后写入 ES dense_vector */
  embedding?: number[];
}

/**
 * 管线内部使用的「文档快照」：
 */
export interface PipelineDocument {
  id: string;
  title: string;
  content: string;
  /** Mongo document_content.version，作为索引构建的内容版本标记 */
  contentVersion?: number | null;
  parseProvider?: string | null;
  parseMeta?: Record<string, unknown> | null;
  parseBlocks?: unknown[] | null;
  workbookTables?: WorkbookTable[];
  parseAssets?: unknown[] | null;
  buildFingerprint?: string | null;
  summary?: string | null;
  categoryId?: string | null;
  createBy?: string | null;
  authorId?: string | null;
  teamId?: string | null;
  status: number;
  tags?: string | null;
  isPublic?: boolean;
  visibility?: string | null;
  allowedRoleCodes?: string[];
  allowedUserIds?: string[];
  allowedTeamIds?: string[];
  permissionVersion?: number | null;
  viewCount?: number;
  likeCount?: number;
  commentCount?: number;
  publishTime?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
}
