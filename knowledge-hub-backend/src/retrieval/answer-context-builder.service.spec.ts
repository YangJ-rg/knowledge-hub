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
