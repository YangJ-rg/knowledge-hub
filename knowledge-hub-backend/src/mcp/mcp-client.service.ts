import { AsyncCache } from '../common/async-cache';
import {
  AppTickets,
  appOrigin,
  appCapabilities,
  modelToolOutput,
  type AppCard,
} from './mcp-app';
import {
  BadRequestException,
  BadGatewayException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CreateMcpServiceDto } from './dto/create-mcp-service.dto';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpToolDefinition } from './mcp.types';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { McpAuditLogEntity } from './entities/mcp-audit-log.entity';
import { createHash, randomUUID } from 'node:crypto';
import { AgentSecurityService } from '../security/agent-security.service';
import { McpEndpointPolicyService } from './mcp-endpoint-policy.service';

@Injectable()
export class McpClientService {
  readonly appTickets: AppTickets;
  private readonly logger = new Logger(McpClientService.name);
  private readonly clients = new Map<string, Client>();
  private readonly enabled: boolean;
  private readonly allowStdio: boolean;
  private readonly globalMaxConcurrency: number;
  private activeCalls = 0;
  private readonly activeCallsByService = new Map<string, number>();
  private readonly concurrencyWaiters: Array<() => void> = [];
  private readonly connecting = new Map<string, Promise<void>>();

  constructor(
    private readonly configs: McpServiceConfigService,
    config: ConfigService,
    @InjectRepository(McpAuditLogEntity)
    private readonly audit: Repository<McpAuditLogEntity>,
    private readonly security: AgentSecurityService,
    private readonly endpointPolicy: McpEndpointPolicyService,
  ) {
    const secret = config.get<string>('MODEL_CONFIG_ENCRYPTION_KEY');
    this.appTickets = new AppTickets(
      typeof secret === 'string' ? secret.trim() : undefined,
    );
    this.enabled = Boolean(config.get<boolean>('mcp.clientEnabled'));
    this.allowStdio = Boolean(config.get<boolean>('mcp.allowStdio'));
    this.globalMaxConcurrency = Math.max(
      1,
      Number(config.get<number>('mcp.maxConcurrentCalls') ?? 4),
    );
  }

  async connect(id: string) {
    if (!this.enabled) {
      throw new BadRequestException(
        'MCP Client 未启用，请在后端环境变量中设置 MCP_ENABLED=true 和 MCP_CLIENT_ENABLED=true，并重启后端服务',
      );
    }
    const row = await this.getEntity(id);
    if (!row.enabled) throw new BadRequestException('MCP 服务未启用');
    if (row.transport === 'stdio' && !this.allowStdio)
      throw new BadRequestException('当前环境未允许 stdio');
    const client = new Client(
      { name: 'knowledge-hub', version: '1.0.0' },
      { capabilities: appCapabilities },
    );
    try {
      const secret = this.configs.getSecret(row);
      if (String(row.authType) === 'oauth2')
        throw new BadRequestException('当前版本尚未实现 OAuth2 MCP 认证');
      if (row.transport === 'streamable_http')
        await this.endpointPolicy.assertAllowed(row.endpoint!);
      const transport =
        row.transport === 'stdio'
          ? new StdioClientTransport({
              command: row.command!,
              args: row.args ?? [],
              cwd: row.cwd ?? undefined,
              env: secret ? { MCP_SECRET: secret } : undefined,
            })
          : new StreamableHTTPClientTransport(new URL(row.endpoint!), {
              requestInit: {
                headers: this.authHeaders(row.authType, secret),
                redirect: 'error',
              },
              reconnectionOptions: {
                maxRetries: 2,
                initialReconnectionDelay: 500,
                maxReconnectionDelay: 5000,
                reconnectionDelayGrowFactor: 1.5,
              },
            });
      await client.connect(transport);
      this.clients.set(id, client);
      const serverVersion = client.getServerVersion();
      const capabilities = client.getServerCapabilities();
      await this.configs.markConnectionReady(id, capabilities);
      return { id, status: 'ready', serverVersion, capabilities };
    } catch (error) {
      const connectionError = normalizeMcpConnectionError(error);
      await this.configs
        .markConnectionError(id, connectionError)
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      throw connectionError;
    }
  }

  private readonly appHtml = new AsyncCache<string>(16, 30000);

  async readApp(card: AppCard, userId: string, admin: boolean) {
    const { origin, uri, input, result } = this.appTickets.open(userId, card);
    const row = await this.configs.assertAccessible(
      card.serviceId,
      userId,
      admin,
    );
    if (origin !== appOrigin(row))
      throw new ForbiddenException('服务地址已变更，请重新发起查询');
    if (
      !this.enabled ||
      !row.enabled ||
      !row.trusted ||
      row.blockedTools?.includes(card.toolName) ||
      (row.allowedTools?.length && !row.allowedTools.includes(card.toolName))
    ) {
      throw new ForbiddenException('服务或工具已停用，无法加载卡片');
    }
    // 每次先验证票据和最新权限。缓存限定到用户、配置版本与资源，不缓存业务结果。
    const key = JSON.stringify([
      userId,
      row.id,
      row.updatedAt,
      origin,
      card.toolName,
      uri,
    ]);
    const html = await this.appHtml.get(key, async () => {
      const client = await this.ensureClient(row.id);
      const release = await this.acquireCallSlot(row.id, row.maxConcurrency);
      try {
        const response = await client.readResource(
          { uri },
          { timeout: Math.min(row.timeoutMs, 15000) },
        );
        const item = response.contents.find(
          (c) =>
            c.uri === uri &&
            (!c.mimeType || /^text\/html(?:;|$)/i.test(c.mimeType)),
        );
        const html =
          item &&
          ('text' in item
            ? item.text
            : typeof item.blob === 'string'
              ? Buffer.from(item.blob, 'base64').toString('utf8')
              : '');
        if (
          typeof html !== 'string' ||
          !html.trim() ||
          Buffer.byteLength(html) > 2 * 1024 * 1024
        )
          throw new BadGatewayException('卡片 HTML 缺失、格式不符或超过 2 MB');
        return html;
      } catch (error) {
        if (error instanceof HttpException) throw error;
        throw new BadGatewayException(
          '读取 MCP 卡片失败，请检查服务连接及 resources/read 支持',
        );
      } finally {
        release();
      }
    });
    return { html, input, result };
  }

  async listTools(id: string) {
    const client = await this.ensureClient(id);
    try {
      const result = await client.listTools();
      const row = await this.getEntity(id);
      return result.tools.map((tool) => ({
        ...tool,
        serviceId: id,
        serviceSlug: row.slug,
        appOrigin: appOrigin(row),
      })) as McpToolDefinition[];
    } catch (error) {
      const connectionError = normalizeMcpConnectionError(error);
      await this.configs
        .markConnectionError(id, connectionError)
        .catch(() => undefined);
      await this.close(id).catch(() => undefined);
      throw connectionError;
    }
  }

  /**
   * 用尚未保存的表单配置临时连接并发现工具，供管理界面的“发现工具”使用。
   * 连接不会写入 clients Map，也不会持久化密钥或其它服务配置。
   */
  async discoverTools(dto: CreateMcpServiceDto) {
    if (!this.enabled) {
      throw new BadRequestException(
        'MCP Client 未启用，请在后端环境变量中设置 MCP_ENABLED=true 和 MCP_CLIENT_ENABLED=true，并重启后端服务',
      );
    }
    if (dto.transport === 'stdio' && !this.allowStdio) {
      throw new BadRequestException('当前环境未允许 stdio');
    }
    if (dto.transport === 'streamable_http' && !dto.endpoint?.trim()) {
      throw new BadRequestException('Streamable HTTP 服务必须提供 Endpoint');
    }
    if (dto.transport === 'stdio' && !dto.command?.trim()) {
      throw new BadRequestException('stdio 服务必须提供启动命令');
    }

    const client = new Client(
      {
        name: 'knowledge-hub-discovery',
        version: '1.0.0',
      },
      { capabilities: appCapabilities },
    );
    const secret = dto.secret?.trim() ?? '';
    if (String(dto.authType) === 'oauth2')
      throw new BadRequestException('当前版本尚未实现 OAuth2 MCP 认证');
    if (dto.transport === 'streamable_http')
      await this.endpointPolicy.assertAllowed(dto.endpoint!);
    const transport =
      dto.transport === 'stdio'
        ? new StdioClientTransport({
            command: dto.command!,
            args: dto.args ?? [],
            cwd: dto.cwd ?? undefined,
            env: secret ? { MCP_SECRET: secret } : undefined,
          })
        : new StreamableHTTPClientTransport(new URL(dto.endpoint!), {
            requestInit: {
              headers: this.authHeaders(dto.authType ?? 'none', secret),
              redirect: 'error',
            },
            reconnectionOptions: {
              maxRetries: 0,
              initialReconnectionDelay: 500,
              maxReconnectionDelay: 500,
              reconnectionDelayGrowFactor: 1,
            },
          });
    try {
      await this.security.withTimeout(
        client.connect(transport),
        Math.min(dto.timeoutMs ?? 15000, 120000),
        'MCP 工具发现连接',
      );
      const result = await this.security.withTimeout(
        client.listTools(),
        Math.min(dto.timeoutMs ?? 15000, 120000),
        'MCP 工具发现',
      );
      return result.tools as McpToolDefinition[];
    } catch (error) {
      throw normalizeMcpConnectionError(error);
    } finally {
      await client.close().catch(() => undefined);
    }
  }

  async callTool(
    id: string,
    name: string,
    args: Record<string, unknown>,
    context: {
      userId?: string | null;
      isSystemAdmin?: boolean;
      timeoutMs?: number;
    } = {},
  ) {
    const row = await this.getEntity(id);
    if (
      !context.isSystemAdmin &&
      (!context.userId || row.createdBy !== context.userId)
    ) {
      throw new ForbiddenException('无权调用该 MCP 服务');
    }
    if (
      (row.blockedTools ?? []).includes(name) ||
      ((row.allowedTools ?? []).length > 0 && !row.allowedTools.includes(name))
    ) {
      throw new BadRequestException('MCP 工具不在允许列表');
    }
    const client = await this.ensureClient(id);
    const started = Date.now();
    const release = await this.acquireCallSlot(id, row.maxConcurrency);
    try {
      const result = await this.security.withTimeout(
        client.callTool({
          name,
          arguments: args,
          _meta: context.userId
            ? { knowledgeHubUserId: context.userId }
            : undefined,
        }),
        Math.min(
          Math.max(context.timeoutMs ?? row.timeoutMs, 1000),
          row.timeoutMs,
        ),
        `MCP 工具 ${row.slug}.${name}`,
      );
      if ((result as { isError?: boolean })?.isError === true) {
        const message = this.toolErrorMessage(result);
        await this.writeAudit({
          id,
          name,
          args,
          userId: context.userId,
          status: 'failed',
          output: modelToolOutput(result),
          durationMs: Date.now() - started,
          error: message,
        });
        throw new McpToolResultError(message);
      }
      await this.writeAudit({
        id,
        name,
        args,
        userId: context.userId,
        status: 'success',
        output: modelToolOutput(result),
        durationMs: Date.now() - started,
      });
      return result;
    } catch (error) {
      if (!(error instanceof McpToolResultError))
        await this.writeAudit({
          id,
          name,
          args,
          userId: context.userId,
          status: 'failed',
          output: null,
          durationMs: Date.now() - started,
          error: error instanceof Error ? error.message : String(error),
        });
      throw error;
    } finally {
      release();
    }
  }

  async close(id: string) {
    const client = this.clients.get(id);
    try {
      if (client) await client.close();
    } finally {
      this.clients.delete(id);
      this.connecting.delete(id);
    }
    return { id, closed: true };
  }

  async callToolValidated(
    id: string,
    name: string,
    args: Record<string, unknown>,
    context: {
      userId?: string | null;
      isSystemAdmin?: boolean;
      timeoutMs?: number;
    } = {},
  ) {
    const tools = await this.listTools(id);
    const tool = tools.find((item) => item.name === name);
    if (!tool) throw new NotFoundException('MCP 工具不存在');
    this.assertSchemaArguments(args, tool.inputSchema);
    return this.callTool(id, name, args, context);
  }

  private async ensureClient(id: string) {
    const existing = this.clients.get(id);
    if (existing) return existing;
    let pending = this.connecting.get(id);
    if (!pending) {
      pending = this.connect(id).then(() => undefined);
      this.connecting.set(id, pending);
    }
    try {
      await pending;
    } finally {
      if (this.connecting.get(id) === pending) this.connecting.delete(id);
    }
    const client = this.clients.get(id);
    if (!client) throw new Error('MCP Client 连接未建立');
    return client;
  }

  private async getEntity(id: string) {
    return this.configs.findEntity(id);
  }

  private authHeaders(type: string, secret: string) {
    if (!secret || type === 'none') return {} as Record<string, string>;
    return type === 'api_key'
      ? { 'X-API-Key': secret }
      : { Authorization: `Bearer ${secret}` };
  }

  private toolErrorMessage(result: unknown) {
    const content = (result as { content?: unknown[] })?.content;
    const text = Array.isArray(content)
      ? content
          .map((item) =>
            item &&
            typeof item === 'object' &&
            'text' in item &&
            typeof (item as { text?: unknown }).text === 'string'
              ? (item as { text: string }).text.trim()
              : '',
          )
          .filter(Boolean)
          .join('；')
      : '';
    return text || '外部 MCP 工具执行失败，未返回错误详情';
  }

  private assertSchemaArguments(
    args: Record<string, unknown>,
    schema?: Record<string, unknown>,
  ) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new BadRequestException('MCP 工具参数必须是对象');
    if (JSON.stringify(args).length > 100000)
      throw new BadRequestException('MCP 工具参数超过大小限制');
    if (!schema || schema.type !== 'object') return;
    const properties = (schema.properties ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    const required = Array.isArray(schema.required)
      ? schema.required.map(String)
      : [];
    for (const key of required)
      if (!(key in args) || args[key] === '' || args[key] === null)
        throw new BadRequestException(`MCP 工具缺少必填参数 ${key}`);
    if (schema.additionalProperties === false)
      for (const key of Object.keys(args))
        if (!(key in properties))
          throw new BadRequestException(`MCP 工具参数不被允许：${key}`);
    for (const [key, value] of Object.entries(args)) {
      const property = properties[key];
      if (!property) continue;
      if (Array.isArray(property.enum) && !property.enum.includes(value))
        throw new BadRequestException(`MCP 工具参数 ${key} 不在允许值范围内`);
      if (property.type === 'string' && typeof value !== 'string')
        throw new BadRequestException(`MCP 工具参数 ${key} 必须为字符串`);
      if (property.type === 'integer' && !Number.isInteger(value))
        throw new BadRequestException(`MCP 工具参数 ${key} 必须为整数`);
      if (
        property.type === 'number' &&
        (typeof value !== 'number' || !Number.isFinite(value))
      )
        throw new BadRequestException(`MCP 工具参数 ${key} 必须为数字`);
      if (property.type === 'boolean' && typeof value !== 'boolean')
        throw new BadRequestException(`MCP 工具参数 ${key} 必须为布尔值`);
      if (property.type === 'array' && !Array.isArray(value))
        throw new BadRequestException(`MCP 工具参数 ${key} 必须为数组`);
    }
  }

  private async acquireCallSlot(serviceId: string, serviceLimit: number) {
    const limit = Math.max(1, serviceLimit || 1);
    while (
      this.activeCalls >= this.globalMaxConcurrency ||
      (this.activeCallsByService.get(serviceId) ?? 0) >= limit
    ) {
      await new Promise<void>((resolve) =>
        this.concurrencyWaiters.push(resolve),
      );
    }
    this.activeCalls += 1;
    this.activeCallsByService.set(
      serviceId,
      (this.activeCallsByService.get(serviceId) ?? 0) + 1,
    );
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeCalls -= 1;
      const next = (this.activeCallsByService.get(serviceId) ?? 1) - 1;
      if (next > 0) this.activeCallsByService.set(serviceId, next);
      else this.activeCallsByService.delete(serviceId);
      this.concurrencyWaiters.splice(0).forEach((resolve) => resolve());
    };
  }

  private async writeAudit(input: {
    id: string;
    name: string;
    args: unknown;
    userId?: string | null;
    status: 'success' | 'failed';
    output: unknown;
    durationMs: number;
    error?: string;
  }) {
    try {
      await this.audit.save(
        this.audit.create({
          id: randomUUID(),
          userId: input.userId ?? null,
          serviceId: input.id,
          toolName: input.name,
          operation: 'client_tool',
          status: input.status,
          inputHash: createHash('sha256')
            .update(JSON.stringify(input.args))
            .digest('hex'),
          outputPreview: this.security.sanitizeUntrustedToolOutput(
            input.output,
            { maxChars: 4000 },
          ).content,
          errorMessage: input.error
            ? this.security.redactSecrets(input.error).slice(0, 500)
            : null,
          durationMs: input.durationMs,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `MCP Client 审计写入失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

export function normalizeMcpConnectionError(error: unknown): HttpException {
  if (error instanceof HttpException) return error;
  const code = (error as { code?: unknown })?.code;
  if (code === 405) {
    return new BadRequestException(
      'MCP Endpoint 返回 HTTP 405：该地址不接受 POST。请确认填写的是 Streamable HTTP MCP 接口地址，而非网页或旧版 SSE 地址，并检查网关是否放行 POST。',
    );
  }
  if (code === 401 || code === 403) {
    return new BadRequestException(
      `MCP Endpoint 返回 HTTP ${code}：请检查认证方式和密钥。`,
    );
  }
  if (code === 404) {
    return new BadRequestException(
      'MCP Endpoint 返回 HTTP 404：请检查接口路径。',
    );
  }
  if (typeof code === 'number' && code >= 400 && code <= 599) {
    return new BadGatewayException(
      `MCP Endpoint 返回 HTTP ${code}，请检查上游服务状态。`,
    );
  }
  return new BadGatewayException(
    'MCP 连接或工具发现失败，请检查 Endpoint、网络连接和服务端日志。',
  );
}

class McpToolResultError extends Error {}
