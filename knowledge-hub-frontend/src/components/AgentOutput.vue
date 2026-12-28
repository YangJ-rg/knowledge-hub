<script setup>
import { t, formatNumber } from '../i18n';
defineProps({ outputStats: Object, meta: Object, selected: Object });
</script>
<template>
  <details>
    <summary>{{ t('admin.log.showMetrics') }}</summary>
    <div class="output-stats">
      <div v-for="(value, label) in outputStats" :key="label">{{ t('admin.labelValue', { label, value: typeof value === 'number' ? formatNumber(value) : value }) }}</div>
    </div>
  </details>
  <details>
    <summary>{{ t('admin.log.showOutput') }}</summary>
    <p v-if="meta.outputTruncated">{{ t('admin.log.truncated') }}</p>
    <pre>{{ meta.finalOutput || selected.errorMessage || t('admin.log.noOutput') }}</pre>
  </details>
</template>

<style scoped>
.output-stats, summary { overflow-wrap: anywhere; }
pre { max-width: 100%; overflow-x: auto; }
</style>
