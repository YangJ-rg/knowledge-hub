import { ConfigService } from '@nestjs/config';
import { CodeRepositoryAnalyzerService } from './code-repository-analyzer.service';
import { CodeStaticParserService } from './code-static-parser.service';

describe('CodeRepositoryAnalyzerService', () => {
  it('默认 static 模式委托给本地解析器，不创建模型请求', async () => {
    const parse = jest.fn().mockReturnValue([
      {
        relativePath: 'src/order.ts',
        language: 'typescript',
        symbolKind: 'function',
        name: 'submitOrder',
        qualifiedName: 'submitOrder',
        startLine: 1,
        endLine: 1,
        signature: 'function submitOrder()',
        content: 'function submitOrder() {}',
        imports: [],
      },
    ]);
    const parser = { parse } as unknown as CodeStaticParserService;
    const config = new ConfigService({
      codeAnalyzer: {
        provider: 'static',
        apiKey: '',
        model: 'gpt-5-codex',
        temperature: 0,
        timeoutMs: 30000,
        maxConcurrency: 4,
        maxFileChars: 80000,
        fallbackEnabled: true,
        circuitBreakerFailures: 3,
        circuitBreakerCooldownMs: 60000,
      },
    });
    const service = new CodeRepositoryAnalyzerService(config, parser);

    await expect(
      service.parse('src/order.ts', 'function submitOrder() {}'),
    ).resolves.toHaveLength(1);
    expect(service.usesCodex).toBe(false);
    expect(service.concurrency).toBe(40);
    expect(parse).toHaveBeenCalledWith(
      'src/order.ts',
      'function submitOrder() {}',
    );
  });
});
