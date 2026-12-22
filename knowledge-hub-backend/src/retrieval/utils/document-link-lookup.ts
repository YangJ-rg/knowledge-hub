import type { DocumentPlan } from '../agentic/document-plan';
import type { AskDocumentDto } from '../dto/ask-document.dto';

/** 只处理有独立主题的静态网址查询，生成链接、实时操作和上下文指代仍走原路由。 */
export function documentLinkLookup(
  dto: AskDocumentDto,
): DocumentPlan | undefined {
  if (
    dto.skillId ||
    dto.codeRepositoryId ||
    dto.knowledgeScope === 'code' ||
    dto.mcpToolBindings?.length
  )
    return;
  const text = dto.query
    .trim()
    .replace(
      /^(?:请问|请告诉我|告诉我|帮我查一下|查一下|查询|请提供|我想知道)\s*/u,
      '',
    );
  if (
    text.length > 80 ||
    /调用|工具|接口|MCP|联网|实时|最新|生成|创建|专属|推荐|短链|打开|访问|验证|检查|执行|提交|帮我报名|记住|保存|删除|翻译|总结|改写|分析|比较|列出|分别|以及|同时|然后|并|再|和|与|还有|顺便|流程|步骤|要求|不要|不用|请用|用英文|按表格|如何|用户|订单|支付|邀请码|分享|下载|绑定|动态|跳转|忘记|清空|记下|收藏|取消|获取我的/iu.test(
      text,
    )
  )
    return;
  const match = text.match(
    /^([\p{L}\d -]{2,40}?)的?((?:官方|官网)?(?:报名|报考|注册|登录|申请)?(?:入口|网址|链接)|官网|官方网站)(?:是什么|是哪个|在哪里|在哪儿|在哪|是多少|是啥|怎么找)?[？?。！!]*$/u,
  );
  if (!match || ['链接', '入口'].includes(match[2])) return;
  const subject = match[1].trim();
  if (
    subject.length < 2 ||
    /^(?:这|那|它|他|她|该|上面|刚才|之前|上述|前面|相关|我|请|查|帮|给|上次|这个|前者|后者|刚刚|官方|官网|报名|报考|注册|登录|申请|什么|哪个)/u.test(
      subject,
    )
  )
    return;
  return {
    complexity: 'simple',
    entities: [subject],
    requiredFacts: [match[2]],
    strategies: ['keyword', 'semantic'],
  };
}
