import { LANGFUSE_CONFIG_NAMESPACE } from '../config/langfuse.config';
import { LangfuseService } from './langfuse.service';

describe('LangfuseService', () => {
  const createService = (overrides: Record<string, unknown> = {}) =>
    new LangfuseService({
      get: jest.fn((namespace: string) =>
        namespace === LANGFUSE_CONFIG_NAMESPACE
          ? {
              enabled: false,
              baseUrl: 'http://localhost:3001',
              environment: 'test',
              release: 'test',
              flushAt: 1,
              flushIntervalSeconds: 1,
              timeoutSeconds: 1,
              maskInputs: true,
              contentCapture: 'redacted',
              hashUserIds: true,
              mediaUploadEnabled: false,
              ...overrides,
            }
          : undefined,
      ),
    } as never);

  it('pseudonymizes user ids deterministically', () => {
    const service = createService();
    expect(service.toTraceUserId('user-123')).toMatch(/^user_[a-f0-9]{24}$/);
    expect(service.toTraceUserId('user-123')).toBe(
      service.toTraceUserId('user-123'),
    );
    expect(service.toTraceUserId()).toBeUndefined();
  });

  it('redacts credentials, pii and memory context', () => {
    const service = createService() as unknown as {
      maskSensitiveData: (input: unknown) => unknown;
    };
    expect(
      service.maskSensitiveData({
        query: '联系 test@example.com 或 13812345678',
        apiKey: 'secret-value',
        memoryContext: '用户住在上海',
      }),
    ).toEqual({
      query: '联系 [Masked email] 或 [Masked phone]',
      apiKey: '[Masked]',
      memoryContext: '[Sensitive context omitted]',
    });
  });
});
