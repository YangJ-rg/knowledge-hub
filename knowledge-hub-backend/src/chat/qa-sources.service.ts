import { mapCitationMarkers } from '../retrieval/citation-markers';
import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { InjectEntityManager } from '@nestjs/typeorm';
import { Model } from 'mongoose';
import { EntityManager, EntityNotFoundError, In } from 'typeorm';
import { CodeRepositoryService } from '../code/code-repository.service';
import { CodeEvidenceEntity } from '../code/entities/code-evidence.entity';
import { CodeRepositoryEntity } from '../code/entities/code-repository.entity';
import {
  DocumentEntity,
  DocumentStatus,
} from '../document/entities/document.entity';
import {
  DocumentContent,
  type DocumentContentDocument,
} from '../document/schemas/document-content.schema';
import { AgentSecurityService } from '../security/agent-security.service';
import { AuthorizationService } from '../rbac/authorization.service';
import { RBAC_PERMISSIONS, type RbacUserContext } from '../rbac/rbac.types';
import type { IntentSummary } from '../intent/intent.types';
import type {
  AnswerCitation,
  CodeAskResult,
} from '../retrieval/types/answer.types';
import {
  ChatMessageEntity,
  ChatMessageRole,
} from './entities/chat-message.entity';
import { QaRecordEntity } from './entities/qa-record.entity';

/** 只返回可展示字段。marker 永远使用原答复编号，过滤不可见来源后不补位。 */
export interface QaSource {
  kind: 'document' | 'code';
  marker: string | null;
  title: string;
  content: string;
  context?: { before: string; match: string; after: string };
  documentId?: string;
  chunkId?: string;
  headingPath?: string;
  workbook?: { sheet?: string; range?: string };
  pageNumber?: number;
  updatedAt?: string;
  repositoryId?: string;
  repositoryName?: string;
  relativePath?: string;
  qualifiedName?: string;
  language?: string;
  startLine?: number;
  endLine?: number;
  sourceRevision?: number;
  commitSha?: string;
}

/** 历史回答和来源面板共用依赖提取逻辑，多意图中未展示的前置任务也可能影响最终答案。 */
export function evidenceDependencies(
  message: Pick<ChatMessageEntity, 'metadata' | 'citations'>,
) {
  const code = message.metadata?.code as CodeAskResult | undefined;
  const multi = message.metadata?.multiIntent as IntentSummary | undefined;
  const documents = (message.citations ?? []).map((c) => c?.documentId);
  const repositories = code?.repositoryId ? [code.repositoryId] : [];
  for (const result of multi?.results ?? []) {
    for (const c of result.citations ?? []) documents.push(c?.documentId);
    if (result.code?.repositoryId) repositories.push(result.code.repositoryId);
  }
  return { documents, repositories };
}

/** 旧记录可能有自动追加的尾注，不能用它建立正文关联。 */
function answerEvidence(answer: string) {
  const text = answer.replace(/^[ \t]*参考\s*[:：]\s*(?:\[C?\d+]\s*)+$/gm, '');
  const markers = new Set<string>();
  mapCitationMarkers(text, (marker, token) => {
    markers.add(marker);
    return token;
  });
  return { markers, text: text.trim() };
}

/**
 * 检索片段可能附带分块时合成的标题路径和父块。只展示今天仍能在正文中
 * 找到的文字。同一段出现多次时保留片段但不声称定位成功。
 */
function citationFragment(citation: AnswerCitation) {
  let fragment = citation.content
    .replace(/\r\n/g, '\n')
    .split('\n\n[父块上下文]\n')[0]
    .trim();
  const headingPath = citation.headingPath?.trim();
  const prefix = headingPath ? `${headingPath}\n\n` : '';
  if (prefix && fragment.startsWith(prefix))
    fragment = fragment.slice(prefix.length).trim();
  return fragment;
}

function locate(citation: AnswerCitation, content: string) {
  const fragment = citationFragment(citation);
  if (!fragment) return;
  const start = content.indexOf(fragment);
  if (start < 0) {
    // 父块可能由有重叠的子块拼成，在原文中并不连续。只保留可以逐字复核
    // 的较长正文段落作参考，不将其当作完整引文，也不猜测定位点。
    const paragraph = fragment
      .split(/\n{2,}/)
      .map((part) => part.trim())
      .filter(
        (part) =>
          part.length >= 24 &&
          part !== citation.headingPath &&
          !/^#{1,6}\s/.test(part),
      )
      .sort((a, b) => b.length - a.length)
      .find((part) => content.includes(part));
    if (!paragraph) return;
    return { content: paragraph.slice(0, 4000), partial: true };
  }
  const match = fragment.slice(0, 4000);
  const end = start + match.length;
  return {
    partial: false,
    content: match,
    context:
      content.indexOf(fragment, start + 1) === -1
        ? {
            before: content.slice(Math.max(0, start - 500), start),
            match,
            after: content.slice(end, end + 500),
          }
        : undefined,
  };
}

@Injectable()
export class QaSourcesService {
  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly auth: AuthorizationService,
    private readonly repositories: CodeRepositoryService,
    @InjectModel(DocumentContent.name)
    private readonly contents: Model<DocumentContentDocument>,
    private readonly security: AgentSecurityService,
  ) {}

  /** 会话归属与未删除条件合并到查询，避免暴露他人问答是否存在。 */
  private async loadEvidence(
    id: string,
    userId: string | undefined,
    teamIds: string[],
  ) {
    if (!userId) throw new NotFoundException();
    const record = await this.em.findOne(QaRecordEntity, {
      where: { id, session: { userId, deleted: false } },
    });
    if (!record) throw new NotFoundException();
    const user = await this.auth.resolveRetrievalContext(userId, teamIds, true);
    if (!this.auth.hasPermission(user, RBAC_PERMISSIONS.CHAT_READ))
      throw new NotFoundException();
    const [message, rows] = await Promise.all([
      this.em
        .createQueryBuilder(ChatMessageEntity, 'message')
        .select(['message.metadata'])
        .where('message.session_id = :session', { session: record.sessionId })
        .andWhere('message.role = :role', { role: ChatMessageRole.Assistant })
        .andWhere("message.metadata ->> 'qaRecordId' = :id", { id: record.id })
        .getOne(),
      this.em.find(CodeEvidenceEntity, {
        where: { qaRecordId: id },
        order: { startLine: 'ASC' },
      }),
    ]);
    const { documents, repositories } = evidenceDependencies({
      metadata: message?.metadata,
      citations: record.citations,
    });
    repositories.push(...rows.map((row) => row.repositoryId));
    const [docs, repos] = await Promise.all([
      this.documents(documents, user),
      this.readableRepos(repositories, user),
    ]);
    // 失权与定位失败分开处理。任一依赖失权时不向浏览器透露其余来源或回答细节。
    if (
      documents.some((docId) => !docs.some((doc) => doc.id === docId)) ||
      repositories.some((repoId) => !repos.has(repoId))
    )
      return null;
    // 同步会替换索引，避免把旧快照的行号或代码片段当成当前证据。
    const currentRows = rows.flatMap((row) => {
      const repo = repos.get(row.repositoryId);
      if (
        !repo ||
        !repo.sourceRevision ||
        repo.sourceRevision !== row.sourceRevision ||
        (repo.commitSha ?? null) !== (row.commitSha ?? null)
      )
        return [];
      return [{ row, repo }];
    });
    return { record, message, docs, currentRows };
  }

  private async documents(ids: string[], user: RbacUserContext) {
    if (!ids.length) return [];
    const docs = await this.em.find(DocumentEntity, {
      where: {
        id: In([...new Set(ids.filter(Boolean))]),
        deleted: false,
        status: DocumentStatus.Published,
        reviewStatus: 'approved',
      },
    });
    return docs.filter((doc) => this.auth.canAccessDocument(doc, 'read', user));
  }

  private async readableRepos(ids: string[], user: RbacUserContext) {
    const repos = new Map<string, CodeRepositoryEntity>();
    if (!this.auth.hasPermission(user, RBAC_PERMISSIONS.CODE_READ))
      return repos;
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        try {
          const repo = await this.repositories.getReadable(id, user.userId);
          if (repo.status === 'ready') repos.set(id, repo);
        } catch (error) {
          if (!(
            error instanceof EntityNotFoundError ||
            error instanceof NotFoundException
          ))
            throw error;
        }
      }),
    );
    return repos;
  }

  /** 历史消息批量检查只读取权限和资源状态，不加载完整文档。 */
  async readableEvidence(
    userId: string,
    docIds: string[],
    repoIds: string[],
    teamIds: string[] = [],
  ) {
    const user = await this.auth.resolveRetrievalContext(userId, teamIds, true);
    if (!userId || !this.auth.hasPermission(user, RBAC_PERMISSIONS.CHAT_READ)) {
      return { documents: new Set<string>(), repositories: new Set<string>() };
    }
    const [docs, repos] = await Promise.all([
      this.documents(docIds, user),
      this.readableRepos(repoIds, user),
    ]);
    return {
      documents: new Set(docs.map((d) => d.id)),
      repositories: new Set(repos.keys()),
    };
  }

  private async documentSources(
    record: QaRecordEntity,
    docs: DocumentEntity[],
    markers: Set<string>,
    text: string,
  ) {
    const citations = Array.isArray(record.citations) ? record.citations : [];
    // 完整依赖已由 loadEvidence 验权。仅展示正文指向的原编号，不按召回顺序补位。
    const selected = citations.filter((citation) => {
      if (!citation || typeof citation.content !== 'string') return false;
      if (markers.size) {
        const index = citation.index;
        return (
          Number.isSafeInteger(index) &&
          markers.has(String(index)) &&
          citations.filter((c) => c?.index === index).length === 1
        );
      }
      // 没有编号时只接受可逐字核对的完整句子，不用相似度推断引文。
      return (
        !record.insufficientEvidence &&
        /[。！？.!?]$/.test(text) &&
        citation.content
          .split(/(?<=[。！？.!?])\s*|\n+/)
          .some((s) => s.trim() === text)
      );
    });
    if (!selected.length || (!markers.size && selected.length !== 1)) return [];
    const rows = await this.contents
      .find({
        documentId: { $in: selected.map((c) => c.documentId) },
        deleted: false,
      })
      .select('documentId content workbookTables originalObject parseMeta.originalFile.extension')
      .lean();
    const result: QaSource[] = [];
    for (const citation of selected) {
      const doc = docs.find((d) => d.id === citation?.documentId);
      if (!doc || typeof citation.content !== 'string') continue;
      const body = rows.find(
        (row) => row.documentId === doc.id && String(row._id) === doc.contentId,
      );
      if (!body?.content) continue;
      // Only the upload parser can establish a workbook table location. A
      // current body and its stored map must corroborate the retrieved pointer.
      const unchanged = doc.updatedAt <= record.createdAt;
      const table = unchanged && body.workbookTables?.find(
        (entry) => entry.startOffset === citation.workbookTableStart,
      );
      const tableText = table ? body.content.slice(table.startOffset, table.endOffset) : '';
      const fragment = citationFragment(citation);
      const start = tableText && fragment ? tableText.indexOf(fragment) : -1;
      const exact = start === 0 && fragment === tableText;
      const verifiedTable = table && start >= 0 ? table : undefined;
      const located = verifiedTable
        ? {
            partial: false,
            content: fragment.slice(0, 4000),
            ...(exact ? {
              context: {
                before: body.content.slice(Math.max(0, verifiedTable.startOffset - 500), verifiedTable.startOffset),
                match: fragment.slice(0, 4000),
                after: body.content.slice(verifiedTable.startOffset + Math.min(fragment.length, 4000),
                  verifiedTable.startOffset + Math.min(fragment.length, 4000) + 500),
              },
            } : {}),
          }
        : locate(citation, body.content.replace(/\r\n/g, '\n'));
      if (!located) continue;
      const originalMeta = body.parseMeta?.originalFile as { extension?: unknown } | undefined;
      const isWorkbook = Boolean(body.workbookTables?.length) ||
        /\.xlsx$/i.test(body.originalObject?.name ?? '') || originalMeta?.extension === 'xlsx';
      const { partial, ...excerpt } = located;
      if (!markers.size && !excerpt.content.includes(text)) continue;
      // 文档可能重新发布，旧页码和旧标题路径不能指向更新后的版本。
      result.push({
        kind: 'document',
        marker: !partial && markers.size ? String(citation.index) : null,
        title: doc.title,
        documentId: doc.id,
        updatedAt: doc.updatedAt.toISOString(),
        ...(isWorkbook ? {
          workbook: verifiedTable
            ? { sheet: verifiedTable.sheet, ...(exact ? { range: verifiedTable.range } : {}) }
            : {},
        } : {}),
        ...(unchanged && !partial
          ? {
              chunkId: citation.chunkId ?? undefined,
              pageNumber: citation.pageNumber ?? undefined,
              headingPath: citation.headingPath ?? undefined,
            }
          : {}),
        ...excerpt,
      });
    }
    return result;
  }

  async listCodeEvidence(id: string, userId?: string, teamIds: string[] = []) {
    const evidence = await this.loadEvidence(id, userId, teamIds);
    return (
      evidence?.currentRows.map(({ row }) => ({
        ...row,
        signature: this.security.redactAnswer(row.signature),
        content: this.security.redactAnswer(row.content),
      })) ?? []
    );
  }

  private codeSources(
    message: ChatMessageEntity | null,
    rows: Array<{ row: CodeEvidenceEntity; repo: CodeRepositoryEntity }>,
    markers: Set<string>,
  ) {
    // 审计表不存原序号。必须与当轮消息中原始的有序证据逐条比对，
    // 多意图可能合并多个局部 C1，旧记录缺少映射时不能选作正文来源。
    const code = message?.metadata?.code as CodeAskResult | undefined;
    return rows.map(({ row, repo }): QaSource => {
      const matches = Array.isArray(code?.citations)
        ? code.citations.flatMap((c, i) =>
            c?.repositoryId === repo.id &&
            c.relativePath === row.relativePath &&
            c.qualifiedName === row.qualifiedName &&
            c.startLine === row.startLine &&
            c.endLine === row.endLine &&
            c.content === row.content
              ? [i + 1]
              : [],
          )
        : [];
      const number = matches[0];
      const marker = 'C' + number;
      const explicit =
        !message?.metadata?.multiIntent &&
        matches.length === 1 &&
        code?.sourceRevision === repo.sourceRevision &&
        Array.isArray(code.validation?.citedIndexes) &&
        code.validation.citedIndexes.includes(number) &&
        markers.has(marker);
      const content = row.content.slice(0, 12000);
      // Vue 组件符号包含模板与脚本，起始行与声明行可能不同，不能推导逐行位置。
      const continuous =
        row.symbolKind !== 'component' &&
        row.startLine > 0 &&
        row.startLine + content.split('\n').length - 1 <= row.endLine;
      return {
        kind: 'code',
        marker: explicit ? marker : null,
        title: row.qualifiedName,
        repositoryId: repo.id,
        repositoryName: repo.name,
        relativePath: row.relativePath,
        qualifiedName: row.qualifiedName,
        language: row.language,
        startLine: row.startLine,
        endLine: row.endLine,
        sourceRevision: repo.sourceRevision,
        commitSha: repo.commitSha ?? undefined,
        updatedAt: repo.lastSyncedAt?.toISOString(),
        content,
        context: continuous
          ? { before: '', match: content, after: '' }
          : undefined,
      };
    });
  }

  async getSources(id: string, userId?: string, teamIds: string[] = []) {
    const evidence = await this.loadEvidence(id, userId, teamIds);
    if (!evidence) return { restricted: true, sources: [] as QaSource[] };
    const { record, message, docs, currentRows } = evidence;
    const { markers, text } = answerEvidence(record.answer);
    const documents = await this.documentSources(record, docs, markers, text);
    const code = this.codeSources(message, currentRows, markers);
    // 相同引用在正文中可重复出现，但只能指向一条可核对的证据。
    const byMarker = new Map<string, QaSource | null>();
    for (const source of [...documents, ...code]) {
      const key = source.marker;
      if (key) byMarker.set(key, byMarker.has(key) ? null : source);
    }
    const cited = [...markers].flatMap((key) => byMarker.get(key) ?? []);
    // 无编号的工作簿证据与精确引用并列保留，但不占用正文编号。
    const uncited = documents.filter((source) => !source.marker);
    const visible = [...cited, ...uncited.filter((source) => !cited.length || source.workbook)];
    return {
      // 新增的段落上下文也必须经过与回答相同的敏感信息脱敏。
      sources: visible.map((source) => {
        const context = source.context;
        return {
          ...source,
          content: this.security.redactAnswer(source.content),
          context: context && {
            before: this.security.redactAnswer(context.before),
            match: this.security.redactAnswer(context.match),
            after: this.security.redactAnswer(context.after),
          },
        };
      }),
      confidence: record.confidence ?? null,
      insufficientEvidence: record.insufficientEvidence,
    };
  }
}
