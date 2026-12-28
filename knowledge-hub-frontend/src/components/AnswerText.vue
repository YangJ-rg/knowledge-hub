<script setup>
import { t } from '../i18n';
import { computed } from 'vue';
import { answerRows } from '../lib/citationMarkers';

const props = defineProps({
  text: { type: String, default: '' },
  progress: { type: Function, default: undefined },
  compact: Boolean,
  markers: { type: Array, default: () => [] },
});
defineEmits(['cite']);

const lines = computed(() => {
  const text = props.progress?.() ?? props.text;
  const rows = props.compact ? answerRows(text) : text.split(/\r?\n/).map(text => ({ parts: [{ text }] }));
  const result = [];
  let paragraph = false;
  for (const row of rows) {
    if (props.compact && !row.code && !row.text.trim()) {
      paragraph = result.length > 0;
      continue;
    }
    result.push({ parts: row.parts, code: row.code, paragraph });
    paragraph = false;
  }
  return result;
});
</script>

<template>
  <p v-for="(line, index) in lines" :key="index" :class="{ 'paragraph-start': line.paragraph, 'code-line': line.code }">
    <template v-if="!line.parts.length">&nbsp;</template>
    <template v-for="(part, i) in line.parts" :key="i">
      <template v-if="!part.marker">{{ part.text || '\u00A0' }}</template>
      <button
        v-else-if="markers.includes(part.marker)"
        type="button"
        class="citation-number"
        :aria-label="t('content.source.view', { marker: part.marker })"
        @click="$emit('cite', part.marker)"
      >{{ part.text }}</button>
    </template>
  </p>
</template>

<style scoped>
p + p.paragraph-start {
  margin-top: 8px;
}
.code-line {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.citation-number {
  margin: 0 2px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  line-height: 1.55;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  color: #235fc3;
  background: #ebf3ff;
  cursor: pointer;
}
.citation-number:is(:hover, :focus-visible) { background: #d9e9ff; }
</style>
