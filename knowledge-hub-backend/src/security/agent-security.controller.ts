import { Controller, Get, Query } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, ILike, type FindOptionsWhere } from 'typeorm';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { AgentAuditLogEntity } from './entities/agent-audit-log.entity';

@Controller('security/agent-audit-logs')
export class AgentSecurityController {
  constructor(@InjectEntityManager() private readonly em: EntityManager) {}

  @Get()
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  async list(
    @Query('page') pageInput?: string,
    @Query('pageSize') sizeInput?: string,
    @Query('keyword') keywordInput?: string,
    @Query('status') statusInput?: string,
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
    const base: FindOptionsWhere<AgentAuditLogEntity> = status
      ? { status }
      : {};
    const where:
      | FindOptionsWhere<AgentAuditLogEntity>
      | FindOptionsWhere<AgentAuditLogEntity>[] = keyword
      ? [
          { ...base, queryPreview: ILike(`%${keyword}%`) },
          { ...base, userId: ILike(`%${keyword}%`) },
        ]
      : base;
    const [items, total] = await this.em.findAndCount(AgentAuditLogEntity, {
      where,
      order: { createdAt: 'DESC' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { items, total, page, pageSize };
  }
}
