import { ConfigService } from '@nestjs/config';
import { CodeDirectAnswerService } from './code-direct-answer.service';

describe('CodeDirectAnswerService', () => {
  it('未显式开启时不会启动 Codex CLI', async () => {
    const service = new CodeDirectAnswerService(
      new ConfigService({ CODE_DIRECT_ANSWER_ENABLED: 'false' }),
    );

    expect(service.isEnabled).toBe(false);
    await expect(
      service.answer('订单按钮做什么？', { status: 'ready' } as never),
    ).rejects.toThrow('直接 Codex 项目问答未启用');
  });

  it('缓存键包含代码库版本，且同版本相同问题可命中缓存', () => {
    const service = new CodeDirectAnswerService(
      new ConfigService({
        CODE_DIRECT_ANSWER_ENABLED: 'true',
        CODEX_CACHE_TTL_MS: '300000',
      }),
    );
    const repository = {
      id: 'repo-1',
      sourceRevision: 7,
      commitSha: 'abc',
    } as never;
    const answer = {
      answer: '已找到实现',
      model: 'test-model',
      provider: 'codex-cli',
    } as const;

    const cacheKey = (
      service as never as {
        cacheKey: (query: string, repository: unknown) => string;
      }
    ).cacheKey('  OutAppPhone  有几处 ', repository);
    (
      service as never as { setCached: (key: string, value: unknown) => void }
    ).setCached(cacheKey, answer);

    expect(
      (service as never as { getCached: (key: string) => unknown }).getCached(
        cacheKey,
      ),
    ).toEqual(answer);
    expect(cacheKey).toContain('repo-1:7:abc:outappphone 有几处');
  });
});
