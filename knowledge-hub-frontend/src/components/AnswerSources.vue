<script>
import { createQueue } from '../lib/requests';

// 多条历史回答同时进入视口时限制并行读取，不把结果缓存到会话或本地存储。
const enqueue = createQueue(4);
</script>

<script setup>
import { t, formatDate, formatNumber } from '../i18n';
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from 'vue';
import { BookOpen, ChevronDown, Code2, FileText, LocateFixed, RefreshCw } from '@lucide/vue';
import AnswerText from './AnswerText.vue';
import { answerRows } from '../lib/citationMarkers';

const props = defineProps({
  recordId: { type: String, required: true },
  text: { type: String, required: true },
});
const emit = defineEmits(['restricted']);
const host = ref(null);
const target = ref(null);
const count = ref(0);
const authorizedMarkers = ref([]);
const assessment = ref(null);
const rows = shallowRef([]);
const detail = shallowRef(null);
const busy = ref(false);
const error = ref(false);
const expanded = computed(() => rows.value.length > 0);
const inView = ref(false);
const active = ref(true);
const focused = ref(!document.hidden);
let controller;
let observer;
let detailTrigger;

const mentioned = computed(() => new Set(answerRows(props.text)
  .flatMap(row => row.parts.map(part => part.marker).filter(Boolean))));

const markers = computed(() => authorizedMarkers.value.filter(marker => mentioned.value.has(marker)));

function assessmentLabel(result) {
  if (result.insufficientEvidence === true) return t('content.source.insufficient');
  const level = { high: t('content.source.high'), medium: t('content.source.medium'), low: t('content.source.low') }[result.confidence];
  return level ? t('content.source.confidence', { level }) : '';
}

function locationLabel(source) {
  if (source.workbook) return '';
  if (source.kind === 'code') {
    const range = source.startLine && source.endLine ? t('content.source.lines', { start: source.startLine, end: source.endLine }) : '';
    return [source.relativePath, range].filter(Boolean).join(' · ');
  }
  return [source.headingPath, source.pageNumber > 0 ? t('content.source.page', { page: formatNumber(source.pageNumber) }) : ''].filter(Boolean).join(' · ');
}

function workbookLocation({ workbook }) {
  if (!workbook) return [];
  const parts = [];
  if (workbook.sheet) parts.push(t('content.source.workbookSheet', { sheet: workbook.sheet }));
  const key = workbook.range?.includes(':') ? 'content.source.workbookRange' : 'content.source.workbookCell';
  parts.push(workbook.range ? t(key, { range: workbook.range }) : t('content.source.workbookUnavailable'));
  return parts;
}

function openSource(event, item) {
  if (busy.value) return;
  detailTrigger = event.currentTarget;
  load('detail', item);
}

function closeSource() {
  detail.value = null;
  const trigger = detailTrigger;
  detailTrigger = null;
  nextTick(() => {
    if (trigger?.isConnected) trigger.focus();
  });
}

function versionLabel(source) {
  const date = source.updatedAt && new Date(source.updatedAt);
  const updated = date && Number.isFinite(date.getTime()) ? t('content.source.updated', { date: formatDate(date, { year: 'numeric', month: 'numeric', day: 'numeric' }) }) : '';
  const revision = source.sourceRevision != null ? t('content.source.revision', { revision: source.sourceRevision }) : '';
  return [source.repositoryName, revision, source.commitSha?.slice(0, 8), updated].filter(Boolean).join(' · ');
}

// 再次授权后按真实来源和版本匹配，避免列表过滤后下标变化导致打开另一条证据。
function sameSource(a, b) {
  return a.kind === b.kind && a.marker === b.marker && a.content === b.content &&
    (a.kind === 'document'
      ? a.documentId === b.documentId && a.chunkId === b.chunkId
      : a.repositoryId === b.repositoryId && a.relativePath === b.relativePath &&
        a.startLine === b.startLine && a.endLine === b.endLine &&
        a.commitSha === b.commitSha && a.sourceRevision === b.sourceRevision);
}

function clearSources() {
  controller?.abort();
  count.value = 0;
  authorizedMarkers.value = [];
  rows.value = [];
  detail.value = null;
  assessment.value = null;
  error.value = false;
  busy.value = false;
}

// 折叠时只保留计数与正文中确有对应关系的编号。展开或打开原文时重新验权。
async function load(mode = 'summary', selected) {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const url = '/api/chat/qa-records/' + encodeURIComponent(props.recordId) + '/sources' +
    (mode === 'summary' ? '?summary=true' : '');
  busy.value = true;
  error.value = false;
  try {
    const result = await enqueue(async () => {
      signal.throwIfAborted();
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        cache: 'no-store',
      });
      if ([401, 403, 404].includes(response.status)) return { restricted: true };
      if (!response.ok) throw new Error(t('content.source.unavailable'));
      return response.json();
    });
    if (signal.aborted) return;
    if (result?.restricted) {
      clearSources();
      emit('restricted', props.recordId);
      return;
    }
    if (!Array.isArray(result?.sources)) throw new Error(t('content.source.invalid'));
    const available = result.sources;
    // 编号必须来自原记录且一一对应，绝不根据展示顺序补号。
    const frequencies = new Map();
    for (const { marker } of available) {
      if (marker) frequencies.set(marker, (frequencies.get(marker) || 0) + 1);
    }
    authorizedMarkers.value = [...frequencies.keys()].filter(marker => frequencies.get(marker) === 1);
    count.value = available.length;
    assessment.value = {
      insufficientEvidence: result.insufficientEvidence,
      confidence: result.confidence,
    };
    if (mode === 'summary') {
      rows.value = [];
      return;
    }
    const items = available.map(source => ({ ...source, marker: authorizedMarkers.value.includes(source.marker) ? source.marker : null }));
    if (mode === 'list' || expanded.value) rows.value = items;
    if (mode === 'detail') {
      detail.value = items.find(item => typeof selected === 'string'
        ? item.marker === selected : sameSource(item, selected)) ?? null;
      if (!detail.value) error.value = true;
    }
  } catch {
    if (signal.aborted) return;
    clearSources();
    error.value = true;
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}

function toggle() {
  if (busy.value) return;
  if (expanded.value) {
    rows.value = [];
    return;
  }
  void load('list');
}

function activate() { active.value = true; }
function deactivate() { active.value = false; }
function blur() { focused.value = false; }
function focus() { focused.value = !document.hidden; }

watch([() => props.recordId, inView, active, focused], () => {
  clearSources();
  if (active.value && inView.value && focused.value) void load();
}, { flush: 'sync' });

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') inView.value = true;
  else {
    observer = new IntersectionObserver(entries => {
      inView.value = entries.at(-1).isIntersecting;
    });
    observer.observe(host.value);
  }
  document.addEventListener('visibilitychange', focus);
  window.addEventListener('blur', blur);
  window.addEventListener('focus', focus);
});
onActivated(activate);
onDeactivated(deactivate);
onBeforeUnmount(() => {
  observer?.disconnect();
  clearSources();
  document.removeEventListener('visibilitychange', focus);
  window.removeEventListener('blur', blur);
  window.removeEventListener('focus', focus);
});

function revealMatch() {
  nextTick(() => target.value?.scrollIntoView({ block: target.value.offsetHeight > window.innerHeight / 2 ? 'start' : 'center' }));
}
</script>

<template>
  <div ref="host" class="answer-with-sources">
    <AnswerText :text="text" compact :markers="markers" @cite="load('detail', $event)" />
    <div v-if="count || error" class="source-panel" :aria-busy="busy">
      <button v-if="count" type="button" class="source-toggle" :aria-expanded="expanded" :aria-disabled="busy" @click="toggle">
        <BookOpen :size="15" />
        <span>{{ t('content.source.references') }}</span>
        <span class="source-count">{{ formatNumber(count) }}</span>
        <span v-if="assessment && assessmentLabel(assessment)" class="source-assessment">{{ assessmentLabel(assessment) }}</span>
        <RefreshCw v-if="busy" :size="14" :aria-label="t('content.source.checking')" />
        <ChevronDown v-else :size="14" :class="{ rotated: expanded }" />
      </button>
      <button v-if="error" type="button" class="source-retry" @click="load()">
        <RefreshCw :size="13" /> {{ t('content.source.retry') }}
      </button>
      <ol v-if="expanded" class="source-list">
        <li v-for="(item, i) in rows" :key="i">
          <div class="source-label">
            <component :is="item.kind === 'code' ? Code2 : FileText" :size="14" />
            {{ item.kind === 'code' ? t('content.source.code') : t('content.source.document') }}
            <span v-if="markers.includes(item.marker)" class="source-cited">{{ t('content.source.cited', { marker: item.marker }) }}</span>
            <span v-else>{{ t('content.source.retrieved') }}</span>
          </div>
          <strong>{{ item.title }}</strong>
          <div v-if="item.workbook" class="source-meta workbook-location">
            <span v-for="part in workbookLocation(item)" :key="part">{{ part }}</span>
          </div>
          <div v-else-if="locationLabel(item)" class="source-meta">{{ locationLabel(item) }}</div>
          <div v-if="versionLabel(item)" class="source-meta">{{ versionLabel(item) }}</div>
          <div v-if="item.content" class="source-preview">{{ item.content }}</div>
          <button
            type="button"
            class="source-open"
            :aria-expanded="Boolean(detail && sameSource(detail, item))"
            :aria-disabled="busy"
            @click="openSource($event, item)"
          >
            <LocateFixed :size="14" />
            {{ item.workbook ? t('content.source.showWorkbookCitation') : !item.context?.match ? t('content.source.snippet') : item.kind === 'code' ? t('content.source.locateCode') : t('content.source.locateText') }}
          </button>
        </li>
      </ol>
    </div>
    <el-drawer
      v-if="detail"
      :model-value="true"
      append-to-body
      size="min(92vw, 650px)"
      class="citation-drawer"
      @close="closeSource"
      @opened="revealMatch"
    >
      <template #header>
        <div class="viewer-title">
          <strong>{{ detail.title }}</strong>
          <div v-if="detail.workbook" class="workbook-location">
            <span v-for="part in workbookLocation(detail)" :key="part">{{ part }}</span>
          </div>
          <span v-else-if="locationLabel(detail)">{{ locationLabel(detail) }}</span>
          <span v-if="versionLabel(detail)">{{ versionLabel(detail) }}</span>
        </div>
      </template>
      <section class="source-detail">
        <div class="source-label">
          <span v-if="markers.includes(detail.marker)" class="source-cited">{{ t('content.source.cited', { marker: detail.marker }) }}</span>
          <span v-else>{{ t('content.source.retrieved') }}</span>
          <span>{{ detail.kind === 'code' ? t('content.source.staticCode') : t('content.source.documentExcerpt') }}</span>
        </div>
        <div v-if="!detail.context?.match" class="source-fallback">
          {{ t('content.source.fallback') }}
        </div>
        <pre v-if="detail.kind === 'code' && detail.context?.match && detail.startLine" ref="target" class="source-code"><code
          v-for="(line, index) in detail.context.match.split(/\r?\n/)" :key="index"
        ><span>{{ detail.startLine + index }}</span>{{ line }}</code></pre>
        <div v-else-if="detail.context?.match" class="source-document">{{ detail.context.before }}<mark ref="target">{{ detail.context.match }}</mark>{{ detail.context.after }}</div>
        <div v-else class="source-document">{{ detail.content }}</div>
      </section>
    </el-drawer>
  </div>
</template>

<style scoped>
.source-panel .source-toggle, .source-detail .source-label { flex-wrap: wrap; max-width: 100%; white-space: normal; }
.answer-with-sources, .viewer-title { overflow-wrap: anywhere; }
.workbook-location { display: flex; flex-wrap: wrap; gap: 4px 10px; min-width: 0; }
.workbook-location span { overflow-wrap: anywhere; min-width: 0; }
@media (width < 768px) {
  .source-panel .source-toggle, .source-panel .source-open { min-height: 44px; min-width: 44px; }
}
.source-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: start;
  gap: 8px;
  margin-top: 12px;
  color: #405777;
  font-size: 12px;
  line-height: 1.55;
}
.source-panel button, .source-label {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font: inherit;
}
.source-panel button {
  padding: 5px 0;
  border: 0;
  background: none;
  color: #245fc6;
  cursor: pointer;
}
.source-panel button[aria-disabled="true"] { cursor: wait; }
.source-panel button:hover { color: #184599; }
.source-panel .source-toggle {
  padding: 5px 9px;
  border: 1px solid #dce7f7;
  border-radius: 9px;
  background: #f6f9ff;
  color: #315175;
  font-weight: 500;
  max-width: 100%;
}
.source-toggle:hover, .source-toggle[aria-expanded=true] { background: #edf4fe; }
.source-count { color: #235fc3; font-weight: 600; }
.source-assessment { border-left: 1px solid #dce3ef; padding-left: 8px; color: #63738b; }
.rotated { transform: rotate(180deg); }
.source-list {
  margin: 0;
  padding: 0 14px;
  list-style: none;
  width: min(100%, 720px);
  min-width: 0;
  border: 1px solid #e1e8f3;
  border-radius: 12px;
  overflow-wrap: anywhere;
}
.source-list li { padding: 12px 0 6px; }
.source-list li + li { border-top: 1px solid #edf1f6; }
.source-list strong { display: block; margin: 4px 0 2px; color: #253247; font-size: 14px; }
.source-label, .source-meta { color: #62738a; font-size: 12px; }
.source-label span { padding: 1px 6px; background: #f1f4f8; border-radius: 5px; }
.source-label .source-cited { background: #ebf3ff; color: #235fc3; }
.source-preview {
  display: -webkit-box;
  margin: 7px 0 2px;
  overflow: hidden;
  color: #414e62;
  font-size: 13px;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}
.source-detail { padding: 20px; }
.source-fallback { margin-top: 14px; font-size: 13px; color: #7a5525; }
.source-document {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-top: 16px;
  color: #37475d;
  font-size: 15px;
  line-height: 1.9;
}
.source-document mark { background: #fff0b5; color: #423413; }
.source-code {
  margin: 16px 0;
  padding: 12px 0;
  overflow: auto;
  background: #f4f7fb;
  color: #1d3556;
  font: 13px/1.8 ui-monospace, monospace;
  border-radius: 9px;
}
.source-code code { display: block; }
.source-code span {
  display: inline-block;
  user-select: none;
  min-width: 4.5em;
  padding: 0 12px;
  color: #65768d;
  border-right: 1px solid #dfe6ee;
  margin-right: 12px;
  text-align: right;
}
@media (max-width: 600px) {
  .source-detail { padding: 14px; }
}
</style>
