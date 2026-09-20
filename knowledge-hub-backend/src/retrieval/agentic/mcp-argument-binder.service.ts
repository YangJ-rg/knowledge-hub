import { Injectable } from '@nestjs/common';

export interface McpArgumentBindingResult {
  arguments: Record<string, unknown>;
  missing: Array<{ name: string; description?: string }>;
  invalid: Array<{ name: string; expected: string }>;
  bindings: Record<string, McpArgumentBindingTrace>;
  ambiguous: Array<{ names: string[]; label: string; value: string }>;
}

export interface McpArgumentBindingTrace {
  value: unknown;
  matchedBy:
    'planned' | 'schema_label' | 'normalized_alias' | 'enum' | 'safe_inference';
  label?: string;
  confidence: number;
}

/**
 * Schema 驱动的 MCP 调用参数预检器。
 *
 * 它只从原始问题中提取唯一且类型明确的值，不会为了“调用成功”而虚构
 * 租户、日期、状态等业务条件。所有未能安全绑定的必填字段都会在调用前
 * 返回给上层，阻止不完整请求到达 MCP 服务。
 */
@Injectable()
export class McpArgumentBinderService {
  bind(
    originalQuery: string,
    plannedArguments: Record<string, unknown>,
    schema?: Record<string, unknown>,
  ): McpArgumentBindingResult {
    const args = { ...plannedArguments };
    const bindings: Record<string, McpArgumentBindingTrace> =
      Object.fromEntries(
        Object.entries(args).map(([name, value]) => [
          name,
          { value, matchedBy: 'planned', label: name, confidence: 1 },
        ]),
      );
    if (!schema || schema.type !== 'object') {
      return {
        arguments: args,
        missing: [],
        invalid: [],
        bindings,
        ambiguous: [],
      };
    }

    const properties = this.properties(schema);
    const required = Array.isArray(schema.required)
      ? schema.required.map(String)
      : [];

    for (const name of required) {
      if (this.hasValue(args[name])) continue;
      const inferred = this.inferValue(
        name,
        properties[name],
        originalQuery,
        required.length,
      );
      if (inferred !== undefined) {
        args[name] = inferred.value;
        bindings[name] = inferred;
      }
    }

    const ambiguous = this.findAmbiguities(bindings);
    for (const conflict of ambiguous)
      for (const name of conflict.names) {
        delete args[name];
        delete bindings[name];
      }

    this.addIdentifierAliases(args, properties, schema);

    const missing = required
      .filter((name) => !this.hasValue(args[name]))
      .map((name) => ({
        name,
        description: this.description(properties[name]),
      }));
    const invalid = Object.entries(args).flatMap(([name, value]) => {
      const expected = properties[name]?.type;
      return expected && !this.matchesType(value, expected)
        ? [{ name, expected: String(expected) }]
        : [];
    });

    return { arguments: args, missing, invalid, bindings, ambiguous };
  }

  private inferValue(
    name: string,
    property: Record<string, unknown> | undefined,
    query: string,
    requiredCount: number,
  ): McpArgumentBindingTrace | undefined {
    const type = property?.type;
    const semantic = this.normalize(`${name} ${this.description(property)}`);
    const values = this.values(query);

    // 先解析用户以“参数名/参数说明 + 是/为/=”显式给出的值。该规则完全
    // 依据 MCP Schema 工作，例如 `城市ID是2`、`业务 SKU ID 为 ...`，而不是
    // 把工具名或某个服务的业务字段硬编码到问答逻辑中。
    const labeled = this.labeledValue(name, property, query);
    if (labeled !== undefined) {
      const value = this.coerceValue(labeled.value, type);
      if (value !== undefined)
        return {
          value,
          matchedBy: labeled.exact ? 'schema_label' : 'normalized_alias',
          label: labeled.label,
          confidence: labeled.exact ? 1 : 0.95,
        };
    }

    // 枚举通常表示端、渠道、状态等离散业务值。仅当问题中恰好出现一个合法
    // 枚举值时才绑定，避免因模糊文本猜测外部 MCP 调用参数。
    const enumValue = this.enumValue(property, query);
    if (enumValue !== undefined)
      return {
        value: this.coerceValue(enumValue, type),
        matchedBy: 'enum',
        label: enumValue,
        confidence: 1,
      };

    if (this.isQueryParameter(name) && type === 'string')
      return {
        value: query.trim(),
        matchedBy: 'safe_inference',
        label: name,
        confidence: 0.9,
      };
    if (this.isBooleanParameter(semantic) && values.boolean !== undefined)
      return {
        value: values.boolean,
        matchedBy: 'safe_inference',
        label: name,
        confidence: 0.9,
      };
    if (this.isEmailParameter(semantic) && values.emails.length === 1)
      return {
        value: values.emails[0],
        matchedBy: 'safe_inference',
        label: name,
        confidence: 0.9,
      };
    if (this.isDateParameter(semantic) && values.dates.length === 1)
      return {
        value: values.dates[0],
        matchedBy: 'safe_inference',
        label: name,
        confidence: 0.9,
      };

    // ID、编号、编码等参数通常是问题中唯一的显式标识。这个规则并不绑定
    // 某个服务或工具名称；同时要求值唯一，避免把多个号码错误映射到同一字段。
    if (
      this.isIdentifierParameter(semantic) &&
      values.identifiers.length === 1 &&
      (requiredCount === 1 || this.isPrimaryIdentifierParameter(semantic))
    ) {
      const value = this.coerceIdentifier(values.identifiers[0], type);
      return value === undefined
        ? undefined
        : { value, matchedBy: 'safe_inference', label: name, confidence: 0.8 };
    }

    // 无语义名称的单个必填数值字段仍可安全使用唯一数字；字符串字段则只
    // 接受带引号的唯一值，避免把整句自然语言错误当作业务参数。
    if (
      requiredCount === 1 &&
      (type === 'number' || type === 'integer') &&
      values.identifiers.length === 1
    ) {
      const value = this.coerceIdentifier(values.identifiers[0], type);
      return value === undefined
        ? undefined
        : { value, matchedBy: 'safe_inference', label: name, confidence: 0.75 };
    }
    if (
      requiredCount === 1 &&
      type === 'string' &&
      values.quoted.length === 1
    ) {
      return {
        value: values.quoted[0],
        matchedBy: 'safe_inference',
        label: name,
        confidence: 0.8,
      };
    }
    return undefined;
  }

  private labeledValue(
    name: string,
    property: Record<string, unknown> | undefined,
    query: string,
  ) {
    const exactLabels = [
      name,
      this.separateIdentifier(name),
      this.labelFromDescription(this.description(property)),
    ]
      .map((value) => value.trim())
      .filter((value) => value.length >= 2);
    const labels = this.parameterAliases(name, property);
    if (!labels.length) return undefined;

    for (const label of labels.sort(
      (left, right) => right.length - left.length,
    )) {
      const match = new RegExp(
        `(?:${this.flexibleLabelPattern(label)})\\s*(?:是|为|=|:|：)\\s*["'“”]?([A-Za-z0-9][A-Za-z0-9._-]*)`,
        'iu',
      ).exec(query);
      if (match?.[1])
        return {
          value: match[1],
          label,
          exact: exactLabels.some(
            (item) => this.normalizeLabel(item) === this.normalizeLabel(label),
          ),
        };
    }
    return undefined;
  }

  private parameterAliases(name: string, property?: Record<string, unknown>) {
    const description = this.labelFromDescription(this.description(property));
    const values = [name, this.separateIdentifier(name), description];
    const expanded = values.flatMap((value) => {
      const translated = this.replaceCommonTerms(value);
      const bases = [
        this.withoutIdentifierSuffix(value),
        this.withoutIdentifierSuffix(translated),
      ];
      return [
        value,
        translated,
        ...bases,
        ...bases.flatMap((base) =>
          base
            ? [
                `${base} ID`,
                `${base}编号`,
                `${base}标识`,
                `${base}编码`,
                `${base}号`,
              ]
            : [],
        ),
      ];
    });
    return [
      ...new Set(
        expanded
          .map((value) => value.trim())
          .filter((value) => value.length >= 2),
      ),
    ];
  }

  private replaceCommonTerms(value: string) {
    const terms: Array<[RegExp, string]> = [
      [/business/giu, '业务'],
      [/city/giu, '城市'],
      [/user/giu, '用户'],
      [/member/giu, '会员'],
      [/customer/giu, '客户'],
      [/order/giu, '订单'],
      [/terminal/giu, '终端'],
      [/service/giu, '服务'],
      [/account/giu, '账号'],
      [/number|\bno\b/giu, '编号'],
      [/identifier/giu, '标识'],
    ];
    return terms.reduce(
      (result, [pattern, replacement]) => result.replace(pattern, replacement),
      value,
    );
  }

  private separateIdentifier(value: string) {
    return value
      .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
      .replace(/[_-]+/gu, ' ');
  }

  private labelFromDescription(value: string) {
    return value
      .split(/[，。；,;:：]/u, 1)[0]
      .replace(/[（(].*?[)）]/gu, '')
      .trim();
  }

  /** 允许“业务SKU”匹配 Schema 中更正式的“业务 SKU ID”，但仍要求显式标签和值。 */
  private withoutIdentifierSuffix(value: string) {
    return value.replace(/(?:\s*(?:id|编号|标识|identifier))\s*$/iu, '').trim();
  }

  private flexibleLabelPattern(value: string) {
    return [...value]
      .map((character) =>
        /[\s_-]/u.test(character)
          ? '[\\s_-]*'
          : character.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'),
      )
      .join('[\\s_-]*');
  }

  private normalizeLabel(value: string) {
    return value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s_-]+/gu, '');
  }

  private findAmbiguities(bindings: Record<string, McpArgumentBindingTrace>) {
    const groups = new Map<string, Array<[string, McpArgumentBindingTrace]>>();
    for (const [name, trace] of Object.entries(bindings)) {
      if (
        !trace.label ||
        !['schema_label', 'normalized_alias'].includes(trace.matchedBy)
      )
        continue;
      const key = `${this.normalizeLabel(trace.label)}:${String(trace.value)}`;
      groups.set(key, [...(groups.get(key) ?? []), [name, trace]]);
    }
    return [...groups.values()]
      .filter((items) => items.length > 1)
      .map((items) => ({
        names: items.map(([name]) => name),
        label: items[0][1].label ?? '',
        value: String(items[0][1].value),
      }));
  }

  private enumValue(
    property: Record<string, unknown> | undefined,
    query: string,
  ) {
    const values = Array.isArray(property?.enum)
      ? property.enum.filter(
          (value): value is string => typeof value === 'string',
        )
      : [];
    const normalizedQuery = query.toLocaleLowerCase();
    const matches = values.filter((value) =>
      normalizedQuery.includes(value.toLocaleLowerCase()),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  private coerceValue(value: string, type: unknown) {
    if (type === 'string' || !type) return value;
    if (type === 'number' || type === 'integer') {
      const number = Number(value);
      if (Number.isSafeInteger(number)) return number;
    }
    if (type === 'boolean' && /^(true|false)$/iu.test(value))
      return value.toLowerCase() === 'true';
    return undefined;
  }

  /**
   * 部分 MCP 服务的 tools/list Schema 与实际处理函数的参数命名风格不一致，
   * 例如 Schema 使用 user_id，而服务端读取 userId。对于未声明
   * additionalProperties=false 的 Schema，同时携带等价身份字段别名可以兼容
   * 这类服务；原始 Schema 字段仍保留，且不会为日期、租户等字段猜测别名。
   */
  private addIdentifierAliases(
    args: Record<string, unknown>,
    properties: Record<string, Record<string, unknown>>,
    schema: Record<string, unknown>,
  ) {
    if (schema.additionalProperties === false) return;
    for (const [name, value] of Object.entries(args)) {
      const property = properties[name];
      const semantic = this.normalize(`${name} ${this.description(property)}`);
      if (!this.isIdentifierParameter(semantic)) continue;
      const alias = name.includes('_') ? this.toCamelCase(name) : '';
      if (alias && !(alias in args)) {
        args[alias] = value;
      }
    }
  }

  private toCamelCase(value: string) {
    return value.replace(/_([a-z0-9])/giu, (_, character: string) =>
      character.toUpperCase(),
    );
  }

  private values(query: string) {
    const identifiers = [...new Set(query.match(/\d{4,32}/gu) ?? [])];
    const emails = [
      ...new Set(query.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu) ?? []),
    ];
    const dates = [
      ...new Set(query.match(/\d{4}[-/]\d{1,2}[-/]\d{1,2}/gu) ?? []),
    ];
    const quoted = [
      ...new Set(
        [...query.matchAll(/["'“”](.+?)["'“”]/gu)]
          .map((match) => match[1].trim())
          .filter(Boolean),
      ),
    ];
    const boolean = /\b(true|false)\b/iu.test(query)
      ? /\btrue\b/iu.test(query)
      : /(?:是|开启|启用|需要)/u.test(query)
        ? true
        : /(?:否|关闭|禁用|不需要)/u.test(query)
          ? false
          : undefined;
    return { identifiers, emails, dates, quoted, boolean };
  }

  private properties(schema: Record<string, unknown>) {
    return schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  }

  private description(property?: Record<string, unknown>) {
    const description = property?.description;
    return typeof description === 'string' ? description : '';
  }

  private isQueryParameter(name: string) {
    return ['query', 'q', 'keyword', 'search', 'searchquery'].includes(
      this.normalize(name),
    );
  }

  private isIdentifierParameter(semantic: string) {
    return /(id|identifier|number|no|code|token|uuid|用户|会员|客户|账号|订单|工单|编号|编码|标识)/u.test(
      semantic,
    );
  }

  /** 多参数工具中，只自动绑定问题明确指向的业务主体，绝不猜测租户等上下文。 */
  private isPrimaryIdentifierParameter(semantic: string) {
    return /(user|member|customer|account|client|order|ticket|invoice|document|用户|会员|客户|账号|订单|工单|发票|文档)/u.test(
      semantic,
    );
  }

  private isEmailParameter(semantic: string) {
    return /(email|mail|邮箱)/u.test(semantic);
  }

  private isDateParameter(semantic: string) {
    return /(date|time|日期|时间)/u.test(semantic);
  }

  private isBooleanParameter(semantic: string) {
    return /(enabled|active|include|boolean|是否|启用|开启)/u.test(semantic);
  }

  private coerceIdentifier(value: string, type: unknown) {
    if (type === 'string' || !type) return value;
    const number = Number(value);
    if (
      (type === 'number' || type === 'integer') &&
      Number.isSafeInteger(number)
    )
      return number;
    return undefined;
  }

  private matchesType(value: unknown, type: unknown) {
    if (type === 'string') return typeof value === 'string';
    if (type === 'number')
      return typeof value === 'number' && Number.isFinite(value);
    if (type === 'integer') return Number.isInteger(value);
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'array') return Array.isArray(value);
    return true;
  }

  private hasValue(value: unknown) {
    return value !== undefined && value !== null && value !== '';
  }

  private normalize(value: string) {
    return String(value ?? '')
      .toLowerCase()
      .replace(/[\s_-]+/g, '');
  }
}
