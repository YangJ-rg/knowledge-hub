import {
  Controller,
  Get,
  Header,
  StreamableFile,
  Post,
  Put,
  Body,
  Patch,
  Param,
  Delete,
  Query,
  UploadedFile as NestUploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SearchDocumentDto } from '../retrieval/dto/search-document.dto';
import { RetrievalService } from '../retrieval/retrieval.service';
import { DocumentService } from './document.service';
import { DocumentClassificationService } from './classification/document-classification.service';
import { CreateDocumentDto } from './dto/create-document.dto';
import { CreateUploadTaskDto } from './dto/create-upload-task.dto';
import { UpdateDocumentDto } from './dto/update-document.dto';
import { QueryDocumentDto } from './dto/query-document.dto';
import { UploadParseDto } from './dto/upload-parse.dto';
import type { UploadedFile as MultipartFile } from './types/uploaded-file';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import {
  resolveRequestTeams,
  resolveRequestUserId,
} from '../common/security/request-user';

/** 文档接口 */
@Controller('documents')
export class DocumentController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly retrievalService: RetrievalService,
    private readonly classificationService: DocumentClassificationService,
  ) {}

  /** 创建文档 */
  @Post()
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_CREATE)
  create(
    @Body() dto: CreateDocumentDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.create({
      ...dto,
      createBy: resolveRequestUserId(user, dto.createBy),
      authorId: user?.id ?? dto.authorId,
    });
  }

  /** 上传文件并解析为 Markdown，创建草稿（form-data 字段名: file） */
  @Post('upload/parse')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_CREATE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 50 * 1024 * 1024 },
    }),
  )
  uploadAndParse(
    @NestUploadedFile() file: MultipartFile,
    @Body() meta: UploadParseDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!file) {
      throw new BadRequestException('请上传文件（form-data 字段名: file）');
    }
    return this.documentService.uploadAndCreateDocument(file, {
      ...meta,
      createBy: resolveRequestUserId(user, meta.createBy),
      authorId: user?.id ?? meta.authorId,
    });
  }

  /** 在文件传输前创建持久化上传任务。 */
  @Post('upload-tasks')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_CREATE)
  createUploadTask(
    @Body() dto: CreateUploadTaskDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.createUploadTask({
      ...dto,
      userId:
        resolveRequestUserId(user, dto.userId, { required: Boolean(user) }) ??
        dto.userId,
    });
  }

  /** 查询当前用户最近的上传、解析和保存任务。 */
  @Get('upload-tasks')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_CREATE)
  listUploadTasks(
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.listUploadTasks(
      resolveRequestUserId(user, userId),
    );
  }

  /** 重置失败任务并等待客户端重新上传文件。 */
  @Post('upload-tasks/:id/retry')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_CREATE)
  retryUploadTask(
    @Param('id') id: string,
    @Body() dto: CreateUploadTaskDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.retryUploadTask(id, {
      ...dto,
      userId:
        resolveRequestUserId(user, dto.userId, { required: Boolean(user) }) ??
        dto.userId,
    });
  }

  /** 删除已结束的上传任务记录。 */
  @Delete('upload-tasks/:id')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_DELETE)
  removeUploadTask(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.removeUploadTask(
      id,
      resolveRequestUserId(user, userId),
    );
  }

  /** 分页查询文档列表（仅元数据） */
  @Get()
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  findAll(
    @Query() query: QueryDocumentDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.findAll({
      ...query,
      userId: resolveRequestUserId(user, query.userId),
      teamIds: resolveRequestTeams(user).join(','),
    });
  }

  /** 文档自动分类字典。 */
  @Get('categories')
  categories() {
    return this.classificationService.listCategories();
  }

  /** 按 ID 批量查询当前用户可见的文档元数据（不含正文）。 */
  @Get('batch')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  findBatch(
    @Query('ids') ids: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.findManyByIds(
      ids,
      resolveRequestUserId(user, userId),
    );
  }

  /** 检索文档知识：自动路由 Hybrid / Graph，再经过 RRF 与 Cross Encoder 重排序。 */
  @Post('search')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_SEARCH,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  async search(
    @Body() dto: SearchDocumentDto,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('metadata') metadata?: string,
  ) {
    const result = await this.retrievalService.search({
      ...dto,
      userId: resolveRequestUserId(user, dto.userId),
      teamIds: resolveRequestTeams(user),
      role: undefined,
    });
    if (metadata !== 'true') return result;
    const ids = [...new Set(result.results.map(row => row.documentId))];
    const data = await this.documentService.findManyByIds(ids, resolveRequestUserId(user, dto.userId))
      .catch(() => ({ items: [] }));
    return { ...result, documents: data.items };
  }

  /** 审核工作台：查询文档审核队列。 */
  @Get('review-workbench')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_REVIEW)
  reviewWorkbench() {
    return this.documentService.listReviewDocuments();
  }

  /** 当前审核员的顶部待审通知。 */
  @Get('review-notification')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_REVIEW)
  reviewNotification() {
    return this.documentService.pendingReviewNotification();
  }

  /** 审核文档：通过后保持草稿，由提交人手动发布；驳回后保留为草稿。 */
  @Patch(':id/review')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_REVIEW)
  review(
    @Param('id') id: string,
    @Body() body: { status?: 'approved' | 'rejected'; comment?: string },
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (body.status !== 'approved' && body.status !== 'rejected') {
      throw new BadRequestException('审核状态只能是 approved 或 rejected');
    }
    if (body.status === 'rejected' && (typeof body.comment !== 'string' || !body.comment.trim())) {
      throw new BadRequestException('请填写驳回原因');
    }
    return this.documentService.reviewDocument(
      id,
      body.status,
      body.comment,
      resolveRequestUserId(user, undefined, { required: true })!,
    );
  }

  /** 发布已审核通过的文档（发布后 MQ 异步触发 RAG / KG / ES） */
  @Put(':id/publish')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_PUBLISH)
  publish(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.publish(id, resolveRequestUserId(user, userId));
  }

  /** 提交人修改驳回文档后重新提交审核。 */
  @Post(':id/resubmit-review')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_UPDATE)
  resubmitReview(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.resubmitReview(
      id,
      resolveRequestUserId(user, undefined, { required: true }),
    );
  }

  /** 本人待审草稿的只读正文预览。 */
  @Get(':id/pending-preview')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  pendingPreview(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.findOwnPendingPreview(
      id,
      resolveRequestUserId(user, undefined, { required: true })!,
    );
  }

  /** 经当前用户文档读权限校验后下载 Excel 原件。 */
  @Get(':id/workbook-original')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  async downloadWorkbookOriginal(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const { name, stream } = await this.documentService.downloadWorkbookOriginal(
      id,
      resolveRequestUserId(user, undefined, { required: true })!,
    );
    const encodedName = encodeURIComponent(name).replace(/[!'()*]/g, (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return new StreamableFile(stream, {
      type: 'application/octet-stream',
      disposition: `attachment; filename="workbook.xlsx"; filename*=UTF-8''${encodedName}`,
    });
  }

  @Get(':id/png-original')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  async readPngOriginal(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const { name, stream } = await this.documentService.readPngOriginal(
      id,
      resolveRequestUserId(user, undefined, { required: true })!,
    );
    const encodedName = encodeURIComponent(name).replace(/[!'()*]/g, (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return new StreamableFile(stream, {
      type: 'image/png',
      disposition: `inline; filename="original.png"; filename*=UTF-8''${encodedName}`,
    });
  }

  @Get(':id/pdf-original')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_READ, RBAC_PERMISSIONS.DOCUMENT_READ_ALL)
  async readPdfOriginal(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    const { name, stream } = await this.documentService.readPdfOriginal(
      id,
      resolveRequestUserId(user, undefined, { required: true })!,
      user?.teamIds ?? [],
    );
    const encodedName = encodeURIComponent(name).replace(/[!'()*]/g, (char) =>
      `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return new StreamableFile(stream, {
      type: 'application/pdf',
      disposition: `inline; filename="original.pdf"; filename*=UTF-8''${encodedName}`,
    });
  }

  /** 查询文档详情（含正文） */
  @Get(':id')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_READ,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  findOne(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.findOne(
      id,
      true,
      resolveRequestUserId(user, userId),
    );
  }

  /** 更新文档 */
  @Patch(':id')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateDocumentDto,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.update(
      id,
      dto,
      resolveRequestUserId(user, userId),
    );
  }

  /** 软删除文档 */
  @Delete(':id')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_DELETE)
  remove(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.documentService.remove(id, resolveRequestUserId(user, userId));
  }
}
