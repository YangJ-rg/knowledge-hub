<script setup>
import { useLatestRequest, createQueue } from '../lib/requests';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Check,
  Collection,
  DataAnalysis,
  Delete,
  Document,
  Download,
  FolderOpened,
  House,
  More,
  Promotion,
  Refresh,
  Search,
  Upload,
  View,
} from '@element-plus/icons-vue';
import {
  getDocumentCategoryTagStyle,
  getDocumentCategoryTagType,
} from '../lib/documentCategory';
import { renderMarkdown as renderMarkdownPreview } from '../lib/markdownPreview';
import {
  appendUserContextToFormData,
  appendUserContextToSearchParams,
  getCurrentUserContext,
  withUserContextUrl,
} from '../lib/userContext';
import AppHeader from '../components/AppHeader.vue';
import { fetchCurrentAccess } from '../lib/moduleAccess.js';

const scopeItems = [
  { key: 'mine', label: '我的文档', icon: FolderOpened },
  { key: 'public', label: '公共文档', icon: House },
  { key: 'code-mine', label: '我的代码库', icon: Collection },
  { key: 'code-public', label: '公共代码库', icon: Collection },
  { key: 'review', label: '审核工作台', icon: Check },
];

const documents = ref([]);
const categories = ref([]);
const loading = ref(false);
const uploadTasks = ref([]);
const uploadTasksLoading = ref(false);
const keyword = ref('');
const documentScopes = new Set(['mine', 'public', 'code-mine', 'code-public', 'review']);

function readDocumentRoute() {
  const hash = window.location.hash;
  const path = hash.replace(/^#\//, '').split('?')[0];
  const query = new URLSearchParams(hash.split('?')[1] || '');
  const scope = path.startsWith('documents/')
    ? path.slice('documents/'.length)
    : query.get('scope');
  return {
    scope: documentScopes.has(scope) ? scope : 'mine',
    documentId: query.get('documentId') || '',
  };
}

const initialDocumentRoute = readDocumentRoute();
const activeScope = ref(initialDocumentRoute.scope);
const reviewTargetDocumentId = ref(initialDocumentRoute.documentId);
const statusFilter = ref('');
const fileTypeFilter = ref('');
const permissionFilter = ref('');
const categoryFilter = ref('');
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const selectedRows = ref([]);
const fileInput = ref(null);
const retryFileInput = ref(null);
const rejectedDocumentFileInput = ref(null);
const rejectedDocument = ref(null);
const retryUploadTask = ref(null);
const retryingUploadTaskId = ref('');
const deletingUploadTaskId = ref('');
const previewVisible = ref(false);
const previewLoading = ref(false);
const activeDocument = ref(null);
const savingImageCorrection = ref(false);
const imageOcrDraft = ref('');
const user = getCurrentUserContext();
const currentAccess = ref({ permissionCodes: [], isSystemAdmin: false });
const codeRepositories = ref([]);
const reviewDocuments = ref([]);
const reviewRepositories = ref([]);
const reviewLoading = ref(false);
const reviewKind = ref('documents');
const reviewKeyword = ref('');
const reviewStatusFilter = ref('pending');
const reviewPage = ref(1);
const reviewPageSize = ref(10);
const codeKeyword = ref('');
const codeStatusFilter = ref('');
const codePage = ref(1);
const codePageSize = ref(10);
const codeRepositoryScope = ref('mine');
const codeRepositoriesLoading = ref(false);
const codeRepositoryVisibilityUpdating = ref('');
const codeRepositoryDeleting = ref(false);
const deletingCodeRepositoryName = ref('');
const codeRepositoryError = ref('');
const gitImportVisible = ref(false);
const gitImporting = ref(false);
const gitBranchesLoading = ref(false);
const gitBranches = ref([]);
const gitBranchError = ref('');
const gitImportForm = ref({
  gitUrl: '',
  branch: '',
  name: '',
  sshPrivateKey: '',
  sshPassphrase: '',
  isPublic: false,
});
const codeAnalysisVisible = ref(false);
const codeAnalysisLoading = ref(false);
const codeAnalysisSubmitting = ref(false);
const codeAnalysisRepository = ref(null);
const codeAnalysisTask = ref(null);
let codeAnalysisPollTimer = null;
let uploadTasksInitialized = false;
let uploadTaskPollTimer = null;
let codeRepositoryPollTimer = null;
let codeRepositoryRequestVersion = 0;
const CODE_REPOSITORY_REQUEST_TIMEOUT_MS = 10000;
// Git 网络请求必须有客户端超时。否则后端网络探测/克隆异常时，
// Element Plus 按钮会一直保持 loading，用户无法判断是失败还是仍在执行。
const CODE_REPOSITORY_ACTION_TIMEOUT_MS = 15000;
const GIT_BRANCH_REQUEST_TIMEOUT_MS = 35000;
const activeUploadStatuses = new Set(['uploading', 'parsing', 'saving']);
const activeUploadTaskCount = computed(
  () =>
    uploadTasks.value.filter((task) => activeUploadStatuses.has(task.status))
      .length,
);
const canReviewDocuments = computed(
  () => currentAccess.value.isSystemAdmin || currentAccess.value.permissionCodes.includes('document:review'),
);
const visibleScopeItems = computed(() =>
  scopeItems.filter(
    (item) => item.key !== 'review' || canReviewDocuments.value,
  ),
);
const canReviewCode = computed(
  () => currentAccess.value.isSystemAdmin || currentAccess.value.permissionCodes.includes('code:manage'),
);
const visibleUploadTasks = computed(() => {
  const active = uploadTasks.value.filter((task) =>
    activeUploadStatuses.has(task.status),
  );
  const failed = uploadTasks.value.filter(
    (task) => task.status === 'failed',
  );
  return [...active, ...failed].slice(0, 5);
});
const activeDocumentMarkdownHtml = computed(() => {
  return renderMarkdownPreview(
    activeDocument.value?.content || '',
    activeDocument.value?.parseAssets ?? [],
  );
});
const activeImageAnalysis = computed(() => {
  const analysis = activeDocument.value?.parseMeta?.imageAnalysis;
  return analysis && typeof analysis === 'object' ? analysis : null;
});
const activeImagePreprocessing = computed(() => {
  const preprocessing = activeDocument.value?.parseMeta?.preprocessing;
  return preprocessing && typeof preprocessing === 'object'
    ? preprocessing
    : null;
});
const activeImageKeyValues = computed(() =>
  Array.isArray(activeImageAnalysis.value?.keyValues)
    ? activeImageAnalysis.value.keyValues
    : [],
);
const activeImageTables = computed(() =>
  Array.isArray(activeImageAnalysis.value?.tables)
    ? activeImageAnalysis.value.tables
    : [],
);
const activeImageRegions = computed(() =>
  Array.isArray(activeImageAnalysis.value?.regions)
    ? activeImageAnalysis.value.regions
    : [],
);
const activeImageWarnings = computed(() =>
  Array.isArray(activeImageAnalysis.value?.warnings)
    ? activeImageAnalysis.value.warnings
    : [],
);
const activeImageObjects = computed(() =>
  Array.isArray(activeImageAnalysis.value?.objects)
    ? activeImageAnalysis.value.objects
    : [],
);
const activeImageUncertainFields = computed(() =>
  Array.isArray(activeImageAnalysis.value?.uncertainFields)
    ? activeImageAnalysis.value.uncertainFields
    : [],
);
const activeImageDiagnostics = computed(() => {
  const meta = activeDocument.value?.parseMeta ?? {};
  return [
    ['图片类型', getImageTypeLabel(activeImageAnalysis.value?.imageType)],
    ['置信度', formatConfidence(activeImageAnalysis.value?.confidence)],
    ['OCR 字符', meta.ocrTextLength],
    ['表格数', meta.tableCount],
    ['字段数', meta.keyValueCount],
    ['区域数', meta.regionCount],
    ['缓存命中', meta.ocrCacheHit ? '是' : '否'],
  ].filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  );
});

const displayedDocuments = computed(() => {
  return documents.value.filter((item) => {
    if (activeScope.value === 'public' && !item.isPublic) return false;
    if (
      fileTypeFilter.value &&
      getFileExtension(item) !== fileTypeFilter.value
    ) {
      return false;
    }
    if (permissionFilter.value === 'public' && !item.isPublic) return false;
    if (permissionFilter.value === 'private' && item.isPublic) return false;
    return true;
  });
});

function switchScope(scope) {
  if (scope === 'review' && !canReviewDocuments.value) return;
  if (documentScopes.has(scope)) {
    window.location.hash = `/documents/${scope}`;
    applyDocumentRoute();
  }
}

function applyDocumentRoute() {
  const route = readDocumentRoute();
  activeScope.value = route.scope;
  reviewTargetDocumentId.value = route.documentId;
  page.value = 1;
  if (route.scope === 'review') {
    resetCodeRepositoryPolling();
    void loadReviewWorkbench();
    return;
  }
  if (route.scope === 'code-mine' || route.scope === 'code-public') {
    codeRepositoryScope.value = route.scope === 'code-public' ? 'public' : 'mine';
    codePage.value = 1;
    codeKeyword.value = '';
    codeStatusFilter.value = '';
    void loadCodeRepositories({ scope: codeRepositoryScope.value });
  } else {
    resetCodeRepositoryPolling();
    void loadDocuments();
  }
}

function handleDocumentHashChange() {
  const route = readDocumentRoute();
  if (
    route.scope === activeScope.value &&
    route.documentId === reviewTargetDocumentId.value
  ) {
    return;
  }
  applyDocumentRoute();
}

const filteredReviewDocuments = computed(() => filterReviewItems(reviewDocuments.value));
const filteredReviewRepositories = computed(() => filterReviewItems(reviewRepositories.value));
const pagedReviewDocuments = computed(() => {
  const start = (reviewPage.value - 1) * reviewPageSize.value;
  return filteredReviewDocuments.value.slice(start, start + reviewPageSize.value);
});
const pagedReviewRepositories = computed(() => {
  const start = (reviewPage.value - 1) * reviewPageSize.value;
  return filteredReviewRepositories.value.slice(start, start + reviewPageSize.value);
});
const filteredCodeRepositories = computed(() => {
  const keyword = codeKeyword.value.trim().toLowerCase();
  return codeRepositories.value.filter((item) => {
    if (codeStatusFilter.value && item.status !== codeStatusFilter.value) return false;
    if (!keyword) return true;
    return [item.name, item.remoteUrl, item.rootPath, item.branchName]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword));
  });
});
const pagedCodeRepositories = computed(() => {
  const start = (codePage.value - 1) * codePageSize.value;
  return filteredCodeRepositories.value.slice(start, start + codePageSize.value);
});

watch([codeKeyword, codeStatusFilter], () => {
  codePage.value = 1;
});

watch([reviewKeyword, reviewStatusFilter, reviewKind], () => {
  reviewPage.value = 1;
});

function filterReviewItems(items) {
  const keyword = reviewKeyword.value.trim().toLowerCase();
  return items.filter((item) => {
    if (reviewStatusFilter.value && item.reviewStatus !== reviewStatusFilter.value) {
      return false;
    }
    if (!keyword) return true;
    return [item.title, item.name, item.remoteUrl, item.rootPath, item.reviewComment]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword));
  });
}

function resetReviewFilters() {
  reviewKeyword.value = '';
  reviewStatusFilter.value = 'pending';
  reviewPage.value = 1;
  void loadReviewWorkbench();
}

function resetCodeRepositoryFilters() {
  codeKeyword.value = '';
  codeStatusFilter.value = '';
  codePage.value = 1;
  void loadCodeRepositories({ scope: codeRepositoryScope.value });
}

async function loadReviewWorkbench() {
  reviewLoading.value = true;
  try {
    const [documentsResult, repositoriesResult] = await Promise.all([
      fetchJson('/api/documents/review-workbench')
        .then((payload) => ({ ok: true, payload }))
        .catch((error) => ({ ok: false, error })),
      canReviewCode.value
        ? fetchJson('/api/code/repositories/review-workbench')
            .then((payload) => ({ ok: true, payload }))
            .catch((error) => ({ ok: false, error }))
        : Promise.resolve({ ok: true, payload: [] }),
    ]);
    if (!documentsResult.ok) throw documentsResult.error;
    reviewDocuments.value = Array.isArray(documentsResult.payload) ? documentsResult.payload : [];
    const targetIndex = reviewDocuments.value.findIndex(
      (item) => String(item.id) === reviewTargetDocumentId.value,
    );
    if (targetIndex >= 0)
      reviewPage.value = Math.floor(targetIndex / reviewPageSize.value) + 1;
    reviewRepositories.value = repositoriesResult.ok && Array.isArray(repositoriesResult.payload)
      ? repositoriesResult.payload
      : [];
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '审核队列加载失败');
  } finally {
    reviewLoading.value = false;
  }
}

async function reviewAsset(kind, item, status) {
  const label = kind === 'document' ? '文档' : '代码库';
  let comment = '';
  if (status === 'rejected') {
    try {
      const result = await ElMessageBox.prompt(`请输入驳回${label}的原因，便于提交人修改。`, `驳回${label}`, {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputPlaceholder: '例如：内容需要补充，或代码库缺少必要说明',
        inputValidator: (value) => (value?.trim() ? true : '请填写驳回原因'),
      });
      comment = result.value.trim();
    } catch {
      return;
    }
  } else {
    try {
      await ElMessageBox.confirm(`确认通过${label}“${item.title || item.name}”吗？`, `通过${label}`, {
        type: 'success',
        confirmButtonText: '确认通过',
        cancelButtonText: '取消',
      });
    } catch {
      return;
    }
  }
  try {
    const url = kind === 'document' ? `/api/documents/${item.id}/review` : `/api/code/repositories/${item.id}/review`;
    await fetchJson(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status, comment }),
    });
    ElMessage.success(
      status === 'approved'
        ? `${label}审核已通过，请提交人手动发布`
        : `${label}已驳回`,
    );
    await loadReviewWorkbench();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : `${label}审核失败`);
  }
}

function resubmitDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning('只有上传人可以重新提交文档');
    return;
  }
  rejectedDocument.value = row;
  rejectedDocumentFileInput.value?.click();
}

async function handleRejectedDocumentFileChange(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  const row = rejectedDocument.value;
  rejectedDocument.value = null;
  if (!file || !row) return;

  try {
    const task = await createUploadTask(file);
    uploadTasks.value = [task, ...uploadTasks.value.filter((item) => item.id !== task.id)];
    await submitUploadFile(file, task);
    // 新文件已成功创建为待审核版本后，移除旧的驳回记录，避免用户误操作旧版本。
    await fetchJson(withUserContextUrl(`/api/documents/${row.id}`), { method: 'DELETE' });
    await refreshDocumentListAfterMutation({ resetPage: true });
    ElMessage.success('文件已重新上传，新的版本正在等待审核');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '文件重新上传失败');
  } finally {
    await loadUploadTasks({ silent: true });
  }
}

async function resubmitCodeRepository(row) {
  if (!canManageCodeRepository(row)) {
    ElMessage.warning('当前用户没有重新提交该代码库的权限');
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确认已根据驳回原因修改代码库或同步内容，并重新提交“${row.name}”吗？`,
      '重新提交审核',
      { confirmButtonText: '提交审核', cancelButtonText: '取消', type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(`/api/code/repositories/${row.id}/resubmit-review`, {
      method: 'POST',
    });
    ElMessage.success('代码库已重新提交，正在同步并等待审核');
    await loadCodeRepositories({ scope: codeRepositoryScope.value, silent: true });
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '代码库重新提交失败');
  }
}

function canManageCodeRepository(repository) {
  return Boolean(
    user.isSystemAdmin || !repository.createdBy || repository.createdBy === user.id,
  );
}

function getCodeRepositoryProgress(repository) {
  const value = Number(repository?.syncProgress);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function getCodeRepositoryBranchName(repository) {
  const branchName = String(repository?.branchName || '').trim();
  if (!branchName) return '默认分支';
  return branchName.replace(/^(?:refs\/heads\/|refs\/remotes\/origin\/|origin\/)/i, '');
}

function isCodeRepositoryBusy(repository) {
  return Boolean(
    gitImporting.value ||
      codeRepositoryDeleting.value ||
      codeRepositoryVisibilityUpdating.value ||
      repository?.status === 'syncing',
  );
}

async function loadCodeRepositories(options = {}) {
  if (!options.silent) codeRepositoriesLoading.value = true;
  codeRepositoryError.value = '';
  const requestVersion = ++codeRepositoryRequestVersion;
  try {
    const params = new URLSearchParams({
      scope: options.scope || codeRepositoryScope.value,
    });
    const payload = await fetchJson(`/api/code/repositories?${params.toString()}`, {
      timeoutMs: CODE_REPOSITORY_REQUEST_TIMEOUT_MS,
    });
    // 轮询请求可能晚于一次手动刷新返回，避免旧响应覆盖新列表。
    if (requestVersion !== codeRepositoryRequestVersion) return;
    codeRepositories.value = Array.isArray(payload) ? payload : [];
    resetCodeRepositoryPolling();
  } catch (err) {
    if (!options.silent) {
      // 首次加载失败时才清空列表；后台轮询的瞬时失败不应让已有卡片消失。
      codeRepositories.value = [];
      codeRepositoryError.value =
        err instanceof Error && err.message.includes('超时')
          ? '代码库列表请求超时，请检查后端服务或数据库连接。'
          : err instanceof TypeError ||
              /failed to fetch|networkerror|econnrefused/i.test(
                err instanceof Error ? err.message : '',
              )
            ? '无法连接后端服务，请确认后端已启动并监听 3000 端口。'
          : '代码库功能暂不可用，请先在后端执行 pnpm migration:run，然后重启服务。';
    }
  } finally {
    if (!options.silent) codeRepositoriesLoading.value = false;
  }
}

function resetCodeRepositoryPolling() {
  if (codeRepositoryPollTimer) {
    clearInterval(codeRepositoryPollTimer);
    codeRepositoryPollTimer = null;
  }
  if (activeScope.value === 'code-mine' || activeScope.value === 'code-public') {
    codeRepositoryPollTimer = setInterval(() => {
      if (document.hidden) return;
      void loadCodeRepositories({ silent: true });
    }, 1200);
  }
}

function openGitImport() {
  gitImportForm.value = {
    gitUrl: '',
    branch: '',
    name: '',
    sshPrivateKey: '',
    sshPassphrase: '',
    isPublic: activeScope.value === 'code-public',
  };
  gitBranches.value = [];
  gitBranchError.value = '';
  gitImportVisible.value = true;
}

async function loadGitBranches() {
  const gitUrl = gitImportForm.value.gitUrl.trim();
  gitBranches.value = [];
  gitImportForm.value.branch = '';
  gitBranchError.value = '';
  if (!gitUrl) return;

  try {
    gitBranchesLoading.value = true;
    const payload = await fetchJson('/api/code/repositories/git-branches', {
      method: 'POST',
      timeoutMs: GIT_BRANCH_REQUEST_TIMEOUT_MS,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        gitUrl,
        ...(gitImportForm.value.sshPrivateKey.trim()
          ? { sshPrivateKey: gitImportForm.value.sshPrivateKey.trim() }
          : {}),
        ...(gitImportForm.value.sshPassphrase
          ? { sshPassphrase: gitImportForm.value.sshPassphrase }
          : {}),
      }),
    });
    gitBranches.value = Array.isArray(payload) ? payload : [];
    if (gitBranches.value.length) {
      gitImportForm.value.branch = gitBranches.value.includes('main')
        ? 'main'
        : gitBranches.value[0];
    } else {
      gitBranchError.value = '远端仓库没有可用分支';
    }
  } catch (err) {
    gitBranchError.value = err instanceof Error ? err.message : '远端分支加载失败';
  } finally {
    gitBranchesLoading.value = false;
  }
}

async function toggleCodeRepositoryVisibility(repository) {
  const nextIsPublic = !repository.isPublic;
  try {
    codeRepositoryVisibilityUpdating.value = repository.id;
    await fetchJson(`/api/code/repositories/${repository.id}/visibility`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isPublic: nextIsPublic }),
    });
    await loadCodeRepositories({ scope: codeRepositoryScope.value, silent: true });
    ElMessage.success(nextIsPublic ? '代码库已设为公共' : '代码库已设为私有');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '代码库可见性修改失败');
  } finally {
    codeRepositoryVisibilityUpdating.value = '';
  }
}

async function importGitRepository() {
  const gitUrl = gitImportForm.value.gitUrl.trim();
  if (!gitUrl) {
    ElMessage.warning('请输入 Git 仓库地址');
    return;
  }
  if (!gitImportForm.value.branch) {
    ElMessage.warning('请先加载并选择一个分支');
    return;
  }
  try {
    gitImporting.value = true;
    // 导入接口只负责创建后台任务，会很快返回；耗时的克隆和索引由列表卡片展示进度。
    // 先关闭弹窗，避免用户误以为页面卡在网络请求上。
    gitImportVisible.value = false;
    await fetchJson('/api/code/repositories/import-git', {
      method: 'POST',
      timeoutMs: CODE_REPOSITORY_ACTION_TIMEOUT_MS,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        gitUrl,
        ...(gitImportForm.value.branch.trim()
          ? { branch: gitImportForm.value.branch.trim() }
          : {}),
        ...(gitImportForm.value.name.trim()
          ? { name: gitImportForm.value.name.trim() }
          : {}),
        ...(gitImportForm.value.sshPrivateKey.trim()
          ? { sshPrivateKey: gitImportForm.value.sshPrivateKey.trim() }
          : {}),
        ...(gitImportForm.value.sshPassphrase
          ? { sshPassphrase: gitImportForm.value.sshPassphrase }
          : {}),
        isPublic: Boolean(gitImportForm.value.isPublic),
      }),
    });
    // 同步已经在后台启动，列表刷新不应再次遮住整个代码库页面。
    await loadCodeRepositories({ silent: true });
    ElMessage.success('代码库已提交，正在后台克隆并建立索引');
  } catch (err) {
    // 导入提交失败时弹窗已经在请求前关闭，重新打开并保留表单，避免用户
    // 误以为项目已经提交成功后只能重新填写全部信息。
    gitImportVisible.value = true;
    ElMessage.error(err instanceof Error ? err.message : 'Git 代码库导入失败');
  } finally {
    gitImporting.value = false;
  }
}

async function syncCodeRepository(repository) {
  if (repository.status === 'syncing') return;
  try {
    await fetchJson(`/api/code/repositories/${repository.id}/sync`, {
      method: 'POST',
      timeoutMs: CODE_REPOSITORY_ACTION_TIMEOUT_MS,
    });
    await loadCodeRepositories({ silent: true });
    ElMessage.success(`代码库「${repository.name}」已开始后台同步`);
  } catch (err) {
    const message = err instanceof Error ? err.message : '代码库同步失败';
    await ElMessageBox.alert(message, '代码库同步失败', {
      type: 'error',
      confirmButtonText: '知道了',
      dangerouslyUseHTMLString: false,
    });
  }
}

function stopCodeAnalysisPolling() {
  if (codeAnalysisPollTimer) {
    clearInterval(codeAnalysisPollTimer);
    codeAnalysisPollTimer = null;
  }
}

function startCodeAnalysisPolling(repositoryId) {
  stopCodeAnalysisPolling();
  codeAnalysisPollTimer = setInterval(() => {
      if (document.hidden) return;
    void loadCodeAnalysisTask(repositoryId, { silent: true });
  }, 2000);
}

async function loadCodeAnalysisTask(repositoryId, options = {}) {
  if (!options.silent) codeAnalysisLoading.value = true;
  try {
    const task = await fetchJson(`/api/code/repositories/${repositoryId}/analysis`, {
      timeoutMs: CODE_REPOSITORY_REQUEST_TIMEOUT_MS,
    });
    codeAnalysisTask.value = task || null;
    if (task?.status === 'pending' || task?.status === 'running') {
      startCodeAnalysisPolling(repositoryId);
    } else {
      stopCodeAnalysisPolling();
    }
  } catch (err) {
    if (!options.silent) {
      ElMessage.error(err instanceof Error ? err.message : '分析任务加载失败');
    }
  } finally {
    if (!options.silent) codeAnalysisLoading.value = false;
  }
}

async function openCodeAnalysis(repository) {
  if (!canManageCodeRepository(repository) || repository.status !== 'ready') return;
  codeAnalysisRepository.value = repository;
  codeAnalysisTask.value = null;
  codeAnalysisVisible.value = true;
  await loadCodeAnalysisTask(repository.id);
}

async function submitCodeAnalysis() {
  const repository = codeAnalysisRepository.value;
  if (!repository || codeAnalysisSubmitting.value) return;
  try {
    codeAnalysisSubmitting.value = true;
    codeAnalysisTask.value = await fetchJson(`/api/code/repositories/${repository.id}/analysis`, {
      method: 'POST',
      timeoutMs: CODE_REPOSITORY_ACTION_TIMEOUT_MS,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    startCodeAnalysisPolling(repository.id);
    ElMessage.success('已提交全仓库分析任务，Worker 将在后台执行');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '分析任务提交失败');
  } finally {
    codeAnalysisSubmitting.value = false;
  }
}

function formatAnalysisList(items) {
  return Array.isArray(items) ? items : [];
}

async function deleteCodeRepository(repository) {
  try {
    await ElMessageBox.confirm(
      `确定删除代码库「${repository.name}」吗？该操作会删除代码库记录和静态索引；Git 导入的克隆目录也会一并清理。`,
      '删除代码库',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    codeRepositoryDeleting.value = true;
    deletingCodeRepositoryName.value = repository.name || '代码库';
    await fetchJson(`/api/code/repositories/${repository.id}`, {
      method: 'DELETE',
    });
    // 删除期间由页面级遮罩统一反馈，刷新列表使用静默模式避免叠加第二层 loading。
    await loadCodeRepositories({ silent: true });
    ElMessage.success(`代码库「${repository.name}」已删除`);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '代码库删除失败');
  } finally {
    codeRepositoryDeleting.value = false;
    deletingCodeRepositoryName.value = '';
  }
}

const latestRequest = useLatestRequest();
async function loadDocuments() {
  loading.value = true;
  const signal = latestRequest();
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize.value),
    });

    if (keyword.value.trim()) params.set('keyword', keyword.value.trim());
    if (Number.isInteger(statusFilter.value)) {
      params.set('status', String(statusFilter.value));
    }
    if (categoryFilter.value) params.set('categoryId', categoryFilter.value);
    params.set('scope', activeScope.value === 'public' ? 'public' : 'mine');
    appendUserContextToSearchParams(params);

    const payload = await fetchJson(`/api/documents?${params.toString()}`, { signal });
    if (signal.aborted) return;
    documents.value = Array.isArray(payload.items) ? payload.items : [];
    total.value = Number(payload.total ?? 0);
  } catch (err) {
    if (signal.aborted) return;
    const message = err instanceof Error ? err.message : '';
    ElMessage.error(
      message.toLowerCase() === 'internal server error'
        ? '知识管理暂不可用，请在后端执行 pnpm migration:run 后重启服务。'
        : message || '文档列表加载失败',
    );
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function resetFilters() {
  keyword.value = '';
  statusFilter.value = '';
  fileTypeFilter.value = '';
  permissionFilter.value = '';
  categoryFilter.value = '';
  page.value = 1;
  loadDocuments();
}

function queryDocumentFilters() {
  page.value = 1;
  void loadDocuments();
}

async function loadCategories() {
  try {
    const payload = await fetchJson('/api/documents/categories');
    categories.value = Array.isArray(payload) ? payload : [];
  } catch {
    categories.value = [];
  }
}

function triggerUpload() {
  fileInput.value?.click();
}

async function createUploadTask(file) {
  return fetchJson('/api/documents/upload-tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      fileSize: file.size,
      contentType: file.type || undefined,
      userId: user.id,
    }),
  });
}

async function submitUploadFile(file, task, options = {}) {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('uploadTaskId', task.id);
  formData.append('isPublic', 'false');
  appendUserContextToFormData(formData, activeScope.value);
  await fetchJson('/api/documents/upload/parse', {
    method: 'POST',
    body: formData,
  });
  activeScope.value = 'mine';
  if (options.refresh !== false) {
    await refreshDocumentListAfterMutation({ resetPage: true });
  }
}

async function loadUploadTasks(options = {}) {
  if (uploadTasksLoading.value) return;
  uploadTasksLoading.value = true;
  try {
    const previous = new Map(
      uploadTasks.value.map((task) => [String(task.id), task.status]),
    );
    const payload = await fetchJson(
      withUserContextUrl('/api/documents/upload-tasks'),
    );
    const nextTasks = Array.isArray(payload.items) ? payload.items : [];
    const completedSinceLastLoad =
      uploadTasksInitialized &&
      nextTasks.some(
        (task) =>
          task.status === 'success' &&
          previous.has(String(task.id)) &&
          previous.get(String(task.id)) !== 'success',
      );
    uploadTasks.value = nextTasks;
    uploadTasksInitialized = true;
    if (completedSinceLastLoad) await loadDocuments();
  } catch (err) {
    if (!options.silent) {
      ElMessage.error(err instanceof Error ? err.message : '上传任务加载失败');
    }
  } finally {
    uploadTasksLoading.value = false;
  }
}

function resetUploadTaskPolling() {
  if (uploadTaskPollTimer) {
    clearInterval(uploadTaskPollTimer);
    uploadTaskPollTimer = null;
  }
  if (activeUploadTaskCount.value > 0) {
    uploadTaskPollTimer = setInterval(() => {
      if (document.hidden) return;
      void loadUploadTasks({ silent: true });
    }, 2500);
  }
}

const enqueueUpload = createQueue(3);
async function uploadSingleFile(file) {
  const task = await createUploadTask(file);
  uploadTasks.value = [
    task,
    ...uploadTasks.value.filter((item) => item.id !== task.id),
  ];
  await submitUploadFile(file, task, { refresh: false });
  return file.name;
}

async function handleFileChange(event) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;

  try {
    const results = await Promise.allSettled(files.map((file) => enqueueUpload(() => uploadSingleFile(file))));
    const succeeded = results
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    const failed = results.filter((result) => result.status === 'rejected');

    await refreshDocumentListAfterMutation({ resetPage: true });
    if (succeeded.length) {
      ElMessage.success(
        `${succeeded.length} 个文件上传解析成功${failed.length ? `，${failed.length} 个失败` : ''}，默认仅本人可见`,
      );
    }
    if (failed.length) {
      ElMessage.warning(`${failed.length} 个文件上传失败，请在上传任务中重试`);
    }
  } finally {
    await loadUploadTasks({ silent: true });
  }
}

function triggerUploadTaskRetry(task) {
  retryUploadTask.value = task;
  retryFileInput.value?.click();
}

async function handleRetryFileChange(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  const task = retryUploadTask.value;
  retryUploadTask.value = null;
  if (!file || !task) return;

  retryingUploadTaskId.value = task.id;
  try {
    const restarted = await fetchJson(
      `/api/documents/upload-tasks/${encodeURIComponent(task.id)}/retry`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          fileSize: file.size,
          contentType: file.type || undefined,
          userId: user.id,
        }),
      },
    );
    uploadTasks.value = uploadTasks.value.map((item) =>
      item.id === restarted.id ? restarted : item,
    );
    await submitUploadFile(file, restarted);
    ElMessage.success('文件重新上传成功');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '重新上传失败');
  } finally {
    retryingUploadTaskId.value = '';
    await loadUploadTasks({ silent: true });
  }
}

async function deleteUploadTask(task) {
  try {
    await ElMessageBox.confirm(
      `确定删除上传失败记录「${task.fileName}」吗？`,
      '删除失败记录',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  deletingUploadTaskId.value = task.id;
  try {
    await fetchJson(
      withUserContextUrl(
        `/api/documents/upload-tasks/${encodeURIComponent(task.id)}`,
      ),
      { method: 'DELETE' },
    );
    uploadTasks.value = uploadTasks.value.filter((item) => item.id !== task.id);
    ElMessage.success('上传失败记录已删除');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除失败记录失败');
  } finally {
    deletingUploadTaskId.value = '';
  }
}

function getUploadTaskStatusLabel(status) {
  if (status === 'uploading') return '正在上传';
  if (status === 'parsing') return '正在解析';
  if (status === 'saving') return '正在保存';
  if (status === 'success') return '已完成';
  if (status === 'superseded') return '已由后续上传替代';
  if (status === 'failed') return '处理失败';
  return '等待处理';
}

function getUploadTaskStatusType(status) {
  if (status === 'success') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'parsing' || status === 'saving') return 'primary';
  return 'warning';
}

function getUploadTaskProgressStatus(status) {
  if (status === 'success') return 'success';
  if (status === 'failed') return 'exception';
  return undefined;
}

function getUploadTaskFileType(task) {
  const extension = String(task.fileName ?? '')
    .split('.')
    .pop()
    ?.toLowerCase();
  if (extension === 'pdf') return { badge: 'PDF', tone: 'red' };
  if (['doc', 'docx'].includes(extension)) {
    return { badge: 'DOCX', tone: 'blue' };
  }
  if (['xls', 'xlsx', 'csv'].includes(extension)) {
    return { badge: 'XLSX', tone: 'green' };
  }
  if (['ppt', 'pptx'].includes(extension)) {
    return { badge: 'PPTX', tone: 'orange' };
  }
  if (
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(
      extension,
    )
  ) {
    return { badge: 'IMG', tone: 'violet' };
  }
  return { badge: 'DOC', tone: 'gray' };
}

function formatFileSize(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function openPreview(row) {
  previewVisible.value = true;
  previewLoading.value = true;
  activeDocument.value = null;
  try {
    activeDocument.value = await fetchJson(
      withUserContextUrl(`/api/documents/${row.id}`),
    );
    imageOcrDraft.value =
      activeDocument.value?.parseMeta?.imageAnalysis?.ocrText || '';
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '文档详情加载失败');
  } finally {
    previewLoading.value = false;
  }
}

async function saveImageOcrCorrection() {
  if (!activeDocument.value) return;
  if (!isOwnedByCurrentUser(activeDocument.value)) {
    ElMessage.warning('只有上传人可以校正文档');
    return;
  }

  savingImageCorrection.value = true;
  try {
    const nextOcrText = imageOcrDraft.value.trim();
    const currentMeta = activeDocument.value.parseMeta ?? {};
    const currentAnalysis =
      currentMeta.imageAnalysis && typeof currentMeta.imageAnalysis === 'object'
        ? currentMeta.imageAnalysis
        : {};
    const nextMeta = {
      ...currentMeta,
      ocrTextLength: nextOcrText.length,
      imageCorrectedAt: new Date().toISOString(),
      imageCorrectedBy: user.id,
      imageAnalysis: {
        ...currentAnalysis,
        ocrText: nextOcrText,
      },
    };
    const nextBlocks = Array.isArray(activeDocument.value.parseBlocks)
      ? activeDocument.value.parseBlocks.map((block) =>
          block?.layoutType === 'image-ocr-text'
            ? { ...block, content: `## OCR 文本\n\n${nextOcrText}` }
            : block,
        )
      : [];
    const nextContent = replaceOcrSection(
      activeDocument.value.content || '',
      nextOcrText,
    );

    await fetchJson(
      withUserContextUrl(`/api/documents/${activeDocument.value.id}`),
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: nextContent,
          parseMeta: nextMeta,
          parseBlocks: nextBlocks,
        }),
      },
    );
    activeDocument.value = await fetchJson(
      withUserContextUrl(`/api/documents/${activeDocument.value.id}`),
    );
    imageOcrDraft.value =
      activeDocument.value?.parseMeta?.imageAnalysis?.ocrText || '';
    ElMessage.success('图片 OCR 已校正');
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '图片 OCR 校正失败');
  } finally {
    savingImageCorrection.value = false;
  }
}

async function downloadDocument(row) {
  try {
    const original =
      getOriginalFile(row) ??
      getOriginalFile(
        await fetchJson(withUserContextUrl(`/api/documents/${row.id}`)),
      );
    if (!original?.url) {
      ElMessage.warning('该文档暂无可下载的原始文件');
      return;
    }
    window.open(original.url, '_blank', 'noopener,noreferrer');
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '下载地址获取失败');
  }
}

async function publishDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning('只有上传人可以发布该文档');
    return;
  }
  if (row.reviewStatus !== 'approved') {
    ElMessage.warning(
      row.reviewStatus === 'rejected'
        ? '文档审核未通过，请根据审核意见修改后重新提交'
        : '文档尚未通过审核，审核通过后才能发布',
    );
    return;
  }

  try {
    await ElMessageBox.confirm(
      `确定发布文档「${getOriginalFileName(row)}」吗？`,
      '发布文档',
      {
        type: 'warning',
        confirmButtonText: '发布',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--primary',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson(withUserContextUrl(`/api/documents/${row.id}/publish`), {
      method: 'PUT',
    });
    ElMessage.success('文档已发布');
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '发布文档失败');
  }
}

async function setPublicDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning('只有上传人可以设置公共文档');
    return;
  }
  if (row.status !== 1) {
    ElMessage.warning('请先发布文档后再设置为公共文档');
    return;
  }
  if (row.isPublic) {
    ElMessage.info('该文档已经是公共文档');
    return;
  }

  try {
    await ElMessageBox.confirm(
      `确定将文档「${getOriginalFileName(row)}」设置为公共文档吗？设置后所有人都可以检索和查看。`,
      '设为公共文档',
      {
        type: 'warning',
        confirmButtonText: '设为公共',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--primary',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson(withUserContextUrl(`/api/documents/${row.id}`), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isPublic: true }),
    });
    ElMessage.success('文档已设置为公共文档');
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '设置公共文档失败');
  }
}

async function deleteDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning('只有上传人可以删除该文档');
    return;
  }

  try {
    await ElMessageBox.confirm(
      `确定删除文档「${getOriginalFileName(row)}」吗？`,
      '删除文档',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson(withUserContextUrl(`/api/documents/${row.id}`), {
      method: 'DELETE',
    });
    ElMessage.success('文档已删除');
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除文档失败');
  }
}

async function refreshDocumentListAfterMutation(options = {}) {
  if (options.resetPage) page.value = 1;
  await loadDocuments();
}

async function fetchJson(url, options = {}) {
  const { timeoutMs, ...fetchOptions } = options;
  let controller;
  let timeoutId;
  if (timeoutMs) {
    controller = new AbortController();
    fetchOptions.signal = controller.signal;
    timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  }
  try {
    const response = await fetch(url, fetchOptions);
    if (!response.ok) {
      const raw = await response.text();
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        payload = null;
      }
      const message = Array.isArray(payload?.message)
        ? payload.message.join('；')
        : payload?.message;
      throw new Error(message || raw || '请求失败');
    }
    return response.json();
  } catch (error) {
    if (error?.name === 'AbortError' && timeoutMs) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw error;
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
  }
}

function getOriginalFile(row) {
  return row?.originalFile ?? row?.parseMeta?.originalFile ?? null;
}

function getOriginalFileName(row) {
  return getOriginalFile(row)?.name || row?.title || '未命名文件';
}

function getFileExtension(row) {
  const original = getOriginalFile(row);
  const ext = String(original?.extension || original?.name || row?.title || '')
    .split('.')
    .pop()
    ?.toLowerCase();
  if (
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(ext)
  ) {
    return 'image';
  }
  return ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'ppt', 'pptx'].includes(
    ext,
  )
    ? ext
    : 'md';
}

function getFileBadge(row) {
  const ext = getFileExtension(row);
  if (ext === 'pdf') return 'PDF';
  if (['doc', 'docx'].includes(ext)) return 'DOCX';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'XLSX';
  if (['ppt', 'pptx'].includes(ext)) return 'PPTX';
  if (ext === 'image') return 'IMG';
  return 'MD';
}

function getFileTone(row) {
  const ext = getFileExtension(row);
  if (ext === 'pdf') return 'red';
  if (['doc', 'docx'].includes(ext)) return 'blue';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'green';
  if (['ppt', 'pptx'].includes(ext)) return 'orange';
  if (ext === 'image') return 'violet';
  return 'gray';
}

function getFileTypeLabel(row) {
  const ext = getFileExtension(row);
  if (ext === 'md') return 'Markdown';
  if (ext === 'doc') return 'DOCX';
  if (ext === 'image') return '图片';
  return ext.toUpperCase();
}

const buildTargets = { search: '全文索引', rag: '向量索引', kg: '知识图谱' };
const buildLabels = { pending: '排队中', running: '构建中', success: '完成', failed: '失败', skipped: '已跳过' };
function getStatusLabel(status) {
  if (status === 2) return '已归档';
  if (status === 1) return '已发布';
  return '草稿';
}

function getStatusType(status) {
  if (status === 2) return 'info';
  if (status === 1) return 'success';
  return 'warning';
}

function getPermissionLabel(row) {
  if (row.isPublic) return '公开可见';
  return '仅本人可见';
}

function getPermissionType(row) {
  if (row.isPublic) return 'success';
  return 'info';
}

function getCategoryLabel(row) {
  if (row.categoryName) return row.categoryName;
  const categoryId = String(row.categoryId ?? '');
  return (
    categories.value.find((item) => String(item.id) === categoryId)?.label ??
    '未分类'
  );
}

function getCategoryType(row) {
  return getDocumentCategoryTagType(row);
}

function getCategoryStyle(row) {
  return getDocumentCategoryTagStyle(row);
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getUploader(row) {
  // 接口返回可读名称；旧数据未关联用户时，当前用户的文档仍显示当前登录人。
  if (row.uploaderName) return row.uploaderName;
  if (row.createBy === user.id || row.authorId === user.id) {
    return user.name || user.username || '当前用户';
  }
  return row.createBy || row.authorId || '系统用户';
}

function isOwnedByCurrentUser(row) {
  return row?.createBy === user.id || row?.authorId === user.id;
}

function getOriginalImageUrl(row) {
  const original = getOriginalFile(row);
  if (!original?.url) return '';
  const extension = String(original.extension || original.name || '')
    .split('.')
    .pop()
    ?.toLowerCase();
  const contentType = String(original.contentType || '').toLowerCase();
  return contentType.startsWith('image/') ||
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(
      extension,
    )
    ? original.url
    : '';
}

function hasImageAnalysis(row) {
  return Boolean(
    row && getFileExtension(row) === 'image' && activeImageAnalysis.value,
  );
}

function getImageTypeLabel(type) {
  const labels = {
    invoice: '票据',
    screenshot: '截图',
    table: '表格',
    flowchart: '流程图',
    document: '文档',
    photo: '照片',
    other: '其他',
  };
  return labels[type] ?? type ?? '-';
}

function formatConfidence(value) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return '-';
  return `${Math.round(numberValue * 100)}%`;
}

function getTableHeaders(table) {
  const headers = Array.isArray(table?.headers) ? table.headers : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const columnCount = Math.max(
    headers.length,
    ...rows.map((row) => (Array.isArray(row) ? row.length : 0)),
    0,
  );
  return Array.from(
    { length: columnCount },
    (_, index) => headers[index] || `列 ${index + 1}`,
  );
}

function getTableRows(table) {
  return Array.isArray(table?.rows)
    ? table.rows.filter((row) => Array.isArray(row))
    : [];
}

function formatBbox(value) {
  return Array.isArray(value) && value.length ? value.join(', ') : '-';
}

function replaceOcrSection(content, ocrText) {
  const normalized = String(content ?? '');
  const replacement = `## OCR 文本\n\n${ocrText || '未提取 OCR 文本'}`;
  if (!normalized.includes('## OCR 文本')) {
    return `${normalized.trim()}\n\n${replacement}`.trim();
  }
  return normalized.replace(
    /## OCR 文本\s*\n\n[\s\S]*?(?=\n## |\s*$)/,
    replacement,
  );
}

watch([page, pageSize], () => {
  loadDocuments();
});

watch(activeUploadTaskCount, resetUploadTaskPolling);

onMounted(() => {
  window.addEventListener('hashchange', handleDocumentHashChange);
  void fetchCurrentAccess()
    .then((access) => {
      currentAccess.value = access;
      if (activeScope.value === 'review' && canReviewDocuments.value) {
        applyDocumentRoute();
      } else if (activeScope.value === 'review') {
        activeScope.value = 'mine';
      }
    })
    .catch(() => undefined);
  loadCategories();
  loadDocuments();
  loadUploadTasks();
  // 预加载代码库列表。这样浏览器刷新后切换到“代码库”时直接使用最新快照，
  // 不会把同步中的后台任务误当成列表请求仍在加载。
  void loadCodeRepositories({ scope: codeRepositoryScope.value, silent: true });
});

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', handleDocumentHashChange);
  if (uploadTaskPollTimer) clearInterval(uploadTaskPollTimer);
  if (codeRepositoryPollTimer) clearInterval(codeRepositoryPollTimer);
  stopCodeAnalysisPolling();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="documents" />

    <transition name="code-delete-overlay">
      <div
        v-if="codeRepositoryDeleting"
        class="code-delete-page-overlay"
        role="status"
        aria-live="polite"
      >
        <div class="code-delete-overlay-card">
          <span class="code-delete-spinner" aria-hidden="true" />
          <strong>正在删除代码库</strong>
          <span class="code-delete-repository-name">{{ deletingCodeRepositoryName }}</span>
          <p>正在清理仓库记录、静态索引和本地缓存，请稍候…</p>
          <div class="code-delete-progress" aria-hidden="true">
            <i /><i /><i />
          </div>
        </div>
      </div>
    </transition>

    <el-container class="document-workspace">
      <el-aside class="document-sidebar" width="164px">
        <h1>知识管理</h1>
        <button
          v-for="item in visibleScopeItems"
          :key="item.key"
          type="button"
          class="document-side-item"
          :class="{ active: activeScope === item.key }"
          @click="switchScope(item.key)"
        >
          <el-icon :size="18"><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </button>
      </el-aside>

      <el-main
        class="document-main"
        :class="{
          'is-review-main': activeScope === 'review',
          'is-code-main': activeScope === 'code-mine' || activeScope === 'code-public',
        }"
      >
        <section v-if="activeScope === 'review'" v-loading="reviewLoading" class="review-workbench">
          <div class="document-toolbar review-filter-toolbar">
            <div class="document-actions review-filter-actions">
              <el-input
                v-model="reviewKeyword"
                class="review-search"
                placeholder="搜索名称、地址或审核意见"
                :prefix-icon="Search"
                clearable
                @keyup.enter="loadReviewWorkbench"
              />
              <el-select v-model="reviewKind" class="doc-filter" placeholder="资产类型">
                <el-option label="文档" value="documents" />
                <el-option v-if="canReviewCode" label="代码库" value="repositories" />
              </el-select>
              <el-select v-model="reviewStatusFilter" class="doc-filter" placeholder="审核状态" clearable>
                <el-option label="待审核" value="pending" />
                <el-option label="已通过" value="approved" />
                <el-option label="已驳回" value="rejected" />
              </el-select>
              <el-button type="primary" @click="loadReviewWorkbench">
                <el-icon><Search /></el-icon>
                查询
              </el-button>
              <el-button plain @click="resetReviewFilters">
                <el-icon><Refresh /></el-icon>
                重置
              </el-button>
            </div>
          </div>
          <section class="review-list-card">
            <div class="review-list-heading"><div><h3>{{ reviewKind === 'documents' ? '文档审核列表' : '代码库审核列表' }}</h3></div></div>
            <el-table v-if="reviewKind === 'documents'" :data="pagedReviewDocuments" :row-class-name="({ row }) => String(row.id) === reviewTargetDocumentId ? 'is-review-notification-target' : ''" class="review-table" height="100%" stripe>
              <el-table-column label="文档" min-width="260"><template #default="{ row }"><div class="review-name-cell"><span class="review-item-icon document"><el-icon><Document /></el-icon></span><span><strong>{{ row.title }}</strong><small>{{ row.wordCount || 0 }} 字 · {{ row.isPublic ? '公共文档' : '私有文档' }}</small></span></div></template></el-table-column>
              <el-table-column label="提交人" min-width="140"><template #default="{ row }"><span>{{ row.submitterUsername || '已删除用户' }}</span></template></el-table-column>
              <el-table-column label="状态" width="120"><template #default="{ row }"><el-tag :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'" effect="light">{{ row.reviewStatus === 'approved' ? '已通过' : row.reviewStatus === 'rejected' ? '已驳回' : '待审核' }}</el-tag></template></el-table-column>
              <el-table-column label="审核意见" min-width="230"><template #default="{ row }"><span class="review-comment-cell">{{ row.reviewComment || '暂无审核意见' }}</span></template></el-table-column>
              <el-table-column label="更新时间" width="170"><template #default="{ row }">{{ formatDate(row.updatedAt) }}</template></el-table-column>
              <el-table-column label="操作" width="230"><template #default="{ row }"><div class="review-actions"><el-button type="primary" link @click="downloadDocument(row)"><el-icon><Download /></el-icon>下载原文件</el-button><el-button type="success" link :disabled="row.reviewStatus === 'approved'" @click="reviewAsset('document', row, 'approved')">通过</el-button><el-button type="danger" link :disabled="row.reviewStatus === 'rejected'" @click="reviewAsset('document', row, 'rejected')">驳回</el-button></div></template></el-table-column>
              <template #empty><el-empty description="暂无文档审核记录" :image-size="100" /></template>
            </el-table>
            <el-table v-else-if="pagedReviewRepositories.length" :data="pagedReviewRepositories" class="review-table" height="100%" stripe>
              <el-table-column label="代码库" min-width="260"><template #default="{ row }"><div class="review-name-cell"><span class="review-item-icon code"><el-icon><Collection /></el-icon></span><span><strong>{{ row.name }}</strong><small>{{ row.remoteUrl || row.rootPath || '本地代码目录' }}</small></span></div></template></el-table-column>
              <el-table-column label="同步状态" width="120"><template #default="{ row }"><el-tag :type="row.status === 'ready' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'" effect="plain">{{ row.status === 'ready' ? '已就绪' : row.status === 'failed' ? '同步失败' : '同步中' }}</el-tag></template></el-table-column>
              <el-table-column label="审核状态" width="120"><template #default="{ row }"><el-tag :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'" effect="light">{{ row.reviewStatus === 'approved' ? '已通过' : row.reviewStatus === 'rejected' ? '已驳回' : '待审核' }}</el-tag></template></el-table-column>
              <el-table-column label="审核意见" min-width="220"><template #default="{ row }"><span class="review-comment-cell">{{ row.reviewComment || '暂无审核意见' }}</span></template></el-table-column>
              <el-table-column label="操作" width="170" fixed="right"><template #default="{ row }"><div class="review-actions"><el-button type="success" link :disabled="row.reviewStatus === 'approved'" @click="reviewAsset('repository', row, 'approved')">通过</el-button><el-button type="danger" link :disabled="row.reviewStatus === 'rejected'" @click="reviewAsset('repository', row, 'rejected')">驳回</el-button></div></template></el-table-column>
            </el-table>
            <el-empty v-else description="暂无代码库审核记录" :image-size="100" />
            <div class="review-pagination">
              <span>共 {{ reviewKind === 'documents' ? filteredReviewDocuments.length : filteredReviewRepositories.length }} 条</span>
              <el-pagination
                v-model:current-page="reviewPage"
                v-model:page-size="reviewPageSize"
                :page-sizes="[10, 20, 50]"
                :total="reviewKind === 'documents' ? filteredReviewDocuments.length : filteredReviewRepositories.length"
                layout="sizes, prev, pager, next, jumper"
              />
            </div>
          </section>
        </section>
        <template v-else-if="!activeScope.startsWith('code-')">
        <div class="document-toolbar">
          <el-input
            v-model="keyword"
            class="document-search"
            placeholder="搜索文档名称、上传人"
            :prefix-icon="Search"
            clearable
            @keyup.enter="queryDocumentFilters"
            @clear="queryDocumentFilters"
          />

          <div class="document-actions">
            <input
              ref="fileInput"
              class="hidden-file-input"
              type="file"
              multiple
              accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.md,.txt,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff"
              @change="handleFileChange"
            />
            <input
              ref="retryFileInput"
              class="hidden-file-input"
              type="file"
              accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.md,.txt,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff"
              @change="handleRetryFileChange"
            />
            <input
              ref="rejectedDocumentFileInput"
              class="hidden-file-input"
              type="file"
              accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.md,.txt,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tif,.tiff"
              @change="handleRejectedDocumentFileChange"
            />
            <el-button
              class="document-upload-button"
              type="primary"
              @click="triggerUpload"
            >
              <el-icon><Upload /></el-icon>
              文件上传
            </el-button>

            <el-select
              v-model="statusFilter"
              class="doc-filter"
              placeholder="文档状态"
              clearable
            >
              <el-option label="草稿" :value="0" />
              <el-option label="已发布" :value="1" />
              <el-option label="已归档" :value="2" />
            </el-select>
            <el-select
              v-model="fileTypeFilter"
              class="doc-filter"
              placeholder="文件类型"
              clearable
            >
              <el-option label="PDF" value="pdf" />
              <el-option label="DOCX" value="docx" />
              <el-option label="XLSX" value="xlsx" />
              <el-option label="PPTX" value="pptx" />
              <el-option label="图片" value="image" />
            </el-select>
            <el-select
              v-model="categoryFilter"
              class="doc-filter"
              placeholder="文档分类"
              clearable
            >
              <el-option
                v-for="category in categories"
                :key="category.id"
                :label="category.label"
                :value="category.id"
              />
            </el-select>
            <el-select
              v-model="permissionFilter"
              class="doc-filter"
              placeholder="权限范围"
              clearable
            >
              <el-option label="公开可见" value="public" />
              <el-option label="仅本人可见" value="private" />
            </el-select>
            <el-button type="primary" @click="queryDocumentFilters">
              <el-icon><Search /></el-icon>
              查询
            </el-button>
            <el-button plain @click="resetFilters">
              <el-icon><Refresh /></el-icon>
              重置
            </el-button>
          </div>
        </div>

        <section class="upload-task-panel" aria-labelledby="upload-task-title">
          <header class="upload-task-header">
            <div>
              <strong id="upload-task-title">上传任务</strong>
              <el-tag
                v-if="activeUploadTaskCount"
                size="small"
                type="primary"
                effect="light"
              >
                {{ activeUploadTaskCount }} 个处理中
              </el-tag>
            </div>
            <el-button
              text
              circle
              :loading="uploadTasksLoading"
              title="刷新上传任务"
              aria-label="刷新上传任务"
              @click="loadUploadTasks()"
            >
              <el-icon><Refresh /></el-icon>
            </el-button>
          </header>

          <div v-if="visibleUploadTasks.length" class="upload-task-list">
            <article
              v-for="task in visibleUploadTasks"
              :key="task.id"
              class="upload-task-row"
            >
              <span
                class="file-badge"
                :class="getUploadTaskFileType(task).tone"
              >
                {{ getUploadTaskFileType(task).badge }}
              </span>
              <div class="upload-task-file">
                <strong :title="task.fileName">{{ task.fileName }}</strong>
                <span>
                  {{ formatFileSize(task.fileSize) }} ·
                  {{ formatDate(task.createdAt) }}
                </span>
                <p v-if="task.status === 'failed'" :title="task.errorMessage">
                  {{ task.errorMessage || '上传或解析失败' }}
                </p>
              </div>
              <div class="upload-task-progress">
                <el-progress
                  :percentage="Number(task.progress || 0)"
                  :stroke-width="5"
                  :show-text="false"
                  :status="getUploadTaskProgressStatus(task.status)"
                />
                <span>{{ Number(task.progress || 0) }}%</span>
              </div>
              <el-tag
                size="small"
                :type="getUploadTaskStatusType(task.status)"
                effect="light"
              >
                {{ getUploadTaskStatusLabel(task.status) }}
              </el-tag>
              <div v-if="task.status === 'failed'" class="upload-task-actions">
                <el-tooltip content="重新上传" placement="top">
                  <el-button
                    text
                    circle
                    :loading="retryingUploadTaskId === task.id"
                    :disabled="Boolean(deletingUploadTaskId)"
                    aria-label="重新上传"
                    @click="triggerUploadTaskRetry(task)"
                  >
                    <el-icon><Refresh /></el-icon>
                  </el-button>
                </el-tooltip>
                <el-tooltip content="删除记录" placement="top">
                  <el-button
                    text
                    circle
                    type="danger"
                    :loading="deletingUploadTaskId === task.id"
                    :disabled="Boolean(retryingUploadTaskId)"
                    aria-label="删除上传失败记录"
                    @click="deleteUploadTask(task)"
                  >
                    <el-icon><Delete /></el-icon>
                  </el-button>
                </el-tooltip>
              </div>
              <span v-else class="upload-task-actions-placeholder" />
            </article>
          </div>
          <el-empty
            v-else
            class="upload-task-empty"
            :image-size="64"
            description="暂无数据"
          />
        </section>

        <section v-loading="loading" class="document-table-card">
          <el-table
            :data="displayedDocuments"
            row-key="id"
            height="500px"
            @selection-change="selectedRows = $event"
          >
            <template #empty>
              <el-empty class="document-table-empty" :image-size="64" description="暂无数据" />
            </template>
            <el-table-column type="selection" width="44" />
            <el-table-column label="文档名称" min-width="250">
              <template #default="{ row }">
                <div class="document-name-cell">
                  <span class="file-badge" :class="getFileTone(row)">
                    {{ getFileBadge(row) }}
                  </span>
                  <span>{{ getOriginalFileName(row) }}</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="文件类型" width="110">
              <template #default="{ row }">{{
                getFileTypeLabel(row)
              }}</template>
            </el-table-column>
            <el-table-column label="文档分类" width="130">
              <template #default="{ row }">
                <el-tag
                  :type="getCategoryType(row)"
                  effect="light"
                  :style="getCategoryStyle(row)"
                >
                  {{ getCategoryLabel(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="上传时间" width="180" sortable>
              <template #default="{ row }">{{
                formatDate(row.createdAt)
              }}</template>
            </el-table-column>
            <el-table-column label="上传人" width="120">
              <template #default="{ row }">{{ getUploader(row) }}</template>
            </el-table-column>
            <el-table-column label="文档状态" width="110">
              <template #default="{ row }">
                <el-tag :type="getStatusType(row.status)" effect="light">
                  {{ getStatusLabel(row.status) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="构建记录" width="150">
              <template #default="{ row }">
                <details v-if="row.latestBuild" style="font-size: 12px">
                  <summary style="cursor: pointer">查看详情</summary>
                  <div v-for="(name, key) in buildTargets" :key="key">
                    {{ name }} · {{ buildLabels[row.latestBuild[key]] || '暂无记录' }}
                  </div>
                </details>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column v-if="activeScope === 'mine'" label="审核状态" width="120">
              <template #default="{ row }">
                <el-tag
                  :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'"
                  effect="light"
                >
                  {{ row.reviewStatus === 'approved' ? '已通过' : row.reviewStatus === 'rejected' ? '已驳回' : '待审核' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="activeScope === 'mine'" label="驳回原因" min-width="220">
              <template #default="{ row }">
                <div
                  v-if="row.reviewStatus === 'rejected'"
                  class="document-review-reason is-rejected"
                  :title="row.reviewComment || '未填写驳回原因'"
                >
                  <span class="document-review-reason-dot" />
                  <span>{{ row.reviewComment || '未填写驳回原因' }}</span>
                </div>
                <span v-else class="document-review-reason is-empty">—</span>
              </template>
            </el-table-column>
            <el-table-column label="权限范围" width="130">
              <template #default="{ row }">
                <el-tag :type="getPermissionType(row)" effect="light">
                  {{ getPermissionLabel(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="205" fixed="right">
              <template #default="{ row }">
                <div class="document-row-actions">
                  <button
                    type="button"
                    :title="row.reviewStatus === 'approved' ? '发布' : '审核通过后才能发布'"
                    :disabled="row.status !== 0 || row.reviewStatus !== 'approved' || !isOwnedByCurrentUser(row)"
                    @click="publishDocument(row)"
                  >
                    <el-icon><Promotion /></el-icon>
                  </button>
                  <button
                    v-if="row.reviewStatus === 'rejected'"
                    type="button"
                    title="重新上传文件并提交审核"
                    :disabled="!isOwnedByCurrentUser(row)"
                    @click="resubmitDocument(row)"
                  >
                    <el-icon><Refresh /></el-icon>
                  </button>
                  <button type="button" title="预览" @click="openPreview(row)">
                    <el-icon><View /></el-icon>
                  </button>
                  <button
                    type="button"
                    title="下载"
                    @click="downloadDocument(row)"
                  >
                    <el-icon><Download /></el-icon>
                  </button>
                  <el-dropdown trigger="click">
                    <button type="button" title="更多">
                      <el-icon><More /></el-icon>
                    </button>
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item @click="openPreview(row)">
                          <el-icon><View /></el-icon>
                          查看详情
                        </el-dropdown-item>
                        <el-dropdown-item
                          :disabled="row.status !== 0 || row.reviewStatus !== 'approved' || !isOwnedByCurrentUser(row)"
                          @click="publishDocument(row)"
                        >
                          <el-icon><Promotion /></el-icon>
                          发布文档
                        </el-dropdown-item>
                        <el-dropdown-item
                          v-if="row.reviewStatus === 'rejected'"
                          :disabled="!isOwnedByCurrentUser(row)"
                          @click="resubmitDocument(row)"
                        >
                          <el-icon><Refresh /></el-icon>
                          重新上传并提交审核
                        </el-dropdown-item>
                        <el-dropdown-item
                          :disabled="
                            row.status !== 1 ||
                            row.isPublic ||
                            !isOwnedByCurrentUser(row)
                          "
                          @click="setPublicDocument(row)"
                        >
                          <el-icon><House /></el-icon>
                          设为公共
                        </el-dropdown-item>
                        <el-dropdown-item
                          divided
                          :disabled="!isOwnedByCurrentUser(row)"
                          @click="deleteDocument(row)"
                        >
                          <el-icon><Delete /></el-icon>
                          删除文档
                        </el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
              </template>
            </el-table-column>
          </el-table>

          
        </section>

        <div class="document-pagination">
          <span>共 {{ total }} 条</span>
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :page-sizes="[10, 20, 50]"
            :total="total"
            layout="sizes, prev, pager, next, jumper"
          />
        </div>
        </template>

        <section
          v-else
          v-loading="codeRepositoriesLoading"
          class="code-repository-panel"
          :class="{ 'is-deleting': codeRepositoryDeleting }"
          :aria-busy="codeRepositoryDeleting"
        >
          <div class="document-toolbar code-repository-toolbar">
            <el-input
              v-model="codeKeyword"
              class="document-search"
              placeholder="搜索代码库名称、地址或分支"
              :prefix-icon="Search"
              clearable
              @keyup.enter="loadCodeRepositories({ scope: codeRepositoryScope })"
            />
            <div class="document-actions">
              <el-select v-model="codeStatusFilter" class="doc-filter" placeholder="同步状态" clearable>
                <el-option label="同步中" value="syncing" />
                <el-option label="已就绪" value="ready" />
                <el-option label="同步失败" value="failed" />
              </el-select>
              <el-button type="primary" :disabled="gitImporting" @click="loadCodeRepositories({ scope: codeRepositoryScope })">
                <el-icon><Search /></el-icon>
                查询
              </el-button>
              <el-button plain :disabled="gitImporting" @click="resetCodeRepositoryFilters">
                <el-icon><Refresh /></el-icon>
                重置
              </el-button>
              <el-button type="primary" :disabled="gitImporting || codeRepositoryDeleting" @click="openGitImport">
                <el-icon><Upload /></el-icon>
                从 Git 导入
              </el-button>
            </div>
          </div>

          <div class="code-repository-notices">
            <el-alert
              class="code-repository-tip"
              type="info"
              :closable="false"
              show-icon
              title="代码库通过 Git 地址导入，不需要在问答页面选择；导入后系统会扫描 Java、Vue、React、TypeScript、Node 等代码并建立调用关系索引。"
            />

            <el-alert
              v-if="codeRepositoryError"
              type="warning"
              :closable="false"
              show-icon
              :title="codeRepositoryError"
            />
          </div>

          <section class="document-table-card code-repository-table-card">
          <el-table
            v-if="!codeRepositoryError && pagedCodeRepositories.length"
            class="code-repository-table"
            :data="pagedCodeRepositories"
            row-key="id"
            height="100%"
          >
            <el-table-column label="代码库名称" min-width="230">
              <template #default="{ row }">
                <div class="code-repository-name-cell">
                  <span class="code-repository-icon"><el-icon><Collection /></el-icon></span>
                  <div>
                    <strong>{{ row.name }}</strong>
                    <small :title="row.remoteUrl || row.rootPath">{{ row.remoteUrl || row.rootPath || '本地代码目录' }}</small>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="分支" width="130">
              <template #default="{ row }">{{ getCodeRepositoryBranchName(row) }}</template>
            </el-table-column>
            <el-table-column label="索引规模" width="150">
              <template #default="{ row }">{{ row.fileCount ?? 0 }} 个文件 / {{ row.symbolCount ?? 0 }} 个符号</template>
            </el-table-column>
            <el-table-column label="状态" width="150">
              <template #default="{ row }">
                <div class="code-repository-status-cell">
                  <el-tag size="small" :type="row.status === 'ready' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'">
                    {{ row.status === 'ready' ? '已就绪' : row.status === 'failed' ? '同步失败' : '同步中' }}
                  </el-tag>
                  <div v-if="row.status === 'syncing'" class="code-repository-progress-line">
                    <el-progress :percentage="getCodeRepositoryProgress(row)" :show-text="false" :stroke-width="5" :status="row.status === 'failed' ? 'exception' : row.status === 'ready' ? 'success' : undefined" />
                    <strong>{{ getCodeRepositoryProgress(row) }}%</strong>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="最近同步" width="170">
              <template #default="{ row }">{{ row.lastSyncedAt ? formatDate(row.lastSyncedAt) : '尚未同步' }}</template>
            </el-table-column>
            <el-table-column label="操作" width="290" fixed="right">
              <template #default="{ row }">
                <div class="document-row-actions code-repository-row-actions">
                  <el-tooltip
                    v-if="row.reviewStatus === 'rejected'"
                    content="根据驳回原因修改或重新同步后提交审核"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      aria-label="重新提交代码库审核"
                      :disabled="!canManageCodeRepository(row) || isCodeRepositoryBusy(row)"
                      @click="resubmitCodeRepository(row)"
                    >
                      <el-icon><Refresh /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row)"
                    content="同步代码库并重建索引"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      aria-label="同步代码库并重建索引"
                      :disabled="isCodeRepositoryBusy(row)"
                      @click="syncCodeRepository(row)"
                    >
                      <el-icon><Refresh /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row) && row.status === 'ready'"
                    content="使用常驻 Codex 分析仓库架构"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      aria-label="分析仓库架构"
                      @click="openCodeAnalysis(row)"
                    >
                      <el-icon><DataAnalysis /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="codeRepositoryScope === 'mine' && row.createdBy === user.id"
                    :content="row.isPublic ? '设为私有，仅自己和系统管理员可见' : '设为公共，让所有已登录用户可检索'"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      :aria-label="row.isPublic ? '设为私有' : '设为公共'"
                      :disabled="isCodeRepositoryBusy(row)"
                      @click="toggleCodeRepositoryVisibility(row)"
                    >
                      <el-icon><House /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row)"
                    content="删除代码库及其索引"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      class="danger"
                      aria-label="删除代码库及其索引"
                      :disabled="isCodeRepositoryBusy(row)"
                      @click="deleteCodeRepository(row)"
                    >
                      <el-icon><Delete /></el-icon>
                    </button>
                  </el-tooltip>
                </div>
              </template>
            </el-table-column>
          </el-table>
          <el-empty
            v-else-if="!codeRepositoryError"
            description="暂无代码库，请从 Git 导入项目代码"
            :image-size="100"
          />
          </section>
          <div class="document-pagination code-repository-pagination">
            <span>共 {{ filteredCodeRepositories.length }} 条</span>
            <el-pagination
              v-model:current-page="codePage"
              v-model:page-size="codePageSize"
              :page-sizes="[10, 20, 50]"
              :total="filteredCodeRepositories.length"
              layout="sizes, prev, pager, next, jumper"
            />
          </div>
        </section>
      </el-main>
    </el-container>

    <el-dialog
      v-model="gitImportVisible"
      width="min(94vw, 760px)"
      class="git-import-dialog"
      :close-on-click-modal="!gitImporting"
      :close-on-press-escape="!gitImporting"
      top="40px"
      title="从 Git 导入代码库"
    >
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="支持公开仓库及已在服务器配置 SSH 凭据的私有仓库；不会保存 Token 或密码。"
      />
      <el-form class="git-import-form" label-position="top">
        <el-form-item label="Git 仓库地址" required>
          <div class="git-url-input-row">
            <el-input
              v-model="gitImportForm.gitUrl"
              :disabled="gitImporting"
              placeholder="https://github.com/org/repository.git 或 git@github.com:org/repository.git"
              @blur="loadGitBranches"
            />
            <el-button
              :loading="gitBranchesLoading"
              :disabled="gitImporting || !gitImportForm.gitUrl.trim()"
              @click="loadGitBranches"
            >
              加载分支
            </el-button>
          </div>
        </el-form-item>
        <el-form-item label="分支" required>
          <el-select
            v-model="gitImportForm.branch"
            class="git-branch-select"
            :disabled="gitImporting || gitBranchesLoading || !gitBranches.length"
            :loading="gitBranchesLoading"
            filterable
            default-first-option
            clearable
            placeholder="请先加载远端分支并选择"
          >
            <el-option
              v-for="branch in gitBranches"
              :key="branch"
              :label="branch"
              :value="branch"
            />
          </el-select>
          <div v-if="gitBranchError" class="git-import-field-error">
            {{ gitBranchError }}；如果是私有仓库，请填写 SSH Key 后重新加载分支。
          </div>
        </el-form-item>
        <el-form-item label="代码库名称（可选）">
          <el-input
            v-model="gitImportForm.name"
            :disabled="gitImporting"
            placeholder="留空则使用仓库名称"
          />
        </el-form-item>
        <el-form-item label="可见范围">
          <div class="git-visibility-control">
            <el-switch
              v-model="gitImportForm.isPublic"
              :disabled="gitImporting"
            />
            <div class="git-visibility-copy">
              <strong>{{ gitImportForm.isPublic ? '公共代码库' : '我的代码库' }}</strong>
              <span>公共代码库对所有已登录用户开放检索；我的代码库仅自己和系统管理员可见。</span>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="SSH 私钥（可选）">
          <el-input
            v-model="gitImportForm.sshPrivateKey"
            :disabled="gitImporting"
            type="textarea"
            :autosize="{ minRows: 5, maxRows: 10 }"
            placeholder="粘贴 PEM 格式私钥，例如 -----BEGIN OPENSSH PRIVATE KEY-----"
          />
          <div class="git-import-field-tip">
            仅用于本次克隆，服务端不会保存；填写后请使用 git@ 或 ssh:// 开头的 SSH 地址，也可以不填写并使用服务器已配置的 SSH Key。
          </div>
        </el-form-item>
        <el-form-item label="SSH 密码短语（可选）">
          <el-input
            v-model="gitImportForm.sshPassphrase"
            :disabled="gitImporting"
            type="password"
            show-password
            autocomplete="new-password"
            placeholder="私钥已加密时填写"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="gitImporting" @click="gitImportVisible = false">取消</el-button>
        <el-button type="primary" :loading="gitImporting" @click="importGitRepository">
          确认
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="codeAnalysisVisible"
      width="min(94vw, 760px)"
      title="代码库架构分析"
      class="code-analysis-dialog"
      @closed="stopCodeAnalysisPolling"
    >
      <div v-if="codeAnalysisRepository" class="code-analysis-dialog-head">
        <div>
          <strong>{{ codeAnalysisRepository.name }}</strong>
          <span>常驻 Codex 只读分析 · 临时脱敏工作区</span>
        </div>
        <el-button
          v-if="!codeAnalysisTask || codeAnalysisTask.status === 'failed' || codeAnalysisTask.status === 'succeeded'"
          type="primary"
          :loading="codeAnalysisSubmitting"
          @click="submitCodeAnalysis"
        >
          {{ codeAnalysisTask?.status === 'succeeded' ? '重新分析' : '开始分析' }}
        </el-button>
      </div>
      <el-skeleton v-if="codeAnalysisLoading" :rows="5" animated />
      <template v-else-if="codeAnalysisTask">
        <div class="code-analysis-task-status">
          <div class="code-analysis-task-status-line">
            <el-tag :type="codeAnalysisTask.status === 'succeeded' ? 'success' : codeAnalysisTask.status === 'failed' ? 'danger' : 'warning'">
              {{ codeAnalysisTask.status === 'succeeded' ? '分析完成' : codeAnalysisTask.status === 'failed' ? '分析失败' : '分析中' }}
            </el-tag>
            <span>{{ codeAnalysisTask.stage || '等待 Worker 调度' }}</span>
            <strong v-if="codeAnalysisTask.status === 'pending' || codeAnalysisTask.status === 'running'">{{ codeAnalysisTask.progress ?? 0 }}%</strong>
          </div>
          <el-progress
            v-if="codeAnalysisTask.status === 'pending' || codeAnalysisTask.status === 'running'"
            :percentage="Number(codeAnalysisTask.progress ?? 0)"
            :show-text="false"
            :stroke-width="8"
          />
        </div>
        <el-alert v-if="codeAnalysisTask.error" type="error" :closable="false" show-icon :title="codeAnalysisTask.error" />
        <div v-if="codeAnalysisTask.result" class="code-analysis-result">
          <section><h4>系统摘要</h4><p>{{ codeAnalysisTask.result.summary }}</p></section>
          <section><h4>架构与数据流</h4><p>{{ codeAnalysisTask.result.architecture }}</p></section>
          <section><h4>关键入口</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.entryPoints)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.entryPoints).length">未识别到明确入口</li></ul></section>
          <section><h4>外部依赖</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.dependencies)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.dependencies).length">未识别到外部依赖</li></ul></section>
          <section><h4>风险提示</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.risks)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.risks).length">暂无已识别风险</li></ul></section>
        </div>
      </template>
      <el-empty v-else description="该代码库还没有分析任务" :image-size="90" />
    </el-dialog>

    <el-drawer
      v-model="previewVisible"
      size="48%"
      direction="rtl"
      class="citation-drawer"
    >
      <template #header>
        <div class="viewer-title">
          <strong>{{
            activeDocument ? getOriginalFileName(activeDocument) : '文档详情'
          }}</strong>
          <span>{{
            activeDocument ? getFileTypeLabel(activeDocument) : '正在加载'
          }}</span>
        </div>
      </template>

      <div v-loading="previewLoading" class="viewer-shell">
        <div v-if="activeDocument" class="citation-anchor">
          <div>
            <strong>文档信息</strong>
            <p>
              <span>{{ getStatusLabel(activeDocument.status) }}</span>
              <span>{{ getPermissionLabel(activeDocument) }}</span>
              <span>{{ formatDate(activeDocument.createdAt) }}</span>
            </p>
          </div>
        </div>

        <div class="document-viewer">
          <section
            v-if="getOriginalImageUrl(activeDocument)"
            class="document-image-preview"
          >
            <img
              :src="getOriginalImageUrl(activeDocument)"
              :alt="getOriginalFileName(activeDocument)"
            />
          </section>
          <section
            v-if="hasImageAnalysis(activeDocument)"
            class="image-analysis-panel"
          >
            <el-tabs class="image-analysis-tabs">
              <el-tab-pane label="关键信息">
                <div class="image-analysis-summary">
                  <strong>{{
                    activeImageAnalysis.summary || '未提取摘要'
                  }}</strong>
                  <span>{{
                    getImageTypeLabel(activeImageAnalysis.imageType)
                  }}</span>
                  <span>{{
                    formatConfidence(activeImageAnalysis.confidence)
                  }}</span>
                </div>
                <table
                  v-if="activeImageKeyValues.length"
                  class="image-analysis-table"
                >
                  <thead>
                    <tr>
                      <th>字段</th>
                      <th>内容</th>
                      <th>置信度</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="item in activeImageKeyValues"
                      :key="`${item.key}-${item.value}`"
                    >
                      <td>{{ item.key }}</td>
                      <td>{{ item.value }}</td>
                      <td>{{ formatConfidence(item.confidence) }}</td>
                    </tr>
                  </tbody>
                </table>
                <div v-else class="image-analysis-empty">暂无关键信息</div>
              </el-tab-pane>
              <el-tab-pane v-if="activeImageTables.length" label="表格">
                <div
                  v-for="(table, tableIndex) in activeImageTables"
                  :key="`image-table-${tableIndex}`"
                  class="image-table-block"
                >
                  <strong>{{ table.title || `表格 ${tableIndex + 1}` }}</strong>
                  <table class="image-analysis-table">
                    <thead>
                      <tr>
                        <th
                          v-for="header in getTableHeaders(table)"
                          :key="header"
                        >
                          {{ header }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="(row, rowIndex) in getTableRows(table)"
                        :key="rowIndex"
                      >
                        <td
                          v-for="(_, columnIndex) in getTableHeaders(table)"
                          :key="columnIndex"
                        >
                          {{ row[columnIndex] || '' }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </el-tab-pane>
              <el-tab-pane label="OCR">
                <el-input
                  v-model="imageOcrDraft"
                  class="image-ocr-editor"
                  type="textarea"
                  :autosize="{ minRows: 8, maxRows: 18 }"
                />
                <div class="image-correction-actions">
                  <el-button
                    type="primary"
                    :loading="savingImageCorrection"
                    :disabled="!isOwnedByCurrentUser(activeDocument)"
                    @click="saveImageOcrCorrection"
                  >
                    <el-icon><Check /></el-icon>
                    保存校正
                  </el-button>
                </div>
              </el-tab-pane>
              <el-tab-pane v-if="activeImageRegions.length" label="区域">
                <div class="image-region-list">
                  <div
                    v-for="(region, index) in activeImageRegions"
                    :key="`region-${index}`"
                    class="image-region-item"
                  >
                    <strong>{{
                      region.regionType || `区域 ${index + 1}`
                    }}</strong>
                    <span>{{ formatConfidence(region.confidence) }}</span>
                    <p>{{ region.description || region.text || '-' }}</p>
                    <small>bbox: {{ formatBbox(region.bbox) }}</small>
                  </div>
                </div>
              </el-tab-pane>
              <el-tab-pane label="诊断">
                <dl class="image-diagnostics">
                  <template
                    v-for="[label, value] in activeImageDiagnostics"
                    :key="label"
                  >
                    <dt>{{ label }}</dt>
                    <dd>{{ value }}</dd>
                  </template>
                </dl>
                <div v-if="activeImageObjects.length" class="image-chip-row">
                  <span v-for="item in activeImageObjects" :key="item">{{
                    item
                  }}</span>
                </div>
                <ul
                  v-if="activeImageWarnings.length"
                  class="image-warning-list"
                >
                  <li v-for="item in activeImageWarnings" :key="item">
                    {{ item }}
                  </li>
                </ul>
                <table
                  v-if="activeImageUncertainFields.length"
                  class="image-analysis-table"
                >
                  <thead>
                    <tr>
                      <th>低置信字段</th>
                      <th>内容</th>
                      <th>置信度</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="item in activeImageUncertainFields"
                      :key="`uncertain-${item.key}-${item.value}`"
                    >
                      <td>{{ item.key }}</td>
                      <td>{{ item.value }}</td>
                      <td>{{ formatConfidence(item.confidence) }}</td>
                    </tr>
                  </tbody>
                </table>
                <ul
                  v-if="activeImagePreprocessing?.recommendations?.length"
                  class="image-warning-list"
                >
                  <li
                    v-for="item in activeImagePreprocessing.recommendations"
                    :key="item"
                  >
                    {{ item }}
                  </li>
                </ul>
              </el-tab-pane>
            </el-tabs>
          </section>
          <section v-if="activeDocument?.summary" class="document-block active">
            {{ activeDocument.summary }}
          </section>
          <article
            v-if="activeDocument?.content"
            class="smart-markdown-body document-markdown-body"
            v-html="activeDocumentMarkdownHtml"
          />
          <el-empty
            v-if="!previewLoading && activeDocument && !activeDocument.content"
            description="暂无可预览正文"
          />
        </div>
      </div>
    </el-drawer>
  </el-container>
</template>
