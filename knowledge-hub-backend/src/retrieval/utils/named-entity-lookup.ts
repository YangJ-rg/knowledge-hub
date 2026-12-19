/** 明确给出对象的身份/任职查询先检索，不能把“不认识名字”当作缺少输入。 */
export function isNamedEntityLookup(query: string): boolean {
  return namedEntitySubject(query) !== undefined;
}

export function namedEntitySubject(query: string): string | undefined {
  const match = String(query ?? '')
    .trim()
    .match(
      /^(?:(?:请问|请介绍一下|介绍一下|介绍下|请介绍|介绍|我想知道|帮我查一下|查一下)\s*)?([^\r\n，,。！？?!：:；;]{1,60}?)\s*(?:是谁|是干啥的|是做什么的|是做啥的|是哪个公司的|属于哪个公司|在哪家公司|在哪个公司|在哪工作|就职于哪个公司|的(?:工作内容|工作职责|岗位职责)(?:是什么|是啥|有哪些|有什么)|负责哪些工作|做什么工作|负责什么|担任什么职位)[?？。!！\s]*$/u,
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

/** 只识别完整的双人关系问句，避免将复合操作或缺少上下文的指代当作检索条件。 */
export function isNamedRelationshipQuery(query: string): boolean {
  const text = query
    .trim()
    .replace(/^(?:请问|我想知道|帮我查一下|查一下)\s*/u, '')
    .replace(/[?？。!！\s]+$/u, '');
  if (
    /翻译|改写|总结|假设|记住|删除|调用|执行|保存|忘记|并且|然后|同时|写作|润色|清除|记下|编写|虚构/.test(
      text,
    )
  )
    return false;
  const pair =
    text.match(
      /^([\p{Script=Han}]{2,4}?)\s*[和与跟]\s*([\p{Script=Han}]{2,4}?)\s*(?:之间)?(?:是不是同事|是否是同事|是否为同事|是同事吗|有(?:什么|何)关系|是什么关系|是否共事过)$/u,
    ) ??
    text.match(
      /^([\p{Script=Han}]{2,4})的同事(?:是不是|是否是|是否为|是)([\p{Script=Han}]{2,4}?)吗?$/u,
    );
  return (
    !!pair &&
    pair[1] !== pair[2] &&
    pair
      .slice(1)
      .every(
        (name) =>
          !/^(?:他|她|它|这|那|该|此|上述|对方|自己|我们|你们|谁|哪位|前者|后者|某人)/u.test(
            name,
          ),
      )
  );
}

/** 只加速不依赖历史指代的单一人物问题。 */
export function isStandaloneLookup(query: string): boolean {
  if (
    /公司|企业|部门|项目|团队|组织|平台|机构|系统|经理|负责人|同事是谁/.test(
      query.replace(/(?:就职于哪个公司|是哪个公司的|属于哪个公司|在哪家公司|在哪个公司)[?？。!！\s]*$/u, ''),
    )
  )
    return false;
  if (isNamedRelationshipQuery(query)) return true;
  const subject = namedEntitySubject(query);
  return (
    !!subject &&
    /^[\p{Script=Han}]{2,4}$/u.test(subject) &&
    !/他|她|它|我|你|您|这|那|上述|前者|后者|刚才|之前|前面|上面|提到|其中|该|其|谁|哪个|什么|他们|双方|两人|第二|第一|查询|调用|执行|清除|再|和|与|及|然后|同时|并/.test(
      subject,
    )
  );
}
