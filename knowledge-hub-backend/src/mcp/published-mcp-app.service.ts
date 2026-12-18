import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DocumentService } from '../document/document.service';
import { CreatePublishedMcpAppDto, PublishedMcpToolBindingDto } from './dto/create-published-mcp-app.dto';
import { UpdatePublishedMcpAppDto } from './dto/update-published-mcp-app.dto';
import { PublishedMcpAppEntity } from './entities/published-mcp-app.entity';
import { PublishedMcpResourceEntity } from './entities/published-mcp-resource.entity';
import { PublishedMcpCredentialEntity } from './entities/published-mcp-credential.entity';
import { PublishedMcpAuditLogEntity } from './entities/published-mcp-audit-log.entity';
import { PublishedMcpToolEntity } from './entities/published-mcp-tool.entity';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpClientService } from './mcp-client.service';
import { ConfigService } from '@nestjs/config';
import { MCP_CONFIG_NAMESPACE, type McpConfig } from '../config/mcp.config';

@Injectable()
export class PublishedMcpAppService {
  constructor(
    @InjectRepository(PublishedMcpAppEntity) private readonly apps: Repository<PublishedMcpAppEntity>,
    @InjectRepository(PublishedMcpResourceEntity) private readonly resources: Repository<PublishedMcpResourceEntity>,
    @InjectRepository(PublishedMcpCredentialEntity) private readonly credentials: Repository<PublishedMcpCredentialEntity>,
    @InjectRepository(PublishedMcpAuditLogEntity) private readonly audit: Repository<PublishedMcpAuditLogEntity>,
    @InjectRepository(PublishedMcpToolEntity) private readonly tools: Repository<PublishedMcpToolEntity>,
    private readonly documents: DocumentService,
    private readonly mcpServices: McpServiceConfigService,
    private readonly mcpClient: McpClientService,
    config: ConfigService,
  ) { this.publicBaseUrl = config.get<McpConfig>(MCP_CONFIG_NAMESPACE)?.publicBaseUrl ?? ''; }
  private readonly publicBaseUrl: string;

  async list(ownerId: string) {
    const rows = await this.apps.find({ where: { ownerUserId: ownerId }, order: { updatedAt: 'DESC' } });
    if (!rows.length) return [];
    const appId = In(rows.map(row => row.id));
    const [resources, credentials, tools] = await Promise.all([
      this.resources.find({ where: { appId, enabled: true, resourceType: 'document' } }),
      this.credentials.find({ where: { appId }, select: { appId: true } }),
      this.tools.find({ where: { appId, enabled: true }, order: { publicToolName: 'ASC' } }),
    ]);
    const groups = new Map(rows.map(row => [row.id, {
      documentIds: [] as string[], tools: [] as PublishedMcpToolEntity[], credentialCount: 0,
    }]));
    for (const resource of resources) groups.get(resource.appId)!.documentIds.push(resource.resourceId);
    for (const credential of credentials) groups.get(credential.appId)!.credentialCount++;
    for (const tool of tools) groups.get(tool.appId)!.tools.push(tool);
    return rows.map(row => this.formatView(row, groups.get(row.id)!));
  }

  async getForOwner(id: string, ownerId: string) {
    const row = await this.apps.findOne({ where: { id } });
    if (!row) throw new NotFoundException('MCP 应用不存在');
    if (row.ownerUserId !== ownerId) throw new ForbiddenException('无权访问该 MCP 应用');
    return row;
  }

  async create(dto: CreatePublishedMcpAppDto, ownerId: string) {
    await this.assertDocuments(dto.documentIds, ownerId);
    const row = await this.apps.save(this.apps.create({
      ownerUserId: ownerId, name: dto.name.trim(), slug: dto.slug.trim(),
      description: dto.description?.trim() || null,
      rateLimitPerMinute: dto.rateLimitPerMinute ?? 30,
      maxResultChars: dto.maxResultChars ?? 12000,
    }));
    await this.replaceDocuments(row.id, dto.documentIds);
    await this.replaceTools(row.id, dto.tools ?? [], ownerId);
    return this.view(row);
  }

  async remove(id: string, ownerId: string) {
    await this.getForOwner(id, ownerId);
    // 由数据库级联清理应用凭据、审计记录和绑定，保留源文档及 MCP 服务。
    const result = await this.apps.delete({ id, ownerUserId: ownerId });
    if (!result.affected) throw new NotFoundException('MCP 应用不存在');
    return { id, deleted: true };
  }

  async update(id: string, dto: UpdatePublishedMcpAppDto, ownerId: string) {
    const row = await this.getForOwner(id, ownerId);
    if (dto.documentIds) {
      await this.assertDocuments(dto.documentIds, ownerId);
      await this.replaceDocuments(row.id, dto.documentIds);
    }
    if (dto.tools !== undefined) await this.replaceTools(row.id, dto.tools, ownerId);
    Object.assign(row, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description.trim() || null } : {}),
      ...(dto.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: dto.rateLimitPerMinute } : {}),
      ...(dto.maxResultChars !== undefined ? { maxResultChars: dto.maxResultChars } : {}),
    });
    return this.view(await this.apps.save(row));
  }

  async setStatus(id: string, ownerId: string, status: 'published' | 'paused' | 'revoked') {
    const row = await this.getForOwner(id, ownerId);
    row.status = status;
    return this.view(await this.apps.save(row));
  }

  async createCredential(id: string, ownerId: string) {
    const app = await this.getForOwner(id, ownerId);
    const secret = `khmcp_${randomBytes(32).toString('base64url')}`;
    const credential = await this.credentials.save(this.credentials.create({
      appId: app.id, keyPrefix: secret.slice(0, 12), keyHash: this.hash(secret),
    }));
    return { id: credential.id, keyPrefix: credential.keyPrefix, apiKey: secret, createdAt: credential.createdAt };
  }

  async revokeCredential(appId: string, credentialId: string, ownerId: string) {
    await this.getForOwner(appId, ownerId);
    const credential = await this.credentials.findOne({ where: { id: credentialId, appId } });
    if (!credential) throw new NotFoundException('MCP 应用凭据不存在');
    credential.revokedAt = new Date();
    await this.credentials.save(credential);
    return { id: credential.id, revokedAt: credential.revokedAt };
  }

  async listAudit(appId: string, ownerId: string) {
    await this.getForOwner(appId, ownerId);
    return this.audit.find({ where: { appId }, order: { createdAt: 'DESC' }, take: 100 });
  }

  async authenticate(slug: string, apiKey?: string) {
    if (!apiKey) throw new ForbiddenException('MCP 应用 API Key 无效');
    const app = await this.apps.findOne({ where: { slug } });
    if (!app || app.status !== 'published' || (app.expiresAt && app.expiresAt <= new Date())) throw new NotFoundException('MCP 应用不存在或未发布');
    const credential = await this.credentials.findOne({ where: { appId: app.id, keyHash: this.hash(apiKey) } });
    if (!credential || credential.revokedAt || (credential.expiresAt && credential.expiresAt <= new Date())) throw new ForbiddenException('MCP 应用 API Key 无效');
    credential.lastUsedAt = new Date();
    await this.credentials.save(credential);
    return { app, credential, documentIds: await this.documentIds(app.id) };
  }

  async writeAudit(input: { appId: string; credentialId?: string; toolName: string; status: 'success' | 'failed' | 'blocked'; query?: string; output?: unknown; error?: string; durationMs?: number }) {
    await this.audit.save(this.audit.create({
      appId: input.appId, credentialId: input.credentialId ?? null, toolName: input.toolName, status: input.status,
      inputHash: input.query ? this.hash(input.query) : null,
      outputPreview: input.output ? JSON.stringify(input.output).slice(0, 4000) : null,
      errorMessage: input.error?.slice(0, 1000) ?? null, durationMs: input.durationMs ?? null,
    }));
  }

  async documentIds(appId: string) {
    const rows = await this.resources.find({ where: { appId, enabled: true, resourceType: 'document' } });
    return rows.map((row) => row.resourceId);
  }

  async toolBindings(appId: string) {
    return this.tools.find({ where: { appId, enabled: true }, order: { publicToolName: 'ASC' } });
  }

  /** Re-check mutable service policy at call time, so later revocation takes effect immediately. */
  async callBoundTool(appId: string, publicToolName: string, args: Record<string, unknown>, ownerId: string) {
    const binding = await this.tools.findOne({ where: { appId, publicToolName, enabled: true } });
    if (!binding) throw new ForbiddenException('MCP 应用未授权该工具');
    const service = await this.mcpServices.assertAccessible(binding.sourceServiceId, ownerId);
    if (!service.enabled || !service.trusted || service.status !== 'ready' ||
      (service.blockedTools ?? []).includes(binding.sourceToolName) ||
      ((service.allowedTools ?? []).length > 0 && !(service.allowedTools ?? []).includes(binding.sourceToolName))) {
      throw new ForbiddenException('该外部 MCP 工具已被撤销或不在服务允许列表中');
    }
    return this.mcpClient.callToolValidated(binding.sourceServiceId, binding.sourceToolName, args, {
      userId: ownerId,
    });
  }

  private async assertDocuments(ids: string[], userId: string) {
    for (const id of [...new Set(ids)]) await this.documents.findOne(id, false, userId);
  }

  private async replaceDocuments(appId: string, ids: string[]) {
    await this.resources.delete({ appId });
    await this.resources.save([...new Set(ids)].map((resourceId) => this.resources.create({ appId, resourceId, resourceType: 'document' })));
  }

  private async replaceTools(appId: string, bindings: PublishedMcpToolBindingDto[], ownerId: string) {
    const rows: PublishedMcpToolEntity[] = [];
    const names = new Set<string>();
    for (const binding of bindings) {
      const service = await this.mcpServices.assertAccessible(binding.serviceId, ownerId);
      if (!service.enabled || !service.trusted || service.status !== 'ready')
        throw new BadRequestException('仅可发布已连接、启用且可信的 MCP 服务工具');
      if ((service.blockedTools ?? []).includes(binding.toolName) || ((service.allowedTools ?? []).length > 0 && !(service.allowedTools ?? []).includes(binding.toolName)))
        throw new BadRequestException(`工具 ${binding.toolName} 不在 MCP 服务允许列表`);
      const discovered = (await this.mcpClient.listTools(service.id)).find((tool) => tool.name === binding.toolName);
      if (!discovered) throw new BadRequestException(`MCP 服务未发现工具 ${binding.toolName}`);
      const publicToolName = binding.publicToolName?.trim() || `mcp_${service.slug}_${binding.toolName}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
      if (names.has(publicToolName)) throw new BadRequestException(`公开工具名重复：${publicToolName}`);
      names.add(publicToolName);
      rows.push(this.tools.create({ appId, sourceServiceId: service.id, sourceToolName: binding.toolName, publicToolName, description: discovered.description?.slice(0, 2000) || null, inputSchema: discovered.inputSchema ?? {}, enabled: true }));
    }
    await this.tools.delete({ appId });
    if (rows.length) await this.tools.save(rows);
  }

  private async view(row: PublishedMcpAppEntity) {
    const [documentIds, credentialCount, tools] = await Promise.all([
      this.documentIds(row.id), this.credentials.count({ where: { appId: row.id } }),
      this.toolBindings(row.id),
    ]);
    return this.formatView(row, { documentIds, credentialCount, tools });
  }

  private formatView(row: PublishedMcpAppEntity, {documentIds, credentialCount, tools}: {
    documentIds: string[]; credentialCount: number; tools: PublishedMcpToolEntity[];
  }) {
    const endpointPath = `/mcp/apps/${row.slug}`;
    return { ...row, documentIds, tools: tools.map(({ sourceServiceId, sourceToolName, publicToolName, description }) => ({ sourceServiceId, sourceToolName, publicToolName, description })), credentialCount, endpoint: this.publicBaseUrl ? `${this.publicBaseUrl}${endpointPath}` : endpointPath };
  }

  private hash(value: string) { return createHash('sha256').update(value).digest('hex'); }
}
