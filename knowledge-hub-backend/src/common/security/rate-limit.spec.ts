import { ConfigService } from '@nestjs/config';
import { Logger, type ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RedisService } from '../../redis/redis.service';
import { bucketFor, RateLimiter, RateLimitGuard } from './rate-limit';

const redis = { fixedWindowHit: jest.fn() };
const req = {
  ip: '127.0.0.1',
  route: { path: '/graph/nodes' },
  method: 'GET',
} as Request;
const setHeader = jest.fn();
const warn = jest.fn();
const res = { setHeader } as unknown as Response;
function createLimiter() {
  return new RateLimiter(
    new ConfigService({
      app: {
        security: {
          rateLimitEnabled: true,
          rateLimitWindowMs: 60000,
          rateLimitMax: 3,
          rateLimits: { graph: 1, query: 1, login: 1 },
        },
      },
    }),
    redis as unknown as RedisService,
  );
}

beforeEach(() => {
  warn.mockClear();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(warn);
  redis.fixedWindowHit.mockReset().mockResolvedValue(null);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each([
  ['POST', '/auth/login', 'login'],
  ['POST', '/auth/register', 'login'],
  ['GET', '/documents/categories', 'metadata'],
  ['GET', '/rbac/model-config', 'metadata'],
  ['GET', '/graph/nodes', 'graph'],
  ['GET', '/graph/overview', 'graph'],
  ['GET', '/chat/ask/sse', 'chat'],
  ['GET', '/chat/sessions', 'query'],
  ['POST', '/documents/upload-tasks', 'build'],
  ['GET', '/documents/upload-tasks', 'query'],
  ['PUT', '/documents/:id/publish', 'build'],
  ['POST', '/code/repositories/:id/sync', 'build'],
  ['POST', '/graph/code/sync', 'build'],
  ['POST', '/documents/search', 'query'],
  ['PATCH', '/memories/:id', 'write'],
])('routes %s %s to %s', (method, path, expected) => {
  expect(bucketFor(method, path)).toBe(expected);
});

it('isolates users and groups, returns remaining seconds and resets after expiry', async () => {
  jest.useFakeTimers();
  const limiter = createLimiter();
  expect(await limiter.check(req, res, 'graph', 'one')).toBeUndefined();
  jest.advanceTimersByTime(58200);
  expect(await limiter.check(req, res, 'graph', 'one')).toMatchObject({
    statusCode: 429,
    retryAfter: 2,
  });
  expect(await limiter.check(req, res, 'graph', 'two')).toBeUndefined();
  expect(await limiter.check(req, res, 'query', 'one')).toBeUndefined();
  jest.advanceTimersByTime(1800);
  expect(await limiter.check(req, res, 'graph', 'one')).toBeUndefined();
});

it('applies the IP ceiling independently', async () => {
  const limiter = createLimiter();
  for (let i = 0; i < 3; i++)
    expect(await limiter.check(req, res, 'ip')).toBeUndefined();
  expect(await limiter.check(req, res, 'ip')).toMatchObject({
    statusCode: 429,
    bucket: 'ip',
  });
});

it('uses Redis TTL and logs the route template without query or identity', async () => {
  redis.fixedWindowHit.mockResolvedValue({ count: 2, ttlMs: 5200 });
  const guard = new RateLimitGuard(createLimiter());
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({
        ...req,
        user: { id: 'real-user' },
        query: { userId: 'fake-user' },
      }),
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;
  await expect(guard.canActivate(context)).rejects.toMatchObject({
    status: 429,
  });
  expect(redis.fixedWindowHit).toHaveBeenCalledWith(
    'v2:graph:user:real-user',
    60000,
  );
  expect(setHeader).toHaveBeenCalledWith('Retry-After', '6');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('/graph/nodes'));
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('real-user'));
});
