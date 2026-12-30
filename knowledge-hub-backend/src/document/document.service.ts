import type { WorkbookTable } from './parser/types/parse-result';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { InjectEntityManager } from '@nestjs/typeorm';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EntityManager, In, IsNull, SelectQueryBuilder } from 'typeorm';
import { AuthUserEntity } from '../auth/entities/auth-user.entity';
import { nextSnowflakeId } from '../common/snowflake-id';
import { CreateDocumentDto } from './dto/create-document.dto';
import { CreateUploadTaskDto } from './dto/create-upload-task.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import { QueryDocumentDto } from './dto/query-document.dto';
import { UploadParseDto } from './dto/upload-parse.dto';
import {
  DocumentEntity,
  DocumentStatus,
  type DocumentReviewStatus,
} from './entities/document.entity';
import { DocumentUploadTaskEntity } from './entities/document-upload-task.entity';
import {
  DocumentContent,
  DocumentContentDocument,
} from './schemas/document-content.schema';
import { RustfsService } from '../storage/rustfs.service';
import { DocumentPipelinePublisher } from '../mq/document-pipeline.publisher';
import { FileParserService } from './parser/file-parser.service';
import {
  decodeUploadFilename,
  getExtension,
  titleFromFilename,
} from './parser/utils/markdown.util';
import { ParseResult } from './parser/types/parse-result';
import { UploadedFile as MultipartFile } from './types/uploaded-file';
import { DocumentClassificationService } from './classification/document-classification.service';
import { DOCUMENT_CATEGORY_LABEL_BY_ID } from './classification/document-classification.constants';
import { AuthorizationService } from '../rbac/authorization.service';
import type { RbacUserContext } from '../rbac/rbac.types';

/**
 * 文档服务
 * - 元数据：PostgreSQL（kh_document）
 * - 正文：MongoDB（document_content）
 * - 关联：content_id ↔ Mongo _id，documentId ↔ 文档 id
 */
@Injectable()
export class DocumentService {
  private readonly logger = new Logger(DocumentService.name);

  constructor(
    /** Postgres 实体管理器 */
    @InjectEntityManager()
    private readonly em: EntityManager,
    /** Mongo 正文模型 */
    @InjectModel(DocumentContent.name)
    private readonly contentModel: Model<DocumentContentDocument>,
    private readonly fileParserService: FileParserService,
    private readonly rustfs: RustfsService,
    private readonly pipelinePublisher: DocumentPipelinePublisher,
    private readonly classificationService: DocumentClassificationService,
    @Optional() private readonly authorizationService?: AuthorizationService,
  ) {}

  /**
   * 创建文档
   * 流程：生成雪花 ID → 写 Mongo 正文（拿 ObjectId）→ 写 Postgres 元数据
   * 若 Postgres 写入失败，回滚删除已写入的 Mongo 正文，避免脏数据
   */
  async create(
    dto: CreateDocumentDto,
    upload?: { id: string; owner: string },
    originalObject?: { key: string; name: string },
    workbookTables?: WorkbookTable[],
  ) {
    const id = nextSnowflakeId();
    const wordCount = this.countWords(dto.content);
    // 新建文档必须先进入待审核状态，不能通过请求体直接创建为已发布。
    // 发布只能由审核工作台的 reviewDocument('approved') 完成。
    const status = DocumentStatus.Draft;
    // 未传 summary 时，从正文截取预览作为 contentSummary
    const contentSummary = dto.summary ?? this.buildContentSummary(dto.content);

    // 先写 Mongo，_id 由驱动自动生成 ObjectId
    const contentDoc = await this.contentModel.create({
      documentId: id,
      content: dto.content,
      contentLength: dto.content.length,
      contentSummary,
      parseProvider: dto.parseProvider ?? 'builtin',
      parseMeta: dto.parseMeta ?? {},
      parseBlocks: dto.parseBlocks ?? [],
      parseAssets: dto.parseAssets ?? [],
      ...(originalObject ? { originalObject } : {}),
      ...(workbookTables?.length ? { workbookTables } : {}),
      version: 1,
      deleted: false,
    });
    // ObjectId 转字符串，存入 Postgres content_id
    const contentId = String(contentDoc._id);

    try {
      const doc = this.em.create(DocumentEntity, {
        id,
        title: dto.title,
        contentId,
        summary: dto.summary,
        categoryId: dto.categoryId,
        teamId: dto.teamId,
        // 上传人是数据隔离的稳定所有者；兼容历史/内部调用未单独传 authorId。
        authorId: dto.authorId ?? dto.createBy,
        coverImage: dto.coverImage,
        tags: dto.tags,
        status,
        reviewStatus: 'pending',
        remark: dto.remark,
        isPublic: dto.isPublic ?? false,
        wordCount,
        publishTime: null,
        createBy: dto.createBy,
        updateBy: dto.createBy,
        deleted: false,
        visibility: dto.visibility ?? (dto.isPublic ? 'public' : 'private'),
        allowedRoleCodes: this.normalizeList(dto.allowedRoleCodes),
        allowedUserIds: this.normalizeList(dto.allowedUserIds),
        allowedTeamIds: this.normalizeList(dto.allowedTeamIds),
        permissionVersion: 1,
      });

      // 草稿与上传完成状态在同一事务提交。失去租约的旧进程无法再次落库。
      const saved = upload
        ? await this.em.transaction(async (tx) => {
            await this.releaseCheckpoint(tx, upload.id, upload.owner);
            const result = await tx.save(doc);
            await tx.update(DocumentUploadTaskEntity, upload.id, {
              status: 'success',
              progress: 100,
              documentId: id,
              finishedAt: new Date(),
            });
            return result;
          })
        : await this.em.save(doc);
      return { ...saved, content: dto.content, pipelineRunId: null };
    } catch (error) {
      // Postgres 失败：物理删除刚写入的 Mongo 正文
      await this.contentModel.deleteOne({ _id: contentDoc._id });
      throw error;
    }
  }

  /**
   * 分页查询文档列表（只返回 Postgres 元数据，不含正文）
   * 支持按标题模糊、分类 / 团队 / 作者 / 状态筛选
   */
  async findAll(query: QueryDocumentDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const userId = this.normalizeUserId(query.userId);
    const rbacContext = await this.resolveRbacContext(
      userId,
      this.parseTeamIds(query.teamIds),
    );

    // 默认排除已软删记录
    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'doc')
      .where('doc.deleted = :deleted', { deleted: false });

    if (query.scope === 'public') {
      qb.andWhere('doc.is_public = :isPublic', { isPublic: true });
    } else if (query.scope === 'mine') {
      if (!userId) {
        qb.andWhere('1 = 0');
      } else {
        qb.andWhere('(doc.create_by = :userId OR doc.author_id = :userId)', {
          userId,
        });
      }
    } else {
      this.applyReadableFilter(qb, rbacContext);
    }

    const keyword = query.keyword?.trim() || query.title?.trim();
    if (keyword) {
      qb.andWhere(
        `(
          doc.title ILIKE :keyword
          OR CAST(doc.author_id AS TEXT) ILIKE :keyword
          OR CAST(doc.create_by AS TEXT) ILIKE :keyword
        )`,
        { keyword: `%${keyword}%` },
      );
    }
    if (query.categoryId) {
      qb.andWhere('doc.category_id = :categoryId', {
        categoryId: query.categoryId,
      });
    }
    if (query.teamId) {
      qb.andWhere('doc.team_id = :teamId', { teamId: query.teamId });
    }
    if (query.authorId) {
      qb.andWhere('doc.author_id = :authorId', { authorId: query.authorId });
    }
    if (query.status !== undefined) {
      qb.andWhere('doc.status = :status', { status: query.status });
    }

    // 按创建时间倒序，再分页
    qb.orderBy('doc.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [items, total] = await qb.getManyAndCount();
    const contentDocs = items.length
      ? await this.contentModel
          .find({
            _id: { $in: items.map((item) => item.contentId) },
            deleted: false,
          })
          .select({ parseMeta: 1, parseAssets: 1 })
          .lean()
      : [];
    const contentMap = new Map(
      contentDocs.map((contentDoc) => [String(contentDoc._id), contentDoc]),
    );

    // 文档表只保存上传人的内部 ID，列表展示需要转换为用户可读名称，
    // 避免直接把 UUID/hash 暴露给用户。createBy 优先，authorId 作为历史数据兜底。
    const uploaderIds = Array.from(
      new Set(
        items
          .flatMap((item) => [item.createBy, item.authorId])
          .filter((id): id is string => Boolean(id))
          .map((id) => String(id)),
      ),
    );
    const uploaderRows = uploaderIds.length
      ? await this.em.query(
          `SELECT id, display_name AS "displayName", username
           FROM kh_user
           WHERE id = ANY($1::varchar[])`,
          [uploaderIds],
        )
      : [];
    const uploaderNameMap = new Map(
      uploaderRows.map((row) => [
        String(row.id),
        row.displayName || row.username || String(row.id),
      ]),
    );

    const builds = new Map<string, Record<string, string>>();
    if (items.length) {
      const rows = await this.em.query(
        `SELECT DISTINCT ON (document_id, target) document_id, target, status
         FROM kh_document_build_status WHERE document_id = ANY($1::varchar[]) AND action = 'index'
         ORDER BY document_id, target, created_at DESC`,
        [items.map(item => String(item.id))],
      );
      for (const row of rows) {
        const states = builds.get(row.document_id) ?? {};
        states[row.target] = row.status;
        builds.set(row.document_id, states);
      }
    }
    return {
      items: items.map((item) => ({
        ...item,
        latestBuild: builds.get(String(item.id)),
        uploaderName:
          uploaderNameMap.get(String(item.createBy ?? '')) ??
          uploaderNameMap.get(String(item.authorId ?? '')) ??
          null,
        categoryName: this.getCategoryName(item.categoryId),
        originalFile: this.extractOriginalFile(
          contentMap.get(item.contentId),
          item.title,
        ),
      })),
      total,
      page,
      pageSize,
    };
  }

  /** 按文档 ID 批量查询当前用户可见的元数据，供检索结果补充展示信息。 */
  async findManyByIds(idsInput: string | string[], userId?: string) {
    const ids = this.normalizeDocumentIds(idsInput);
    if (!ids.length) {
      return { items: [] };
    }

    const normalizedUserId = this.normalizeUserId(userId);
    const rbacContext = await this.resolveRbacContext(normalizedUserId);
    const qb = this.em
      .createQueryBuilder(DocumentEntity, 'doc')
      .where('doc.deleted = :deleted', { deleted: false })
      .andWhere('doc.id IN (:...ids)', { ids });
    this.applyReadableFilter(qb, rbacContext);

    const items = await qb.getMany();
    const contentMap = await this.loadContentMetadata(items);
    const itemMap = new Map(items.map((item) => [item.id, item]));

    return {
      items: ids
        .map((id) => itemMap.get(id))
        .filter((item): item is DocumentEntity => Boolean(item))
        .map((item) => this.toDocumentListItem(item, contentMap)),
    };
  }

  /**
   * 查询文档详情
   * @param withContent 是否附带 Mongo 正文，默认 true
   */
  async findOne(id: string, withContent = true, userId?: string) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }

    await this.assertReadable(doc, userId);

    if (!withContent) {
      return doc;
    }

    // 通过 content_id 拉取未删除的正文
    const contentDoc = await this.contentModel
      .findOne({ _id: doc.contentId, deleted: false })
      .lean();
    return {
      ...doc,
      categoryName: this.getCategoryName(doc.categoryId),
      content: contentDoc?.content ?? '',
      parseProvider: contentDoc?.parseProvider ?? null,
      parseMeta: this.previewParseMeta(contentDoc),
      parseBlocks: contentDoc?.parseBlocks ?? [],
      parseAssets: contentDoc?.parseAssets ?? [],
      originalFile: this.extractOriginalFile(contentDoc, doc.title),
    };
  }

  async downloadWorkbookOriginal(id: string, userId: string) {
    return this.readBoundOriginal(id, userId, 'xlsx');
  }

  async readPngOriginal(id: string, userId: string) {
    return this.readBoundOriginal(id, userId, 'png');
  }

  async readPdfOriginal(id: string, userId: string, teamIds: string[]) {
    return this.readBoundOriginal(id, userId, 'pdf', teamIds);
  }

  private async readBoundOriginal(id: string, userId: string, extension: 'xlsx' | 'png' | 'pdf', teamIds: string[] = []) {
    const doc = await this.em.findOne(DocumentEntity, { where: { id, deleted: false } });
    if (!doc || (extension !== 'xlsx' && doc.status !== DocumentStatus.Published)) {
      throw new NotFoundException('原文件不可下载');
    }
    if (extension === 'pdf') {
      const allowed = doc.reviewStatus === 'approved' &&
        await this.authorizationService?.readableDocumentIds([doc.id], { userId, teamIds }, 'read');
      if (!allowed || !allowed.has(doc.id)) throw new NotFoundException('原文件不可下载');
    } else {
      await this.assertReadable(doc, userId);
    }

    const stored = await this.contentModel
      .findOne({ _id: doc.contentId, documentId: doc.id, deleted: false })
      .select({ originalObject: 1 })
      .lean();
    // parseMeta and parseAssets are editable. Only the upload service can
    // establish the association used for a privileged object-store read.
    const original = stored?.originalObject;
    if (!original?.key || !original.name || getExtension(original.name) !== extension) {
      throw new NotFoundException('原文件不可下载');
    }
    const sanitizedName = original.name.replace(/[\p{Cc}\p{Cf}\p{Cs}\/\\]/gu, '_');
    const name = [...sanitizedName].slice(-180).join('');
    const stream = await this.rustfs.readOriginalObject(original.key);
    return { name: name || `original.${extension}`, stream };
  }

  private previewParseMeta(contentDoc: {
    parseProvider?: unknown;
    parseMeta?: unknown;
    parseBlocks?: unknown;
  } | null) {
    const meta = contentDoc?.parseMeta;
    if (contentDoc?.parseProvider !== 'image-ocr' || !this.isRecord(meta)) {
      return meta ?? {};
    }
    const analysis = meta.imageAnalysis;
    if (!this.isRecord(analysis) || typeof analysis.ocrText === 'string' ||
        !Array.isArray(contentDoc.parseBlocks)) {
      return meta;
    }

    // Old and newly parsed images keep OCR text in a structured block.
    // Derive the editor field only in the authorized detail response.
    const blocks = contentDoc.parseBlocks.filter((block: unknown) =>
      this.isRecord(block) && block.layoutType === 'image-ocr-text',
    );
    if (blocks.length !== 1 || typeof blocks[0].content !== 'string') return meta;
    const heading = /^## OCR 文本[ \t]*\r?\n\r?\n/.exec(blocks[0].content);
    if (!heading) return meta;
    const ocrText = blocks[0].content.slice(heading[0].length);
    if (!ocrText.trim()) return meta;
    return { ...meta, imageAnalysis: { ...analysis, ocrText } };
  }

  async findOwnPendingPreview(id: string, userId: string) {
    // Check ownership and current workflow state before fetching any content.
    const pending = {
      id,
      deleted: false,
      status: DocumentStatus.Draft,
      reviewStatus: 'pending' as const,
    };
    const doc = await this.em.findOne(DocumentEntity, {
      where: [{ ...pending, createBy: userId }, { ...pending, authorId: userId }],
    });
    if (!doc) throw new NotFoundException(`Document ${id} not found`);

    const content = await this.contentModel
      .findOne({ _id: doc.contentId, deleted: false })
      .select({ content: 1 })
      .lean();
    // No original-file URLs, asset metadata, OCR edits, or other read paths.
    return {
      id: doc.id,
      title: doc.title,
      status: doc.status,
      isPublic: doc.isPublic,
      createdAt: doc.createdAt,
      content: content?.content ?? '',
    };
  }

  /**
   * 更新文档
   * - 有 content：同步更新 Mongo 正文，并递增 version
   * - 仅改 summary：同步更新 Mongo contentSummary
   * - 其余字段只更新 Postgres 元数据
   * - 首次变为「已发布」时写入 publishTime
   */
  async update(id: string, dto: UpdateDocumentDto, userId?: string) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertAction(doc, userId, 'update');

    const previousStatus = doc.status;

    const contentSet: Record<string, unknown> = {};
    let shouldIncrementContentVersion = false;

    // —— 正文 / 解析结构变更 ——
    if (dto.content !== undefined) {
      const contentSummary =
        dto.summary ?? this.buildContentSummary(dto.content);
      contentSet.content = dto.content;
      contentSet.workbookTables = [];
      contentSet.contentLength = dto.content.length;
      contentSet.contentSummary = contentSummary;
      shouldIncrementContentVersion = true;
      doc.wordCount = this.countWords(dto.content);
    } else if (dto.summary !== undefined) {
      // 只改摘要时，同步 Mongo 侧预览字段
      contentSet.contentSummary = dto.summary;
    }

    if (dto.parseProvider !== undefined) {
      contentSet.parseProvider = dto.parseProvider;
      shouldIncrementContentVersion = true;
    }
    if (dto.parseMeta !== undefined) {
      contentSet.parseMeta = dto.parseMeta;
      shouldIncrementContentVersion = true;
    }
    if (dto.parseBlocks !== undefined) {
      contentSet.parseBlocks = dto.parseBlocks;
      shouldIncrementContentVersion = true;
    }
    if (dto.parseAssets !== undefined) {
      contentSet.parseAssets = dto.parseAssets;
      shouldIncrementContentVersion = true;
    }

    if (Object.keys(contentSet).length) {
      const result = await this.contentModel.updateOne(
        { _id: doc.contentId, deleted: false },
        {
          $set: contentSet,
          ...(shouldIncrementContentVersion ? { $inc: { version: 1 } } : {}),
        },
      );
      if (result.matchedCount === 0) {
        throw new BadRequestException(
          `Document content ${doc.contentId} not found`,
        );
      }
    }

    // —— 元数据字段（有传才覆盖）——
    if (dto.title !== undefined) doc.title = dto.title;
    if (dto.summary !== undefined) doc.summary = dto.summary;
    if (dto.categoryId !== undefined) doc.categoryId = dto.categoryId;
    if (dto.teamId !== undefined) doc.teamId = dto.teamId;
    if (dto.authorId !== undefined) doc.authorId = dto.authorId;
    if (dto.coverImage !== undefined) doc.coverImage = dto.coverImage;
    if (dto.tags !== undefined) doc.tags = dto.tags;
    if (dto.remark !== undefined) doc.remark = dto.remark;
    if (dto.isPublic !== undefined) doc.isPublic = dto.isPublic;
    if (dto.visibility !== undefined) doc.visibility = dto.visibility;
    else if (dto.isPublic !== undefined) {
      doc.visibility = dto.isPublic ? 'public' : 'private';
    }
    if (dto.visibility !== undefined) {
      doc.isPublic = dto.visibility === 'public';
    }
    if (dto.allowedRoleCodes !== undefined) {
      doc.allowedRoleCodes = this.normalizeList(dto.allowedRoleCodes);
    }
    if (dto.allowedUserIds !== undefined) {
      doc.allowedUserIds = this.normalizeList(dto.allowedUserIds);
    }
    if (dto.allowedTeamIds !== undefined) {
      doc.allowedTeamIds = this.normalizeList(dto.allowedTeamIds);
    }
    if (
      dto.isPublic !== undefined ||
      dto.visibility !== undefined ||
      dto.allowedRoleCodes !== undefined ||
      dto.allowedUserIds !== undefined ||
      dto.allowedTeamIds !== undefined
    ) {
      doc.permissionVersion = (doc.permissionVersion ?? 1) + 1;
    }
    if (dto.updateBy !== undefined) doc.updateBy = dto.updateBy;

    // 状态从非发布 → 发布时，记录发布时间
    if (dto.status !== undefined) {
      if (
        dto.status === DocumentStatus.Published &&
        doc.status !== DocumentStatus.Published &&
        doc.reviewStatus !== 'approved'
      ) {
        throw new ForbiddenException(
          doc.reviewStatus === 'rejected'
            ? '文档审核未通过，请根据审核意见修改后重新提交'
            : '文档尚未通过审核，审核通过后才能发布',
        );
      }
      if (
        dto.status === DocumentStatus.Published &&
        doc.status !== DocumentStatus.Published
      ) {
        doc.publishTime = new Date();
      }
      doc.status = dto.status;
    }

    const saved = await this.em.save(doc);

    if (
      previousStatus === DocumentStatus.Published &&
      saved.status !== DocumentStatus.Published
    ) {
      const pipelineRunId = await this.triggerPipelineAfterUnpublish(saved.id);
      if (dto.content !== undefined) {
        return { ...saved, content: dto.content, pipelineRunId };
      }
      const contentDoc = await this.contentModel
        .findOne({ _id: doc.contentId, deleted: false })
        .lean();
      return { ...saved, content: contentDoc?.content ?? '', pipelineRunId };
    } else if (
      saved.status === DocumentStatus.Published &&
      (previousStatus !== DocumentStatus.Published ||
        this.shouldRebuildPublishedPipeline(dto))
    ) {
      const pipelineRunId = await this.triggerPipelineAfterPublish(saved);
      if (dto.content !== undefined) {
        return { ...saved, content: dto.content, pipelineRunId };
      }
      const contentDoc = await this.contentModel
        .findOne({ _id: doc.contentId, deleted: false })
        .lean();
      return { ...saved, content: contentDoc?.content ?? '', pipelineRunId };
    }

    // 本次已带新正文则直接返回；否则再查一次 Mongo
    if (dto.content !== undefined) {
      return { ...saved, content: dto.content };
    }

    const contentDoc = await this.contentModel
      .findOne({ _id: doc.contentId, deleted: false })
      .lean();
    return { ...saved, content: contentDoc?.content ?? '' };
  }

  /**
   * 发布已审核通过的文档。
   *
   * 流程：
   * 1. 校验文档存在且状态为草稿 / 已发布
   * 2. 写库：status=Published，刷新 publishTime
   * 3. 读 Mongo 正文，投递 RabbitMQ（RAG 向量化 + Search 全文索引）
   * 4. 投递失败写入 MQ outbox 等待补投，不回滚「已发布」状态
   *
   * 异步消费侧见 DocumentPipelineConsumer → PipelineOrchestrator：
   * - RAG：分块 → 嵌入 → ES(kh_chunk)
   * - Search：整篇快照 → ES(kh_document)
   */
  async publish(id: string, userId?: string) {
    this.logger.log(`发布文档：documentId=${id}`);

    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });

    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertAction(doc, userId, 'publish');

    if (doc.reviewStatus !== 'approved') {
      throw new ForbiddenException(
        doc.reviewStatus === 'rejected'
          ? '文档审核未通过，请根据审核意见修改后重新提交'
          : '文档尚未通过审核，审核通过后才能发布',
      );
    }

    // 仅草稿 / 已发布可发布（已发布再次发布会重建索引）
    if (
      doc.status !== DocumentStatus.Draft &&
      doc.status !== DocumentStatus.Published
    ) {
      throw new BadRequestException('当前文档状态不允许发布');
    }

    doc.status = DocumentStatus.Published;
    doc.publishTime = new Date();
    const saved = await this.em.save(doc);

    const contentDoc = await this.contentModel
      .findOne({ _id: doc.contentId, deleted: false })
      .lean();
    const content = contentDoc?.content ?? null;

    const pipelineRunId = await this.triggerPipelineAfterPublish(saved);

    this.logger.log(`文档发布成功：documentId=${id}`);
    return { ...saved, content: content ?? '', pipelineRunId };
  }

  /**
   * 软删除文档
   * Postgres、Mongo 两侧都将 deleted 置为 true（不物理删正文），
   * 并异步清理 ES 搜索索引与向量块。
   */
  async remove(id: string, userId?: string) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });

    if (!doc) {
      throw new NotFoundException(`Document ${id} not found`);
    }
    await this.assertAction(doc, userId, 'delete');

    doc.deleted = true;
    await this.em.save(doc);
    await this.contentModel.updateOne(
      { _id: doc.contentId },
      { $set: { deleted: true } },
    );

    const pipelineRunId = await this.triggerPipelineAfterUnpublish(id);

    return { id, deleted: true, pipelineRunId };
  }

  /** 审核工作台：返回未删除文档及审核留痕。 */
  async listReviewDocuments() {
    const documents = await this.em.find(DocumentEntity, {
      where: { deleted: false },
      order: { updatedAt: 'DESC' },
      take: 200,
    });
    const submitterIds = [
      ...new Set(
        documents
          .map((document) => document.createBy ?? document.authorId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (!submitterIds.length) {
      return documents.map((document) => ({
        ...document,
        submitterUsername: null,
      }));
    }
    const users = await this.em.find(AuthUserEntity, {
      select: { id: true, username: true },
      where: { id: In(submitterIds) },
    });
    const usernameById = new Map(users.map((user) => [user.id, user.username]));
    return documents.map((document) => ({
      ...document,
      submitterUsername:
        usernameById.get(document.createBy ?? document.authorId ?? '') ?? null,
    }));
  }

  /** 顶部通知使用的轻量待审核摘要，不返回正文、解析结果或文件地址。 */
  async pendingReviewNotification() {
    const where = { deleted: false, reviewStatus: 'pending' as const };
    const [pendingCount, documents] = await Promise.all([
      this.em.count(DocumentEntity, { where }),
      this.em.find(DocumentEntity, {
        where,
        order: { updatedAt: 'DESC' },
        take: 5,
      }),
    ]);
    const submitterIds = [
      ...new Set(
        documents
          .map((document) => document.createBy ?? document.authorId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const users = submitterIds.length
      ? await this.em.find(AuthUserEntity, {
          select: { id: true, username: true },
          where: { id: In(submitterIds) },
        })
      : [];
    const usernameById = new Map(users.map((user) => [user.id, user.username]));
    return {
      pendingCount,
      items: documents.map((document) => ({
        id: document.id,
        title: document.title,
        updatedAt: document.updatedAt,
        submitterUsername:
          usernameById.get(document.createBy ?? document.authorId ?? '') ??
          null,
      })),
    };
  }

  /** 审核文档；通过只更新审核状态，正式发布仍由提交人手动触发。 */
  async reviewDocument(
    id: string,
    status: Extract<DocumentReviewStatus, 'approved' | 'rejected'>,
    comment: string | undefined,
    reviewerId: string,
  ) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) throw new NotFoundException(`Document ${id} not found`);
    const wasPublished = doc.status === DocumentStatus.Published;
    doc.reviewStatus = status;
    doc.reviewComment = comment?.trim() || null;
    doc.reviewedBy = reviewerId;
    doc.reviewedAt = new Date();
    // 审核与发布解耦：审核通过后仍保持草稿，避免未经提交人确认就进入正式知识库。
    doc.status = DocumentStatus.Draft;
    doc.publishTime = null;
    const saved = await this.em.save(doc);
    if (wasPublished) await this.triggerPipelineAfterUnpublish(id);
    return saved;
  }

  /** 提交人修改驳回文档后重新提交审核。 */
  async resubmitReview(id: string, userId?: string) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id, deleted: false },
    });
    if (!doc) throw new NotFoundException(`Document ${id} not found`);
    await this.assertAction(doc, userId, 'update');
    if (doc.reviewStatus !== 'rejected') {
      throw new BadRequestException('只有已驳回文档可以重新提交审核');
    }
    doc.reviewStatus = 'pending';
    doc.reviewComment = null;
    doc.reviewedBy = null;
    doc.reviewedAt = null;
    doc.status = DocumentStatus.Draft;
    doc.publishTime = null;
    return this.em.save(doc);
  }

  /** 创建一条先于文件传输落库的上传任务，供刷新后的页面恢复进度。 */
  async createUploadTask(dto: CreateUploadTaskDto) {
    const userId = this.normalizeUserId(dto.userId);
    const fileName = decodeUploadFilename(dto.fileName).trim();
    if (!userId || !fileName) {
      throw new BadRequestException('上传任务缺少用户或文件名');
    }

    const task = this.em.create(DocumentUploadTaskEntity, {
      id: randomUUID(),
      userId,
      fileName: fileName.slice(0, 500),
      fileSize: dto.fileSize,
      contentType: dto.contentType?.trim().slice(0, 255) || null,
      status: 'uploading',
      progress: 15,
      documentId: null,
      errorMessage: null,
      startedAt: new Date(),
      finishedAt: null,
    });

    return this.em.save(task);
  }

  private sweepTimer?: NodeJS.Timeout;
  private sweeping = false;

  async onApplicationBootstrap() {
    // 与任务分表，列表和上传响应不会携带临时文件。完成与失败均清理。
    await this.em.query(`CREATE TABLE IF NOT EXISTS kh_upload_checkpoint (
      task_id uuid PRIMARY KEY REFERENCES kh_document_upload_task(id) ON DELETE CASCADE,
      payload bytea NOT NULL, meta jsonb NOT NULL, owner uuid NOT NULL,
      expires_at timestamptz NOT NULL, retries int NOT NULL DEFAULT 0
    )`);
    void this.recoverUploads();
    this.sweepTimer = setInterval(() => void this.recoverUploads(), 10000);
    this.sweepTimer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweepTimer);
  }

  private async recoverUploads() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      await this.em
        .query(`UPDATE kh_document_upload_task t SET status='failed',progress=100,
        error_message='上传已中断，未保留完整文件，请重新选择文件上传',finished_at=now(),updated_at=now()
        WHERE t.status IN ('uploading','parsing','saving') AND t.document_id IS NULL
        AND updated_at < now() - CASE WHEN status='uploading' THEN interval '15 minutes' ELSE interval '1 minute' END
        AND NOT EXISTS (SELECT 1 FROM kh_upload_checkpoint c WHERE c.task_id=t.id)`);
      // 每次只取一个二进制文件，避免重启后大量文件同时占满内存。
      const owner = randomUUID();
      const rows: Array<{
        task_id: string;
        payload: Buffer;
        meta: UploadParseDto;
        retries: number;
      }> = await this.em.query(
        `
        WITH stale AS (
          SELECT c.task_id FROM kh_upload_checkpoint c JOIN kh_document_upload_task t ON t.id=c.task_id
          WHERE c.expires_at<=now() AND t.status IN ('parsing','saving') AND t.document_id IS NULL
          ORDER BY c.expires_at LIMIT 1 FOR UPDATE OF c SKIP LOCKED
        ), claimed AS (
          UPDATE kh_upload_checkpoint c SET owner=$1,expires_at=now()+interval '30 seconds',retries=retries+1
          FROM stale WHERE stale.task_id=c.task_id RETURNING c.*
        ) SELECT * FROM claimed`,
        [owner],
      );
      const row = rows[0];
      if (!row) return;
      const task = await this.findUploadTaskForUser(
        row.task_id,
        row.meta.createBy ?? row.meta.authorId,
      );
      if (row.retries > 3) {
        await this.failUpload(task, owner, '多次恢复中断，请重新上传');
        return;
      }
      this.logger.log(`恢复上传任务 ${task.id}，第 ${row.retries} 次`);
      await this.processUpload(
        task,
        owner,
        {
          originalname: task.fileName,
          size: row.payload.length,
          mimetype: task.contentType ?? undefined,
          buffer: row.payload,
        },
        row.meta,
      );
    } catch (error) {
      this.logger.warn(
        `上传恢复异常：${error instanceof Error ? error.name : 'unknown'}`,
      );
    } finally {
      this.sweeping = false;
    }
  }

  private async failUpload(
    task: DocumentUploadTaskEntity,
    owner: string,
    message: string,
  ) {
    await this.em.transaction(async (tx) => {
      await this.releaseCheckpoint(tx, task.id, owner);
      await tx.update(DocumentUploadTaskEntity, task.id, {
        status: 'failed',
        progress: 100,
        errorMessage: message.slice(0, 2000),
        finishedAt: new Date(),
      });
    });
  }

  private async releaseCheckpoint(
    tx: EntityManager,
    id: string,
    owner: string,
  ) {
    const removed: unknown[] = await tx.query(
      `WITH released AS (DELETE FROM kh_upload_checkpoint WHERE task_id=$1 AND owner=$2 AND expires_at>now() RETURNING task_id) SELECT * FROM released`,
      [id, owner],
    );
    if (!removed.length) throw new Error('上传任务已由其他进程接管');
  }

  private async processUpload(
    task: DocumentUploadTaskEntity,
    owner: string,
    file: MultipartFile,
    meta: UploadParseDto,
  ) {
    const heartbeat = setInterval(() => {
      void this.em
        .query(
          "UPDATE kh_upload_checkpoint SET expires_at=now()+interval '30 seconds' WHERE task_id=$1 AND owner=$2 AND expires_at>now()",
          [task.id, owner],
        )
        .catch(() => this.logger.warn('上传续租失败'));
    }, 10000);
    try {
      return await this.parseAndCreateDocument(
        file,
        meta,
        async () => {
          const changed: unknown[] = await this.em.query(
            `WITH changed AS (
          UPDATE kh_document_upload_task t SET status='saving',progress=80,updated_at=now()
          FROM kh_upload_checkpoint c WHERE t.id=$1 AND c.task_id=t.id AND c.owner=$2 AND c.expires_at>now() RETURNING t.id
        ) SELECT * FROM changed`,
            [task.id, owner],
          );
          if (!changed.length) throw new Error('上传任务已被接管');
        },
        {
          id: task.id,
          owner,
          // A takeover reuses the full checkpoint bytes for the same attempt.
          stableObjectId: createHash('sha256')
            .update(`${task.id}:${task.startedAt?.getTime() ?? 'legacy'}`)
            .digest('hex'),
        },
      );
    } catch (error) {
      await this.failUpload(
        task,
        owner,
        error instanceof Error ? error.message : String(error),
      ).catch(() => this.logger.warn('无法更新上传状态，等待恢复检查'));
      throw error;
    } finally {
      clearInterval(heartbeat);
    }
  }

  async listUploadTasks(userId?: string) {
    const normalizedUserId = this.normalizeUserId(userId);
    if (!normalizedUserId) return { items: [] };
    const items = await this.em.find(DocumentUploadTaskEntity, {
      where: { userId: normalizedUserId },
      order: { createdAt: 'DESC' },
      take: 20,
    });
    return { items };
  }

  /** 将当前用户的一条失败任务重置为上传中，并更新本次重新选择的文件信息。 */
  async retryUploadTask(id: string, dto: CreateUploadTaskDto) {
    const task = await this.findUploadTaskForUser(id, dto.userId);
    if (task.status !== 'failed') {
      throw new BadRequestException('只有失败的上传任务可以重新上传');
    }

    const fileName = decodeUploadFilename(dto.fileName).trim();
    if (!fileName) throw new BadRequestException('重新上传的文件名不能为空');

    const next = {
      fileName: fileName.slice(0, 500),
      fileSize: dto.fileSize,
      contentType: dto.contentType?.trim().slice(0, 255) || null,
      status: 'uploading' as const,
      progress: 15,
      documentId: null,
      errorMessage: null,
      startedAt: new Date(Math.max(Date.now(), (task.startedAt?.getTime() ?? 0) + 1)),
      finishedAt: null,
    };
    const updated = await this.em.update(DocumentUploadTaskEntity, this.uploadAttempt(task), next);
    if (!updated.affected) throw new BadRequestException('上传任务状态已变更，请刷新后重试');
    return { ...task, ...next };
  }

  /** 删除当前用户已结束的上传任务；处理中任务必须先完成或失败。 */
  async removeUploadTask(id: string, userId?: string) {
    const task = await this.findUploadTaskForUser(id, userId);
    if (['uploading', 'parsing', 'saving'].includes(task.status)) {
      throw new BadRequestException('处理中上传任务不能删除');
    }

    const deleted = await this.em.delete(DocumentUploadTaskEntity, this.uploadAttempt(task));
    if (!deleted.affected) throw new BadRequestException('上传任务状态已变更，请刷新后重试');
    return { id, deleted: true };
  }

  private uploadAttempt(task: DocumentUploadTaskEntity) {
    return {
      id: task.id,
      userId: task.userId,
      status: task.status,
      startedAt: task.startedAt ?? IsNull(),
    };
  }

  /** 上传并解析文件 → 创建草稿文档 */
  async uploadAndCreateDocument(
    file: MultipartFile,
    meta: UploadParseDto = {},
  ) {
    const task = meta.uploadTaskId
      ? await this.findOwnedUploadTask(
          meta.uploadTaskId,
          meta.createBy ?? meta.authorId,
        )
      : null;

    if (!task) return this.parseAndCreateDocument(file, meta, async () => {});
    const owner = randomUUID();
    this.assertUploadMatchesTask(task, file);
    if (!file.buffer?.length || file.buffer.length !== task.fileSize) {
      throw new BadRequestException('上传内容不完整');
    }
    // An invalid or losing upload must not fail another request using this task.
    await this.em.transaction(async (tx) => {
      const claim = await tx.update(
        DocumentUploadTaskEntity,
        this.uploadAttempt(task),
        { status: 'parsing', progress: 45 },
      );
      if (!claim.affected) throw new BadRequestException('上传任务已处理');
      await tx.query(
        "INSERT INTO kh_upload_checkpoint(task_id,payload,meta,owner,expires_at) VALUES ($1,$2,$3,$4,now()+interval '30 seconds')",
        [task.id, file.buffer, JSON.stringify(meta), owner],
      );
    });
    return this.processUpload(task, owner, file, meta);
  }

  private async parseAndCreateDocument(
    file: MultipartFile,
    meta: UploadParseDto,
    onSaving: () => Promise<void>,
    upload?: { id: string; owner: string; stableObjectId: string },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('文件不能为空');
    }

    const originalFilename = decodeUploadFilename(file.originalname);
    const extension = getExtension(originalFilename);

    if (!this.fileParserService.isSupported(extension)) {
      throw new BadRequestException(
        `不支持的文件格式: ${extension}，支持的格式: ${this.fileParserService.supportedList()}`,
      );
    }

    this.logger.log(
      `上传并解析文件：name=${originalFilename}, size=${file.size}, ext=${extension}`,
    );

    let parseResult: ParseResult;
    try {
      parseResult = await this.fileParserService.parseDetailed({
        originalname: originalFilename,
        buffer: file.buffer,
        size: file.size,
      });
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `文件解析失败：name=${originalFilename}, error=${message}`,
      );
      throw new BadRequestException(`文件解析失败: ${message}`);
    }

    const parsedContent = parseResult.markdown;
    await onSaving();

    let fileUrl: string | null = null;
    let originalObject: { key: string; name: string } | undefined;
    if (this.rustfs.isEnabled()) {
      try {
        const options = {
          fileName: originalFilename,
          contentType: file.mimetype || 'application/octet-stream',
          prefix: 'documents',
          stableObjectId: upload?.stableObjectId,
        };
        const isPng = extension === 'png' &&
          file.buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
        const isPdf = extension === 'pdf' && file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-'));
        if (extension === 'xlsx' || isPng || isPdf) {
          const uploaded = await this.rustfs.uploadObject(file.buffer, options);
          fileUrl = uploaded.url;
          originalObject = { key: uploaded.key, name: originalFilename };
        } else {
          fileUrl = await this.rustfs.uploadBytes(file.buffer, options);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`原文件上传 RustFS 失败：${message}`);
        throw new BadRequestException(`原文件上传失败: ${message}`);
      }
    } else {
      this.logger.warn('RustFS 未启用，跳过原文件上传');
    }

    const title = titleFromFilename(originalFilename);
    const classification = this.classificationService.classify({
      title,
      filename: originalFilename,
      extension,
      content: parsedContent,
    });
    const originalFileAsset =
      fileUrl == null
        ? []
        : [
            {
              type: 'file',
              path: originalFilename,
              url: fileUrl,
              contentType: file.mimetype || 'application/octet-stream',
              extension,
            },
          ];

    const created = await this.create(
      {
        title,
        content: parsedContent,
        parseProvider: parseResult.provider,
        parseMeta: {
          ...parseResult.meta,
          classification,
          originalFile: {
            name: originalFilename,
            url: fileUrl,
            extension,
            contentType: file.mimetype || 'application/octet-stream',
            size: file.size,
          },
        },
        parseBlocks: parseResult.blocks,
        parseAssets: [...originalFileAsset, ...(parseResult.assets ?? [])],
        categoryId: meta.categoryId ?? classification.id,
        teamId: meta.teamId,
        authorId: meta.authorId,
        tags: meta.tags,
        remark: meta.remark,
        createBy: meta.createBy,
        isPublic: meta.isPublic,
        status: DocumentStatus.Draft,
      },
      upload,
      originalObject,
      parseResult.workbookTables,
    );

    const previewLen = Math.min(200, parsedContent.length);
    const result = {
      documentId: created.id,
      title,
      fileUrl,
      fileSize: file.size,
      fileExtension: extension,
      contentLength: parsedContent.length,
      contentPreview: parsedContent.slice(0, previewLen),
      parseProvider: parseResult.provider,
      parseStats: parseResult.meta?.blockStats ?? null,
      classification,
      status: DocumentStatus.Draft,
    };

    this.logger.log(
      `文件解析并创建文档成功：documentId=${created.id}, title=${title}, ext=${extension}, chars=${parsedContent.length}, fileUrl=${fileUrl}`,
    );

    return result;
  }

  private async findOwnedUploadTask(id: string, userId?: string) {
    const task = await this.findUploadTaskForUser(id, userId);
    if (task.status !== 'uploading') {
      throw new BadRequestException(`上传任务当前状态不可处理: ${task.status}`);
    }
    return task;
  }

  private async findUploadTaskForUser(id: string, userId?: string) {
    const normalizedUserId = this.normalizeUserId(userId);
    if (!normalizedUserId) {
      throw new BadRequestException('上传任务缺少用户信息');
    }
    const task = await this.em.findOne(DocumentUploadTaskEntity, {
      where: { id, userId: normalizedUserId },
    });
    if (!task) throw new NotFoundException(`Upload task ${id} not found`);
    return task;
  }

  private assertUploadMatchesTask(
    task: DocumentUploadTaskEntity,
    file: MultipartFile,
  ) {
    const fileName = decodeUploadFilename(file?.originalname ?? '');
    if (fileName !== task.fileName || file.size !== task.fileSize) {
      throw new BadRequestException('上传文件与任务记录不一致');
    }
  }

  /**
   * 从正文截取预览摘要
   * 压缩连续空白后截断到 maxLen，超出则追加省略号
   */
  private extractOriginalFile(
    contentDoc?: {
      parseMeta?: unknown;
      parseAssets?: unknown[];
    } | null,
    fallbackTitle?: string,
  ) {
    if (!contentDoc) return null;

    const parseMeta = this.isRecord(contentDoc.parseMeta)
      ? contentDoc.parseMeta
      : {};
    const fromMeta = this.isRecord(parseMeta.originalFile)
      ? parseMeta.originalFile
      : null;
    const fromAsset = Array.isArray(contentDoc.parseAssets)
      ? contentDoc.parseAssets.find((asset) => {
          return (
            this.isRecord(asset) &&
            asset.type === 'file' &&
            (typeof asset.url === 'string' ||
              typeof asset.path === 'string' ||
              typeof asset.name === 'string')
          );
        })
      : null;

    const inferredExtension = this.inferExtensionFromParseAssets(
      contentDoc.parseAssets,
    );
    const source = this.isRecord(fromMeta)
      ? fromMeta
      : this.isRecord(fromAsset)
        ? fromAsset
        : null;
    if (!source) {
      return inferredExtension && fallbackTitle
        ? {
            name: `${fallbackTitle}.${inferredExtension}`,
            url: null,
            extension: inferredExtension,
            contentType: null,
            size: null,
            inferred: true,
          }
        : null;
    }

    const name =
      this.optionalString(source.name) ??
      this.optionalString(source.path) ??
      this.optionalString(source.url);
    const extension =
      this.optionalString(source.extension) ??
      (name ? getExtension(name) : null) ??
      inferredExtension;

    if (!name && !extension) return null;

    return {
      name,
      url: this.optionalString(source.url),
      extension,
      contentType: this.optionalString(source.contentType),
      size: this.optionalNumber(source.size),
      inferred: false,
    };
  }

  private inferExtensionFromParseAssets(parseAssets?: unknown[]) {
    if (!Array.isArray(parseAssets)) return null;

    const text = parseAssets
      .filter((asset) => this.isRecord(asset))
      .map((asset) => {
        const url = typeof asset.url === 'string' ? asset.url : '';
        const path = typeof asset.path === 'string' ? asset.path : '';
        return `${url} ${path}`;
      })
      .join('\n')
      .toLowerCase();

    if (text.includes('pdf-images')) return 'pdf';
    if (text.includes('docx-images')) return 'docx';
    if (text.includes('xlsx-images')) return 'xlsx';
    if (text.includes('pptx-images')) return 'pptx';
    return null;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private optionalString(value: unknown) {
    return typeof value === 'string' && value.trim() ? value : null;
  }

  private optionalNumber(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  private getCategoryName(categoryId?: string | null) {
    if (!categoryId) return null;
    return (
      DOCUMENT_CATEGORY_LABEL_BY_ID.get(String(categoryId)) ??
      String(categoryId)
    );
  }

  private async loadContentMetadata(items: DocumentEntity[]) {
    const contentDocs = items.length
      ? await this.contentModel
          .find({
            _id: { $in: items.map((item) => item.contentId) },
            deleted: false,
          })
          .select({ parseMeta: 1, parseAssets: 1 })
          .lean()
      : [];

    return new Map(
      contentDocs.map((contentDoc) => [String(contentDoc._id), contentDoc]),
    );
  }

  private toDocumentListItem(
    item: DocumentEntity,
    contentMap: Map<string, { parseMeta?: unknown; parseAssets?: unknown[] }>,
  ) {
    return {
      ...item,
      categoryName: this.getCategoryName(item.categoryId),
      originalFile: this.extractOriginalFile(
        contentMap.get(item.contentId),
        item.title,
      ),
    };
  }

  private normalizeDocumentIds(idsInput: string | string[]) {
    const rawIds = Array.isArray(idsInput)
      ? idsInput
      : String(idsInput ?? '').split(',');

    return [...new Set(rawIds.map((id) => id.trim()).filter(Boolean))].slice(
      0,
      100,
    );
  }

  private applyReadableFilter(
    qb: SelectQueryBuilder<DocumentEntity>,
    context: RbacUserContext,
  ) {
    if (
      !this.authorizationService ||
      (!this.authorizationService.hasPermission(context, 'document:read') &&
        !this.authorizationService.hasPermission(context, 'document:read_all'))
    ) {
      qb.andWhere('1 = 0');
      return;
    }

    if (!context.userId) {
      qb.andWhere('1 = 0');
      return;
    }

    const predicates = [
      'doc.is_public = :isPublic',
      "doc.visibility = 'public'",
    ];
    const params: Record<string, unknown> = { isPublic: true };
    predicates.push(
      'doc.create_by = :rbacUserId',
      'doc.author_id = :rbacUserId',
    );
    params.rbacUserId = context.userId;

    if (context.isSystemAdmin) return;
    predicates.push(`doc.allowed_user_ids ? :rbacUserId`);
    if (context.teamIds.length) {
      predicates.push(
        'doc.team_id IN (:...rbacTeamIds)',
        `doc.allowed_team_ids ?| ARRAY[:...rbacTeamIds]`,
      );
      params.rbacTeamIds = context.teamIds;
    }
    if (context.roleCodes.length) {
      predicates.push(`doc.allowed_role_codes ?| ARRAY[:...rbacRoleCodes]`);
      params.rbacRoleCodes = context.roleCodes;
    }

    qb.andWhere(`(${predicates.join(' OR ')})`, params);
  }

  private async assertReadable(doc: DocumentEntity, userId?: string | null) {
    const context = await this.resolveRbacContext(this.normalizeUserId(userId));
    if (
      this.authorizationService?.canAccessDocument(doc, 'read', context) ??
      this.canRead(doc, userId)
    ) {
      return;
    }
    throw new NotFoundException(`Document ${doc.id} not found`);
  }

  private async assertAction(
    doc: DocumentEntity,
    userId: string | null | undefined,
    action: 'update' | 'publish' | 'delete',
  ) {
    const context = await this.resolveRbacContext(this.normalizeUserId(userId));
    if (
      this.authorizationService?.canAccessDocument(doc, action, context) ??
      this.isOwner(doc, userId)
    ) {
      return;
    }
    throw new ForbiddenException('当前用户没有操作该文档的权限');
  }

  private canRead(doc: DocumentEntity, userId?: string | null) {
    return doc.isPublic || this.isOwner(doc, userId);
  }

  private isOwner(doc: DocumentEntity, userId?: string | null) {
    const normalizedUserId = this.normalizeUserId(userId);
    if (!normalizedUserId) return false;
    return (
      doc.createBy === normalizedUserId || doc.authorId === normalizedUserId
    );
  }

  private normalizeUserId(userId?: string | null) {
    const normalized = String(userId ?? '').trim();
    return normalized || null;
  }

  private normalizeList(values?: string[]) {
    return [
      ...new Set(
        (values ?? []).map((value) => String(value).trim()).filter(Boolean),
      ),
    ];
  }

  private parseTeamIds(value?: string) {
    return String(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  private async resolveRbacContext(
    userId?: string | null,
    teamIds: string[] = [],
  ): Promise<RbacUserContext> {
    if (this.authorizationService) {
      return this.authorizationService.resolveUserContext(userId, teamIds);
    }
    return {
      userId: this.normalizeUserId(userId),
      roleCodes: [],
      roleIds: [],
      roleGrants: [],
      permissionCodes: [],
      teamIds,
      isSystemAdmin: false,
      permissionVersion: 1,
    };
  }

  private buildContentSummary(content: string, maxLen = 200): string {
    const trimmed = content.trim().replace(/\s+/g, ' ');
    return trimmed.length <= maxLen
      ? trimmed
      : `${trimmed.slice(0, maxLen)}...`;
  }

  /**
   * 统计正文字数（中英混合）
   * - 中日韩汉字：每个字符计 1 字
   * - 英文等拉丁文本：按空白分词，每个单词计 1 字
   */
  private countWords(content: string): number {
    const trimmed = content.trim();
    if (!trimmed) return 0;

    // 匹配所有 CJK 统一汉字（U+4E00–U+9FFF），每个汉字算 1
    const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) ?? []).length;

    // 去掉汉字后，剩余按空白切分为英文单词再计数
    const latin = trimmed
      .replace(/[\u4e00-\u9fff]/g, ' ') // 汉字替换为空格，避免与英文粘连
      .trim()
      .split(/\s+/) // 按连续空白分词
      .filter(Boolean).length; // 去掉空串

    return cjk + latin;
  }

  private shouldRebuildPublishedPipeline(dto: UpdateDocumentDto) {
    return [
      'content',
      'parseProvider',
      'parseMeta',
      'parseBlocks',
      'summary',
      'title',
      'categoryId',
      'teamId',
      'authorId',
      'tags',
      'isPublic',
      'visibility',
      'allowedRoleCodes',
      'allowedUserIds',
      'allowedTeamIds',
      'visibility',
      'allowedRoleCodes',
      'allowedUserIds',
      'allowedTeamIds',
    ].some((key) => dto[key as keyof UpdateDocumentDto] !== undefined);
  }

  private async triggerPipelineAfterPublish(document: DocumentEntity) {
    try {
      return await this.pipelinePublisher.afterPublish(document);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `发布后管线投递失败（不影响发布）：documentId=${document.id}, error=${message}`,
      );
      return null;
    }
  }

  private async triggerPipelineAfterUnpublish(documentId: string) {
    try {
      return await this.pipelinePublisher.afterUnpublish(documentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `下架/删除后索引清理投递失败：documentId=${documentId}, error=${message}`,
      );
      return null;
    }
  }
}
