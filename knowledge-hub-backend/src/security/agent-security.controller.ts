import { LangfuseService } from '../observability/langfuse.service';
import {
  Optional,
  NotFoundException,
  ParseUUIDPipe,
  Param,
  BadRequestException,
  Controller,
  Get,
  Query,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import {
  EntityManager,
  Raw,
  ILike,
  MoreThan,
  type FindOptionsWhere,
} from 'typeorm';
import { RequirePermission } from '../common/security/auth.decorator';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { AgentAuditLogEntity } from './entities/agent-audit-log.entity';

const emptySummary = {
  count: 0,
  timedCount: 0,
  firstTextCount: 0,
  firstTextP95Ms: null,
  p95Ms: null,
  within10s: null,
};

@Controller('security/agent-audit-logs')
export class AgentSecurityController {
  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    @Optional() private readonly langfuse?: LangfuseService,
  ) {}

  @Get('trace/:id')
  @RequirePermission(RBAC_PERMISSIONS.AGENT_AUDIT_READ)
  async trace(@Param('id') id: string) {
    return { url: (await this.langfuse?.traceLink(id)) ?? null };
  }

  @Get(':id')
  @RequirePermission(RBAC_PERMISSIONS.AGENT_AUDIT_READ)
  async detail(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const row = await this.em.findOneBy(AgentAuditLogEntity, {
      id,
      ...(user.isSystemAdmin ? {} : { userId: user.id }),
    });
    if (!row) throw new NotFoundException('日志不存在或无权查看');
    return row;
  }

  @Get()
  @RequirePermission(RBAC_PERMISSIONS.AGENT_AUDIT_READ)
  async list(
    @Query('page') pageInput?: string,
    @Query('pageSize') sizeInput?: string,
    @Query('keyword') keywordInput?: string,
    @Query('status') statusInput?: string,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('requestId') requestId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('date') date?: string,
    @Query('slowOnly') slowOnly?: string,
    @Query('summaryVersion') summaryVersion?: string,
  ) {
    const requestedPage = Number(pageInput);
    const page =
      Number.isSafeInteger(requestedPage) && requestedPage > 0
        ? requestedPage
        : 1;
    const pageSize = Math.min(
      Math.max(Math.trunc(Number(sizeInput)) || 20, 1),
      100,
    );
    const keyword = keywordInput?.trim().slice(0, 200) ?? '';
    const statuses = new Set([
      'started',
      'completed',
      'blocked',
      'failed',
      'aborted',
    ]);
    const status = statuses.has(statusInput ?? '')
      ? (statusInput as AgentAuditLogEntity['status'])
      : undefined;
    const isSystemAdmin = Boolean(user?.isSystemAdmin);
    const base: FindOptionsWhere<AgentAuditLogEntity> = {
      ...(status ? { status } : {}),
      ...(isSystemAdmin ? {} : { userId: user?.id ?? '__missing_user__' }),
    };
    const slow = slowOnly === 'true';
    if (slow) {
      if (status && status !== 'completed')
        return { items: [], total: 0, page, pageSize, summary: emptySummary };
      base.requestType = 'sse_ask';
      base.status = 'completed';
      base.latencyMs = MoreThan(10000);
    }
    if (requestId?.trim()) {
      const id = requestId.trim();
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
        return { items: [], total: 0, page, pageSize, summary: emptySummary };
      base.id = id;
    }
    if (sessionId?.trim()) base.sessionId = sessionId.trim();
    if (date) {
      const midnight = Date.parse(date + 'T00:00:00Z');
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(midnight) ||
        new Date(midnight).toISOString().slice(0, 10) !== date
      )
        throw new BadRequestException('请求日期无效');
      const start = midnight - 8 * 3600000;
      base.createdAt = Raw((col) => `${col} >= :start AND ${col} < :end`, {
        start: new Date(start),
        end: new Date(start + 86400000),
      });
    }
    const where:
      | FindOptionsWhere<AgentAuditLogEntity>
      | FindOptionsWhere<AgentAuditLogEntity>[] = keyword
      ? [
          { ...base, queryPreview: ILike(`%${keyword}%`) },
          ...(isSystemAdmin
            ? [{ ...base, userId: ILike(`%${keyword}%`) }]
            : []),
        ]
      : base;
    const list = () =>
      this.em.find(AgentAuditLogEntity, {
        select: [
          'id',
          'createdAt',
          'sessionId',
          'queryPreview',
          'latencyMs',
          'toolCallCount',
        ],
        where,
        order: slow
          ? { latencyMs: 'DESC', createdAt: 'DESC', id: 'DESC' }
          : { createdAt: 'DESC', id: 'DESC' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
    const streaming = "audit.request_type = 'sse_ask'";
    const completed = streaming + " AND audit.status = 'completed'";
    const timed = completed + ' AND audit.latency_ms >= 0';
    const first =
      "CASE WHEN jsonb_typeof(audit.metadata->'firstTextMs') = 'number' THEN (audit.metadata->>'firstTextMs')::float8 END";
    const validFirst = completed + ' AND (' + first + ') >= 0';
    // 翻页只比较同一权限和筛选范围内的计数及更新时间，避免重复读取 JSONB 和计算分位数。
    const versionQuery = () =>
      this.em
        .createQueryBuilder(AgentAuditLogEntity, 'audit')
        .setFindOptions({ where })
        .select('COUNT(*)', 'total')
        .addSelect(`COUNT(*) FILTER (WHERE ${completed})`, 'completed_count')
        .addSelect('MAX(audit.updated_at)::text', 'latest');
    type Stats = Record<string, string | number | null>;
    const version = (stats?: Stats) =>
      [
        stats?.total ?? 0,
        stats?.completed_count ?? 0,
        stats?.latest ?? '',
      ].join('/');
    const rows = list();
    if (summaryVersion) {
      const [items, check] = await Promise.all([
        rows,
        versionQuery().getRawOne<Stats>(),
      ]);
      if (summaryVersion === version(check))
        return {
          items,
          total: Number(check?.total ?? 0),
          page,
          pageSize,
          summary: null,
          summaryVersion,
        };
    }
    const aggregate = versionQuery()
      .addSelect(`COUNT(*) FILTER (WHERE ${streaming})`, 'count')
      .addSelect(`COUNT(*) FILTER (WHERE ${timed})`, 'timed')
      .addSelect(`COUNT(*) FILTER (WHERE ${validFirst})`, 'first_count')
      .addSelect(
        `percentile_disc(0.95) WITHIN GROUP (ORDER BY ${first}) FILTER (WHERE ${validFirst})`,
        'first_p95',
      )
      .addSelect(
        `percentile_disc(0.95) WITHIN GROUP (ORDER BY audit.latency_ms) FILTER (WHERE ${timed})`,
        'p95',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE ${timed} AND audit.latency_ms <= 10000)`,
        'fast',
      )
      .getRawOne<Stats>();
    const [items, stats] = await Promise.all([rows, aggregate]);
    const timedCount = Number(stats?.timed ?? 0);
    return {
      items,
      total: Number(stats?.total ?? 0),
      page,
      pageSize,
      summaryVersion: version(stats),
      summary: {
        count: Number(stats?.count ?? 0),
        timedCount,
        firstTextCount: Number(stats?.first_count ?? 0),
        firstTextP95Ms:
          stats?.first_p95 == null ? null : Number(stats.first_p95),
        p95Ms: stats?.p95 == null ? null : Number(stats.p95),
        within10s: timedCount ? Number(stats?.fast) / timedCount : null,
      },
    };
  }
}
