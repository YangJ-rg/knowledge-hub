import { AgentSecurityController } from './agent-security.controller';
import type { AuthenticatedUser } from '../common/security/auth.types';

it('keeps request, session and Beijing day filters scoped to the user', async () => {
  const { find, createQueryBuilder, aggregate } = setup();
  const api = new AgentSecurityController({
    find,
    createQueryBuilder,
  } as never);
  const id = '10000000-0000-4000-8000-000000000000';
  const user = { id: 'me' } as AuthenticatedUser;
  await api.list('2', '10', 'hello', 'failed', user, id, 'chat', '2026-12-18');
  const options = find.mock.calls[0][1];
  expect(aggregate.setFindOptions).toHaveBeenCalledWith({
    where: options.where,
  });
  expect(options.skip).toBe(10);
  expect(options.where).toHaveLength(1);
  expect(options.where[0]).toMatchObject({
    userId: 'me',
    id,
    sessionId: 'chat',
    status: 'failed',
  });
  expect(options.where[0].createdAt.objectLiteralParameters).toEqual({
    start: new Date('2026-12-17T16:00:00Z'),
    end: new Date('2026-12-18T16:00:00Z'),
  });
  await expect(
    api.list('1', '10', '', '', user, '', '', '2026-02-30'),
  ).rejects.toThrow();
  expect((await api.list('1', '10', '', '', user, 'bad-id')).total).toBe(0);
  expect(find).toHaveBeenCalledTimes(1);
});

it('restricts log detail to its owner and omits large fields from list', async () => {
  const findOneBy = jest.fn().mockResolvedValue(null);
  const { find, createQueryBuilder } = setup();
  const api = new AgentSecurityController({
    findOneBy,
    find,
    createQueryBuilder,
  } as never);
  const user = { id: 'me' } as AuthenticatedUser;
  await expect(api.detail('id', user)).rejects.toThrow();
  expect(findOneBy.mock.calls[0][1]).toEqual({ id: 'id', userId: 'me' });
  await api.list(undefined, undefined, undefined, undefined, user);
  expect(find.mock.calls[0][1].select).not.toContain('metadata');
});

function setup() {
  const aggregate = {
    setFindOptions: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    getRawOne: jest.fn().mockResolvedValue({ total: '0', timed: '0' }),
  };
  return {
    find: jest.fn().mockResolvedValue([]),
    createQueryBuilder: () => aggregate,
    aggregate,
  };
}

it('uses all matched samples, excluding missing times from each denominator', async () => {
  const db = setup();
  const api = new AgentSecurityController(db as never);
  db.aggregate.getRawOne.mockResolvedValueOnce({
    total: '25',
    count: '22',
    timed: '20',
    fast: '19',
    first_count: '18',
    first_p95: 0,
    p95: 10000,
  });
  const result = await api.list('2', '10');
  expect(result.total).toBe(25);
  expect(result.summary).toEqual({
    count: 22,
    timedCount: 20,
    firstTextCount: 18,
    firstTextP95Ms: 0,
    p95Ms: 10000,
    within10s: 0.95,
  });
  expect((await api.list()).summary).toMatchObject({
    count: 0,
    p95Ms: null,
    firstTextP95Ms: null,
    within10s: null,
  });
});

it('filters slow completed streams before pagination and scopes both queries to the owner', async () => {
  const db = setup();
  const api = new AgentSecurityController(db as never);
  await api.list(
    '2',
    '10',
    'demo',
    '',
    { id: 'me' } as AuthenticatedUser,
    '',
    'chat',
    '',
    'true',
  );
  const options = db.find.mock.calls[0][1];
  expect(options.where[0]).toMatchObject({
    userId: 'me',
    sessionId: 'chat',
    requestType: 'sse_ask',
    status: 'completed',
  });
  expect(options.where[0].latencyMs.type).toBe('moreThan');
  expect(options.where[0].latencyMs.value).toBe(10000);
  expect(options.order).toEqual({
    latencyMs: 'DESC',
    createdAt: 'DESC',
    id: 'DESC',
  });
  expect(options.skip).toBe(10);
  expect(db.aggregate.setFindOptions).toHaveBeenCalledWith({
    where: options.where,
  });
});

it('skips percentile work on unchanged pages and refreshes after a request finishes', async () => {
  const db = setup();
  const api = new AgentSecurityController(db as never);
  const stats = {
    total: '25',
    completed_count: '20',
    latest: '2026-12-18 01:00:00',
  };
  db.aggregate.getRawOne.mockResolvedValue(stats);
  const user = { id: 'me' } as AuthenticatedUser;
  const first = await api.list('1', '10', '', '', user);
  expect(first.summaryVersion).toBeTruthy();
  db.aggregate.addSelect.mockClear();
  const page = () =>
    api.list('2', '10', '', '', user, '', '', '', '', first.summaryVersion);
  expect((await page()).summary).toBeNull();
  expect(JSON.stringify(db.aggregate.addSelect.mock.calls)).not.toContain(
    'percentile_disc',
  );
  db.aggregate.getRawOne.mockResolvedValue({
    ...stats,
    completed_count: '21',
    timed: '21',
    fast: '20',
  });
  expect((await page()).summary?.timedCount).toBe(21);
  expect(db.find).toHaveBeenCalledTimes(3);
});
