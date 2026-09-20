import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { In, Repository } from 'typeorm';
import { McpToolCatalogEntity } from './entities/mcp-tool-catalog.entity';
import type { McpAgentToolDefinition, McpToolDefinition } from './mcp.types';

interface ToolSemanticProfile {
  keywords: string[];
  parameterNames: string[];
}

/**
 * 将 MCP 的 tools/list 转换为可检索的能力目录。
 *
 * 该服务不决定工具是否有权限执行。调用方必须先完成 MCP 白名单、风险和
 * 用户权限过滤；本服务只在安全候选集内排序，且永远不修改原始 JSON Schema。
 */
@Injectable()
export class McpToolRegistryService {
  private readonly logger = new Logger(McpToolRegistryService.name);
  private readonly maxCandidates = 8;

  constructor(
    @InjectRepository(McpToolCatalogEntity)
    private readonly repository: Repository<McpToolCatalogEntity>,
  ) {}

  async sync(
    serviceId: string,
    serviceSlug: string,
    tools: McpToolDefinition[],
  ) {
    const now = new Date();
    const rows = tools.map((tool) => {
      const profile = this.profileFor(tool);
      const inputSchema = this.objectSchema(tool.inputSchema);
      const schemaErrors = this.validateTool(tool);
      return {
        serviceId,
        serviceSlug,
        toolName: tool.name,
        description: tool.description?.trim() || null,
        inputSchema,
        active: true,
        schemaValid: schemaErrors.length === 0,
        schemaErrors,
        capabilityText: this.capabilityText(tool, profile),
        semanticProfile: profile,
        fingerprint: this.fingerprint(tool),
        lastSeenAt: now,
      };
    });

    // TypeORM 对 jsonb 的 DeepPartial 推导不能表达 Record<string, unknown>；
    // rows 只由本服务按实体列构造，边界处收窄为 ORM 写入类型即可。
    if (rows.length) {
      await this.repository.upsert(rows as never, {
        conflictPaths: ['serviceId', 'toolName'],
        skipUpdateIfNoValuesChanged: true,
      });
    }
    const names = rows.map((row) => row.toolName);
    const stale = await this.repository.find({ where: { serviceId } });
    const inactive = stale.filter(
      (item) => !names.includes(item.toolName) && item.active,
    );
    if (inactive.length) {
      inactive.forEach((item) => (item.active = false));
      await this.repository.save(inactive);
    }
    if (!names.length) return [] as McpToolCatalogEntity[];
    return this.repository.find({
      where: { serviceId, toolName: In(rows.map((row) => row.toolName)) },
      order: { toolName: 'ASC' },
    });
  }

  validateTool(tool: McpToolDefinition) {
    const errors: string[] = [];
    if (!tool.name?.trim()) errors.push('工具名称不能为空');
    const schema = this.objectSchema(tool.inputSchema);
    if (schema.type !== 'object') errors.push('inputSchema.type 必须为 object');
    const properties =
      schema.properties &&
      typeof schema.properties === 'object' &&
      !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {};
    const required = Array.isArray(schema.required)
      ? schema.required.map(String)
      : [];
    for (const name of required) {
      if (!(name in properties))
        errors.push(`必填参数 ${name} 未在 properties 中声明`);
    }
    if (JSON.stringify(schema).length > 100000)
      errors.push('inputSchema 超过 100000 字符');
    return errors;
  }

  async list(serviceId: string) {
    return this.repository.find({
      where: { serviceId },
      order: { toolName: 'ASC' },
    });
  }

  /**
   * 对已经通过安全治理的候选工具做能力召回。目录不可用时仍基于实时
   * tools/list 的名称、描述和 Schema 构造临时语义档案，保证系统可降级。
   */
  async selectCandidates(
    query: string,
    tools: McpAgentToolDefinition[],
    limit = this.maxCandidates,
  ): Promise<McpAgentToolDefinition[]> {
    if (!tools.length) return [];
    const serviceIds = [
      ...new Set(tools.map((tool) => tool.serviceId).filter(Boolean)),
    ] as string[];
    let catalog: McpToolCatalogEntity[] = [];
    if (serviceIds.length) {
      try {
        catalog = await this.repository.find({
          where: { serviceId: In(serviceIds) },
        });
      } catch (error) {
        // 目录属于性能和可解释性增强，不应因为目录库暂时不可用而阻断已授权的 MCP 调用。
        this.logger.warn(
          `MCP 工具目录读取失败，使用实时工具描述排序：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const byTool = new Map(
      catalog.map((item) => [`${item.serviceId}:${item.toolName}`, item]),
    );
    const scored = tools.map((tool) => {
      const stored = tool.serviceId
        ? byTool.get(`${tool.serviceId}:${tool.name}`)
        : undefined;
      const profile =
        this.readProfile(stored?.semanticProfile) ?? this.profileFor(tool);
      const capabilityText =
        stored?.capabilityText ?? this.capabilityText(tool, profile);
      return {
        tool: {
          ...tool,
          capabilityText,
          semanticProfile: profile,
        },
        score: this.score(query, capabilityText, profile, tool.inputSchema),
      };
    });

    // 小规模目录完整保留，避免术语较新时词法召回过早丢弃正确工具；
    // 大目录则只把高相关候选交给 Planner，控制上下文、延迟和误选概率。
    const candidateLimit = Math.max(1, Math.min(limit, tools.length));
    return scored
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.tool.alias.localeCompare(right.tool.alias),
      )
      .slice(0, candidateLimit)
      .map(({ tool, score }) => ({ ...tool, selectionScore: score }));
  }

  private profileFor(
    tool: Pick<McpToolDefinition, 'name' | 'description' | 'inputSchema'>,
  ): ToolSemanticProfile {
    const schema = this.objectSchema(tool.inputSchema);
    const properties =
      schema.properties && typeof schema.properties === 'object'
        ? Object.keys(schema.properties)
        : [];
    const source = [tool.name, tool.description ?? '', ...properties].join(' ');
    return {
      keywords: [...new Set(this.expandTerms(source))].slice(0, 80),
      parameterNames: properties,
    };
  }

  private capabilityText(
    tool: Pick<McpToolDefinition, 'name' | 'description'>,
    profile: ToolSemanticProfile,
  ) {
    return [
      tool.name,
      tool.description ?? '',
      profile.parameterNames.join(' '),
      profile.keywords.join(' '),
    ]
      .filter(Boolean)
      .join('\n');
  }

  private score(
    query: string,
    capabilityText: string,
    profile: ToolSemanticProfile,
    schema?: Record<string, unknown>,
  ) {
    const normalizedQuery = this.normalize(query);
    if (!normalizedQuery) return 0;
    const queryTerms = new Set(this.expandTerms(query));
    const toolTerms = new Set(
      profile.keywords.map((term) => this.normalize(term)).filter(Boolean),
    );
    let score = 0;
    for (const term of queryTerms) {
      const normalized = this.normalize(term);
      if (!normalized || normalized.length < 2) continue;
      if (toolTerms.has(normalized)) score += normalized.length >= 4 ? 8 : 4;
      else if (this.normalize(capabilityText).includes(normalized)) score += 2;
    }
    if (
      this.hasUserIdentifier(query) &&
      profile.parameterNames.some((name) => this.isIdentityParameter(name))
    )
      score += 5;
    if (
      schema?.type === 'object' &&
      Array.isArray(schema.required) &&
      schema.required.length <= 1
    )
      score += 1;
    return score;
  }

  private expandTerms(value: string) {
    const expanded = this.splitTerms(value);
    for (const term of [...expanded]) {
      for (const alias of this.semanticAliases(term)) expanded.push(alias);
    }
    return expanded.map((term) => this.normalize(term)).filter(Boolean);
  }

  private splitTerms(value: string) {
    return String(value ?? '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .split(/[^\p{L}\p{N}]+/u)
      .flatMap((part) => {
        const normalized = part.trim();
        if (!normalized) return [];
        const chinese = normalized.match(/[\p{Script=Han}]{2,}/gu) ?? [];
        return [
          normalized,
          ...chinese.flatMap((text) => this.chineseNgrams(text)),
        ];
      });
  }

  private chineseNgrams(value: string) {
    const chars = [...value];
    if (chars.length < 2) return chars;
    const grams: string[] = [];
    for (let size = 2; size <= Math.min(3, chars.length); size += 1) {
      for (let index = 0; index <= chars.length - size; index += 1) {
        grams.push(chars.slice(index, index + size).join(''));
      }
    }
    return grams;
  }

  /** 通用中英文能力词表，服务于所有工具，不绑定某一个 MCP 服务或工具名称。 */
  private semanticAliases(term: string) {
    const normalized = this.normalize(term);
    const aliases: Record<string, string[]> = {
      balance: ['余额', '账户余额'],
      stored: ['储值', '预存'],
      storedvalue: ['储值', '储值余额'],
      value: ['储值'],
      customer: ['客户', '用户'],
      user: ['用户', '账号'],
      member: ['会员', '用户'],
      vip: ['会员', 'vip'],
      service: ['服务', '业务'],
      generate: ['生成', '创建', '制作'],
      create: ['创建', '生成'],
      recommendation: ['推荐', '建议'],
      recommend: ['推荐', '建议'],
      link: ['链接', '连接'],
      url: ['链接', '网址'],
      servicecard: ['服务卡', '卡'],
      card: ['卡', '服务卡'],
      asset: ['资产', '权益'],
      assets: ['资产', '权益'],
      benefit: ['权益', '福利'],
      benefits: ['权益', '福利'],
      entitlement: ['权益'],
      entitlements: ['权益'],
      order: ['订单'],
      ticket: ['工单'],
      coupon: ['优惠券'],
      invoice: ['发票'],
      status: ['状态'],
      history: ['历史', '记录'],
      search: ['查询', '搜索'],
      query: ['查询'],
      余额: ['balance'],
      储值: ['stored', 'value', 'storedvalue'],
      客户: ['customer', 'user'],
      用户: ['user', 'member', 'customer'],
      会员: ['member', 'vip'],
      服务: ['service'],
      生成: ['generate', 'create'],
      创建: ['create', 'generate'],
      推荐: ['recommendation', 'recommend'],
      建议: ['recommendation', 'recommend'],
      链接: ['link', 'url'],
      网址: ['url', 'link'],
      服务卡: ['servicecard', 'service', 'card'],
      卡: ['card', 'servicecard'],
      资产: ['asset', 'assets'],
      权益: ['benefit', 'benefits', 'asset', 'assets', 'entitlement'],
      福利: ['benefit', 'benefits'],
      订单: ['order'],
      工单: ['ticket'],
      优惠券: ['coupon'],
      发票: ['invoice'],
      状态: ['status'],
      查询: ['query', 'search'],
    };
    return aliases[normalized] ?? [];
  }

  private objectSchema(schema: Record<string, unknown> | undefined) {
    return schema && typeof schema === 'object' ? schema : {};
  }

  private readProfile(
    value: Record<string, unknown> | undefined,
  ): ToolSemanticProfile | null {
    if (
      !value ||
      !Array.isArray(value.keywords) ||
      !Array.isArray(value.parameterNames)
    )
      return null;
    return {
      keywords: value.keywords.map(String),
      parameterNames: value.parameterNames.map(String),
    };
  }

  private fingerprint(tool: McpToolDefinition) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          name: tool.name,
          description: tool.description ?? '',
          inputSchema: tool.inputSchema ?? {},
        }),
      )
      .digest('hex');
  }

  private normalize(value: string) {
    return String(value ?? '')
      .toLowerCase()
      .replace(/[\s_-]+/g, '')
      .trim();
  }

  private hasUserIdentifier(query: string) {
    return /\d{8,32}/u.test(query);
  }

  private isIdentityParameter(value: string) {
    return new Set([
      'userid',
      'memberid',
      'customerid',
      'accountid',
      'clientid',
      'uid',
      'user',
      'member',
      'customer',
      'account',
      'id',
    ]).has(this.normalize(value));
  }
}
