<script setup>
import { t, formatDate, formatNumber } from '../i18n';
import { clearAuthSession } from '../lib/auth';
import { useLatestRequest, requestJson as fetchJson } from '../lib/requests';
import { computed, onMounted, ref, watch } from 'vue';
import { Flame } from '@lucide/vue';
import { ElMessage } from 'element-plus';
import {
  Operation,
  Clock,
  Document,
  Folder,
  Grid,
  List,
  Lock,
  Refresh,
  Search,
  User,
} from '@element-plus/icons-vue';
import {
  getDocumentCategoryTagStyle,
  getDocumentCategoryTagType,
} from '../lib/documentCategory';
import { renderMarkdown as renderMarkdownPreview } from '../lib/markdownPreview';
import { getCurrentUserContext, withUserContextUrl } from '../lib/userContext';
import { downloadWorkbookOriginal, originalDownloadErrorKey } from '../lib/workbookOriginal';
import { isPngOriginal, usePngOriginal } from '../lib/pngOriginal';
import AppHeader from '../components/AppHeader.vue';

const originalDownloadStates = ref({});
const activeOriginalDownload = computed(() => originalDownloadStates.value[activeDocument.value?.id]);

const searchTabs = computed(() => [
  { key: 'history', label: t('content.search.history'), icon: Clock },
  { key: 'hot', label: t('content.search.popular'), icon: Flame },
]);

const fileTypeOptions = computed(() => [
  { label: t('content.search.allTypes'), value: '' },
  { label: 'PDF', value: 'pdf' },
  { label: 'DOCX', value: 'docx' },
  { label: 'XLSX', value: 'xlsx' },
  { label: 'PPTX', value: 'pptx' },
  { label: t('content.guide.image'), value: 'image' },
  { label: 'Markdown', value: 'md' },
]);

const timeOptions = computed(() => [
  { label: t('content.search.allTime'), value: '' },
  { label: t('content.search.day'), value: '24h' },
  { label: t('content.search.week'), value: '7d' },
  { label: t('content.search.month'), value: '30d' },
  { label: t('content.search.year'), value: '1y' },
]);

const permissionOptions = computed(() => [
  { label: t('content.search.allAccess'), value: '' },
  { label: t('content.manage.everyone'), value: 'public' },
  { label: t('content.manage.onlyMe'), value: 'private' },
]);

const sortOptions = computed(() => [
  { label: t('content.search.relevance'), value: 'relevance' },
  { label: t('content.search.newest'), value: 'updatedAt' },
]);

const activeTab = ref('');
const query = ref('');
const loading = ref(false);
const advancedVisible = ref(false);
const fileTypeFilter = ref('');
const timeFilter = ref('');
const categoryFilter = ref('');
const permissionFilter = ref('');
const filterCount = computed(() =>
  [fileTypeFilter.value, timeFilter.value, categoryFilter.value, permissionFilter.value].filter(Boolean).length,
);
const sortBy = ref('relevance');
const viewMode = ref('list');
const results = ref([]);
const categories = ref([]);
const searched = ref(false);
const elapsedSeconds = ref(0);
const previewVisible = ref(false);
const previewLoading = ref(false);
const activeDocument = ref(null);
const {
  enabled: pngPreviewEnabled,
  url: pngPreviewUrl,
  loading: pngPreviewLoading,
  errorKey: pngPreviewError,
  resolveImage: resolvePngImage,
  retry: retryPngPreview,
  download: openPngOriginal,
} = usePngOriginal(activeDocument, previewVisible);
const searchHistory = ref(loadSearchHistory());
const user = getCurrentUserContext();

const preferencesKey = 'search-view:' + user.id;
try {
  const saved = JSON.parse(sessionStorage.getItem(preferencesKey) || '{}');
  if (['grid', 'list'].includes(saved.view)) viewMode.value = saved.view;
  if (['relevance', 'updatedAt'].includes(saved.sort)) sortBy.value = saved.sort;
  if (typeof saved.filters === 'boolean') advancedVisible.value = saved.filters;
} catch { /* 浏览器未开放存储时使用默认值 */ }
watch([viewMode, sortBy, advancedVisible], ([view, sort, filters]) => {
  try { sessionStorage.setItem(preferencesKey, JSON.stringify({ view, sort, filters })); } catch { /* 可选缓存 */ }
});

const hotSearches = computed(() => {
  const countMap = new Map();
  for (const item of searchHistory.value) {
    countMap.set(item.keyword, (countMap.get(item.keyword) ?? 0) + (item.count || 1));
  }
  return [...countMap.entries()]
    .map(([keyword, count]) => ({ keyword, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
});
const shortcuts = computed(() => activeTab.value === 'hot' ? hotSearches.value : searchHistory.value);

function clearSearch() {
  latestRequest();
  loading.value = false;
  searched.value = false;
  searchErrorMessage.value = '';
  results.value = [];
  activeTab.value = '';
}

const activeDocumentMarkdownHtml = computed(() => {
  return renderMarkdownPreview(
    activeDocument.value?.content || t('content.search.emptyBody'),
    activeDocument.value?.parseAssets ?? [],
    resolvePngImage,
  );
});

const filteredResults = computed(() => {
  const rows = results.value.filter((row) => {
    if (fileTypeFilter.value && getFileExtension(row) !== fileTypeFilter.value) return false;
    if (categoryFilter.value && String(row.categoryId ?? '') !== categoryFilter.value) return false;
    if (permissionFilter.value && getPermissionValue(row) !== permissionFilter.value) return false;
    if (timeFilter.value && !isInTimeRange(row.updatedAt, timeFilter.value)) return false;
    return true;
  });

  return [...rows].sort((a, b) => {
    if (sortBy.value === 'updatedAt') {
      return new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime();
    }
    return Number(b.finalScore ?? 0) - Number(a.finalScore ?? 0);
  });
});

const latestRequest = useLatestRequest();
const latestDetail = useLatestRequest();
let pendingSearch = '';
const searchErrorMessage = ref('');
const searchError = computed(() => searchErrorMessage.value === true ? t('content.search.failed') : searchErrorMessage.value);
async function runSearch(keyword = query.value) {
  const text = String(keyword ?? '').trim();
  if (!text) {
    ElMessage.warning(t('content.search.required'));
    return;
  }

  if (loading.value && pendingSearch === text) return;
  activeTab.value = '';
  pendingSearch = text;
  searchErrorMessage.value = '';
  query.value = text;
  loading.value = true;
  searched.value = true;
  const startedAt = performance.now();
  const signal = latestRequest();
  try {
    const payload = await fetchJson('/api/documents/search?metadata=true', {
      signal,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: text,
        mode: 'hybrid',
        topK: 20,
        userId: user.id,
        teamIds: user.teamIds,
      }),
    });
    if (signal.aborted) return;
    const normalized = normalizeSearchResults(payload?.results);
    results.value = enrichResults(deduplicateSearchResults(normalized), payload.documents);
    elapsedSeconds.value = (performance.now() - startedAt) / 1000;
    rememberSearch(text);
  } catch (err) {
    if (signal.aborted) return;
    results.value = [];
    searchErrorMessage.value = err instanceof Error && err.message ? err.message : true;
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function resetFilters() {
  fileTypeFilter.value = '';
  timeFilter.value = '';
  categoryFilter.value = '';
  permissionFilter.value = '';
}

async function openDocument(row) {
  const signal = latestDetail();
  activeDocument.value = null;
  previewLoading.value = true;
  previewVisible.value = true;
  try {
    const detail =
      row.document && typeof row.document.content === 'string'
        ? row.document
        : await fetchJson(withUserContextUrl(`/api/documents/${row.documentId}`), { signal });
    if (!signal.aborted) activeDocument.value = detail;
  } catch (err) {
    if (!signal.aborted) ElMessage.error(err instanceof Error ? err.message : t('content.manage.detailsFailed'));
  } finally {
    if (!signal.aborted) previewLoading.value = false;
  }
}

function signInForPreview() {
  clearAuthSession();
  window.location.hash = '/login';
}

async function openOriginalFile() {
  const doc = activeDocument.value;
  if (!doc?.id) return;
  if (isPngOriginal(doc)) {
    openPngOriginal();
    return;
  }
  const original = getOriginalFile(doc);
  const extension = String(original?.extension || original?.name || doc.title || '')
    .split('.').pop()?.toLowerCase();

  if (extension !== 'xlsx') {
    if (!original?.url) {
      ElMessage.warning(t('content.search.missingFile'));
      return;
    }
    window.open(original.url, '_blank', 'noopener,noreferrer');
    return;
  }

  if (originalDownloadStates.value[doc.id]?.busy) return;
  originalDownloadStates.value[doc.id] = { busy: true, error: '' };
  try {
    await downloadWorkbookOriginal(doc.id);
  } catch (error) {
    originalDownloadStates.value[doc.id].error = originalDownloadErrorKey(error);
  } finally {
    originalDownloadStates.value[doc.id].busy = false;
  }
}

async function loadCategories() {
  try {
    const payload = await fetchJson('/api/documents/categories');
    categories.value = Array.isArray(payload) ? payload : [];
  } catch {
    categories.value = [];
  }
}

function enrichResults(rows, documents) {
  const detailMap = new Map();
  for (const document of Array.isArray(documents) ? documents : []) {
    detailMap.set(String(document.id), document);
  }

  return rows.map((row) => {
    const document = detailMap.get(row.documentId) ?? null;
    return {
      ...row,
      document,
      get title() { return getOriginalFileName(document) || row.documentTitle || t('content.search.untitled'); },
      categoryId: document?.categoryId ?? null,
      categoryName: document?.categoryName ?? '',
      updatedAt: document?.updatedAt ?? null,
      isPublic: document?.isPublic ?? null,
      teamId: document?.teamId ?? null,
      authorId: document?.authorId ?? null,
      createBy: document?.createBy ?? null,
      originalFile: getOriginalFile(document),
    };
  });
}

function normalizeSearchResults(items) {
  return (Array.isArray(items) ? items : []).map((item, index) => ({
    id: item.id || item.chunkId || `${item.documentId}-${index}`,
    chunkId: item.chunkId ?? null,
    documentId: String(item.documentId ?? ''),
    documentTitle: item.documentTitle ?? '',
    content: String(item.content ?? ''),
    source: item.source ?? '',
    sourceTypes: Array.isArray(item.sourceTypes) ? item.sourceTypes : [item.source].filter(Boolean),
    finalScore: Number(item.finalScore ?? item.crossEncoderScore ?? item.rrfScore ?? item.score ?? 0),
    pageNumber: item.pageNumber ?? null,
    headingPath: item.headingPath ?? '',
    contentHash: item.contentHash ?? null,
  }));
}

function deduplicateSearchResults(rows) {
  const resultMap = new Map();

  for (const row of rows) {
    const key = row.chunkId || (row.contentHash ? `${row.documentId}:${row.contentHash}` : row.id);
    const existed = resultMap.get(key);
    if (!existed) {
      resultMap.set(key, row);
      continue;
    }

    const sourceTypes = [
      ...new Set([...(existed.sourceTypes ?? []), ...(row.sourceTypes ?? [])]),
    ];
    const best = Number(row.finalScore ?? 0) > Number(existed.finalScore ?? 0) ? row : existed;
    resultMap.set(key, {
      ...best,
      sourceTypes,
      finalScore: Math.max(Number(existed.finalScore ?? 0), Number(row.finalScore ?? 0)),
    });
  }

  return [...resultMap.values()].sort(
    (a, b) => Number(b.finalScore ?? 0) - Number(a.finalScore ?? 0),
  );
}



function rememberSearch(text) {
  const previous = searchHistory.value.find((item) => item.keyword === text);
  const count = previous ? (previous.count || 1) + 1 : 1;
  const next = [
    { keyword: text, time: new Date().toISOString(), count },
    ...searchHistory.value.filter((item) => item.keyword !== text),
  ].slice(0, 20);
  searchHistory.value = next;
  localStorage.setItem('knowledgeHubSearchHistory', JSON.stringify(next));
}

function clearHistory() {
  searchHistory.value = [];
  localStorage.removeItem('knowledgeHubSearchHistory');
}

function loadSearchHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem('knowledgeHubSearchHistory') || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getOriginalFile(row) {
  return row?.originalFile ?? row?.parseMeta?.originalFile ?? null;
}

function getOriginalFileName(row) {
  return getOriginalFile(row)?.name || row?.title || row?.documentTitle || '';
}

function getFileExtension(row) {
  const original = getOriginalFile(row) ?? row?.originalFile;
  const ext = String(original?.extension || original?.name || row?.title || row?.documentTitle || '')
    .split('.')
    .pop()
    ?.toLowerCase();
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(ext)) return 'image';
  if (ext === 'doc') return 'docx';
  if (['xls', 'csv'].includes(ext)) return 'xlsx';
  if (ext === 'ppt') return 'pptx';
  return ['pdf', 'docx', 'xlsx', 'pptx'].includes(ext) ? ext : 'md';
}

function getFileBadge(row) {
  const ext = getFileExtension(row);
  if (ext === 'pdf') return 'PDF';
  if (ext === 'docx') return 'W';
  if (ext === 'xlsx') return 'X';
  if (ext === 'pptx') return 'P';
  if (ext === 'image') return 'IMG';
  return 'MD';
}

function getFileTone(row) {
  const ext = getFileExtension(row);
  if (ext === 'pdf') return 'red';
  if (ext === 'docx') return 'blue';
  if (ext === 'xlsx') return 'green';
  if (ext === 'pptx') return 'orange';
  if (ext === 'image') return 'violet';
  return 'gray';
}

function getPermissionValue(row) {
  if (row.isPublic) return 'public';
  return 'private';
}

function getPermissionLabel(row) {
  if (row.isPublic) return t('content.manage.everyone');
  return t('content.manage.onlyMe');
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
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(extension)
    ? original.url
    : '';
}

function getCategoryLabel(row) {
  if (row.categoryName) return row.categoryName;
  const categoryId = String(row.categoryId ?? '');
  return categories.value.find((item) => String(item.id) === categoryId)?.label ?? t('content.manage.uncategorized');
}

function isInTimeRange(value, range) {
  if (!value) return false;
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return false;
  const now = Date.now();
  const ranges = {
    '24h': 24 * 60 * 60 * 1000,
    '7d': 7 * 24 * 60 * 60 * 1000,
    '30d': 30 * 24 * 60 * 60 * 1000,
    '1y': 365 * 24 * 60 * 60 * 1000,
  };
  return now - time <= ranges[range];
}

function highlight(text) {
  const value = escapeHtml(String(text ?? ''));
  const tokens = query.value
    .split(/\s+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
    .slice(0, 5);
  if (!tokens.length) return value;
  return tokens.reduce((html, token) => {
    const escapedToken = escapeRegExp(escapeHtml(token));
    return html.replace(new RegExp(escapedToken, 'gi'), (match) => `<mark>${match}</mark>`);
  }, value);
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatScore(value) {
  const score = Number(value ?? 0);
  if (!Number.isFinite(score)) return '0.00';
  return formatNumber(score, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function getUploader(row) {
  return row.createBy || row.authorId || t('content.manage.system');
}

onMounted(() => {
  loadCategories();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="search" />

    <el-main class="smart-search-main" :class="{ 'is-start': !searched }">
      <section class="smart-search-panel">
        <header v-if="!searched" class="search-intro">
          <svg viewBox="0 0 140 112" width="140" height="112" aria-hidden="true">
            <defs>
              <linearGradient id="search-folder" x2="0.3" y2="1">
                <stop stop-color="#68b3ff" />
                <stop offset="1" stop-color="#2565ed" />
              </linearGradient>
            </defs>
            <ellipse cx="69" cy="99" rx="55" ry="6" fill="#dfeaff" />
            <path d="M17 82V32q0-8 8-8h20l10 10h43q8 0 8 8v40z" fill="#3c80ec" />
            <rect x="38" y="17" width="66" height="65" rx="7" fill="#b7daff" transform="rotate(9 71 49)" />
            <rect x="31" y="14" width="64" height="67" rx="7" fill="white" stroke="#c8e2ff" stroke-width="2" />
            <path d="M43 27h22m-22 10h38" stroke="#b0d3ff" stroke-width="4" stroke-linecap="round" />
            <path d="M17 87 11 53q-1-7 7-7h78q7 0 8 7l5 39H25q-7 0-8-5" fill="url(#search-folder)" />
            <path d="m107 78 17 18" stroke="#295ad4" stroke-width="10" stroke-linecap="round" />
            <circle cx="94" cy="65" r="23" fill="#caefff" fill-opacity=".92" stroke="white" stroke-width="6" />
            <path d="M82 64q1-10 11-11" stroke="white" stroke-width="4" fill="none" stroke-linecap="round" />
            <path d="M119 10q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11" fill="#52c8ca" />
          </svg>
          <h1>{{ t('content.search.title') }}</h1>
        </header>
        <div class="smart-search-bar">
          <el-input
            v-model="query"
            clearable
            size="large"
            :placeholder="t('content.search.placeholder')"
            :aria-label="t('content.search.title')"
            :prefix-icon="Search"
            @input="value => { if (!value && searched) clearSearch(); }"
            @keyup.enter="runSearch()"
          />
          <el-button type="primary" size="large" :loading="loading" @click="runSearch()">{{ t('content.search.search') }}</el-button>
        </div>
        <div class="search-tools">
          <button
            v-for="tab in searchTabs"
            :key="tab.key"
            type="button"
            :aria-expanded="activeTab === tab.key"
            @click="activeTab = activeTab === tab.key ? '' : tab.key"
          >
            <component :is="tab.icon" aria-hidden="true" />
            {{ tab.label }}
          </button>
          <button type="button" :aria-expanded="advancedVisible" @click="advancedVisible = !advancedVisible">
            <Operation aria-hidden="true" />
            {{ t('content.search.advanced') }}<span v-if="filterCount">({{ formatNumber(filterCount) }})</span>
          </button>
        </div>
        <div v-if="activeTab" class="search-shortcuts">
          <span v-if="!shortcuts.length">{{ activeTab === 'hot' ? t('content.search.noPopular') : t('content.search.noHistory') }}</span>
          <button
            v-for="item in shortcuts"
            :key="item.keyword"
            type="button"
            :title="item.time ? formatDate(item.time) : item.keyword"
            @click="runSearch(item.keyword)"
          >
            {{ item.keyword }}<small v-if="activeTab === 'hot'"> · {{ t('content.search.frequency', { count: formatNumber(item.count) }) }}</small>
          </button>
          <el-button v-if="activeTab === 'history' && shortcuts.length" link type="primary" @click="clearHistory">{{ t('content.search.clearHistory') }}</el-button>
        </div>
        <div v-show="advancedVisible" class="smart-search-filters">
          <label>
            <span>{{ t('content.manage.fileType') }}</span>
            <el-select v-model="fileTypeFilter" :placeholder="t('content.search.allTypes')">
              <el-option
                v-for="item in fileTypeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <label>
            <span>{{ t('content.manage.updated') }}</span>
            <el-select v-model="timeFilter" :placeholder="t('content.search.allTime')">
              <el-option
                v-for="item in timeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <label>
            <span>{{ t('content.manage.category') }}</span>
            <el-select v-model="categoryFilter" :placeholder="t('content.search.allCategories')">
              <el-option :label="t('content.search.allCategories')" value="" />
              <el-option
                v-for="item in categories"
                :key="item.id"
                :label="item.label"
                :value="String(item.id)"
              />
            </el-select>
          </label>
          <label>
            <span>{{ t('content.manage.access') }}</span>
            <el-select v-model="permissionFilter" :placeholder="t('content.search.allAccess')">
              <el-option
                v-for="item in permissionOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <el-button text type="primary" :icon="Refresh" @click="resetFilters">{{ t('content.search.clear') }}</el-button>
        </div>
      </section>

      <section v-if="searched" class="smart-search-results">
        <div v-if="!searchError" class="smart-result-toolbar">
          <span v-if="loading">{{ t('content.search.loading') }}</span>
          <span v-else>
            {{ t('content.search.results', { count: formatNumber(filteredResults.length) }) }}
            <em>{{ t('content.search.elapsed', { seconds: formatNumber(elapsedSeconds, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) }}</em>
          </span>
          <div v-if="filteredResults.length">
            <el-select v-model="sortBy" class="smart-sort">
              <el-option
                v-for="item in sortOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
            <el-segmented
              v-model="viewMode"
              :options="[
                { label: t('content.search.list'), value: 'list', icon: List },
                { label: t('content.search.grid'), value: 'grid', icon: Grid },
              ]"
            />
          </div>
        </div>

        <el-alert v-if="searchError" type="error" :title="searchError" :closable="false">
          <el-button link type="primary" @click="runSearch()">{{ t('content.search.retry') }}</el-button>
        </el-alert>
        <div v-loading="loading" :class="['smart-result-list', viewMode]">
          <article
            v-for="item in filteredResults"
            :key="item.id"
            class="smart-result-card"
            @click="openDocument(item)"
          >
            <div :class="['smart-file-icon', getFileTone(item)]">{{ getFileBadge(item) }}</div>
            <div class="smart-result-body">
              <div class="smart-result-title">
                <strong v-html="highlight(item.title)" />
                <el-tag
                  v-if="item.categoryId || item.categoryName"
                  size="small"
                  :type="getDocumentCategoryTagType(item)"
                  :style="getDocumentCategoryTagStyle(item)"
                  effect="light"
                >
                  {{ getCategoryLabel(item) }}
                </el-tag>
              </div>
              <p class="smart-result-snippet" v-html="highlight(item.content)" />
              <div class="smart-result-meta">
                <span><el-icon><Folder /></el-icon> {{ t('content.search.source', { value: item.headingPath || getCategoryLabel(item) }) }}</span>
                <span><el-icon><Clock /></el-icon> {{ t('content.search.updated', { value: formatDate(item.updatedAt) }) }}</span>
                <span><el-icon><Lock /></el-icon> {{ t('content.search.access', { value: getPermissionLabel(item) }) }}</span>
                <span><el-icon><User /></el-icon> {{ t('content.search.uploader', { value: getUploader(item) }) }}</span>
                <span><el-icon><Document /></el-icon> {{ t('content.search.score', { value: formatScore(item.finalScore) }) }}</span>
              </div>
            </div>
          </article>

          <div v-if="!loading && !searchError && !filteredResults.length" class="search-no-match">
            <el-icon :size="34"><Search /></el-icon>
            <strong>{{ results.length ? t('content.search.noFiltered') : t('content.search.noResults') }}</strong>
            <el-button v-if="results.length" link type="primary" @click="resetFilters">{{ t('content.search.clearFilters') }}</el-button>
            <span v-else>{{ t('content.search.suggestion') }}</span>
          </div>
        </div>
      </section>
    </el-main>

    <el-drawer v-model="previewVisible" size="min(100%, max(540px, 46vw))" class="smart-preview-drawer">
      <template #header>
        <div class="smart-preview-header">
          <strong>{{ activeDocument ? getOriginalFileName(activeDocument) : t('content.manage.details') }}</strong>
          <el-button type="primary" plain :disabled="!activeDocument || pngPreviewLoading" :loading="activeOriginalDownload?.busy || pngPreviewLoading" @click="openOriginalFile">{{ t('content.search.open') }}</el-button>
        </div>
      </template>
      <div v-loading="previewLoading" class="smart-preview-content">
        <p v-if="activeOriginalDownload?.error" role="alert">{{ t(activeOriginalDownload.error) }}</p>
        <section
          v-if="pngPreviewEnabled || getOriginalImageUrl(activeDocument)"
          class="smart-image-preview"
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
        <article class="smart-markdown-body" v-html="activeDocumentMarkdownHtml" />
      </div>
    </el-drawer>
  </el-container>
</template>

<style scoped>
.search-intro h1, .smart-result-title, .smart-preview-header strong {
  overflow-wrap: anywhere;
  white-space: normal;
  min-width: 0;
}
.smart-result-meta, .smart-result-toolbar, .search-shortcuts, .search-tools {
  flex-wrap: wrap;
  min-width: 0;
  height: auto;
}
.smart-result-meta > span, .smart-result-body { min-width: 0; overflow-wrap: anywhere; }
.smart-result-toolbar .smart-sort { width: 180px; max-width: 100%; }
.smart-search-filters > * { min-width: 0; }
.smart-markdown-body :deep(table) { display: block; overflow-x: auto; max-width: 100%; }
@media (max-width: 600px) {
  .smart-search-main, .smart-search-panel, .smart-search-results, .smart-result-card {
    min-width: 0;
    max-width: 100%;
  }
  .smart-result-toolbar, .search-tools, .smart-preview-header {
    flex-wrap: wrap;
    height: auto;
    gap: 8px;
  }
  .smart-search-bar .el-input, .smart-search-bar :deep(.el-input__wrapper) { min-width: 0; }
  .smart-search-filters { grid-template-columns: minmax(0, 1fr); flex-wrap: wrap; }
  .smart-search-filters > * { flex-basis: 100%; }
  .smart-search-filters .el-select { width: 100%; }
  .search-tools button, .search-shortcuts button {
    white-space: normal;
    overflow-wrap: anywhere;
    max-width: 100%;
    height: auto;
    min-height: 32px;
  }
  .smart-result-toolbar .smart-sort { flex: 1 1 170px; }
}
</style>
