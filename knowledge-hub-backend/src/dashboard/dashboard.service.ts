import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { InjectEntityManager } from '@nestjs/typeorm';
import { Model } from 'mongoose';
import { EntityManager } from 'typeorm';
import { DOCUMENT_CATEGORY_LABEL_BY_ID } from '../document/classification/document-classification.constants';
import {
  DocumentContent,
  DocumentContentDocument,
} from '../document/schemas/document-content.schema';
import { AuthorizationService } from '../rbac/authorization.service';
import type { AuthenticatedUser } from '../common/security/auth.types';

interface OperationRow {
  operation_time: Date | string;
  operator_name: string | null;
  operation_type: string;
  operation_content: string;
  related_title: string | null;
  related_id: string | null;
  related_content_id: string | null;
  related_citations: unknown;
}

type TrendRange = 'today' | '7d' | '30d';

@Injectable()
export class DashboardService {
  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    @InjectModel(DocumentContent.name)
    private readonly contentModel: Model<DocumentContentDocument>,
    private readonly authorization: AuthorizationService,
  ) {}

  async getOverview(trendRange?: string, user?: AuthenticatedUser) {
    const resolvedTrendRange = this.resolveTrendRange(trendRange);
    const access = await this.authorization.resolveUserContext(
      user?.id,
      user?.teamIds ?? [],
    );
    // 近期操作属于用户私有视图：即使用户拥有全局管理员权限，也只能查看
    // 自己产生的记录。无身份请求使用不可命中的占位值，避免泄露他人操作。
    const recentOperationUserId = access.userId || '__anonymous__';
    const [summary] = await this.em.query(
      `
      WITH doc_stats AS (
        SELECT
          COUNT(*) FILTER (WHERE deleted = false) AS document_total,
          COUNT(*) FILTER (
            WHERE deleted = false AND created_at >= CURRENT_DATE
          ) AS today_documents,
          COUNT(*) FILTER (
            WHERE deleted = false
              AND created_at >= CURRENT_DATE - INTERVAL '1 day'
              AND created_at < CURRENT_DATE
          ) AS yesterday_documents
        FROM kh_document
      ),
      qa_stats AS (
        SELECT
          COUNT(*) AS qa_total,
          COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE) AS today_qa,
          COUNT(*) FILTER (
            WHERE created_at >= CURRENT_DATE - INTERVAL '1 day'
              AND created_at < CURRENT_DATE
          ) AS yesterday_qa
        FROM kh_qa_record
      ),
      user_stats AS (
        SELECT
          COUNT(DISTINCT user_id) AS active_users,
          COUNT(DISTINCT user_id) FILTER (WHERE activity_time >= CURRENT_DATE) AS today_active_users,
          COUNT(DISTINCT user_id) FILTER (
            WHERE activity_time >= CURRENT_DATE - INTERVAL '1 day'
              AND activity_time < CURRENT_DATE
          ) AS yesterday_active_users
        FROM (
          SELECT user_id, updated_at AS activity_time
          FROM kh_chat_session
          WHERE deleted = false AND user_id IS NOT NULL
          UNION ALL
          SELECT COALESCE(CAST(author_id AS TEXT), CAST(create_by AS TEXT)) AS user_id,
                 updated_at AS activity_time
          FROM kh_document
          WHERE deleted = false
            AND COALESCE(CAST(author_id AS TEXT), CAST(create_by AS TEXT)) IS NOT NULL
        ) users
      )
      SELECT
        doc_stats.document_total,
        doc_stats.today_documents,
        doc_stats.yesterday_documents,
        qa_stats.qa_total,
        qa_stats.today_qa,
        qa_stats.yesterday_qa,
        qa_stats.qa_total AS search_total,
        qa_stats.today_qa AS today_search,
        qa_stats.yesterday_qa AS yesterday_search,
        user_stats.active_users,
        user_stats.today_active_users,
        user_stats.yesterday_active_users
      FROM doc_stats, qa_stats, user_stats
      `,
    );

    const trend = await this.em.query(this.getTrendSql(resolvedTrendRange));

    const categories = await this.em.query(
      `
      SELECT
        CAST(category_id AS TEXT) AS category_id,
        COUNT(*) AS value
      FROM kh_document
      WHERE deleted = false
      GROUP BY category_id
      ORDER BY value DESC
      LIMIT 5
      `,
    );

    const recentOperations = await this.em.query(
      `
      SELECT
        operations.operation_time,
        COALESCE(account.username, operations.operator_id, '系统用户') AS operator_name,
        operations.operation_type,
        operations.operation_content,
        operations.related_title,
        operations.related_id,
        operations.related_content_id,
        operations.related_citations
      FROM (
        SELECT
          created_at AS operation_time,
          COALESCE(CAST(create_by AS TEXT), CAST(author_id AS TEXT)) AS operator_id,
          '上传文档' AS operation_type,
          CONCAT('上传了文档《', title, '》') AS operation_content,
          title AS related_title,
          CAST(id AS TEXT) AS related_id,
          CAST(content_id AS TEXT) AS related_content_id,
          NULL::jsonb AS related_citations
        FROM kh_document
        WHERE deleted = false
          AND COALESCE(CAST(create_by AS TEXT), CAST(author_id AS TEXT)) = $1
        UNION ALL
        SELECT
          updated_at AS operation_time,
          COALESCE(CAST(update_by AS TEXT), CAST(author_id AS TEXT)) AS operator_id,
          CASE
            WHEN is_public = true THEN '设为公共'
            WHEN status = 1 THEN '发布文档'
            ELSE '更新文档'
          END AS operation_type,
          CASE
            WHEN is_public = true THEN CONCAT('将文档《', title, '》设置为公共文档')
            WHEN status = 1 THEN CONCAT('发布了文档《', title, '》')
            ELSE CONCAT('更新了文档《', title, '》')
          END AS operation_content,
          title AS related_title,
          CAST(id AS TEXT) AS related_id,
          CAST(content_id AS TEXT) AS related_content_id,
          NULL::jsonb AS related_citations
        FROM kh_document
        WHERE deleted = false
          AND updated_at > created_at + INTERVAL '1 second'
          AND COALESCE(CAST(update_by AS TEXT), CAST(author_id AS TEXT)) = $1
        UNION ALL
        SELECT
          record.created_at AS operation_time,
          CAST(session.user_id AS TEXT) AS operator_id,
          'AI问答' AS operation_type,
          CONCAT('通过AI问答获得了答案：', LEFT(record.question, 80)) AS operation_content,
          NULL AS related_title,
          CAST(record.session_id AS TEXT) AS related_id,
          NULL AS related_content_id,
          record.citations AS related_citations
        FROM kh_qa_record record
        LEFT JOIN kh_chat_session session ON session.id = record.session_id
        WHERE CAST(session.user_id AS TEXT) = $1
      ) operations
      LEFT JOIN kh_user account ON CAST(account.id AS TEXT) = operations.operator_id
      ORDER BY operation_time DESC
      LIMIT 8
      `,
      [recentOperationUserId],
    );
    const operationContentIds = recentOperations
      .map((item) => item.related_content_id)
      .filter((value): value is string => Boolean(value));
    const originalFileNameByContentId =
      await this.getOriginalFileNameByContentIds(operationContentIds);
    const originalFileNameByDocumentId =
      await this.getOriginalFileNameByDocumentId(recentOperations);

    const documentTotal = this.toNumber(summary?.document_total);
    const todayDocuments = this.toNumber(summary?.today_documents);
    const yesterdayDocuments = this.toNumber(summary?.yesterday_documents);
    const qaTotal = this.toNumber(summary?.qa_total);
    const todayQa = this.toNumber(summary?.today_qa);
    const yesterdayQa = this.toNumber(summary?.yesterday_qa);
    const searchTotal = this.toNumber(summary?.search_total);
    const todaySearch = this.toNumber(summary?.today_search);
    const yesterdaySearch = this.toNumber(summary?.yesterday_search);
    const activeUsers = this.toNumber(summary?.active_users);
    const todayActiveUsers = this.toNumber(summary?.today_active_users);
    const yesterdayActiveUsers = this.toNumber(summary?.yesterday_active_users);

    return {
      cards: [
        this.card('documentTotal', '文档总数', documentTotal, todayDocuments),
        this.card(
          'todayDocuments',
          '今日新增文档',
          todayDocuments,
          todayDocuments - yesterdayDocuments,
        ),
        this.card('qaTotal', 'AI问答次数', qaTotal, todayQa - yesterdayQa),
        this.card(
          'searchTotal',
          '用户检索次数',
          searchTotal,
          todaySearch - yesterdaySearch,
        ),
        this.card(
          'activeUsers',
          '活跃用户数',
          activeUsers,
          todayActiveUsers - yesterdayActiveUsers,
        ),
      ],
      trend: trend.map((item) => ({
        label: item.trend_label,
        value: this.toNumber(item.value),
      })),
      categories: this.withPercentages(
        categories.map((item) => ({
          categoryId: item.category_id,
          label:
            DOCUMENT_CATEGORY_LABEL_BY_ID.get(String(item.category_id ?? '')) ??
            item.category_id ??
            '未分类',
          value: this.toNumber(item.value),
        })),
      ),
      recentOperations: recentOperations.map((item) => ({
        operationTime: item.operation_time,
        operatorName: item.operator_name ?? '系统用户',
        operationType: item.operation_type,
        operationContent: item.operation_content,
        relatedTitle:
          originalFileNameByDocumentId.get(item) ??
          (item.related_content_id
            ? originalFileNameByContentId.get(item.related_content_id)
            : null) ??
          item.related_title,
        relatedId: item.related_id,
      })),
    };
  }

  private card(key: string, label: string, value: number, delta: number) {
    return { key, label, value, delta };
  }

  private async getOriginalFileNameByContentIds(contentIds: string[]) {
    contentIds = [...new Set(contentIds)];
    if (!contentIds.length) return new Map<string, string>();

    const contentDocs = await this.contentModel
      .find({ _id: { $in: contentIds }, deleted: false })
      .select({ parseMeta: 1, parseAssets: 1 })
      .lean();

    return new Map(
      contentDocs
        .map((contentDoc) => {
          const fileName = this.extractOriginalFileName(contentDoc);
          return fileName ? [String(contentDoc._id), fileName] : null;
        })
        .filter((item): item is [string, string] => Array.isArray(item)),
    );
  }

  private async getOriginalFileNameByDocumentId(rows: OperationRow[]) {
    const documentIds = [
      ...new Set(
        rows.flatMap((item) =>
          this.extractCitationDocumentIds(item.related_citations),
        ),
      ),
    ];
    if (!documentIds.length) return new Map<OperationRow, string>();

    const documents = await this.em.query(
      `
      SELECT
        CAST(id AS TEXT) AS id,
        CAST(content_id AS TEXT) AS content_id,
        title
      FROM kh_document
      WHERE deleted = false
        AND id = ANY($1::bigint[])
      `,
      [documentIds],
    );
    const contentNameMap = await this.getOriginalFileNameByContentIds(
      documents.map((item) => item.content_id).filter(Boolean),
    );
    const fileNameByDocumentId = new Map(
      documents.map((item) => [
        item.id,
        contentNameMap.get(item.content_id) ?? item.title,
      ]),
    );

    return new Map(
      rows
        .map((row) => {
          const names = this.extractCitationDocumentIds(row.related_citations)
            .map((documentId) => fileNameByDocumentId.get(documentId))
            .filter((name): name is string => Boolean(name));
          const uniqueNames = [...new Set(names)];
          return uniqueNames.length ? [row, uniqueNames.join('、')] : null;
        })
        .filter((item): item is [OperationRow, string] => Array.isArray(item)),
    );
  }

  private extractCitationDocumentIds(citations: unknown) {
    if (!Array.isArray(citations)) return [];

    return citations
      .map((citation) => {
        if (!this.isRecord(citation)) return null;
        return this.optionalString(citation.documentId);
      })
      .filter((documentId): documentId is string => {
        return typeof documentId === 'string' && /^\d+$/.test(documentId);
      });
  }

  private extractOriginalFileName(contentDoc: {
    parseMeta?: unknown;
    parseAssets?: unknown[];
  }) {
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
            (typeof asset.name === 'string' || typeof asset.path === 'string')
          );
        })
      : null;
    const source = this.isRecord(fromMeta)
      ? fromMeta
      : this.isRecord(fromAsset)
        ? fromAsset
        : null;

    if (!source) return null;
    return this.optionalString(source.name) ?? this.optionalString(source.path);
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private optionalString(value: unknown) {
    return typeof value === 'string' && value.trim() ? value : null;
  }

  private resolveTrendRange(range?: string): TrendRange {
    if (range === '7d' || range === '30d') return range;
    return 'today';
  }

  private getTrendSql(range: TrendRange) {
    if (range === 'today') {
      return `
      WITH points AS (
        SELECT generate_series(
          date_trunc('day', NOW()),
          date_trunc('day', NOW()) + INTERVAL '23 hours',
          INTERVAL '1 hour'
        ) AS point_time
      ),
      activity AS (
        SELECT date_trunc('hour', created_at) AS point_time, COUNT(*) AS value
        FROM kh_document
        WHERE deleted = false
          AND created_at >= CURRENT_DATE
          AND created_at < CURRENT_DATE + INTERVAL '1 day'
        GROUP BY 1
        UNION ALL
        SELECT date_trunc('hour', created_at) AS point_time, COUNT(*) AS value
        FROM kh_qa_record
        WHERE created_at >= CURRENT_DATE
          AND created_at < CURRENT_DATE + INTERVAL '1 day'
        GROUP BY 1
      )
      SELECT
        to_char(points.point_time, 'HH24:00') AS trend_label,
        COALESCE(SUM(activity.value), 0) AS value
      FROM points
      LEFT JOIN activity ON activity.point_time = points.point_time
      GROUP BY points.point_time
      ORDER BY points.point_time
      `;
    }

    const days = range === '7d' ? 6 : 29;
    return `
      WITH points AS (
        SELECT generate_series(
          CURRENT_DATE - INTERVAL '${days} days',
          CURRENT_DATE,
          INTERVAL '1 day'
        ) AS point_time
      ),
      activity AS (
        SELECT date_trunc('day', created_at) AS point_time, COUNT(*) AS value
        FROM kh_document
        WHERE deleted = false
          AND created_at >= CURRENT_DATE - INTERVAL '${days} days'
          AND created_at < CURRENT_DATE + INTERVAL '1 day'
        GROUP BY 1
        UNION ALL
        SELECT date_trunc('day', created_at) AS point_time, COUNT(*) AS value
        FROM kh_qa_record
        WHERE created_at >= CURRENT_DATE - INTERVAL '${days} days'
          AND created_at < CURRENT_DATE + INTERVAL '1 day'
        GROUP BY 1
      )
      SELECT
        to_char(points.point_time, 'MM-DD') AS trend_label,
        COALESCE(SUM(activity.value), 0) AS value
      FROM points
      LEFT JOIN activity ON activity.point_time = points.point_time
      GROUP BY points.point_time
      ORDER BY points.point_time
    `;
  }

  private withPercentages(items: Array<{ label: string; value: number }>) {
    const total = items.reduce((sum, item) => sum + item.value, 0);
    return items.map((item) => ({
      ...item,
      percentage: total ? Number(((item.value / total) * 100).toFixed(2)) : 0,
    }));
  }

  private toNumber(value: unknown) {
    const numberValue = Number(value ?? 0);
    return Number.isFinite(numberValue) ? numberValue : 0;
  }
}
