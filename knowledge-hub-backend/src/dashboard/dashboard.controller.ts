import { Controller, Get, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('overview')
  @RequirePermission(RBAC_PERMISSIONS.DASHBOARD_VIEW)
  overview(
    @Query('trendRange') trendRange?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.dashboardService.getOverview(trendRange, user);
  }
}
