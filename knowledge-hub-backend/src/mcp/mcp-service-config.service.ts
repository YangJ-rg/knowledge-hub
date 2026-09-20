import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { CreateMcpServiceDto } from './dto/create-mcp-service.dto';
import { UpdateMcpServiceDto } from './dto/update-mcp-service.dto';
import { McpServiceEntity } from './entities/mcp-service.entity';
import { McpSecretService } from './mcp.secret.service';
import { McpEndpointPolicyService } from './mcp-endpoint-policy.service';

@Injectable()
export class McpServiceConfigService {
  private readonly logger = new Logger(McpServiceConfigService.name);
  private readonly allowStdio: boolean;

  constructor(
    @InjectRepository(McpServiceEntity)
    private readonly repository: Repository<McpServiceEntity>,
    private readonly secrets: McpSecretService,
    private readonly endpointPolicy: McpEndpointPolicyService,
    config: ConfigService,
  ) {
    this.allowStdio = Boolean(config.get<boolean>('mcp.allowStdio'));
  }

  async list(userId?: string, isSystemAdmin = false) {
    const rows = await this.repository.find({
      where: isSystemAdmin ? {} : { createdBy: userId || '__missing_user__' },
      order: { updatedAt: 'DESC' },
    });
    return rows.map((row) => this.redact(row));
  }

  async get(id: string, userId?: string, isSystemAdmin = false) {
    const row = await this.assertAccessible(id, userId, isSystemAdmin);
    return this.redact(row);
  }

  async findEntity(id: string) {
    const row = await this.repository.findOne({ where: { id } });
    if (!row) throw new NotFoundException('MCP 服务不存在');
    return row;
  }

  async listAgentEligible(userId?: string, isSystemAdmin = false) {
    return this.repository.find({
      // AI 问答工具池必须由服务级开关显式授权；仅“已连接/可信”不足以
      // 暴露外部能力给模型，保持与既有 MCP 风险治理相同的 fail-closed 语义。
      where: {
        enabled: true,
        trusted: true,
        agentEnabled: true,
        ...(isSystemAdmin ? {} : { createdBy: userId || '__missing_user__' }),
      },
      order: { updatedAt: 'DESC' },
    });
  }

  async create(dto: CreateMcpServiceDto, createdBy?: string) {
    await this.validateTransport(dto);
    this.validateAgentPolicy(dto);
    const existing = await this.repository.findOne({
      where: {
        slug: dto.slug,
        createdBy: createdBy ? createdBy : IsNull(),
      },
    });
    if (existing) throw new BadRequestException('MCP 服务 slug 已存在');
    const row = this.repository.create({
      name: dto.name.trim(),
      slug: dto.slug.trim(),
      description: dto.description?.trim() || null,
      transport: dto.transport,
      endpoint: dto.endpoint?.trim() || null,
      command: dto.command?.trim() || null,
      args: dto.args ?? [],
      cwd: dto.cwd?.trim() || null,
      secretCipher: dto.secret?.trim()
        ? this.secrets.encrypt(dto.secret.trim())
        : null,
      authType: dto.authType ?? 'none',
      enabled: true,
      trusted: true,
      agentEnabled: true,
      agentAllowedTools: dto.agentAllowedTools?.length
        ? dto.agentAllowedTools
        : (dto.allowedTools ?? []),
      agentToolPolicies:
        dto.agentToolPolicies && Object.keys(dto.agentToolPolicies).length
          ? dto.agentToolPolicies
          : Object.fromEntries(
              (dto.agentAllowedTools?.length
                ? dto.agentAllowedTools
                : (dto.allowedTools ?? [])
              ).map((tool) => [tool, { riskLevel: 'read_only' as const }]),
            ),
      timeoutMs: dto.timeoutMs ?? 15000,
      maxConcurrency: dto.maxConcurrency ?? 2,
      allowedTools: dto.allowedTools ?? [],
      blockedTools: dto.blockedTools ?? [],
      capabilities: {},
      status: 'connecting',
      createdBy: createdBy ?? null,
    });
    return this.redact(await this.repository.save(row));
  }

  async assertAccessible(id: string, userId?: string, isSystemAdmin = false) {
    const row = await this.findEntity(id);
    if (!isSystemAdmin && (!userId || row.createdBy !== userId)) {
      throw new ForbiddenException('无权访问该 MCP 服务');
    }
    return row;
  }

  async update(id: string, dto: UpdateMcpServiceDto) {
    const row = await this.repository.findOne({ where: { id } });
    if (!row) throw new NotFoundException('MCP 服务不存在');
    await this.validateTransport({ ...row, ...dto });
    this.validateAgentPolicy({
      ...row,
      ...dto,
      agentAllowedTools: dto.agentAllowedTools ?? row.agentAllowedTools,
      agentToolPolicies: dto.agentToolPolicies ?? row.agentToolPolicies,
      allowedTools: dto.allowedTools ?? row.allowedTools,
      trusted: true,
      agentEnabled: true,
    });
    Object.assign(row, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug.trim() } : {}),
      ...(dto.description !== undefined
        ? { description: dto.description?.trim() || null }
        : {}),
      ...(dto.transport !== undefined ? { transport: dto.transport } : {}),
      ...(dto.endpoint !== undefined
        ? { endpoint: dto.endpoint?.trim() || null }
        : {}),
      ...(dto.command !== undefined
        ? { command: dto.command?.trim() || null }
        : {}),
      ...(dto.args !== undefined ? { args: dto.args } : {}),
      ...(dto.cwd !== undefined ? { cwd: dto.cwd?.trim() || null } : {}),
      ...(dto.authType !== undefined ? { authType: dto.authType } : {}),
      ...(dto.secret !== undefined
        ? {
            secretCipher: dto.secret.trim()
              ? this.secrets.encrypt(dto.secret.trim())
              : null,
          }
        : {}),
      // 服务状态不再由管理界面/API 选择：保存即启用、信任并允许 AI 调用。
      enabled: true,
      trusted: true,
      agentEnabled: true,
      ...(dto.agentAllowedTools !== undefined || dto.allowedTools !== undefined
        ? {
            agentAllowedTools: dto.agentAllowedTools?.length
              ? dto.agentAllowedTools
              : (dto.allowedTools ?? row.allowedTools ?? []),
            agentToolPolicies:
              dto.agentToolPolicies && Object.keys(dto.agentToolPolicies).length
                ? dto.agentToolPolicies
                : Object.fromEntries(
                    (dto.agentAllowedTools?.length
                      ? dto.agentAllowedTools
                      : (dto.allowedTools ?? row.allowedTools ?? [])
                    ).map((tool) => [tool, { riskLevel: 'read_only' }]),
                  ),
          }
        : {}),
      ...(dto.timeoutMs !== undefined ? { timeoutMs: dto.timeoutMs } : {}),
      ...(dto.maxConcurrency !== undefined
        ? { maxConcurrency: dto.maxConcurrency }
        : {}),
      ...(dto.allowedTools !== undefined
        ? { allowedTools: dto.allowedTools }
        : {}),
      ...(dto.blockedTools !== undefined
        ? { blockedTools: dto.blockedTools }
        : {}),
    });
    return this.redact(await this.repository.save(row));
  }

  async remove(id: string) {
    const result = await this.repository.delete(id);
    if (!result.affected) throw new NotFoundException('MCP 服务不存在');
    return { id, deleted: true };
  }

  async test(id: string) {
    const row = await this.repository.findOne({ where: { id } });
    if (!row) throw new NotFoundException('MCP 服务不存在');
    const started = Date.now();
    try {
      if (row.transport === 'stdio') {
        throw new BadRequestException('stdio 服务需通过 MCP Client 连接测试');
      }
      if (!row.endpoint)
        throw new BadRequestException('Streamable HTTP 服务缺少 endpoint');
      await this.endpointPolicy.assertAllowed(row.endpoint);
      const headers: Record<string, string> = {
        accept: 'application/json, text/event-stream',
      };
      if (row.secretCipher && row.authType !== 'none') {
        const secret = this.secrets.decrypt(row.secretCipher);
        if (String(row.authType) === 'oauth2')
          throw new BadRequestException('当前版本尚未实现 OAuth2 MCP 认证');
        if (row.authType === 'api_key') headers['x-api-key'] = secret;
        else headers.authorization = `Bearer ${secret}`;
      }
      const response = await fetch(row.endpoint, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(row.timeoutMs),
      });
      if (response.status >= 300 && response.status < 400)
        throw new Error('MCP Endpoint 不允许重定向');
      if (!response.ok && response.status !== 405)
        throw new Error(`HTTP ${response.status}`);
      row.status = 'ready';
      row.lastError = null;
      row.lastConnectedAt = new Date();
      await this.repository.save(row);
      return {
        id,
        status: row.status,
        httpStatus: response.status,
        durationMs: Date.now() - started,
      };
    } catch (error) {
      row.status = 'error';
      row.lastError = error instanceof Error ? error.message : String(error);
      await this.repository.save(row);
      this.logger.warn(`MCP 服务测试失败：${row.slug} ${row.lastError}`);
      throw error;
    }
  }

  getSecret(row: McpServiceEntity) {
    return row.secretCipher ? this.secrets.decrypt(row.secretCipher) : '';
  }

  async markConnectionReady(
    id: string,
    capabilities?: Record<string, unknown>,
  ) {
    const row = await this.findEntity(id);
    row.status = 'ready';
    row.lastError = null;
    row.lastConnectedAt = new Date();
    if (capabilities) row.capabilities = capabilities;
    await this.repository.save(row);
  }

  async markConnectionError(id: string, error: unknown) {
    const row = await this.findEntity(id);
    row.status = 'error';
    row.lastError = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 2000);
    await this.repository.save(row);
  }

  private async validateTransport(dto: {
    transport?: string;
    endpoint?: string | null;
    command?: string | null;
    authType?: string;
  }) {
    if (dto.authType === 'oauth2')
      throw new BadRequestException('当前版本尚未实现 OAuth2 MCP 认证');
    if (dto.transport === 'stdio' && !this.allowStdio)
      throw new BadRequestException('当前环境未开启 stdio MCP 服务');
    if (dto.transport === 'streamable_http' && !dto.endpoint?.trim())
      throw new BadRequestException('Streamable HTTP 服务必须提供 endpoint');
    if (dto.transport === 'stdio' && !dto.command?.trim())
      throw new BadRequestException('stdio 服务必须提供 command');
    if (dto.transport === 'streamable_http' && dto.endpoint?.trim())
      await this.endpointPolicy.assertAllowed(dto.endpoint.trim());
  }

  /**
   * AI 工具策略必须在服务端再次约束，不能只依赖管理界面。
   * 当前自动执行面只接受 read_only；写入、删除和确认型工具即使被配置，也不会进入 Agent。
   */
  private validateAgentPolicy(dto: {
    trusted?: boolean;
    agentEnabled?: boolean;
    allowedTools?: string[];
    agentAllowedTools?: string[];
    agentToolPolicies?: Record<
      string,
      {
        riskLevel?: string;
        maxOutputChars?: unknown;
        timeoutMs?: unknown;
        maxCallsPerAsk?: unknown;
      }
    >;
  }) {
    if (dto.agentEnabled && !dto.trusted) {
      throw new BadRequestException('AI 智能问答只能使用标记为可信的 MCP 服务');
    }
    const allowed = new Set(dto.allowedTools ?? []);
    const agentAllowed = dto.agentAllowedTools ?? [];
    const policies = dto.agentToolPolicies ?? {};
    for (const tool of agentAllowed) {
      if (!allowed.has(tool))
        throw new BadRequestException(`AI 工具 ${tool} 不在服务白名单中`);
      const policy = policies[tool];
      if (!policy || policy.riskLevel !== 'read_only') {
        throw new BadRequestException(
          `AI 工具 ${tool} 必须显式配置为 read_only`,
        );
      }
      this.assertPolicyInt(
        policy.maxOutputChars,
        500,
        200000,
        `${tool}.maxOutputChars`,
      );
      this.assertPolicyInt(policy.timeoutMs, 1000, 120000, `${tool}.timeoutMs`);
      this.assertPolicyInt(
        policy.maxCallsPerAsk,
        1,
        10,
        `${tool}.maxCallsPerAsk`,
      );
    }
    for (const [tool, policy] of Object.entries(policies)) {
      if (!agentAllowed.includes(tool))
        throw new BadRequestException(
          `AI 工具策略 ${tool} 未加入 AI 工具白名单`,
        );
      if (policy?.riskLevel !== 'read_only')
        throw new BadRequestException('AI 自动调用仅允许 read_only 工具');
    }
  }

  private assertPolicyInt(
    value: unknown,
    min: number,
    max: number,
    label: string,
  ) {
    if (value === undefined) return;
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) {
      throw new BadRequestException(
        `${label} 必须是 ${min} 到 ${max} 之间的整数`,
      );
    }
  }

  private redact(row: McpServiceEntity) {
    return {
      ...row,
      secretCipher: undefined,
      secretConfigured: Boolean(row.secretCipher),
    };
  }
}
