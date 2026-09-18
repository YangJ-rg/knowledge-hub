import { AnswerGenerationService } from './answer-generation.service';
import { RETRIEVAL_CONFIG_NAMESPACE } from '../config/retrieval.config';
import { from, lastValueFrom, toArray } from 'rxjs';

describe('AnswerGenerationService', () => {
  const configService = {
    get: jest.fn((namespace: string) =>
      namespace === RETRIEVAL_CONFIG_NAMESPACE
        ? {
            answer: {
              enabled: false,
              apiKey: '',
              baseUrl: undefined,
              model: 'qwen-plus',
              temperature: 0.2,
              maxCitations: 8,
              contextChunkChars: 1000,
              contextTotalChars: 6000,
            },
          }
        : undefined,
    ),
  } as never;

  it('returns evidence-insufficient fallback without calling LLM', async () => {
    const service = new AnswerGenerationService(configService);
    const answer = await service.generate('张三迟到规则是什么？', {
      citations: [],
      contextText: '',
      insufficient: true,
      insufficientReason: '当前检索结果没有可支撑回答的证据片段',
    });

    expect(answer).toContain('当前知识库证据不足');
    const detailed = await service.generateDetailed('问题', {
      citations: [],
      contextText: '',
      insufficient: true,
    });
    expect(detailed.telemetry).toEqual(
      expect.objectContaining({
        fallback: true,
        fallbackReason: 'insufficient_evidence',
      }),
    );
  });

  it('returns extractive fallback when LLM is disabled', async () => {
    const service = new AnswerGenerationService(configService);
    const answer = await service.generate('张三迟到规则是什么？', {
      insufficient: false,
      contextText:
        '[1]\n文档：考勤制度\n证据：迟到超过 30 分钟需要提交补卡说明。',
      citations: [
        {
          index: 1,
          documentId: 'doc-1',
          documentTitle: '考勤制度',
          chunkId: 'chunk-1',
          content: '迟到超过 30 分钟需要提交补卡说明。',
        },
      ],
    });

    expect(answer).toContain('根据当前知识库证据');
    expect(answer).toContain('[1]');
  });

  it('streams extractive fallback when LLM is disabled', async () => {
    const service = new AnswerGenerationService(configService);
    const chunks = await lastValueFrom(
      from(
        service.generateStream('张三迟到规则是什么？', {
          insufficient: false,
          contextText:
            '[1]\n文档：考勤制度\n证据：迟到超过 30 分钟需要提交补卡说明。',
          citations: [
            {
              index: 1,
              documentId: 'doc-1',
              documentTitle: '考勤制度',
              chunkId: 'chunk-1',
              content: '迟到超过 30 分钟需要提交补卡说明。',
            },
          ],
        }),
      ).pipe(toArray()),
    );

    expect(chunks.map((chunk) => chunk.type)).toEqual(['delta', 'final']);
    expect(chunks.at(-1)?.text).toContain('[1]');
    expect(chunks.at(-1)?.telemetry).toEqual(
      expect.objectContaining({
        fallback: true,
        fallbackReason: 'llm_disabled',
      }),
    );
  });

  it('does not attach citations to an LLM refusal', async () => {
    const enabledConfig = {
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              answer: {
                enabled: true,
                apiKey: 'test-key',
                baseUrl: 'https://example.invalid/v1',
                model: 'qwen-plus',
                temperature: 0.2,
                maxCitations: 8,
                contextChunkChars: 1000,
                contextTotalChars: 6000,
              },
            }
          : undefined,
      ),
    } as never;
    const service = new AnswerGenerationService(enabledConfig);
    const llm = (service as unknown as { llm: { invoke: jest.Mock } }).llm;
    llm.invoke = jest.fn().mockResolvedValue({
      content: '当前知识库证据不足。\n\n参考：[1] [2]',
      usage_metadata: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      response_metadata: { finish_reason: 'stop' },
    });

    const result = await service.generateDetailed('问题', {
      insufficient: false,
      contextText: '[1] 无关证据',
      citations: [
        {
          index: 1,
          documentId: 'doc-1',
          documentTitle: '无关文档',
          chunkId: 'chunk-1',
          content: '无关证据',
        },
      ],
    });

    expect(result.text).toBe('当前知识库证据不足。');
  });
});
