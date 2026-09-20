import { CodeEvidenceOperatorService } from './code-evidence-operator.service';

describe('CodeEvidenceOperatorService', () => {
  it('为计数问题生成确定性答案', () => {
    const service = new CodeEvidenceOperatorService();
    const answer = service.deterministicAnswer('outAppPhone 有几处？', [], {
      terms: ['outappphone'],
      scannedSymbols: 10,
      matchedSymbols: 3,
      returnedSymbols: 3,
      matchedPaths: [],
      intentAnchors: [],
      intentCoverage: 0,
      topCandidates: [],
      repositoryCandidates: [],
      repositoryAmbiguous: false,
      countQuery: true,
      identifiers: ['outAppPhone'],
      exactOccurrenceCount: 5,
      exactFileCount: 2,
      exactSymbolCount: 3,
      exactMatchPaths: ['src/a.ts', 'src/b.vue'],
    });

    expect(answer).toContain('共涉及 5 处');
    expect(answer).toContain('2 个文件');
  });

  it('没有显式代码标识符时也按全量证据符号生成接入数量', () => {
    const service = new CodeEvidenceOperatorService();
    const answer = service.deterministicAnswer(
      '精选C端页面有几处拨打客服电话的接入？',
      [
        { qualifiedName: 'CallKefu.handleClick' },
        { qualifiedName: 'CustomerService.open' },
      ] as never,
      {
        terms: ['callkefu', 'phone'],
        scannedSymbols: 20,
        matchedSymbols: 2,
        returnedSymbols: 2,
        matchedPaths: ['src/a.vue', 'src/b.ts'],
        intentAnchors: ['精选/C端', '电话/拨号'],
        intentCoverage: 1,
        topCandidates: [],
        repositoryCandidates: [],
        repositoryAmbiguous: false,
        countQuery: true,
        identifiers: [],
        exactOccurrenceCount: 0,
        exactFileCount: 0,
        exactSymbolCount: 0,
        exactMatchPaths: [],
      },
    );

    expect(answer).toContain('2 个相关索引符号');
    expect(answer).toContain('2 个文件');
  });
});
