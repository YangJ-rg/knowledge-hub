import { PublishedMcpAppController } from './published-mcp-app.controller';
import { PublishedMcpAppService } from './published-mcp-app.service';

describe('Published MCP app deletion', () => {
  const setup = () => {
    const apps = {
      findOne: jest.fn().mockResolvedValue({ id: 'app', ownerUserId: 'owner' }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const unused = {} as never;
    const service = new PublishedMcpAppService(
      apps as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      { get: jest.fn() } as never,
    );
    const controller = new PublishedMcpAppController(service);
    return {
      apps,
      remove: (id = 'owner') => controller.remove('app', { id } as never),
    };
  };

  it('limits the delete statement to the current owner and requested app', async () => {
    const { apps, remove } = setup();
    await expect(remove()).resolves.toEqual({ id: 'app', deleted: true });
    expect(apps.delete).toHaveBeenCalledWith({
      id: 'app',
      ownerUserId: 'owner',
    });
  });

  it('rejects other users and unknown apps before deleting', async () => {
    const { apps, remove } = setup();
    await expect(remove('other')).rejects.toMatchObject({ status: 403 });
    apps.findOne.mockResolvedValueOnce(null);
    await expect(remove()).rejects.toMatchObject({ status: 404 });
    expect(apps.delete).not.toHaveBeenCalled();
  });

  it('reports a concurrent deletion', async () => {
    const { apps, remove } = setup();
    apps.delete.mockResolvedValueOnce({ affected: 0 });
    await expect(remove()).rejects.toMatchObject({ status: 404 });
  });
});
