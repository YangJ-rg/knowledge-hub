<script setup>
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
const seconds = (ms) => ms == null ? '—' : (ms / 1000).toFixed(2) + ' 秒';
const percentage = (rate) => rate == null ? '—' : (rate * 100).toFixed(1) + '%';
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
const experimentDialogTitle = ref('新建评估实验');
const editingExperimentId = ref('');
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
const scoreDefinitions = [
  { name: 'answer_term_recall', type: 'rule', label: '关键答案词召回', cue: '关键字是否出现', description: '规则评分：回答中包含期望关键答案词的比例。' },
  { name: 'retrieval_document_recall', type: 'rule', label: '期望文档召回', cue: '目标文档是否引用', description: '规则评分：最终引用中命中期望文档标题的比例。' },
  { name: 'retrieval_mrr_at_10', type: 'rule', label: 'MRR@10', cue: '首个相关文档的排名', description: '前 10 条引用里，首个命中期望文档的排名取倒数。未命中得 0 分。' },
  { name: 'retrieval_ndcg_at_10', type: 'rule', label: 'NDCG@10', cue: '相关文档的整体排序', description: '前 10 条引用中，期望文档越靠前得分越高。同一文档只计首次命中，再按理想排序归一化。' },
  { name: 'refusal_accuracy', type: 'rule', label: '拒答准确性', cue: '该拒答时是否拒答', description: '规则评分：系统是否在应拒答时拒答、在应回答时正常回答。' },
  { name: 'citation_index_validity', type: 'rule', label: '引用编号有效性', cue: '[n] 是否真实存在', description: '规则评分：回答内的 [n] 引用编号是否能对应到真实引用；Direct 或拒答不应带引用。' },
  { name: 'answer_correctness', type: 'judge', label: '答案正确性', cue: '结论是否正确完整', description: 'LLM Judge 评分：回答结论与人工参考答案是否一致、完整。' },
  { name: 'context_relevance', type: 'judge', label: '证据相关性', cue: '引用是否切题', description: 'LLM Judge 评分：最终引用的证据是否与用户问题直接相关。' },
  { name: 'groundedness', type: 'judge', label: '证据支撑度', cue: '结论是否有证据', description: 'LLM Judge 评分：回答中的结论是否能由给出的引用证据支撑，避免无依据编造。' },
  { name: 'citation_correctness', type: 'judge', label: '引用正确性', cue: '引用是否支持结论', description: 'LLM Judge 评分：引用是否准确指向能够支持对应结论的证据。' },
];

const scoreGroups = [
  { type: 'rule', label: '规则评分', description: '按关键词、文档召回与排序、拒答和引用编号自动计算。', icon: Collection },
  { type: 'judge', label: 'LLM Judge 评分', description: '由评审模型判断答案和证据。直答、预期拒答跳过证据类指标。', icon: DataAnalysis },
];

const retrievalModes = [
  { value: 'auto', label: '自动路由', description: '根据问题意图自动选择直接回答、混合检索或其他适合的路径。' },
  { value: 'hybrid', label: '混合检索', description: '同时结合关键词检索和向量语义检索，适合大多数知识库问答。' },
  { value: 'graph', label: '知识图谱', description: '优先利用实体关系和图谱路径回答，适合关系查询和多跳问题。' },
  { value: 'agentic', label: 'Agentic RAG', description: '由 Agent 自主规划检索步骤并调用多种检索工具，适合复杂问题。' },
];

const riskLabels = { low: '低风险', medium: '中风险', high: '高风险' };

function scoresOfType(type) {
  return scoreDefinitions.filter((item) => item.type === type);
}

function modeMeta(value) {
  return retrievalModes.find((item) => item.value === value) ?? retrievalModes[0];
}

function modeLabel(value) {
  const mode = modeMeta(value);
  return `${mode.label}（${mode.value}）`;
}

function modeDescription(value) {
  return modeMeta(value).description;
}

function riskLabel(value) {
  return riskLabels[value] ?? riskLabels.medium;
}

function scoreLabel(name) {
  return scoreDefinitions.find((item) => item.name === name)?.label ?? name;
}

function scoreDescription(name) {
  return scoreDefinitions.find((item) => item.name === name)?.description ?? '该评分指标暂未配置说明。';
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
    ElMessage.error(errorMessage(error, '评估实验列表加载失败'));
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
    if (!silent) ElMessage.error(errorMessage(error, '评估实验详情加载失败'));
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
  experimentDialogTitle.value = '新建评估实验';
  experimentForm.value = createExperimentForm();
  experimentDialogVisible.value = true;
}

function openEditExperiment() {
  if (!selectedExperiment.value) return;
  editingExperimentId.value = selectedExperiment.value.id;
  experimentDialogTitle.value = '编辑评估实验';
  experimentForm.value = createExperimentForm(selectedExperiment.value);
  experimentDialogVisible.value = true;
}

async function saveExperiment() {
  if (!experimentForm.value.name.trim()) {
    ElMessage.warning('请填写实验名称');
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
    ElMessage.success(editingExperimentId.value ? '实验已更新' : '实验已创建');
    await loadExperiments(result.id);
  } catch (error) {
    ElMessage.error(errorMessage(error, '保存实验失败'));
  }
}

async function cloneExperiment() {
  if (!selectedExperiment.value) return;
  try {
    await ElMessageBox.confirm(
      `复制「${selectedExperiment.value.name}」及其全部测试用例？`,
      '复制评估实验',
      { type: 'info', confirmButtonText: '复制', cancelButtonText: '取消' },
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
    ElMessage.success('实验已复制');
    await loadExperiments(result.experiment.id);
  } catch (error) {
    ElMessage.error(errorMessage(error, '复制实验失败'));
  }
}

async function archiveExperiment() {
  if (!selectedExperiment.value) return;
  try {
    await ElMessageBox.confirm(
      '归档后不能继续编辑、同步或运行，但历史记录会保留。确定继续吗？',
      '归档评估实验',
      { type: 'warning', confirmButtonText: '归档', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(`/api/evaluations/experiments/${selectedExperiment.value.id}`, {
      method: 'DELETE',
    });
    ElMessage.success('实验已归档');
    await loadExperiments();
  } catch (error) {
    ElMessage.error(errorMessage(error, '归档实验失败'));
  }
}

async function deleteExperiment() {
  const experiment = selectedExperiment.value;
  if (!experiment || deletingExperiment.value) return;
  try {
    await ElMessageBox.prompt(
      `该操作会永久删除实验、测试用例、同步记录和全部运行结果，且无法恢复。请输入实验名称“${experiment.name}”确认删除。`,
      '彻底删除实验',
      {
        type: 'warning',
        confirmButtonText: '永久删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
        inputPlaceholder: experiment.name,
        inputValidator: (value) =>
          String(value || '').trim() === experiment.name
            ? true
            : '输入的实验名称不一致',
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
    ElMessage.success(`实验“${experiment.name}”已彻底删除`);
  } catch (error) {
    ElMessage.error(errorMessage(error, '删除实验失败'));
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
    ElMessage.warning('请填写用例编号和问题');
    return;
  }
  if (caseForm.value.direct && caseForm.value.refusal) {
    ElMessage.warning('Direct 用例不能同时设置为应拒答');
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
    ElMessage.success(editingCaseId.value ? '测试用例已更新' : '测试用例已创建');
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, '保存测试用例失败'));
  }
}

async function removeCase(row) {
  try {
    await ElMessageBox.confirm(
      `删除测试用例「${row.caseKey}」？下次同步会将它在 Langfuse Dataset 中归档，历史运行记录会保留。`,
      '删除测试用例',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(
      `/api/evaluations/experiments/${selectedExperiment.value.id}/cases/${row.id}`,
      { method: 'DELETE' },
    );
    ElMessage.success('测试用例已删除');
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, '删除测试用例失败'));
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
    ElMessage.error(errorMessage(error, 'Excel 校验失败'));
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
    ElMessage.success(`已导入 ${result.importedCount} 条测试用例`);
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, '导入测试用例失败'));
  } finally {
    importing.value = false;
  }
}

async function downloadTemplate() {
  try {
    const response = await fetch('/api/evaluations/cases/import-template');
    if (!response.ok) throw new Error((await response.text()) || '模板下载失败');
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = 'evaluation-cases-template.xlsx';
    anchor.click();
    URL.revokeObjectURL(href);
  } catch (error) {
    ElMessage.error(errorMessage(error, '下载模板失败'));
  }
}

async function syncDataset() {
  if (!selectedExperiment.value || syncing.value) return;
  syncing.value = true;
  try {
    await fetchJson(`/api/evaluations/experiments/${selectedExperiment.value.id}/dataset-syncs`, {
      method: 'POST',
    });
    ElMessage.success('同步任务已提交，请稍后查看状态');
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, '提交同步任务失败'));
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
    ElMessage.success('实验运行任务已提交，请稍后查看结果');
    activeTab.value = 'runs';
    await refreshSelected();
  } catch (error) {
    ElMessage.error(errorMessage(error, '提交实验运行失败'));
  } finally {
    running.value = false;
  }
}

async function showRun(row) {
  try {
    runDetail.value = await fetchJson(`/api/evaluations/runs/${row.id}`);
    runDetailVisible.value = true;
  } catch (error) {
    ElMessage.error(errorMessage(error, '运行详情加载失败'));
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
    draft: '草稿', active: '启用', archived: '已归档',
    not_synced: '未同步', syncing: '同步中', synced: '已同步', outdated: '待同步', failed: '失败',
    queued: '排队中', running: '运行中', succeeded: '已通过', gate_failed: '门禁未通过',
  }[status] ?? status ?? '-';
}

function statusTextClass(status) {
  if (status === 'succeeded') return 'is-success';
  if (['gate_failed', 'failed'].includes(status)) return 'is-danger';
  if (['queued', 'running', 'syncing', 'outdated'].includes(status)) return 'is-warning';
  return '';
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function formatScore(value) {
  return Number.isFinite(value) ? value.toFixed(2) : '—';
}

const judgeStats = computed(() => runDetail.value?.run?.summaryScores?.judgeStats);

const coverageRows = computed(() => {
  const summary = runDetail.value?.run?.summaryScores;
  const coverage = summary?.coverage ?? {};
  const names = new Set([...scoreDefinitions.map(item => item.name), ...Object.keys(coverage)]);
  return [...names].filter(name => coverage[name]).map(name => ({
    name, ...coverage[name], average: summary[name],
  }));
});

function coverageCaption(run) {
  const count = run?.summaryScores?.coverage?.groundedness;
  if (!count) return run?.judgeModel === 'disabled' ? 'Judge 未启用' : '最近一次运行平均分';
  return count.applicable ? `有效样本 ${count.valid} / ${count.applicable}` : '本轮无适用样本';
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
      element-loading-text="正在删除实验及关联数据..."
    >
      <el-main v-if="!experiments.length" v-loading="loading" class="evaluation-start">
        <section v-if="listLoadFailed" class="start-content">
          <h1>评估实验加载失败</h1>
          <el-button type="primary" @click="loadExperiments()">重新加载</el-button>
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
          <h1>创建第一个评估实验</h1>
          <p>用同一组问题对比不同版本的检索结果和回答质量。</p>
          <el-button type="primary" size="large" @click="openCreateExperiment">新建实验</el-button>
          <ol class="start-steps" aria-label="实验流程">
            <li><el-icon><Collection /></el-icon>添加测试用例</li>
            <li><el-icon><Refresh /></el-icon>同步测试集</li>
            <li><el-icon><VideoPlay /></el-icon>运行评估</li>
            <li><el-icon><DataAnalysis /></el-icon>查看逐题结果</li>
          </ol>
        </section>
      </el-main>
      <el-aside v-else class="evaluation-sidebar" width="286px">
        <div class="evaluation-side-header">
          <div>
            <h1>质量评估</h1>
            <p>维护测试集并运行 RAG 回归实验</p>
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
              <small>{{ item.enabledCaseCount }}/{{ item.caseCount }} 条启用用例</small>
            </span>
            <el-tag size="small" :type="statusType(item.syncStatus)" effect="light">
              {{ statusLabel(item.syncStatus) }}
            </el-tag>
          </button>
        </div>
      </el-aside>

      <el-main v-if="experiments.length" v-loading="detailLoading" class="evaluation-main">
        <el-empty v-if="!selectedExperiment && !detailLoading" :image-size="90" description="请选择一个评估实验" />

        <template v-else-if="selectedExperiment">
          <section class="evaluation-hero">
            <div class="evaluation-hero-title">
              <div class="evaluation-title-icon"><el-icon><DataAnalysis /></el-icon></div>
              <div>
                <div class="title-line">
                  <h2>{{ selectedExperiment.name }}</h2>
                  <el-tag :type="statusType(selectedExperiment.status)" effect="light">{{ statusLabel(selectedExperiment.status) }}</el-tag>
                </div>
                <p>{{ selectedExperiment.description || '尚未填写实验说明。' }}</p>
                <small>Dataset：{{ selectedExperiment.datasetName }} · 版本 {{ selectedExperiment.revision }}</small>
              </div>
            </div>
            <div class="evaluation-hero-actions">
              <el-button @click="openEditExperiment"><el-icon><EditPen /></el-icon>编辑</el-button>
              <el-button @click="cloneExperiment"><el-icon><CopyDocument /></el-icon>复制实验</el-button>
              <el-button @click="archiveExperiment"><el-icon><Box /></el-icon>归档实验</el-button>
              <el-button type="danger" plain :loading="deletingExperiment" @click="deleteExperiment">
                <el-icon><Delete /></el-icon>删除实验
              </el-button>
              <el-button
                type="primary"
                plain
                :loading="syncing || selectedExperiment.syncStatus === 'syncing'"
                :disabled="!canSyncDataset"
                @click="syncDataset"
              >
                <el-icon><Connection /></el-icon>
                同步数据
              </el-button>
              <el-button
                type="primary"
                :loading="running"
                :disabled="selectedExperiment.status === 'archived' || hasUnsyncedChanges || !enabledCaseCount || activeJob"
                @click="runExperiment"
              >
                <el-icon><VideoPlay /></el-icon>运行实验
              </el-button>
            </div>
          </section>

          <section class="evaluation-summary-grid">
            <article><span>测试用例</span><strong>{{ cases.length }}</strong><small>{{ enabledCaseCount }} 条已启用</small></article>
            <article><span>Dataset 同步</span><strong><el-tag :type="statusType(selectedExperiment.syncStatus)">{{ statusLabel(selectedExperiment.syncStatus) }}</el-tag></strong><small>已同步版本 {{ selectedExperiment.syncedRevision ?? '-' }}</small></article>
            <article><span>最近运行</span><strong :class="['latest-run-status', statusTextClass(detail.latestRun?.status)]">{{ detail.latestRun ? statusLabel(detail.latestRun.status) : '未运行' }}</strong><small>{{ formatDate(detail.latestRun?.createdAt) }}</small></article>
            <article><span>证据支撑度</span><strong>{{ formatScore(detail.latestRun?.summaryScores?.groundedness) }}</strong><small>{{ coverageCaption(detail.latestRun) }}</small></article>
          </section>

          <el-alert
            v-if="hasUnsyncedChanges"
            class="sync-alert"
            type="warning"
            :closable="false"
            show-icon
            title="测试数据已发生变化，请先同步到 Langfuse Dataset，再运行实验。"
          />

          <section class="evaluation-content-card">
            <el-tabs v-model="activeTab">
              <el-tab-pane name="cases">
                <template #label><span class="tab-label"><el-icon><Collection /></el-icon><span>测试用例</span></span></template>
                <div class="table-toolbar">
                  <div><strong>测试用例</strong><span>单条配置或 Excel 批量导入，修改后会生成新的测试集版本。</span></div>
                  <div class="toolbar-actions">
                    <input ref="importInput" class="hidden-file-input" type="file" accept=".xlsx" @change="handleImport" />
                    <el-button @click="downloadTemplate"><el-icon><Download /></el-icon>模板</el-button>
                    <el-button :loading="importing" @click="triggerImport"><el-icon><Upload /></el-icon>Excel 导入</el-button>
                    <el-button type="primary" :disabled="selectedExperiment.status === 'archived'" @click="openCreateCase"><el-icon><Plus /></el-icon>新建用例</el-button>
                  </div>
                </div>
                <el-table :data="pagedCases" row-key="id" class="evaluation-table">
                  <el-table-column resizable label="用例编号" min-width="140"><template #default="{ row }"><strong>{{ row.caseKey }}</strong></template></el-table-column>
                  <el-table-column resizable label="问题" min-width="190" show-overflow-tooltip><template #default="{ row }">{{ row.input?.query }}</template></el-table-column>
                  <el-table-column resizable label="模式" min-width="130"><template #default="{ row }"><el-tooltip :content="modeDescription(row.input?.mode)" placement="top"><el-tag size="small">{{ modeLabel(row.input?.mode) }}</el-tag></el-tooltip></template></el-table-column>
                  <el-table-column resizable label="风险" width="92"><template #default="{ row }"><el-tag size="small" :type="row.metadata?.risk === 'high' ? 'danger' : row.metadata?.risk === 'low' ? 'info' : 'warning'">{{ riskLabel(row.metadata?.risk) }}</el-tag></template></el-table-column>
                  <el-table-column resizable label="状态" width="90"><template #default="{ row }"><el-tag size="small" :type="row.enabled ? 'success' : 'info'">{{ row.enabled ? '已启用' : '已停用' }}</el-tag></template></el-table-column>
                  <el-table-column resizable label="同步状态" width="100"><template #default="{ row }"><el-tag size="small" :type="statusType(caseSyncState(row))">{{ statusLabel(caseSyncState(row)) }}</el-tag></template></el-table-column>
                  <el-table-column resizable label="操作" width="94" fixed="right"><template #default="{ row }"><div class="case-actions"><el-tooltip content="编辑用例" placement="top"><el-button text circle type="primary" aria-label="编辑用例" @click="openEditCase(row)"><el-icon><EditPen /></el-icon></el-button></el-tooltip><el-tooltip content="删除用例" placement="top"><el-button text circle type="danger" aria-label="删除用例" @click="removeCase(row)"><el-icon><Delete /></el-icon></el-button></el-tooltip></div></template></el-table-column>
                  <template #empty><el-empty :image-size="76" description="暂无测试用例，请新建或导入 Excel" /></template>
                </el-table>
                <div class="evaluation-table-footer">
                  <span>共 {{ cases.length }} 条</span>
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
                <template #label><span class="tab-label"><el-icon><Finished /></el-icon><span>运行记录</span></span></template>
                <div class="table-toolbar"><div><strong>实验运行</strong><span>每次运行固定引用一个测试集版本，可查看 Langfuse Dataset Run 与逐题结果。</span></div><el-button plain :loading="detailLoading" @click="selectExperiment(selectedId)"><el-icon><Refresh /></el-icon>刷新</el-button></div>
                <el-table :data="pagedRuns" row-key="id" class="evaluation-table">
                  <el-table-column resizable label="运行时间" min-width="160"><template #default="{ row }">{{ formatDate(row.createdAt) }}</template></el-table-column>
                  <el-table-column resizable label="版本" width="86"><template #default="{ row }">v{{ row.sourceRevision }}</template></el-table-column>
                  <el-table-column resizable label="状态" width="116"><template #default="{ row }"><el-tag size="small" :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag></template></el-table-column>
                  <el-table-column label="问答 P95" width="110"><template #default="{ row }">{{ seconds(row.summaryScores?.latency_p95_ms) }}</template></el-table-column>
                  <el-table-column label="10 秒内完成" width="120"><template #default="{ row }">{{ percentage(row.summaryScores?.within_10s) }}</template></el-table-column>
                  <el-table-column resizable label="正确性" width="110"><template #default="{ row }">{{ formatScore(row.summaryScores?.answer_correctness) }}</template></el-table-column>
                  <el-table-column resizable label="支撑度" width="110"><template #default="{ row }">{{ formatScore(row.summaryScores?.groundedness) }}</template></el-table-column>
                  <el-table-column resizable label="失败项" min-width="180" show-overflow-tooltip><template #default="{ row }">{{ localizeFailure(row.gateFailures?.join('，')) || row.errorMessage || '-' }}</template></el-table-column>
                  <el-table-column resizable label="操作" width="168" fixed="right"><template #default="{ row }"><el-button text type="primary" @click="showRun(row)">详情</el-button><el-link v-if="row.langfuseRunUrl" class="langfuse-link" type="primary" :href="row.langfuseRunUrl" target="_blank" :underline="false">Langfuse</el-link></template></el-table-column>
                  <template #empty><el-empty :image-size="76" description="尚未运行实验" /></template>
                </el-table>
                <div class="evaluation-table-footer">
                  <span>共 {{ runs.length }} 条</span>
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
                <template #label><span class="tab-label"><el-icon><DataAnalysis /></el-icon><span>评分指标说明</span></span></template>
                <section class="score-guide score-guide-page">
                  <header class="score-guide-heading"><span class="score-guide-heading-icon"><el-icon><DataAnalysis /></el-icon></span><div><strong>如何阅读评分</strong><span>评分范围为 0–1，越高越好。缺少对应标签的指标不计入均分，适用但缺分的用例会导致门禁不通过。</span></div></header>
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
      <el-form-item label="实验名称" required><el-input v-model="experimentForm.name" maxlength="200" show-word-limit placeholder="例如：考勤制度发布回归" /></el-form-item>
      <el-form-item label="实验说明"><el-input v-model="experimentForm.description" type="textarea" :rows="3" maxlength="4000" show-word-limit placeholder="说明测试集的范围、版本和使用场景" /></el-form-item>
      <div class="form-inline"><el-form-item label="默认检索模式"><el-select v-model="experimentForm.defaultMode"><el-option v-for="mode in retrievalModes" :key="mode.value" :label="modeLabel(mode.value)" :value="mode.value" /></el-select><div class="field-help">{{ modeDescription(experimentForm.defaultMode) }}</div></el-form-item><el-form-item label="默认 topK"><el-input-number v-model="experimentForm.defaultTopK" :min="1" :max="20" /></el-form-item></div>
    </el-form>
    <template #footer><el-button @click="experimentDialogVisible = false">取消</el-button><el-button type="primary" @click="saveExperiment">保存</el-button></template>
  </el-dialog>

  <el-dialog v-model="caseDialogVisible" :title="editingCaseId ? '编辑测试用例' : '新建测试用例'" width="900px" destroy-on-close>
    <el-form label-position="top">
      <div class="form-inline"><el-form-item label="用例编号" required><el-input v-model="caseForm.caseKey" placeholder="attendance-late-rule" /></el-form-item><el-form-item label="检索模式"><el-select v-model="caseForm.mode"><el-option v-for="mode in retrievalModes" :key="mode.value" :label="modeLabel(mode.value)" :value="mode.value" /></el-select><div class="field-help">{{ modeDescription(caseForm.mode) }}</div></el-form-item><el-form-item label="topK"><el-input-number v-model="caseForm.topK" :min="1" :max="20" /></el-form-item></div>
      <el-form-item label="问题" required><el-input v-model="caseForm.query" type="textarea" :rows="2" /></el-form-item>
      <div class="form-inline two"><el-form-item label="期望任务类型（分号分隔）"><el-input v-model="caseForm.expectedTaskTypes" placeholder="knowledge_query;summarize;translate" /><div class="field-help">选填，重复类型请重复填写；填写后启用多意图评分。</div></el-form-item><el-form-item label="期望依赖（分号分隔）"><el-input v-model="caseForm.expectedDependencies" placeholder="t1->t2;t2->t3" /><div class="field-help">留空表示任务之间无依赖。评估不执行记忆写入或外部业务调用。</div></el-form-item></div>
      <el-form-item label="参考答案"><el-input v-model="caseForm.referenceAnswer" type="textarea" :rows="2" placeholder="供 LLM Judge 对照的人工确认结论" /></el-form-item>
      <div class="form-inline two"><el-form-item label="关键答案词（分号分隔）"><el-input v-model="caseForm.answerTerms" placeholder="30 分钟;补卡说明" /></el-form-item><el-form-item label="期望文档标题（分号分隔）"><el-input v-model="caseForm.documentTitles" placeholder="考勤制度" /></el-form-item></div>
      <div class="form-inline three"><el-form-item label="是否应拒答"><el-switch v-model="caseForm.refusal" active-text="是" inactive-text="否" /></el-form-item><el-form-item><template #label><span class="field-label">是否 Direct<el-tooltip content="Direct 表示无需知识库检索的直接对话，例如“你好”“谢谢”。选“是”用于检验系统是否正确跳过 RAG 检索。" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-switch v-model="caseForm.direct" active-text="是" inactive-text="否" /><div class="field-help">问候等无需检索的问题选“是”。</div></el-form-item><el-form-item><template #label><span class="field-label">是否启用<el-tooltip content="启用的用例会同步到 Langfuse Dataset，并参与后续实验运行；停用后不会进入新一轮评估，但会保留历史运行记录。" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-switch v-model="caseForm.enabled" active-text="启用" inactive-text="停用" /><div class="field-help">停用可暂时排除用例，历史结果仍保留。</div></el-form-item></div>
      <div class="form-inline three"><el-form-item><template #label><span class="field-label">分类<el-tooltip content="用于按业务或能力类型筛选评估结果，不参与评分；它不同于风险等级。可填写 policy、unanswerable、routing 等自定义值。" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-input v-model="caseForm.category" placeholder="例如：policy、unanswerable、routing" /><div class="field-help">仅用于组织和筛选，不参与评分。</div></el-form-item><el-form-item label="风险等级"><el-select v-model="caseForm.risk"><el-option label="低风险" value="low" /><el-option label="中风险" value="medium" /><el-option label="高风险" value="high" /></el-select></el-form-item><el-form-item><template #label><span class="field-label">标签（分号分隔）<el-tooltip content="标签用于补充多个可交叉筛选的具体特征，例如“考勤;制度;高频问题”。不参与评分，可按需要自由填写。" placement="top"><el-icon class="field-help-icon"><WarningFilled /></el-icon></el-tooltip></span></template><el-input v-model="caseForm.tags" placeholder="例如：考勤;制度;高频问题" /><div class="field-help">多个标签用分号分隔，仅用于筛选。</div></el-form-item></div>
      <el-form-item label="备注"><el-input v-model="caseForm.remark" maxlength="2000" /></el-form-item>
    </el-form>
    <template #footer><el-button @click="caseDialogVisible = false">取消</el-button><el-button type="primary" @click="saveCase">保存</el-button></template>
  </el-dialog>

  <el-dialog v-model="importPreviewVisible" title="Excel 导入预览" width="760px" destroy-on-close>
    <el-alert v-if="importPreview?.errorCount" type="error" :closable="false" show-icon :title="`发现 ${importPreview.errorCount} 行错误，请修复后重新上传。`" />
    <el-alert v-else type="success" :closable="false" show-icon :title="`校验通过，准备导入 ${importPreview?.validCount ?? 0} 条测试用例。`" />
    <el-table :data="importPreview?.errors || []" max-height="260" class="import-error-table"><el-table-column prop="row" label="行号" width="80" /><el-table-column prop="message" label="错误说明" /></el-table>
    <template #footer><el-button @click="importPreviewVisible = false">取消</el-button><el-button type="primary" :disabled="Boolean(importPreview?.errorCount)" :loading="importing" @click="confirmImport">确认导入</el-button></template>
  </el-dialog>

  <el-dialog v-model="runDetailVisible" title="评估运行详情" width="900px" destroy-on-close>
    <template v-if="runDetail">
      <div class="run-detail-summary">
        <el-tag :type="statusType(runDetail.run.status)">{{ statusLabel(runDetail.run.status) }}</el-tag>
        <span>测试集版本 v{{ runDetail.run.sourceRevision }}</span>
        <span>Judge：{{ runDetail.run.judgeModel || 'disabled' }}</span>
        <el-link v-if="runDetail.run.langfuseRunUrl" type="primary" :href="runDetail.run.langfuseRunUrl" target="_blank">打开 Langfuse Dataset Run</el-link>
      </div>
      <details v-if="judgeStats?.cases" class="score-coverage">
        <summary>
          LLM Judge 运行情况 · {{ judgeStats.cases }} 题
          <span :class="{ 'score-error': judgeStats.incomplete }"> · {{ judgeStats.incomplete }} 题评分不完整</span>
        </summary>
        <div class="judge-stats">
          <span>模型请求 {{ judgeStats.requests }} 次</span>
          <span>其中重试 {{ judgeStats.retries }} 次</span>
          <span>重试后补齐 {{ judgeStats.recovered }} 题</span>
          <span>限流 {{ judgeStats.rateLimited }} 次</span>
          <span>超时 {{ judgeStats.timeouts }} 次</span>
          <span>格式异常或漏评 {{ judgeStats.invalidResponses }} 次</span>
          <span>熔断拦截 {{ judgeStats.circuitSkipped }} 次</span>
        </div>
      </details>
      <details v-if="coverageRows.length" class="score-coverage" open>
        <summary>指标均分与样本数</summary>
        <el-table :data="coverageRows" size="small" max-height="300">
          <el-table-column label="指标" min-width="145">
            <template #default="{ row }">{{ scoreLabel(row.name) }}</template>
          </el-table-column>
          <el-table-column label="均分" min-width="90">
            <template #default="{ row }">{{ row.applicable ? formatScore(row.average) : '不适用' }}</template>
          </el-table-column>
          <el-table-column label="有效 / 适用" min-width="110">
            <template #default="{ row }">{{ row.valid }} / {{ row.applicable }}</template>
          </el-table-column>
          <el-table-column label="缺失" width="80">
            <template #default="{ row }"><span :class="{ 'score-error': row.failed }">{{ row.failed }}</span></template>
          </el-table-column>
          <el-table-column label="不适用" prop="skipped" width="90" />
        </el-table>
      </details>
      <el-table :data="runDetail.items" max-height="400">
        <el-table-column label="用例" min-width="140">
          <template #default="{ row }">{{ row.caseSnapshot?.caseKey || '-' }}</template>
        </el-table-column>
        <el-table-column label="问题" min-width="190" show-overflow-tooltip>
          <template #default="{ row }">{{ row.caseSnapshot?.input?.query }}</template>
        </el-table-column>
        <el-table-column label="评分" min-width="300">
          <template #default="{ row }">
            <div v-if="row.errorMessage" class="score-error">{{ localizeFailure(row.errorMessage) }}</div>
            <el-tooltip v-for="score in row.scores" :key="score.name" :content="scoreDescription(score.name)" placement="top">
              <el-tag size="small" class="score-tag">{{ scoreLabel(score.name) }}: {{ formatScore(score.value) }}</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="Trace" width="80">
          <template #default="{ row }">
            <el-link v-if="row.langfuseTraceUrl" :href="row.langfuseTraceUrl" target="_blank" type="primary">查看</el-link>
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
</style>
