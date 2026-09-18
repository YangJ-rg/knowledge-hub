import { MEM0_CONFIG_NAMESPACE } from '../config/mem0.config';
import { Mem0Service } from './mem0.service';

describe('Mem0Service', () => {
  const createService = (overrides: Record<string, unknown> = {}) => {
    const config = {
      enabled: true,
      baseUrl: 'http://localhost:8888',
      apiKey: 'test-key',
      timeoutMs: 1000,
      topK: 5,
      failOpen: true,
      ...overrides,
    };
    const configService = {
      get: jest.fn((namespace: string) =>
        namespace === MEM0_CONFIG_NAMESPACE ? config : undefined,
      ),
    };
    return new Mem0Service(configService as never);
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('searches the self-hosted bare /search endpoint with user scope', async () => {
    const service = createService();
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          results: [
            {
              id: 'm1',
              memory: '用户喜欢简洁回答',
              score: 0.91,
              user_id: 'u1',
              metadata: { memoryType: 'preference' },
            },
          ],
        }),
    } as Response);

    await expect(service.search('u1', '回答风格', 3)).resolves.toEqual([
      expect.objectContaining({ id: 'm1', memory: '用户喜欢简洁回答' }),
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8888/search',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-api-key': 'test-key' }),
        body: JSON.stringify({ query: '回答风格', user_id: 'u1', limit: 3 }),
      }),
    );
  });

  it('fails open only when configured and rejects non-2xx responses', async () => {
    const service = createService();
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'unavailable',
    } as Response);

    await expect(service.search('u1', '偏好')).rejects.toThrow('503');
  });
});
