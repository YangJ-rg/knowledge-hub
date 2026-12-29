<script setup>
import { t, formatDate, formatNumber } from '../i18n';
import { useLatestRequest, createQueue, requestJson } from '../lib/requests';
import { apiErrorMessage } from '../lib/apiError';
import { downloadWorkbookOriginal, originalDownloadErrorKey } from '../lib/workbookOriginal';
import { downloadPngOriginal, isPngOriginal, usePngOriginal } from '../lib/pngOriginal';
import { clearAuthSession } from '../lib/auth';
import { computed, onBeforeUnmount, onMounted, nextTick, ref, watch } from 'vue';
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
  Refresh,
  Search,
  Upload,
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
import { useMobileLayout } from '../lib/useMobileLayout';
import DocumentRowActions from '../components/DocumentRowActions.vue';
import AppHeader from '../components/AppHeader.vue';
import { fetchCurrentAccess } from '../lib/moduleAccess.js';

const scopeItems = computed(() => [
  { key: 'mine', label: t('content.manage.mine'), icon: FolderOpened },
  { key: 'public', label: t('content.manage.public'), icon: House },
  { key: 'code-mine', label: t('content.manage.myRepos'), icon: Collection },
  { key: 'code-public', label: t('content.manage.publicRepos'), icon: Collection },
  { key: 'review', label: t('content.manage.reviews'), icon: Check },
]);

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
const mobile = useMobileLayout();
const filtersOpen = ref(false);
const listFailed = ref(false);
const documentCriteria = () => ({
  keyword: keyword.value.trim(),
  status: Number.isInteger(statusFilter.value) ? statusFilter.value : null,
  fileType: fileTypeFilter.value || '',
  category: categoryFilter.value || '',
  permission: permissionFilter.value || '',
});
const appliedCriteria = ref(documentCriteria());
const appliedFilterCount = computed(() => {
  const { status, fileType, category, permission } = appliedCriteria.value;
  return [status, fileType, category, permission].filter((value) => value !== '' && value !== null).length;
});
const hasDocumentCriteria = computed(() => Boolean(appliedCriteria.value.keyword || appliedFilterCount.value));
const documentPageCount = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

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
const previewErrorKey = ref('');
const previewDocumentId = ref(null);
const pendingPreview = ref(false);
let previewController;

watch(previewVisible, (visible) => {
  if (!visible) previewController?.abort();
}, { flush: 'sync' });

function signInForPreview() {
  clearAuthSession();
  window.location.hash = '/login';
}

function previewErrorMessageKey(status) {
  if (status === 401) return 'content.manage.previewSignIn';
  if (status === 403) return 'content.manage.previewForbidden';
  if (status === 404) return 'content.manage.previewUnavailable';
  return 'content.manage.previewRetryMessage';
}
const activeDocument = ref(null);
const {
  enabled: pngPreviewEnabled,
  url: pngPreviewUrl,
  loading: pngPreviewLoading,
  errorKey: pngPreviewError,
  resolveImage: resolvePngImage,
  retry: retryPngPreview,
} = usePngOriginal(activeDocument, previewVisible, pendingPreview);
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
const codeRepositoryErrorMessage = ref(null);
const codeRepositoryError = computed(() => {
  const message = codeRepositoryErrorMessage.value;
  return typeof message === 'function' ? message() : message || '';
});
const gitImportVisible = ref(false);
const gitImporting = ref(false);
const gitBranchesLoading = ref(false);
const gitBranches = ref([]);
const gitBranchErrorMessage = ref(null);
const gitBranchError = computed(() => {
  const message = gitBranchErrorMessage.value;
  return typeof message === 'function' ? message() : message || '';
});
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
const canUploadDocuments = computed(() => currentAccess.value.isSystemAdmin ||
  currentAccess.value.permissionCodes?.includes('document:create'));
const canReviewDocuments = computed(
  () => currentAccess.value.isSystemAdmin || currentAccess.value.permissionCodes.includes('document:review'),
);
const visibleScopeItems = computed(() =>
  scopeItems.value.filter(
    (item) => item.key !== 'review' || canReviewDocuments.value,
  ),
);
const reviewRepositoryDenied = ref(false);
const canReviewCode = computed(() => !reviewRepositoryDenied.value && (
  currentAccess.value.isSystemAdmin || currentAccess.value.permissionCodes.includes('system:permission_manage')
));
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
    localizeGeneratedOcrSection(activeDocument.value),
    activeDocument.value?.parseAssets ?? [],
    resolvePngImage,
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
    [t('content.manage.imageType'), getImageTypeLabel(activeImageAnalysis.value?.imageType)],
    [t('content.guide.confidence'), formatConfidence(activeImageAnalysis.value?.confidence)],
    [t('content.manage.ocrCharacters'), meta.ocrTextLength == null ? '-' : formatNumber(meta.ocrTextLength)],
    [t('content.manage.tables'), meta.tableCount == null ? '-' : formatNumber(meta.tableCount)],
    [t('content.manage.fields'), meta.keyValueCount == null ? '-' : formatNumber(meta.keyValueCount)],
    [t('content.manage.regions'), meta.regionCount == null ? '-' : formatNumber(meta.regionCount)],
    [t('content.manage.cache'), meta.ocrCacheHit ? t('content.input.yes') : t('content.input.no')],
  ].filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  );
});

const displayedDocuments = computed(() => {
  const { fileType, permission } = mobile.value ? appliedCriteria.value : documentCriteria();
  return documents.value.filter((item) => {
    if (activeScope.value === 'public' && !item.isPublic) return false;
    if (fileType && getFileExtension(item) !== fileType) return false;
    if (permission === 'public' && !item.isPublic) return false;
    if (permission === 'private' && item.isPublic) return false;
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
const reviewIsDocument = computed(() => reviewKind.value === 'documents');
const reviewTotal = computed(() => reviewIsDocument.value
  ? filteredReviewDocuments.value.length : filteredReviewRepositories.value.length);
const reviewPageCount = computed(() => Math.max(1, Math.ceil(reviewTotal.value / reviewPageSize.value)));
const mobileReviewRows = computed(() => reviewIsDocument.value
  ? pagedReviewDocuments.value : pagedReviewRepositories.value);
const reviewHeading = ref(null);
const reviewDialog = ref(null);
const reviewDialogOpen = ref(false);
const reviewDraft = ref('');
const reviewDialogError = ref('');
const reviewReasonInput = ref(null);
const reviewConfirmButton = ref(null);
const reviewSubmitting = ref(false);
const reviewAnnouncement = ref('');
let reviewTrigger;
watch(reviewPageCount, (count) => { reviewPage.value = Math.min(reviewPage.value, count); });

function reviewNotes(row) {
  return [
    {
      label: 'content.manage.submissionNote', text: row.remark,
      open: 'content.manage.showSubmissionNote', close: 'content.manage.hideSubmissionNote',
    },
    {
      label: 'content.manage.reviewFeedback', text: row.reviewComment,
      open: 'content.manage.showReviewFeedback', close: 'content.manage.hideReviewFeedback',
    },
  ].filter((note) => typeof note.text === 'string' && note.text.trim());
}

function reviewStatusLabel(status) {
  if (status === 'approved') return t('content.manage.approved');
  if (status === 'rejected') return t('content.manage.rejected');
  return t('content.manage.pending');
}

function openMobileReview(row, action, event) {
  reviewTrigger = event.currentTarget;
  reviewDialog.value = { row, action, kind: reviewIsDocument.value ? 'document' : 'repository' };
  reviewDraft.value = '';
  reviewDialogError.value = '';
  reviewAnnouncement.value = '';
  reviewDialogOpen.value = true;
}

function restoreMobileReviewFocus() {
  if (reviewTrigger?.isConnected) reviewTrigger.focus();
  else reviewHeading.value?.focus();
  reviewTrigger = null;
  reviewDialog.value = null;
}

async function submitMobileReview() {
  if (reviewSubmitting.value || !reviewDialog.value) return;
  const { kind, row, action } = reviewDialog.value;
  const comment = reviewDraft.value.trim();
  if (action === 'rejected' && !comment) {
    reviewDialogError.value = 'content.manage.reasonRequired';
    reviewReasonInput.value?.focus();
    return;
  }
  reviewDialogError.value = '';
  reviewSubmitting.value = true;
  try {
    await submitReview(kind, row, action, comment);
    await loadReviewWorkbench({ preservePage: true });
    reviewAnnouncement.value = action === 'approved' ? 'content.manage.approved' : 'content.manage.rejected';
    reviewDialogOpen.value = false;
    await nextTick();
  } catch (error) {
    reviewDialogError.value = error?.status === 503
      ? 'content.manage.reviewServiceUnavailable'
      : 'content.manage.reviewSubmitFailed';
  } finally {
    reviewSubmitting.value = false;
    if (reviewDialogError.value) {
      await nextTick();
      const button = reviewConfirmButton.value?.$el;
      if (!button?.closest('.el-dialog')?.contains(document.activeElement)) button?.focus();
    }
  }
}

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

async function loadReviewWorkbench({ preservePage = false } = {}) {
  reviewLoading.value = true;
  try {
    const [documentsResult, repositoriesResult] = await Promise.all([
      fetchJson('/api/documents/review-workbench')
        .then((payload) => ({ ok: true, payload }))
        .catch((error) => ({ ok: false, error })),
      canReviewCode.value
        ? fetchJson('/api/code/repositories/review-workbench', { handleAuthErrorsLocally: true })
            .then((payload) => ({ ok: true, payload }))
            .catch((error) => ({ ok: false, error }))
        : Promise.resolve({ ok: true, payload: [] }),
    ]);
    if (!documentsResult.ok) throw documentsResult.error;
    reviewDocuments.value = Array.isArray(documentsResult.payload) ? documentsResult.payload : [];
    const targetIndex = reviewDocuments.value.findIndex(
      (item) => String(item.id) === reviewTargetDocumentId.value,
    );
    if (!preservePage && targetIndex >= 0)
      reviewPage.value = Math.floor(targetIndex / reviewPageSize.value) + 1;
    reviewRepositories.value = repositoriesResult.ok && Array.isArray(repositoriesResult.payload)
      ? repositoriesResult.payload
      : [];
    if (!repositoriesResult.ok && repositoriesResult.error?.status === 403) {
      reviewRepositoryDenied.value = true;
    }
    if (!repositoriesResult.ok && reviewKind.value === 'repositories') {
      reviewKind.value = 'documents';
      ElMessage.warning(t('content.manage.repoReviewUnavailable'));
    }
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.reviewFailed')));
  } finally {
    reviewLoading.value = false;
  }
}

function submitReview(kind, item, status, comment) {
  const id = encodeURIComponent(item.id);
  const url = kind === 'document' ? `/api/documents/${id}/review` : `/api/code/repositories/${id}/review`;
  return fetchJson(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status, comment }),
  });
}

async function reviewAsset(kind, item, status) {
  const label = kind === 'document' ? t('content.source.document') : t('content.guide.repository');
  let comment = '';
  if (status === 'rejected') {
    try {
      const result = await ElMessageBox.prompt(t('content.manage.rejectPrompt', { label }), t('content.manage.rejectTitle', { label }), {
        confirmButtonText: t('content.manage.confirmReject'),
        cancelButtonText: t('content.input.cancel'),
        inputPlaceholder: t('content.manage.rejectPlaceholder'),
        inputValidator: (value) => (value?.trim() ? true : t('content.manage.reasonRequired')),
      });
      comment = result.value.trim();
    } catch {
      return;
    }
  } else {
    try {
      await ElMessageBox.confirm(t('content.manage.approvePrompt', { label, name: item.title || item.name }), t('content.manage.approveTitle', { label }), {
        type: 'success',
        confirmButtonText: t('content.manage.confirmApprove'),
        cancelButtonText: t('content.input.cancel'),
      });
    } catch {
      return;
    }
  }
  try {
    await submitReview(kind, item, status, comment);
    ElMessage.success(
      status === 'approved'
        ? t('content.manage.approvedNotice', { label })
        : t('content.manage.rejectedNotice', { label }),
    );
    await loadReviewWorkbench();
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.reviewError', { label })));
  }
}

function resubmitDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning(t('content.manage.resubmitOwner'));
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
    ElMessage.success(t('content.manage.uploaded'));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.uploadFailed')));
  } finally {
    await loadUploadTasks({ silent: true });
  }
}

async function resubmitCodeRepository(row) {
  if (!canManageCodeRepository(row)) {
    ElMessage.warning(t('content.manage.resubmitDenied'));
    return;
  }
  try {
    await ElMessageBox.confirm(
      t('content.manage.resubmitPrompt', { name: row.name }),
      t('content.manage.resubmit'),
      { confirmButtonText: t('content.manage.submit'), cancelButtonText: t('content.input.cancel'), type: 'warning' },
    );
  } catch {
    return;
  }
  try {
    await fetchJson(`/api/code/repositories/${row.id}/resubmit-review`, {
      method: 'POST',
    });
    ElMessage.success(t('content.manage.repoResubmitted'));
    await loadCodeRepositories({ scope: codeRepositoryScope.value, silent: true });
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.repoResubmitFailed')));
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
  if (!branchName) return t('content.manage.defaultBranch');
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
  codeRepositoryErrorMessage.value = '';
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
      codeRepositoryErrorMessage.value = () =>
        err instanceof Error && (err.name === 'TimeoutError' || /超时|timed out|timeout/i.test(err.message))
          ? t('content.manage.repoTimeout')
          : err instanceof TypeError ||
              /failed to fetch|networkerror|econnrefused/i.test(
                err instanceof Error ? err.message : '',
              )
            ? t('content.manage.unreachable')
          : t('content.manage.repoUnavailable');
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
  gitBranchErrorMessage.value = '';
  gitImportVisible.value = true;
}

async function loadGitBranches() {
  const gitUrl = gitImportForm.value.gitUrl.trim();
  gitBranches.value = [];
  gitImportForm.value.branch = '';
  gitBranchErrorMessage.value = '';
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
      gitBranchErrorMessage.value = () => t('content.manage.noBranches');
    }
  } catch (err) {
    gitBranchErrorMessage.value = () => documentErrorMessage(err, t('content.manage.branchesFailed'));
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
    ElMessage.success(nextIsPublic ? t('content.manage.repoPublic') : t('content.manage.repoPrivate'));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.visibilityFailed')));
  } finally {
    codeRepositoryVisibilityUpdating.value = '';
  }
}

async function importGitRepository() {
  const gitUrl = gitImportForm.value.gitUrl.trim();
  if (!gitUrl) {
    ElMessage.warning(t('content.manage.urlRequired'));
    return;
  }
  if (!gitImportForm.value.branch) {
    ElMessage.warning(t('content.manage.branchRequired'));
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
    ElMessage.success(t('content.manage.importQueued'));
  } catch (err) {
    // 导入提交失败时弹窗已经在请求前关闭，重新打开并保留表单，避免用户
    // 误以为项目已经提交成功后只能重新填写全部信息。
    gitImportVisible.value = true;
    ElMessage.error(documentErrorMessage(err, t('content.manage.importFailed')));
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
    ElMessage.success(t('content.manage.syncStarted', { name: repository.name }));
  } catch (err) {
    const message = documentErrorMessage(err, t('content.manage.syncFailed'));
    await ElMessageBox.alert(message, t('content.manage.syncFailed'), {
      type: 'error',
      confirmButtonText: t('content.manage.ok'),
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
      ElMessage.error(documentErrorMessage(err, t('content.manage.analysisLoadFailed')));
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
    ElMessage.success(t('content.manage.analysisQueued'));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.analysisSubmitFailed')));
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
      t('content.manage.deleteRepoPrompt', { name: repository.name }),
      t('content.manage.deleteRepo'),
      {
        type: 'warning',
        confirmButtonText: t('content.ask.delete'),
        cancelButtonText: t('content.input.cancel'),
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    codeRepositoryDeleting.value = true;
    deletingCodeRepositoryName.value = repository.name || t('content.guide.repository');
    await fetchJson(`/api/code/repositories/${repository.id}`, {
      method: 'DELETE',
    });
    // 删除期间由页面级遮罩统一反馈，刷新列表使用静默模式避免叠加第二层 loading。
    await loadCodeRepositories({ silent: true });
    ElMessage.success(t('content.manage.repoDeleted', { name: repository.name }));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.deleteRepoFailed')));
  } finally {
    codeRepositoryDeleting.value = false;
    deletingCodeRepositoryName.value = '';
  }
}

const latestRequest = useLatestRequest();
async function loadDocuments() {
  loading.value = true;
  const signal = latestRequest();
  listFailed.value = false;
  const criteria = mobile.value ? appliedCriteria.value : documentCriteria();
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      pageSize: String(pageSize.value),
    });

    if (criteria.keyword) params.set('keyword', criteria.keyword);
    if (criteria.status !== null) params.set('status', String(criteria.status));
    if (criteria.category) params.set('categoryId', criteria.category);
    params.set('scope', activeScope.value === 'public' ? 'public' : 'mine');
    appendUserContextToSearchParams(params);

    const payload = await fetchJson(`/api/documents?${params.toString()}`, { signal });
    if (signal.aborted) return;
    documents.value = Array.isArray(payload.items) ? payload.items : [];
    total.value = Number(payload.total ?? 0);
    appliedCriteria.value = criteria;
  } catch (err) {
    if (signal.aborted) return;
    listFailed.value = true;
    if (mobile.value) return;
    const message = err instanceof Error ? err.message : '';
    ElMessage.error(
      message.toLowerCase() === 'internal server error'
        ? t('content.manage.unavailable')
        : documentErrorMessage(err, t('content.manage.listFailed')),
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
  queryDocumentFilters();
}

function queryDocumentFilters() {
  appliedCriteria.value = documentCriteria();
  filtersOpen.value = false;
  if (page.value === 1) void loadDocuments();
  else page.value = 1;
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
      ElMessage.error(documentErrorMessage(err, t('content.manage.tasksFailed')));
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
        t('content.manage.uploadSummary', {
          count: formatNumber(succeeded.length),
          failures: failed.length ? t('content.manage.failureCount', { count: formatNumber(failed.length) }) : '',
        }),
      );
    }
    if (failed.length) {
      ElMessage.warning(t('content.manage.uploadFailures', { count: formatNumber(failed.length) }));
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
    ElMessage.success(t('content.manage.reuploaded'));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.retryFailed')));
  } finally {
    retryingUploadTaskId.value = '';
    await loadUploadTasks({ silent: true });
  }
}

async function deleteUploadTask(task) {
  try {
    await ElMessageBox.confirm(
      t('content.manage.deleteRecordPrompt', { name: task.fileName }),
      t('content.manage.deleteFailedRecord'),
      {
        type: 'warning',
        confirmButtonText: t('content.ask.delete'),
        cancelButtonText: t('content.input.cancel'),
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
    ElMessage.success(t('content.manage.recordDeleted'));
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.deleteRecordFailed')));
  } finally {
    deletingUploadTaskId.value = '';
  }
}

function getUploadTaskStatusLabel(status) {
  if (status === 'uploading') return t('content.manage.uploading');
  if (status === 'parsing') return t('content.manage.parsing');
  if (status === 'saving') return t('content.manage.saving');
  if (status === 'success') return t('content.task.completed');
  if (status === 'superseded') return t('content.manage.superseded');
  if (status === 'failed') return t('content.manage.failed');
  return t('content.manage.waiting');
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
  if (bytes < 1024 * 1024) return `${formatNumber(bytes / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
  return `${formatNumber(bytes / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}

function openPreview(row) {
  activeDocument.value = null;
  previewDocumentId.value = row.id;
  pendingPreview.value = activeScope.value === 'mine' && Boolean(user.id) &&
    isOwnedByCurrentUser(row) && row.status === 0 && row.reviewStatus === 'pending';
  previewVisible.value = true;
  void loadPreview();
}

async function loadPreview() {
  previewController?.abort();
  previewController = new AbortController();
  const { signal } = previewController;
  previewLoading.value = true;
  previewErrorKey.value = '';
  activeDocument.value = null;
  imageOcrDraft.value = '';
  try {
    const path = `/api/documents/${encodeURIComponent(previewDocumentId.value)}`;
    const doc = await requestJson(
      pendingPreview.value ? `${path}/pending-preview` : withUserContextUrl(path),
      { signal, cache: 'no-store', handleAuthErrorsLocally: true },
    );
    if (signal.aborted) return;
    activeDocument.value = doc;
    imageOcrDraft.value = doc.parseMeta?.imageAnalysis?.ocrText || '';
  } catch (error) {
    if (!signal.aborted) previewErrorKey.value = previewErrorMessageKey(error?.status);
  } finally {
    if (!signal.aborted) previewLoading.value = false;
  }
}

async function saveImageOcrCorrection() {
  if (!activeDocument.value) return;
  if (!isOwnedByCurrentUser(activeDocument.value)) {
    ElMessage.warning(t('content.manage.correctOwner'));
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
    ElMessage.success(t('content.manage.ocrSaved'));
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.ocrFailed')));
  } finally {
    savingImageCorrection.value = false;
  }
}

const originalDownloads = ref({});

async function downloadDocument(row) {
  const id = String(row.id);
  if (originalDownloads.value[id]?.busy) return;
  originalDownloads.value[id] = { busy: true, error: '' };
  try {
    const document = getOriginalFile(row) ? row : await fetchJson(
      withUserContextUrl(`/api/documents/${encodeURIComponent(id)}`),
      { handleAuthErrorsLocally: true },
    );
    const original = getOriginalFile(document);
    if (isPngOriginal(document)) {
      await downloadPngOriginal(id);
      return;
    }
    if (getFileExtension(document) !== 'xlsx') {
      if (!original?.url) {
        originalDownloads.value[id].error = 'content.manage.originalUnavailable';
        return;
      }
      window.open(original.url, '_blank', 'noopener,noreferrer');
      return;
    }

    await downloadWorkbookOriginal(id);
  } catch (error) {
    originalDownloads.value[id].error = originalDownloadErrorKey(error);
  } finally {
    originalDownloads.value[id].busy = false;
  }
}

async function publishDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning(t('content.manage.publishOwner'));
    return;
  }
  if (row.reviewStatus !== 'approved') {
    ElMessage.warning(
      row.reviewStatus === 'rejected'
        ? t('content.manage.rejectedHint')
        : t('content.manage.pendingHint'),
    );
    return;
  }

  try {
    await ElMessageBox.confirm(
      t('content.manage.publishPrompt', { name: getOriginalFileName(row) }),
      t('content.manage.publishDocument'),
      {
        type: 'warning',
        confirmButtonText: t('content.manage.publish'),
        cancelButtonText: t('content.input.cancel'),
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
    ElMessage.success(t('content.manage.publishedNotice'));
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.publishFailed')));
  }
}

async function setPublicDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning(t('content.manage.publicOwner'));
    return;
  }
  if (row.status !== 1) {
    ElMessage.warning(t('content.manage.publishFirst'));
    return;
  }
  if (row.isPublic) {
    ElMessage.info(t('content.manage.alreadyPublic'));
    return;
  }

  try {
    await ElMessageBox.confirm(
      t('content.manage.publicPrompt', { name: getOriginalFileName(row) }),
      t('content.manage.makePublic'),
      {
        type: 'warning',
        confirmButtonText: t('content.manage.publicAction'),
        cancelButtonText: t('content.input.cancel'),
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
    ElMessage.success(t('content.manage.madePublic'));
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.publicFailed')));
  }
}

async function deleteDocument(row) {
  if (!isOwnedByCurrentUser(row)) {
    ElMessage.warning(t('content.manage.deleteOwner'));
    return;
  }

  try {
    await ElMessageBox.confirm(
      t('content.manage.deletePrompt', { name: getOriginalFileName(row) }),
      t('content.manage.deleteDocument'),
      {
        type: 'warning',
        confirmButtonText: t('content.ask.delete'),
        cancelButtonText: t('content.input.cancel'),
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
    ElMessage.success(t('content.manage.deleted'));
    await refreshDocumentListAfterMutation();
  } catch (err) {
    ElMessage.error(documentErrorMessage(err, t('content.manage.deleteFailed')));
  }
}

async function refreshDocumentListAfterMutation(options = {}) {
  if (options.resetPage) page.value = 1;
  await loadDocuments();
}

function documentErrorMessage(error, fallback) {
  const detail = error instanceof Error ? error.apiMessages ?? error.message : '';
  return apiErrorMessage(detail, fallback);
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
      // Preserve the diagnostic string used by the migration and timeout handlers.
      const failure = new Error(message || raw || t('content.ask.requestFailed'));
      failure.status = response.status;
      if (Array.isArray(payload?.message)) failure.apiMessages = payload.message;
      throw failure;
    }
    return response.json();
  } catch (error) {
    if (error?.name === 'AbortError' && timeoutMs) {
      throw new DOMException(t('content.manage.timeout', { seconds: formatNumber(Math.round(timeoutMs / 1000)) }), 'TimeoutError');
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
  return getOriginalFile(row)?.name || row?.title || t('content.manage.unnamed');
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
  if (ext === 'image') return t('content.guide.image');
  return ext.toUpperCase();
}

const buildTargets = computed(() => ({ search: t('content.manage.textIndex'), rag: t('content.manage.vectorIndex'), kg: t('content.guide.graph') }));
const buildLabels = computed(() => ({ pending: t('content.manage.queued'), running: t('content.manage.building'), success: t('content.manage.complete'), failed: t('content.manage.failure'), skipped: t('content.task.skipped') }));
function getStatusLabel(status) {
  if (status === 2) return t('content.manage.archived');
  if (status === 1) return t('content.manage.published');
  return t('content.manage.draft');
}

function getStatusType(status) {
  if (status === 2) return 'info';
  if (status === 1) return 'success';
  return 'warning';
}

function getPermissionLabel(row) {
  if (row.isPublic) return t('content.manage.everyone');
  return t('content.manage.onlyMe');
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
    t('content.manage.uncategorized')
  );
}

function getCategoryType(row) {
  return getDocumentCategoryTagType(row);
}

function getCategoryStyle(row) {
  return getDocumentCategoryTagStyle(row);
}

function getUploader(row) {
  // 接口返回可读名称；旧数据未关联用户时，当前用户的文档仍显示当前登录人。
  if (row.uploaderName) return row.uploaderName;
  if (row.createBy === user.id || row.authorId === user.id) {
    return user.name || user.username || t('content.manage.currentUser');
  }
  return row.createBy || row.authorId || t('content.manage.system');
}

function isOwnedByCurrentUser(row) {
  return row?.createBy === user.id || row?.authorId === user.id;
}

function getOriginalImageUrl(row) {
  if (isPngOriginal(row)) return pngPreviewUrl.value;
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
    invoice: t('content.manage.invoice'),
    screenshot: t('content.manage.screenshot'),
    table: t('content.manage.table'),
    flowchart: t('content.guide.diagram'),
    document: t('content.source.document'),
    photo: t('content.manage.photo'),
    other: t('content.manage.other'),
  };
  return labels[type] ?? type ?? '-';
}

function formatConfidence(value) {
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return '-';
  return formatNumber(numberValue, { style: 'percent', maximumFractionDigits: 0 });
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
    (_, index) => headers[index] || t('content.manage.column', { number: formatNumber(index + 1) }),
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

// Translate only the generated section in the preview. Stored Markdown and
// parse blocks keep their canonical headings for indexing and OCR corrections.
function localizeGeneratedOcrSection(doc) {
  const content = doc?.content || '';
  const meta = doc?.parseMeta;
  const ocrText = meta?.imageAnalysis?.ocrText;
  if (getFileExtension(doc ?? {}) !== 'image' || typeof ocrText !== 'string') return content;

  const heading = '## OCR 文本';
  const emptyText = '未提取 OCR 文本';
  const body = ocrText || emptyText;
  const marker = `${heading}\n\n${body}`;
  const generatedBlock = doc.parseBlocks?.some((block) =>
    block?.layoutType === 'image-ocr-text' && block.content === marker,
  );
  if (!generatedBlock && !meta.imageCorrectedAt) return content;

  const search = new RegExp('^' + heading + '$', 'gm');
  for (const match of content.matchAll(search)) {
    const start = match.index;
    const end = start + marker.length;
    if (!content.startsWith(marker, start)) continue;
    if (end < content.length && content[end] !== '\n') continue;
    const label = `## ${t('content.manage.generatedOcrHeading')}`;
    const localizedBody = ocrText || t('content.manage.generatedOcrEmpty');
    return content.slice(0, start) + `${label}\n\n${localizedBody}` + content.slice(end);
  }
  return content;
}

function replaceOcrSection(content, ocrText) {
  const normalized = String(content ?? '');
  const text = ocrText || '未提取 OCR 文本';
  const section = /((?:^|\r?\n)## OCR 文本[ \t]*(\r?\n)\r?\n)[\s\S]*?(?=(?:\r?\n)+## |\s*$)/;
  if (section.test(normalized)) {
    // Reuse the original heading and line endings. The callback keeps dollar
    // sequences in the OCR input from becoming replacement instructions.
    return normalized.replace(section, (_, heading, newline) =>
      heading + text.replace(/\r?\n/g, newline),
    );
  }
  const newline = normalized.match(/\r?\n/)?.[0] ?? '\n';
  const separator = normalized.endsWith(newline + newline)
    ? ''
    : normalized.endsWith(newline)
      ? newline
      : normalized ? newline + newline : '';
  return normalized + separator + '## OCR 文本' + newline + newline +
    text.replace(/\r?\n/g, newline);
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
  previewController?.abort();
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
          <strong>{{ t('content.manage.deleting') }}</strong>
          <span class="code-delete-repository-name">{{ deletingCodeRepositoryName }}</span>
          <p>{{ t('content.manage.cleaning') }}</p>
          <div class="code-delete-progress" aria-hidden="true">
            <i /><i /><i />
          </div>
        </div>
      </div>
    </transition>

    <el-container class="document-workspace">
      <el-aside class="document-sidebar" width="196px">
        <h1>{{ t('content.manage.title') }}</h1>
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
                :placeholder="t('content.manage.reviewSearch')"
                :prefix-icon="Search"
                clearable
                @keyup.enter="loadReviewWorkbench"
              />
              <el-select v-model="reviewKind" class="doc-filter" :placeholder="t('content.manage.assetType')">
                <el-option :label="t('content.source.document')" value="documents" />
                <el-option v-if="canReviewCode" :label="t('content.guide.repository')" value="repositories" />
              </el-select>
              <el-select v-model="reviewStatusFilter" class="doc-filter" :placeholder="t('content.manage.reviewStatus')" clearable>
                <el-option :label="t('content.manage.pending')" value="pending" />
                <el-option :label="t('content.manage.approved')" value="approved" />
                <el-option :label="t('content.manage.rejected')" value="rejected" />
              </el-select>
              <el-button type="primary" @click="loadReviewWorkbench">
                <el-icon><Search /></el-icon>
                {{ t('content.manage.query') }}
              </el-button>
              <el-button plain @click="resetReviewFilters">
                <el-icon><Refresh /></el-icon>
                {{ t('content.manage.reset') }}
              </el-button>
            </div>
          </div>
          <section class="review-list-card">
            <div class="review-list-heading"><div><h3 ref="reviewHeading" tabindex="-1">{{ reviewKind === 'documents' ? t('content.manage.documentReviews') : t('content.manage.repoReviews') }}</h3></div></div>
            <template v-if="mobile">
              <ul v-if="mobileReviewRows.length" class="mobile-review-list">
                <li
                  v-for="row in mobileReviewRows"
                  :key="`${reviewKind}:${row.id}`"
                  :class="{ 'is-review-notification-target': reviewIsDocument && String(row.id) === reviewTargetDocumentId }"
                >
                  <h4>{{ row.title || row.name }}</h4>
                  <el-tag :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'" effect="light">
                    {{ reviewStatusLabel(row.reviewStatus) }}
                  </el-tag>
                  <dl>
                    <dt>{{ t('content.manage.submitter') }}</dt>
                    <dd>{{ row.submitterUsername || t('content.manage.deletedUser') }}</dd>
                    <dt>{{ t('content.manage.reviewSubmittedAt') }}</dt>
                    <dd>{{ formatDate(row.createdAt || row.updatedAt) }}</dd>
                  </dl>
                  <template v-for="note in reviewNotes(row)" :key="note.label">
                    <details v-if="note.text.length > 140">
                      <summary>
                        <span class="review-note-show">{{ t(note.open) }}</span>
                        <span class="review-note-hide">{{ t(note.close) }}</span>
                      </summary>
                      <p>{{ note.text }}</p>
                    </details>
                    <p v-else><strong>{{ t(note.label) }}</strong><br />{{ note.text }}</p>
                  </template>
                  <el-button @click="openMobileReview(row, 'details', $event)">
                    {{ t(reviewIsDocument ? 'content.manage.preview' : 'content.manage.reviewDetails') }}
                  </el-button>
                  <div v-if="row.reviewStatus === 'pending' && canReviewDocuments && (reviewIsDocument || canReviewCode)" class="mobile-review-actions">
                    <el-button type="danger" plain @click="openMobileReview(row, 'rejected', $event)">{{ t('content.manage.reject') }}</el-button>
                    <el-button type="success" @click="openMobileReview(row, 'approved', $event)">{{ t('content.manage.approve') }}</el-button>
                  </div>
                </li>
              </ul>
              <el-empty
                v-else-if="!reviewLoading"
                :description="t((reviewIsDocument ? reviewDocuments : reviewRepositories).length ? 'content.manage.reviewNoMatch' : 'content.manage.reviewEmpty')"
                :image-size="64"
              />
              <p role="status" class="mobile-review-announcement">{{ reviewAnnouncement ? t(reviewAnnouncement) : '' }}</p>
            </template>
            <el-table v-else-if="reviewKind === 'documents'" :data="pagedReviewDocuments" :row-class-name="({ row }) => String(row.id) === reviewTargetDocumentId ? 'is-review-notification-target' : ''" class="review-table" height="100%" stripe>
              <el-table-column :label="t('content.source.document')" min-width="260"><template #default="{ row }"><div class="review-name-cell"><span class="review-item-icon document"><el-icon><Document /></el-icon></span><span><strong>{{ row.title }}</strong><small>{{ t('content.manage.characters', { count: formatNumber(row.wordCount || 0) }) }} · {{ row.isPublic ? t('content.manage.public') : t('content.manage.privateDocument') }}</small></span></div></template></el-table-column>
              <el-table-column :label="t('content.manage.submitter')" min-width="140"><template #default="{ row }"><span>{{ row.submitterUsername || t('content.manage.deletedUser') }}</span></template></el-table-column>
              <el-table-column :label="t('content.guide.status')" width="120"><template #default="{ row }"><el-tag :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'" effect="light">{{ row.reviewStatus === 'approved' ? t('content.manage.approved') : row.reviewStatus === 'rejected' ? t('content.manage.rejected') : t('content.manage.pending') }}</el-tag></template></el-table-column>
              <el-table-column :label="t('content.manage.feedback')" min-width="230"><template #default="{ row }"><span class="review-comment-cell">{{ row.reviewComment || t('content.manage.noFeedback') }}</span></template></el-table-column>
              <el-table-column :label="t('content.manage.updated')" width="170"><template #default="{ row }">{{ formatDate(row.updatedAt) }}</template></el-table-column>
              <el-table-column :label="t('content.manage.actions')" min-width="276"><template #default="{ row }"><div class="review-actions"><el-button type="primary" link :loading="originalDownloads[row.id]?.busy" @click="downloadDocument(row)"><el-icon><Download /></el-icon>{{ t('content.manage.original') }}</el-button><el-button type="success" link :disabled="row.reviewStatus === 'approved'" @click="reviewAsset('document', row, 'approved')">{{ t('content.manage.approve') }}</el-button><el-button type="danger" link :disabled="row.reviewStatus === 'rejected'" @click="reviewAsset('document', row, 'rejected')">{{ t('content.manage.reject') }}</el-button></div><p v-if="originalDownloads[row.id]?.error" role="alert">{{ t(originalDownloads[row.id].error) }}</p></template></el-table-column>
              <template #empty><el-empty :description="t('content.manage.noDocumentReviews')" :image-size="100" /></template>
            </el-table>
            <el-table v-else-if="pagedReviewRepositories.length" :data="pagedReviewRepositories" class="review-table" height="100%" stripe>
              <el-table-column :label="t('content.guide.repository')" min-width="260"><template #default="{ row }"><div class="review-name-cell"><span class="review-item-icon code"><el-icon><Collection /></el-icon></span><span><strong>{{ row.name }}</strong><small>{{ row.remoteUrl || row.rootPath || t('content.manage.local') }}</small></span></div></template></el-table-column>
              <el-table-column :label="t('content.manage.syncStatus')" width="120"><template #default="{ row }"><el-tag :type="row.status === 'ready' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'" effect="plain">{{ row.status === 'ready' ? t('content.manage.ready') : row.status === 'failed' ? t('content.manage.syncError') : t('content.manage.syncing') }}</el-tag></template></el-table-column>
              <el-table-column :label="t('content.manage.reviewStatus')" width="120"><template #default="{ row }"><el-tag :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'" effect="light">{{ row.reviewStatus === 'approved' ? t('content.manage.approved') : row.reviewStatus === 'rejected' ? t('content.manage.rejected') : t('content.manage.pending') }}</el-tag></template></el-table-column>
              <el-table-column :label="t('content.manage.feedback')" min-width="220"><template #default="{ row }"><span class="review-comment-cell">{{ row.reviewComment || t('content.manage.noFeedback') }}</span></template></el-table-column>
              <el-table-column :label="t('content.manage.actions')" width="170" fixed="right"><template #default="{ row }"><div class="review-actions"><el-button type="success" link :disabled="row.reviewStatus === 'approved'" @click="reviewAsset('repository', row, 'approved')">{{ t('content.manage.approve') }}</el-button><el-button type="danger" link :disabled="row.reviewStatus === 'rejected'" @click="reviewAsset('repository', row, 'rejected')">{{ t('content.manage.reject') }}</el-button></div></template></el-table-column>
            </el-table>
            <el-empty v-else :description="t('content.manage.noRepoReviews')" :image-size="100" />
            <div v-if="!mobile || reviewTotal" class="review-pagination">
              <span v-if="!mobile || reviewPageCount === 1">{{ t('content.manage.total', { count: formatNumber(reviewTotal) }) }}</span>
              <div v-if="mobile && reviewPageCount > 1" class="mobile-document-pagination">
                <el-button :disabled="reviewLoading || reviewPage <= 1" @click="reviewPage--">{{ t('content.manage.previousPage') }}</el-button>
                <span>{{ t('content.manage.pagePosition', { page: formatNumber(reviewPage), pages: formatNumber(reviewPageCount) }) }}</span>
                <el-button :disabled="reviewLoading || reviewPage >= reviewPageCount" @click="reviewPage++">{{ t('content.manage.nextPage') }}</el-button>
              </div>
              <el-pagination
                v-if="!mobile"
                v-model:current-page="reviewPage"
                v-model:page-size="reviewPageSize"
                :page-sizes="[10, 20, 50]"
                :total="reviewTotal"
                layout="sizes, prev, pager, next, jumper"
              />
            </div>
          </section>
        </section>
        <template v-else-if="!activeScope.startsWith('code-')">
        <div class="document-toolbar mobile-document-toolbar">
          <el-input
            v-model="keyword"
            class="document-search"
            :placeholder="t('content.manage.searchDocuments')"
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
              v-if="!mobile || canUploadDocuments"
              class="document-upload-button"
              type="primary"
              @click="triggerUpload"
            >
              <el-icon><Upload /></el-icon>
              {{ t(mobile ? 'content.manage.uploadFile' : 'content.guide.upload') }}
            </el-button>

            <el-button
              v-if="mobile"
              aria-controls="document-filters"
              :aria-expanded="filtersOpen"
              @click="filtersOpen = !filtersOpen"
            >{{ appliedFilterCount ? t('content.manage.filtersCount', { count: formatNumber(appliedFilterCount) }) : t('content.manage.filters') }}</el-button>

            <div v-show="!mobile || filtersOpen" id="document-filters" class="document-filters">
              <el-select
                v-model="statusFilter"
                class="doc-filter"
                :placeholder="t('content.manage.status')"
                clearable
              >
                <el-option :label="t('content.manage.draft')" :value="0" />
                <el-option :label="t('content.manage.published')" :value="1" />
                <el-option :label="t('content.manage.archived')" :value="2" />
              </el-select>
              <el-select
                v-model="fileTypeFilter"
                class="doc-filter"
                :placeholder="t('content.manage.fileType')"
                clearable
              >
                <el-option label="PDF" value="pdf" />
                <el-option label="DOCX" value="docx" />
                <el-option label="XLSX" value="xlsx" />
                <el-option label="PPTX" value="pptx" />
                <el-option :label="t('content.guide.image')" value="image" />
              </el-select>
              <el-select
                v-model="categoryFilter"
                class="doc-filter"
                :placeholder="t('content.manage.category')"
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
                :placeholder="t('content.manage.access')"
                clearable
              >
                <el-option :label="t('content.manage.everyone')" value="public" />
                <el-option :label="t('content.manage.onlyMe')" value="private" />
              </el-select>
              <el-button type="primary" @click="queryDocumentFilters">
                <el-icon><Search /></el-icon>
                {{ t(mobile ? 'content.manage.applyFilters' : 'content.manage.query') }}
              </el-button>
              <el-button plain @click="resetFilters">
                <el-icon><Refresh /></el-icon>
                {{ t('content.manage.reset') }}
              </el-button>
            </div>
          </div>
        </div>

        <section v-if="!mobile || uploadTasks.length" class="upload-task-panel" aria-labelledby="upload-task-title">
          <header class="upload-task-header">
            <div>
              <strong id="upload-task-title">{{ t('content.guide.uploads') }}</strong>
              <el-tag
                v-if="activeUploadTaskCount"
                size="small"
                type="primary"
                effect="light"
              >
                {{ t('content.manage.processing', { count: formatNumber(activeUploadTaskCount) }) }}
              </el-tag>
            </div>
            <el-button
              text
              circle
              :loading="uploadTasksLoading"
              :title="t('content.manage.refreshUploads')"
              :aria-label="t('content.manage.refreshUploads')"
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
                <p v-if="task.status === 'failed'" :title="apiErrorMessage(task.errorMessage, t('content.manage.uploadParseError'))">
                  {{ apiErrorMessage(task.errorMessage, t('content.manage.uploadParseError')) }}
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
                <el-tooltip :content="t('content.manage.retry')" placement="top">
                  <el-button
                    text
                    circle
                    :loading="retryingUploadTaskId === task.id"
                    :disabled="Boolean(deletingUploadTaskId)"
                    :aria-label="t('content.manage.retry')"
                    @click="triggerUploadTaskRetry(task)"
                  >
                    <el-icon><Refresh /></el-icon>
                  </el-button>
                </el-tooltip>
                <el-tooltip :content="t('content.manage.deleteRecord')" placement="top">
                  <el-button
                    text
                    circle
                    type="danger"
                    :loading="deletingUploadTaskId === task.id"
                    :disabled="Boolean(retryingUploadTaskId)"
                    :aria-label="t('content.manage.removeFailedUpload')"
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
            :description="t('content.manage.noData')"
          />
        </section>

        <section v-loading="loading" class="document-table-card">
          <div v-if="mobile" class="mobile-document-results">
            <div v-if="!loading && listFailed" role="alert" class="mobile-document-empty">
              <p>{{ t('content.manage.listFailed') }}</p>
              <el-button @click="loadDocuments">{{ t('content.manage.previewRetryAction') }}</el-button>
            </div>
            <el-empty
              v-else-if="!loading && !displayedDocuments.length"
              :image-size="48"
              :description="t(hasDocumentCriteria ? 'content.manage.noMatchingDocuments' : 'content.manage.noDocuments')"
            >
              <el-button v-if="hasDocumentCriteria" @click="resetFilters">{{ t('content.manage.clearFilters') }}</el-button>
              <el-button v-else-if="activeScope === 'mine' && canUploadDocuments" type="primary" @click="triggerUpload">{{ t('content.manage.uploadFile') }}</el-button>
            </el-empty>
            <ul v-else class="mobile-document-list">
              <li v-for="row in displayedDocuments" :key="row.id">
                <div class="mobile-document-title">
                  <span class="file-badge" :class="getFileTone(row)">{{ getFileBadge(row) }}</span>
                  <strong>{{ getOriginalFileName(row) }}</strong>
                </div>
                <p>{{ getStatusLabel(row.status) }} · {{ getPermissionLabel(row) }} · {{ getCategoryLabel(row) }}</p>
                <DocumentRowActions
                  :row="row"
                  :owned="isOwnedByCurrentUser(row)"
                  @preview="openPreview(row)"
                  :download-loading="originalDownloads[row.id]?.busy"
                  :download-error="originalDownloads[row.id]?.error"
                  @download="downloadDocument(row)"
                  @publish="publishDocument(row)"
                  @resubmit="resubmitDocument(row)"
                  @make-public="setPublicDocument(row)"
                  @delete="deleteDocument(row)"
                />
              </li>
            </ul>
          </div>
          <el-table
            v-else
            :data="displayedDocuments"
            row-key="id"
            height="500px"
            @selection-change="selectedRows = $event"
          >
            <template #empty>
              <el-empty class="document-table-empty" :image-size="64" :description="t('content.manage.noData')" />
            </template>
            <el-table-column type="selection" width="44" />
            <el-table-column :label="t('content.manage.name')" min-width="250">
              <template #default="{ row }">
                <div class="document-name-cell">
                  <span class="file-badge" :class="getFileTone(row)">
                    {{ getFileBadge(row) }}
                  </span>
                  <span>{{ getOriginalFileName(row) }}</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.fileType')" width="110">
              <template #default="{ row }">{{
                getFileTypeLabel(row)
              }}</template>
            </el-table-column>
            <el-table-column :label="t('content.manage.category')" width="130">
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
            <el-table-column :label="t('content.manage.uploadedAt')" width="180" sortable>
              <template #default="{ row }">{{
                formatDate(row.createdAt)
              }}</template>
            </el-table-column>
            <el-table-column :label="t('content.manage.uploader')" width="120">
              <template #default="{ row }">{{ getUploader(row) }}</template>
            </el-table-column>
            <el-table-column :label="t('content.manage.status')" width="110">
              <template #default="{ row }">
                <el-tag :type="getStatusType(row.status)" effect="light">
                  {{ getStatusLabel(row.status) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.builds')" width="150">
              <template #default="{ row }">
                <details v-if="row.latestBuild" style="font-size: 12px">
                  <summary style="cursor: pointer">{{ t('content.call.details') }}</summary>
                  <div v-for="(name, key) in buildTargets" :key="key">
                    {{ name }} · {{ buildLabels[row.latestBuild[key]] || t('content.manage.noRecords') }}
                  </div>
                </details>
                <span v-else>—</span>
              </template>
            </el-table-column>
            <el-table-column v-if="activeScope === 'mine'" :label="t('content.manage.reviewStatus')" width="120">
              <template #default="{ row }">
                <el-tag
                  :type="row.reviewStatus === 'approved' ? 'success' : row.reviewStatus === 'rejected' ? 'danger' : 'warning'"
                  effect="light"
                >
                  {{ row.reviewStatus === 'approved' ? t('content.manage.approved') : row.reviewStatus === 'rejected' ? t('content.manage.rejected') : t('content.manage.pending') }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column v-if="activeScope === 'mine'" :label="t('content.manage.reason')" min-width="220">
              <template #default="{ row }">
                <div
                  v-if="row.reviewStatus === 'rejected'"
                  class="document-review-reason is-rejected"
                  :title="row.reviewComment || t('content.manage.noReason')"
                >
                  <span class="document-review-reason-dot" />
                  <span>{{ row.reviewComment || t('content.manage.noReason') }}</span>
                </div>
                <span v-else class="document-review-reason is-empty">—</span>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.access')" width="130">
              <template #default="{ row }">
                <el-tag :type="getPermissionType(row)" effect="light">
                  {{ getPermissionLabel(row) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.actions')" width="205" fixed="right">
              <template #default="{ row }">
                <DocumentRowActions
                  :row="row"
                  :owned="isOwnedByCurrentUser(row)"
                  @preview="openPreview(row)"
                  :download-loading="originalDownloads[row.id]?.busy"
                  :download-error="originalDownloads[row.id]?.error"
                  @download="downloadDocument(row)"
                  @publish="publishDocument(row)"
                  @resubmit="resubmitDocument(row)"
                  @make-public="setPublicDocument(row)"
                  @delete="deleteDocument(row)"
                />
              </template>
            </el-table-column>
          </el-table>

          
        </section>

        <div v-if="!mobile || (total && !listFailed)" class="document-pagination">
          <span v-if="!mobile || documentPageCount === 1">{{ t('content.manage.total', { count: formatNumber(total) }) }}</span>
          <div v-if="mobile && documentPageCount > 1" class="mobile-document-pagination">
            <el-button :disabled="loading || page <= 1" @click="page--">{{ t('content.manage.previousPage') }}</el-button>
            <span role="status">{{ t('content.manage.pagePosition', { page: formatNumber(page), pages: formatNumber(documentPageCount) }) }}</span>
            <el-button :disabled="loading || page >= documentPageCount" @click="page++">{{ t('content.manage.nextPage') }}</el-button>
          </div>
          <el-pagination
            v-if="!mobile"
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
              :placeholder="t('content.manage.searchRepos')"
              :prefix-icon="Search"
              clearable
              @keyup.enter="loadCodeRepositories({ scope: codeRepositoryScope })"
            />
            <div class="document-actions">
              <el-select v-model="codeStatusFilter" class="doc-filter" :placeholder="t('content.manage.syncStatus')" clearable>
                <el-option :label="t('content.manage.syncing')" value="syncing" />
                <el-option :label="t('content.manage.ready')" value="ready" />
                <el-option :label="t('content.manage.syncError')" value="failed" />
              </el-select>
              <el-button type="primary" :disabled="gitImporting" @click="loadCodeRepositories({ scope: codeRepositoryScope })">
                <el-icon><Search /></el-icon>
                {{ t('content.manage.query') }}
              </el-button>
              <el-button plain :disabled="gitImporting" @click="resetCodeRepositoryFilters">
                <el-icon><Refresh /></el-icon>
                {{ t('content.manage.reset') }}
              </el-button>
              <el-button type="primary" :disabled="gitImporting || codeRepositoryDeleting" @click="openGitImport">
                <el-icon><Upload /></el-icon>
                {{ t('content.manage.import') }}
              </el-button>
            </div>
          </div>

          <div class="code-repository-notices">
            <el-alert
              class="code-repository-tip"
              type="info"
              :closable="false"
              show-icon
              :title="t('content.manage.importHint')"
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
            <el-table-column :label="t('content.manage.repoName')" min-width="230">
              <template #default="{ row }">
                <div class="code-repository-name-cell">
                  <span class="code-repository-icon"><el-icon><Collection /></el-icon></span>
                  <div>
                    <strong>{{ row.name }}</strong>
                    <small :title="row.remoteUrl || row.rootPath">{{ row.remoteUrl || row.rootPath || t('content.manage.local') }}</small>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.branch')" width="130">
              <template #default="{ row }">{{ getCodeRepositoryBranchName(row) }}</template>
            </el-table-column>
            <el-table-column :label="t('content.manage.size')" width="150">
              <template #default="{ row }">{{ t('content.manage.indexSize', { files: formatNumber(row.fileCount), symbols: formatNumber(row.symbolCount) }) }}</template>
            </el-table-column>
            <el-table-column :label="t('content.guide.status')" width="150">
              <template #default="{ row }">
                <div class="code-repository-status-cell">
                  <el-tag size="small" :type="row.status === 'ready' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'">
                    {{ row.status === 'ready' ? t('content.manage.ready') : row.status === 'failed' ? t('content.manage.syncError') : t('content.manage.syncing') }}
                  </el-tag>
                  <div v-if="row.status === 'syncing'" class="code-repository-progress-line">
                    <el-progress :percentage="getCodeRepositoryProgress(row)" :show-text="false" :stroke-width="5" :status="row.status === 'failed' ? 'exception' : row.status === 'ready' ? 'success' : undefined" />
                    <strong>{{ getCodeRepositoryProgress(row) }}%</strong>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column :label="t('content.manage.lastSync')" width="170">
              <template #default="{ row }">{{ row.lastSyncedAt ? formatDate(row.lastSyncedAt) : t('content.manage.neverSynced') }}</template>
            </el-table-column>
            <el-table-column :label="t('content.manage.actions')" width="224" fixed="right">
              <template #default="{ row }">
                <div class="document-row-actions code-repository-row-actions">
                  <el-tooltip
                    v-if="row.reviewStatus === 'rejected'"
                    :content="t('content.manage.reviewHint')"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      :aria-label="t('content.manage.resubmitRepo')"
                      :disabled="!canManageCodeRepository(row) || isCodeRepositoryBusy(row)"
                      @click="resubmitCodeRepository(row)"
                    >
                      <el-icon><Refresh /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row)"
                    :content="t('content.manage.sync')"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      :aria-label="t('content.manage.sync')"
                      :disabled="isCodeRepositoryBusy(row)"
                      @click="syncCodeRepository(row)"
                    >
                      <el-icon><Refresh /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row) && row.status === 'ready'"
                    :content="t('content.manage.codex')"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      :aria-label="t('content.manage.architecture')"
                      @click="openCodeAnalysis(row)"
                    >
                      <el-icon><DataAnalysis /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="codeRepositoryScope === 'mine' && row.createdBy === user.id"
                    :content="row.isPublic ? t('content.manage.privateHint') : t('content.manage.publicHint')"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      :aria-label="row.isPublic ? t('content.manage.privateAction') : t('content.manage.publicAction')"
                      :disabled="isCodeRepositoryBusy(row)"
                      @click="toggleCodeRepositoryVisibility(row)"
                    >
                      <el-icon><House /></el-icon>
                    </button>
                  </el-tooltip>
                  <el-tooltip
                    v-if="canManageCodeRepository(row)"
                    :content="t('content.manage.deleteIndex')"
                    placement="top"
                    :show-after="0"
                  >
                    <button
                      type="button"
                      class="danger"
                      :aria-label="t('content.manage.deleteIndex')"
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
            :description="t('content.manage.noRepos')"
            :image-size="100"
          />
          </section>
          <div class="document-pagination code-repository-pagination">
            <span>{{ t('content.manage.total', { count: formatNumber(filteredCodeRepositories.length) }) }}</span>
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
      :title="t('content.manage.importRepo')"
    >
      <el-alert
        type="info"
        :closable="false"
        show-icon
        :title="t('content.manage.sshHint')"
      />
      <el-form class="git-import-form" label-position="top">
        <el-form-item :label="t('content.manage.url')" required>
          <div class="git-url-input-row">
            <el-input
              v-model="gitImportForm.gitUrl"
              :disabled="gitImporting"
              :placeholder="t('content.manage.urlExample')"
              @blur="loadGitBranches"
            />
            <el-button
              :loading="gitBranchesLoading"
              :disabled="gitImporting || !gitImportForm.gitUrl.trim()"
              @click="loadGitBranches"
            >
              {{ t('content.manage.loadBranches') }}
            </el-button>
          </div>
        </el-form-item>
        <el-form-item :label="t('content.manage.branch')" required>
          <el-select
            v-model="gitImportForm.branch"
            class="git-branch-select"
            :disabled="gitImporting || gitBranchesLoading || !gitBranches.length"
            :loading="gitBranchesLoading"
            filterable
            default-first-option
            clearable
            :placeholder="t('content.manage.loadFirst')"
          >
            <el-option
              v-for="branch in gitBranches"
              :key="branch"
              :label="branch"
              :value="branch"
            />
          </el-select>
          <div v-if="gitBranchError" class="git-import-field-error">
            {{ t('content.manage.branchHint', { error: gitBranchError }) }}
          </div>
        </el-form-item>
        <el-form-item :label="t('content.manage.optionalName')">
          <el-input
            v-model="gitImportForm.name"
            :disabled="gitImporting"
            :placeholder="t('content.manage.useDefault')"
          />
        </el-form-item>
        <el-form-item :label="t('content.manage.visibility')">
          <div class="git-visibility-control">
            <el-switch
              v-model="gitImportForm.isPublic"
              :disabled="gitImporting"
            />
            <div class="git-visibility-copy">
              <strong>{{ gitImportForm.isPublic ? t('content.manage.publicRepos') : t('content.manage.myRepos') }}</strong>
              <span>{{ t('content.manage.visibilityHint') }}</span>
            </div>
          </div>
        </el-form-item>
        <el-form-item :label="t('content.manage.sshKey')">
          <el-input
            v-model="gitImportForm.sshPrivateKey"
            :disabled="gitImporting"
            type="textarea"
            :autosize="{ minRows: 5, maxRows: 10 }"
            :placeholder="t('content.manage.keyPlaceholder')"
          />
          <div class="git-import-field-tip">
            {{ t('content.manage.sshHelp') }}
          </div>
        </el-form-item>
        <el-form-item :label="t('content.manage.passphrase')">
          <el-input
            v-model="gitImportForm.sshPassphrase"
            :disabled="gitImporting"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="t('content.manage.passphraseHint')"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="gitImporting" @click="gitImportVisible = false">{{ t('content.input.cancel') }}</el-button>
        <el-button type="primary" :loading="gitImporting" @click="importGitRepository">
          {{ t('content.manage.confirm') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="codeAnalysisVisible"
      width="min(94vw, 760px)"
      :title="t('content.manage.analysis')"
      class="code-analysis-dialog"
      @closed="stopCodeAnalysisPolling"
    >
      <div v-if="codeAnalysisRepository" class="code-analysis-dialog-head">
        <div>
          <strong>{{ codeAnalysisRepository.name }}</strong>
          <span>{{ t('content.manage.readOnly') }}</span>
        </div>
        <el-button
          v-if="!codeAnalysisTask || codeAnalysisTask.status === 'failed' || codeAnalysisTask.status === 'succeeded'"
          type="primary"
          :loading="codeAnalysisSubmitting"
          @click="submitCodeAnalysis"
        >
          {{ codeAnalysisTask?.status === 'succeeded' ? t('content.manage.rerun') : t('content.manage.start') }}
        </el-button>
      </div>
      <el-skeleton v-if="codeAnalysisLoading" :rows="5" animated />
      <template v-else-if="codeAnalysisTask">
        <div class="code-analysis-task-status">
          <div class="code-analysis-task-status-line">
            <el-tag :type="codeAnalysisTask.status === 'succeeded' ? 'success' : codeAnalysisTask.status === 'failed' ? 'danger' : 'warning'">
              {{ codeAnalysisTask.status === 'succeeded' ? t('content.manage.analysisComplete') : codeAnalysisTask.status === 'failed' ? t('content.manage.analysisFailed') : t('content.manage.analyzing') }}
            </el-tag>
            <span>{{ codeAnalysisTask.stage || t('content.manage.waitingWorker') }}</span>
            <strong v-if="codeAnalysisTask.status === 'pending' || codeAnalysisTask.status === 'running'">{{ codeAnalysisTask.progress ?? 0 }}%</strong>
          </div>
          <el-progress
            v-if="codeAnalysisTask.status === 'pending' || codeAnalysisTask.status === 'running'"
            :percentage="Number(codeAnalysisTask.progress ?? 0)"
            :show-text="false"
            :stroke-width="8"
          />
        </div>
        <el-alert v-if="codeAnalysisTask.error" type="error" :closable="false" show-icon :title="apiErrorMessage(codeAnalysisTask.error, t('content.manage.analysisFailed'))" />
        <div v-if="codeAnalysisTask.result" class="code-analysis-result">
          <section><h4>{{ t('content.manage.summary') }}</h4><p>{{ codeAnalysisTask.result.summary }}</p></section>
          <section><h4>{{ t('content.manage.dataFlow') }}</h4><p>{{ codeAnalysisTask.result.architecture }}</p></section>
          <section><h4>{{ t('content.manage.entryPoints') }}</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.entryPoints)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.entryPoints).length">{{ t('content.manage.noEntry') }}</li></ul></section>
          <section><h4>{{ t('content.manage.dependencies') }}</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.dependencies)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.dependencies).length">{{ t('content.manage.noDependencies') }}</li></ul></section>
          <section><h4>{{ t('content.manage.risks') }}</h4><ul><li v-for="item in formatAnalysisList(codeAnalysisTask.result.risks)" :key="item">{{ item }}</li><li v-if="!formatAnalysisList(codeAnalysisTask.result.risks).length">{{ t('content.manage.noRisks') }}</li></ul></section>
        </div>
      </template>
      <el-empty v-else :description="t('content.manage.noAnalysis')" :image-size="90" />
    </el-dialog>

    <el-dialog
      v-model="reviewDialogOpen"
      class="mobile-review-dialog"
      width="min(92vw, 480px)"
      :title="t(reviewDialog?.action === 'approved' ? 'content.manage.confirmApprove' : reviewDialog?.action === 'rejected' ? 'content.manage.confirmReject' : 'content.manage.reviewDetails')"
      :close-on-click-modal="!reviewSubmitting"
      :close-on-press-escape="!reviewSubmitting"
      :show-close="!reviewSubmitting"
      @closed="restoreMobileReviewFocus"
    >
      <template v-if="reviewDialog">
        <p class="mobile-review-object">
          {{ t(reviewDialog.kind === 'document' ? 'content.source.document' : 'content.guide.repository') }}
          · <strong>{{ reviewDialog.row.title || reviewDialog.row.name }}</strong>
        </p>
        <template v-if="reviewDialog.action === 'details'">
          <p>{{ reviewStatusLabel(reviewDialog.row.reviewStatus) }}</p>
          <template v-if="reviewDialog.kind === 'document'">
            <p>{{ t('content.manage.submitter') }} · {{ reviewDialog.row.submitterUsername || t('content.manage.deletedUser') }}</p>
            <p>{{ t('content.manage.reviewSubmittedAt') }} · {{ formatDate(reviewDialog.row.createdAt || reviewDialog.row.updatedAt) }}</p>
            <p v-if="reviewDialog.row.summary" class="mobile-review-object">{{ reviewDialog.row.summary }}</p>
            <el-button :loading="originalDownloads[reviewDialog.row.id]?.busy" @click="downloadDocument(reviewDialog.row)">{{ t('content.manage.original') }}</el-button>
            <p v-if="originalDownloads[reviewDialog.row.id]?.error" role="alert">{{ t(originalDownloads[reviewDialog.row.id].error) }}</p>
          </template>
          <p v-else class="mobile-review-object">{{ reviewDialog.row.remoteUrl || reviewDialog.row.rootPath || t('content.manage.local') }}</p>
          <div v-for="note in reviewNotes(reviewDialog.row)" :key="note.label">
            <strong>{{ t(note.label) }}</strong>
            <p class="mobile-review-object">{{ note.text }}</p>
          </div>
        </template>
        <template v-if="reviewDialog.action === 'rejected'">
          <label for="review-reason">{{ t('content.manage.reviewRejectReason') }}</label>
          <el-input id="review-reason" ref="reviewReasonInput" v-model="reviewDraft" type="textarea" :rows="3" :disabled="reviewSubmitting" aria-required="true" aria-describedby="review-dialog-error" />
        </template>
        <p id="review-dialog-error" role="alert">{{ reviewDialogError ? t(reviewDialogError) : '' }}</p>
      </template>
      <template #footer>
        <el-button :disabled="reviewSubmitting" @click="reviewDialogOpen = false">{{ t('content.input.cancel') }}</el-button>
        <el-button
          v-if="reviewDialog && reviewDialog.action !== 'details'"
          ref="reviewConfirmButton"
          type="primary"
          :disabled="reviewSubmitting"
          :loading="reviewSubmitting"
          @click="submitMobileReview"
        >{{ t(reviewDialog.action === 'approved' ? 'content.manage.confirmApprove' : 'content.manage.confirmReject') }}</el-button>
      </template>
    </el-dialog>

    <el-drawer
      v-model="previewVisible"
      :size="mobile ? '100%' : '48%'"
      direction="rtl"
      class="citation-drawer"
    >
      <template #header>
        <div class="viewer-title">
          <strong>{{
            activeDocument ? getOriginalFileName(activeDocument) : t('content.manage.details')
          }}</strong>
          <span v-if="activeDocument || previewLoading">{{
            activeDocument ? getFileTypeLabel(activeDocument) : t('content.manage.loading')
          }}</span>
        </div>
      </template>

      <div v-loading="previewLoading" class="viewer-shell" :aria-busy="previewLoading">
        <div v-if="previewErrorKey" class="document-preview-error">
          <p role="alert">{{ t(previewErrorKey) }}</p>
          <el-button v-if="previewErrorKey === 'content.manage.previewSignIn'" @click="signInForPreview">
            {{ t('content.manage.previewSignInAction') }}
          </el-button>
          <el-button
            v-else-if="previewErrorKey === 'content.manage.previewRetryMessage'"
            :disabled="previewLoading"
            @click="loadPreview"
          >
            {{ t('content.manage.previewRetryAction') }}
          </el-button>
        </div>
        <div v-else-if="activeDocument" class="citation-anchor">
          <div>
            <strong>{{ t('content.manage.information') }}</strong>
            <p>
              <span>{{ getStatusLabel(activeDocument.status) }}</span>
              <span>{{ getPermissionLabel(activeDocument) }}</span>
              <span>{{ formatDate(activeDocument.createdAt) }}</span>
            </p>
          </div>
        </div>

        <div class="document-viewer">
          <section
            v-if="pngPreviewEnabled || getOriginalImageUrl(activeDocument)"
            class="document-image-preview"
            :aria-busy="pngPreviewLoading"
          >
            <img
              v-if="getOriginalImageUrl(activeDocument)"
              :src="getOriginalImageUrl(activeDocument)"
              :alt="getOriginalFileName(activeDocument)"
            />
            <p v-else-if="pngPreviewLoading" role="status">{{ t('content.manage.pngOriginalLoading') }}</p>
            <template v-else-if="pngPreviewError">
              <p role="alert">{{ t(pngPreviewError) }}</p>
              <el-button v-if="pngPreviewError === 'content.manage.pngOriginalSignIn'" @click="signInForPreview">
                {{ t('content.manage.previewSignInAction') }}
              </el-button>
              <el-button v-else-if="pngPreviewError === 'content.manage.pngOriginalFailed'" @click="retryPngPreview">
                {{ t('content.manage.pngOriginalRetry') }}
              </el-button>
            </template>
          </section>
          <section
            v-if="hasImageAnalysis(activeDocument)"
            class="image-analysis-panel"
          >
            <el-tabs class="image-analysis-tabs">
              <el-tab-pane :label="t('content.manage.keyInfo')">
                <div class="image-analysis-summary">
                  <strong>{{
                    activeImageAnalysis.summary || t('content.manage.noSummary')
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
                      <th>{{ t('content.manage.field') }}</th>
                      <th>{{ t('content.manage.content') }}</th>
                      <th>{{ t('content.guide.confidence') }}</th>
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
                <div v-else class="image-analysis-empty">{{ t('content.manage.noKeyInfo') }}</div>
              </el-tab-pane>
              <el-tab-pane v-if="activeImageTables.length" :label="t('content.manage.table')">
                <div
                  v-for="(table, tableIndex) in activeImageTables"
                  :key="`image-table-${tableIndex}`"
                  class="image-table-block"
                >
                  <strong>{{ table.title || t('content.manage.tableNumber', { number: formatNumber(tableIndex + 1) }) }}</strong>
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
                    {{ t('content.manage.saveCorrection') }}
                  </el-button>
                </div>
              </el-tab-pane>
              <el-tab-pane v-if="activeImageRegions.length" :label="t('content.manage.region')">
                <div class="image-region-list">
                  <div
                    v-for="(region, index) in activeImageRegions"
                    :key="`region-${index}`"
                    class="image-region-item"
                  >
                    <strong>{{
                      region.regionType || t('content.manage.regionNumber', { number: formatNumber(index + 1) })
                    }}</strong>
                    <span>{{ formatConfidence(region.confidence) }}</span>
                    <p>{{ region.description || region.text || '-' }}</p>
                    <small>bbox: {{ formatBbox(region.bbox) }}</small>
                  </div>
                </div>
              </el-tab-pane>
              <el-tab-pane :label="t('content.manage.diagnostics')">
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
                      <th>{{ t('content.manage.lowConfidence') }}</th>
                      <th>{{ t('content.manage.content') }}</th>
                      <th>{{ t('content.guide.confidence') }}</th>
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
            :description="t('content.manage.noPreview')"
          />
        </div>
      </div>
    </el-drawer>
  </el-container>
</template>

<style scoped>
.document-filters { display: contents; }

.document-preview-error { overflow-wrap: anywhere; }
.document-sidebar { overflow-wrap: anywhere; }
.document-workspace .document-main, .document-table-card, .review-list-card, .code-repository-panel,
.review-workbench, .code-repository-name-cell, .document-name-cell { min-width: 0; max-width: 100%; }
.document-table-card, .review-list-card { overflow-x: auto; }
.document-row-actions, .upload-task-header, .code-analysis-task-status-line { flex-wrap: wrap; }
.document-row-actions button { flex-shrink: 0; }
.document-sidebar .document-side-item { white-space: normal; height: auto; min-height: 42px; }
.git-import-field-tip, .git-import-field-error, .code-analysis-result, .viewer-title { overflow-wrap: anywhere; }
.document-sidebar button, .document-sidebar :deep(.el-menu-item) {
  height: auto;
  min-height: 40px;
  line-height: 1.4;
  white-space: normal;
}
.document-actions, .review-actions, .document-toolbar, .document-pagination, .review-pagination,
.code-analysis-dialog-head {
  flex-wrap: wrap;
  min-width: 0;
}
.review-actions .el-button { margin-left: 0; white-space: normal; }
.document-toolbar .doc-filter { min-width: 140px; }
.el-table { max-width: 100%; }
.el-table :deep(.cell) { overflow-wrap: anywhere; word-break: normal; }
.git-import-dialog .el-form-item, .code-analysis-dialog section { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 600px) {
  .document-workspace { flex-direction: column; min-width: 0; }
  .document-workspace .document-sidebar {
    display: flex;
    flex-wrap: wrap;
    width: 100%;
    height: auto;
    max-width: 100%;
    flex-shrink: 0;
    gap: 4px;
  }
  .document-sidebar h1 { flex-basis: 100%; }
  .document-sidebar .document-side-item { flex: 1 1 145px; width: auto; min-width: 0; padding: 6px 8px; }
  .document-main .document-toolbar, .document-main .document-actions {
    display: flex;
    flex-wrap: wrap;
    min-width: 0;
  }
  .upload-task-row { grid-template-columns: auto minmax(0, 1fr) auto; height: auto; }
  .upload-task-progress { grid-row: 2; grid-column: 2 / -1; }
  .git-url-input-row { flex-wrap: wrap; gap: 8px; }
  .git-url-input-row .el-input { flex: 1 1 100%; }
  .git-import-form :deep(.el-form-item) { display: block; }
  .git-import-form :deep(.el-form-item__label) { width: auto !important; height: auto; white-space: normal; }
  .git-import-form :deep(.el-form-item__content) { margin-left: 0 !important; }
  .document-sidebar h1, .document-sidebar button { white-space: normal; }
  .document-sidebar nav { flex-wrap: wrap; }
  .document-toolbar, .document-actions, .review-filter-actions { height: auto; gap: 8px; max-width: 100%; }
  .document-toolbar .document-search, .document-toolbar .review-search, .document-toolbar .document-actions {
    width: 100%;
    flex: 1 1 100%;
    min-width: 0;
  }
  .document-actions .doc-filter { flex: 1 1 140px; min-width: 0; }
  .document-actions .el-button { margin-left: 0; }
  .document-pagination .el-pagination, .review-pagination .el-pagination { max-width: 100%; overflow-x: auto; }
  .citation-drawer table, .document-markdown-body :deep(table) { display: block; max-width: 100%; overflow-x: auto; }
  .git-import-dialog :deep(.el-form-item__content) { min-width: 0; flex-wrap: wrap; }
}
@media (width < 768px) {
  .document-workspace {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    min-width: 0;
  }
  .document-workspace .document-sidebar {
    display: flex;
    flex-wrap: wrap;
    width: 100% !important;
    height: auto;
    gap: 4px;
  }
  .document-sidebar h1 { flex-basis: 100%; }
  .document-sidebar .document-side-item { flex: 1 1 100px; min-height: 44px; min-width: 0; }
  .document-sidebar .document-side-item span { display: inline; overflow-wrap: anywhere; }
  .document-workspace .document-main:not(.is-review-main, .is-code-main) {
    grid-template-rows: none;
    grid-auto-rows: max-content;
    align-content: start;
    overflow-y: auto;
  }
  .document-main .mobile-document-toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
  }
  .mobile-document-toolbar .document-search { width: 100%; min-width: 0; min-height: 44px; }
  .document-main .mobile-document-toolbar .document-actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
    width: 100%;
    min-width: 0;
  }
  .mobile-document-toolbar .el-button {
    width: 100%;
    min-height: 44px;
    margin-left: 0;
    padding-inline: 6px;
    white-space: normal;
  }
  .document-filters {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .mobile-document-toolbar .document-filters .doc-filter { width: 100%; min-width: 0; }
  .document-table-card:has(.mobile-document-results) { height: auto; min-height: 120px; overflow: visible; }
  .mobile-document-empty { padding: 16px; overflow-wrap: anywhere; }
  .mobile-document-list { margin: 0; padding: 0; list-style: none; }
  .mobile-document-list li { padding: 12px; overflow-wrap: anywhere; }
  .mobile-document-list li + li { border-top: 1px solid var(--el-border-color-light); }
  .mobile-document-title { display: flex; align-items: center; gap: 8px; }
  .mobile-document-title .file-badge { flex-shrink: 0; }
  .mobile-document-list :deep(.document-row-actions) { justify-content: flex-start; flex-wrap: wrap; }
  .mobile-document-list :deep(.document-row-actions button) { min-width: 44px; min-height: 44px; }
  .mobile-document-pagination { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; }
  .mobile-document-pagination .el-button { min-height: 44px; margin-left: 0; }
}

.review-note-hide, details[open] > summary .review-note-show { display: none; }
details[open] > summary .review-note-hide { display: inline; }
.mobile-review-object { overflow-wrap: anywhere; white-space: pre-wrap; }
@media (width < 768px) {
  .document-main.is-review-main { display: block; overflow-y: auto; }
  .document-main .review-workbench { display: block; overflow: visible; }
  .review-workbench .review-filter-toolbar { margin-bottom: 10px; }
  .review-workbench .review-filter-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .review-filter-actions .review-search { grid-column: 1 / -1; min-height: 44px; }
  .review-filter-actions :deep(.el-select__wrapper) { min-height: 44px; }
  .review-filter-actions .doc-filter { min-width: 0; width: 100%; }
  .review-filter-actions .el-button { min-height: 44px; margin: 0; }
  .review-workbench .review-list-card { height: auto; overflow: visible; }
  .mobile-review-list { padding: 0; margin: 0; list-style: none; display: grid; gap: 10px; }
  .mobile-review-list li { padding: 12px; border: 1px solid var(--el-border-color); border-radius: 8px; overflow-wrap: anywhere; }
  .mobile-review-list h4 { margin: 0 0 8px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .mobile-review-list dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; }
  .mobile-review-list dd { margin: 0; }
  .mobile-review-list p { white-space: pre-wrap; }
  .mobile-review-list .el-button { margin: 0; min-height: 44px; width: 100%; white-space: normal; }
  .mobile-review-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
  .mobile-review-announcement:empty { margin: 0; }
  :deep(.mobile-review-dialog) { max-height: 85dvh; overflow-y: auto; }
  :deep(.mobile-review-dialog .el-button) { min-height: 44px; }
}
</style>
