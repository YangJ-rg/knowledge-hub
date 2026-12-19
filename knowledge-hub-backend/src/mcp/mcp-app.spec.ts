import { AppTickets, appOrigin, modelToolOutput } from './mcp-app';
import { McpClientService } from './mcp-client.service';

const security = { containsSensitiveData: () => false } as never;
const tool = {
  name: 'service_list',
  serviceId: 'one',
  _meta: { ui: { resourceUri: 'ui://demo/list' } },
};
const result = {
  content: [{ type: 'text', text: '一项服务' }],
  structuredContent: { count: 1 },
  _meta: { ui: { resourceUri: 'ui://demo/override' }, token: 'private' },
};
const tickets = new AppTickets('test');

it('isolates app state and accepts only explicit UI resources', () => {
  const card = tickets.issue('a', tool, { city: 2 }, result, security)!;
  expect(tickets.open('a', card)).toMatchObject({
    uri: 'ui://demo/override',
    input: { city: 2 },
    result: { structuredContent: { count: 1 }, _meta: { token: '[REDACTED]' } },
  });
  expect(modelToolOutput(result)).not.toHaveProperty('_meta');
  expect(
    tickets.issue(
      'a',
      { ...tool, _meta: undefined },
      {},
      { content: [] },
      security,
    ),
  ).toBeUndefined();
  expect(
    tickets.issue(
      'a',
      tool,
      {},
      { _meta: { ui: { resourceUri: 'https://example.com' } } },
      security,
    ),
  ).toBeUndefined();
  expect(
    tickets.issue('a', tool, {}, { isError: true }, security),
  ).toBeUndefined();
  expect(() => tickets.open('b', card)).toThrow();
  expect(() => tickets.open('a', { ...card, serviceId: 'two' })).toThrow();
  expect(() => tickets.open('a', { ...card, toolName: 'other' })).toThrow();
});

it('reads only the declared UI and rechecks revocation on replay without executing a tool', async () => {
  const row = {
    id: 'one',
    endpoint: 'https://example.com/mcp',
    enabled: true,
    trusted: true,
    allowedTools: ['service_list'],
    timeoutMs: 3000,
    maxConcurrency: 1,
  };
  const client = new McpClientService(
    { assertAccessible: jest.fn(async () => row) } as never,
    { get: () => true } as never,
    {} as never,
    security,
    {} as never,
  );
  const readResource = jest.fn(async () => ({
    contents: [
      {
        uri: 'ui://demo/list',
        mimeType: 'text/html;profile=mcp-app',
        text: '<p>demo</p>',
      },
    ],
  }));
  (client as any).clients.set('one', { readResource });
  const card = client.appTickets.issue(
    'a',
    { ...tool, appOrigin: appOrigin(row as never) },
    {},
    { content: [] },
    security,
  )!;
  await expect(client.readApp(card, 'a', false)).resolves.toMatchObject({
    html: '<p>demo</p>',
  });
  await client.readApp(card, 'a', false);
  expect(readResource).toHaveBeenCalledTimes(1);
  row.trusted = false;
  await expect(client.readApp(card, 'a', false)).rejects.toMatchObject({
    status: 403,
  });
  row.trusted = true;
  row.endpoint = 'https://different.example/mcp';
  await expect(client.readApp(card, 'a', false)).rejects.toMatchObject({
    status: 403,
  });
  expect(readResource).toHaveBeenCalledTimes(1);
});
