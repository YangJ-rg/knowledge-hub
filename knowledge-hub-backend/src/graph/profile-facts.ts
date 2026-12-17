type ProfileFact = {
  left: string;
  leftType: string;
  right: string;
  rightType: string;
  kind: string;
  quote: string;
};

/** 只在相邻字段或同一行工作经历内建立关系，不跨段拼接不同人员经历。 */
export function profileFacts(text: string): ProfileFact[] {
  const facts: ProfileFact[] = [];
  const job =
    /^((?:19|20)\d{2}年?\s*(?:至|到|[-~—～])\s*(?:(?:19|20)\d{2}年?|至今|今))[，, \t]*([\p{Script=Han}]{2,4})任职于([\p{L}\d ._-]{2,48})[。]?$/gmu;
  for (const [quote, , left, right] of text.matchAll(job)) {
    if (!/是否|并非|不是|如果|可能|不$|未$|将$/.test(left))
      facts.push({
        left,
        leftType: 'person',
        right: right.trim(),
        rightType: 'organization',
        kind: '任职于',
        quote,
      });
  }
  const presenter =
    /^(?:述职人|汇报人|姓名)[ \t]*(?:[：:]|—+|-+)[ \t]*([\p{Script=Han}]{2,4})\s+(?:所属)?部门[：:][ \t]*([\p{L}\d][\p{L}\d ._-]{1,48})$/gmu;
  for (const [quote, left, right] of text.matchAll(presenter)) {
    facts.push({
      left,
      leftType: 'person',
      right: right.trim(),
      rightType: 'department',
      kind: '所属部门',
      quote,
    });
  }
  const resume =
    /^#{1,3}[ \t]+([\p{Script=Han}]{2,4})\s+(?:电话|手机)[：:][^\n]*\s+(?:#{1,3}\s*)?求职岗位[：:][ \t]*([\p{L}\d ._+-]{2,40})$/gmu;
  for (const [quote, left, right] of text.matchAll(resume)) {
    if (/简历|信息|资料|简介/.test(left)) continue;
    // 联系方式不进入图谱证据。
    facts.push({
      left,
      leftType: 'person',
      right: right.trim(),
      rightType: 'position',
      kind: '求职意向',
      quote,
    });
  }
  const employment =
    /\|[ \t]*公司名称[：:]?[ \t]*\|[ \t]*([^|\n]{2,64})\|[ \t]*所在部门[：:]?[ \t]*\|[ \t]*([^|\n]{2,48})\|/gu;
  for (const [quote, org, department] of text.matchAll(employment)) {
    facts.push({
      left: department.trim(),
      leftType: 'department',
      right: org.trim(),
      rightType: 'organization',
      kind: '隶属于',
      quote,
    });
  }
  return facts.filter((f) => f.left.length >= 2 && f.right.length >= 2);
}
