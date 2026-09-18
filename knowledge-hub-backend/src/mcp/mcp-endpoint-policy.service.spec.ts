import { McpEndpointPolicyService } from './mcp-endpoint-policy.service';

describe('McpEndpointPolicyService', () => {
  const create = (allowlist: string[] = []) =>
    new McpEndpointPolicyService({
      get: jest.fn().mockReturnValue(allowlist),
    } as never);

  it('rejects loopback and URL credentials', async () => {
    await expect(
      create().assertAllowed('http://127.0.0.1/mcp'),
    ).rejects.toThrow('回环');
    await expect(
      create().assertAllowed('https://user:pass@example.com/mcp'),
    ).rejects.toThrow('携带凭据');
  });

  it('allows an explicitly allowlisted enterprise host', async () => {
    await expect(
      create(['mcp.internal.example']).assertAllowed(
        'https://mcp.internal.example/api/mcp',
      ),
    ).resolves.toBeUndefined();
  });
});
