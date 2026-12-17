import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import {
  RetrievalMode,
  RetrievalPlan,
  RetrievalUserContext,
} from './types/retrieval.types';

@Injectable()
export class RetrievalRouterService {
  private readonly agenticConfig: RetrievalConfig['agentic'];

  constructor(configService: ConfigService) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }

    this.agenticConfig = retrievalConfig.agentic;
  }

  /**
   * 根据请求模式和问题特征选择召回计划。
   *
   * 第一版使用规则路由而不是 LLM Router，原因是：
   * - 可预测、可测试，适合先把检索主链路跑稳；
   * - 避免每次检索都额外调用一次模型增加延迟；
   * - 后续如果要升级为 LLM Router，可以保持 RetrievalPlan 不变，只替换本服务内部逻辑。
   */
  route(
    query: string,
    mode: RetrievalMode,
    user?: RetrievalUserContext,
  ): RetrievalPlan {
    // 显式 mode 优先级最高，方便调试和压测单一路径。
    if (mode === 'hybrid') return 'hybridOnly';
    if (mode === 'graph') return 'graphOnly';
    if (mode === 'agentic') return 'agentic';

    /*
     * Agentic RAG 成熟后，auto 应该只表达“由系统自己判断怎么检索”。
     * 因此默认把 auto 交给 Agentic Planner，由 Planner 决定 keyword/vector/graph 工具组合；
     * 如果需要回到旧规则路由，可通过 AGENTIC_RAG_DEFAULT_ENABLED=false 关闭。
     */
    if (this.agenticConfig.defaultEnabled) return 'agentic';

    const normalized = query.trim().toLowerCase();
    /*
     * graphSignals 表示更适合图谱召回的问题特征：
     * 关系、归属、负责人、因果、上下游等问题通常需要 Entity / Relation，而不是只靠文本相似度。
     */
    const graphSignals = [
      '关系',
      '同事',
      '任职',
      '汇报',
      '隶属',
      '关联',
      '谁',
      '干什么',
      '做什么',
      '职业',
      '岗位',
      '职位',
      '身份',
      '哪些人',
      '哪个部门',
      '负责',
      '属于',
      '影响',
      '上下游',
      '路径',
      '原因',
      '导致',
      '联系',
      'relation',
      'related',
      'owner',
      'depend',
    ];
    const hasGraphSignal = graphSignals.some((signal) =>
      normalized.includes(signal),
    );
    const hasUserContext = Boolean(user?.userId || user?.teamIds?.length);

    /*
     * 有用户上下文时选择 hybridThenGraph：
     * - Hybrid 先保证文本证据覆盖；
     * - Graph 再补实体关系扩展；
     * - 最终交给 RRF/Cross Encoder 统一排序。
     */
    if (hasGraphSignal && hasUserContext) return 'hybridThenGraph';
    if (hasGraphSignal) return 'graphOnly';

    return 'hybridOnly';
  }
}
