<script setup>
defineProps({ outputStats: Object, meta: Object, selected: Object });
</script>
<template>
  <details>
    <summary>查看输出指标</summary>
    <div class="output-stats">
      <div v-for="(value, label) in outputStats" :key="label">{{ label }}：{{ value }}</div>
    </div>
  </details>
  <details>
    <summary>查看最终输出</summary>
    <p v-if="meta.outputTruncated">日志仅保留回答预览，完整内容可在会话历史记录中查看。</p>
    <pre>{{ meta.finalOutput || selected.errorMessage || '未记录最终文本' }}</pre>
  </details>
</template>
