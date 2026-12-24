<script setup>
import { computed } from 'vue';

const props = defineProps({
  text: { type: String, default: '' },
  progress: { type: Function, default: undefined },
  compact: Boolean,
});

const lines = computed(() => {
  const rows = (props.progress?.() ?? props.text).split(/\r?\n/);
  const result = [];
  let paragraph = false;
  let fence = '';
  for (const text of rows) {
    if (props.compact) {
      // 正文空行只标记段落边界，代码块保留原有空行。
      if (!fence && !text.trim()) {
        paragraph = result.length > 0;
        continue;
      }
      const marker = text.match(/^\s*(```+|~~~+)/)?.[1];
      if (marker && !fence) fence = marker;
      else if (marker?.startsWith(fence) && text.trim() === marker) fence = '';
    }
    result.push({ text, paragraph });
    paragraph = false;
  }
  return result;
});
</script>

<template>
  <p v-for="(line, index) in lines" :key="index" :class="{ 'paragraph-start': line.paragraph }">
    {{ line.text || '\u00A0' }}
  </p>
</template>

<style scoped>
p + p.paragraph-start {
  margin-top: 8px;
}
</style>
