import { McpArgumentBinderService } from './mcp-argument-binder.service';

describe('McpArgumentBinderService', () => {
  const service = new McpArgumentBinderService();

  it('binds a unique identifier to any schema-declared identifier parameter', () => {
    const result = service.bind(
      '查询客户号 69531891632144 的当前状态',
      {},
      {
        type: 'object',
        properties: {
          customerNo: { type: 'string', description: '客户编号' },
        },
        required: ['customerNo'],
      },
    );

    expect(result).toEqual(
      expect.objectContaining({
        arguments: { customerNo: '69531891632144' },
        missing: [],
      }),
    );
  });

  it('does not invent an ambiguous required field', () => {
    const result = service.bind(
      '查询订单 20240001',
      {},
      {
        type: 'object',
        properties: {
          orderNo: { type: 'string', description: '订单编号' },
          tenantId: { type: 'string', description: '租户标识' },
        },
        required: ['orderNo', 'tenantId'],
      },
    );

    expect(result.arguments).toEqual({ orderNo: '20240001' });
    expect(result.missing).toEqual([
      { name: 'tenantId', description: '租户标识' },
    ]);
  });

  it('adds a camelCase identifier alias when an MCP schema allows extension fields', () => {
    const result = service.bind(
      '69531891632144 这个用户的储值余额有多少？',
      {},
      {
        type: 'object',
        properties: {
          user_id: { type: 'string', description: '用户ID' },
        },
        required: ['user_id'],
      },
    );

    expect(result).toEqual(
      expect.objectContaining({
        arguments: {
          user_id: '69531891632144',
          userId: '69531891632144',
        },
        missing: [],
        invalid: [],
      }),
    );
  });

  it('does not add aliases when an MCP schema explicitly forbids extra fields', () => {
    const result = service.bind(
      '69531891632144 这个用户的储值余额有多少？',
      {},
      {
        type: 'object',
        properties: {
          user_id: { type: 'string', description: '用户ID' },
        },
        required: ['user_id'],
        additionalProperties: false,
      },
    );

    expect(result.arguments).toEqual({ user_id: '69531891632144' });
  });

  it('repairs a required snake_case field when properties declares camelCase', () => {
    const result = service.bind(
      '用户ID是69531891632144',
      {},
      {
        type: 'object',
        required: ['user_id'],
        properties: { userId: { type: 'string', description: '用户ID' } },
      },
    );
    expect(result.arguments).toEqual({
      user_id: '69531891632144',
      userId: '69531891632144',
    });
  });

  it('binds explicit labels and a unique enum value for a multi-parameter tool', () => {
    const result = service.bind(
      '我需要生成一个服务推荐链接，其中业务SKU ID是3412547764496171230，端是58app的服务链接，城市ID是2',
      {},
      {
        type: 'object',
        properties: {
          cityId: { type: 'string', description: '城市ID' },
          terminalCode: {
            type: 'string',
            description: '使用端',
            enum: ['mweb', '58app', 'wechatapp'],
          },
          businessSkuId: { type: 'string', description: '业务 SKU ID' },
        },
        required: ['cityId', 'businessSkuId', 'terminalCode'],
      },
    );

    expect(result).toEqual(
      expect.objectContaining({
        arguments: {
          cityId: '2',
          businessSkuId: '3412547764496171230',
          terminalCode: '58app',
        },
        missing: [],
        invalid: [],
      }),
    );
  });

  it('accepts an explicit business SKU label with the trailing ID omitted', () => {
    const result = service.bind(
      '帮我推荐一个服务链接，城市ID是1，端是58app，业务SKU是3412547764496171230',
      {},
      {
        type: 'object',
        required: ['cityId', 'businessSkuId', 'terminalCode'],
        properties: {
          cityId: { type: 'string', description: '城市ID' },
          terminalCode: {
            type: 'string',
            description: '使用端',
            enum: ['mweb', '58app', 'wechatapp'],
          },
          businessSkuId: { type: 'string', description: '业务 SKU ID' },
        },
      },
    );
    expect(result).toEqual(
      expect.objectContaining({
        arguments: {
          cityId: '1',
          terminalCode: '58app',
          businessSkuId: '3412547764496171230',
        },
        missing: [],
        invalid: [],
        ambiguous: [],
      }),
    );
    expect(result.bindings.businessSkuId).toMatchObject({
      matchedBy: 'normalized_alias',
      label: '业务 Sku',
      confidence: 0.95,
    });
  });

  it.each([
    ['用户编号是10001', 'userId', '用户 ID', '10001'],
    ['城市编号是2', 'cityId', '城市 ID', '2'],
    ['订单号是20240001', 'orderNo', '订单编号', '20240001'],
    ['会员标识是90001', 'memberId', '会员 ID', '90001'],
  ])(
    'binds normalized domain aliases: %s',
    (query, name, description, value) => {
      const result = service.bind(
        query,
        {},
        {
          type: 'object',
          required: [name],
          properties: { [name]: { type: 'string', description } },
        },
      );
      expect(result.arguments[name]).toBe(value);
      expect(result.missing).toEqual([]);
    },
  );
});
