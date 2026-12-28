<script setup>
import { t, locale } from '../i18n';
import { apiErrorMessage } from '../lib/apiError';
import { computed } from 'vue';
import { ChevronDown, CircleCheck, CircleX, Wrench } from '@lucide/vue';

const props = defineProps({ call: { type: Object, required: true } });

const failed = computed(() => props.call.status === 'failed');
const title = computed(() => failed.value ? t('content.call.failed') : t('content.call.success'));

function pretty(value, emptyText = t('content.call.none')) {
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
      <span class="mcp-call-expand-label">{{ t('content.call.details') }}</span>
      <ChevronDown class="mcp-call-chevron" :size="16" aria-hidden="true" />
    </summary>

    <div class="mcp-call-body">
      <div v-if="failed" class="mcp-call-reason">
        <span>{{ t('content.call.reason') }}</span>
        <p>{{ apiErrorMessage(call.error, t('content.call.unknown')) }}</p>
      </div>
      <div class="mcp-call-meta">
        <span>{{ t('content.call.name') }}</span>
        <code>{{ call.tool }}</code>
      </div>
      <div class="mcp-call-io-grid">
        <section>
          <header><span>{{ t('content.call.input') }}</span><small v-if="locale === 'zh-CN'">INPUT</small></header>
          <pre>{{ pretty(call.arguments, '{}') }}</pre>
        </section>
        <section>
          <header><span>{{ t('content.call.output') }}</span><small v-if="locale === 'zh-CN'">OUTPUT</small></header>
          <pre>{{ pretty(call.output, failed ? t('content.call.noData') : t('content.call.empty')) }}</pre>
        </section>
      </div>
    </div>
  </details>
</template>

<style scoped>
summary, header { flex-wrap: wrap; overflow-wrap: anywhere; }
pre { max-width: 100%; overflow-x: auto; }
</style>
