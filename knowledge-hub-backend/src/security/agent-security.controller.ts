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
import { EntityManager, Raw, ILike, type FindOptionsWhere } from 'typeorm';
import { RequirePermission } from '../common/security/auth.decorator';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { AgentAuditLogEntity } from './entities/agent-audit-log.entity';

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
  ) {
    const page = Math.max(Number(pageInput) || 1, 1);
    const pageSize = Math.min(Math.max(Number(sizeInput) || 20, 1), 100);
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
    if (requestId?.trim()) {
      const id = requestId.trim();
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
        return { items: [], total: 0, page, pageSize };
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
    const [items, total] = await this.em.findAndCount(AgentAuditLogEntity, {
      select: [
        'id',
        'createdAt',
        'sessionId',
        'queryPreview',
        'latencyMs',
        'toolCallCount',
      ],
      where,
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items, total, page, pageSize };
  }
}
