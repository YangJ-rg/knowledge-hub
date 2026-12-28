import { onMounted, onUnmounted, ref } from 'vue';

export function useMobileLayout() {
  const query = window.matchMedia('(width < 768px)');
  const mobile = ref(query.matches);
  const update = (event) => { mobile.value = event.matches; };
  onMounted(() => query.addEventListener('change', update));
  onUnmounted(() => query.removeEventListener('change', update));
  return mobile;
}
