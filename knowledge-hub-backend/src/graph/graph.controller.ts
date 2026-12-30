import { ReviewDto } from './dto/review.dto';
import { Body, Controller, Delete, Get, Header, Post, Query } from '@nestjs/common';
import { CodeGraphSyncService } from './code-graph-sync.service';
import { DeleteGraphNodeDto } from './dto/delete-graph-node.dto';
import { QueryGraphDto } from './dto/query-graph.dto';
import { GraphViewService } from './graph-view.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';

@Controller('graph')
export class GraphController {
  constructor(
    private readonly graphViewService: GraphViewService,
    private readonly codeGraphSyncService: CodeGraphSyncService,
  ) {}

  @Get('insights')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW,
    RBAC_PERMISSIONS.GRAPH_READ,
  )
  insights(@CurrentUser() user: AuthenticatedUser) {
    return this.graphViewService.insights(user);
  }
  @Get('evidence')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW,
    RBAC_PERMISSIONS.GRAPH_READ,
  )
  evidence(@Query('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.graphViewService.evidence(id, user);
  }
  @Post('review')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_NODE_MANAGE,
    RBAC_PERMISSIONS.GRAPH_MANAGE,
  )
  review(@Body() dto: ReviewDto, @CurrentUser() user: AuthenticatedUser) {
    return this.graphViewService.review(dto, user);
  }

  @Get('overview')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW,
    RBAC_PERMISSIONS.GRAPH_READ,
  )
  overview(
    @Query() query: QueryGraphDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.graphViewService.overview(query, user);
  }

  @Get('nodes')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_NODE_VIEW,
    RBAC_PERMISSIONS.GRAPH_READ,
  )
  nodes(
    @Query() query: QueryGraphDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.graphViewService.listNodes(query, user);
  }

  /** 为已有代码索引补建 Neo4j 图谱，不触发重新扫描源码。 */
  @Post('code/sync')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_MANAGE,
    RBAC_PERMISSIONS.INDEX_REBUILD,
  )
  syncCodeGraphs() {
    return this.codeGraphSyncService.syncAllRepositories();
  }

  @Delete('nodes')
  @RequirePermission(
    RBAC_PERMISSIONS.GRAPH_NODE_MANAGE,
    RBAC_PERMISSIONS.GRAPH_MANAGE,
  )
  deleteNode(
    @Body() dto: DeleteGraphNodeDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.graphViewService.deleteNode(dto, user);
  }
}
