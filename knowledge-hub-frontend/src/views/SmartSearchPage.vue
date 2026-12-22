<script setup>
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
import AppHeader from '../components/AppHeader.vue';

const searchTabs = [
  { key: 'history', label: '搜索历史', icon: Clock },
  { key: 'hot', label: '热门搜索', icon: Flame },
];

const fileTypeOptions = [
  { label: '全部类型', value: '' },
  { label: 'PDF', value: 'pdf' },
  { label: 'DOCX', value: 'docx' },
  { label: 'XLSX', value: 'xlsx' },
  { label: 'PPTX', value: 'pptx' },
  { label: '图片', value: 'image' },
  { label: 'Markdown', value: 'md' },
];

const timeOptions = [
  { label: '全部时间', value: '' },
  { label: '24小时内', value: '24h' },
  { label: '近7日', value: '7d' },
  { label: '近30日', value: '30d' },
  { label: '近一年', value: '1y' },
];

const permissionOptions = [
  { label: '全部权限', value: '' },
  { label: '公开可见', value: 'public' },
  { label: '仅本人可见', value: 'private' },
];

const sortOptions = [
  { label: '相关度排序', value: 'relevance' },
  { label: '更新时间排序', value: 'updatedAt' },
];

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
  searchError.value = '';
  results.value = [];
  activeTab.value = '';
}

const activeDocumentMarkdownHtml = computed(() => {
  return renderMarkdownPreview(
    activeDocument.value?.content || '暂无正文内容',
    activeDocument.value?.parseAssets ?? [],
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
const searchError = ref('');
async function runSearch(keyword = query.value) {
  const text = String(keyword ?? '').trim();
  if (!text) {
    ElMessage.warning('请输入搜索关键词');
    return;
  }

  if (loading.value && pendingSearch === text) return;
  activeTab.value = '';
  pendingSearch = text;
  searchError.value = '';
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
    searchError.value = err instanceof Error ? err.message : '智能搜索失败';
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
  previewVisible.value = true;
  previewLoading.value = true;
  activeDocument.value = null;
  try {
    const detail =
      row.document && typeof row.document.content === 'string'
        ? row.document
        : await fetchJson(withUserContextUrl(`/api/documents/${row.documentId}`), { signal });
    if (!signal.aborted) activeDocument.value = detail;
  } catch (err) {
    if (!signal.aborted) ElMessage.error(err instanceof Error ? err.message : '文档详情加载失败');
  } finally {
    if (!signal.aborted) previewLoading.value = false;
  }
}

function openOriginalFile() {
  const original = getOriginalFile(activeDocument.value);
  if (!original?.url) {
    ElMessage.warning('该文档暂无原始文件地址');
    return;
  }
  window.open(original.url, '_blank', 'noopener,noreferrer');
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
      title: getOriginalFileName(document) || row.documentTitle || '未命名文档',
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
  if (row.isPublic) return '公开可见';
  return '仅本人可见';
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
    ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(extension)
    ? original.url
    : '';
}

function getCategoryLabel(row) {
  if (row.categoryName) return row.categoryName;
  const categoryId = String(row.categoryId ?? '');
  return categories.value.find((item) => String(item.id) === categoryId)?.label ?? '未分类';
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

function formatScore(value) {
  const score = Number(value ?? 0);
  if (!Number.isFinite(score)) return '0.00';
  return score.toFixed(2);
}

function getUploader(row) {
  return row.createBy || row.authorId || '系统用户';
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
          <h1>搜索知识库</h1>
        </header>
        <div class="smart-search-bar">
          <el-input
            v-model="query"
            clearable
            size="large"
            placeholder="输入文件名或正文关键词"
            aria-label="搜索知识库"
            :prefix-icon="Search"
            @input="value => { if (!value && searched) clearSearch(); }"
            @keyup.enter="runSearch()"
          />
          <el-button type="primary" size="large" :loading="loading" @click="runSearch()">搜索</el-button>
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
            高级搜索<span v-if="filterCount">({{ filterCount }})</span>
          </button>
        </div>
        <div v-if="activeTab" class="search-shortcuts">
          <span v-if="!shortcuts.length">{{ activeTab === 'hot' ? '暂无热门搜索' : '暂无搜索历史' }}</span>
          <button
            v-for="item in shortcuts"
            :key="item.keyword"
            type="button"
            :title="item.time ? formatDate(item.time) : item.keyword"
            @click="runSearch(item.keyword)"
          >
            {{ item.keyword }}<small v-if="activeTab === 'hot'"> · {{ item.count }} 次</small>
          </button>
          <el-button v-if="activeTab === 'history' && shortcuts.length" link type="primary" @click="clearHistory">清空历史</el-button>
        </div>
        <div v-show="advancedVisible" class="smart-search-filters">
          <label>
            <span>文件类型</span>
            <el-select v-model="fileTypeFilter" placeholder="全部类型">
              <el-option
                v-for="item in fileTypeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <label>
            <span>更新时间</span>
            <el-select v-model="timeFilter" placeholder="全部时间">
              <el-option
                v-for="item in timeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <label>
            <span>文档分类</span>
            <el-select v-model="categoryFilter" placeholder="全部分类">
              <el-option label="全部分类" value="" />
              <el-option
                v-for="item in categories"
                :key="item.id"
                :label="item.label"
                :value="String(item.id)"
              />
            </el-select>
          </label>
          <label>
            <span>权限范围</span>
            <el-select v-model="permissionFilter" placeholder="全部权限">
              <el-option
                v-for="item in permissionOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </label>
          <el-button text type="primary" :icon="Refresh" @click="resetFilters">清空</el-button>
        </div>
      </section>

      <section v-if="searched" class="smart-search-results">
        <div v-if="!searchError" class="smart-result-toolbar">
          <span v-if="loading">正在搜索…</span>
          <span v-else>
            找到 {{ filteredResults.length }} 条结果
            <em>用时 {{ elapsedSeconds.toFixed(2) }} 秒</em>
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
                { label: '列表', value: 'list', icon: List },
                { label: '网格', value: 'grid', icon: Grid },
              ]"
            />
          </div>
        </div>

        <el-alert v-if="searchError" type="error" :title="searchError" :closable="false">
          <el-button link type="primary" @click="runSearch()">重新搜索</el-button>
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
                <span><el-icon><Folder /></el-icon> 来源：{{ item.headingPath || getCategoryLabel(item) }}</span>
                <span><el-icon><Clock /></el-icon> 更新时间：{{ formatDate(item.updatedAt) }}</span>
                <span><el-icon><Lock /></el-icon> 权限：{{ getPermissionLabel(item) }}</span>
                <span><el-icon><User /></el-icon> 上传人：{{ getUploader(item) }}</span>
                <span><el-icon><Document /></el-icon> 相关度：{{ formatScore(item.finalScore) }}</span>
              </div>
            </div>
          </article>

          <div v-if="!loading && !searchError && !filteredResults.length" class="search-no-match">
            <el-icon :size="34"><Search /></el-icon>
            <strong>{{ results.length ? '没有符合筛选条件的结果' : '未找到匹配的文档' }}</strong>
            <el-button v-if="results.length" link type="primary" @click="resetFilters">清空筛选</el-button>
            <span v-else>试试更简短的关键词或其他说法</span>
          </div>
        </div>
      </section>
    </el-main>

    <el-drawer v-model="previewVisible" size="min(100%, max(540px, 46vw))" class="smart-preview-drawer">
      <template #header>
        <div class="smart-preview-header">
          <strong>{{ activeDocument ? getOriginalFileName(activeDocument) : '文档详情' }}</strong>
          <el-button type="primary" plain @click="openOriginalFile">打开原始文件</el-button>
        </div>
      </template>
      <div v-loading="previewLoading" class="smart-preview-content">
        <section v-if="getOriginalImageUrl(activeDocument)" class="smart-image-preview">
          <img :src="getOriginalImageUrl(activeDocument)" :alt="getOriginalFileName(activeDocument)" />
        </section>
        <article class="smart-markdown-body" v-html="activeDocumentMarkdownHtml" />
      </div>
    </el-drawer>
  </el-container>
</template>
