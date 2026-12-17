/** 明确给出对象的身份/任职查询先检索，不能把“不认识名字”当作缺少输入。 */
export function isNamedEntityLookup(query: string): boolean {
  return namedEntitySubject(query) !== undefined;
}

export function namedEntitySubject(query: string): string | undefined {
  const match = String(query ?? '')
    .trim()
    .match(
      /^(?:(?:请问|请介绍一下|介绍一下|介绍下|请介绍|介绍|我想知道|帮我查一下|查一下)\s*)?([^\r\n，,。！？?!：:；;]{1,60}?)\s*(?:是谁|是干啥的|是做什么的|是做啥的|是哪个公司的|属于哪个公司|在哪家公司|在哪个公司|在哪工作|做什么工作|负责什么|担任什么职位)[?？。!！\s]*$/u,
    );
  if (!match) return undefined;
  const subject = match[1].trim();
  if (
    /^(?:我|你|您|他|她|它|我们|你们|他们|她们|它们|这|那|这个|那个|这位|那位|这个人|那个人|该人|此人|对方|上述人物)$/.test(
      subject,
    )
  )
    return undefined;
  return /翻译|改写|润色|假设|虚构|编写|写一|这句话|记住|保存|删除|忘记/.test(
    subject,
  )
    ? undefined
    : subject;
}
