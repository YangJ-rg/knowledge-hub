import { Body, Controller, Get, Param, Patch, Post, Delete } from '@nestjs/common';
import { CurrentUser } from '../common/security/current-user.decorator';
import { RequirePermission } from '../common/security/auth.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CreatePublishedMcpAppDto } from './dto/create-published-mcp-app.dto';
import { UpdatePublishedMcpAppDto } from './dto/update-published-mcp-app.dto';
import { PublishedMcpAppService } from './published-mcp-app.service';

@Controller('mcp/apps')
@RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_MANAGE)
export class PublishedMcpAppController {
  constructor(private readonly apps: PublishedMcpAppService) {}
  @Get() list(@CurrentUser() user: AuthenticatedUser) { return this.apps.list(user.id); }
  @Post() create(@Body() dto: CreatePublishedMcpAppDto, @CurrentUser() user: AuthenticatedUser) { return this.apps.create(dto, user.id); }
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.apps.remove(id, user.id);
  }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: UpdatePublishedMcpAppDto, @CurrentUser() user: AuthenticatedUser) { return this.apps.update(id, dto, user.id); }
  @Post(':id/publish') publish(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.setStatus(id, user.id, 'published'); }
  @Post(':id/pause') pause(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.setStatus(id, user.id, 'paused'); }
  @Post(':id/revoke') revoke(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.setStatus(id, user.id, 'revoked'); }
  @Post(':id/credentials') credential(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.createCredential(id, user.id); }
  @Delete(':id/credentials/:credentialId') revokeCredential(@Param('id') id: string, @Param('credentialId') credentialId: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.revokeCredential(id, credentialId, user.id); }
  @Get(':id/audit-logs') audit(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.apps.listAudit(id, user.id); }
}
