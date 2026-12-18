import { modelToolOutput } from './mcp-app';
import { AsyncCache } from '../common/async-cache';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MCP_CONFIG_NAMESPACE, McpConfig } from '../config/mcp.config';
import { AgentSecurityService } from '../security/agent-security.service';
import type { RetrievalUserContext } from '../retrieval/types/retrieval.types';
import { McpClientService } from './mcp-client.service';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpAgentToolDefinition } from './mcp.types';
import { McpToolRegistryService } from './mcp-tool-registry.service';

@Injectable()
export class McpAgentService {
  private readonly logger = new Logger(McpAgentService.name);
  private readonly catalogs = new AsyncCache<Awaited<ReturnType<McpClientService['listTools']>>>(128, 30_000);
  private readonly config: McpConfig;

  constructor(
    configService: ConfigService,
    private readonly configs: McpServiceConfigService,
    private readonly client: McpClientService,
    private readonly security: AgentSecurityService,
    private readonly registry: McpToolRegistryService,
  ) {
    this.config =
      configService.get<McpConfig>(MCP_CONFIG_NAMESPACE) ?? ({} as McpConfig);
  }

  async listAvailableTools(
    user?: RetrievalUserContext,
    query = '',
  ): Promise<McpAgentToolDefinition[]> {
    if (!this.config.agentEnabled || !this.canUse(user)) return [];
    const services = await this.configs.listAgentEligible(
      user?.userId ?? undefined,
      Boolean(user?.isSystemAdmin),
    );
    const all = await Promise.all(
      services.map(async (service) => {
        try {
          const key = JSON.stringify([service.id, service.updatedAt, service.slug]);
          const tools = await this.catalogs.get(key, async () => {
            const tools = await this.client.listTools(service.id);
            try {
              await this.registry.sync(service.id, service.slug, tools);
            } catch (error) {
              // 目录同步失败不能让已授权工具从 AI 问答中消失；目录过期后会再次尝试同步。
              this.logger.warn(
                `MCP 工具目录同步失败，继续使用实时工具定义：service=${service.slug}, ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            return tools;
          });
          return tools.flatMap((tool) => {
            const schemaErrors = this.registry.validateTool(tool);
            if (schemaErrors.length) {
              this.logger.warn(
                `跳过 Schema 无效的 MCP 工具：service=${service.slug}, tool=${tool.name}, ${schemaErrors.join('；')}`,
              );
              return [];
            }
            if (
              service.blockedTools?.includes(tool.name) ||
              ((service.allowedTools ?? []).length > 0 && !service.allowedTools.includes(tool.name))
            )
              return [];
            return [
              {
                ...tool,
                alias: `mcp.${service.slug}.${tool.name}`,
                riskLevel: 'read_only' as const,
                maxOutputChars: this.bound(
                  this.config.agentMaxOutputChars,
                  12000,
                  500,
                  200000,
                ),
                timeoutMs: this.bound(
                  this.config.agentToolTimeoutMs,
                  15000,
                  1000,
                  service.timeoutMs,
                ),
                maxCallsPerAsk: this.bound(
                  this.config.agentMaxToolCalls,
                  2,
                  1,
                  10,
                ),
              },
            ];
          });
        } catch (error) {
          this.logger.warn(
            `AI 问答 MCP 工具发现失败，已跳过服务 ${service.slug}：${error instanceof Error ? error.message : String(error)}`,
          );
          return [] as McpAgentToolDefinition[];
        }
      }),
    );
    return this.registry.selectCandidates(query, all.flat());
  }

  get maxToolCallsPerAsk() {
    return Math.max(1, this.config.agentMaxToolCalls || 2);
  }

  async call(
    tool: McpAgentToolDefinition,
    args: Record<string, unknown>,
    user?: RetrievalUserContext,
  ) {
    if (!this.config.agentEnabled || !this.canUse(user))
      throw new Error('当前用户无权使用 AI MCP 工具');
    if (!tool.serviceId || !tool.name || tool.riskLevel !== 'read_only')
      throw new Error('未授权的 AI MCP 工具');
    this.assertArguments(args, tool.inputSchema);
    const result = await this.client.callTool(tool.serviceId, tool.name, args, {
      userId: user?.userId,
      isSystemAdmin: Boolean(user?.isSystemAdmin),
      timeoutMs: tool.timeoutMs,
    });
    const safe = this.security.sanitizeUntrustedToolOutput(modelToolOutput(result), {
      maxChars: tool.maxOutputChars,
    });
    return {
      ...safe,
      app: !safe.discarded && user?.userId
        ? this.client.appTickets?.issue(user.userId, tool, args, result, this.security)
        : undefined,
      // 展示值与送入模型的值共用同一套安全清洗；前者不包裹内部的
      // untrusted XML 标记，避免在调用详情里泄露实现噪音。
      displayContent: safe.discarded ? '' : safe.content,
      content: safe.discarded
        ? ''
        : this.security.wrapUntrustedData(safe.content, 'mcp_tool_result', {
            service: tool.serviceSlug ?? 'unknown',
            tool: tool.name,
            truncated: String(safe.truncated),
          }),
    };
  }

  private canUse(user?: RetrievalUserContext) {
    return Boolean(
      user?.isSystemAdmin || user?.permissionCodes?.includes('mcp:service_use'),
    );
  }

  private bound(value: unknown, fallback: number, min: number, max: number) {
    const number = Number(value ?? fallback);
    return Math.min(
      Math.max(Number.isFinite(number) ? Math.floor(number) : fallback, min),
      max,
    );
  }

  /** 轻量 JSON Schema 边界校验，阻断多余字段和明显的类型错配；服务端仍是最终执行者。 */
  private assertArguments(
    args: Record<string, unknown>,
    schema?: Record<string, unknown>,
  ) {
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new Error('MCP 工具参数必须是对象');
    if (Object.keys(args).length > 30) throw new Error('MCP 工具参数字段过多');
    if (!schema || schema.type !== 'object') return;
    const properties = (
      schema.properties && typeof schema.properties === 'object'
        ? schema.properties
        : {}
    ) as Record<string, Record<string, unknown>>;
    const required = Array.isArray(schema.required)
      ? schema.required.map(String)
      : [];
    for (const key of required)
      if (!(key in args)) throw new Error(`MCP 工具缺少必填参数 ${key}`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(args))
        if (!(key in properties))
          throw new Error(`MCP 工具参数不被允许：${key}`);
    }
    for (const [key, value] of Object.entries(args)) {
      const property = properties[key];
      if (!property) continue;
      if (property.type === 'string' && typeof value !== 'string')
        throw new Error(`MCP 工具参数 ${key} 必须为字符串`);
      if (
        property.type === 'number' &&
        (typeof value !== 'number' || !Number.isFinite(value))
      )
        throw new Error(`MCP 工具参数 ${key} 必须为数字`);
      if (property.type === 'integer' && !Number.isInteger(value))
        throw new Error(`MCP 工具参数 ${key} 必须为整数`);
      if (property.type === 'boolean' && typeof value !== 'boolean')
        throw new Error(`MCP 工具参数 ${key} 必须为布尔值`);
      if (property.type === 'array' && !Array.isArray(value))
        throw new Error(`MCP 工具参数 ${key} 必须为数组`);
      if (typeof value === 'string' && value.length > 4000)
        throw new Error(`MCP 工具参数 ${key} 超过长度限制`);
    }
  }
}
