<script setup>
import { apiErrorMessage } from '../lib/apiError';
import { t, formatDate, formatNumber } from '../i18n';
import { useLatestRequest, requestJson as fetchJson } from '../lib/requests';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Box,
  Collection,
  CopyDocument,
  Connection,
  DataAnalysis,
  Delete,
  Download,
  EditPen,
  Finished,
  Plus,
  Refresh,
  Upload,
  VideoPlay,
  WarningFilled,
} from '@element-plus/icons-vue';
import AppHeader from '../components/AppHeader.vue';
import { getCurrentUserContext } from '../lib/userContext';

const user = getCurrentUserContext();
const experiments = ref([]);
const listLoadFailed = ref(false);
const seconds = (ms) => ms == null ? '—' : t('admin.duration', { value: formatScore(ms / 1000) });
const percentage = (rate) => rate == null ? '—' : formatNumber(rate, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const selectedId = ref('');
const detail = ref(null);
const cases = ref([]);
const runs = ref([]);
const casesPage = ref(1);
const runsPage = ref(1);
const casesPageSize = ref(10);
const runsPageSize = ref(10);
// 默认用例表单也会读取实验默认参数，因此必须在 createCaseForm() 之前初始化。
const selectedExperiment = computed(() => detail.value?.experiment ?? null);
const loading = ref(false);
const detailLoading = ref(false);
const activeTab = ref('cases');
const experimentDialogVisible = ref(false);
const editingExperimentId = ref('');
const experimentDialogTitle = computed(() => editingExperimentId.value ? t('admin.eval.edit') : t('admin.eval.create'));
const experimentForm = ref(createExperimentForm());
const caseDialogVisible = ref(false);
const editingCaseId = ref('');
const caseForm = ref(createCaseForm());
const importInput = ref(null);
const importPreviewVisible = ref(false);
const importFile = ref(null);
const importPreview = ref(null);
const importing = ref(false);
const running = ref(false);
const syncing = ref(false);
const deletingExperiment = ref(false);
const runDetailVisible = ref(false);
const runDetail = ref(null);
let pollTimer = null;

const enabledCaseCount = computed(() =>
  cases.value.filter((item) => item.enabled).length,
);
const pagedCases = computed(() => {
  const start = (casesPage.value - 1) * casesPageSize.value;
  return cases.value.slice(start, start + casesPageSize.value);
});
const pagedRuns = computed(() => {
  const start = (runsPage.value - 1) * runsPageSize.value;
  return runs.value.slice(start, start + runsPageSize.value);
});

watch(
  () => cases.value.length,
  (length) => {
    const maxPage = Math.max(1, Math.ceil(length / casesPageSize.value));
    if (casesPage.value > maxPage) casesPage.value = maxPage;
  },
);
watch(
  () => runs.value.length,
  (length) => {
    const maxPage = Math.max(1, Math.ceil(length / runsPageSize.value));
    if (runsPage.value > maxPage) runsPage.value = maxPage;
  },
);
watch(casesPageSize, () => {
  casesPage.value = 1;
});
watch(runsPageSize, () => {
  runsPage.value = 1;
});
const hasUnsyncedChanges = computed(() => {
  const experiment = selectedExperiment.value;
  return !experiment || experiment.syncedRevision !== experiment.revision;
});
const activeJob = computed(() =>
  ['syncing'].includes(selectedExperiment.value?.syncStatus) ||
  runs.value.some((item) => ['queued', 'running'].includes(item.status)),
);
const canSyncDataset = computed(() =>
  Boolean(
    selectedExperiment.value &&
      selectedExperiment.value.status !== 'archived' &&
      enabledCaseCount.value &&
      hasUnsyncedChanges.value &&
      !activeJob.value,
  ),
);

// 每项评分都使用 0–1 区间，分数越高代表该维度表现越好。
const scoreDefinitions = computed(() => [
  { name: 'answer_term_recall', type: 'rule', label: t('admin.eval.termRecall'), cue: t('admin.eval.termCue'), description: t('admin.eval.termHelp') },
  { name: 'retrieval_document_recall', type: 'rule', label: t('admin.eval.documentRecall'), cue: t('admin.eval.documentCue'), description: t('admin.eval.documentHelp') },
  { name: 'retrieval_mrr_at_10', type: 'rule', label: 'MRR@10', cue: t('admin.eval.mrrCue'), description: t('admin.eval.mrrHelp') },
  { name: 'retrieval_ndcg_at_10', type: 'rule', label: 'NDCG@10', cue: t('admin.eval.ndcgCue'), description: t('admin.eval.ndcgHelp') },
  { name: 'refusal_accuracy', type: 'rule', label: t('admin.eval.refusal'), cue: t('admin.eval.refusalCue'), description: t('admin.eval.refusalHelp') },
  { name: 'citation_index_validity', type: 'rule', label: t('admin.eval.validity'), cue: t('admin.eval.validityCue'), description: t('admin.eval.validityHelp') },
  { name: 'answer_correctness', type: 'judge', label: t('admin.eval.correctness'), cue: t('admin.eval.correctnessCue'), description: t('admin.eval.correctnessHelp') },
  { name: 'context_relevance', type: 'judge', label: t('admin.eval.relevance'), cue: t('admin.eval.relevanceCue'), description: t('admin.eval.relevanceHelp') },
  { name: 'groundedness', type: 'judge', label: t('admin.eval.groundedness'), cue: t('admin.eval.groundednessCue'), description: t('admin.eval.groundednessHelp') },
  { name: 'citation_correctness', type: 'judge', label: t('admin.eval.citationCorrectness'), cue: t('admin.eval.citationCue'), description: t('admin.eval.citationHelp') },
]);

const scoreGroups = computed(() => [
  { type: 'rule', label: t('admin.eval.rules'), description: t('admin.eval.rulesHelp'), icon: Collection },
  { type: 'judge', label: t('admin.eval.judge'), description: t('admin.eval.judgeHelp'), icon: DataAnalysis },
]);

const retrievalModes = computed(() => [
  { value: 'auto', label: t('admin.eval.auto'), description: t('admin.eval.autoHelp') },
  { value: 'hybrid', label: t('admin.hybrid'), description: t('admin.eval.hybridHelp') },
  { value: 'graph', label: t('admin.graph'), description: t('admin.eval.graphHelp') },
  { value: 'agentic', label: 'Agentic RAG', description: t('admin.eval.agentHelp') },
]);

const riskLabels = computed(() => ({ low: t('admin.eval.low'), medium: t('admin.eval.medium'), high: t('admin.eval.high') }));

function scoresOfType(type) {
  return scoreDefinitions.value.filter((item) => item.type === type);
}

function modeMeta(value) {
  return retrievalModes.value.find((item) => item.value === value) ?? retrievalModes.value[0];
}

function modeLabel(value) {
  const mode = modeMeta(value);
  return t('admin.namedCode', { name: mode.label, code: mode.value });
}

function modeDescription(value) {
  return modeMeta(value).description;
}

function riskLabel(value) {
  return riskLabels.value[value] ?? riskLabels.value.medium;
}

function scoreLabel(name) {
  return scoreDefinitions.value.find((item) => item.name === name)?.label ?? name;
}

function scoreDescription(name) {
  return scoreDefinitions.value.find((item) => item.name === name)?.description ?? t('admin.eval.missingHelp');
}

function caseSyncState(item) {
  if (selectedExperiment.value?.syncStatus === 'syncing') return 'syncing';
  if (!item.langfuseItemId || !item.lastSyncedHash) return 'not_synced';
  return item.lastSyncedHash === item.contentHash ? 'synced' : 'outdated';
}

function createExperimentForm(source = {}) {
  return {
    name: source.name ?? '',
    description: source.description ?? '',
    defaultMode: source.defaultMode ?? 'auto',
    defaultTopK: Number(source.defaultTopK ?? 5),
  };
}

function createCaseForm(source = {}) {
  const input = source.input ?? {};
  const expected = source.expectedOutput ?? {};
  const metadata = source.metadata ?? {};
  return {
    caseKey: source.caseKey ?? '',
    query: input.query ?? '',
    mode: input.mode ?? selectedExperiment.value?.defaultMode ?? 'auto',
    topK: Number(input.topK ?? selectedExperiment.value?.defaultTopK ?? 5),
    expectedTaskTypes: Array.isArray(expected.taskTypes) ? expected.taskTypes.join(';') : '',
    expectedDependencies: Array.isArray(expected.dependencies) ? expected.dependencies.join(';') : '',
    referenceAnswer: expected.referenceAnswer ?? '',
    answerTerms: Array.isArray(expected.answerTerms)
      ? expected.answerTerms.join(';')
      : '',
    documentTitles: Array.isArray(expected.documentTitles)
      ? expected.documentTitles.join(';')
      : '',
    refusal: Boolean(expected.refusal),
    direct: Boolean(expected.direct),
    category: metadata.category ?? '',
    risk: metadata.risk ?? 'medium',
    tags: Array.isArray(metadata.tags) ? metadata.tags.join(';') : '',
    remark: metadata.remark ?? '',
    enabled: source.enabled ?? true,
  };
}

async function loadExperiments(preferredId = selectedId.value) {
  loading.value = true;
  listLoadFailed.value = false;
  try {
    const payload = await fetchJson('/api/evaluations/experiments?pageSize=100');
    experiments.value = Array.isArray(payload.items) ? payload.items : [];
    const nextId =
      experiments.value.find((item) => item.id === preferredId)?.id ??
      experiments.value[0]?.id ??
      '';
    if (nextId) await selectExperiment(nextId);
    else clearDetail();
  } catch (error) {
    listLoadFailed.value = true;
    ElMessage.error(errorMessage(error, t('admin.eval.loadFailed')));
  } finally {
    loading.value = false;
  }
}

const latestRequest = useLatestRequest();
async function selectExperiment(id, silent = false) {
  if (!id) return;
  const changed = selectedId.value !== id;
  selectedId.value = id;
  clearTimeout(pollTimer);
  detailLoading.value = !silent;
  const signal = latestRequest();
  try {
    if (silent) {
      if (selectedExperiment.value?.syncStatus === 'syncing') {
        const data = await fetchJson(`/api/evaluations/experiments/${id}`, { signal });
        if (!signal.aborted) detail.value = data;
      } else {
        const data = await fetchJson(`/api/evaluations/experiments/${id}/runs`, { signal });
        if (!signal.aborted) {
          runs.value = data;
          detail.value = { ...detail.value, latestRun: data[0] ?? null };
        }
      }
      return;
    }
    const [detailPayload, casePayload, runPayload] = await Promise.all([
      fetchJson(`/api/evaluations/experiments/${id}`, { signal }),
      fetchJson(`/api/evaluations/experiments/${id}/cases`, { signal }),
      fetchJson(`/api/evaluations/experiments/${id}/runs`, { signal }),
    ]);
    if (signal.aborted) return;
    detail.value = detailPayload;
    cases.value = Array.isArray(casePayload) ? casePayload : [];
    runs.value = Array.isArray(runPayload) ? runPayload : [];
    if (changed) casesPage.value = runsPage.value = 1;
  } catch (error) {
    if (signal.aborted) return;
    if (!silent) ElMessage.error(errorMessage(error, t('admin.eval.detailFailed')));
  } finally {
    if (!signal.aborted) { detailLoading.value = false; resetPolling(); }
  }
}

function clearDetail() {
  latestRequest();
  selectedId.value = '';
  detail.value = null;
  cases.value = [];
  runs.value = [];
  casesPage.value = 1;
  runsPage.value = 1;
  resetPolling();
}

function resetPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (selectedId.value && activeJob.value) {
    pollTimer = setTimeout(refreshVisible, 3000);
  }
}

function openCreateExperiment() {
  editingExperimentId.value = '';
  experimentForm.value = createExperimentForm();
  experimentDialogVisible.value = true;
}

function openEditExperiment() {
  if (!selectedExperiment.value) return;
  editingExperimentId.value = selectedExperiment.value.id;
  experimentForm.value = createExperimentForm(selectedExperiment.value);
  experimentDialogVisible.value = true;
}

async function saveExperiment() {
  if (!experimentForm.value.name.trim()) {
    ElMessage.warning(t('admin.eval.nameRequired'));
    return;
  }
  const payload = {
    ...experimentForm.value,
    createdBy: user.id,
  };
  try {
    const result = editingExperimentId.value
      ? await fetchJson(`/api/evaluations/experiments/${editingExperimentId.value}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      : await fetchJson('/api/evaluations/experiments', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
    experimentDialogVisible.value = false;
    ElMessage.success(editingExperimentId.value ? t('admin.eval.updated') : t('admin.eval.created'));
    await loadExperiments(result.id);
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.saveFailed')));
  }
}

async function cloneExperiment() {
  if (!selectedExperiment.value) return;
  try {
    await ElMessageBox.confirm(
      t('admin.eval.clonePrompt', { name: selectedExperiment.value.name }),
      t('admin.eval.cloneTitle'),
      { type: 'info', confirmButtonText: t('admin.copy'), cancelButtonText: t('admin.cancel') },
    );
  } catch {
    return;
  }
  try {
    const result = await fetchJson(
      `/api/evaluations/experiments/${selectedExperiment.value.id}/clone`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ createdBy: user.id }),
      },
    );
    ElMessage.success(t('admin.eval.cloned'));
    await loadExperiments(result.experiment.id);
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.cloneFailed')));
  }
}

async function archiveExperiment() {
  if (!selectedExperiment.value) return;
  try {
    await ElMessageBox.confirm(
      t('admin.eval.archivePrompt'),
      t('admin.eval.archiveTitle'),
      { type: 'warning', confirmButtonText: t('admin.eval.archive'), cancelButtonText: t('admin.cancel') },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(`/api/evaluations/experiments/${selectedExperiment.value.id}`, {
      method: 'DELETE',
    });
    ElMessage.success(t('admin.eval.archivedNotice'));
    await loadExperiments();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.archiveFailed')));
  }
}

async function deleteExperiment() {
  const experiment = selectedExperiment.value;
  if (!experiment || deletingExperiment.value) return;
  try {
    await ElMessageBox.prompt(
      t('admin.eval.deletePrompt', { name: experiment.name }),
      t('admin.eval.deleteTitle'),
      {
        type: 'warning',
        confirmButtonText: t('admin.deleteForever'),
        cancelButtonText: t('admin.cancel'),
        confirmButtonClass: 'el-button--danger',
        inputPlaceholder: experiment.name,
        inputValidator: (value) =>
          String(value || '').trim() === experiment.name
            ? true
            : t('admin.eval.mismatch'),
      },
    );
  } catch {
    return;
  }

  deletingExperiment.value = true;
  try {
    await fetchJson(`/api/evaluations/experiments/${experiment.id}/permanent`, {
      method: 'DELETE',
    });
    clearDetail();
    await loadExperiments('');
    ElMessage.success(t('admin.eval.deleted', { name: experiment.name }));
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.deleteFailed')));
  } finally {
    deletingExperiment.value = false;
  }
}

function openCreateCase() {
  editingCaseId.value = '';
  caseForm.value = createCaseForm();
  caseDialogVisible.value = true;
}

function openEditCase(row) {
  editingCaseId.value = row.id;
  caseForm.value = createCaseForm(row);
  caseDialogVisible.value = true;
}

function splitList(value) {
  return [...new Set(String(value ?? '').split(/[;；]/).map((item) => item.trim()).filter(Boolean))];
}

function casePayload() {
  return {
    ...caseForm.value,
    caseKey: caseForm.value.caseKey.trim(),
    query: caseForm.value.query.trim(),
    expectedTaskTypes: caseForm.value.expectedTaskTypes.trim() ? caseForm.value.expectedTaskTypes.split(/[;；]/).map(item => item.trim()).filter(Boolean) : undefined,
    expectedDependencies: caseForm.value.expectedTaskTypes.trim() ? splitList(caseForm.value.expectedDependencies) : undefined,
    answerTerms: splitList(caseForm.value.answerTerms),
    documentTitles: splitList(caseForm.value.documentTitles),
    tags: splitList(caseForm.value.tags),
  };
}

async function saveCase() {
  if (!selectedExperiment.value) return;
  if (!caseForm.value.caseKey.trim() || !caseForm.value.query.trim()) {
    ElMessage.warning(t('admin.eval.caseRequired'));
    return;
  }
  if (caseForm.value.direct && caseForm.value.refusal) {
    ElMessage.warning(t('admin.eval.directConflict'));
    return;
  }
  try {
    const path = editingCaseId.value
      ? `/api/evaluations/experiments/${selectedExperiment.value.id}/cases/${editingCaseId.value}`
      : `/api/evaluations/experiments/${selectedExperiment.value.id}/cases`;
    await fetchJson(path, {
      method: editingCaseId.value ? 'PATCH' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(casePayload()),
    });
    caseDialogVisible.value = false;
    ElMessage.success(editingCaseId.value ? t('admin.eval.caseUpdated') : t('admin.eval.caseCreated'));
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.caseSaveFailed')));
  }
}

async function removeCase(row) {
  try {
    await ElMessageBox.confirm(
      t('admin.eval.caseDeletePrompt', { caseKey: row.caseKey }),
      t('admin.eval.caseDeleteTitle'),
      { type: 'warning', confirmButtonText: t('admin.delete'), cancelButtonText: t('admin.cancel') },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(
      `/api/evaluations/experiments/${selectedExperiment.value.id}/cases/${row.id}`,
      { method: 'DELETE' },
    );
    ElMessage.success(t('admin.eval.caseDeleted'));
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.caseDeleteFailed')));
  }
}

function triggerImport() {
  importInput.value?.click();
}

async function handleImport(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file || !selectedExperiment.value) return;
  importFile.value = file;
  importing.value = true;
  try {
    importPreview.value = await postImport(true);
    importPreviewVisible.value = true;
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.excelFailed')));
  } finally {
    importing.value = false;
  }
}

async function postImport(dryRun) {
  const formData = new FormData();
  formData.append('file', importFile.value);
  return fetchJson(
    `/api/evaluations/experiments/${selectedExperiment.value.id}/cases/import?dryRun=${dryRun}`,
    { method: 'POST', body: formData },
  );
}

async function confirmImport() {
  if (!importFile.value || importPreview.value?.errorCount) return;
  importing.value = true;
  try {
    const result = await postImport(false);
    importPreviewVisible.value = false;
    ElMessage.success(t('admin.eval.imported', { count: formatNumber(result.importedCount) }));
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.importFailed')));
  } finally {
    importing.value = false;
  }
}

async function downloadTemplate() {
  try {
    const response = await fetch('/api/evaluations/cases/import-template');
    if (!response.ok) {
      const text = await response.text();
      let message = text;
      if (response.headers.get('content-type')?.includes('json')) {
        try {
          const payload = JSON.parse(text);
          message = typeof payload === 'string' ? payload : payload?.message ?? text;
        } catch {
          // Keep the original diagnostic when the response is not valid JSON.
        }
      }
      throw new Error(apiErrorMessage(message, text || t('admin.eval.downloadFailed')));
    }
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = 'evaluation-cases-template.xlsx';
    anchor.click();
    URL.revokeObjectURL(href);
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.templateFailed')));
  }
}

async function syncDataset() {
  if (!selectedExperiment.value || syncing.value) return;
  syncing.value = true;
  try {
    await fetchJson(`/api/evaluations/experiments/${selectedExperiment.value.id}/dataset-syncs`, {
      method: 'POST',
    });
    ElMessage.success(t('admin.eval.submitted'));
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.submitFailed')));
  } finally {
    syncing.value = false;
  }
}

async function runExperiment() {
  if (!selectedExperiment.value || running.value) return;
  running.value = true;
  try {
    await fetchJson(`/api/evaluations/experiments/${selectedExperiment.value.id}/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ release: 'ui-manual', maxConcurrency: 2 }),
    });
    ElMessage.success(t('admin.eval.runSubmitted'));
    activeTab.value = 'runs';
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.runFailed')));
  } finally {
    running.value = false;
  }
}

async function showRun(row) {
  try {
    runDetail.value = await fetchJson(`/api/evaluations/runs/${row.id}`);
    runDetailVisible.value = true;
  } catch (error) {
    ElMessage.error(errorMessage(error, t('admin.eval.runDetailFailed')));
  }
}

async function refreshSelected() {
  if (selectedId.value) await selectExperiment(selectedId.value);
  await loadExperiments(selectedId.value);
}

function statusType(status) {
  if (['succeeded', 'synced', 'active'].includes(status)) return 'success';
  if (['gate_failed', 'failed'].includes(status)) return 'danger';
  if (['queued', 'running', 'syncing', 'outdated'].includes(status)) return 'warning';
  return 'info';
}

function statusLabel(status) {
  return {
    draft: t('admin.draft'), active: t('admin.eval.active'), archived: t('admin.eval.archived'),
    not_synced: t('admin.eval.notSynced'), syncing: t('admin.eval.syncing'), synced: t('admin.eval.synced'), outdated: t('admin.eval.outdated'), failed: t('admin.failed'),
    queued: t('admin.eval.queued'), running: t('admin.eval.running'), succeeded: t('admin.eval.passed'), gate_failed: t('admin.eval.gateFailed'),
  }[status] ?? status ?? '-';
}

function statusTextClass(status) {
  if (status === 'succeeded') return 'is-success';
  if (['gate_failed', 'failed'].includes(status)) return 'is-danger';
  if (['queued', 'running', 'syncing', 'outdated'].includes(status)) return 'is-warning';
  return '';
}

function formatScore(value) {
  return Number.isFinite(value) ? formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';
}

const judgeStats = computed(() => runDetail.value?.run?.summaryScores?.judgeStats);

const coverageRows = computed(() => {
  const summary = runDetail.value?.run?.summaryScores;
  const coverage = summary?.coverage ?? {};
  const names = new Set([...scoreDefinitions.value.map(item => item.name), ...Object.keys(coverage)]);
  return [...names].filter(name => coverage[name]).map(name => ({
    name, ...coverage[name], average: summary[name],
  }));
});

function coverageCaption(run) {
  const count = run?.summaryScores?.coverage?.groundedness;
  if (!count) return run?.judgeModel === 'disabled' ? t('admin.eval.judgeOff') : t('admin.eval.average');
  return count.applicable ? t('admin.eval.validSamples', { valid: formatNumber(count.valid), applicable: formatNumber(count.applicable) }) : t('admin.eval.noSamples');
}

function localizeFailure(message) {
  return message?.replace(/[a-z][a-z_0-9]+/g, scoreLabel);
}

function errorMessage(error, fallback) {
  return error instanceof Error ? error.message : fallback;
}



onMounted(() => {
  loadExperiments();
});
function refreshVisible() {
  if (!document.hidden && activeJob.value && !detailLoading.value) void selectExperiment(selectedId.value, true);
}
onMounted(() => document.addEventListener('visibilitychange', refreshVisible));
onBeforeUnmount(() => {
  clearTimeout(pollTimer);
  document.removeEventListener('visibilitychange', refreshVisible);
});
</script>

<template>
  <el-container class="app-shell evaluation-page">
    <AppHeader active="evaluation" />

    <el-container
      v-loading="deletingExperiment"
      class="evaluation-workspace"
      :element-loading-text="t('admin.eval.deleting')"
    >
      <el-main v-if="!experiments.length" v-loading="loading" class="evaluation-start">
        <section v-if="listLoadFailed" class="start-content">
          <h1>{{ t('admin.eval.loadError') }}</h1>
          <el-button type="primary" @click="loadExperiments()">{{ t('admin.eval.reload') }}</el-button>
        </section>
        <section v-else-if="!loading" class="start-content">
          <svg class="start-report" viewBox="0 0 180 136" aria-hidden="true">
            <defs>
              <linearGradient id="report-blue" x2="0" y2="1">
                <stop stop-color="#75b7ff" />
                <stop offset="1" stop-color="#2875ee" />
              </linearGradient>
            </defs>
            <ellipse cx="90" cy="120" rx="72" ry="7" fill="#e2edff" />
            <rect x="39" y="21" width="82" height="96" rx="11" fill="#bbd9ff" transform="rotate(-12 80 69)" />
            <rect x="51" y="10" width="84" height="107" rx="11" fill="white" stroke="#c7defc" stroke-width="2" />
            <path d="M67 29h34 M67 40h50" stroke="#c7dcfa" stroke-width="5" stroke-linecap="round" />
            <g fill="url(#report-blue)">
              <rect x="66" y="77" width="12" height="22" rx="3" />
              <rect x="85" y="64" width="12" height="35" rx="3" />
              <rect x="104" y="52" width="12" height="47" rx="3" />
            </g>
            <circle cx="132" cy="98" r="22" fill="#16b99e" stroke="white" stroke-width="4" />
            <path d="m123 98 6 6 12-13" fill="none" stroke="white" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M22 39v12m-6-6h12m128-13v8m-4-4h8" stroke="#86b9ff" stroke-width="3" stroke-linecap="round" />
          </svg>
          <h1>{{ t('admin.eval.first') }}</h1>
          <p>{{ t('admin.eval.intro') }}</p>
          <el-button type="primary" size="large" @click="openCreateExperiment">{{ t('admin.eval.new') }}</el-button>
          <ol class="start-steps" :aria-label="t('admin.eval.workflow')">
            <li><el-icon><Collection /></el-icon>{{ t('admin.eval.addCases') }}</li>
            <li><el-icon><Refresh /></el-icon>{{ t('admin.eval.syncDataset') }}</li>
            <li><el-icon><VideoPlay /></el-icon>{{ t('admin.eval.runEvaluation') }}</li>
            <li><el-icon><DataAnalysis /></el-icon>{{ t('admin.eval.review') }}</li>
          </ol>
        </section>
      </el-main>
      <el-aside v-else class="evaluation-sidebar" width="286px">
        <div class="evaluation-side-header">
          <div>
            <h1>{{ t('admin.quality') }}</h1>
            <p>{{ t('admin.eval.subtitle') }}</p>
          </div>
        </div>

        <div v-loading="loading" class="experiment-list">
          <button
            v-for="item in experiments"
            :key="item.id"
            type="button"
            class="experiment-item"
            :class="{ active: selectedId === item.id }"
            @click="selectExperiment(item.id)"
          >
            <span class="experiment-icon"><el-icon><DataAnalysis /></el-icon></span>
            <span class="experiment-item-main">
              <strong>{{ item.name }}</strong>
              <small>{{ t('admin.eval.enabledCases', { enabled: formatNumber(item.enabledCaseCount), total: formatNumber(item.caseCount) }) }}</small>
            </span>
            <el-tag size="small" :type="statusType(item.syncStatus)" effect="light">
              {{ statusLabel(item.syncStatus) }}
            </el-tag>
          </button>
        </div>
      </el-aside>

      <el-main v-if="experiments.length" v-loading="detailLoading" class="evaluation-main">
        <el-empty v-if="!selectedExperiment && !detailLoading" :image-size="90" :description="t('admin.eval.choose')" />

        <template v-else-if="selectedExperiment">
          <section class="evaluation-hero">
            <div class="evaluation-hero-title">
              <div class="evaluation-title-icon"><el-icon><DataAnalysis /></el-icon></div>
              <div>
                <div class="title-line">
                  <h2>{{ selectedExperiment.name }}</h2>
                  <el-tag :type="statusType(selectedExperiment.status)" effect="light">{{ statusLabel(selectedExperiment.status) }}</el-tag>
                </div>
                <p>{{ selectedExperiment.description || t('admin.eval.noDescription') }}</p>
                <small>{{ t('admin.eval.revision', { name: selectedExperiment.datasetName, version: selectedExperiment.revision }) }}</small>
              </div>
            </div>
            <div class="evaluation-hero-actions">
              <el-button @click="openEditExperiment"><el-icon><EditPen /></el-icon>{{ t('admin.edit') }}</el-button>
              <el-button @click="cloneExperiment"><el-icon><CopyDocument /></el-icon>{{ t('admin.eval.clone') }}</el-button>
              <el-button @click="archiveExperiment"><el-icon><Box /></el-icon>{{ t('admin.eval.archiveAction') }}</el-button>
              <el-button type="danger" plain :loading="deletingExperiment" @click="deleteExperiment">
                <el-icon><Delete /></el-icon>{{ t('admin.eval.delete') }}
              </el-button>
              <el-button
                type="primary"
                plain
                :loading="syncing || selectedExperiment.syncStatus === 'syncing'"
                :disabled="!canSyncDataset"
                @click="syncDataset"
              >
                <el-icon><Connection /></el-icon>
                {{ t('admin.eval.sync') }}
              </el-button>
              <el-button
                type="primary"
                :loading="running"
                :disabled="selectedExperiment.status === 'archived' || hasUnsyncedChanges || !enabledCaseCount || activeJob"
                @click="runExperiment"
              >
                <el-icon><VideoPlay /></el-icon>{{ t('admin.eval.run') }}
              </el-button>
            </div>
          </section>

          <section class="evaluation-summary-grid">
            <article><span>{{ t('admin.eval.cases') }}</span><strong>{{ formatNumber(cases.length) }}</strong><small>{{ t('admin.eval.enabled', { count: formatNumber(enabledCaseCount) }) }}</small></article>
            <article><span>{{ t('admin.eval.datasetSync') }}</span><strong><el-tag :type="statusType(selectedExperiment.syncStatus)">{{ statusLabel(selectedExperiment.syncStatus) }}</el-tag></strong><small>{{ t('admin.eval.syncedRevision') }} {{ selectedExperiment.syncedRevision ?? '-' }}</small></article>
            <article><span>{{ t('admin.eval.latest') }}</span><strong :class="['latest-run-status', statusTextClass(detail.latestRun?.status)]">{{ detail.latestRun ? statusLabel(detail.latestRun.status) : t('admin.eval.never') }}</strong><small>{{ formatDate(detail.latestRun?.createdAt) }}</small></article>
            <article><span>{{ t('admin.eval.groundedness') }}</span><strong>{{ formatScore(detail.latestRun?.summaryScores?.groundedness) }}</strong><small>{{ coverageCaption(detail.latestRun) }}</small></article>
          </section>

          <el-alert
            v-if="hasUnsyncedChanges"
            class="sync-alert"
            type="warning"
            :closable="false"
            show-icon
            :title="t('admin.eval.changes')"
          />

          <section class="evaluation-content-card">
            <el-tabs v-model="activeTab">
              <el-tab-pane name="cases">
                <template #label><span class="tab-label"><el-icon><Collection /></el-icon><span>{{ t('admin.eval.cases') }}</span></span></template>
                <div class="table-toolbar">
                  <div><strong>{{ t('admin.eval.cases') }}</strong><span>{{ t('admin.eval.casesHelp') }}</span></div>
                  <div class="toolbar-actions">
                    <input ref="importInput" class="hidden-file-input" type="file" accept=".xlsx" @change="handleImport" />
                    <el-button @click="downloadTemplate"><el-icon><Download /></el-icon>{{ t('admin.eval.template') }}</el-button>
                    <el-button :loading="importing" @click="triggerImport"><el-icon><Upload /></el-icon>{{ t('admin.eval.excel') }}</el-button>
                    <el-button type="primary" :disabled="selectedExperiment.status === 'archived'" @click="openCreateCase"><el-icon><Plus /></el-icon>{{ t('admin.eval.newCase') }}</el-button>
                  </div>
                </div>
                <el-table :data="pagedCases" row-key="id" class="evaluation-table">
                  <el-table-column resizable :label="t('admin.eval.caseId')" min-width="140"><template #default="{ row }"><strong>{{ row.caseKey }}</strong></template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.question')" min-width="190" show-overflow-tooltip><template #default="{ row }">{{ row.input?.query }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.mode')" min-width="130"><template #default="{ row }"><el-tooltip :content="modeDescription(row.input?.mode)" placement="top"><el-tag size="small">{{ modeLabel(row.input?.mode) }}</el-tag></el-tooltip></template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.risk')" width="92"><template #default="{ row }"><el-tag size="small" :type="row.metadata?.risk === 'high' ? 'danger' : row.metadata?.risk === 'low' ? 'info' : 'warning'">{{ riskLabel(row.metadata?.risk) }}</el-tag></template></el-table-column>
                  <el-table-column resizable :label="t('admin.status')" width="90"><template #default="{ row }"><el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? t('admin.enabled') : t('admin.disabled') }}</el-tag></template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.syncStatus')" width="100"><template #default="{ row }"><el-tag size="small" :type="statusType(caseSyncState(row))">{{ statusLabel(caseSyncState(row)) }}</el-tag></template></el-table-column>
                  <el-table-column resizable :label="t('admin.actions')" width="94" fixed="right"><template #default="{ row }"><div class="case-actions"><el-tooltip :content="t('admin.eval.editCase')" placement="top"><el-button text circle type="primary" :aria-label="t('admin.eval.editCase')" @click="openEditCase(row)"><el-icon><EditPen /></el-icon></el-button></el-tooltip><el-tooltip :content="t('admin.eval.deleteCase')" placement="top"><el-button text circle type="danger" :aria-label="t('admin.eval.deleteCase')" @click="removeCase(row)"><el-icon><Delete /></el-icon></el-button></el-tooltip></div></template></el-table-column>
                  <template #empty><el-empty :image-size="76" :description="t('admin.eval.noCases')" /></template>
                </el-table>
                <div class="evaluation-table-footer">
                  <span>{{ t('admin.total', { count: formatNumber(cases.length) }) }}</span>
                  <el-pagination
                    v-model:current-page="casesPage"
                    v-model:page-size="casesPageSize"
                    background
                    layout="total, sizes, prev, pager, next, jumper"
                    :page-sizes="[10, 20, 50]"
                    :total="cases.length"
                  />
                </div>
              </el-tab-pane>

              <el-tab-pane name="runs">
                <template #label><span class="tab-label"><el-icon><Finished /></el-icon><span>{{ t('admin.eval.history') }}</span></span></template>
                <div class="table-toolbar"><div><strong>{{ t('admin.eval.runs') }}</strong><span>{{ t('admin.eval.runsHelp') }}</span></div><el-button plain :loading="detailLoading" @click="selectExperiment(selectedId)"><el-icon><Refresh /></el-icon>{{ t('admin.eval.refresh') }}</el-button></div>
                <el-table :data="pagedRuns" row-key="id" class="evaluation-table">
                  <el-table-column resizable :label="t('admin.eval.runTime')" min-width="160"><template #default="{ row }">{{ formatDate(row.createdAt) }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.version')" width="86"><template #default="{ row }">v{{ row.sourceRevision }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.status')" width="116"><template #default="{ row }"><el-tag size="small" :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag></template></el-table-column>
                  <el-table-column :label="t('admin.eval.p95')" width="110"><template #default="{ row }">{{ seconds(row.summaryScores?.latency_p95_ms) }}</template></el-table-column>
                  <el-table-column :label="t('admin.eval.withinTen')" width="120"><template #default="{ row }">{{ percentage(row.summaryScores?.within_10s) }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.accuracy')" width="110"><template #default="{ row }">{{ formatScore(row.summaryScores?.answer_correctness) }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.support')" width="110"><template #default="{ row }">{{ formatScore(row.summaryScores?.groundedness) }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.eval.failures')" min-width="180" show-overflow-tooltip><template #default="{ row }">{{ localizeFailure(row.gateFailures?.join(t('admin.eval.failureSeparator'))) || row.errorMessage || '-' }}</template></el-table-column>
                  <el-table-column resizable :label="t('admin.actions')" width="168" fixed="right"><template #default="{ row }"><el-button text type="primary" @click="showRun(row)">{{ t('admin.details') }}</el-button><el-link v-if="row.langfuseRunUrl" class="langfuse-link" type="primary" :href="row.langfuseRunUrl" target="_blank" :underline="false">Langfuse</el-link></template></el-table-column>
                  <template #empty><el-empty :image-size="76" :description="t('admin.eval.noRuns')" /></template>
                </el-table>
                <div class="evaluation-table-footer">
                  <span>{{ t('admin.total', { count: formatNumber(runs.length) }) }}</span>
                  <el-pagination
                    v-model:current-page="runsPage"
                    v-model:page-size="runsPageSize"
                    background
                    layout="total, sizes, prev, pager, next, jumper"
                    :page-sizes="[10, 20, 50]"
                    :total="runs.length"
                  />
                </div>
              </el-tab-pane>
              <el-tab-pane name="score-guide">
                <template #label><span class="tab-label"><el-icon><DataAnalysis /></el-icon><span>{{ t('admin.eval.metricGuide') }}</span></span></template>
                <section class="score-guide score-guide-page">
                  <header class="score-guide-heading"><span class="score-guide-heading-icon"><el-icon><DataAnalysis /></el-icon></span><div><strong>{{ t('admin.eval.howTo') }}</strong><span>{{ t('admin.eval.scoresHint') }}</span></div></header>
                  <div class="score-type-grid"><article v-for="group in scoreGroups" :key="group.type" class="score-type-card" :class="`score-type-card--${group.type}`"><header><span class="score-type-icon"><el-icon><component :is="group.icon" /></el-icon></span><div><strong>{{ group.label }}</strong><small>{{ group.description }}</small></div></header><div class="score-metric-list"><el-tooltip v-for="score in scoresOfType(group.type)" :key="score.name" :content="score.description" placement="top"><div class="score-metric"><span class="score-metric-dot"><el-icon><WarningFilled /></el-icon></span><div><strong>{{ score.label }}</strong><small>{{ score.cue }}</small><code>{{ score.name }}</code></div><el-icon class="score-metric-help"><WarningFilled /></el-icon></div></el-tooltip></div></article></div>
                </section>
              </el-tab-pane>
            </el-tabs>
          </section>
        </template>
      </el-main>
    </el-container>
  </el-container>

  <el-dialog v-model="experimentDialogVisible" :title="experimentDialogTitle" width="min(540px, 92vw)" destroy-on-close>
    <el-form label-position="top">
      <el-form-item :label="t('admin.eval.name')" required><el-input v-model="experimentForm.name" maxlength="200" show-word-limit :placeholder="t('admin.eval.nameExample')" /></el-form-item>
      <el-form-item :label="t('admin.eval.description')"><el-input v-model="experimentForm.description" type="textarea" :rows="3" maxlength="4000" show-word-limit :placeholder="t('admin.eval.descriptionHint')" /></el-form-item>
      <div class="form-inline"><el-form-item :label="t('admin.eval.defaultMode')"><el-select v-model="experimentForm.defaultMode"><el-option v-for="mode in retrievalModes" :key="mode.value" :label="modeLabel(mode.value)" :value="mode.value" /></el-select><div class="field-help">{{ modeDescription(experimentForm.defaultMode) }}</div></el-form-item><el-form-item :label="t('admin.eval.defaultK')"><el-input-number v-model="experimentForm.defaultTopK" :min="1" :max="20" /></el-form-item></div>
    </el-form>
    <template #footer><el-button @click="experimentDialogVisible = false">{{ t('admin.cancel') }}</el-button><el-button type="primary" @click="saveExperiment">{{ t('admin.eval.save') }}</el-button></template>
  </el-dialog>

  <el-dialog v-model="caseDialogVisible" :title="editingCaseId ? t('admin.eval.caseEditTitle') : t('admin.eval.caseNewTitle')" width="min(94vw, 900px)" destroy-on-close>
    <el-form label-position="top">
      <div class="form-inline"><el-form-item :label="t('admin.eval.caseId')" required><el-input v-model="caseForm.caseKey" placeholder="attendance-late-rule" /></el-form-item><el-form-item :label="t('admin.eval.retrievalMode')"><el-select v-model="caseForm.mode"><el-option v-for="mode in retrievalModes" :key="mode.value" :label="modeLabel(mode.value)" :value="mode.value" /></el-select><div class="field-help">{{ modeDescription(caseForm.mode) }}</div></el-form-item><el-form-item label="topK"><el-input-number v-model="caseForm.topK" :min="1" :max="20" /></el-form-item></div>
      <el-form-item :label="t('admin.eval.question')" required><el-input v-model="caseForm.query" type="textarea" :rows="2" /></el-form-item>
      <div class="form-inline two"><el-form-item :label="t('admin.eval.taskTypes')"><el-input v-model="caseForm.expectedTaskTypes" placeholder="knowledge_query;summarize;translate" /><div class="field-help">{{ t('admin.eval.tasksHint') }}</div></el-form-item><el-form-item :label="t('admin.eval.dependencies')"><el-input v-model="caseForm.expectedDependencies" placeholder="t1->t2;t2->t3" /><div class="field-help">{{ t('admin.eval.dependenciesHint') }}</div></el-form-item></div>
      <el-form-item :label="t('admin.eval.reference')"><el-input v-model="caseForm.referenceAnswer" type="textarea" :rows="2" :placeholder="t('admin.eval.referenceHint')" /></el-form-item>
      <div class="form-inline two"><el-form-item :label="t('admin.eval.terms')"><el-input v-model="caseForm.answerTerms" :placeholder="t('admin.eval.termsExample')" /></el-form-item><el-form-item :label="t('admin.eval.documents')"><el-input v-model="caseForm.documentTitles" :placeholder="t('admin.eval.documentExample')" /></el-form-item></div>
      <div class="form-inline three"><el-form-item :label="t('admin.eval.refuse')"><el-switch v-model="caseForm.refusal" :active-text="t('admin.yes')" :inactive-text="t('admin.no')" /></el-form-item><el-form-item><template #label><span class="field-label">{{ t('admin.eval.direct') }}<el-tooltip :content="t('admin.eval.directHelp')" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-switch v-model="caseForm.direct" :active-text="t('admin.yes')" :inactive-text="t('admin.no')" /><div class="field-help">{{ t('admin.eval.directHint') }}</div></el-form-item><el-form-item><template #label><span class="field-label">{{ t('admin.eval.enable') }}<el-tooltip :content="t('admin.eval.enableHelp')" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-switch v-model="caseForm.enabled" :active-text="t('admin.eval.active')" :inactive-text="t('admin.eval.disable')" /><div class="field-help">{{ t('admin.eval.disableHint') }}</div></el-form-item></div>
      <div class="form-inline three"><el-form-item><template #label><span class="field-label">{{ t('admin.eval.category') }}<el-tooltip :content="t('admin.eval.categoryHelp')" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-input v-model="caseForm.category" :placeholder="t('admin.eval.categoryExample')" /><div class="field-help">{{ t('admin.eval.categoryHint') }}</div></el-form-item><el-form-item :label="t('admin.log.riskLevel')"><el-select v-model="caseForm.risk"><el-option :label="t('admin.eval.low')" value="low" /><el-option :label="t('admin.eval.medium')" value="medium" /><el-option :label="t('admin.eval.high')" value="high" /></el-select></el-form-item><el-form-item><template #label><span class="field-label">{{ t('admin.eval.tags') }}<el-tooltip :content="t('admin.eval.tagsHelp')" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-input v-model="caseForm.tags" :placeholder="t('admin.eval.tagsExample')" /><div class="field-help">{{ t('admin.eval.tagsHint') }}</div></el-form-item></div>
      <el-form-item :label="t('admin.eval.notes')"><el-input v-model="caseForm.remark" maxlength="2000" /></el-form-item>
    </el-form>
    <template #footer><el-button @click="caseDialogVisible = false">{{ t('admin.cancel') }}</el-button><el-button type="primary" @click="saveCase">{{ t('admin.eval.save') }}</el-button></template>
  </el-dialog>

  <el-dialog v-model="importPreviewVisible" :title="t('admin.eval.preview')" width="min(94vw, 760px)" destroy-on-close>
    <el-alert v-if="importPreview?.errorCount" type="error" :closable="false" show-icon :title="t('admin.eval.rowErrors', { count: formatNumber(importPreview.errorCount) })" />
    <el-alert v-else type="success" :closable="false" show-icon :title="t('admin.eval.previewSuccess', { count: formatNumber(importPreview?.validCount ?? 0) })" />
    <el-table :data="importPreview?.errors || []" max-height="260" class="import-error-table"><el-table-column prop="row" :label="t('admin.eval.row')" width="80" /><el-table-column prop="message" :label="t('admin.eval.error')" /></el-table>
    <template #footer><el-button @click="importPreviewVisible = false">{{ t('admin.cancel') }}</el-button><el-button type="primary" :disabled="Boolean(importPreview?.errorCount)" :loading="importing" @click="confirmImport">{{ t('admin.eval.confirmImport') }}</el-button></template>
  </el-dialog>

  <el-dialog v-model="runDetailVisible" :title="t('admin.eval.runDetail')" width="min(94vw, 900px)" destroy-on-close>
    <template v-if="runDetail">
      <div class="run-detail-summary">
        <el-tag :type="statusType(runDetail.run.status)">{{ statusLabel(runDetail.run.status) }}</el-tag>
        <span>{{ t('admin.eval.version', { version: runDetail.run.sourceRevision }) }}</span>
        <span>{{ t('admin.eval.judgeModel', { model: runDetail.run.judgeModel && runDetail.run.judgeModel !== 'disabled' ? runDetail.run.judgeModel : t('admin.disabled') }) }}</span>
        <el-link v-if="runDetail.run.langfuseRunUrl" type="primary" :href="runDetail.run.langfuseRunUrl" target="_blank">{{ t('admin.eval.openLangfuseDatasetRun') }}</el-link>
      </div>
      <details v-if="judgeStats?.cases" class="score-coverage">
        <summary>
          {{ t('admin.eval.judgeStatus', { count: formatNumber(judgeStats.cases) }) }}
          <span :class="{ 'score-error': judgeStats.incomplete }"> · {{ t('admin.eval.partial', { count: formatNumber(judgeStats.incomplete) }) }}</span>
        </summary>
        <div class="judge-stats">
          <span>{{ t('admin.eval.modelRequests', { count: formatNumber(judgeStats.requests) }) }}</span>
          <span>{{ t('admin.eval.retries', { count: formatNumber(judgeStats.retries) }) }}</span>
          <span>{{ t('admin.eval.recovered', { count: formatNumber(judgeStats.recovered) }) }}</span>
          <span>{{ t('admin.eval.limited', { count: formatNumber(judgeStats.rateLimited) }) }}</span>
          <span>{{ t('admin.eval.timeout', { count: formatNumber(judgeStats.timeouts) }) }}</span>
          <span>{{ t('admin.eval.invalid', { count: formatNumber(judgeStats.invalidResponses) }) }}</span>
          <span>{{ t('admin.eval.circuit', { count: formatNumber(judgeStats.circuitSkipped) }) }}</span>
        </div>
      </details>
      <details v-if="coverageRows.length" class="score-coverage" open>
        <summary>{{ t('admin.eval.averages') }}</summary>
        <el-table :data="coverageRows" size="small" max-height="300">
          <el-table-column :label="t('admin.eval.metric')" min-width="145">
            <template #default="{ row }">{{ scoreLabel(row.name) }}</template>
          </el-table-column>
          <el-table-column :label="t('admin.eval.mean')" min-width="90">
            <template #default="{ row }">{{ row.applicable ? formatScore(row.average) : t('admin.eval.na') }}</template>
          </el-table-column>
          <el-table-column :label="t('admin.eval.valid')" min-width="110">
            <template #default="{ row }">{{ formatNumber(row.valid) }} / {{ formatNumber(row.applicable) }}</template>
          </el-table-column>
          <el-table-column :label="t('admin.eval.missing')" width="80">
            <template #default="{ row }"><span :class="{ 'score-error': row.failed }">{{ formatNumber(row.failed) }}</span></template>
          </el-table-column>
          <el-table-column :label="t('admin.eval.na')" prop="skipped" :formatter="row => formatNumber(row.skipped)" width="90" />
        </el-table>
      </details>
      <el-table :data="runDetail.items" max-height="400">
        <el-table-column :label="t('admin.eval.case')" min-width="140">
          <template #default="{ row }">{{ row.caseSnapshot?.caseKey || '-' }}</template>
        </el-table-column>
        <el-table-column :label="t('admin.eval.question')" min-width="190" show-overflow-tooltip>
          <template #default="{ row }">{{ row.caseSnapshot?.input?.query }}</template>
        </el-table-column>
        <el-table-column :label="t('admin.eval.score')" min-width="300">
          <template #default="{ row }">
            <div v-if="row.errorMessage" class="score-error">{{ row.errorMessage }}</div>
            <el-tooltip v-for="score in row.scores" :key="score.name" :content="scoreDescription(score.name)" placement="top">
              <el-tag size="small" class="score-tag">{{ scoreLabel(score.name) }}: {{ formatScore(score.value) }}</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="Trace" width="80">
          <template #default="{ row }">
            <el-link v-if="row.langfuseTraceUrl" :href="row.langfuseTraceUrl" target="_blank" type="primary">{{ t('admin.eval.view') }}</el-link>
            <span v-else>-</span>
          </template>
        </el-table-column>
      </el-table>
    </template>
  </el-dialog>
</template>

<style scoped>
.evaluation-page { min-height: 100vh; background: #f6f8fc; }
.field-label { display: inline-flex; align-items: center; gap: 4px; }
.field-help-icon { color: #8b98aa; cursor: help; }
.field-help { margin-top: 5px; color: #8b98aa; font-size: 12px; line-height: 1.35; }
.tab-label { display: inline-flex; align-items: center; gap: 5px; line-height: 1; }
.tab-label .el-icon { display: inline-flex; align-items: center; }
.evaluation-workspace { min-height: 0; }
.evaluation-start {
  display: flex;
  padding: 32px 20px 9vh;
  background: radial-gradient(ellipse 52% 48% at 50% 34%, #ecf4ff, transparent), #fff;
}
.start-content {
  margin: auto;
  text-align: center;
}
.start-report {
  display: block;
  width: clamp(128px, 21vh, 180px);
  margin: 0 auto 20px;
}
.start-content h1 {
  margin: 0;
  color: #1d304c;
  font-size: clamp(22px, 2vw, 28px);
  line-height: 1.4;
}
.start-content p {
  margin: 12px auto 0;
  color: #61738c;
  font-size: 15px;
  line-height: 1.8;
  text-wrap: balance;
}
.start-content .el-button {
  margin-top: 26px;
  min-width: 140px;
  border-radius: 8px;
  box-shadow: 0 5px 14px #2679eb24;
}
.start-steps {
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 48px auto 0;
  padding: 0;
  list-style: none;
  color: #526780;
  font-size: 14px;
}
.start-steps li {
  display: flex;
  align-items: center;
  gap: 8px;
}
.start-steps .el-icon {
  font-size: 19px;
  color: #347ee5;
}
.start-steps li + li::before {
  content: "";
  width: 44px;
  height: 1px;
  margin: 0 12px 0 20px;
  background: #cdddf2;
}
@media (max-width: 720px) {
  .start-steps { display: grid; grid-template-columns: repeat(2, 1fr); margin-top: 36px; gap: 20px; font-size: 13px; }
  .start-steps li { flex-direction: column; }
  .start-steps li + li::before { display: none; }
}
.evaluation-sidebar { padding: 22px 14px; background: #fff; border-right: 1px solid #e9edf4; }
.evaluation-side-header { display: flex; align-items: flex-start; justify-content: space-between; padding: 0 8px 18px; }
.evaluation-side-header h1 { margin: 0; color: #1f2937; font-size: 20px; }
.evaluation-side-header p { margin: 7px 0 0; color: #8490a3; font-size: 12px; line-height: 1.5; }
.experiment-list { display: flex; flex-direction: column; gap: 7px; }
.experiment-item { display: flex; align-items: center; width: 100%; gap: 10px; padding: 12px 9px; border: 0; border-radius: 10px; background: transparent; text-align: left; cursor: pointer; transition: .18s; }
.experiment-item:hover { background: #f4f8ff; }.experiment-item.active { background: #edf4ff; }
.experiment-icon { display: grid; width: 30px; height: 30px; place-items: center; color: #2478ff; border-radius: 8px; background: #e8f1ff; }
.experiment-item-main { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 4px; }.experiment-item-main strong { overflow: hidden; color: #30394a; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }.experiment-item-main small { color: #98a2b3; font-size: 11px; }
.evaluation-hero-actions > .el-button + .el-button { margin-left: 0; }
.evaluation-main { padding: 28px 34px; }.evaluation-hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; padding: 24px 26px; border-radius: 14px; background: linear-gradient(112deg, #f2f7ff 0%, #fff 62%); border: 1px solid #e4edf9; }.evaluation-hero-title { display: flex; gap: 14px; }.evaluation-title-icon { display: grid; flex: 0 0 auto; width: 44px; height: 44px; place-items: center; color: #fff; border-radius: 12px; background: linear-gradient(135deg, #2478ff, #5b9bff); font-size: 22px; }.title-line { display: flex; align-items: center; gap: 10px; }.title-line h2 { margin: 0; color: #263246; font-size: 22px; }.evaluation-hero p { margin: 8px 0 5px; color: #68758a; font-size: 14px; }.evaluation-hero small { color: #99a5b5; }.evaluation-hero-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.evaluation-summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-top: 16px; }.evaluation-summary-grid article { display: flex; min-height: 112px; flex-direction: column; justify-content: center; gap: 8px; padding: 0 19px; border: 1px solid #edf0f5; border-radius: 12px; background: #fff; box-shadow: 0 2px 8px rgba(40, 54, 78, .03); }.evaluation-summary-grid span, .evaluation-summary-grid small { color: #8994a5; font-size: 12px; }.evaluation-summary-grid strong { color: #2a3548; font-size: 22px; }.evaluation-summary-grid strong.latest-run-status.is-success { color: #16a34a; }.evaluation-summary-grid strong.latest-run-status.is-danger { color: #dc2626; }.evaluation-summary-grid strong.latest-run-status.is-warning { color: #d97706; }
.sync-alert { margin-top: 16px; }.evaluation-content-card { margin-top: 16px; padding: 2px 22px 22px; border: 1px solid #edf0f5; border-radius: 12px; background: #fff; }.table-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 12px 0 17px; }.table-toolbar > div:first-child { display: flex; flex-direction: column; gap: 5px; }.table-toolbar strong { color: #29364a; }.table-toolbar span { color: #8a96a8; font-size: 12px; }.toolbar-actions { display: flex; gap: 8px; }.score-guide { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin: 0 0 16px; padding: 12px 14px; border: 1px solid #e4edf9; border-radius: 8px; background: #f8fbff; }.score-guide > div:first-child { display: flex; min-width: 188px; flex-direction: column; gap: 5px; }.score-guide strong { color: #3b4a62; font-size: 13px; }.score-guide span { color: #78869a; font-size: 12px; line-height: 1.45; }.score-guide-items { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 6px; }.score-guide-tag { display: inline-flex; align-items: center; gap: 4px; cursor: help; }.langfuse-link { margin-left: 12px; font-size: 13px; vertical-align: middle; }.evaluation-table { border: 1px solid #edf0f5; border-radius: 8px; overflow: hidden; }.hidden-file-input { display: none; }.form-inline { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }.form-inline.three { grid-template-columns: repeat(3, 1fr); }.form-inline :deep(.el-form-item) { min-width: 0; }.judge-stats { display: flex; flex-wrap: wrap; gap: 8px 20px; padding: 12px; color: var(--el-text-color-regular); background: var(--el-fill-color-light); border-radius: 8px; }
.score-coverage { margin-bottom: 18px; }
.score-coverage summary { cursor: pointer; font-weight: 600; padding-bottom: 8px; }
.score-error { color: var(--el-color-danger); overflow-wrap: anywhere; }
.run-detail-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; margin-bottom: 16px; color: #667085; }.score-tag { margin: 2px; cursor: help; }.import-error-table { margin-top: 14px; }
.evaluation-table-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px; margin-top: 10px; color: #8a96a8; font-size: 12px; }
.evaluation-table-footer .el-pagination { margin-left: auto; }
.score-guide { display: block; padding: 16px; border-color: #dfe9f7; background: linear-gradient(135deg, #f8fbff 0%, #fcfbff 100%); }
.score-guide-heading { display: flex; align-items: center; gap: 10px; margin-bottom: 13px; }
.score-guide-heading-icon, .score-type-icon { display: grid; place-items: center; flex: 0 0 auto; }
.score-guide-heading-icon { width: 30px; height: 30px; border-radius: 9px; color: #fff; background: linear-gradient(135deg, #4f8df7, #8467de); }
.score-guide-heading div, .score-type-card header div, .score-metric div { display: flex; min-width: 0; flex-direction: column; gap: 3px; }
.score-guide-heading strong { font-size: 14px; }.score-guide-heading span { font-size: 12px; }
.score-type-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.score-type-card { overflow: hidden; border: 1px solid; border-radius: 10px; background: #fff; }.score-type-card > header { display: flex; align-items: center; gap: 9px; padding: 10px 12px; }.score-type-card strong { color: #34445d; font-size: 13px; }.score-type-card small { color: #7a899d; font-size: 11px; line-height: 1.35; }
.score-type-card--rule { border-color: #dbeafd; }.score-type-card--rule > header { background: #f2f8ff; }.score-type-card--rule .score-type-icon, .score-type-card--rule .score-metric-dot { color: #2478ff; background: #dcecff; }
.score-type-card--judge { border-color: #eadffc; }.score-type-card--judge > header { background: #faf7ff; }.score-type-card--judge .score-type-icon, .score-type-card--judge .score-metric-dot { color: #7d5fd1; background: #eee7ff; }
.score-type-icon { width: 26px; height: 26px; border-radius: 8px; }
.score-metric-list { display: grid; grid-template-columns: 1fr 1fr; padding: 5px; gap: 4px; }
.score-metric { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 7px; border-radius: 7px; cursor: help; }.score-metric:hover { background: #f7f9fc; }.score-metric-dot { display: grid; width: 19px; height: 19px; place-items: center; border-radius: 50%; font-size: 11px; }.score-metric div { flex: 1; }.score-metric strong { overflow: hidden; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }.score-metric small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }.score-metric code { overflow: hidden; color: #8b98aa; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }.score-metric-help { color: #a4afbe; font-size: 12px; }
.case-actions { display: inline-flex; align-items: center; gap: 2px; }
@media (max-width: 1120px) { .evaluation-sidebar { width: 230px !important; }.evaluation-main { padding: 20px; }.evaluation-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }.evaluation-hero { flex-direction: column; }.evaluation-hero-actions { justify-content: flex-start; } }
@media (max-width: 760px) { .evaluation-sidebar { display: none; }.evaluation-main { padding: 14px; }.evaluation-summary-grid, .score-type-grid { grid-template-columns: 1fr; }.table-toolbar, .score-guide { align-items: flex-start; flex-direction: column; }.score-guide-items { justify-content: flex-start; }.form-inline, .form-inline.three { grid-template-columns: 1fr; }.evaluation-content-card { padding: 2px 12px 16px; }.evaluation-table-footer { align-items: flex-start; flex-direction: column; }.evaluation-table-footer .el-pagination { margin-left: 0; } }
.evaluation-hero-title, .evaluation-hero-title > div, .evaluation-main, .evaluation-content-card { min-width: 0; }
.title-line, .toolbar-actions { flex-wrap: wrap; }
.title-line h2, .evaluation-hero small, .evaluation-hero p, .score-type-card small { overflow-wrap: anywhere; }
@media (max-width: 760px) {
  .evaluation-workspace { flex-direction: column; overflow: auto; }
  .evaluation-workspace .evaluation-sidebar { display: block; width: 100% !important; max-height: 30vh; padding: 12px; }
  .evaluation-main { flex-shrink: 0; width: 100%; }
  .evaluation-hero { padding: 14px; gap: 14px; }
  .evaluation-hero-title { max-width: 100%; }
  .title-line h2, .score-metric strong, .score-metric small { white-space: normal; }
  .score-metric-list, .form-inline.two { grid-template-columns: minmax(0, 1fr); }
  .toolbar-actions .el-button, .evaluation-hero-actions .el-button { margin-left: 0; white-space: normal; height: auto; }
  .evaluation-table-footer { overflow-x: auto; max-width: 100%; }
  .table-toolbar > div, .toolbar-actions, .evaluation-table { max-width: 100%; min-width: 0; }
  .score-coverage, .run-detail-summary, .score-guide-heading { overflow-wrap: anywhere; }
  .form-inline :deep(.el-form-item__label) { height: auto; line-height: 1.4; }
}
</style>
