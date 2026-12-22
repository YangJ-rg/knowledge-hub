import type { IntentPlan, IntentTask } from './intent.types';
import { validateIntentPlan } from './intent-plan-validator';

import {
  inspect,
  matches,
  actionPatterns,
  compare,
  summary,
  memory,
  external,
  negative,
  type Action,
  type Demand,
} from './intent-requirements';
type Rules = IntentPlan['outputRequirements'];
const protectedTask = (t: IntentTask) =>
  t.type === 'memory_update' || t.type === 'business_query';
const nextId = (plan: IntentPlan) =>
  Array.from({ length: 6 }, (_, i) => 't' + (i + 1)).find(
    (id) => !plan.tasks.some((t) => t.id === id),
  )!;
function clarify(plan: IntentPlan, question: string): IntentPlan {
  return {
    ...plan,
    clarification: { question, relatedTaskIds: plan.tasks.map((t) => t.id) },
  };
}

export function inspectPlan(original: string, base: IntentPlan) {
  const start = performance.now();
  const request = inspect(original);
  const { rules, subject, demands, active, excluded, masked } = request;
  const plan = structuredClone(base);
  const before = plan.tasks.slice();
  const constraintKeys = Object.keys(rules) as (keyof Rules)[];
  const constraints = constraintKeys.filter(
    (key) => plan.outputRequirements[key] !== rules[key],
  );
  const queries = before.filter((t) => t.type === 'knowledge_query');
  const names = subject?.names ?? [];
  const missingNames = names.filter(
    (n) => !queries.some((t) => (t.input.text || t.instruction).includes(n)),
  );
  const used = new Set<string>();
  const counts = new Map<Action, number>();
  for (const d of demands) counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
  const missing = demands.filter((d) => {
    const found = before.find(
      (t) =>
        (!used.has(t.id) ||
          (['compare', 'analysis', 'summarize'].includes(d.kind) &&
            actionPatterns[d.kind].test(t.instruction))) &&
        matches(t, d) &&
        (counts.get(d.kind) === 1 || t.sourceText.includes(d.text)),
    );
    if (found) used.add(found.id);
    return !found;
  });
  const total = demands.length + names.length + constraintKeys.length;
  const misses = missing.length + missingNames.length + constraints.length;
  const metrics = {
    intent_coverage: total
      ? Number(((total - misses) / total).toFixed(4))
      : null,
    missing_action_count: missing.length,
    missing_entity_count: missingNames.length,
    missing_constraint_count: constraints.length,
    intent_rule_repair: false,
    intent_llm_repair: false,
    intent_validation_ms: 0,
    intent_repair_ms: 0,
    intent_complete: false,
  };
  const finish = (result: IntentPlan, remaining: Demand[] = []) => {
    metrics.intent_validation_ms = Number(
      (performance.now() - start).toFixed(3),
    );
    metrics.intent_complete = !remaining.length && !result.clarification;
    return { plan: result, remaining, metrics };
  };
  if (plan.clarification) return finish(plan);
  for (const t of before) {
    const pattern = actionPatterns[t.type as Action];
    const quote = t.sourceText.trim().replace(/[。！？!?]+$/u, '');
    const sourceStart = original.indexOf(t.sourceText);
    const maskedSource =
      sourceStart < 0
        ? ''
        : masked.slice(sourceStart, sourceStart + t.sourceText.length).trim();
    const prohibited =
      pattern &&
      !pattern.test(active) &&
      (pattern.test(excluded) ||
        (pattern.test(original) && !pattern.test(masked)));
    if (
      prohibited ||
      (protectedTask(t) &&
        excluded
          .split('\n')
          .some((text) => text && t.sourceText.includes(text))) ||
      (protectedTask(t) &&
        (!original.includes(t.sourceText) ||
          !maskedSource ||
          (t.type === 'memory_update' &&
            memory.test(t.sourceText) &&
            !memory.test(maskedSource)) ||
          (t.type === 'business_query' &&
            external.test(t.sourceText) &&
            !external.test(maskedSource)) ||
          excluded.includes(quote) ||
          negative.test(maskedSource)))
    )
      return finish(
        clarify(plan, '任务中包含被否定或引用的操作，请确认需要执行的要求。'),
      );
  }
  const changes = () => {
    metrics.intent_rule_repair = true;
  };
  if (constraints.length) {
    Object.assign(plan.outputRequirements, rules);
    changes();
  }
  for (const [key, pattern] of [
    ['format', /JSON|表格|列表|分点/i],
    ['language', /英文|英语|中文|日语|法语/],
    ['style', /简洁|简要|详细/],
  ] as const) {
    if (
      pattern.test(excluded) &&
      !pattern.test(active) &&
      plan.outputRequirements[key] != null
    ) {
      delete plan.outputRequirements[key];
      changes();
    }
  }
  if (missingNames.length && subject) {
    if (
      !queries.length ||
      queries.some(
        (t) =>
          t.type !== 'knowledge_query' ||
          t.parameters.scope === 'code' ||
          t.dependsOn.length,
      ) ||
      before.some(protectedTask) ||
      plan.tasks.length + missingNames.length > 5
    )
      return finish(clarify(base, '请确认要分别查询的对象，或分批提问。'));
    const references = queries.map((t) => t.id);
    if (
      !queries.some((q) =>
        names.some((n) => (q.input.text || q.instruction).includes(n)),
      )
    )
      return finish(clarify(base, '请确认本次要查询的对象。'));
    for (const name of missingNames) {
      const id = nextId(plan);
      const text = name + '的' + subject.fact;
      const query: IntentTask = {
        id,
        type: 'knowledge_query',
        sourceText: name,
        instruction: text,
        input: { text },
        dependsOn: [],
        parameters: { scope: 'document' },
        includeInFinal: queries.some((q) => q.includeInFinal),
      };
      plan.tasks.splice(plan.tasks.indexOf(queries.at(-1)!) + 1, 0, query);
      queries.push(query);
      for (const task of before) {
        if (
          references.every((ref) => task.dependsOn.includes(ref)) &&
          (!task.input.fromTaskIds?.length ||
            references.every((ref) => task.input.fromTaskIds!.includes(ref)))
        ) {
          task.dependsOn.push(id);
          if (task.input.fromTaskIds?.length) task.input.fromTaskIds.push(id);
        }
      }
    }
    changes();
  }
  // 依赖决定调度顺序，fromTaskIds 才决定模型收到哪些前置结果。
  for (const t of before) {
    if (
      !['summarize', 'translate', 'general_qa', 'write'].includes(t.type) ||
      t.input.text?.trim()
    )
      continue;
    const refs = t.dependsOn.filter(
      (id) => !before.some((prev) => prev.id === id && protectedTask(prev)),
    );
    if (
      refs.length &&
      !t.input.fromTaskIds?.length &&
      refs.length === t.dependsOn.length
    ) {
      t.input = { fromTaskIds: [...refs] };
      changes();
    }
  }
  // 查询后的汇总/比较必须实际收到查询内容，不能只安排执行顺序。
  const aggregate = before.find(
    (t) =>
      ['summarize', 'general_qa', 'write'].includes(t.type) &&
      (compare.test(t.instruction) || summary.test(t.instruction)),
  );
  if (
    aggregate &&
    queries.length &&
    !before.some(protectedTask) &&
    !aggregate.input.text?.trim() &&
    !aggregate.dependsOn.length &&
    queries.every(
      (q) =>
        !q.dependsOn.length &&
        original.indexOf(q.sourceText) < original.indexOf(aggregate.sourceText),
    ) &&
    (subject || queries.length === 1)
  ) {
    const ids = queries.map((t) => t.id);
    aggregate.input = { fromTaskIds: ids };
    aggregate.dependsOn = [...ids];
    changes();
  }
  if (
    subject &&
    aggregate &&
    compare.test(aggregate.instruction) &&
    !aggregate.input.text?.trim() &&
    aggregate.dependsOn.every((id) => queries.some((q) => q.id === id)) &&
    queries.every((q) => !q.dependsOn.length) &&
    !before.some(protectedTask)
  ) {
    const ids = queries.map((t) => t.id);
    if (ids.some((id) => !aggregate.input.fromTaskIds?.includes(id))) {
      aggregate.input = { fromTaskIds: ids };
      aggregate.dependsOn = [...ids];
      changes();
    }
  }
  const unresolved: Demand[] = [];
  const comparisonText =
    /^(?:再|并|进行|用表格|使用表格)*(?:比较|对比)(?:一下|结果|两者|两人|差异|区别)?$/;
  const keepIntermediate =
    /同时展示|保留原文|中英对照|也要展示|分别展示|并列展示|保留中文|同时输出/.test(
      masked,
    );
  for (const d of missing) {
    // 在相同输入上合并连续的比较和总结，避免查询、比较、总结、翻译形成四层依赖。
    if (
      subject &&
      !before.some(protectedTask) &&
      !keepIntermediate &&
      !unresolved.length
    ) {
      const combined = plan.tasks.find(
        (t) =>
          (t.type === 'summarize' || t.type === 'general_qa') &&
          queries.every((q) => t.input.fromTaskIds?.includes(q.id)) &&
          ((d.kind === 'compare' &&
            comparisonText.test(d.text) &&
            t.type === 'summarize') ||
            (d.kind === 'summarize' &&
              compare.test(t.instruction) &&
              comparisonText.test(t.sourceText))),
      );
      if (combined) {
        const first = Math.min(
          original.indexOf(combined.sourceText),
          original.indexOf(d.text),
        );
        const last = Math.max(
          original.indexOf(combined.sourceText) + combined.sourceText.length,
          original.indexOf(d.text) + d.text.length,
        );
        const span = original.slice(first, last);
        if (
          first >= 0 &&
          original.includes(d.text) &&
          /^[，,。；;\s]*(?:然后|再|并|并且|接着)?$/.test(
            span.replace(combined.sourceText, '').replace(d.text, ''),
          )
        ) {
          plan.tasks[plan.tasks.indexOf(combined)] = {
            ...combined,
            type: 'summarize',
            parameters: {},
            instruction: span,
            sourceText: span,
          };
          changes();
          continue;
        }
      }
    }
    // 原计划已包含末尾翻译，但遗漏中间的总结时，先插入总结再重连翻译输入。
    const translation =
      d.kind === 'summarize' &&
      before.find(
        (t) =>
          t.type === 'translate' &&
          t.includeInFinal &&
          t.input.fromTaskIds?.length &&
          original.indexOf(t.sourceText) > original.indexOf(d.text),
      );
    const outputs = translation
      ? plan.tasks.filter((t) => translation.input.fromTaskIds?.includes(t.id))
      : plan.tasks.filter((t) => t.includeInFinal && !protectedTask(t));
    const comparison =
      d.kind === 'compare' &&
      subject &&
      outputs.length > 1 &&
      outputs.every((t): boolean => t.type === 'knowledge_query') &&
      comparisonText.test(d.text);
    const simple =
      comparison ||
      d.kind === 'summarize' ||
      (d.kind === 'translate' && d.language);
    if (
      !simple ||
      (demands.length === 1 && d.text === original.trim()) ||
      (d.kind === 'translate' && before.some((t) => t.type === 'translate')) ||
      !outputs.length ||
      plan.tasks.length >= 5 ||
      before.some(protectedTask) ||
      !original.includes(d.text) ||
      (d.kind === 'translate' &&
        /[「“`"]/.test(
          original
            .slice(original.indexOf(d.text) + d.text.length)
            .trim()
            .slice(0, 1),
        )) ||
      unresolved.length ||
      outputs.some(
        (t) =>
          original.indexOf(t.sourceText) > original.indexOf(d.text) ||
          t.type === 'translate',
      ) ||
      (!comparison &&
        !/^(?:并|再|请|帮我|简要|将|把|结果|上述|以上|内容|其|它)*(?:总结|概括|归纳|翻译|译成|译为)/.test(
          d.text,
        ))
    ) {
      unresolved.push(d);
      continue;
    }
    const ids = outputs.map((t) => t.id);
    if (translation) {
      const id = nextId(plan);
      plan.tasks.splice(plan.tasks.indexOf(translation), 0, {
        id,
        type: 'summarize',
        instruction: d.text,
        sourceText: d.text,
        dependsOn: ids,
        input: { fromTaskIds: ids },
        parameters: {},
        includeInFinal: false,
      });
      translation.dependsOn = [
        ...translation.dependsOn.filter((ref) => !ids.includes(ref)),
        id,
      ];
      translation.input = { fromTaskIds: [id] };
      changes();
      continue;
    }
    if (!keepIntermediate) outputs.forEach((t) => (t.includeInFinal = false));
    const common = {
      id: nextId(plan),
      instruction: d.text,
      sourceText: d.text,
      dependsOn: ids,
      input: { fromTaskIds: ids },
      includeInFinal: true,
    };
    plan.tasks.push(
      comparison
        ? { ...common, type: 'general_qa', parameters: {} }
        : d.kind === 'translate'
          ? {
              ...common,
              type: 'translate',
              parameters: { targetLanguage: d.language! },
            }
          : { ...common, type: 'summarize', parameters: {} },
    );
    changes();
  }
  if (
    unresolved.some((d) => ['memory_update', 'business_query'].includes(d.kind))
  )
    return finish(clarify(base, '请明确需要执行的业务调用或记忆操作。'));
  if (!unresolved.length && !before.some(protectedTask)) {
    const visible = new Set(
      plan.tasks.filter((t) => t.includeInFinal).map((t) => t.id),
    );
    for (let i = 0; i < 3; i++)
      for (const t of plan.tasks)
        if (visible.has(t.id))
          t.input.fromTaskIds?.forEach((id) => visible.add(id));
    if (
      plan.tasks.some((t) => t.type !== 'memory_update' && !visible.has(t.id))
    )
      return finish(
        clarify(base, '请确认需要展示哪些结果，以及各步骤应使用哪些输入。'),
      );
  }
  try {
    return finish(validateIntentPlan(plan), unresolved);
  } catch {
    return finish(clarify(base, '任务数量或依赖层级超出限制，请分步提问。'));
  }
}

type Inspection = ReturnType<typeof inspectPlan>;
export function finalCoveragePlan(check: Inspection) {
  if (!check.remaining.length) return check.plan;
  // 普通单任务会丢弃计划并沿用完整原文，不为标签差异新增澄清。
  if (
    check.plan.tasks.length === 1 &&
    !protectedTask(check.plan.tasks[0]) &&
    check.remaining.length === 1 &&
    check.metrics.intent_coverage === 0 &&
    !check.metrics.missing_entity_count &&
    !check.metrics.missing_constraint_count
  )
    return check.plan;
  const labels: Record<Action, string> = {
    summarize: '总结',
    translate: '翻译',
    compare: '对比',
    analysis: '分析',
    write: '写作',
    knowledge_query: '查询',
    business_query: '业务查询',
    memory_update: '记忆操作',
  };
  return clarify(
    check.plan,
    '请确认' +
      [...new Set(check.remaining.map((d) => labels[d.kind]))].join('、') +
      '所需的对象或输入，以便完整执行。',
  );
}

// 二次解析只允许追加只读文本处理，不得改写已确认的查询、授权、参数和检索范围。
export function acceptRepair(
  original: string,
  check: Inspection,
  candidate: unknown,
) {
  const result = validateIntentPlan(candidate);
  const originalTasks = check.plan.tasks;
  if (
    result.clarification ||
    result.tasks.length <= originalTasks.length ||
    originalTasks.some(protectedTask)
  )
    return;
  for (const t of originalTasks) {
    const changed = result.tasks.find((task) => task.id === t.id);
    if (
      !changed ||
      JSON.stringify({ ...changed, includeInFinal: t.includeInFinal }) !==
        JSON.stringify(t)
    )
      return;
  }
  const extras = result.tasks.filter(
    (t) => !originalTasks.some((prev) => prev.id === t.id),
  );
  if (
    extras.length > check.remaining.length ||
    extras.some(
      (t) =>
        !['write', 'summarize', 'general_qa', 'translate'].includes(t.type) ||
        !t.input.fromTaskIds?.length ||
        !original.includes(t.sourceText) ||
        !check.remaining.some(
          (d) => matches(t, d) && d.text.includes(t.sourceText),
        ),
    )
  )
    return;

  result.outputRequirements = check.plan.outputRequirements;
  const verified = inspectPlan(original, result);
  if (verified.metrics.intent_complete && !verified.metrics.intent_rule_repair)
    return verified.plan;
}
