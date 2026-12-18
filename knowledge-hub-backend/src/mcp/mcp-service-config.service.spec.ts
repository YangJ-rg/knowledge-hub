import { QueryFailedError } from 'typeorm';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpController } from './mcp.controller';

describe('MCP service deletion', () => {
  const setup = () => {
    const repository = {
      delete: jest.fn(),
      query: jest.fn(),
    };
    const service = new McpServiceConfigService(
      repository as never,
      {} as never,
      {} as never,
      { get: jest.fn() } as never,
    );
    jest.spyOn(service, 'assertAccessible').mockResolvedValue({} as never);
    const close = jest.fn();
    const controller = new McpController(
      service,
      { close } as never,
      {} as never,
    );
    const remove = () => controller.remove('service', { id: 'owner' } as never);
    return { repository, close, remove };
  };

  it('explains bindings without disconnecting the service, then allows retry after unbinding', async () => {
    const { repository, close, remove } = setup();
    const cause = Object.assign(new Error(), {
      code: '23503',
      constraint: 'kh_published_mcp_tool_source_service_id_fkey',
    });
    repository.delete
      .mockRejectedValueOnce(new QueryFailedError('', [], cause))
      .mockResolvedValueOnce({ affected: 1 });
    repository.query.mockResolvedValue([{ name: '示例应用' }]);
    await expect(remove()).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'MCP_SERVICE_IN_USE',
        message: expect.stringContaining('示例应用'),
      },
    });
    expect(repository.query).toHaveBeenCalledWith(
      expect.stringContaining('a.owner_user_id = $2'),
      ['service', 'owner'],
    );
    expect(close).not.toHaveBeenCalled();
    await expect(remove()).resolves.toEqual({ id: 'service', deleted: true });
    expect(close).toHaveBeenCalledWith('service');
  });

  it('preserves 404 and unexpected database errors', async () => {
    const { repository, close, remove } = setup();
    repository.delete
      .mockResolvedValueOnce({ affected: 0 })
      .mockRejectedValueOnce(new Error('offline'));
    await expect(remove()).rejects.toMatchObject({ status: 404 });
    await expect(remove()).rejects.toThrow('offline');
    expect(close).not.toHaveBeenCalled();
  });
});
