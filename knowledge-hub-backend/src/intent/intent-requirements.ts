import type { IntentPlan, IntentTask } from './intent.types';
type Rules = IntentPlan['outputRequirements'];
const languages: Record<string, string> = {
  英文: 'en',
  英语: 'en',
  中文: 'zh',
  汉语: 'zh',
  日文: 'ja',
  日语: 'ja',
  法语: 'fr',
  德语: 'de',
  韩语: 'ko',
  西班牙语: 'es',
};
const translate = /翻译|译成|译为/;
const summary = /总结|概括|归纳/;
const compare = /比较|对比/;
const analysis = /分析/;
const write = /撰写|编写|写一/;
const memory = /记住|记下|忘记|忘掉|清除记忆|删除记忆/;
const external =
  /(?:调用|执行)\s*(?:MCP|[a-z][\w.-]*_[\w.-]+)|调用.{0,24}工具/i;
const negative =
  /(?:不要|禁止|无需|不需要|别再|请勿|不用|不能|不必|不得|切勿|无需再|^别)/;
const actionPatterns = {
  summarize: summary,
  translate,
  compare,
  analysis,
  write,
  memory_update: memory,
  business_query: external,
  knowledge_query: /查询|查一下|检索|查找/,
};
export type Action = keyof typeof actionPatterns;
export type Demand = { kind: Action; text: string; language?: string };
type Subject = { names: string[]; fact: string };

// 保留原文字符位置，避免把引用里的指令或被否定的要求作为自动修复来源。
export function inspect(original: string) {
  const masked = original.replace(
    /```[\s\S]*?```|`[^`]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|'[^'\n]*'|‘[^’]*’|《[^》]*》/g,
    (match) => ' '.repeat(match.length),
  );
  const active: string[] = [];
  const excluded: string[] = [];
  const demands: Demand[] = [];
  const rules: Rules = {};
  let subject: Subject | undefined;
  for (const part of masked.split(
    /[，,；;。！？!?\n]|(?:然后|之后再|最后|并且|同时|接着)|(?<!不要|不用|不必|无需|禁止|别|请勿|不需要|不得|不能|切勿)(?=[并再](?:翻译|总结|对比|比较|分析|查询|记住))/,
  )) {
    const text = part.trim();
    if (!text) continue;
    if (negative.test(text)) {
      excluded.push(text);
      continue;
    }
    if (/^(?:例如|比如|示例|假设|如果|解释一下|什么是)/.test(text)) {
      excluded.push(text);
      continue;
    }
    active.push(text);
    const lang = text.match(
      /(?:用|使用|以)\s*(英文|英语|中文|汉语|日文|日语|法语|德语|韩语|西班牙语)\s*(?:回答|回复|输出|返回|作答)/,
    );
    if (lang) rules.language = languages[lang[1]];
    if (
      /(?:用|以|按|做成|整理成|输出|生成|做个|制成|^)(?:一个)?表格/.test(text)
    )
      rules.format = 'table';
    else if (/(?:用|以|按|输出|返回|^)(?:标准)?\s*JSON/i.test(text))
      rules.format = 'json';
    else if (/分点(?:说明|回答|列出|展示)|(?:用|以|按)列表/.test(text))
      rules.format = 'list';
    if (/简要|简洁|简短|简明|精简/.test(text)) rules.style = 'brief';
    if (/详细(?:回答|说明|解释|介绍|分析|描述|一点)/.test(text))
      rules.style = 'detailed';
    const limit = text.match(
      /(?:不超过|最多|控制在|限于|至多)\s*(\d{1,5})\s*字|(\d{1,5})\s*字(?:以内|之内)/,
    );
    if (limit && Number(limit[1] ?? limit[2]) > 0)
      rules.maxLength = Number(limit[1] ?? limit[2]);
    if (/按时间(?:倒序|降序)/.test(text)) rules.sort = 'time_desc';
    if (/按时间(?:正序|升序)/.test(text)) rules.sort = 'time_asc';
    const list = text.match(
      /^(?:请问|请|帮我|我想知道)?(?:查询|查一下|检索|查找)?\s*(.{2,128}?)(?:分别|各自)?的(工作内容|工作职责|岗位职责|技术栈|版本|价格|负责人|职位|所属部门|职责|预算|功能|特点|优势)(?:分别|各自)?(?:是什么|有哪些|是啥|是多少|有什么)?$/u,
    );
    if (list) {
      const names = [...new Set(list[1].split(/\s*[、和与及跟]\s*/))];
      if (
        names.length > 1 &&
        names.every(
          (n) =>
            /^[\p{L}\d_-]{2,16}$/u.test(n) &&
            !/^(?:他们|我们|上述|这两|对比|比较|分析|总结|翻译|介绍|描述|举例|假设)/.test(
              n,
            ),
        )
      )
        subject = { names, fact: list[2] };
    }
    const command = text.replace(
      /^(?:请|帮我|再|并|给我|将|把|做一下|进行|用表格|使用表格|详细|简要|分别|一起|给出|做个)+/,
      '',
    );
    for (const [kind, re] of Object.entries(actionPatterns) as [
      Action,
      RegExp,
    ][]) {
      if (
        command.search(re) !== 0 &&
        !(
          kind === 'translate' &&
          /^(?:以上|上述|结果|内容|其|它|总结结果).{0,8}(?:翻译成|译为)/.test(
            command,
          )
        )
      )
        continue;
      if (
        /^(?:分析|总结|翻译|对比|比较)(?:是什么|是什么意思|功能|服务|工具|能力|方法|模型|流程|原理)/.test(
          command,
        )
      )
        continue;
      const language =
        kind === 'translate'
          ? languages[
              command.match(
                /(?:翻译成?|译成|译为|翻译为)\s*(英文|英语|中文|汉语|日文|日语|法语|德语|韩语|西班牙语)/,
              )?.[1] ?? ''
            ]
          : undefined;
      demands.push({ kind, text, language });
      break;
    }
  }
  return {
    rules,
    subject,
    demands,
    active: active.join('\n'),
    excluded: excluded.join('\n'),
    masked,
  };
}

export function matches(task: IntentTask, d: Demand) {
  if (d.kind === 'knowledge_query')
    return ['knowledge_query', 'business_query'].includes(task.type);
  if (d.kind === 'compare' || d.kind === 'analysis')
    return (
      ['summarize', 'write', 'general_qa'].includes(task.type) &&
      actionPatterns[d.kind].test(task.instruction)
    );
  if (d.kind === 'translate')
    return (
      task.type === 'translate' &&
      (!d.language ||
        task.parameters.targetLanguage.toLowerCase() === d.language ||
        languages[task.parameters.targetLanguage] === d.language)
    );
  return task.type === d.kind;
}

export { actionPatterns, compare, summary, memory, external, negative };
