import type { RetrievalCandidate } from '../types/retrieval.types';
import type { DocumentPlan } from './document-plan';
import { coverage } from './document-plan';
import type { AgenticToolObservation, McpToolEvidence } from './agentic.types';

export type Check =
  | { state: 'sufficient'; reason: string }
  | { state: 'insufficient'; reason: string; supplement?: string }
  | { state: 'uncertain' };

const uncertain: Check = { state: 'uncertain' };
const ambiguous =
  /[?？]|不负责|并非|未负责|不再|曾经|以前|原来|离职|同名|待定|不详|未知|暂无|可能|未确认|未提供|尚未|没有|计划|拟任/;
const duty = /^(工作内容|工作职责|岗位职责|负责哪些工作|做什么工作|负责什么)$/;

// 仅解析完整的并列职责问题，不把比较、关系或复合指令拆成独立属性。
function dutyPlan(query: string): DocumentPlan | undefined {
  const match = query
    .trim()
    .match(
      /^(?:请问|我想知道|查一下)?([\p{Script=Han}]{2,4}(?:[和与、及][\p{Script=Han}]{2,4}){1,4})的(工作内容|工作职责|岗位职责)(?:分别)?(?:是什么|是啥|有哪些)?[？?。]?$/u,
    );
  if (!match) return;
  const entities = match[1].split(/[和与、及]/);
  if (entities.some((e) => e.length < 2 || /他们|我们|上述|其中/.test(e)))
    return;
  return {
    entities,
    requiredFacts: [match[2]],
    complexity: 'simple',
    strategies: ['keyword'],
  };
}

export function distinctEvidence(candidates: RetrievalCandidate[]) {
  const seen = new Set<string>();
  return candidates.filter((c) => {
    const text = c.content.trim().replace(/\s+/g, ' ');
    if (!text) return false;
    const key = JSON.stringify([
      c.documentId,
      c.documentTitle,
      c.headingPath,
      c.entityName,
      text,
    ]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function checkDocument(
  query: string,
  candidates: RetrievalCandidate[],
  plan?: DocumentPlan,
): Check | undefined {
  if (plan?.complexity === 'complex') return uncertain;
  const inferred = dutyPlan(query);
  // 不能用局部识别出的属性覆盖更完整的检索计划。
  const target =
    inferred &&
    (!plan ||
      (plan.requiredFacts.every((f) => duty.test(f)) &&
        plan.entities.every((e) => inferred.entities.includes(e))))
      ? inferred
      : plan;
  if (!target) {
    // 没有模型计划时只认完整的“对象的字段”问句和明确字段值。
    const lookup = query
      .trim()
      .match(
        /^([\p{Script=Han}a-zA-Z0-9_-]{2,20})的([\p{Script=Han}]{2,10}?)(?:是多少天|是多少|是什么|是啥)[?？。]?$/u,
      );
    if (
      !lookup ||
      /和|与|及|或者|分别|比较|分析|之前|目前|当前/.test(query) ||
      duty.test(lookup[2])
    )
      return;
    const [, entity, fact] = lookup;
    const scoped = candidates
      .flatMap((c) => c.content.split(/[。；;！\n]/))
      .filter((line) => line.includes(entity) && line.includes(fact));
    if (!scoped.length) return;
    const values = scoped.map((line) => {
      const text = line.trim();
      const label = entity + '的' + fact;
      if (!text.startsWith(label) || ambiguous.test(text)) return;
      const value = text
        .slice(label.length)
        .match(/^(?:为|是|：|:)\s*([^，,？?]{1,64})$/)?.[1]
        ?.trim();
      if (
        !value ||
        (/多少天/.test(query) && !/^[0-9]+(?:个)?(?:自然|工作)?天$/.test(value))
      )
        return;
      return value;
    });
    return values.every(Boolean) && new Set(values).size === 1
      ? { state: 'sufficient', reason: '单一字段有明确且一致的直接证据' }
      : uncertain;
  }

  const { entities, requiredFacts } = target;
  const lines = candidates.flatMap((c) =>
    c.content
      .split(/[。；;！\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const gaps = new Map<string, string[]>();
  let confirmed = 0;
  let unclear = false;
  for (const entity of entities) {
    const rows = lines.filter((line) => line.includes(entity));
    for (const fact of requiredFacts) {
      const related = rows.filter(
        (line) =>
          line.includes(fact) ||
          (duty.test(fact) && /负责|职责|从事|工作内容/.test(line)),
      );
      if (!related.length) {
        gaps.set(entity, [...(gaps.get(entity) ?? []), fact]);
        continue;
      }
      if (
        related.some(
          (line) =>
            ambiguous.test(line) ||
            entities.some((other) => other !== entity && line.includes(other)),
        )
      ) {
        unclear = true;
        continue;
      }
      if (duty.test(fact)) {
        const values = related.map(
          (line) =>
            line.startsWith(entity) &&
            line
              .slice(entity.length)
              .match(
                /^(?:主要|目前|现任|的|[ ：:，,])*(?:负责|从事|工作职责[：:]|岗位职责[：:]|工作内容[：:])([^，。；]{4,})/,
              )?.[1],
        );
        if (values.some((v) => !v) || new Set(values).size !== 1)
          unclear = true;
        else confirmed++;
      } else if (
        !coverage(
          { ...target, entities: [entity], requiredFacts: [fact] },
          candidates,
        ).direct
      )
        unclear = true;
      else confirmed++;
    }
  }
  if (gaps.size) {
    const supplement = [...gaps].map(([e, f]) => [e, ...f].join(' ')).join(' ');
    return {
      state: 'insufficient',
      reason: '缺少对象或属性证据：' + supplement,
      ...(confirmed > 0 &&
      supplement.length <= 160 &&
      [...gaps].every(([e, f]) => [e, ...f].every((t) => query.includes(t)))
        ? { supplement }
        : {}),
    };
  }
  return unclear
    ? uncertain
    : {
        state: 'sufficient',
        reason: '各对象的所需属性均有明确且一致的直接证据',
      };
}

type Payload = 'success' | 'empty' | 'failed' | 'unknown';
function payloadState(
  value: unknown,
  depth = 0,
  detectNoData = false,
): Payload {
  if (depth > 6) return 'unknown';
  if (typeof value === 'string') {
    if (
      detectNoData &&
      /^(?:未查询到相关数据|暂无数据|未找到相关记录|没有查询到相关记录|未找到相关数据|无结果|no results|no data)[。.!！]?$/iu.test(
        value.trim(),
      )
    )
      return 'empty';
    try {
      return payloadState(JSON.parse(value), depth + 1, detectNoData);
    } catch {
      return 'unknown';
    }
  }
  if (Array.isArray(value)) {
    if (!value.length) return 'empty';
    return value.some(
      (item) =>
        item != null &&
        (typeof item === 'object'
          ? Object.keys(item).length > 0
          : String(item).trim()),
    )
      ? 'success'
      : 'unknown';
  }
  if (!value || typeof value !== 'object') return 'unknown';
  const obj = value as Record<string, unknown>;
  if (
    obj.isError === true ||
    obj.success === false ||
    obj.ok === false ||
    obj.error ||
    /^[45]\d\d$/.test(String(obj.status)) ||
    ['failed', 'error', 'failure'].includes(String(obj.status).toLowerCase())
  )
    return 'failed';
  if (
    obj.code != null &&
    ![0, 200, '0', '200', 'OK', 'SUCCESS'].includes(obj.code as string | number)
  ) {
    return /^[45]\d\d$/.test(String(obj.code)) ? 'failed' : 'unknown';
  }
  if (
    obj.status != null &&
    !['ok', 'success', '200', '0'].includes(String(obj.status).toLowerCase())
  )
    return 'unknown';
  if (obj.structuredContent != null)
    return payloadState(obj.structuredContent, depth + 1, detectNoData);
  if (Array.isArray(obj.content)) {
    if (detectNoData && !obj.content.length) return 'empty';
    if (obj.content.length !== 1 || obj.content[0]?.type !== 'text')
      return 'unknown';
    return payloadState(obj.content[0].text, depth + 1, detectNoData);
  }
  for (const key of ['list', 'items', 'rows', 'results', 'data', 'result']) {
    if (obj[key] != null)
      return payloadState(obj[key], depth + 1, detectNoData);
  }
  if (
    detectNoData &&
    (obj.success === true ||
      obj.ok === true ||
      obj.code === 0 ||
      obj.code === 200) &&
    (obj.data === null || obj.result === null)
  )
    return 'empty';
  return 'unknown';
}

export function isEmptyMcpPayload(output: string): boolean {
  const text = output.trim();
  return !text || payloadState(text, 0, true) === 'empty';
}

export function checkMcp(
  query: string,
  observation: AgenticToolObservation,
  evidence?: McpToolEvidence,
): Check {
  if (
    observation.error ||
    !evidence?.content.trim() ||
    observation.tool !== evidence.alias
  )
    return { state: 'insufficient', reason: 'MCP 调用失败或没有有效返回' };

  const state = payloadState(evidence.displayOutput ?? observation.output);
  if (state === 'failed')
    return { state: 'insufficient', reason: 'MCP 返回业务失败' };
  const request = query
    .normalize('NFKC')
    .trim()
    .match(/^(?:请|帮我)?(?:调用|执行)\s*([\w.-]+)(?:\s*工具)?(.*)$/);
  if (!request) return uncertain;
  if (![evidence.alias, evidence.tool].includes(request[1]))
    return { state: 'insufficient', reason: '实际调用与指定工具不符' };
  // 仅加速明确的工具执行请求。复杂参数或额外分析要求交给语义判断。
  let rest = request[2]
    .trim()
    .replace(/^[,、:]+/, '')
    .trim();
  while (rest) {
    const pair = rest.match(
      /^([\w.-]+)\s*[,=:]\s*([\w.-]+)(?:\s*[,、]\s*|\s+|$)/,
    );
    if (!pair) return uncertain;
    if (String(observation.arguments?.[pair[1]] ?? '') !== pair[2])
      return { state: 'insufficient', reason: 'MCP 实际参数与请求不符' };
    rest = rest.slice(pair[0].length);
  }
  if (state === 'unknown' || evidence.truncated || observation.truncated)
    return uncertain;
  return {
    state: 'sufficient',
    reason:
      state === 'empty'
        ? '指定 MCP 工具成功返回空列表'
        : '指定 MCP 工具和参数匹配，已返回列表数据',
  };
}
