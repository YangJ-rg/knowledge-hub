import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { RequirePermission } from '../common/security/auth.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import {
  resolveRequestTeams,
  resolveRequestUserId,
} from '../common/security/request-user';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { type QaSource, QaSourcesService } from './qa-sources.service';

@Controller('chat')
export class QaSourcesController {
  constructor(private readonly sources: QaSourcesService) {}

  @Get('qa-records/:id/sources')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  @Header('Cache-Control', 'private, no-store')
  async getSources(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('summary') summary?: string,
  ) {
    const userId = resolveRequestUserId(user, undefined, { required: true });
    const result = await this.sources.getSources(
      id,
      userId,
      resolveRequestTeams(user),
    );
    if (summary !== 'true') return result;
    // 折叠态只需要可见来源数量和可用编号，不提前下发标题、路径或片段。
    return {
      ...result,
      sources: result.sources.map(({ marker }: QaSource) => ({ marker })),
    };
  }
}
