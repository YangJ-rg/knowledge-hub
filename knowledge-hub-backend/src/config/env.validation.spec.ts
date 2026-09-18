import { validateEnv } from './env.validation';

describe('validateEnv Elasticsearch authentication', () => {
  it('requires credentials when Elasticsearch is enabled', () => {
    expect(() =>
      validateEnv({
        ELASTICSEARCH_ENABLED: 'true',
        ELASTICSEARCH_USERNAME: 'elastic',
      }),
    ).toThrow('Elasticsearch is enabled: set ELASTICSEARCH_PASSWORD');
  });

  it('accepts authenticated Elasticsearch configuration', () => {
    expect(
      validateEnv({
        ELASTICSEARCH_ENABLED: 'true',
        ELASTICSEARCH_USERNAME: 'elastic',
        ELASTICSEARCH_PASSWORD: 'test-password',
      }),
    ).toEqual(
      expect.objectContaining({
        ELASTICSEARCH_USERNAME: 'elastic',
      }),
    );
  });

  it('does not require credentials when Elasticsearch is disabled', () => {
    expect(() => validateEnv({ ELASTICSEARCH_ENABLED: 'false' })).not.toThrow();
  });

  it('requires an API key when Mem0 is enabled', () => {
    expect(() => validateEnv({ MEM0_ENABLED: 'true' })).toThrow(
      'Mem0 integration is enabled: set MEM0_API_KEY',
    );
  });

  it('accepts the self-hosted Mem0 configuration', () => {
    expect(
      validateEnv({
        MEM0_ENABLED: 'true',
        MEM0_API_KEY: 'test-key',
        MEM0_BASE_URL: 'http://localhost:8888',
        ELASTICSEARCH_ENABLED: 'false',
      }),
    ).toEqual(expect.objectContaining({ MEM0_ENABLED: 'true' }));
  });
});
