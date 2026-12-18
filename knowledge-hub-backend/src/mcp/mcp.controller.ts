import type { AppCard } from './mcp-app';
import {
  Body,
  Delete,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { Controller } from '@nestjs/common';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CreateMcpServiceDto } from './dto/create-mcp-service.dto';
import { UpdateMcpServiceDto } from './dto/update-mcp-service.dto';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpClientService } from './mcp-client.service';
import { McpToolRegistryService } from './mcp-tool-registry.service';

@Controller('mcp/services')
export class McpController {
  constructor(
    private readonly services: McpServiceConfigService,
    private readonly client: McpClientService,
    private readonly registry: McpToolRegistryService,
  ) {}

  @Get()
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_READ)
  list(@CurrentUser() user?: AuthenticatedUser) {
    return this.services.list(user?.id, Boolean(user?.isSystemAdmin));
  }

  /** 保存前按表单中的连接参数临时发现工具，不写入数据库。 */
  @Post('discover-tools')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_TEST)
  discoverTools(@Body() dto: CreateMcpServiceDto) {
    return this.client.discoverTools(dto);
  }

  @Get(':id')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_READ)
  get(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    return this.services.get(id, user?.id, Boolean(user?.isSystemAdmin));
  }

  @Post()
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_MANAGE)
  create(
    @Body() dto: CreateMcpServiceDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.services.create(dto, this.requireUserId(user));
  }

  @Patch(':id')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_MANAGE)
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateMcpServiceDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    const result = await this.services.update(id, dto);
    await this.client.close(id);
    return result;
  }

  @Delete(':id')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_MANAGE)
  async remove(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    const result = await this.services.remove(id, user?.id);
    try {
      await this.client.close(id);
    } catch {
      Logger.warn(`MCP 服务已删除，连接关闭失败：${id}`, McpController.name);
    }
    return result;
  }

  @Post(':id/test')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_TEST)
  async test(@Param('id') id: string, @CurrentUser() user?: AuthenticatedUser) {
    await this.assertAccessible(id, user);
    const started = Date.now();
    const tools = await this.client.listTools(id);
    return {
      id,
      status: 'ready',
      toolCount: tools.length,
      durationMs: Date.now() - started,
    };
  }

  @Post(':id/app-resource')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_USE)
  readApp(
    @Param('id') id: string,
    @Body() card: AppCard,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!user?.id) throw new UnauthorizedException();
    return this.client.readApp(
      { ...card, serviceId: id },
      user.id,
      Boolean(user.isSystemAdmin),
    );
  }

  @Post(':id/connect')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_TEST)
  async connect(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    return this.client.connect(id);
  }

  @Get(':id/tools')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_READ)
  async tools(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    const [service, tools] = await Promise.all([
      this.services.findEntity(id),
      this.client.listTools(id),
    ]);
    await this.registry
      .sync(service.id, service.slug, tools)
      .catch(() => undefined);
    return tools;
  }

  @Get(':id/tool-catalog')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_READ)
  async toolCatalog(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    const service = await this.services.findEntity(id);
    return this.registry.list(service.id);
  }

  @Post(':id/sync-tools')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_TEST)
  async syncTools(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    const service = await this.services.findEntity(id);
    const tools = await this.client.listTools(id);
    const catalog = await this.registry.sync(service.id, service.slug, tools);
    return { serviceId: service.id, toolCount: catalog.length, tools: catalog };
  }

  @Post(':id/tools/:toolName/call')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_USE)
  call(
    @Param('id') id: string,
    @Param('toolName') toolName: string,
    @Body() args: Record<string, unknown>,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.client.callToolValidated(id, toolName, args ?? {}, {
      userId: user?.id,
      isSystemAdmin: Boolean(user?.isSystemAdmin),
    });
  }

  @Post(':id/close')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_TEST)
  async close(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.assertAccessible(id, user);
    return this.client.close(id);
  }

  private assertAccessible(id: string, user?: AuthenticatedUser) {
    return this.services.assertAccessible(
      id,
      user?.id,
      Boolean(user?.isSystemAdmin),
    );
  }

  private requireUserId(user?: AuthenticatedUser) {
    if (!user?.id) throw new UnauthorizedException('缺少当前用户身份');
    return user.id;
  }
}
