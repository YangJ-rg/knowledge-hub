<script setup>
import { t, locale, formatNumber } from '../i18n';
import { apiErrorMessage } from '../lib/apiError';
import { ref, computed, nextTick, onMounted, onUnmounted } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { getAuthSession } from '../lib/auth';
import { fetchBoundOriginal } from '../lib/workbookOriginal';
defineProps({ manage: Boolean, appendTo: String });
const emit = defineEmits(['changed', 'scope-invalidated']);
const visible = ref(false),
  tab = ref('quality'),
  data = ref(null),
  busy = ref(false),
  source = ref(null),
  term = ref(''),
  target = ref({});
let revision = 0;
const mode = ref('analysis');
const evidenceState = ref('');
const relationLabel = ref('');
const fromAnalysis = ref(false);
const originalButton = ref(null);
const pdfUrl = ref('');
const pdfPage = ref(null);
const originalLoading = ref(false);
const originalFailed = ref(false);
let originalController;
let relationId;
let returnFocus;
let evidenceController;
let analysisController;
let recheckTimer;
let evidenceOwner = '';
const identity = () => String(getAuthSession()?.user?.id ?? '');
const freshRead = { cache: 'reload', handleAuthErrorsLocally: true };
async function request(url, options) {
  const res = await fetch(url, options).catch(() => {
    throw new Error(t('core.network'));
  });
  if (!res.ok)
    throw Object.assign(new Error(
      apiErrorMessage((await res.json().catch(() => null))?.message, t('core.graph.readError')),
    ), { status: res.status });
  return res.json();
}
async function open(id) {
  if (id) return openRelation(id, '', undefined, visible.value && mode.value === 'analysis');
  stopEvidence();
  analysisController?.abort();
  const controller = new AbortController();
  analysisController = controller;
  const run = ++revision;
  mode.value = 'analysis';
  visible.value = true;
  source.value = null;
  busy.value = true;
  try {
    const result = await request('/api/graph/insights', { ...freshRead, signal: controller.signal });
    if (run === revision) data.value = result;
  } catch (e) {
    if (run === revision) {
      if ([401, 403].includes(e.status)) emit('scope-invalidated');
      else ElMessage.error(e.message);
    }
  } finally {
    if (run === revision) busy.value = false;
  }
}

function stopEvidence() {
  closeOriginal();
  clearTimeout(recheckTimer);
  evidenceController?.abort();
  evidenceController = undefined;
  relationId = undefined;
  source.value = null;
  relationLabel.value = '';
  evidenceState.value = '';
}

function close() {
  ++revision;
  analysisController?.abort();
  analysisController = undefined;
  stopEvidence();
  busy.value = false;
  data.value = null;
  target.value = {};
  term.value = '';
  visible.value = false;
}

function restoreFocus() {
  if (visible.value) return;
  if (returnFocus?.isConnected) returnFocus.focus();
  returnFocus = undefined;
}

function openRelation(id, label = '', trigger, backToAnalysis = false) {
  stopEvidence();
  analysisController?.abort();
  ++revision;
  returnFocus = trigger || document.activeElement;
  mode.value = 'evidence';
  fromAnalysis.value = backToAnalysis;
  data.value = null;
  visible.value = true;
  busy.value = false;
  evidenceOwner = identity();
  relationId = id;
  relationLabel.value = label;
  if (!id) evidenceState.value = 'noEvidence';
  else return refreshEvidence(true);
}

function closeOriginal(restoreFocus = false) {
  originalController?.abort();
  originalController = undefined;
  originalLoading.value = false;
  originalFailed.value = false;
  if (pdfUrl.value) URL.revokeObjectURL(pdfUrl.value);
  pdfUrl.value = '';
  pdfPage.value = null;
  if (restoreFocus) nextTick(() => originalButton.value?.$el?.focus());
}

async function refreshEvidence(clear = false) {
  if (!visible.value || mode.value !== 'evidence' || !relationId) return;
  clearTimeout(recheckTimer);
  evidenceController?.abort();
  if (identity() !== evidenceOwner) {
    stopEvidence();
    busy.value = false;
    evidenceState.value = 'evidenceUnavailable';
    emit('scope-invalidated');
    return;
  }
  const previous = source.value;
  if (clear) source.value = null;
  const controller = new AbortController();
  evidenceController = controller;
  const run = ++revision;
  const current = () => run === revision && !controller.signal.aborted && visible.value;
  const options = { ...freshRead, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) };
  busy.value = clear;
  try {
    const result = await request('/api/graph/evidence?id=' + encodeURIComponent(relationId), options);
    if (!current()) return;
    if (identity() !== evidenceOwner) throw new Error('Session changed');
    if (pdfUrl.value && (result.doc !== previous?.doc || result.page !== previous?.page)) closeOriginal();
    source.value = result;
    evidenceState.value = '';
    recheckTimer = setTimeout(() => void refreshEvidence(), 5000);
    return { result, run, signal: controller.signal };
  } catch (error) {
    if (!current()) return;
    closeOriginal();
    source.value = null;
    relationLabel.value = '';
    evidenceState.value = 'evidenceUnavailable';
    if (identity() !== evidenceOwner || [401, 403, 404].includes(error.status)) emit('scope-invalidated');
  } finally {
    if (current()) busy.value = false;
  }
}

function recheckOnFocus() {
  if (document.visibilityState === 'visible') void refreshEvidence(true);
  else if (mode.value === 'evidence' && visible.value && relationId) {
    closeOriginal();
    source.value = null;
    clearTimeout(recheckTimer);
    evidenceController?.abort();
  }
}

async function openOriginal() {
  if (originalLoading.value) return;
  closeOriginal();
  const controller = new AbortController();
  originalController = controller;
  originalLoading.value = true;
  const id = relationId;
  const owner = evidenceOwner;
  let fresh;
  const sameEvidence = () => fresh && fresh.run === revision && relationId === id && identity() === owner && visible.value;
  const current = () => sameEvidence() && originalController === controller && !controller.signal.aborted;
  try {
    fresh = await refreshEvidence();
    if (!current()) return;
    clearTimeout(recheckTimer);
    const signal = AbortSignal.any([controller.signal, fresh.signal, AbortSignal.timeout(30000)]);
    const response = await fetchBoundOriginal(fresh.result.doc, 'pdf-original', signal);
    const blob = await response.blob();
    if (!current()) return;
    if (blob.type !== 'application/pdf') throw new Error('Expected a PDF original');
    const page = fresh.result.page;
    pdfPage.value = Number.isSafeInteger(page) && page > 0 ? page : null;
    pdfUrl.value = URL.createObjectURL(blob);
  } catch (error) {
    if (!current()) return;
    if ([401, 403].includes(error.status)) {
      source.value = null;
      relationLabel.value = '';
      evidenceState.value = 'evidenceUnavailable';
      emit('scope-invalidated');
      return;
    }
    if (error.status === 404) {
      // A legacy document can have readable evidence without a trusted original binding.
      const verified = await refreshEvidence(true);
      if (!verified || originalController !== controller || verified.run !== revision) return;
    }
    originalFailed.value = true;
  } finally {
    if (originalController === controller) {
      originalController = undefined;
      originalLoading.value = false;
    }
    if (sameEvidence() && source.value) recheckTimer = setTimeout(() => void refreshEvidence(), 5000);
  }
}

onMounted(() => {
  window.addEventListener('storage', recheckOnFocus);
  window.addEventListener('focus', recheckOnFocus);
  document.addEventListener('visibilitychange', recheckOnFocus);
});
onUnmounted(() => {
  close();
  window.removeEventListener('storage', recheckOnFocus);
  window.removeEventListener('focus', recheckOnFocus);
  document.removeEventListener('visibilitychange', recheckOnFocus);
});
async function edit(action, item, value) {
  try {
    if (action === 'rename' || action === 'correct') {
      value = (
        await ElMessageBox.prompt(t('core.graph.prompt'), t('core.graph.edit'), {
          inputValue: item.name || item.kind,
          inputPattern: /\S/,
          inputErrorMessage: t('core.graph.invalid'),
        })
      ).value;
    } else
      await ElMessageBox.confirm(
        t('core.graph.confirm'),
        t('core.graph.review'),
      );
    await request('/api/graph/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, action, value }),
    });
    emit('changed');
    target.value = {};
    await open();
    ElMessage.success(t('core.graph.updated'));
  } catch (e) {
    if (e instanceof Error) ElMessage.error(e.message);
  }
}
const entries = computed(
  () =>
    data.value?.entities.filter((e) =>
      (e.name + e.title).includes(term.value.trim()),
    ) ?? [],
);
const facts = computed(
  () =>
    data.value?.facts.filter((e) =>
      (e.left + e.kind + e.right + e.title).includes(term.value.trim()),
    ) ?? [],
);
defineExpose({ open, openRelation, close });
</script>
<template>
  <el-drawer
    v-model="visible"
    :append-to="appendTo || 'body'"
    append-to-body
    size="min(680px, 97vw)"
    :title="mode === 'evidence' ? t('core.graph.locate') : t('core.graph.analysis')"
    @close="close"
    @close-auto-focus="restoreFocus"
  >
    <div v-loading="busy" class="insights">
      <section v-if="mode === 'evidence'" :aria-busy="busy">
        <el-button v-if="fromAnalysis" text type="primary" @click="open()">{{ t('core.graph.back') }}</el-button>
        <p v-if="relationLabel"><strong>{{ relationLabel }}</strong></p>
        <p v-if="evidenceState" role="status">{{ t(`core.graph.explore.${evidenceState}`) }}</p>
        <template v-if="source">
          <h3>
            {{ source.title }} ·
            {{ source.page ? t('core.graph.page', { page: formatNumber(source.page) }) : t('core.graph.excerpt') }}
          </h3>
          <blockquote v-if="source.quote">{{ source.quote }}</blockquote>
          <div @keydown.esc="pdfUrl && ($event.stopPropagation(), closeOriginal(true))">
            <el-button ref="originalButton" text type="primary" :disabled="originalLoading" @click="openOriginal">
              {{ originalFailed ? t('core.graph.explore.retryOriginal') : t('core.graph.original') }}
            </el-button>
            <p v-if="originalLoading" role="status">{{ t('core.graph.explore.originalLoading') }}</p>
            <p v-if="originalFailed" role="status">{{ t('core.graph.explore.originalUnavailable') }}</p>
            <section v-if="pdfUrl" :aria-label="t('core.graph.original')">
              <p role="status">{{ pdfPage ? t('core.graph.explore.originalPage', { page: formatNumber(pdfPage) }) : t('core.graph.explore.originalPageUnknown') }}</p>
              <el-button text type="primary" @click="closeOriginal(true)">{{ t('core.graph.explore.backToEvidence') }}</el-button>
              <iframe class="original-pdf" :src="pdfUrl + '#page=' + (pdfPage || 1)" :title="t('core.graph.original')" />
            </section>
          </div>
          <pre
            v-for="(p, i) in source.paragraphs?.length && source.paragraphs.includes(source.excerpt)
              ? source.paragraphs
              : [source.excerpt, ...(source.paragraphs ?? [])]"
            :key="i"
            :class="{ selected: p === source.excerpt }"
            >{{ p }}</pre>
        </template>
      </section>
      <el-tabs v-else-if="data" v-model="tab" @tab-change="term = ''">
        <el-tab-pane :label="t('core.graph.quality')" name="quality">
          <small>{{ t('core.graph.coverageHelp') }}</small>
          <article v-for="d in data.documents" :key="d.id">
            <strong>{{ d.title }}</strong>
            <p>
              {{ t('core.graph.metrics', {
                chunks: formatNumber(d.chunks), entities: formatNumber(d.entities),
                relations: formatNumber(d.relations),
                coverage: d.relations ? formatNumber(d.cited / d.relations, { style: 'percent' }) : '—',
              }) }}
            </p>
            <small v-if="d.report">
              {{ t('core.graph.batches', {
                completed: formatNumber(d.report.completed), total: formatNumber(d.report.batches),
              }) }} ·
              <template v-if="d.report.failed">
                {{ t('core.graph.batchFailed', { batch: d.report.failed }) }} ·
              </template>
              {{ d.report.reason || t('core.graph.complete') }}
            </small>
            <small v-else>{{ t('core.graph.legacy') }}</small>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.facts')" name="facts">
          <el-input
            v-model="term"
            clearable
            :placeholder="t('core.graph.find')"
          />
          <article v-for="f in facts" :key="f.id">
            <strong>{{ f.left }} → {{ f.kind }} → {{ f.right }}</strong
            > · <small>{{
              { approved: t('core.graph.approved'), rejected: t('core.graph.rejected'), pending: t('core.graph.pending') }[
                f.status
              ]
            }}</small>
            <p>{{ f.text }}</p>
            <small
              >{{ f.title }}
              {{ f.start ? f.start + ' — ' + (f.end || t('core.graph.present')) : '' }}</small
            >
            <div>
              <el-button link type="primary" @click="open(f.id)"
                >{{ t('core.graph.viewSource') }}</el-button
              >
              <template v-if="manage">
                <el-button link @click="edit('approve', f)">{{ t('core.graph.approve') }}</el-button>
                <el-button link @click="edit('correct', f)">{{ t('core.graph.correct') }}</el-button>
                <el-button link type="danger" @click="edit('reject', f)"
                  >{{ t('core.graph.reject') }}</el-button
                >
              </template>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.entities')" name="entities">
          <el-input v-model="term" clearable :placeholder="t('core.graph.findEntity')" />
          <article v-for="e in entries" :key="e.id">
            <strong>{{ e.name }}</strong
            > · <small
              >{{ e.type }} · {{ e.title }}
              {{ e.identity ? t('core.graph.marked') : '' }}</small
            >
            <div v-if="manage">
              <el-select
                v-model="target[e.id]"
                filterable
                style="width: 46%"
                :placeholder="t('core.graph.choose')"
              >
                <el-option
                  v-for="n in data.entities.filter(
                    (x) => x.id !== e.id && x.type === e.type,
                  )"
                  :key="n.id"
                  :value="n.id"
                  :label="n.name + ' · ' + n.title"
                />
              </el-select>
              <el-button
                text
                type="primary"
                :disabled="!target[e.id]"
                @click="edit('merge', e, target[e.id])"
                >{{ t('core.graph.merge') }}</el-button
              >
              <el-button text @click="edit('split', e)">{{ t('core.graph.split') }}</el-button>
              <el-button text @click="edit('rename', e)">{{ t('core.graph.rename') }}</el-button>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.paths')" name="paths">
          <small>{{ t('core.graph.pathsHelp') }}</small>
          <el-empty
            v-if="!data.paths.length"
            :description="t('core.graph.noPaths')"
          />
          <article v-for="(p, i) in data.paths" :key="i">
            <strong>{{ p.from }} — {{ p.via }} — {{ p.to }}</strong
            > · {{ p.time }}
            <div v-for="edge in p.edges" :key="edge.id">
              <el-button link type="primary" @click="open(edge.id)"
                >{{ edge.left }} · {{ edge.kind }} · {{ edge.right }}</el-button
              >
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.groups')" name="groups">
          <small>{{ t('core.graph.groupsHelp') }}</small>
          <article v-for="(g, i) in data.communities" :key="i">
            <strong>{{ t('core.graph.group', { index: formatNumber(i + 1), count: formatNumber(g.length) }) }}</strong>
            <p>{{ g.join(locale === 'zh-CN' ? '、' : ', ') }}</p>
          </article>
        </el-tab-pane>
      </el-tabs>
    </div>
  </el-drawer>
</template>
<style scoped>
.insights {
  min-height: 200px;
  color: #253655;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.original-pdf { display: block; width: 100%; height: 55vh; min-height: 240px; border: 1px solid var(--el-border-color); }
article {
  border-bottom: 1px solid #e4ebf4;
  padding: 16px 0;
}
article div {
  margin-top: 10px;
}
p {
  margin: 6px 0;
}
small {
  color: #596982;
  font-size: 14px;
}
blockquote,
.selected {
  background: #eff6ff;
  border-left: 3px solid #2478ff;
  padding: 14px;
  margin: 14px 0;
}
pre,
blockquote {
  white-space: pre-wrap;
  font: inherit;
}
</style>
