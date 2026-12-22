import type { AskDocumentDto } from '../retrieval/dto/ask-document.dto';
import type { DocumentPlan } from '../retrieval/agentic/document-plan';
import { inspect } from './intent-requirements';

// 只接受原文中可独立理解的资料问句，不能把一个多步骤计划降级成部分执行。
export function isReadOnlyQuestion(dto: AskDocumentDto): boolean {
  if (
    dto.skillId ||
    dto.mcpToolBindings?.length ||
    dto.codeRepositoryId ||
    dto.knowledgeScope === 'code'
  )
    return false;
  const text = dto.query.trim().replace(/[？?。！!]+$/u, '');
  if (
    !text ||
    text.length > 120 ||
    /[，,。；;？！!?、\n]|然后|同时|分别|接着|并|以及|再|翻译|总结|改写|对比|比较|记住|记录|保存|忘记|删除|清空|调用|工具|执行|接口|MCP|生成|提交|下单|支付|取消|创建|修改|更新|发送|联网|最新|实时|当前|我的|账号|订单|库存|余额|状态|进度|\d{7,}|\w+_\w+/iu.test(
      text,
    )
  )
    return false;
  const { demands, rules, subject, excluded } = inspect(text);
  return (
    !subject &&
    !excluded &&
    !Object.keys(rules).length &&
    demands.every((d) => d.kind === 'knowledge_query') &&
    /什么|哪些|怎么|如何|为什么|哪里|多少|哪种|哪几|哪类|注意事项|条件|要求|流程|步骤|材料|规则|规定|制度|指南|办法|说明|标准|政策/u.test(
      text,
    )
  );
}

/** 限定为有明确主题和检索属性的问句，检索提示只从原文摘取。 */
export function directDocumentPlan(
  dto: AskDocumentDto,
): DocumentPlan | undefined {
  if (!isReadOnlyQuestion(dto)) return;
  const match = dto.query
    .trim()
    .match(
      /^(?:请问|查一下|查询|我想知道)?([\p{L}\d -]{2,48}?)的?((?:需要|应该|要)?注意什么|注意事项|所需材料|办理条件|申请条件|报名条件|办理流程|报名流程|申请流程|操作步骤|收费标准)(?:是什么|有哪些|是哪些)?[？?。！!]*$/u,
    );
  if (!match) return;
  const entity = match[1].trim();
  if (
    entity.length < 2 ||
    /^(?:这|那|它|他|她|该|其|之前|上述|上面|刚才|前面|请|帮我|给我|查询|查一下|我想知道)|[与和及]/u.test(
      entity,
    )
  )
    return;
  return {
    complexity: 'simple',
    entities: [entity],
    requiredFacts: [match[2]],
    strategies: ['keyword', 'semantic'],
  };
}
