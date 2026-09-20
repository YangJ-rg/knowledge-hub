import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { McpPendingCallService } from './mcp-pending-call.service';
import type { McpPendingCallEntity } from './entities/mcp-pending-call.entity';

describe('McpPendingCallService', () => {
  const schema = {
    type: 'object',
    properties: { userId: { type: 'string', description: '用户 ID' } },
    required: ['userId'],
    additionalProperties: false,
  };

  function row(overrides: Partial<McpPendingCallEntity> = {}) {
    return {
      id: 'request-1',
      sessionId: 'session-1',
      userId: 'user-1',
      serviceId: '11111111-1111-1111-1111-111111111111',
      serviceSlug: 'member',
      toolName: 'getBalance',
      originalQuery: '余额是多少',
      toolSchema: schema,
      schemaFingerprint: '',
      boundArguments: {},
      bindingReport: {},
      status: 'pending' as const,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      ...overrides,
    } as McpPendingCallEntity;
  }

  function setup(overrides: Partial<ReturnType<typeof dependencies>> = {}) {
    const deps = { ...dependencies(), ...overrides };
    const service = new McpPendingCallService(
      deps.repo as never,
      deps.configs as never,
      deps.client as never,
      deps.answerGeneration as never,
      deps.security as never,
    );
    return { service, ...deps };
  }

  function dependencies() {
    return {
      repo: {
        findOne: jest.fn(),
        find: jest.fn().mockResolvedValue([]),
        create: jest.fn((value) => value),
        save: jest.fn(async (value) => value),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      },
      configs: {
        assertAccessible: jest.fn().mockResolvedValue({
          enabled: true,
          trusted: true,
          agentEnabled: true,
          agentAllowedTools: ['getBalance'],
          agentToolPolicies: { getBalance: { riskLevel: 'read_only' } },
        }),
        findEntity: jest.fn().mockResolvedValue({
          enabled: true,
          trusted: true,
          agentEnabled: true,
          agentAllowedTools: ['getBalance'],
          agentToolPolicies: { getBalance: { riskLevel: 'read_only' } },
        }),
      },
      client: {
        listTools: jest
          .fn()
          .mockResolvedValue([{ name: 'getBalance', inputSchema: schema }]),
        callToolValidated: jest.fn().mockResolvedValue({ balance: 88n }),
      },
      answerGeneration: {
        generateGeneral: jest.fn().mockResolvedValue('该用户余额为 88 元。'),
      },
      security: {
        sanitizeUntrustedToolOutput: jest.fn((value) => ({
          content: JSON.stringify(value, (_key, item) =>
            typeof item === 'bigint' ? item.toString() : item,
          ),
          discarded: false,
          truncated: false,
          inspection: { signals: [] },
        })),
      },
    };
  }

  it('claims the request atomically, safely serializes the result and generates an answer', async () => {
    const { service, repo, client } = setup();
    const pending = row();
    pending.schemaFingerprint = service.fingerprint(schema);
    repo.findOne.mockResolvedValue(pending);

    const result = await service.confirm('request-1', 'user-1', {
      userId: '10001',
    });

    expect(repo.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'request-1', userId: 'user-1' }),
      { status: 'executing', errorMessage: null },
    );
    expect(client.callToolValidated).toHaveBeenCalledTimes(1);
    expect(pending.resultPreview).toBe('{"balance":"88"}');
    expect(result.answer).toBe('该用户余额为 88 元。');
  });

  it('reuses an equivalent active input request instead of creating another form', async () => {
    const { service, repo } = setup();
    const existing = row({
      schemaFingerprint: service.fingerprint(schema),
      boundArguments: { userId: '' },
      bindingReport: { __sourcePendingQuestionId: 'question-1' },
    });
    repo.find.mockResolvedValue([existing]);

    const result = await service.create({
      sessionId: 'session-1',
      sourceMessageId: 'question-1',
      userId: 'user-1',
      serviceId: existing.serviceId,
      serviceSlug: 'member',
      toolName: 'getBalance',
      originalQuery: '余额是多少',
      schema,
      arguments: { userId: '' },
      bindings: {},
      missing: [{ name: 'userId' }],
    });

    expect(result.requestId).toBe('request-1');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('creates a separate input request for a later question with the same tool arguments', async () => {
    const { service, repo } = setup();
    const existing = row({
      schemaFingerprint: service.fingerprint(schema),
      boundArguments: { userId: '' },
      bindingReport: { __sourcePendingQuestionId: 'question-1' },
    });
    repo.find.mockResolvedValue([existing]);

    await service.create({
      sessionId: 'session-1',
      sourceMessageId: 'question-2',
      userId: 'user-1',
      serviceId: existing.serviceId,
      serviceSlug: 'member',
      toolName: 'getBalance',
      originalQuery: '余额是多少',
      schema,
      arguments: { userId: '' },
      bindings: {},
      missing: [{ name: 'userId' }],
    });

    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        bindingReport: { __sourcePendingQuestionId: 'question-2' },
      }),
    );
  });

  it('returns only the newest equivalent request from existing duplicate rows', async () => {
    const { service, repo } = setup();
    const older = row({ id: 'request-old', createdAt: new Date(1) });
    const newest = row({ id: 'request-new', createdAt: new Date(2) });
    repo.find.mockResolvedValue([newest, older]);

    const result = await service.list('user-1', 'session-1');

    expect(result).toHaveLength(1);
    expect(result[0].requestId).toBe('request-new');
  });

  it('does not execute a second call when another request already claimed it', async () => {
    const { service, repo, client } = setup();
    const pending = row();
    pending.schemaFingerprint = service.fingerprint(schema);
    repo.findOne
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(row({ status: 'executing' }));
    repo.update.mockResolvedValue({ affected: 0 });

    await expect(
      service.confirm('request-1', 'user-1', { userId: '10001' }),
    ).rejects.toThrow('正在执行');
    expect(client.callToolValidated).not.toHaveBeenCalled();
  });

  it('returns a completed request without executing the tool again', async () => {
    const { service, repo, client } = setup();
    repo.findOne.mockResolvedValue(
      row({
        status: 'completed',
        resultPreview: '{"balance":88}',
        answerPreview: '余额为 88 元。',
      }),
    );

    const result = await service.confirm('request-1', 'user-1', {});
    expect(result.result).toEqual({ balance: 88 });
    expect(client.callToolValidated).not.toHaveBeenCalled();
  });

  it('rejects an expired or foreign request', async () => {
    const { service, repo } = setup();
    repo.findOne.mockResolvedValueOnce(row({ userId: 'someone-else' }));
    await expect(
      service.confirm('request-1', 'user-1', {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    repo.findOne.mockResolvedValueOnce(
      row({ expiresAt: new Date(Date.now() - 1) }),
    );
    await expect(
      service.confirm('request-1', 'user-1', {}),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a changed schema before claiming the request', async () => {
    const { service, repo, client } = setup();
    repo.findOne.mockResolvedValue(row({ schemaFingerprint: 'old' }));
    await expect(service.confirm('request-1', 'user-1', {})).rejects.toThrow(
      'Schema 已变化',
    );
    expect(client.callToolValidated).not.toHaveBeenCalled();
  });
});
