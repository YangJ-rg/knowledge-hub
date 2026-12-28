<script setup>
import { t, locale } from '../i18n';
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { requestJson } from '../lib/requests';

const props = defineProps({ card: { type: Object, required: true }, lazy: Boolean });
const emit = defineEmits(['compose']);
const frame = ref(null);
const host = ref(null);
const active = ref(false);
const height = ref(180);
const error = ref('');
const ready = ref(false);
const suggestion = ref('');
let current;

function dispose() {
  if (!current) return;
  const old = current;
  current = undefined;
  old.controller.abort();
  clearTimeout(old.timer);
  void old.bridge?.close().catch(() => {});
}

async function load() {
  dispose();
  const task = { controller: new AbortController() };
  current = task;
  ready.value = false;
  suggestion.value = '';
  error.value = '';
  const fail = (message) => {
    if (current !== task) return;
    dispose();
    error.value = message || (() => t('content.card.loadFailed'));
  };
  try {
    const card = props.card;
    const [{ AppBridge, PostMessageTransport }, data] = await Promise.all([
      import('@modelcontextprotocol/ext-apps/app-bridge'),
      requestJson(
        '/api/mcp/services/' +
          encodeURIComponent(card.serviceId) +
          '/app-resource',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(card),
          signal: task.controller.signal,
          timeoutMs: 20000,
        },
      ),
    ]);
    await nextTick();
    if (current !== task) return;
    const child = frame.value.contentWindow;
    const bridge = new AppBridge(
      null,
      { name: 'knowledge-hub', version: '1.0.0' },
      { message: { text: {} } },
      {
        hostContext: { theme: 'light', locale: locale.value, displayMode: 'inline' },
      },
    );
    task.bridge = bridge;
    bridge.onsizechange = ({ height: size }) => {
      if (current === task && Number.isFinite(size))
        height.value = Math.min(800, Math.max(80, Math.ceil(size)));
    };
    bridge.onmessage = async ({ content }) => {
      const text = content
        ?.filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('\n')
        .trim();
      if (current !== task || !text || text.length > 2000)
        return { isError: true };
      suggestion.value = text;
      return {};
    };
    bridge.oninitialized = async () => {
      if (current !== task || task.sent) return;
      task.sent = true;
      try {
        await bridge.sendToolInput({ arguments: data.input });
        await bridge.sendToolResult(data.result);
        if (current !== task) return;
        clearTimeout(task.timer);
        ready.value = true;
      } catch {
        fail(() => t('content.card.transferFailed'));
      }
    };
    await bridge.connect(new PostMessageTransport(child, child));
    if (current !== task) return;
    task.timer = setTimeout(() => fail(() => t('content.card.timeout')), 12000);
    frame.value.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">${data.html}`;
  } catch (err) {
    fail(err.message);
  }
}
watch(locale, (value) => {
  current?.bridge?.setHostContext?.({ theme: 'light', locale: value, displayMode: 'inline' });
});
watch([host, () => props.card.ticket], ([element], _, cleanup) => {
  if (!element) return;
  let observer;
  function activate() {
    observer?.disconnect();
    active.value = true;
    void load();
  }
  if (props.lazy && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) activate();
    }, { rootMargin: '320px' });
    observer.observe(element);
  } else activate();
  cleanup(() => {
    observer?.disconnect();
    active.value = false;
    dispose();
  });
}, { flush: 'post' });
onBeforeUnmount(dispose);
</script>

<template>
  <section ref="host" class="app-card" :aria-label="card.toolName">
    <div v-if="!active" :style="{minHeight: height + 'px'}"></div>
    <div v-else-if="error" role="alert">
      {{ typeof error === 'function' ? error() : error }} <button type="button" @click="load">{{ t('content.card.retry') }}</button>
    </div>
    <template v-else>
      <div v-if="!ready" role="status">{{ t('content.card.loading') }}</div>
      <iframe
        ref="frame"
        :key="card.ticket"
        sandbox="allow-scripts"
        referrerpolicy="no-referrer"
        :title="card.toolName"
        :style="{
          height: ready ? height + 'px' : '1px',
          visibility: ready ? 'visible' : 'hidden',
        }"
      />
      <div v-if="suggestion">
        {{ suggestion }}
        <button
          type="button"
          @click="
            emit('compose', suggestion);
            suggestion = '';
          "
        >
          {{ t('content.card.insert') }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.app-card {
  margin: 12px 0;
  width: 100%;
  max-width: 780px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 12px;
  overflow: hidden;
  background: white;
}
.app-card div {
  padding: 12px 16px;
  font-size: 14px;
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}
.app-card iframe {
  display: block;
  width: 100%;
  border: 0;
}
.app-card button {
  cursor: pointer;
  color: var(--el-color-primary);
  border: none;
  background: transparent;
}
</style>
