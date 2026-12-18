<script setup>
import { computed } from 'vue';
const props = defineProps({
  text: { type: String, default: '' },
  progress: { type: Function, default: undefined },
});
const lines = computed(() => (props.progress?.() ?? props.text).split('\n'));
</script>

<template>
  <p v-for="(line, index) in lines" :key="index">{{ line || '\u00A0' }}</p>
</template>
