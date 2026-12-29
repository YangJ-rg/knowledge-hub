import type { WorkbookTable } from '../document/parser/types/parse-result';
import { createHash, randomUUID } from 'crypto';
import { stripInlineImagePayload } from '../document/parser/utils/inline-image.util';
import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EntityManager, In } from 'typeorm';
import { DocumentEntity } from '../document/entities/document.entity';
import {
  DocumentContent,
  DocumentContentDocument,
} from '../document/schemas/document-content.schema';
import { ChunkingService } from './chunking.service';
import { DocumentChunk, PipelineDocument } from './types/pipeline.types';

export interface DocumentBuildArtifact {
  document: PipelineDocument;
  chunks: DocumentChunk[];
  parentChunks?: DocumentChunk[];
  contentVersion: number | null;
  buildId: string;
  buildFingerprint: string;
}

/**
 * 文档入库构建服务。
 *
 * <p>统一负责“回源加载 + 分块 + 构建追踪字段”，供 RAG / KG 等下游复用。</p>
 *
 * 这样做的目的：
 * - 避免 RAG 和 KG 各自维护一套 Postgres + Mongo 加载逻辑；
 * - 避免同一篇文档发布后，两个 MQ 消费者在短时间内重复做完全相同的分块；
 * - 让 contentVersion / buildId 在下游索引产物中保持一致，方便对账。
 */
@Injectable()
export class DocumentBuildService {
  private readonly logger = new Logger(DocumentBuildService.name);
  private readonly inFlightBuilds = new Map<
    string,
    Promise<DocumentBuildArtifact>
  >();
  private readonly completedBuilds = new Map<
    string,
    { expiresAt: number; artifact: DocumentBuildArtifact }
  >();

  private static readonly CACHE_TTL_MS = 2 * 60 * 1000;
  private static readonly MAX_CACHE_ENTRIES = 50;

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    @InjectModel(DocumentContent.name)
    private readonly contentModel: Model<DocumentContentDocument>,
    private readonly chunkingService: ChunkingService,
  ) {}

  /**
   * 按 ID 列表加载 Postgres 元数据 + Mongo 正文。
   *
   * Search、RAG、KG 都应走这里拿 PipelineDocument，避免各处字段映射不一致。
   */
  async loadDocumentsByIds(ids: string[], manager = this.em): Promise<PipelineDocument[]> {
    if (!ids.length) return [];

    const docs = await manager.find(DocumentEntity, {
      where: { id: In(ids), deleted: false },
    });
    const contentIds = docs.map((doc) => doc.contentId).filter(Boolean);
    const contentDocs = await this.contentModel
      .find({ _id: { $in: contentIds }, deleted: false })
      .lean();
    const contentById = new Map(
      contentDocs.map((contentDoc) => [String(contentDoc._id), contentDoc]),
    );
    const docById = new Map(docs.map((doc) => [doc.id, doc]));

    return ids
      .map((id) => {
        const doc = docById.get(id);
        if (!doc) return null;

        return this.toPipelineDoc(
          doc,
          contentById.get(String(doc.contentId)) ?? null,
        );
      })
      .filter((doc): doc is PipelineDocument => Boolean(doc));
  }

  async loadDocumentById(id: string, manager = this.em): Promise<PipelineDocument | null> {
    const [doc] = await this.loadDocumentsByIds([id], manager);

    return doc ?? null;
  }

  /**
   * 按 documentId 回源并构建 chunk。
   *
   * 返回 null 表示文档不存在或正文为空；调用方据此跳过对应索引构建。
   */
  async buildChunksByDocumentId(
    documentId: string,
  ): Promise<DocumentBuildArtifact | null> {
    const doc = await this.loadDocumentById(documentId);
    if (!doc) {
      this.logger.warn(`构建跳过，文档不存在：documentId=${documentId}`);
      return null;
    }

    return this.buildChunksForDocument(doc);
  }

  /**
   * 基于已加载的 PipelineDocument 构建 chunk。
   *
   * 这里有两层复用：
   * - inFlightBuilds：同一进程里并发来的相同文档构建，共享同一个 Promise；
   * - completedBuilds：短时间内 RAG/KG 先后消费同一文档时，直接复用已完成 chunk。
   *
   * 返回给调用方的是 clone，避免 RAG 后续写入 embedding 时污染缓存里的原始 chunk。
   */
  async buildChunksForDocument(
    doc: PipelineDocument,
    buildIdOverride?: string,
  ): Promise<DocumentBuildArtifact | null> {
    if (!doc.content?.trim()) {
      this.logger.warn(`构建跳过，文档内容为空：documentId=${doc.id}`);
      return null;
    }

    const cacheKey = this.cacheKey(doc);
    const cached = this.readCompleted(cacheKey);
    if (cached) return this.cloneArtifact(cached, buildIdOverride);

    const inFlight = this.inFlightBuilds.get(cacheKey);
    if (inFlight) return this.cloneArtifact(await inFlight, buildIdOverride);

    const buildPromise = this.createArtifact(doc, buildIdOverride);
    this.inFlightBuilds.set(cacheKey, buildPromise);

    try {
      const artifact = await buildPromise;
      this.writeCompleted(cacheKey, artifact);

      return this.cloneArtifact(artifact, buildIdOverride);
    } finally {
      this.inFlightBuilds.delete(cacheKey);
    }
  }

  private async createArtifact(
    doc: PipelineDocument,
    buildId: string = randomUUID(),
  ) {
    const buildFingerprint = this.buildFingerprint(doc);
    const chunkParams = {
      content: doc.content,
      documentId: doc.id,
      documentTitle: doc.title,
      categoryId: doc.categoryId,
      authorId: doc.authorId ?? doc.createBy,
      teamId: doc.teamId,
      docStatus: doc.status,
      isPublic: doc.isPublic,
      visibility: doc.visibility,
      allowedRoleCodes: doc.allowedRoleCodes ?? [],
      allowedUserIds: doc.allowedUserIds ?? [],
      allowedTeamIds: doc.allowedTeamIds ?? [],
      permissionVersion: doc.permissionVersion ?? null,
      publishTime: this.toIsoDate(doc.publishTime),
      parserProvider: doc.parseProvider,
      parserMeta: doc.parseMeta,
      parseBlocks: doc.parseBlocks,
      workbookTables: doc.workbookTables,
      contentVersion: doc.contentVersion,
      buildId,
    };
    const parentChild =
      await this.chunkingService.chunkParentChild(chunkParams);
    const chunks = parentChild.children;
    const parentChunks = parentChild.parents;
    for (const chunk of chunks) {
      chunk.buildFingerprint = buildFingerprint;
    }
    for (const chunk of parentChunks) {
      chunk.buildFingerprint = buildFingerprint;
    }

    this.logger.log(
      `文档构建完成：documentId=${doc.id}, contentVersion=${doc.contentVersion ?? 'n/a'}, buildId=${buildId}, chunks=${chunks.length}`,
    );

    return {
      document: doc,
      chunks,
      parentChunks,
      contentVersion: doc.contentVersion ?? null,
      buildId,
      buildFingerprint,
    };
  }

  private readCompleted(cacheKey: string): DocumentBuildArtifact | null {
    const cached = this.completedBuilds.get(cacheKey);
    if (!cached) return null;

    if (cached.expiresAt <= Date.now()) {
      this.completedBuilds.delete(cacheKey);
      return null;
    }

    return cached.artifact;
  }

  private writeCompleted(cacheKey: string, artifact: DocumentBuildArtifact) {
    this.completedBuilds.set(cacheKey, {
      expiresAt: Date.now() + DocumentBuildService.CACHE_TTL_MS,
      artifact: this.cloneArtifact(artifact),
    });

    while (this.completedBuilds.size > DocumentBuildService.MAX_CACHE_ENTRIES) {
      const oldestKey = this.completedBuilds.keys().next().value as
        string | undefined;
      if (!oldestKey) break;
      this.completedBuilds.delete(oldestKey);
    }
  }

  private cloneArtifact(
    artifact: DocumentBuildArtifact,
    buildIdOverride?: string,
  ): DocumentBuildArtifact {
    const buildId = buildIdOverride ?? artifact.buildId;
    return {
      ...artifact,
      buildId,
      document: { ...artifact.document },
      chunks: artifact.chunks.map((chunk) => ({
        ...chunk,
        buildId,
        embedding: chunk.embedding ? [...chunk.embedding] : undefined,
      })),
      parentChunks: (artifact.parentChunks ?? []).map((chunk) => ({
        ...chunk,
        buildId,
        embedding: undefined,
      })),
    };
  }

  private cacheKey(doc: PipelineDocument) {
    /*
     * 优先使用 contentVersion；同时拼入 content/parseBlocks hash，
     * 防止历史数据 version 为空、未递增或重新解析版面结构变化时误复用。
     */
    return `${doc.id}:${doc.contentVersion ?? 'none'}:${this.buildFingerprint(doc)}`;
  }

  buildFingerprint(doc: PipelineDocument): string {
    return this.hash(
      JSON.stringify({
        title: doc.title,
        content: doc.content,
        parseProvider: doc.parseProvider ?? null,
        parseMeta: doc.parseMeta ?? null,
        parseBlocks: doc.parseBlocks ?? [],
        ...(doc.workbookTables?.length ? { workbookTables: doc.workbookTables } : {}),
        parseAssets: doc.parseAssets ?? [],
        summary: doc.summary ?? null,
        categoryId: doc.categoryId ?? null,
        authorId: doc.authorId ?? null,
        teamId: doc.teamId ?? null,
        status: doc.status,
        tags: doc.tags ?? null,
        isPublic: doc.isPublic ?? null,
        visibility: doc.visibility ?? null,
        allowedRoleCodes: doc.allowedRoleCodes ?? [],
        allowedUserIds: doc.allowedUserIds ?? [],
        allowedTeamIds: doc.allowedTeamIds ?? [],
        permissionVersion: doc.permissionVersion ?? null,
        publishTime: this.toIsoDate(doc.publishTime),
      }),
    );
  }

  private toPipelineDoc(
    doc: DocumentEntity,
    contentDoc: {
      content?: string;
      version?: number | null;
      parseProvider?: string | null;
      parseMeta?: Record<string, unknown> | null;
      parseBlocks?: unknown[] | null;
      workbookTables?: WorkbookTable[];
      parseAssets?: unknown[] | null;
    } | null,
  ): PipelineDocument {
    const originalContent = contentDoc?.content ?? '';
    const content = stripInlineImagePayload(originalContent);
    return {
      id: doc.id,
      title: doc.title,
      content,
      workbookTables: content === originalContent ? contentDoc?.workbookTables : undefined,
      contentVersion: contentDoc?.version ?? null,
      parseProvider: contentDoc?.parseProvider ?? 'builtin',
      parseMeta: contentDoc?.parseMeta ?? null,
      parseBlocks: stripInlineImagePayload(contentDoc?.parseBlocks ?? []),
      parseAssets: stripInlineImagePayload(contentDoc?.parseAssets ?? []),
      buildFingerprint: undefined,
      summary: doc.summary,
      categoryId: doc.categoryId,
      createBy: doc.createBy,
      authorId: doc.authorId,
      teamId: doc.teamId,
      status: doc.status,
      tags: doc.tags,
      isPublic: doc.isPublic,
      visibility: doc.visibility,
      allowedRoleCodes: doc.allowedRoleCodes ?? [],
      allowedUserIds: doc.allowedUserIds ?? [],
      allowedTeamIds: doc.allowedTeamIds ?? [],
      permissionVersion: doc.permissionVersion ?? null,
      viewCount: doc.viewCount,
      likeCount: doc.likeCount,
      commentCount: doc.commentCount,
      publishTime: doc.publishTime,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  private toIsoDate(value?: Date | string | null): string | null {
    if (value == null) return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex').slice(0, 64);
  }
}
