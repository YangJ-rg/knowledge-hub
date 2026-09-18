import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import { RetrievalRouterService } from './retrieval-router.service';

describe('RetrievalRouterService', () => {
  const createConfigService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    ({
      get: jest.fn((namespace: string) =>
        namespace === RETRIEVAL_CONFIG_NAMESPACE
          ? {
              agentic: {
                defaultEnabled: true,
                ...agentic,
              },
            }
          : undefined,
      ),
    }) as never;

  const createService = (agentic?: Partial<RetrievalConfig['agentic']>) =>
    new RetrievalRouterService(createConfigService(agentic));

  it('uses graph only for explicit graph mode', () => {
    expect(createService().route('考勤规则', 'graph')).toBe('graphOnly');
  });

  it('uses agentic plan for explicit agentic mode', () => {
    expect(createService().route('李先生是干什么的？', 'agentic')).toBe(
      'agentic',
    );
  });

  it('uses agentic plan for auto mode by default', () => {
    expect(createService().route('考勤制度怎么计算迟到？', 'auto')).toBe(
      'agentic',
    );
  });

  it('uses hybrid then graph for relation questions with user context when agentic default is disabled', () => {
    expect(
      createService({ defaultEnabled: false }).route(
        '张三和考勤异常有什么关系？',
        'auto',
        {
          userId: 'u1',
          teamIds: ['t1'],
        },
      ),
    ).toBe('hybridThenGraph');
  });

  it('uses hybrid only for ordinary semantic questions when agentic default is disabled', () => {
    expect(
      createService({ defaultEnabled: false }).route(
        '考勤制度怎么计算迟到？',
        'auto',
      ),
    ).toBe('hybridOnly');
  });
});
