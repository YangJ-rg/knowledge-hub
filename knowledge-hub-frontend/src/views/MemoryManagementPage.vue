<script setup>
import { t, formatDate, formatNumber } from '../i18n';
import { apiErrorMessage } from '../lib/apiError';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { SlidersHorizontal, Target, FolderOpen } from '@lucide/vue';
import { useLatestRequest } from '../lib/requests';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  DeleteFilled,
  EditPen,
  InfoFilled,
  Plus,
  Refresh,
  Search,
} from '@element-plus/icons-vue';
import { getCurrentUserContext } from '../lib/userContext';
import AppHeader from '../components/AppHeader.vue';

const memoryTypes = computed(() => [
  { value: 'preference', label: t('core.memory.preference'), tag: 'primary' },
  { value: 'fact', label: t('core.memory.fact'), tag: 'success' },
  { value: 'goal', label: t('core.memory.goal'), tag: 'warning' },
  { value: 'project', label: t('core.memory.project'), tag: 'primary' },
  { value: 'event', label: t('core.memory.event'), tag: 'info' },
]);

const memoryTypeGuides = computed(() => [
  {
    value: 'preference',
    label: t('core.memory.preference'),
    description: t('core.memory.preferenceHelp'),
    examples: [t('core.memory.concise'), t('core.memory.lead')],
  },
  {
    value: 'fact',
    label: t('core.memory.fact'),
    description: t('core.memory.factHelp'),
    examples: [t('core.memory.owner'), t('core.memory.id')],
  },
  {
    value: 'goal',
    label: t('core.memory.goal'),
    description: t('core.memory.goalHelp'),
    examples: [t('core.memory.assistant'), t('core.memory.accuracy')],
  },
  {
    value: 'project',
    label: t('core.memory.project'),
    description: t('core.memory.projectHelp'),
    examples: [t('core.memory.hub'), t('core.memory.context')],
  },
  {
    value: 'event',
    label: t('core.memory.event'),
    description: t('core.memory.eventHelp'),
    examples: [t('core.memory.uploads'), t('core.memory.table')],
  },
]);

const starters = computed(() => [
  { type: 'preference', icon: SlidersHorizontal, label: t('core.memory.style'), text: t('core.memory.styleSample') },
  { type: 'goal', icon: Target, label: t('core.memory.learning'), text: t('core.memory.learningSample') },
  { type: 'project', icon: FolderOpen, label: t('core.memory.background'), text: t('core.memory.backgroundSample') },
]);
const latestRequest = useLatestRequest();
const showIntro = ref(true);
const loadFailed = ref(false);
const memories = ref([]);
const loading = ref(true);
const saving = ref(false);
const dialogVisible = ref(false);
const typeGuideVisible = ref(false);
const keyword = ref('');
const typeFilter = ref('');
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);

const form = reactive({
  memoryType: 'preference',
  content: '',
  summary: '',
  keywordsText: '',
  importance: 0.7,
  confidence: 0.9,
});

const user = getCurrentUserContext();

async function loadMemories() {
  const signal = latestRequest();
  loading.value = true;
  loadFailed.value = false;
  try {
    const params = new URLSearchParams({
      userId: user.id,
      page: String(page.value),
      pageSize: String(pageSize.value),
    });
    if (keyword.value.trim()) params.set('keyword', keyword.value.trim());
    if (typeFilter.value) params.set('type', typeFilter.value);

    const payload = await fetchJson(`/api/memories?${params.toString()}`, { signal });
    if (signal.aborted) return;
    memories.value = Array.isArray(payload.items) ? payload.items : [];
    total.value = Number(payload.total ?? memories.value.length);
    showIntro.value = !total.value && !params.has('keyword') && !params.has('type');
  } catch (err) {
    if (signal.aborted) return;
    loadFailed.value = true;
    ElMessage.error(err instanceof Error ? err.message : t('core.memory.listError'));
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function resetFilters() {
  keyword.value = '';
  typeFilter.value = '';
  searchMemories();
}

function searchMemories() {
  if (page.value === 1) return loadMemories();
  page.value = 1;
}

function openCreateDialog(example) {
  form.memoryType = example?.type ?? 'preference';
  form.content = example?.text ?? '';
  form.summary = '';
  form.keywordsText = '';
  form.importance = 0.7;
  form.confidence = 0.9;
  dialogVisible.value = true;
}

async function createMemory() {
  const content = form.content.trim();
  if (!content) {
    ElMessage.warning(t('core.memory.required'));
    return;
  }

  saving.value = true;
  try {
    await fetchJson('/api/memories', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: user.id,
        memoryType: form.memoryType,
        content,
        summary: form.summary.trim() || undefined,
        keywords: parseKeywords(form.keywordsText),
        importance: Number(form.importance),
        confidence: Number(form.confidence),
      }),
    });
    dialogVisible.value = false;
    ElMessage.success(t('core.memory.saved'));
    await searchMemories();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('core.memory.saveError'));
  } finally {
    saving.value = false;
  }
}

async function deleteMemory(row) {
  try {
    await ElMessageBox.confirm(
      t('core.memory.confirmDelete'),
      t('core.memory.delete'),
      {
        type: 'warning',
        confirmButtonText: t('core.delete'),
        cancelButtonText: t('core.cancel'),
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson(
      `/api/memories/${row.id}?userId=${encodeURIComponent(user.id)}`,
      { method: 'DELETE' },
    );
    ElMessage.success(t('core.memory.deleted'));
    if (memories.value.length === 1 && page.value > 1) {
      page.value--;
      return;
    }
    await loadMemories();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('core.memory.deleteError'));
  }
}

function getMemoryTypeMeta(type) {
  return (
    memoryTypes.value.find((item) => item.value === type) ??
    memoryTypes.value.find((item) => item.value === 'fact')
  );
}

function parseKeywords(text) {
  return text
    .split(/[,，、\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function formatScore(value) {
  const score = Number(value ?? 0);
  return formatNumber(Number.isFinite(score) ? score : 0, { style: 'percent' });
}

function memoryDate(value) {
  return formatDate(value, {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

async function fetchJson(url, options) {
  const response = await fetch(url, options).catch((error) => {
    if (options?.signal?.aborted) throw error;
    throw new Error(t('core.network'));
  });
  if (!response.ok) {
    const raw = await response.text();
    let message = raw;
    try {
      const parsed = JSON.parse(raw);
      message = parsed?.message ?? parsed?.error ?? raw;
    } catch {
      // Plain-text diagnostics are also valid.
    }
    throw new Error(apiErrorMessage(message, t('core.statusError', { status: response.status })));
  }
  if (response.status === 204) return null;
  return response.json();
}

watch([page, pageSize], () => {
  loadMemories();
});

onMounted(() => {
  loadMemories();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="memories" />

    <el-main class="memory-main" :class="{ 'is-start': showIntro }">
      <section v-if="showIntro" v-loading="loading" class="memory-start">
        <template v-if="loadFailed">
          <h1>{{ t('core.memory.loadError') }}</h1>
          <el-button type="primary" @click="loadMemories">{{ t('core.reload') }}</el-button>
        </template>
        <template v-else-if="!loading">
          <svg viewBox="0 0 160 128" width="160" height="128" aria-hidden="true">
            <defs>
              <linearGradient id="memory-cover" x2=".6" y2="1">
                <stop stop-color="#76bcff" />
                <stop offset="1" stop-color="#3169ec" />
              </linearGradient>
            </defs>
            <ellipse cx="80" cy="115" rx="62" ry="7" fill="#deebff" />
            <rect x="48" y="19" width="78" height="90" rx="11" fill="#b9d9ff" transform="rotate(10 87 64)" />
            <rect x="35" y="12" width="80" height="101" rx="12" fill="#285bd8" />
            <rect x="39" y="93" width="76" height="16" rx="8" fill="white" />
            <path d="M47 101h63" stroke="#d5e6ff" stroke-width="3" stroke-linecap="round" />
            <path d="M35 101V23q0-12 12-12h58q10 0 10 10v73H47q-8 0-12 7" fill="url(#memory-cover)" />
            <path d="M49 11v83" stroke="#fff" stroke-opacity=".36" stroke-width="3" />
            <path d="M88 11v27l8-6 8 6V11" fill="#b5f6ed" />
            <path d="M76 36q2 16 17 18-15 2-17 18-2-16-17-18 15-2 17-18" fill="white" />
            <path d="M21 35q1 9 10 10-9 1-10 10-1-9-10-10 9-1 10-10" fill="#76b8ff" />
            <circle cx="119" cy="87" r="23" fill="#27bfb6" stroke="white" stroke-width="5" />
            <path d="M110 87h18m-9-9v18" stroke="white" stroke-width="4" stroke-linecap="round" />
          </svg>
          <h1>{{ t('core.memory.intro') }}</h1>
          <p>{{ t('core.memory.description') }}</p>
          <div class="memory-start-actions">
            <el-button type="primary" size="large" @click="openCreateDialog()">{{ t('core.memory.add') }}</el-button>
            <el-button text :icon="InfoFilled" @click="typeGuideVisible = true">{{ t('core.memory.guide') }}</el-button>
          </div>
          <div class="memory-examples">
            <span>{{ t('core.memory.start') }}</span>
            <button
              v-for="example in starters"
              :key="example.type"
              type="button"
              :title="example.text"
              @click="openCreateDialog(example)"
            >
              <component :is="example.icon" :size="16" aria-hidden="true" />
              {{ example.label }}
            </button>
          </div>
        </template>
      </section>
      <section v-else class="memory-panel">
        <div class="memory-panel-head">
          <div>
            <h1>{{ t('core.nav.memories') }}</h1>
          </div>
          <div class="memory-toolbar-right">
            <el-button text :icon="InfoFilled" @click="typeGuideVisible = true">{{ t('core.memory.guide') }}</el-button>
            <el-button type="primary" :icon="Plus" @click="openCreateDialog()">{{ t('core.memory.add') }}</el-button>
          </div>
        </div>

        <div class="memory-toolbar">
          <div class="memory-toolbar-left">
            <el-input
              v-model="keyword"
              class="memory-search"
              clearable
              :placeholder="t('core.memory.search')"
              :prefix-icon="Search"
              @keyup.enter="searchMemories"
              @clear="searchMemories"
            />
            <el-select
              v-model="typeFilter"
              class="memory-type-filter"
              clearable
              :placeholder="t('core.memory.memoryType')"
              @change="searchMemories"
            >
              <el-option
                v-for="item in memoryTypes"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
            <el-button type="primary" plain :icon="Search" @click="searchMemories">{{ t('core.memory.query') }}</el-button>
            <el-button :icon="Refresh" @click="resetFilters">{{ t('core.reset') }}</el-button>
          </div>
        </div>

        <div v-if="loadFailed" class="memory-no-match">
          {{ t('core.memory.loadError') }}
          <el-button link type="primary" @click="loadMemories">{{ t('core.reload') }}</el-button>
        </div>
        <div v-else-if="!loading && !memories.length" class="memory-no-match">
          {{ t('core.memory.empty') }}
          <el-button link type="primary" @click="resetFilters">{{ t('core.memory.clear') }}</el-button>
        </div>
        <el-table v-else v-loading="loading" :data="memories" class="memory-table">
          <el-table-column :label="t('core.memory.content')" min-width="360">
            <template #default="{ row }">
              <div class="memory-content-cell">
                <strong>{{ row.content }}</strong>
                <p v-if="row.summary">{{ row.summary }}</p>
                <div v-if="row.keywords?.length" class="memory-keywords">
                  <el-tag
                    v-for="keywordItem in row.keywords.slice(0, 5)"
                    :key="keywordItem"
                    size="small"
                    effect="plain"
                  >
                    {{ keywordItem }}
                  </el-tag>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.memory.type')" width="136">
            <template #default="{ row }">
              <el-tag :type="getMemoryTypeMeta(row.memoryType).tag" effect="light">
                {{ getMemoryTypeMeta(row.memoryType).label }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.memory.source')" width="100">
            <template #default="{ row }">
              <span class="muted-text">{{ row.source === 'manual' ? t('core.memory.manual') : t('core.memory.chat') }}</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.memory.importance')" width="150">
            <template #default="{ row }">
              <div class="score-cell">
                <el-progress
                  :percentage="Math.round(Number(row.importance ?? 0) * 100)"
                  :show-text="false"
                  :stroke-width="7"
                />
                <span>{{ formatScore(row.importance) }}</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.memory.confidence')" width="120">
            <template #default="{ row }">
              <span class="score-text">{{ formatScore(row.confidence) }}</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.updated')" width="215">
            <template #default="{ row }">
              <span class="muted-text">{{ memoryDate(row.updatedAt || row.createdAt) }}</span>
            </template>
          </el-table-column>

          <el-table-column :label="t('core.actions')" width="82" fixed="right" align="center">
            <template #default="{ row }">
              <el-tooltip :content="t('core.delete')" placement="top">
                <el-button
                  text
                  circle
                  type="danger"
                  class="memory-delete-button"
                  :aria-label="t('core.delete')"
                  @click="deleteMemory(row)"
                >
                  <el-icon><DeleteFilled /></el-icon>
                </el-button>
              </el-tooltip>
            </template>
          </el-table-column>

        </el-table>

        <div v-if="total && !loadFailed" class="table-footer">
          <span>{{ t('core.total', { count: formatNumber(total) }) }}</span>
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            background
            layout="sizes, prev, pager, next, jumper"
            :page-sizes="[10, 20, 50]"
            :total="total"
          />
        </div>
      </section>
    </el-main>

    <el-dialog v-model="dialogVisible" :title="t('core.memory.create')" width="min(560px, 92vw)">
      <el-form label-position="top" class="memory-form">
        <el-form-item :label="t('core.memory.memoryType')">
          <el-select v-model="form.memoryType">
            <el-option
              v-for="item in memoryTypes.filter((type) => type.value)"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item :label="t('core.memory.content')">
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="4"
            maxlength="1000"
            show-word-limit
            resize="none"
            :placeholder="t('core.memory.example')"
          />
        </el-form-item>

        <el-form-item :label="t('core.memory.summary')">
          <el-input v-model="form.summary" maxlength="500" :placeholder="t('core.memory.summaryHint')" />
        </el-form-item>

        <el-form-item :label="t('core.memory.keywords')">
          <el-input v-model="form.keywordsText" :placeholder="t('core.memory.keywordsHint')" />
        </el-form-item>

        <div class="memory-form-grid">
          <el-form-item :label="t('core.memory.importance')">
            <el-slider v-model="form.importance" :aria-label="t('core.memory.importance')" :min="0" :max="1" :step="0.05" />
          </el-form-item>
          <el-form-item :label="t('core.memory.confidence')">
            <el-slider v-model="form.confidence" :aria-label="t('core.memory.confidence')" :min="0" :max="1" :step="0.05" />
          </el-form-item>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">{{ t('core.cancel') }}</el-button>
        <el-button type="primary" :loading="saving" @click="createMemory">
          <el-icon><EditPen /></el-icon>
          {{ t('core.save') }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="typeGuideVisible" :title="t('core.memory.guideTitle')" width="min(720px, 92vw)">
      <div class="memory-type-guide">
        <article v-for="item in memoryTypeGuides" :key="item.value">
          <div class="memory-type-guide-title">
            <el-tag :type="getMemoryTypeMeta(item.value).tag" effect="light">
              {{ item.label }}
            </el-tag>
            <p>{{ item.description }}</p>
          </div>
          <div class="memory-type-guide-examples">
            <span>{{ t('core.memory.examples') }}</span>
            <ul>
              <li v-for="example in item.examples" :key="example">{{ example }}</li>
            </ul>
          </div>
        </article>
      </div>
    </el-dialog>
  </el-container>
</template>
