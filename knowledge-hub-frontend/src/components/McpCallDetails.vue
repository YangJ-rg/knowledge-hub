<script setup>
import { computed } from 'vue';
import { ChevronDown, CircleCheck, CircleX, Wrench } from '@lucide/vue';

const props = defineProps({ call: { type: Object, required: true } });

const failed = computed(() => props.call.status === 'failed');
const title = computed(() => failed.value ? 'MCP 调用失败' : 'MCP 调用成功');

function pretty(value, emptyText = '无') {
  if (value == null || value === '') return emptyText;
  if (typeof value === 'string') {
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
  }
  return JSON.stringify(value, null, 2);
}
</script>

<template>
  <details class="mcp-call-details" :class="failed ? 'is-failed' : 'is-success'">
    <summary>
      <span class="mcp-call-state" aria-hidden="true">
        <CircleX v-if="failed" :size="17" />
        <CircleCheck v-else :size="17" />
      </span>
      <span class="mcp-call-summary-copy">
        <strong>{{ title }}</strong>
        <small><Wrench :size="13" /> {{ call.tool }}</small>
      </span>
      <span class="mcp-call-expand-label">查看详情</span>
      <ChevronDown class="mcp-call-chevron" :size="16" aria-hidden="true" />
    </summary>

    <div class="mcp-call-body">
      <div v-if="failed" class="mcp-call-reason">
        <span>失败原因</span>
        <p>{{ call.error || 'MCP 服务未返回明确的失败原因' }}</p>
      </div>
      <div class="mcp-call-meta">
        <span>工具名称</span>
        <code>{{ call.tool }}</code>
      </div>
      <div class="mcp-call-io-grid">
        <section>
          <header><span>入参</span><small>INPUT</small></header>
          <pre>{{ pretty(call.arguments, '{}') }}</pre>
        </section>
        <section>
          <header><span>出参</span><small>OUTPUT</small></header>
          <pre>{{ pretty(call.output, failed ? '无返回数据' : '空结果') }}</pre>
        </section>
      </div>
    </div>
  </details>
</template>
