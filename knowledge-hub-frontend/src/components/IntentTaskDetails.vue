<script setup>
import { t } from '../i18n';
import { computed } from 'vue';
const props = defineProps({ summary: { type: Object, default: null }, events: { type: Array, default: () => [] } });
const labels = computed(() => ({ clarification: t('content.task.clarify'), paused: t('content.task.paused'), running: t('content.task.running'), succeeded: t('content.task.completed'), failed: t('content.task.unfinished'), skipped: t('content.task.skipped'), waiting_input: t('content.task.input'), insufficient_evidence: t('content.source.insufficient'), queued: t('content.task.queued') }));
const tasks = computed(() => {
  const items = new Map((props.summary?.plan?.tasks ?? []).map(task => [task.id, { id: task.id, title: task.instruction, status: 'queued' }]));
  for (const event of props.events) {
    if (!event.taskId) continue;
    const previous = items.get(event.taskId);
    items.set(event.taskId, { id: event.taskId, title: previous?.title || event.message, status: event.status });
  }
  for (const result of props.summary?.results ?? []) {
    const task = items.get(result.taskId);
    if (task) task.status = result.status;
  }
  const plan = props.summary?.plan;
  if (props.summary?.status === 'clarification' || plan?.clarification) {
    if (items.size <= 1) return [];
    const related = plan?.clarification?.relatedTaskIds ?? [];
    for (const task of items.values()) {
      if (task.status === 'queued' || task.status === 'running') {
        task.status = !related.length || related.includes(task.id) ? 'clarification' : 'paused';
      }
    }
  }
  return [...items.values()];
});
</script>

<template>
  <details v-if="tasks.some(task => task.status !== 'succeeded')" class="intent-task-details" open>
    <summary>{{ t('content.task.progress') }}</summary>
    <ol aria-live="polite">
      <li v-for="task in tasks" :key="task.id">
        <span>{{ task.title }}</span><strong>{{ labels[task.status] || t('content.task.queued') }}</strong>
      </li>
    </ol>
  </details>
</template>

<style scoped>
.intent-task-details { margin: 12px 0; padding: 12px 16px; border: 1px solid var(--el-border-color-light, #e5e7eb); border-radius: 10px; font-size: 13px; }
summary { cursor: pointer; font-weight: 600; }
ol { padding-left: 20px; margin-bottom: 0; }
li { padding: 5px 0; }
strong { margin-left: 12px; color: var(--el-color-primary, #409eff); font-weight: 500; }
</style>
