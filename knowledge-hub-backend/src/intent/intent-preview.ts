import { mapCitationMarkers } from '../retrieval/citation-markers';
import type { AgentSecurityService } from '../security/agent-security.service';
import type { IntentPlan } from './intent.types';

/** 每轮独立缓冲。只发布连续的有序前缀，引用由最终汇总器统一编号。 */
export function orderedIntentPreview(
  plan: IntentPlan,
  security: Pick<AgentSecurityService, 'redactSecrets'>,
  emit: (text: string) => void,
) {
  const snapshots = new Map<string, { text: string; complete: boolean }>();
  let sent = '';
  return (id: string, text: string, complete: boolean) => {
    snapshots.set(id, { text, complete });
    const sections: string[] = [];
    for (const task of plan.tasks) {
      const item = snapshots.get(task.id);
      if (!item || !task.includeInFinal) break;
      // 不发送可能跨 token 的凭据、未闭合的英文串或局部引用。
      if (
        /-----BEGIN|\b(?:api[_-]?key|access[_-]?key|secret|password|token|bearer)\b/i.test(
          item.text,
        )
      )
        break;
      const text = (
        item.complete ? item.text : item.text.replace(/[a-zA-Z0-9_+/=~-]+$/, '')
      )
        .replace(/\[\d*$/, '')
        .trim();
      const body = mapCitationMarkers(text, () => '').trim();
      if (!body) break;
      sections.push(`${task.instruction}\n${body}`);
      if (!item.complete) break;
    }
    const preview = security.redactSecrets(sections.join('\n\n'));
    if (preview.length > sent.length && preview.startsWith(sent)) {
      sent = preview;
      emit(preview);
    }
  };
}
