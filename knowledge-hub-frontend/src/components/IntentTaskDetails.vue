<script setup>
import { computed } from 'vue';
const props = defineProps({ summary: { type: Object, default: null }, events: { type: Array, default: () => [] } });
const labels = { clarification: '待用户澄清', paused: '暂未执行', running: '进行中', succeeded: '已完成', failed: '未完成', skipped: '已跳过', waiting_input: '等待补充参数', insufficient_evidence: '证据不足', queued: '等待执行' };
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
    <summary>任务进度</summary>
    <ol aria-live="polite">
      <li v-for="task in tasks" :key="task.id">
        <span>{{ task.title }}</span><strong>{{ labels[task.status] || '等待执行' }}</strong>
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
