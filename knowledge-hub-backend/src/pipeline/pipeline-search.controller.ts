import { Controller, Get, Query } from '@nestjs/common';
import { PipelineSearchService } from './pipeline-search.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';

@Controller('pipeline')
export class PipelineSearchController {
  constructor(private readonly pipelineSearchService: PipelineSearchService) {}

  @Get('chunks/search')
  @RequirePermission(
    RBAC_PERMISSIONS.DOCUMENT_SEARCH,
    RBAC_PERMISSIONS.DOCUMENT_READ_ALL,
  )
  searchChunks(
    @Query('q') query = '',
    @Query('k') k = '10',
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.pipelineSearchService.searchChunks(
      query,
      Math.min(Math.max(Number(k) || 10, 1), 50),
      user?.id,
      user?.teamIds ?? [],
    );
  }
}
