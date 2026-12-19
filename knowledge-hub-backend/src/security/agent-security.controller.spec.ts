import { AgentSecurityController } from './agent-security.controller';
import type { AuthenticatedUser } from '../common/security/auth.types';

it('keeps request, session and Beijing day filters scoped to the user', async () => {
  const findAndCount = jest.fn().mockResolvedValue([[], 0]);
  const api = new AgentSecurityController({ findAndCount } as never);
  const id = '10000000-0000-4000-8000-000000000000';
  const user = { id: 'me' } as AuthenticatedUser;
  await api.list('2', '10', 'hello', 'failed', user, id, 'chat', '2026-12-18');
  const options = findAndCount.mock.calls[0][1];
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
  expect(findAndCount).toHaveBeenCalledTimes(1);
});

it('restricts log detail to its owner and omits large fields from list', async () => {
  const findOneBy = jest.fn().mockResolvedValue(null);
  const findAndCount = jest.fn().mockResolvedValue([[], 0]);
  const api = new AgentSecurityController({ findOneBy, findAndCount } as never);
  const user = { id: 'me' } as AuthenticatedUser;
  await expect(api.detail('id', user)).rejects.toThrow();
  expect(findOneBy.mock.calls[0][1]).toEqual({ id: 'id', userId: 'me' });
  await api.list(undefined, undefined, undefined, undefined, user);
  expect(findAndCount.mock.calls[0][1].select).not.toContain('metadata');
});
