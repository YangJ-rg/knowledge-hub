import { AnswerContextBuilderService } from './answer-context-builder.service';
import { RETRIEVAL_CONFIG_NAMESPACE } from '../config/retrieval.config';
import type { RetrievalResponse } from './types/retrieval.types';

describe('AnswerContextBuilderService', () => {
  const configService = {
    get: jest.fn((namespace: string) =>
      namespace === RETRIEVAL_CONFIG_NAMESPACE
        ? {
            answer: {
              maxCitations: 8,
              contextChunkChars: 1000,
              contextTotalChars: 6000,
            },
          }
        : undefined,
    ),
  } as never;

  it('keeps relevant candidates and assigns stable citation indexes', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build(
      {
        query: '张三考勤规则',
        mode: 'auto',
        plan: 'hybridOnly',
        pipeline: {
          vectorHits: 2,
          bm25Hits: 0,
          graphHits: 0,
          rrfCandidates: 2,
          reranked: 2,
          returned: 2,
          crossEncoderEnabled: false,
        },
        results: [
          {
            id: 'chunk-1',
            chunkId: 'chunk-1',
            documentId: 'doc-1',
            documentTitle: '考勤制度',
            content: '张三迟到超过 30 分钟需要提交补卡说明。',
            source: 'vector',
            sourceTypes: ['vector', 'bm25'],
            rank: 1,
            finalScore: 0.9,
          },
          {
            id: 'chunk-2',
            chunkId: 'chunk-2',
            documentId: 'doc-2',
            content: '完全无关内容',
            source: 'bm25',
            rank: 2,
          },
        ],
      } satisfies RetrievalResponse,
      { maxCitations: 5 },
    );

    expect(context.insufficient).toBe(false);
    expect(context.citations).toHaveLength(1);
    expect(context.citations[0]).toEqual(
      expect.objectContaining({
        index: 1,
        documentId: 'doc-1',
        chunkId: 'chunk-1',
        sourceTypes: ['vector', 'bm25'],
      }),
    );
    expect(context.contextText).toContain('[1]');
    expect(context.contextText).toContain('张三迟到超过 30 分钟');
  });

  it('filters weak semantic tail citations when stronger query-term matches exist', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '宠物APP是干什么的',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 2,
        bm25Hits: 0,
        graphHits: 0,
        rrfCandidates: 2,
        reranked: 2,
        returned: 2,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'pet-1',
          chunkId: 'pet-1',
          documentId: 'doc-pet',
          documentTitle: '宠物大类页改版',
          content: '终端：APP端，需求描述：宠物服务一级类目改版。',
          source: 'vector',
          rank: 1,
          finalScore: 0.9,
        },
        {
          id: 'resume-1',
          chunkId: 'resume-1',
          documentId: 'doc-resume',
          documentTitle: '李先生_28岁_76761',
          content: '李先生主导企业级大模型应用从0到1落地。',
          source: 'vector',
          rank: 2,
          finalScore: 0.8,
        },
      ],
    });

    expect(context.citations).toHaveLength(1);
    expect(context.citations[0].documentTitle).toBe('宠物大类页改版');
  });

  it('keeps citations tied to the queried person instead of generic job terms', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '李先生是干什么的',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 2,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 2,
        reranked: 2,
        returned: 2,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'li-1',
          chunkId: 'li-1',
          documentId: 'doc-li',
          documentTitle: '李先生_28岁_76761',
          content: '李先生主导企业级大模型应用从0到1落地。',
          source: 'vector',
          sourceTypes: ['vector', 'bm25'],
          rank: 1,
          finalScore: 0.9,
        },
        {
          id: 'tang-1',
          chunkId: 'tang-1',
          documentId: 'doc-tang',
          documentTitle: '唐帅述职报告',
          content: '唐帅负责知识库项目建设，包含工作职责和项目经历。',
          source: 'vector',
          rank: 2,
          finalScore: 0.85,
        },
      ],
    });

    expect(context.insufficient).toBe(false);
    expect(context.citations).toHaveLength(1);
    expect(context.citations[0].documentTitle).toBe('李先生_28岁_76761');
  });

  it('marks context as insufficient when candidates do not match query terms', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '杨家是干什么的',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 2,
        bm25Hits: 0,
        graphHits: 0,
        rrfCandidates: 2,
        reranked: 2,
        returned: 2,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'resume-1',
          chunkId: 'resume-1',
          documentId: 'doc-resume',
          documentTitle: '李先生_28岁_76761',
          content: '李先生主导企业级大模型应用从0到1落地。',
          source: 'vector',
          rank: 1,
          finalScore: 0.8,
        },
        {
          id: 'pet-1',
          chunkId: 'pet-1',
          documentId: 'doc-pet',
          documentTitle: '宠物大类页改版',
          content: '终端：APP端，需求描述：宠物服务一级类目改版。',
          source: 'vector',
          rank: 2,
          finalScore: 0.7,
        },
      ],
    });

    expect(context.insufficient).toBe(true);
    expect(context.citations).toHaveLength(0);
  });

  it('does not match similar two-character tails from punctuation fallback terms', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '杨家是干什么的？',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 1,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 1,
        reranked: 1,
        returned: 1,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'merchant-ai-1',
          chunkId: 'merchant-ai-1',
          documentId: 'doc-merchant-ai',
          documentTitle: '商家AI产品方案',
          content:
            '商家AI是干什么的：为商户提供智能客服、商品运营和营销自动化能力。',
          source: 'vector',
          sourceTypes: ['vector', 'bm25'],
          rank: 1,
          finalScore: 0.88,
        },
      ],
    });

    expect(context.insufficient).toBe(true);
    expect(context.citations).toHaveLength(0);
  });

  it('clears citations for age questions when matching candidates lack age evidence', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '唐帅多大了？',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 1,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 1,
        reranked: 1,
        returned: 1,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'resume-1',
          chunkId: 'resume-1',
          documentId: 'doc-resume',
          documentTitle: '述职报告-唐帅-T6',
          content: '唐帅负责知识库项目建设，材料中包含项目经历和技术栈。',
          source: 'vector',
          sourceTypes: ['vector', 'bm25'],
          rank: 1,
          finalScore: 0.8,
        },
      ],
    });

    expect(context.insufficient).toBe(true);
    expect(context.insufficientReason).toContain('年龄');
    expect(context.citations).toHaveLength(0);
  });

  it('keeps citations for age questions when candidates include age evidence', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '李先生多大了？',
      mode: 'auto',
      plan: 'agentic',
      pipeline: {
        vectorHits: 1,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 1,
        reranked: 1,
        returned: 1,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'resume-1',
          chunkId: 'resume-1',
          documentId: 'doc-resume',
          documentTitle: '李先生_28岁_76761',
          content: '李先生 男28岁，本科，现居深圳。',
          source: 'vector',
          sourceTypes: ['vector', 'bm25'],
          rank: 1,
          finalScore: 0.8,
        },
      ],
    });

    expect(context.insufficient).toBe(false);
    expect(context.citations).toHaveLength(1);
  });

  it('marks context as insufficient when no non-empty candidate exists', () => {
    const service = new AnswerContextBuilderService(configService);
    const context = service.build({
      query: '张三考勤规则',
      mode: 'auto',
      plan: 'hybridOnly',
      pipeline: {
        vectorHits: 0,
        bm25Hits: 1,
        graphHits: 0,
        rrfCandidates: 1,
        reranked: 1,
        returned: 1,
        crossEncoderEnabled: false,
      },
      results: [
        {
          id: 'chunk-1',
          chunkId: 'chunk-1',
          documentId: 'doc-1',
          content: '   ',
          source: 'bm25',
          rank: 1,
        },
      ],
    });

    expect(context.insufficient).toBe(true);
    expect(context.citations).toHaveLength(0);
  });
});

describe('parent and child evidence budget', () => {
  const service = new AnswerContextBuilderService({
    get: () => ({
      answer: {
        contextChunkChars: 1000,
        contextTotalChars: 6000,
        maxCitations: 8,
      },
    }),
  } as never);
  const query = '证券从业报名官网链接是什么？';
  const url = 'https://exam.example.org/signup?session=9';
  const link = `报名网址：[进入报名](${url})`;
  const image = `![](http://localhost:9000/docx-images/${'a'.repeat(95)}.jpg)\n`;
  function build(content: string, parentContent: string, question = query) {
    const candidate = {
      id: 'a',
      chunkId: 'a',
      source: 'bm25',
      rank: 1,
      documentId: 'doc',
      documentTitle: '证券报名步骤2',
      content,
      parentContent,
      parentChunkId: 'parent',
    };
    return service.build({
      query: question,
      results: [
        candidate,
        { ...candidate, id: 'b', chunkId: 'b', content: image },
      ],
    } as RetrievalResponse);
  }

  it('retains the actual Markdown link behind a long gallery and removes duplicate parent text', () => {
    const context = build(
      image.repeat(2) + link,
      image.repeat(10) + link + '\n登录并缴费',
    );
    expect(context.insufficient).toBe(false);
    expect(context.contextText).toContain(link);
    expect(context.contextText).not.toContain('localhost:9000');
    expect(context.citations).toHaveLength(1);
    expect(context.citations[0].chunkId).toBe('a');
  });

  it('keeps a hit near the end of a long parent within the citation budget', () => {
    const hit = '证券报名需准备证件原件';
    const context = build(
      hit,
      '背景'.repeat(900) + hit + '后文'.repeat(700),
      '证券报名需要哪些证件？',
    );
    expect(context.citations[0].content).toContain(hit);
    expect(context.citations[0].content.length).toBeLessThanOrEqual(1000);
  });

  it('keeps a late link in a long matching child', () => {
    const context = build('报名说明'.repeat(400) + link, '');
    expect(context.citations[0].content).toContain(link);
    expect(context.citations[0].content.length).toBeLessThanOrEqual(1000);
  });

  it('does not supply image paths as website evidence, but retains image descriptions', () => {
    expect(build(image, image).insufficient).toBe(true);
    expect(
      build('![报名步骤图](https://example.org/steps.png)', '').contextText,
    ).toContain('报名步骤图');
    expect(build(image, '', '证券报名图片地址').contextText).toContain(
      'localhost:9000',
    );
  });
});
