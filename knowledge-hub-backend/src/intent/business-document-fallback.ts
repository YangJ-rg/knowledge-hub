import type { AskDocumentDto } from '../retrieval/dto/ask-document.dto';
import type { RetrievalResponse } from '../retrieval/types/retrieval.types';
import { isEmptyMcpPayload } from '../retrieval/agentic/evidence-check';
import type { IntentTask } from './intent.types';

// 文档只能解释已有资料，不能证明某次操作完成、账户现状或实时结果。
const explicitTool =
  /\bMCP\b|调用|执行工具|使用工具|使用接口|接口查询|联网|不要使用知识库|仅用|只用|不(?:要|用)查(?:询)?知识库|\b[a-z]+(?:_[a-z0-9]+){2,}\b/iu;
const live =
  /实时|当前|最新|今天|今日|现在|此刻|我的|本人|个人账户|用户ID|账号|订单|单号|会员等级|会员权益|是否为VIP|是不是VIP|积分|物流|运单|优惠券|天气|股价|行情|余额|库存|进度|状态|剩余|还有多少|是否成功|是否已|查成绩|查询成绩|\d{7,}/iu;
const action =
  /^(?:请)?(?:帮我|替我|给我)?(?:生成|创建|提交|办理|修改|取消|删除|支付|下单|预约|注册|报名|发送|更新|开通)(?!流程|步骤|条件|规则|指南|方式|入口|网址|要求|时间|费用|地址)/u;
const explanation =
  /需要什么|需要哪些|需要准备|如何|怎么|流程|步骤|条件|指南|材料|规定|规则|要求|政策|办法|费用|入口|网址/u;
const information =
  /什么|哪些|哪里|在哪|如何|怎么|多少|介绍|说明|查询|查一下|了解|指南|制度|政策|规则|流程|步骤|条件|标准|材料|要求|办法|时间|地点|地址|电话|入口|网址|官网|链接|费用|职责|[?？]/u;

export function fallbackDocumentQuery(
  task: IntentTask,
  dto: AskDocumentDto,
  retrieval: RetrievalResponse,
): string | undefined {
  if (
    task.type !== 'business_query' ||
    task.dependsOn.length ||
    retrieval.results.length ||
    dto.knowledgeScope === 'code' ||
    dto.codeRepositoryId ||
    (dto.skillId && !dto.documentIds?.length) ||
    (dto.documentIds && !dto.documentIds.length) ||
    explicitTool.test(dto.query)
  )
    return;
  const source = task.sourceText.trim();
  if (
    !source ||
    !dto.query.includes(source) ||
    !information.test(source) ||
    live.test(source) ||
    (action.test(source) && !explanation.test(source)) ||
    /^(?:请)?(?:生成|创建|提交|删除|发送|支付|下单|开通)/u.test(source) ||
    /(?:帮我|替我|给我|立即|直接)(?:生成|创建|提交|办理|删除|报名|发送|支付|下单|预约|开通)/u.test(
      dto.query,
    )
  )
    return;

  const steps = retrieval.agent?.rounds.flatMap((round) => round.steps) ?? [];
  if (
    steps.some(
      (s) =>
        s.inputRequestId ||
        s.error ||
        s.truncated ||
        (s.riskLevel && s.riskLevel !== 'none'),
    )
  )
    return;
  const evidence = retrieval.agent?.mcpEvidence ?? [];
  // 没有合法工具，或成功查询得到明确的空集合。被隔离或被 Judge 移除的输出不能视为查无记录。
  if (!evidence.length) return steps.length === 0 ? source : undefined;
  return evidence.every(
    (item) =>
      !item.truncated && isEmptyMcpPayload(item.displayOutput ?? item.content),
  )
    ? source
    : undefined;
}
