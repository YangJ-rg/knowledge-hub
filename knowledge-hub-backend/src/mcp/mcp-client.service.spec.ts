import { McpClientService } from './mcp-client.service';

describe('McpClientService', () => {
  function create(result: unknown) {
    const row = {
      id: 'service-1',
      slug: 'crm',
      enabled: true,
      timeoutMs: 5000,
      maxConcurrency: 1,
      allowedTools: ['lookup'],
      blockedTools: [],
    };
    const configs = { findEntity: jest.fn().mockResolvedValue(row) };
    const config = {
      get: jest.fn((key: string) =>
        key === 'mcp.maxConcurrentCalls' ? 2 : true,
      ),
    };
    const audit = {
      create: jest.fn((value) => value),
      save: jest.fn().mockImplementation((value) => Promise.resolve(value)),
    };
    const security = {
      withTimeout: jest.fn((operation) => operation),
      sanitizeUntrustedToolOutput: jest.fn((value) => ({
        content: JSON.stringify(value),
      })),
      redactSecrets: jest.fn((value) => value),
    };
    const service = new McpClientService(
      configs as never,
      config as never,
      audit as never,
      security as never,
      { assertAllowed: jest.fn() } as never,
    );
    (service as any).clients.set('service-1', {
      callTool: jest.fn().mockResolvedValue(result),
      close: jest.fn(),
    });
    return { service, audit };
  }

  it('treats MCP isError results as failed calls', async () => {
    const { service, audit } = create({
      isError: true,
      content: [{ type: 'text', text: '业务查询失败' }],
    });
    await expect(
      service.callTool('service-1', 'lookup', { userId: 'u1' }),
    ).rejects.toThrow('业务查询失败');
    expect(audit.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        errorMessage: '业务查询失败',
      }),
    );
  });

  it('uses a stable fallback when MCP returns an empty error', async () => {
    const { service } = create({
      isError: true,
      content: [{ type: 'text', text: '' }],
    });
    await expect(
      service.callTool('service-1', 'lookup', { userId: 'u1' }),
    ).rejects.toThrow('外部 MCP 工具执行失败，未返回错误详情');
  });

  it('explains when a configured endpoint rejects Streamable HTTP POST', () => {
    const { service } = create({});
    const error = (service as any).connectionError({ code: 405 });
    expect(error.getStatus()).toBe(400);
    expect(error.message).toContain('不接受 POST');
    expect(error.message).toContain('Streamable HTTP MCP 接口地址');
  });

  it('explains endpoint authentication failures', () => {
    const { service } = create({});
    const error = (service as any).connectionError({ code: 401 });
    expect(error.getStatus()).toBe(400);
    expect(error.message).toContain('认证方式和密钥');
  });

  it('does not expose raw transport details for unknown connection errors', () => {
    const { service } = create({});
    const error = (service as any).connectionError(
      new Error('request failed with secret=do-not-expose'),
    );
    expect(error.getStatus()).toBe(502);
    expect(error.message).toBe(
      'MCP 连接或工具发现失败，请检查 Endpoint、网络连接和服务端日志。',
    );
  });
});
